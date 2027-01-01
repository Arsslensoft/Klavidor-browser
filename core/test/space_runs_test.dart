// A run that follows a change reads the server spaces it touched, and leaves the others (`SpacesService.runAll`).
import 'package:klavidor_core/features/spaces/space_runs.dart';
import 'package:klavidor_core/features/spaces/space_types.dart';
import 'package:klavidor_core/features/sync/klavidor/km_cache.dart';
import 'package:klavidor_core/features/sync/klavidor/km_signed_writes.dart';
import 'package:klavidor_core/features/sync/sync_merge.dart';
import 'package:klavidor_extension_core/src/spaces_service.dart' show SpacesService, spaceCacheKey;
import 'package:klavidor_extension_core/src/vault_service.dart';
import 'package:test/test.dart';

import 'space_chain_kit.dart';
import 'space_server_kit.dart';

void main() {
  late SpaceWorld world;
  setUpAll(() async => world = await SpaceWorld.make());

  test('a space that takes signed writes only is kept noted apart from its cache, and a new cache takes it from there', () async {
    final rig = await world.newRig();
    final (:core, :spaces, host: _) = await world.over(rig);
    final owner = 'space:${SpaceWorld.space}';
    final key = spaceCacheKey(SpaceWorld.space);
    final session = core.vault.session!;
    Future<Object?> load(String key) => core.vault.vault.loadEncryptedValue(key, session);
    Future<KmCache> cache() async => KmCache.fromJson(await load(key));
    Future<void> run() async {
      spaces.startSync();
      expect(await spaces.runAll(), isFalse);
      expect(spaces.problems, isEmpty);
    }

    // A cache that says so, as a run that asked the server leaves it
    await core.vault.vault.saveEncryptedValue(key, KmCache(extra: {kmSignedOnlyKey: true}).toJson(), session);
    await run();
    expect(await load(keyKlavidorSignedWrites), {owner: true});

    // As after a sign-out: the cache is gone, and the note of it is not
    core.vault.vault.removeEncryptedValue(key);
    await run();
    expect((await cache()).extra[kmSignedOnlyKey], isTrue);
  });

  test('after a change a space is read when it changed, here or there, and not otherwise', () async {
    final rig = await world.newRig();
    final (:core, :spaces, host: _) = await world.over(rig);
    final id = uuid(0x31);
    Lists holding(String password) => Lists(
      logins: [spaceLogin(id, name: 'Bank', password: password).inSpace(SpaceWorld.space)],
    );
    await core.vault.saveChanged((_) => holding('one'));

    // How often the space was read, by the reads of its chain
    var before = 0;
    Future<int> reads(SpaceItemsSeen? seen, {bool changed = true}) async {
      spaces.startSync();
      expect(await spaces.runAll(seen: seen, changed: changed), isFalse);
      expect(spaces.problems, isEmpty);
      expect(spaces.lastRunClean, isTrue);
      final now = rig.server.chainReads.length;
      final read = now - before;
      before = now;
      return read;
    }

    expect(await reads(const SpaceItemsSeen(cursor: '1')), isPositive, reason: 'the first run');
    // The chain's head is kept in the synced settings, and keeping it is no change that owes another run
    expect(core.vault.reportSettings.chainHeads.keys, [SpaceWorld.space]);
    expect(await reads(const SpaceItemsSeen(cursor: '2')), 0, reason: "a change of the vault's own items");
    expect(await reads(const SpaceItemsSeen(cursor: '3', bySpace: {})), 0);
    final theirs = SpaceItemsSeen(cursor: '4', bySpace: {SpaceWorld.space: 'x'});
    expect(await reads(theirs), isPositive, reason: 'an item of the space changed there');

    // As another page's write would leave it: the guard of a person's own edit is not what is tested here
    expect(await core.vault.applySynced(holding('two')), isTrue);
    expect(
      await reads(SpaceItemsSeen(cursor: '5', bySpace: {SpaceWorld.space: 'x'})),
      isPositive,
      reason: 'one changed here',
    );
    expect(await reads(SpaceItemsSeen(cursor: '6', bySpace: {SpaceWorld.space: 'x'})), 0);
    expect(spaces.lastRunOwed, isNull);

    expect(
      await reads(SpaceItemsSeen(cursor: '6', bySpace: {SpaceWorld.space: 'x'}), changed: false),
      isPositive,
      reason: 'Sync now',
    );
    expect(await reads(SpaceItemsSeen(cursor: '6', bySpace: {SpaceWorld.space: 'x'})), 0);
    expect(spaces.lastRunOwed, SpaceRuns.apart, reason: 'nothing explained the change, and all were just read');
    expect(await reads(null), isPositive, reason: "without the vault's own run");
  });

  /// The service over a new rig whose vault holds one login of the space, and how often a run read the chain.
  Future<({SpaceRig rig, SpacesService spaces, Future<int> Function(String cursor) reads})> opened({bool heads = true}) async {
    final rig = await world.newRig();
    rig.server.namesHeads = heads;
    final (:core, :spaces, host: _) = await world.over(rig);
    await core.vault.saveChanged(
      (_) => Lists(
        logins: [spaceLogin(uuid(0x31), name: 'Bank', password: 'one').inSpace(SpaceWorld.space)],
      ),
    );
    Future<int> reads(String cursor) async {
      final before = rig.server.chainReads.length;
      spaces.startSync();
      expect(await spaces.runAll(seen: SpaceItemsSeen(cursor: cursor), changed: true), isFalse);
      return rig.server.chainReads.length - before;
    }

    expect(await reads('1'), isPositive);
    return (rig: rig, spaces: spaces, reads: reads);
  }

  test('a change of members is read though it came with a change of an item elsewhere', () async {
    final (:rig, :spaces, :reads) = await opened();
    expect(await reads('2'), 0);
    rig.chain.role(rig.alice, rig.bob, SpaceRole.admin);
    expect(await reads('3'), isPositive);
    expect(spaces.lastRunOwed, isNull);
  });

  test('a server that names no records owes a run over every space after a change', () async {
    final (rig: _, :spaces, :reads) = await opened(heads: false);
    expect(await reads('2'), 0);
    expect(spaces.lastRunOwed, SpaceRuns.apartBlind);
  });

  test('a space whose run failed is read by the next run', () async {
    final (:rig, :spaces, :reads) = await opened();
    rig.server.failsChain = true;
    rig.chain.role(rig.alice, rig.bob, SpaceRole.admin);
    expect(await reads('2'), isPositive);
    expect(spaces.problems, isNotEmpty);
    expect(spaces.lastRunClean, isFalse);
    rig.server.failsChain = false;
    expect(await reads('3'), isPositive);
    expect(spaces.problems, isEmpty);
    expect(spaces.lastRunClean, isTrue);
  });
}
