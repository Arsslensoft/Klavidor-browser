// A run asks for the account's keys before anything else, and asks nothing more of a server whose keys are behind what this
// browser holds.
@TestOn('vm')
library;

import 'package:klavidor_core/core/ids.dart';
import 'package:klavidor_core/crypto/account/keys.dart' show newRootKey;
import 'package:klavidor_core/crypto/account/kx1.dart';
import 'package:klavidor_core/crypto/account/sig1.dart';
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_models.dart';
import 'package:klavidor_core/features/sync/klavidor/km_session.dart';
import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/platform.dart' show CoreData;
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'fake_klavidor_server.dart';
import 'support.dart';

Future<KmAccount> newAccount(String id) async {
  final kx1 = await Kx1.generate();
  final sig1 = await Sig1.generate();
  return KmAccount(
    accountId: id,
    keyVersion: 1,
    rootKey: newRootKey(),
    kx1PrivateKey: kx1.privateKey,
    sig1PrivateKey: sig1.privateKey,
    kx1PublicKey: kx1.publicKey,
    sig1PublicKey: sig1.publicKey,
  );
}

/// A browser signed in to [account]'s vault on [server].
Future<CoreService> signedIn(KmAccount account, FakeKlavidorServer server) async {
  final core = await CoreService.start(
    fakePlatform(MemoryArea(), clientFor: (_) => server.client),
    CoreData(publicSuffixList: smallSuffixList),
  );
  await core.call('createVault', ['correct horse battery staple']);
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

/// The paths a run asked for that are about the account's items.
Iterable<String> itemRequests(FakeKlavidorServer server) => server.requests
    .map((request) => request.url.path)
    .where((path) => path.contains('/sync') || path.contains('/items') || path.contains('/manifests'));

void main() {
  late KmAccount account;
  late KmAccount other;
  late FakeKlavidorServer server;

  setUp(() async {
    final id = newUuid();
    account = await newAccount(id);
    other = await newAccount(id);
    server = FakeKlavidorServer(userId: id)
      ..checkTokens = false
      ..publicBundle = account.publicBundle.bytes;
  });

  test('a server that stops giving the keys is asked nothing else, by either kind of run', () async {
    final core = await signedIn(account, server);
    expect(((await core.call('syncNow'))! as Map<String, Object?>)['problem'], isNull);

    server
      ..publicBundle = null
      ..requests.clear();
    final stopped = (await core.call('syncNow'))! as Map<String, Object?>;
    await core.sync.syncSpacesNow();

    expect(stopped['problem'], 'keysWentBack');
    expect(itemRequests(server), isEmpty);
    expect(core.sync.status()!['problem'], 'keysWentBack');

    server.publicBundle = account.publicBundle.bytes;
    expect(((await core.call('syncNow'))! as Map<String, Object?>)['problem'], isNull);
  });

  test('no run of either kind starts while the vault key is replaced', () async {
    final core = await signedIn(account, server);
    server.requests.clear();
    core.sync.keysRotating = true;

    await core.call('syncNow');
    await core.sync.syncSpacesNow();
    await core.sync.idle();

    expect(server.requests, isEmpty);
  });

  test('a browser that holds no mark yet holds the server to the keys it has', () async {
    server.publicBundle = other.publicBundle.bytes;
    final core = await signedIn(account, server);

    final stopped = (await core.call('syncNow'))! as Map<String, Object?>;

    expect(stopped['problem'], 'keysWentBack');
    expect(itemRequests(server), isEmpty);
  });
}
