// Safe codes in the browser (two people say the words or digits back to each other on a call): listed with no secret, shown from the
// word list, moved to the Trash, and carried through every write the extension makes, so that no sync, merge, move or export of its
// own drops one. They are made and edited on the phone and the web vault.
@TestOn('vm')
library;

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:klavidor_core/core/ids.dart';
import 'package:klavidor_core/crypto/account/keys.dart' show newRootKey;
import 'package:klavidor_core/crypto/account/kx1.dart';
import 'package:klavidor_core/crypto/account/sig1.dart';
import 'package:klavidor_core/features/safe_codes/safe_code_otp.dart';
import 'package:klavidor_core/features/spaces/space_state.dart';
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_cache.dart';
import 'package:klavidor_core/features/sync/klavidor/km_kinds.dart' show KmKind;
import 'package:klavidor_core/features/sync/klavidor/km_models.dart';
import 'package:klavidor_core/features/sync/klavidor/km_session.dart';
import 'package:klavidor_core/features/sync/sync.dart';
import 'package:klavidor_core/features/sync/sync_crypto.dart';
import 'package:klavidor_core/features/sync/sync_merge.dart';
import 'package:klavidor_core/models/custom_field.dart';
import 'package:klavidor_core/models/item_link.dart';
import 'package:klavidor_core/models/safe_code.dart';
import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/failure.dart';
import 'package:klavidor_extension_core/src/platform.dart' show CoreData;
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/sync_service.dart';
import 'package:klavidor_extension_core/src/tools_service.dart' show listsWith;
import 'package:test/test.dart';

import 'chain_kit.dart' as chain;
import 'fake_klavidor_server.dart';
import 'space_chain_kit.dart' show uuid;
import 'space_server_kit.dart';
import 'spaces_test.dart' show Folder;
import 'support.dart';

const password = 'correct horse battery staple';
const inviteCode = 'K7PQ-2M9X-DARF';
const folder = 'https://dav.example.com/kemlock/';
const passphrase = 'a long sync passphrase';
const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

/// A moment at the start of a 5-minute window (and of a 30-second one), in Unix seconds.
const windowStart = 1700000100;

SafeCode safeCode({
  String? id,
  String name = 'Family',
  String? spaceId,
  int period = 300,
  List<String>? tags,
  List<CustomField> fields = const [],
}) => SafeCode(
  id: id ?? newUuid(),
  name: name,
  secret: secret,
  period: period,
  note: 'Mum and Sam',
  tags: tags,
  fields: fields,
  spaceId: spaceId,
  addedAt: 1000,
  updatedAt: 1000,
);

final wordListText = File('data/eff_large_wordlist.txt').readAsStringSync();

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

/// [code] as a sync leaves it in the vault.
Future<void> seed(CoreService core, SafeCode code) =>
    core.vault.applyReshaped((held) => listsWith(held, safeCodes: [...held.safeCodes, code]));

Future<String> addLogin(CoreService core, String name, {String username = 'sam', String secretWord = 'Hunter2-hunter2'}) async =>
    (await object(core, 'saveLogin', [
          null,
          {
            'name': name,
            'username': username,
            'password': secretWord,
            'websites': ['orbit-cloud.com'],
          },
        ]))['id']!
        as String;

List<String> codeNames(Lists lists) => [for (final code in lists.safeCodes) code.name];

/// A vault that syncs a WebDAV [file], as a browser that signed in to its folder and ran once.
Future<CoreService> onFolder(Folder file, MemoryArea area, {Future<void> Function(CoreService core)? before}) async {
  final core = await CoreService.start(fakePlatform(area, clientFor: (_) => file.client()), CoreData(publicSuffixList: smallSuffixList));
  await core.call('createVault', [password]);
  await before?.call(core);
  await core.call('signInWebdav', [
    {'folder': folder, 'username': '', 'password': ''},
  ]);
  await core.call('answerStep', [
    {'step': 'passphrase', 'passphrase': passphrase},
  ]);
  await core.call('answerStep', [
    {'step': 'firstSync', 'go': true},
  ]);
  await core.call('syncNow');
  return core;
}

/// Changes the sealed cache of Klavidor Server's last answer, as a sync would have left it.
Future<void> changeCache(CoreService core, void Function(KmCache cache) change) async {
  final values = SealedValues(core.vault.vault, core.vault.session!);
  final cache = KmCache.fromJson(await values.load(keyKlavidorCache));
  change(cache);
  await values.save(keyKlavidorCache, cache.toJson());
}

/// A vault that syncs with the account of [account] on [server], as a browser that signed in.
Future<CoreService> onServer(FakeKlavidorServer server, KmAccount account, MemoryArea area) async {
  final core = await CoreService.start(fakePlatform(area, clientFor: (_) => server.client), CoreData(publicSuffixList: smallSuffixList));
  await core.call('createVault', [password]);
  final tag = deviceKeyTags(core.vault.registry.active).first;
  await core.vault.platform.deviceKeys.create(tag);
  final values = SealedValues(core.vault.vault, core.vault.session!);
  final session = KmSession(
    userId: account.accountId,
    deviceId: FakeKlavidorServer.deviceId,
    tokens: KmTokens(
      access: server.issueTokens('jkt')['accessToken']! as String,
      refresh: 'refresh',
      accessExpiresAt: 1 << 50,
      refreshExpiresAt: 1 << 50,
    ),
    deviceKey: {'protection': 'browser', 'tag': tag},
  );
  await values.save(keyKlavidorSession, session.toJson());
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
  return core;
}

Future<KmAccount> newAccount() async {
  final kx1 = await Kx1.generate();
  final sig1 = await Sig1.generate();
  return KmAccount(
    accountId: newUuid(),
    keyVersion: 1,
    rootKey: newRootKey(),
    kx1PrivateKey: kx1.privateKey,
    sig1PrivateKey: sig1.privateKey,
    kx1PublicKey: kx1.publicKey,
    sig1PublicKey: sig1.publicKey,
  );
}

void main() {
  late MemoryArea area;
  late CoreService core;

  setUp(() async {
    area = MemoryArea();
    core = await startCore(area, wordList: wordListText);
    await core.call('createVault', [password]);
  });

  group('a safe code', () {
    test('is listed with its note and never its secret', () async {
      await seed(core, safeCode(id: 'family'));
      final view = (await list(core, 'safeCodes')).single;
      expect(view, containsPair('name', 'Family'));
      expect(view, containsPair('note', 'Mum and Sam'));
      expect(view, containsPair('period', 300));
      expect(view, containsPair('compatibility', false));
      expect(jsonEncode(view), isNot(contains(secret)));
    });

    test('says the words and digits of the phone, with the previous ones for 45 seconds after a change', () async {
      final code = safeCode(id: 'family');
      await seed(core, code);
      final words = parseEffWordlist(wordListText);

      final fresh = await object(core, 'liveSafeCode', ['family', (windowStart + 10) * 1000]);
      final expected = safeCodeSnapshotAt(code, windowStart + 10, words);
      expect(fresh['digits'], expected.digits);
      expect(fresh['words'], [expected.words!.$1, expected.words!.$2]);
      expect(fresh['remaining'], 290);
      expect(fresh['previousDigits'], expected.previousDigits);
      expect(fresh['previousWords'], [expected.previousWords!.$1, expected.previousWords!.$2]);
      expect(jsonEncode(fresh), isNot(contains(secret)));

      final later = await object(core, 'liveSafeCode', ['family', (windowStart + 45) * 1000]);
      expect(later.containsKey('previousDigits'), isFalse);
      expect(later.containsKey('previousWords'), isFalse);
    });

    test('in compatibility mode always shows the previous one', () async {
      await seed(core, safeCode(id: 'family', period: 30));
      final live = await object(core, 'liveSafeCode', ['family', (windowStart + 29) * 1000]);
      expect(live['previousDigits'], isNotNull);
      expect(live['remaining'], 1);
    });

    test('has digits and no words without the whole word list', () async {
      final bare = await startCore(MemoryArea(), wordList: '11111\tabacus\n11112\tabdomen\n');
      await bare.call('createVault', [password]);
      await seed(bare, safeCode(id: 'family'));
      final live = await object(bare, 'liveSafeCode', ['family', windowStart * 1000]);
      expect(live['digits'], hasLength(6));
      expect(live.containsKey('words'), isFalse);
    });

    test('goes to the Trash and comes back', () async {
      await seed(core, safeCode(id: 'family'));
      await core.call('deleteSafeCode', ['family']);
      expect(await list(core, 'safeCodes'), isEmpty);
      await expectLater(core.call('liveSafeCode', ['family', 0]), failure(CoreFailure.notFound));
      final trashed = (await list(core, 'trash')).single;
      expect((trashed['kind'], trashed['name']), ('safeCode', 'Family'));

      await core.call('restoreFromTrash', [
        ['family'],
      ]);
      expect((await list(core, 'safeCodes')).single['id'], 'family');

      await core.call('deleteSafeCode', ['family']);
      await core.call('deleteFromTrash', [
        ['family'],
      ]);
      expect(core.vault.lists.safeCodes, isEmpty);
    });

    test('is still there after other changes, and after the worker starts again', () async {
      await seed(core, safeCode(id: 'family', tags: ['Home']));
      final a = await addLogin(core, 'Orbit');
      final b = await addLogin(core, 'Orbit again');
      final added = (await object(core, 'addCode', ['otpauth://totp/Orbit:sam?secret=JBSWY3DPEHPK3PXP&issuer=Orbit']))['id']!;
      await core.call('linkCode', [added, a]);
      await core.call('deleteLogin', [b]);
      await core.call('restoreFromTrash', [
        [b],
      ]);
      expect(await core.call('renameTag', ['Home', 'Family circle']), isNotNull);
      expect(core.vault.lists.safeCodes.single.tags, ['Family circle']);

      final again = await startCore(area, wordList: wordListText);
      await again.call('unlock', [password]);
      expect(codeNames(again.vault.lists), ['Family']);
    });

    test('is still there after duplicates are merged and the merge undone', () async {
      final a = await addLogin(core, 'Orbit');
      final b = await addLogin(core, 'Orbit again');
      await seed(core, safeCode(id: 'family').withLinks([ItemLink(b)]));
      final groups = ((await object(core, 'duplicates'))['groups']! as List<Object?>).cast<Map<String, Object?>>();
      final done = await object(core, 'duplicateMerge', [groups.single['key'], a, <String, Object?>{}]);
      List<String> linked() => [for (final link in core.vault.lists.safeCodes.single.links) link.key];
      expect(linked(), [a]);
      expect(await core.call('duplicateUndo', [done['recordId']]), 'undone');
      expect(linked(), [b]);
    });
  });

  group('a sync write keeps safe codes', () {
    test('of the vault’s own file in a WebDAV folder, the ones it reads too', () async {
      final file = Folder(syncFile);
      final syncing = await onFolder(file, MemoryArea(), before: (core) => seed(core, safeCode(name: 'Mine')));
      final kdf = readKdf(file.body!)!;
      final key = await deriveSyncKey(passphrase, kdf);

      // Another device adds one of its own
      final there = await decryptSyncFile(file.body!, key);
      expect(there.safeCodes.map((code) => code.name), ['Mine']);
      file.body = await encryptSyncFile(
        SyncDoc(
          safeCodes: [
            ...there.safeCodes,
            safeCode(name: 'Theirs'),
          ],
          seq: there.seq,
        ),
        key,
        kdf: kdf,
      );
      await syncing.call('syncNow');
      expect(codeNames(syncing.vault.lists), unorderedEquals(['Mine', 'Theirs']));

      await addLogin(syncing, 'Orbit');
      await syncing.call('syncNow');
      final after = await decryptSyncFile(file.body!, key);
      expect(after.safeCodes.map((code) => code.name), unorderedEquals(['Mine', 'Theirs']));
      expect(after.logins, hasLength(1));
    });

    test('of a WebDAV space, moved in and out of it', () async {
      final spaceKey = Uint8List.fromList(List.generate(32, (i) => 255 - i));
      final invite = await sealInvite(SpaceInvite(id: 'team', name: 'Team', file: spaceFile('team'), key: spaceKey), inviteCode);
      final dav = Folder(spaceFile('team'));
      dav.body = await encryptSyncFile(const SyncDoc(), spaceKey);
      final member = await CoreService.start(
        fakePlatform(MemoryArea(), clientFor: (_) => dav.client()),
        CoreData(publicSuffixList: smallSuffixList),
      );
      await member.call('createVault', [password]);
      await member.call('joinDavSpace', [
        {'invite': invite, 'code': inviteCode, 'folder': folder, 'username': 'sam', 'password': 'dav'},
      ]);
      await seed(member, safeCode(id: 'family'));

      // Moving another item leaves it where it is
      final login = await addLogin(member, 'Orbit');
      await member.call('moveItem', ['login', login, 'team', null]);
      expect(codeNames(member.vault.lists), ['Family']);

      await member.call('moveItem', ['safeCode', 'family', 'team', null]);
      await member.call('syncSpaces');
      expect((await decryptSyncFile(dav.body!, spaceKey)).safeCodes.single.name, 'Family');
      final row = ((await object(member, 'spaces'))['webdav']! as List<Object?>).single! as Map<String, Object?>;
      expect(row['items'], 2);

      await addLogin(member, 'Mail');
      await member.call('syncSpaces');
      expect((await decryptSyncFile(dav.body!, spaceKey)).safeCodes.single.name, 'Family');

      await member.call('moveItem', ['safeCode', 'family', null, null]);
      await member.call('syncSpaces');
      expect((await decryptSyncFile(dav.body!, spaceKey)).safeCodes, isEmpty);
      expect(member.vault.lists.safeCodes.single.spaceId, isNull);
    });

    test('of the vault on Klavidor Server, from one browser to another', () async {
      final account = await newAccount();
      final server = FakeKlavidorServer(userId: account.accountId)
        ..checkTokens = false
        ..publicBundle = account.publicBundle.bytes;
      final first = await onServer(server, account, MemoryArea());
      final id = newUuid();
      await seed(first, safeCode(id: id));
      expect((await object(first, 'syncNow'))['problem'], isNull);
      expect(server.items[id]!.kind, KmKind.safeCode);

      final area = MemoryArea();
      final second = await onServer(server, account, area);
      expect((await object(second, 'syncNow'))['problem'], isNull);
      expect(codeNames(second.vault.lists), ['Family']);
      // Stored, not only held in memory
      final restarted = await CoreService.start(
        fakePlatform(area, clientFor: (_) => server.client),
        CoreData(publicSuffixList: smallSuffixList),
      );
      await restarted.call('unlock', [password]);
      expect(codeNames(restarted.vault.lists), ['Family']);

      await addLogin(second, 'Orbit');
      expect((await object(second, 'syncNow'))['problem'], isNull);
      expect(server.items[id]!.deleted, isFalse);
      expect((await object(first, 'syncNow'))['problem'], isNull);
      expect(codeNames(first.vault.lists), ['Family']);
    });

    test('of a space on Klavidor Server, one another client wrote included', () async {
      final world = await SpaceWorld.make();
      final rig = await world.newRig();
      final (core: member, :spaces, host: _) = await world.over(rig);
      final mine = uuid(0x801);
      final theirs = uuid(0x802);
      rig.local = Lists(
        safeCodes: [safeCode(id: theirs, name: 'Theirs', spaceId: SpaceWorld.space)],
      );
      await rig.runSync();
      expect(rig.server.items[theirs]!.kind, KmKind.safeCode);
      await seed(member, safeCode(id: mine, name: 'Mine', spaceId: SpaceWorld.space));
      spaces.startSync();
      await spaces.runAll();
      expect(codeNames(member.vault.lists), unorderedEquals(['Mine', 'Theirs']));
      expect(rig.server.items[mine]!.kind, KmKind.safeCode);

      await member.vault.applyReshaped(
        (held) => listsWith(
          held,
          logins: [spaceLogin(uuid(0x803), name: 'Bank', password: 'pw').inSpace(SpaceWorld.space)],
        ),
      );
      await spaces.runAll();
      expect(codeNames(member.vault.lists), unorderedEquals(['Mine', 'Theirs']));
      expect(rig.server.items[mine]!.deleted, isFalse);
      expect(rig.server.items[theirs]!.deleted, isFalse);
    });
  });

  group('a sync write keeps safe codes through', () {
    test('a “keep” run of a WebDAV folder, after the question about many removals', () async {
      final file = Folder(syncFile);
      final syncing = await onFolder(
        file,
        MemoryArea(),
        before: (core) async {
          for (final name in ['One', 'Two', 'Three', 'Four']) {
            await seed(core, safeCode(name: name));
          }
        },
      );
      final kdf = readKdf(file.body!)!;
      final key = await deriveSyncKey(passphrase, kdf);
      final there = await decryptSyncFile(file.body!, key);
      file.body = await encryptSyncFile(
        SyncDoc(
          safeCodes: [safeCode(name: 'Theirs')],
          // Another device deleted the four: an id that is only missing from the file is no deletion
          deleted: [for (final code in there.safeCodes) Tombstone(id: code.id, at: DateTime.now().millisecondsSinceEpoch + 60000)],
          seq: there.seq,
        ),
        key,
        kdf: kdf,
      );

      expect((await object(syncing, 'syncNow'))['problem'], 'removals');
      expect((await object(syncing, 'keepRemovals'))['problem'], isNull);

      const all = ['One', 'Two', 'Three', 'Four', 'Theirs'];
      expect(codeNames(syncing.vault.lists), unorderedEquals(all));
      expect(codeNames(await decryptSyncFile(file.body!, key)), unorderedEquals(all));
    });

    test('“save again”, which takes the newer version that was replaced', () async {
      final account = await newAccount();
      final server = FakeKlavidorServer(userId: account.accountId)
        ..checkTokens = false
        ..publicBundle = account.publicBundle.bytes;
      final browser = await onServer(server, account, MemoryArea());
      final id = newUuid();
      final other = newUuid();
      await seed(browser, safeCode(id: id));
      await seed(browser, safeCode(id: other, name: 'Work'));
      expect((await object(browser, 'syncNow'))['problem'], isNull);
      await changeCache(browser, (cache) {
        final item = cache.items[id]!;
        final newer = KmCachedItem(
          revision: item.revision,
          kind: item.kind,
          keyVersion: item.keyVersion,
          hash: item.hash,
          entry: {...item.entry!, 'name': 'Family circle', 'updatedAt': (item.entry!['updatedAt']! as int) + 1},
          entryId: item.entryId,
        );
        cache.items[id] = item.withExtra({...item.extra, kmLostKey: newer.toJson()});
      });

      await browser.call('saveAgain', [id, 'lost']);

      expect(codeNames(browser.vault.lists), unorderedEquals(['Family circle', 'Work']));
      expect(server.items[id]!.deleted, isFalse);
      expect(server.items[other]!.deleted, isFalse);
    });
  });

  group('what the extension left before it knew safe codes', () {
    test('a stored vault with no list of them opens, and takes one', () async {
      await addLogin(core, 'Orbit');
      expect(area.values.keys.where((key) => key.contains('safe_code')), isEmpty);

      final updated = await startCore(area, wordList: wordListText);
      await updated.call('unlock', [password]);
      expect(await list(updated, 'safeCodes'), isEmpty);
      await seed(updated, safeCode(id: 'family'));

      final again = await startCore(area, wordList: wordListText);
      await again.call('unlock', [password]);
      expect(codeNames(again.vault.lists), ['Family']);
      expect(again.vault.lists.logins, hasLength(1));
    });

    test('a WebDAV sync file and its state: the safe codes added meanwhile arrive, and none is deleted', () async {
      final file = Folder(syncFile);
      final area = MemoryArea();
      // The state of a run that knew of no safe code
      await onFolder(file, area, before: (core) => addLogin(core, 'Orbit'));
      final kdf = readKdf(file.body!)!;
      final key = await deriveSyncKey(passphrase, kdf);
      final there = await decryptSyncFile(file.body!, key);
      // The phone adds one, which the older extension kept in the file as a key it did not know
      final written = SyncDoc.fromJson({
        ...there.toJson(),
        'safeCodes': [safeCode(name: 'Theirs').toJson()],
      });
      file.body = await encryptSyncFile(written, key, kdf: kdf);

      final updated = await CoreService.start(
        fakePlatform(area, clientFor: (_) => file.client()),
        CoreData(publicSuffixList: smallSuffixList),
      );
      await updated.call('unlock', [password]);
      for (var run = 0; run < 2; run++) {
        expect((await object(updated, 'syncNow'))['problem'], isNull);
        expect(codeNames(updated.vault.lists), ['Theirs']);
        final after = await decryptSyncFile(file.body!, key);
        expect(codeNames(after), ['Theirs']);
        expect(after.deleted, isEmpty);
      }
    });

    test('a Klavidor Server cache that could not read one: it is read again, and not deleted', () async {
      final account = await newAccount();
      final server = FakeKlavidorServer(userId: account.accountId)
        ..checkTokens = false
        ..publicBundle = account.publicBundle.bytes;
      final phone = await onServer(server, account, MemoryArea());
      final id = newUuid();
      await seed(phone, safeCode(id: id));
      expect((await object(phone, 'syncNow'))['problem'], isNull);
      final browser = await onServer(server, account, MemoryArea());
      await addLogin(browser, 'Orbit');
      expect((await object(browser, 'syncNow'))['problem'], isNull);

      // As the older extension left it: the item held unread, behind the cursor, and no safe code here or in the scope's state
      await changeCache(browser, (cache) {
        final item = cache.items[id]!;
        cache.items[id] = KmCachedItem(
          revision: item.revision,
          kind: item.kind,
          keyVersion: item.keyVersion,
          hash: item.hash,
          opaque: true,
        );
        cache.knew = [KmKind.login];
      });
      await browser.vault.applyReshaped((held) => listsWith(held, safeCodes: []));
      final state = browser.sync.scopeStates[klavidorScope]!;
      final known = [...state.known]..remove(id);
      browser.sync.scopeStates[klavidorScope] = ScopeState(known: known, lastSyncAt: state.lastSyncAt, extra: state.extra);
      await browser.sync.saveScopeStates();

      expect((await object(browser, 'syncNow'))['problem'], isNull);
      expect(codeNames(browser.vault.lists), ['Family']);
      expect(server.items[id]!.deleted, isFalse);
    });
  });

  group('a space that hides secrets or forbids exports', () {
    final space = chain.uuid(0x5a);
    final alice = chain.Person(1);
    final bob = chain.Person(2);
    final gus = chain.Person(4);
    final everyone = chain.uuid(0xe0);
    final everyoneKey = KeyRef.collection(everyone);

    chain.ChainBuilder builder() => chain.ChainBuilder(space)
      ..create(alice)
      ..invite(alice, bob, grants: {everyone: CollectionPermission.edit})
      ..confirm(alice, bob)
      ..seal(alice, [const KeyRef.space(), everyoneKey])
      ..invite(alice, gus, grants: {everyone: CollectionPermission.viewHidePasswords})
      ..confirm(alice, gus)
      ..seal(alice, [const KeyRef.space(), everyoneKey]);

    test('shows the words to a member as it shows an MFA code, and lets the secret out to nobody', () async {
      await seed(core, safeCode(id: 'family', spaceId: space));
      core.sync.spaces.report(space, gus.id, builder().state, collections: {'family': everyone});
      expect((await list(core, 'safeCodes')).single['space'], containsPair('id', space));
      expect((await object(core, 'liveSafeCode', ['family', windowStart * 1000]))['words'], hasLength(2));
      await expectLater(core.call('moveItem', ['safeCode', 'family', null, null]), failure('space_safeCodeStays'));
      expect(core.vault.lists.safeCodes.single.spaceId, space);
    });

    test('keeps its hidden fields from a member who may not see passwords', () async {
      final answer = CustomField(name: 'Answer', value: 'blue-kettle', kind: CustomFieldKind.hidden);
      await seed(core, safeCode(id: 'family', spaceId: space, fields: [answer]));
      const ref = {'kind': 'safe-code', 'id': 'family'};

      core.sync.spaces.report(space, gus.id, builder().state, collections: {'family': everyone});
      expect((await list(core, 'safeCodes')).single['secretsHidden'], isTrue);
      await expectLater(core.call('revealField', [ref, 0]), failure(CoreFailure.failed));
      expect(await list(core, 'revealFields', [ref]), isEmpty);

      core.sync.spaces.report(space, bob.id, builder().state, collections: {'family': everyone});
      expect((await list(core, 'safeCodes')).single.containsKey('secretsHidden'), isFalse);
      expect(await core.call('revealField', [ref, 0]), 'blue-kettle');
    });

    test('keeps it from leaving while exports are forbidden, or the space is not checked', () async {
      await seed(core, safeCode(id: 'family', spaceId: space));
      await expectLater(core.call('moveItem', ['safeCode', 'family', null, null]), failure('space_safeCodeStays'));
      final noExport = (builder()..policies(alice, {'disableExport': true})).state;
      core.sync.spaces.report(space, bob.id, noExport, collections: {'family': everyone});
      await expectLater(core.call('moveItem', ['safeCode', 'family', null, null]), failure('space_safeCodeStays'));

      core.sync.spaces.report(space, bob.id, builder().state, collections: {'family': everyone});
      await core.call('moveItem', ['safeCode', 'family', null, null]);
      expect(core.vault.lists.safeCodes.single.spaceId, isNull);
    });
  });

  group('export and import', () {
    test('carries the vault’s own safe codes, leaves a space’s out, and brings them into another vault', () async {
      await seed(core, safeCode(id: 'family'));
      await seed(core, safeCode(id: 'team', name: 'Team', spaceId: 'team'));
      final info = await object(core, 'transferExportInfo');
      expect(info['counts'], containsPair('safeCodes', 1));
      expect(info['spaceItems'], 1);

      final exported = await object(core, 'transferExport', [
        {'format': 'plain', 'password': password},
      ]);
      expect(exported['counts'], containsPair('safeCodes', 1));

      final into = await startCore(MemoryArea());
      await into.call('createVault', [password]);
      final opened = await object(into, 'transferOpen', [base64.encode(utf8.encode(exported['text']! as String))]);
      final token = opened['token']! as String;
      final preview = await object(into, 'transferPreview', [token]);
      expect(preview['held'], containsPair('safeCodes', 1));
      final plan = await object(into, 'transferPlan', [token, {}]);
      expect(plan['adding'], containsPair('safeCodes', 1));
      expect(plan['canImport'], true);
      await object(into, 'transferApply', [token, {}]);
      expect(codeNames(into.vault.lists), ['Family']);
    });
  });
}
