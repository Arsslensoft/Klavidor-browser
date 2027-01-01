// What a sync holds back or could not keep, as the popup asks for it: a held item, another server's notice, and a newer
// version that an older one took the place of.
@TestOn('vm')
library;

import 'package:klavidor_core/core/ids.dart';
import 'package:klavidor_core/crypto/account/keys.dart' show newRootKey;
import 'package:klavidor_core/crypto/account/kx1.dart';
import 'package:klavidor_core/crypto/account/sig1.dart';
import 'package:klavidor_core/features/spaces/space_state.dart';
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_cache.dart';
import 'package:klavidor_core/features/sync/klavidor/km_kinds.dart';
import 'package:klavidor_core/features/sync/klavidor/km_models.dart';
import 'package:klavidor_core/features/sync/klavidor/km_session.dart';
import 'package:klavidor_core/features/sync/sync_merge.dart' show Lists;
import 'package:klavidor_core/models/login.dart';
import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/failure.dart';
import 'package:klavidor_extension_core/src/platform.dart' show CoreData;
import 'package:klavidor_extension_core/src/spaces_service.dart' show spaceCacheKey;
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'fake_klavidor_server.dart';
import 'space_chain_kit.dart';
import 'support.dart';

/// A vault that has synced one login, whose id is answered.
Future<({CoreService core, String id})> synced() async {
  final kx1 = await Kx1.generate();
  final sig1 = await Sig1.generate();
  final account = KmAccount(
    accountId: newUuid(),
    keyVersion: 1,
    rootKey: newRootKey(),
    kx1PrivateKey: kx1.privateKey,
    sig1PrivateKey: sig1.privateKey,
    kx1PublicKey: kx1.publicKey,
    sig1PublicKey: sig1.publicKey,
  );
  final server = FakeKlavidorServer(userId: account.accountId)
    ..checkTokens = false
    ..publicBundle = account.publicBundle.bytes;
  final core = await CoreService.start(
    fakePlatform(MemoryArea(), clientFor: (_) => server.client),
    CoreData(publicSuffixList: smallSuffixList),
  );
  await core.call('createVault', ['correct horse battery staple']);
  final tag = deviceKeyTags(core.vault.registry.active).first;
  await core.vault.platform.deviceKeys.create(tag);
  final values = SealedValues(core.vault.vault, core.vault.session!);
  await values.save(
    keyKlavidorSession,
    KmSession(
      userId: account.accountId,
      deviceId: FakeKlavidorServer.deviceId,
      tokens: KmTokens(
        access: server.issueTokens('jkt')['accessToken']! as String,
        refresh: 'refresh',
        accessExpiresAt: 1 << 50,
        refreshExpiresAt: 1 << 50,
      ),
      deviceKey: {'protection': 'browser', 'tag': tag},
    ).toJson(),
  );
  await values.save(keyKlavidorAccount, account.toJson());
  await core.sync.saveSyncSettings(
    core.sync.syncSettings.copyWith(
      klavidor: KlavidorTarget(
        accountId: account.accountId,
        email: 'sam@example.co',
        servers: [KlavidorServer(url: '${FakeKlavidorServer.url}', role: KlavidorServer.home)],
        deviceId: FakeKlavidorServer.deviceId,
      ),
    ),
  );
  final saved =
      (await core.call('saveLogin', [
            null,
            {
              'name': 'bank',
              'username': 'sam',
              'password': 'p4ss',
              'websites': ['bank.example.com'],
            },
          ]))!
          as Map<String, Object?>;
  expect(((await core.call('syncNow'))! as Map<String, Object?>)['problem'], isNull);
  return (core: core, id: saved['id']! as String);
}

/// Changes the sealed cache of the last answer, as a sync would have left it.
Future<void> seed(CoreService core, void Function(KmCache cache) change) async {
  final values = SealedValues(core.vault.vault, core.vault.session!);
  final cache = KmCache.fromJson(await values.load(keyKlavidorCache));
  change(cache);
  await values.save(keyKlavidorCache, cache.toJson());
}

Future<Map<String, Object?>> keptBack(CoreService core) async => (await core.call('keptBack', []))! as Map<String, Object?>;

void main() {
  test('a held item says why, and what it holds', () async {
    final (:core, :id) = await synced();
    await seed(core, (cache) {
      final item = cache.items[id]!;
      cache.items[id] = KmCachedItem(
        revision: item.revision,
        kind: item.kind,
        keyVersion: item.keyVersion,
        hash: item.hash,
        entry: item.entry,
        entryId: item.entryId,
        heldSince: 1,
        extra: {kmHeldWhyKey: 'noSignature'},
      );
    });

    final held = (await core.call('heldItems'))! as List<Object?>;
    expect(held.single, {'id': id, 'kind': 'login', 'name': 'bank', 'canKeep': false, 'deleted': false, 'why': 'noSignature'});
    final content = (await core.call('heldContent', [id]))! as Map<String, Object?>;
    expect(content['seen'], isNotEmpty);
    expect('${content['rows']}', contains('sam'));
  });

  test('another server’s notice has no address when it gave none, and goes once it was seen', () async {
    final (:core, id: _) = await synced();
    await seed(core, (cache) {
      cache.extra[kmNotKeptKey] = [
        {'serverId': 's1', 'address': '', 'count': 2, 'items': <Object?>[], 'latest': '2026-12-26T00:00:00Z'},
      ];
    });

    expect((await keptBack(core))['notKept'], [
      {'server': 's1', 'latest': '2026-12-26T00:00:00Z', 'count': 2, 'items': <Object?>[]},
    ]);
    await core.call('forgetNotKept', [
      {'server': 's1', 'count': 2, 'latest': '2026-12-26T00:00:00Z'},
    ]);
    expect((await keptBack(core))['notKept'], isEmpty);
  });

  test('a newer version that was replaced is listed until it is saved again and sent', () async {
    final (:core, :id) = await synced();
    await seed(core, (cache) {
      final item = cache.items[id]!;
      final updated = item.entry!['updatedAt']! as int;
      final newer = KmCachedItem(
        revision: item.revision,
        kind: item.kind,
        keyVersion: item.keyVersion,
        hash: item.hash,
        entry: {...item.entry!, 'username': 'sam-newer', 'updatedAt': updated + 1},
        entryId: item.entryId,
      );
      cache.items[id] = item.withExtra({...item.extra, kmLostKey: newer.toJson()});
    });

    final lost = ((await keptBack(core))['lost']! as List<Object?>).single! as Map<String, Object?>;
    expect((lost['id'], lost.containsKey('canSave'), lost.containsKey('current')), (id, false, false));

    await core.call('saveAgain', [id, 'lost']);

    expect(core.vault.lists.logins.single.username, 'sam-newer');
    expect((await keptBack(core))['lost'], isEmpty);
  });

  test('a newer version can be dropped', () async {
    final (:core, :id) = await synced();
    await seed(core, (cache) {
      final item = cache.items[id]!;
      final newer = KmCachedItem(
        revision: item.revision,
        kind: item.kind,
        keyVersion: item.keyVersion,
        hash: item.hash,
        entry: {...item.entry!, 'updatedAt': (item.entry!['updatedAt']! as int) + 1},
        entryId: item.entryId,
      );
      cache.items[id] = item.withExtra({...item.extra, kmLostKey: newer.toJson()});
    });
    expect((await keptBack(core))['lost'], hasLength(1));

    await core.call('forgetLost', [id]);

    expect((await keptBack(core))['lost'], isEmpty);
  });

  test('an item of a shared space this account only reads is not saved again', () async {
    final (:core, id: _) = await synced();
    final space = uuid(0x5a);
    final everyone = uuid(0xe0);
    final mine = Person(1);
    final owner = Person(2);
    final chain =
        (ChainBuilder(space)
              ..create(owner, collection: everyone)
              ..invite(owner, mine, grants: {everyone: CollectionPermission.view})
              ..confirm(owner, mine))
            .state;
    final login = Login(id: uuid(0x77), name: 'Docs', username: 'sam', password: 'pw-1', spaceId: space, addedAt: 1, updatedAt: 10);
    await core.vault.applySynced(Lists(logins: [...core.vault.lists.logins, login]));
    core.sync.spaces.report(space, mine.id, chain, collections: {login.id: everyone});
    // A newer version of it, kept when the space's keys changed
    KmCachedItem held(Map<String, Object?> entry) =>
        KmCachedItem(revision: 2, kind: KmKind.login, keyVersion: 1, hash: 'h', entry: entry, entryId: login.id);
    final newer = held({...login.toJson(), 'password': 'pw-2', 'updatedAt': 20});
    final cache = KmCache.fromJson(null);
    cache.items[login.id] = held(login.toJson()).withExtra({kmLostKey: newer.toJson()});
    await SealedValues(core.vault.vault, core.vault.session!).save(spaceCacheKey(space), cache.toJson());

    Future<Map<String, Object?>> lost() async =>
        (((await core.call('keptBack', [space]))! as Map<String, Object?>)['lost']! as List<Object?>).single! as Map<String, Object?>;
    expect((await lost())['canSave'], isFalse);

    // The page offers no button, and the service refuses whoever asks anyway
    for (final from in ['lost', '']) {
      await expectLater(
        core.call('saveAgain', [login.id, from, space]),
        throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'space_readOnly')),
      );
    }
    final after = core.vault.lists.logins.singleWhere((l) => l.id == login.id);
    expect((after.password, after.changedAt), ('pw-1', 10));
    expect((await lost())['canSave'], isFalse, reason: 'the newer version stays kept');
  });
}
