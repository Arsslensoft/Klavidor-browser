// What a replacement of the vault key asks of Klavidor Server, over the sync fake, and a browser that syncs with it. The
// routes and the install are klavidor_core's own fake's (test/features/sync/klavidor/km_rotation_test.dart), which a package
// can't import from another's tests, as far as the service's tests need them.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:klavidor_core/core/ids.dart';
import 'package:klavidor_core/crypto/account/argon2id.dart';
import 'package:klavidor_core/crypto/account/encoding.dart';
import 'package:klavidor_core/crypto/account/keys.dart' show newRootKey;
import 'package:klavidor_core/crypto/account/kx1.dart';
import 'package:klavidor_core/crypto/account/manifest.dart';
import 'package:klavidor_core/crypto/account/password_wrap.dart' show derive2skdAuthSecretV3;
import 'package:klavidor_core/crypto/account/rotation.dart' show rotationOpenSecretKey;
import 'package:klavidor_core/crypto/account/secret_key.dart';
import 'package:klavidor_core/crypto/account/sig1.dart';
import 'package:klavidor_core/crypto/bytes.dart';
import 'package:klavidor_core/crypto/opaque/opaque_client.dart';
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_api.dart';
import 'package:klavidor_core/features/sync/klavidor/km_models.dart';
import 'package:klavidor_core/features/sync/klavidor/km_rotation.dart';
import 'package:klavidor_core/features/sync/klavidor/km_session.dart';
import 'package:klavidor_core/features/sync/klavidor/km_signin.dart' show KmOpaque;
import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/platform.dart';
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'fake_klavidor_server.dart';
import 'support.dart';

/// The password of the local vault.
const rotationVaultPassword = 'correct horse battery staple';

/// The password of the account on the server, for an account that has one.
const rotationAccountPassword = 'old password 12';

/// The one-time code an account with no password proves itself with.
const rotationCode = '123456';

/// The page that runs a replacement.
const rotationPage = 'page';

/// OPAQUE as bytes with no group arithmetic, as klavidor_core's tests make it: the server's record is a hash of the secret,
/// so a wrong one fails at the client's check of the server's proof.
class RotationOpaque implements KmOpaque {
  static Uint8List _hash(String label, List<int> data) => Uint8List.fromList(sha256.convert([...utf8.encode(label), ...data]).bytes);

  /// What the server stores for [secret].
  static Uint8List record(Uint8List secret) => _hash('record', secret);

  static Uint8List response(Uint8List record) => _hash('response', record);

  static Uint8List _exportKey(Uint8List secret) => Uint8List.fromList(sha512.convert([...utf8.encode('export'), ...secret]).bytes);

  @override
  ({Uint8List request, Object state}) start(Uint8List masterKey) => (request: record(masterKey), state: Uint8List.fromList(masterKey));

  @override
  ({Uint8List finalization, Uint8List exportKey, Uint8List sessionKey}) finish(Object state, Uint8List response) {
    final secret = state as Uint8List;
    if (!constantTimeEquals(response, RotationOpaque.response(record(secret)))) {
      throw const OpaqueException(OpaqueFailure.authentication, 'the server proof does not verify');
    }
    return (finalization: _hash('finalization', record(secret)), exportKey: _exportKey(secret), sessionKey: Uint8List(64));
  }

  @override
  ({Uint8List request, Object state}) registerStart(Uint8List masterKey) =>
      (request: record(masterKey), state: Uint8List.fromList(masterKey));

  @override
  ({Uint8List upload, Uint8List exportKey}) registerFinish(Object state, Uint8List response) {
    final secret = state as Uint8List;
    return (upload: record(secret), exportKey: _exportKey(secret));
  }
}

/// How the install goes wrong, once.
enum InstallFault {
  /// The request never arrives.
  lostRequest,

  /// The server installs, the answer is lost and the server stays unreachable until [RotationServer.down] is cleared.
  lostAnswer,
}

class RotationServer extends FakeKlavidorServer {
  RotationServer({required String userId, required this.hasPassword}) : super(userId: userId) {
    checkTokens = false;
    features = [...features, 'rotation-2', 'secret-key'];
  }

  final bool hasPassword;
  var keyVersion = 1;

  /// The password record, its salt, and the Secret Key version the profile names.
  Uint8List? passwordRecord;
  var salt = Uint8List.fromList(List.generate(16, (i) => i + 1));
  var secretKeyVersion = 0;
  Uint8List? sealedSecretKey;

  InstallFault? fault;
  var down = false;

  /// While set, the writing of the Secret Key's copy gets no answer.
  var loseSecretKeyCopy = false;

  /// While set, the writing of the Secret Key's copy is refused.
  var refuseSecretKeyCopy = false;

  /// The id of the Recovery Kit kept, and, while set, the keeping of one gets no answer.
  String? keptKit;
  var loseKit = false;

  /// While set, the install is done and its answer waits for this.
  Completer<void>? holdInstall;

  final staged = <String, Map<String, Object?>>{};
  final installs = <Map<String, Object?>>[];

  @override
  Future<http.Response> handle(http.Request request) async {
    if (down) throw http.ClientException('unreachable');
    return super.handle(request);
  }

  @override
  Future<http.Response?> openRoute(http.Request request, String route) async => route != '/auth/prelogin'
      ? null
      : answer({
          'kdf': {'memoryKib': 65536, 'iterations': 3, 'parallelism': 4, 'salt': b64urlEncode(salt)},
          'secretKeyVersion': secretKeyVersion,
          'authProtocolVersion': 1,
        });

  @override
  Future<http.Response?> signInRoute(http.Request request, String route, String jkt) async => route != '/auth/opaque/start'
      ? null
      : answer({'response': b64urlEncode(RotationOpaque.response(passwordRecord!)), 'loginState': 'LS'});

  @override
  Future<http.Response?> tokenRoute(http.Request request, String route) async {
    Map<String, Object?> body() => jsonDecode(request.body) as Map<String, Object?>;
    switch ('${request.method} $route') {
      case 'GET /account/rotation':
        return answer({
          'keyVersion': keyVersion,
          'hasPassword': hasPassword,
          'publicBundle': b64urlEncode(publicBundle!),
          'kit': {'kitId': 'OLD'},
          'passkeys': <Object?>[],
          'deviceCopies': <Object?>[],
          'emergency': <Object?>[],
          'asContact': <Object?>[],
          'recovery': <Object?>[],
          'sends': <Object?>[],
          'items': {'count': items.length},
          'spaces': 0,
        });
      case 'GET /account/keys':
        return answer({
          'keyVersion': keyVersion,
          'publicBundle': b64urlEncode(publicBundle!),
          if (sealedSecretKey != null) 'sealedSecretKey': b64urlEncode(sealedSecretKey!),
        });
      case 'GET /account/profile':
        return answer({
          'userId': userId,
          'email': 'sam@example.co',
          'authProtocolVersion': 1,
          'twoStep': false,
          'secretKeyVersion': secretKeyVersion,
          'hasPassword': hasPassword,
        });
      case 'GET /sends' || 'GET /spaces':
        return answer(<Object?>[]);
      case 'PUT /account/rotation/items':
        for (final item in (body()['items']! as List<Object?>).cast<Map<String, Object?>>()) {
          staged[item['id']! as String] = item;
        }
        return answer(<String, Object?>{});
      case 'GET /account/recovery-kit':
        return keptKit == null
            ? problem(404, 'not-found')
            : answer({'kitId': keptKit, 'threshold': 2, 'shares': 3, 'keyVersion': keyVersion, 'current': true});
      case 'POST /account/recovery-kit':
        if (loseKit) throw http.ClientException('the answer was lost');
        keptKit = body()['kitId']! as String;
        return answer(null, status: 204);
      case 'PUT /account/secret-key':
        if (loseSecretKeyCopy) throw http.ClientException('the answer was lost');
        if (refuseSecretKeyCopy) return problem(422, 'proof-refused');
        sealedSecretKey = b64urlDecode(body()['sealedSecretKey']! as String);
        return answer(null, status: 204);
      case 'DELETE /account/rotation':
        staged.clear();
        return answer(null, status: 204);
      case 'POST /account/credentials/start':
        return answer({'response': b64urlEncode(Uint8List(32)), 'ticket': 'T'});
      case 'POST /account/rotation':
        return _install(request, body());
    }
    return null;
  }

  Future<http.Response> _install(http.Request request, Map<String, Object?> body) async {
    installs.add(body);
    final now = fault;
    fault = null;
    if (now == InstallFault.lostRequest) throw http.ClientException('the request was lost');
    if (!hasPassword && body['proof'] != rotationCode) return problem(403, 'proof-refused');
    if (body['fromVersion'] != keyVersion) return problem(409, 'account-changed');
    keyVersion = body['toVersion']! as int;
    publicBundle = b64urlDecode(body['publicBundle']! as String);
    for (final entry in staged.values) {
      final id = entry['id']! as String;
      write(
        id: id,
        kind: items[id]!.kind,
        revision: (entry['baseRevision']! as int) + 1,
        keyVersion: keyVersion,
        ciphertext: b64urlDecode(entry['ciphertext']! as String),
        itemKey: b64urlDecode(entry['itemKey']! as String),
        signature: {
          for (final name in const ['writer', 'writerKeyVersion', 'writeSignature']) name: entry[name],
        },
      );
    }
    staged.clear();
    final list = body['manifest']! as Map<String, Object?>;
    manifest = {'manifest': list['manifest']! as String, 'signature': list['signature']! as String};
    manifestCounter = Manifest.parse(b64urlDecode(manifest!['manifest']!)).counter;
    if (body['sealedSecretKey'] case final String sealed) sealedSecretKey = b64urlDecode(sealed);
    if (body['upload'] case final String upload) {
      passwordRecord = b64urlDecode(upload);
      salt = b64urlDecode((body['kdf']! as Map<String, Object?>)['salt']! as String);
      secretKeyVersion = body['secretKeyVersion']! as int;
    }
    if (now == InstallFault.lostAnswer) {
      down = true;
      throw http.ClientException('the answer was lost');
    }
    await holdInstall?.future;
    return answer({'tokens': issueTokens(tokenKeyOf(request) ?? 'jkt'), 'pendingReplicas': <Object?>[]});
  }
}

/// What the person was shown to keep.
typedef Shown = ({List<String> pieces, KmSecretKeyV2 key});

/// The keys of an account at [keyVersion], new ones each time.
Future<KmAccount> rotationKeys(String accountId, {required int keyVersion, required bool hasPassword}) async {
  final kx1 = await Kx1.generate();
  final sig1 = await Sig1.generate();
  return KmAccount(
    accountId: accountId,
    keyVersion: keyVersion,
    rootKey: newRootKey(),
    kx1PrivateKey: kx1.privateKey,
    sig1PrivateKey: sig1.privateKey,
    kx1PublicKey: kx1.publicKey,
    sig1PublicKey: sig1.publicKey,
    opaqueEnrolled: hasPassword,
  );
}

/// A browser whose vault syncs one login with an account on a [RotationServer], and what a page does with it.
class RotationWorld {
  RotationWorld._(this.platform, this.server, this.core, this.account);

  final CorePlatform platform;
  final RotationServer server;

  /// The core of the worker that is running.
  CoreService core;

  /// The account's keys as they were at the start.
  final KmAccount account;

  bool get hasPassword => server.hasPassword;

  static Future<RotationWorld> make({required bool hasPassword}) async {
    final account = await rotationKeys(newUuid(), keyVersion: 1, hasPassword: hasPassword);
    final server = RotationServer(userId: account.accountId, hasPassword: hasPassword)..publicBundle = account.publicBundle.bytes;
    if (hasPassword) {
      server.passwordRecord = RotationOpaque.record(await deriveMasterKey(rotationAccountPassword, server.salt));
    }
    final platform = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
    final core = await CoreService.start(platform, CoreData(publicSuffixList: smallSuffixList));
    final world = RotationWorld._(platform, server, core, account);
    core.sync.opaque = RotationOpaque.new;
    await core.call('createVault', [rotationVaultPassword]);
    final tag = deviceKeyTags(core.vault.registry.active).first;
    await core.vault.platform.deviceKeys.create(tag);
    await world._values.save(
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
    await world._values.save(keyKlavidorAccount, account.toJson());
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
    await world.addLogin('bank');
    await world.syncs();
    return world;
  }

  SealedValues get _values => SealedValues(core.vault.vault, core.vault.session!);

  Future<void> addLogin(String name) => core.call('saveLogin', [
    null,
    {
      'name': name,
      'username': 'sam',
      'password': 'p4ss',
      'websites': ['$name.example.com'],
    },
  ]);

  Future<void> syncs() async => expect(((await core.call('syncNow'))! as Map<String, Object?>)['problem'], isNull);

  Future<void> unlock() async => expect(await core.call('unlock', [rotationVaultPassword]), containsPair('ok', true));

  /// The worker stops where it is, with no lock, and another one starts and is unlocked.
  Future<void> restart() async {
    core = await CoreService.start(platform, CoreData(publicSuffixList: smallSuffixList));
    core.sync.opaque = RotationOpaque.new;
    await unlock();
  }

  Future<Map<String, Object?>> call(String op, [Map<String, Object?> args = const {}]) async =>
      (await core.call('account', [
            {'op': op, ...args},
          ]))!
          as Map<String, Object?>;

  /// What `vaultKeyState` says once it is [reached].
  Future<Map<String, Object?>> until(bool Function(Map<String, Object?> state) reached) async {
    var state = const <String, Object?>{};
    for (var i = 0; i < 12000; i++) {
      state = await call('vaultKeyState', {'page': rotationPage});
      if (reached(state)) return state;
      if (state['running'] != true) break;
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }
    fail('the replacement stands at $state');
  }

  Future<Map<String, Object?>> ended() => until((state) => state['running'] == false);

  Future<void> start() => call('vaultKeyStart', {
    if (hasPassword) ...{'password': rotationAccountPassword, 'newSecretKey': true} else 'copied': true,
    'page': rotationPage,
  });

  Future<void> resume() => call('vaultKeyResume', {if (hasPassword) 'password': rotationAccountPassword, 'page': rotationPage});

  Future<Shown> sheet() async {
    final save = (await until((state) => state['ask'] == 'save'))['save']! as Map<String, Object?>;
    final sheet = save['sheet']! as Map<String, Object?>;
    return (pieces: (save['kitPieces']! as List<Object?>).cast<String>(), key: KmSecretKeyV2.parse(sheet['secretKey']! as String));
  }

  Future<void> keep(Shown shown) =>
      call('vaultKeySaved', {'piece': shown.pieces.first, 'lastGroup': shown.key.lastGroup, 'page': rotationPage});

  Future<void> proveByCode() async {
    await until((state) => state['ask'] == 'proof');
    await call('vaultKeyProof', {'proof': rotationCode, 'page': rotationPage});
  }

  /// Starts a replacement, keeps what it shows, and gives the proof an account with no password is asked for.
  Future<Shown> replace() async {
    await start();
    final shown = await sheet();
    await keep(shown);
    if (!hasPassword) await proveByCode();
    return shown;
  }

  Future<bool> pending() async => await KmRotation.pending(_values) != null;

  /// The account keys the vault holds.
  Future<KmAccount> held() async => KmAccount.fromJson((await _values.load(keyKlavidorAccount))! as Map<String, Object?>);

  /// Stores [next] as a sign-in of this browser would.
  Future<void> signedInAgain(KmAccount next) => _values.save(keyKlavidorAccount, next.toJson());

  Future<KmSecretKeyV2?> heldSecretKey() => core.sync.secretKeys().loadSecretKeyV2(FakeKlavidorServer.url, account.accountId);

  /// The vault locks, opens and syncs, takes a change, and every item on the server and its signed list are of the keys
  /// this browser holds, at [keyVersion].
  Future<void> expectWorks({required int keyVersion}) async {
    await core.call('lock');
    await unlock();
    await syncs();
    await addLogin('shop');
    await syncs();
    expect([for (final login in core.vault.lists.logins) login.name], containsAll(['bank', 'shop']));
    final keys = await held();
    expect(keys.keyVersion, keyVersion);
    expect(server.keyVersion, keyVersion);
    final session = keys.openSession();
    final crypto = keys.itemCrypto(session);
    for (final item in server.items.values.where((item) => !item.deleted)) {
      expect(item.keyVersion, keyVersion);
      await crypto.openItem(KmWireItem.fromJson(item.toJson()).toKem1());
    }
    await crypto.verifyManifest(b64urlDecode(server.manifest!['manifest']!), b64urlDecode(server.manifest!['signature']!));
    session.dispose();
  }

  /// The keys [shown] to the person are the ones in use, here and on the server.
  Future<void> expectInstalled(Shown shown) async {
    expect(server.installs, hasLength(1));
    expect(await pending(), isFalse);
    final keys = await held();
    expect(keys.keyVersion, 2);
    expect(keys.rootKey, isNot(account.rootKey));
    expect(keys.publicBundle.bytes, server.publicBundle);
    // The kit on the server is the one whose pieces were shown
    final kit = server.installs.single['kit']! as Map<String, Object?>;
    expect(shown.pieces.first.split('-')[1], kit['kitId']);
    expect((await heldSecretKey())?.bytes, shown.key.bytes);
    final session = keys.openSession();
    expect(
      await rotationOpenSecretKey(
        userKey: session.keys.userKey,
        accountId: uuidBytes(account.accountId),
        keyVersion: 2,
        sealed: server.sealedSecretKey!,
      ),
      shown.key.bytes,
    );
    session.dispose();
    if (hasPassword) {
      // And the Secret Key shown is the one that signs in now
      final master = await deriveMasterKey(rotationAccountPassword, server.salt);
      expect(server.secretKeyVersion, 2);
      expect(
        server.passwordRecord,
        RotationOpaque.record(derive2skdAuthSecretV3(passwordKey: master, secretKey: shown.key.bytes, salt: server.salt)),
      );
    }
  }
}
