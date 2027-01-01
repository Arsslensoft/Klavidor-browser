// A sign-in to Klavidor Server, up to where it needs a server that answers: what it may touch before it is done.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:klavidor_core/core/ids.dart';
import 'package:klavidor_core/crypto/account/argon2id.dart';
import 'package:klavidor_core/crypto/account/bundle.dart';
import 'package:klavidor_core/crypto/account/encoding.dart';
import 'package:klavidor_core/crypto/account/keys.dart';
import 'package:klavidor_core/crypto/account/kx1.dart';
import 'package:klavidor_core/crypto/account/password_wrap.dart';
import 'package:klavidor_core/crypto/account/prf_wrap.dart';
import 'package:klavidor_core/crypto/account/private_keys.dart';
import 'package:klavidor_core/crypto/account/sealed_box.dart';
import 'package:klavidor_core/crypto/account/secret_key.dart';
import 'package:klavidor_core/crypto/account/secret_key_copy.dart';
import 'package:klavidor_core/crypto/account/sig1.dart';
import 'package:klavidor_core/crypto/account/sig2.dart';
import 'package:klavidor_core/crypto/opaque/opaque2_client.dart' show opaque2ServerKeySigningInput;
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_approvals.dart' show approvalAad;
import 'package:klavidor_core/features/sync/klavidor/km_auth_api.dart' show KmPasskeyOptions;
import 'package:klavidor_core/features/sync/klavidor/km_passkey.dart' show KmPasskeyAssertion, KmPasskeyAsserter;
import 'package:klavidor_core/features/sync/klavidor/km_phrase.dart' show approvalPhrase;
import 'package:klavidor_core/features/sync/klavidor/km_rotation_state.dart' show KmRotationJournal;
import 'package:klavidor_core/features/sync/klavidor/km_session.dart' show keyKlavidorRotation, keyKlavidorSession;
import 'package:klavidor_core/features/sync/klavidor/km_signin.dart' show KmOpaque, KmSignInIssue, OpaqueKmOpaque;
import 'package:klavidor_extension_core/src/account/account_context.dart' show maskedFingerprint;
import 'package:klavidor_extension_core/src/account/kit.dart' show makeRecoveryKit;
import 'package:klavidor_extension_core/src/account/vault_key_offer.dart' show vaultKeyOffer;
import 'package:klavidor_extension_core/src/core_service.dart';
import 'package:klavidor_extension_core/src/failure.dart';
import 'package:klavidor_extension_core/src/generate.dart' show parseWordList;
import 'package:klavidor_extension_core/src/platform.dart' show CoreData, CorePlatform;
import 'package:klavidor_extension_core/src/storage_area.dart';
import 'package:klavidor_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'rotation_server_kit.dart' show RotationOpaque;
import 'support.dart';

const password = 'correct horse battery staple';

/// A server whose sign-in key is signed by [identity], with the signature spoiled.
Future<http.Client> spoiledServer(({Uint8List publicKey, Uint8List privateKey}) identity) async {
  final kx1 = await Kx1.generate();
  final signature = await Sig2.sign(
    identity.privateKey,
    opaque2ServerKeySigningInput(3, kx1.publicKey),
    context: SignContext.opaque2ServerKey,
  );
  signature[0] ^= 0xff;
  final answers = <String, Object?>{
    '/config': {
      'server': 'kemlock-server',
      'apiVersions': ['v1'],
      'serverId': newUuid(),
      'domain': 'example.com',
      'version': '1.0.0',
      'features': const <String>[],
      'setup': 'complete',
      'opaque2IdentityKey': b64urlEncode(identity.publicKey),
    },
    '/auth/methods': {
      'methods': ['password'],
    },
    '/auth/prelogin': {
      'authProtocolVersion': 1,
      'secretKeyVersion': 0,
      'opaqueEpoch': 3,
      'kdf': {'memoryKib': 65536, 'iterations': 3, 'parallelism': 4, 'salt': b64urlEncode(Uint8List(Argon2idSettings.saltLength))},
      'signIn': 2,
      'serverIdentityPublic': b64urlEncode(identity.publicKey),
      'serverKeys': [
        {'epoch': 3, 'kx1Public': b64urlEncode(kx1.publicKey), 'signature': b64urlEncode(signature)},
      ],
    },
  };
  return MockClient((request) async {
    for (final MapEntry(:key, :value) in answers.entries) {
      if (request.url.path.endsWith(key)) return http.Response(jsonEncode(value), 200, headers: {'content-type': 'application/json'});
    }
    return http.Response('not found', 404);
  });
}

/// A replacement of the vault key for [email] that was not finished, with a new Secret Key.
Future<KmRotationJournal> unfinished(String email) async {
  final id = newUuid();
  Future<KmAccount> account(int keyVersion) async {
    final kx1 = await Kx1.generate();
    final sig1 = await Sig1.generate();
    return KmAccount(
      accountId: id,
      keyVersion: keyVersion,
      rootKey: newRootKey(),
      kx1PrivateKey: kx1.privateKey,
      sig1PrivateKey: sig1.privateKey,
      kx1PublicKey: kx1.publicKey,
      sig1PublicKey: sig1.publicKey,
    );
  }

  return KmRotationJournal(
    rotationId: 'rotation',
    createdAt: DateTime.utc(2026),
    oldAccount: await account(1),
    newAccount: await account(2),
    newSecretKey: KmSecretKeyV2.generate(),
    emergencyKeep: const {},
    dropConflicts: false,
    mayBeCopied: false,
    goOnWithout: const {},
  )..email = email;
}

/// The provider's page, which says yes: the trip ends with a code, at the address the core knows (`js/host.dart` turns the
/// extension's own into it).
class YesBrowserAuth extends FakeBrowserAuth {
  @override
  Future<Uri?> authenticate(Uri url, {required String state}) async =>
      Uri(scheme: 'kemlock', host: 'sso', queryParameters: {'code': 'once', 'state': state});
}

/// A server that signs [address] in by SSO and answers no approval request, which it keeps the address of.
({http.Client client, List<Object?> asked, List<String> signedOut}) ssoServer(
  String? address, {
  Map<String, Object? Function(Map<String, Object?> body)> more = const {},
}) {
  final asked = <Object?>[];
  final signedOut = <String>[];
  final answers = <String, Object? Function(Map<String, Object?> body)>{
    '/config': (_) => {
      'server': 'kemlock-server',
      'apiVersions': ['v1'],
      'serverId': newUuid(),
      'domain': 'example.com',
      'version': '1.0.0',
      'features': const <String>['account-keys'],
      'setup': 'complete',
    },
    '/auth/methods': (_) => {
      'methods': ['sso'],
    },
    '/auth/sso/start': (_) => {'authorizationUrl': 'https://id.example.com/authorize', 'providerName': 'Example'},
    '/auth/sso/finish': (_) => {
      'status': 'signed_in',
      'tokens': {
        'accessToken': 'access',
        'expiresIn': 600,
        'refreshToken': 'refresh',
        'refreshExpiresIn': 86400,
        'userId': '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192',
        'deviceId': '6a0c9a52-5b7d-4c1e-8a2b-9d4e6f708192',
      },
    },
    '/account/profile': (_) => address == null ? null : {'email': address, 'hasPassword': false},
    '/auth/device/request': (body) {
      asked.add(body['email']);
      return null;
    },
    ...more,
  };
  final client = MockClient((request) async {
    if (request.url.path.endsWith('/devices/sign-out')) {
      signedOut.add(request.body);
      return http.Response('', 204);
    }
    final answer = answers.entries.where((entry) => request.url.path.endsWith(entry.key)).firstOrNull;
    final body = answer?.value(request.body.isEmpty ? const {} : jsonDecode(request.body) as Map<String, Object?>);
    return http.Response(jsonEncode(body ?? {'title': 'no'}), body == null ? 500 : 200, headers: {'content-type': 'application/json'});
  });
  return (client: client, asked: asked, signedOut: signedOut);
}

/// The real password protocol, noting the secret each sign-in gives it.
class _SpyOpaque implements KmOpaque {
  _SpyOpaque(this.secrets);

  final List<String> secrets;
  final _real = OpaqueKmOpaque();

  @override
  ({Uint8List request, Object state}) start(Uint8List masterKey) {
    secrets.add(b64urlEncode(masterKey));
    return _real.start(masterKey);
  }

  @override
  ({Uint8List finalization, Uint8List exportKey, Uint8List sessionKey}) finish(Object state, Uint8List response) =>
      _real.finish(state, response);

  @override
  ({Uint8List request, Object state}) registerStart(Uint8List masterKey) => _real.registerStart(masterKey);

  @override
  ({Uint8List upload, Uint8List exportKey}) registerFinish(Object state, Uint8List response) => _real.registerFinish(state, response);
}

void main() {
  test('a bad signature is not called a changed server, and a changed key is', () async {
    final identity = await Sig2.generate();
    final client = await spoiledServer(identity);
    final core = await CoreService.start(fakePlatform(MemoryArea(), clientFor: (_) => client), CoreData(publicSuffixList: smallSuffixList));
    await core.call('createVault', [password]);
    const input = {'server': 'https://kemlock.example.com', 'email': 'sam@example.com', 'password': password};

    Future<Object?> problem() async => ((await core.call('signInKlavidor', [input]))! as Map<String, Object?>)['problem'];
    expect(await problem(), 'unreadable');

    final server = Uri.parse('https://kemlock.example.com');
    await core.sync.klavidorPins().pinOpaque2ServerKey(server, identity.publicKey);
    expect(await problem(), 'unreadable');

    // Held to another key than the server now shows
    final old = await Sig2.generate();
    await core.sync.klavidorPins().forgetOpaque2ServerKey(server);
    await core.sync.klavidorPins().pinOpaque2ServerKey(server, old.publicKey);
    expect(await problem(), 'serverIdentity');
  });

  test('a sign-in with no Secret Key tries the one kept aside for the address, then the password alone', () async {
    var tries = 0;
    final client = MockClient((request) async {
      Map<String, Object?>? body;
      var status = 200;
      if (request.url.path.endsWith('/config')) {
        body = {
          'server': 'kemlock-server',
          'apiVersions': ['v1'],
          'serverId': 'id',
          'domain': 'kemlock.example.com',
          'version': '1',
          'features': <Object?>[],
          'setup': 'complete',
        };
      } else if (request.url.path.endsWith('/auth/methods')) {
        body = {
          'methods': ['password'],
        };
      } else if (request.url.path.endsWith('/auth/prelogin')) {
        body = {
          'authProtocolVersion': 1,
          'kdf': {'memoryKib': 65536, 'iterations': 3, 'parallelism': 4, 'salt': b64urlEncode(Uint8List(Argon2idSettings.saltLength))},
        };
      } else if (request.url.path.endsWith('/auth/opaque/start')) {
        tries++;
        status = 401;
        body = {'title': 'no'};
      }
      return http.Response(jsonEncode(body ?? {'title': 'no'}), body == null ? 500 : status, headers: {'content-type': 'application/json'});
    });
    final core = await CoreService.start(fakePlatform(MemoryArea(), clientFor: (_) => client), CoreData(publicSuffixList: smallSuffixList));
    await core.call('createVault', [password]);
    final server = Uri.parse('https://kemlock.example.com');
    const input = {'server': 'https://kemlock.example.com', 'email': 'sam@example.com', 'password': password};
    await core.call('signInKlavidor', [input]);
    expect(tries, 1);

    await core.sync.secretKeys().keepPending(server, 'sam@example.com', KmSecretKeyV2.generate());
    tries = 0;
    await core.call('signInKlavidor', [input]);
    expect(tries, 2, reason: 'with the key kept aside, then without');
  });

  test('the Secret Key of an unfinished replacement is tried first, then what was held', () async {
    final client = MockClient((request) async {
      Map<String, Object?>? body;
      var status = 200;
      if (request.url.path.endsWith('/config')) {
        body = {
          'server': 'kemlock-server',
          'apiVersions': ['v1'],
          'serverId': 'id',
          'domain': 'kemlock.example.com',
          'version': '1',
          'features': <Object?>[],
          'setup': 'complete',
        };
      } else if (request.url.path.endsWith('/auth/methods')) {
        body = {
          'methods': ['password'],
        };
      } else if (request.url.path.endsWith('/auth/prelogin')) {
        body = {
          'authProtocolVersion': 1,
          'kdf': {'memoryKib': 65536, 'iterations': 3, 'parallelism': 4, 'salt': b64urlEncode(Uint8List(Argon2idSettings.saltLength))},
        };
      } else if (request.url.path.endsWith('/auth/opaque/start')) {
        status = 401;
        body = {'title': 'no'};
      }
      return http.Response(jsonEncode(body ?? {'title': 'no'}), body == null ? 500 : status, headers: {'content-type': 'application/json'});
    });
    final core = await CoreService.start(fakePlatform(MemoryArea(), clientFor: (_) => client), CoreData(publicSuffixList: smallSuffixList));
    await core.call('createVault', [password]);
    final secrets = <String>[];
    core.sync.opaque = () => _SpyOpaque(secrets);
    final server = Uri.parse('https://kemlock.example.com');
    final values = SealedValues(core.vault.vault, core.vault.session!);
    final replacement = (await unfinished('sam@example.com')).toJson();
    Future<List<String>> tried() async {
      secrets.clear();
      await core.call('signInKlavidor', [
        {'server': '$server', 'email': 'sam@example.com', 'password': password},
      ]);
      return [...secrets];
    }

    // What each key alone gives the password protocol
    await values.save(keyKlavidorRotation, replacement);
    final replaced = (await tried()).first;
    values.remove(keyKlavidorRotation);
    await core.sync.secretKeys().keep(server, '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192', 'sam@example.com', KmSecretKeyV2.generate());
    final held = (await tried()).single;
    expect(held, isNot(replaced));

    await values.save(keyKlavidorRotation, replacement);
    expect(await tried(), [replaced, held], reason: 'with the replacement’s key, then with the held one');
  });

  test('a sign-in that goes nowhere leaves the key of the working session', () async {
    final core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    final keys = core.vault.platform.deviceKeys as FakeDeviceKeys;
    final tag = deviceKeyTags(core.vault.registry.active).first;
    final inUse = await keys.create(tag);
    await SealedValues(core.vault.vault, core.vault.session!).save(keyKlavidorSession, {
      'userId': '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192',
      'deviceId': '6a0c9a52-5b7d-4c1e-8a2b-9d4e6f708192',
      'tokens': <String, Object?>{},
      'deviceKey': {'protection': 'browser', 'tag': tag},
    });
    // The server answers 404 to everything: the sign-in fails once its key is made
    await core.call('signInKlavidor', [
      {'server': 'https://kemlock.example.com', 'email': 'sam@example.com', 'password': password},
    ]);
    expect(keys.keys[tag], same(inUse));
  });

  group('after SSO, another device is asked to approve', () {
    Future<List<Object?>> askedFor({String? typed, String? address}) async {
      final server = ssoServer(address);
      final fake = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
      final core = await CoreService.start(
        CorePlatform(
          storage: fake.storage,
          clientFor: fake.clientFor,
          deviceKeys: fake.deviceKeys,
          browserAuth: YesBrowserAuth(),
          ssoRedirect: Uri.parse('https://klavidorid.chromiumapp.org/'),
          browser: fake.browser,
          sessionKey: fake.sessionKey,
          version: fake.version,
          clock: fake.clock,
        ),
        CoreData(publicSuffixList: smallSuffixList, wordList: File('data/eff_large_wordlist.txt').readAsStringSync()),
      );
      await core.call('createVault', [password]);
      await core.call('signInKlavidorSso', [
        {'server': 'https://kemlock.example.com', 'email': ?typed},
      ]);
      return server.asked;
    }

    test('for the account that signed in, when no address was typed', () async {
      expect(await askedFor(address: 'ada@example.com'), ['ada@example.com']);
    });

    test('for the account that signed in, when another address was typed', () async {
      expect(await askedFor(typed: 'sam@example.com', address: 'ada@example.com'), ['ada@example.com']);
    });

    test('for the address that was typed, when the server gives none', () async {
      expect(await askedFor(typed: 'sam@example.com'), ['sam@example.com']);
    });

    test('for nobody, when there is no address at all', () async {
      expect(await askedFor(), isEmpty);
    });
  });

  test('a Secret Key typed with the master password goes with that try alone', () async {
    final server = ssoServer(
      'ada@example.com',
      more: {
        '/auth/prelogin': (_) => {
          'authProtocolVersion': 1,
          'kdf': {'memoryKib': 65536, 'iterations': 3, 'parallelism': 4, 'salt': b64urlEncode(Uint8List(Argon2idSettings.saltLength))},
        },
      },
    );
    final fake = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
    final core = await CoreService.start(
      CorePlatform(
        storage: fake.storage,
        clientFor: fake.clientFor,
        deviceKeys: fake.deviceKeys,
        browserAuth: YesBrowserAuth(),
        ssoRedirect: Uri.parse('https://klavidorid.chromiumapp.org/'),
        browser: fake.browser,
        sessionKey: fake.sessionKey,
        version: fake.version,
        clock: fake.clock,
      ),
      CoreData(publicSuffixList: smallSuffixList),
    );
    await core.call('createVault', [password]);
    // The address is never tried with the password alone, so a try that sends no key is seen as one
    await core.sync.secretKeys().pinSecretKeyVersion(Uri.parse('https://kemlock.example.com'), 'ada@example.com', 2);
    await core.call('signInKlavidorSso', [
      {'server': 'https://kemlock.example.com'},
    ]);
    Future<Object?> byPassword(String? secretKey) async =>
        ((await core.call('answerStep', [
              {'step': 'masterPassword', 'password': password, 'secretKey': ?secretKey},
            ]))!
            as Map<String, Object?>)['problem'];

    expect(await byPassword(KmSecretKeyV2.generate().format()), isNot('secretKeyRequired'));
    expect(await byPassword(null), 'secretKeyRequired');
  });

  group('a sign-in that stops after the server gave tokens', () {
    Future<({CoreService core, List<String> signedOut, Map<String, Object?> step})> signIn({bool approval = true}) async {
      final server = ssoServer('ada@example.com');
      final fake = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
      final core = await CoreService.start(
        CorePlatform(
          storage: fake.storage,
          clientFor: fake.clientFor,
          deviceKeys: fake.deviceKeys,
          browserAuth: YesBrowserAuth(),
          ssoRedirect: Uri.parse('https://klavidorid.chromiumapp.org/'),
          browser: fake.browser,
          sessionKey: fake.sessionKey,
          version: fake.version,
          clock: fake.clock,
        ),
        // With the word list, another device is asked, which this server fails at; without it, the master password is asked
        CoreData(publicSuffixList: smallSuffixList, wordList: approval ? File('data/eff_large_wordlist.txt').readAsStringSync() : null),
      );
      await core.call('createVault', [password]);
      final step = await core.call('signInKlavidorSso', [
        {'server': 'https://kemlock.example.com'},
      ]);
      // The session is ended without the answer waiting for it
      await pumpEventQueue();
      return (core: core, signedOut: server.signedOut, step: step! as Map<String, Object?>);
    }

    test('signs that session out when a later request fails', () async {
      final result = await signIn();
      expect(result.step['step'], 'error');
      expect(result.signedOut, hasLength(1));
      expect(result.signedOut.single, contains('6a0c9a52-5b7d-4c1e-8a2b-9d4e6f708192'));
    });

    test('signs that session out when the person leaves it', () async {
      final result = await signIn(approval: false);
      expect(result.step['step'], 'masterPassword');
      expect(result.signedOut, isEmpty);
      await result.core.call('cancelSignIn');
      await pumpEventQueue();
      expect(result.signedOut, hasLength(1));
      // Cancelling again, with nothing waiting, asks the server nothing
      await result.core.call('cancelSignIn');
      await pumpEventQueue();
      expect(result.signedOut, hasLength(1));
    });
  });

  group('an account signed in to, whose keys a test made', () {
    const userId = '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192';
    const tokens = {
      'accessToken': 'access',
      'expiresIn': 600,
      'refreshToken': 'refresh',
      'refreshExpiresIn': 86400,
      'userId': userId,
      'deviceId': '6a0c9a52-5b7d-4c1e-8a2b-9d4e6f708192',
    };

    Future<CoreService> start(http.Client client, {KmPasskeyAsserter? passkeys, String? wordList}) async {
      final fake = fakePlatform(MemoryArea(), clientFor: (_) => client);
      final core = await CoreService.start(
        CorePlatform(
          storage: fake.storage,
          clientFor: fake.clientFor,
          deviceKeys: fake.deviceKeys,
          browserAuth: YesBrowserAuth(),
          ssoRedirect: Uri.parse('https://klavidorid.chromiumapp.org/'),
          browser: fake.browser,
          sessionKey: fake.sessionKey,
          version: fake.version,
          clock: fake.clock,
          passkeys: passkeys,
        ),
        CoreData(publicSuffixList: smallSuffixList, wordList: wordList),
      );
      await core.call('createVault', [password]);
      return core;
    }

    Future<Map<String, Object?>> ask(CoreService core, String name, Map<String, Object?> input) async =>
        (await core.call(name, [input]))! as Map<String, Object?>;

    /// The account keys of [root], as the server lists them.
    Future<Map<String, Object?>> material(Uint8List root) async {
      final accountId = uuidBytes(userId);
      final kx1 = await Kx1.generate();
      final sig1 = await Sig1.generate();
      final bundle = KeyBundle(accountId: accountId, keyVersion: 1, kx1PublicKey: kx1.publicKey, sig1PublicKey: sig1.publicKey);
      final keys = AccountKeys.fromRoot(root);
      final sealed = await sealDualPrivateKeys(
        privateKeysKey: keys.privateKeysKey,
        accountId: accountId,
        keyVersion: 1,
        kx1PrivateKey: kx1.privateKey,
        sigPrivateKey: sig1.privateKey,
        sigSuite: SigSuite.sig1,
      );
      keys.dispose();
      return {
        'keyVersion': 1,
        'publicBundle': b64urlEncode(bundle.bytes),
        'bundleSignature': b64urlEncode(await signBundle(bundle, sig1.privateKey)),
        'sealedPrivateKeys': b64urlEncode(sealed),
      };
    }

    /// A passkey sign-in with an old copy of the root key, up to the fingerprint it asks for.
    Future<({CoreService core, List<String> signedOut, Map<String, Object?> step, String fingerprint})> oldCopy({
      required bool hasPassword,
      String? typed,
    }) async {
      final root = newRootKey();
      final prf = Uint8List.fromList(List.filled(32, 5));
      final credential = Uint8List.fromList(List.filled(16, 9));
      final wrapped = await wrapRootWithPrf(
        prfOutput: prf,
        credentialId: credential,
        accountId: uuidBytes(userId),
        keyVersion: 1,
        rootKey: root,
      );
      final keys = await material(root);
      final server = ssoServer(
        'ada@example.com',
        more: {
          '/auth/passkey/options': (_) => {
            'challenge': 'sealed',
            'options': {'challenge': b64urlEncode(Uint8List(32)), 'rpId': 'kemlock.example.com'},
          },
          '/auth/passkey/verify': (_) => {
            'tokens': tokens,
            'passkeyId': 'pk1',
            'keyVersion': 1,
            'prf': {'wrappedKey': b64urlEncode(wrapped), 'keyVersion': 1},
          },
          '/account/keys': (_) => keys,
          '/account/profile': (_) => {'email': 'ada@example.com', 'hasPassword': hasPassword},
        },
      );
      final core = await start(server.client, passkeys: _Passkeys(credential, prf));
      if (typed != null) {
        // The typed address is another account's, known here and pinned
        final home = Uri.parse('https://kemlock.example.com');
        await core.sync.secretKeys().alias(home, typed, '0b0b0b0b-5b7d-4c1e-8a2b-9d4e6f708192');
        await core.sync.klavidorPins().pinAuthProtocolVersion(home, typed, 2);
      }
      final step = await ask(core, 'signInKlavidorPasskey', {'server': 'https://kemlock.example.com', 'email': ?typed});
      final bundle = KeyBundle.parse(b64urlDecode(keys['publicBundle']! as String));
      return (core: core, signedOut: server.signedOut, step: step, fingerprint: bundle.fingerprintDigits);
    }

    test('an old passkey copy that opened the vault is noted, though it could not be replaced', () async {
      // This server takes no copy of the new kind, so the old one stays
      final result = await oldCopy(hasPassword: true);
      final groups = result.fingerprint.split(' ');
      await ask(result.core, 'answerStep', {
        'step': 'compare',
        'groups': [for (final group in result.step['asked']! as List<Object?>) groups[(group! as int) - 1]],
      });
      expect(await vaultKeyOffer(result.core.sync.sealedValues(), userId, 1), 'oldCopy');
      await pumpEventQueue();
    });

    test('a passkey’s copy still under the held Secret Key opens while a replacement is unfinished, with nothing asked', () async {
      final root = newRootKey();
      final prf = Uint8List.fromList(List.filled(32, 5));
      final credential = Uint8List.fromList(List.filled(16, 9));
      final held = KmSecretKeyV2.generate();
      final wrapped = await wrapRootWithPrfV2(
        prfOutput: prf,
        secretKey: held.bytes,
        credentialId: credential,
        accountId: uuidBytes(userId),
        keyVersion: 1,
        rootKey: root,
      );
      final keys = await material(root);
      final server = ssoServer(
        'ada@example.com',
        more: {
          '/auth/passkey/options': (_) => {
            'challenge': 'sealed',
            'options': {'challenge': b64urlEncode(Uint8List(32)), 'rpId': 'kemlock.example.com'},
          },
          '/auth/passkey/verify': (_) => {
            'tokens': tokens,
            'passkeyId': 'pk1',
            'keyVersion': 1,
            'prf': {'wrappedKey': b64urlEncode(wrapped), 'keyVersion': 1, 'wrapVersion': 2},
          },
          '/account/keys': (_) => keys,
          '/account/profile': (_) => {'email': 'ada@example.com', 'hasPassword': true},
        },
      );
      final core = await start(server.client, passkeys: _Passkeys(credential, prf));
      final address = Uri.parse('https://kemlock.example.com');
      await core.sync.secretKeys().keep(address, userId, 'ada@example.com', held, keyVersion: 1);
      await SealedValues(core.vault.vault, core.vault.session!).save(keyKlavidorRotation, (await unfinished('ada@example.com')).toJson());

      final step = await ask(core, 'signInKlavidorPasskey', {'server': address.toString(), 'email': 'ada@example.com'});
      expect(step['step'], isNot('secretKey'));
      expect(step['problem'], isNull);
      expect(await core.sync.secretKeys().loadSecretKeyV2(address, userId), held);
      await pumpEventQueue();
    });

    test('a Secret Key the person never typed isn’t called the one they gave', () async {
      final root = newRootKey();
      final prf = Uint8List.fromList(List.filled(32, 5));
      final credential = Uint8List.fromList(List.filled(16, 9));
      // The copy is under a key this browser doesn't have, and another one is held here
      final wrapped = await wrapRootWithPrfV2(
        prfOutput: prf,
        secretKey: KmSecretKeyV2.generate().bytes,
        credentialId: credential,
        accountId: uuidBytes(userId),
        keyVersion: 1,
        rootKey: root,
      );
      final keys = await material(root);
      final kit = await makeRecoveryKit(rootKey: root, accountId: uuidBytes(userId), keyVersion: 1);
      final server = ssoServer(
        'ada@example.com',
        more: {
          '/auth/passkey/options': (_) => {
            'challenge': 'sealed',
            'options': {'challenge': b64urlEncode(Uint8List(32)), 'rpId': 'kemlock.example.com'},
          },
          '/auth/passkey/verify': (_) => {
            'tokens': tokens,
            'passkeyId': 'pk1',
            'keyVersion': 1,
            'prf': {'wrappedKey': b64urlEncode(wrapped), 'keyVersion': 1, 'wrapVersion': 2},
          },
          '/account/keys': (_) => keys,
          '/account/profile': (_) => {'email': 'ada@example.com', 'hasPassword': false},
          '/account/recovery-kit': (_) => {
            'kitId': kit.kitId,
            'wrappedKey': b64urlEncode(kit.wrappedKey),
            'keyVersion': 1,
            'current': true,
          },
        },
      );
      final core = await start(server.client, passkeys: _Passkeys(credential, prf));
      final address = Uri.parse('https://kemlock.example.com');
      await core.sync.secretKeys().keep(address, userId, 'ada@example.com', KmSecretKeyV2.generate(), keyVersion: 1);

      final asked = await ask(core, 'signInKlavidorPasskey', {'server': address.toString(), 'email': 'ada@example.com'});
      expect(asked['step'], 'secretKey');
      // Passed over with nothing typed, and the account opened with its Recovery Kit
      await ask(core, 'answerStep', {'step': 'secretKey', 'secretKey': ''});
      final done = await ask(core, 'answerStep', {'step': 'recoveryKit', 'pieces': kit.pieces.sublist(0, 2)});
      expect(done['step'], 'done');
      expect(done['notices'], contains('secretKeyNeeded'));
      expect(done['notices'], isNot(contains('secretKeyWrong')));
      await pumpEventQueue();
    });

    /// A server that takes [password], with [secretKey] when the account has one. While [busy], a change of the account is
    /// still being written, and the sign-in's last step says so. [tried] counts the sign-ins started.
    Future<({http.Client client, List<Uint8List> tried})> passwordServer({KmSecretKeyV2? secretKey, bool busy = false}) async {
      final salt = Uint8List.fromList(List.filled(Argon2idSettings.saltLength, 1));
      final master = await deriveMasterKey(password, salt);
      final secret = secretKey == null ? master : derive2skdAuthSecretV3(passwordKey: master, secretKey: secretKey.bytes, salt: salt);
      final record = RotationOpaque.record(secret);
      final exportKey = RotationOpaque().registerFinish(Uint8List.fromList(secret), Uint8List(0)).exportKey;
      final root = newRootKey();
      final wrapped = secretKey == null
          ? await wrapRootWithPassword(masterKey: master, exportKey: exportKey, accountId: uuidBytes(userId), keyVersion: 1, rootKey: root)
          : await wrapRootWithPasswordV3(
              passwordKey: master,
              secretKey: secretKey.bytes,
              exportKey: exportKey,
              accountId: uuidBytes(userId),
              keyVersion: 1,
              rootKey: root,
            );
      final keys = {...await material(root), 'wrappedRootKey': b64urlEncode(wrapped)};
      final tried = <Uint8List>[];
      Map<String, Object?> config() => {
        'server': 'kemlock-server',
        'apiVersions': ['v1'],
        'serverId': 'id',
        'domain': 'kemlock.example.com',
        'version': '1',
        'features': const <String>['account-keys'],
        'setup': 'complete',
      };
      final client = MockClient((request) async {
        final path = request.url.path;
        final body = request.body.isEmpty ? const <String, Object?>{} : jsonDecode(request.body) as Map<String, Object?>;
        http.Response json(Object? value, [int status = 200]) =>
            http.Response(jsonEncode(value), status, headers: {'content-type': 'application/json'});
        if (path.endsWith('/config')) return json(config());
        if (path.endsWith('/auth/methods')) {
          return json({
            'methods': ['password'],
          });
        }
        if (path.endsWith('/auth/prelogin')) {
          return json({
            'authProtocolVersion': 1,
            if (secretKey != null) 'secretKeyVersion': 2,
            'kdf': {'memoryKib': 65536, 'iterations': 3, 'parallelism': 4, 'salt': b64urlEncode(salt)},
          });
        }
        if (path.endsWith('/auth/opaque/start')) {
          final sent = b64urlDecode(body['request']! as String);
          tried.add(sent);
          if (b64urlEncode(sent) != b64urlEncode(record)) return json({'title': 'no'}, 401);
          return json({'response': b64urlEncode(RotationOpaque.response(record)), 'loginState': 'LS'});
        }
        if (path.endsWith('/auth/opaque/finish')) {
          if (busy) return json({'type': 'urn:kemlock:problem:account-busy'}, 503);
          return json({'status': 'signed_in', 'tokens': tokens});
        }
        if (path.endsWith('/account/keys')) return json(keys);
        if (path.endsWith('/account/profile')) return json({'email': 'ada@example.com', 'hasPassword': true});
        return json({'title': 'no'}, 404);
      });
      return (client: client, tried: tried);
    }

    Future<CoreService> passwordCore(http.Client client) async {
      final core = await start(client);
      core.sync.opaque = RotationOpaque.new;
      return core;
    }

    const signIn = {'server': 'https://kemlock.example.com', 'email': 'ada@example.com', 'password': password};
    final home = Uri.parse('https://kemlock.example.com');

    test('every key kept aside is tried, and the one the account has is kept', () async {
      final older = KmSecretKeyV2.generate();
      final server = await passwordServer(secretKey: older);
      final core = await passwordCore(server.client);
      await core.sync.secretKeys().keepPending(home, 'ada@example.com', older);
      await core.sync.secretKeys().keepPending(home, 'ada@example.com', KmSecretKeyV2.generate());

      final step = await ask(core, 'signInKlavidor', signIn);

      expect(step['step'], 'done');
      expect(server.tried, hasLength(2), reason: 'the newest, then the one before');
      expect(await core.sync.secretKeys().loadSecretKeyV2(home, userId), older);
      expect(await core.sync.secretKeys().pendingKeys(home, 'ada@example.com'), isEmpty);
      await pumpEventQueue();
    });

    test('keys kept aside for an account that turns out to have none are dropped', () async {
      final server = await passwordServer();
      final core = await passwordCore(server.client);
      await core.sync.secretKeys().keepPending(home, 'ada@example.com', KmSecretKeyV2.generate());
      await core.sync.secretKeys().keepPending(home, 'ada@example.com', KmSecretKeyV2.generate());

      final step = await ask(core, 'signInKlavidor', signIn);

      expect(step['step'], 'done');
      expect(server.tried, hasLength(3), reason: 'each kept key, then the password alone');
      expect(await core.sync.secretKeys().pendingKeys(home, 'ada@example.com'), isEmpty);
      await pumpEventQueue();
    });

    test('after a restore, an account with no Secret Key opens with the password alone, and the held key is set aside', () async {
      final held = KmSecretKeyV2.generate();
      final server = await passwordServer();
      final core = await passwordCore(server.client);
      await core.sync.secretKeys().keep(home, userId, 'ada@example.com', held);
      await core.sync.secretKeys().forgetServerProof(home, 'ada@example.com');

      final step = await ask(core, 'signInKlavidor', signIn);

      expect(step['step'], 'done');
      expect(server.tried, hasLength(2), reason: 'with the held key, then without');
      expect(await core.sync.secretKeys().loadSecretKeyV2(home, userId), isNull);
      expect(await core.sync.secretKeys().pendingKeys(home, 'ada@example.com'), [held]);
      await pumpEventQueue();
    });

    test('a password typed wrong after a restore is not called a missing key, and a pin ends the try without it', () async {
      var tried = 0;
      final client = MockClient((request) async {
        http.Response json(Object? value, [int status = 200]) =>
            http.Response(jsonEncode(value), status, headers: {'content-type': 'application/json'});
        final path = request.url.path;
        if (path.endsWith('/config')) {
          return json({
            'server': 'kemlock-server',
            'apiVersions': ['v1'],
            'serverId': 'id',
            'domain': 'kemlock.example.com',
            'version': '1',
            'features': const <String>[],
            'setup': 'complete',
          });
        }
        if (path.endsWith('/auth/methods')) {
          return json({
            'methods': ['password'],
          });
        }
        if (path.endsWith('/auth/prelogin')) {
          return json({
            'authProtocolVersion': 1,
            'kdf': {'memoryKib': 65536, 'iterations': 3, 'parallelism': 4, 'salt': b64urlEncode(Uint8List(Argon2idSettings.saltLength))},
          });
        }
        if (path.endsWith('/auth/opaque/start')) {
          tried++;
          // A server proof that doesn't verify, as for a password typed wrong
          return json({'response': b64urlEncode(Uint8List(32)), 'loginState': 'LS'});
        }
        return json({'title': 'no'}, 404);
      });
      final core = await passwordCore(client);
      final keys = core.sync.secretKeys();
      await keys.keep(home, userId, 'ada@example.com', KmSecretKeyV2.generate());
      await keys.forgetServerProof(home, 'ada@example.com');

      expect((await ask(core, 'signInKlavidor', signIn))['problem'], 'wrongPasswordOrReplacedKey');
      expect(tried, 2, reason: 'with the held key, then without');

      // A key added since: the account has one
      await keys.pinSecretKeyVersion(home, 'ada@example.com', 2);
      tried = 0;
      expect((await ask(core, 'signInKlavidor', signIn))['problem'], 'wrongPasswordOrReplacedKey');
      expect(tried, 1);
    });

    test('a server still saving a change of the account says to try again, and nothing is dropped', () async {
      final key = KmSecretKeyV2.generate();
      final server = await passwordServer(secretKey: key, busy: true);
      final core = await passwordCore(server.client);
      await core.sync.secretKeys().keepPending(home, 'ada@example.com', key);

      final step = await ask(core, 'signInKlavidor', signIn);

      expect((step['step'], step['problem']), ('error', 'accountBusy'));
      expect(server.tried, hasLength(1));
      expect(await core.sync.secretKeys().pendingKeys(home, 'ada@example.com'), [key]);
    });

    test('a fingerprint that is not the account’s ends the sign-in and its session', () async {
      final result = await oldCopy(hasPassword: false);
      expect(result.step['step'], 'compare');
      expect(result.step['mayHaveNothing'], isTrue);
      final refused = await ask(result.core, 'answerStep', {'step': 'rejectCompare'});
      expect(refused['problem'], 'approvalMismatch');
      await pumpEventQueue();
      expect(result.signedOut, isNotEmpty);
      await expectLater(
        result.core.call('answerStep', [
          {'step': 'compareNothing'},
        ]),
        throwsA(isA<CoreFailure>()),
      );
    });

    test('the pins of a typed address say nothing of another account its passkey signs in', () async {
      final result = await oldCopy(hasPassword: false, typed: 'sam@example.com');
      expect(result.step['step'], 'compare');
      expect(result.step['mayHaveNothing'], isTrue);
      await result.core.call('cancelSignIn');
      await pumpEventQueue();
    });

    test('an account with a password is not offered to compare with nothing', () async {
      final result = await oldCopy(hasPassword: true);
      expect(result.step['step'], 'compare');
      expect(result.step, isNot(contains('mayHaveNothing')));
      await expectLater(
        result.core.call('answerStep', [
          {'step': 'compareNothing'},
        ]),
        throwsA(isA<CoreFailure>()),
      );
      await result.core.call('cancelSignIn');
      await pumpEventQueue();
    });

    test('a second step taken after an approval that then opens nothing ends the sign-in', () async {
      final text = File('data/eff_large_wordlist.txt').readAsStringSync();
      final words = parseWordList(text);
      final root = newRootKey();
      const requestId = '7d1e4c8a-2f3b-4a6d-9c10-8b5e3f2a1d00';
      late Uint8List asking;
      late Uint8List sealed;
      final server = ssoServer(
        'ada@example.com',
        more: {
          '/auth/device/request': (body) {
            asking = b64urlDecode(body['publicKey']! as String);
            return {'requestId': requestId, 'phrase': approvalPhrase(asking, words), 'expiresAt': '2099-01-01T00:00:00Z'};
          },
          '/auth/device/request/$requestId': (_) => {'status': 'approved', 'sealedKey': b64urlEncode(sealed), 'accountId': userId},
          '/auth/device/challenge': (_) => {'challenge': 'device'},
          '/auth/device/verify': (_) => {
            'status': 'two_factor_required',
            'challenge': 'second',
            'methods': ['totp'],
          },
          '/auth/two-factor': (_) => tokens,
        },
      );
      final core = await start(server.client, wordList: text);
      final asked = await ask(core, 'signInKlavidorSso', {'server': 'https://kemlock.example.com'});
      expect(asked['step'], 'approval');
      sealed = await sealBox(asking, root, context: SealContext.deviceApproval, aad: approvalAad(userId, requestId));
      final owed = await ask(core, 'answerStep', {'step': 'approval', 'requestId': requestId});
      expect(owed['step'], 'second');
      final code = {'step': 'second', 'method': 'authenticator', 'code': '123456', 'remember': false};
      // The code is taken and the account’s keys can't be read
      expect((await ask(core, 'answerStep', code))['step'], 'error');
      expect(await ask(core, 'answerStep', code), {'step': 'error', 'problem': 'approvalExpired'});
    });
  });

  group('a Recovery Kit that opens an account', () {
    const userId = '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192';

    /// Signs in by SSO and opens with a kit made at [kitVersion], on a server whose account keys say version
    /// [accountVersion]. The private keys are sealed under the root key the kit holds, so they open whatever the two versions
    /// are. [copy] is the server's sealed copy of the account's Secret Key, and [before] runs once the vault is made.
    Future<Map<String, Object?>> openWithKit(
      int kitVersion, {
      int accountVersion = 1,
      KmSecretKeyV2? copy,
      Future<void> Function(CoreService core)? before,
      Future<void> Function(CoreService core)? after,
    }) async {
      final root = newRootKey();
      final accountId = uuidBytes(userId);
      final kx1 = await Kx1.generate();
      final sig1 = await Sig1.generate();
      final bundle = KeyBundle(
        accountId: accountId,
        keyVersion: accountVersion,
        kx1PublicKey: kx1.publicKey,
        sig1PublicKey: sig1.publicKey,
      );
      final keys = AccountKeys.fromRoot(root);
      final sealed = await sealDualPrivateKeys(
        privateKeysKey: keys.privateKeysKey,
        accountId: accountId,
        keyVersion: accountVersion,
        kx1PrivateKey: kx1.privateKey,
        sigPrivateKey: sig1.privateKey,
        sigSuite: SigSuite.sig1,
      );
      keys.dispose();
      final signature = await signBundle(bundle, sig1.privateKey);
      final kit = await makeRecoveryKit(rootKey: root, accountId: accountId, keyVersion: kitVersion);
      final sealedCopy = copy == null
          ? null
          : await sealSecretKey(rootKey: root, accountId: accountId, keyVersion: accountVersion, secretKey: copy);
      final server = ssoServer(
        'ada@example.com',
        more: {
          '/account/recovery-kit': (_) => {
            'kitId': kit.kitId,
            'keyVersion': kitVersion,
            'wrappedKey': b64urlEncode(kit.wrappedKey),
            'current': true,
          },
          '/account/keys': (_) => {
            'keyVersion': accountVersion,
            'publicBundle': b64urlEncode(bundle.bytes),
            'bundleSignature': b64urlEncode(signature),
            'sealedPrivateKeys': b64urlEncode(sealed),
            if (sealedCopy != null) 'sealedSecretKey': b64urlEncode(sealedCopy),
          },
        },
      );
      final fake = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
      final core = await CoreService.start(
        CorePlatform(
          storage: fake.storage,
          clientFor: fake.clientFor,
          deviceKeys: fake.deviceKeys,
          browserAuth: YesBrowserAuth(),
          ssoRedirect: Uri.parse('https://klavidorid.chromiumapp.org/'),
          browser: fake.browser,
          sessionKey: fake.sessionKey,
          version: fake.version,
          clock: fake.clock,
        ),
        CoreData(publicSuffixList: smallSuffixList),
      );
      await core.call('createVault', [password]);
      await before?.call(core);
      final signedIn = await core.call('signInKlavidorSso', [
        {'server': 'https://kemlock.example.com'},
      ]);
      expect((signedIn! as Map<String, Object?>)['step'], 'masterPassword');
      final step = await core.call('answerStep', [
        {
          'step': 'recoveryKit',
          'pieces': [kit.pieces[0], kit.pieces[1]],
        },
      ]);
      await after?.call(core);
      return step! as Map<String, Object?>;
    }

    final server = Uri.parse('https://kemlock.example.com');

    test('refuses a new master password made of the account’s own address', () async {
      await openWithKit(
        1,
        after: (core) async {
          await expectLater(
            core.call('account', [
              <String, Object?>{'op': 'changePassword', 'current': 'the old one', 'next': 'ada@example.com ada'},
            ]),
            throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'weakPassword')),
          );
        },
      );
    });

    test('keeps the account’s own Secret Key, never the one held for another account', () async {
      final theirs = KmSecretKeyV2.generate();
      final others = KmSecretKeyV2.generate();
      Future<void> holdOthers(CoreService core) => core.sync.secretKeys().keep(server, 'other-user', 'bob@example.com', others);

      // The server keeps no copy: nothing proves a key, so nothing is kept for the account
      await openWithKit(
        1,
        before: holdOthers,
        after: (core) async {
          expect(await core.sync.secretKeys().forEmail(server, 'ada@example.com'), isNull);
          expect((await core.sync.secretKeys().forEmail(server, 'bob@example.com'))?.format(), others.format());
        },
      );
      final done = await openWithKit(
        1,
        copy: theirs,
        before: holdOthers,
        after: (core) async {
          expect((await core.sync.secretKeys().forEmail(server, 'ada@example.com'))?.format(), theirs.format());
          expect((await core.sync.secretKeys().forEmail(server, 'bob@example.com'))?.format(), others.format());
        },
      );
      expect(done['notices'], isNot(contains('copyDiffers')));
    });

    test('takes the key that replaced the held one with the account’s keys, and keeps the held one otherwise', () async {
      final old = KmSecretKeyV2.generate();
      final next = KmSecretKeyV2.generate();
      Future<void> holdOld(CoreService core) => core.sync.secretKeys().keep(server, userId, 'ada@example.com', old, keyVersion: 1);

      final same = await openWithKit(
        1,
        copy: next,
        before: holdOld,
        after: (core) async {
          expect((await core.sync.secretKeys().forEmail(server, 'ada@example.com'))?.format(), old.format());
        },
      );
      expect(same['notices'], contains('copyDiffers'));

      final replaced = await openWithKit(
        2,
        accountVersion: 2,
        copy: next,
        before: holdOld,
        after: (core) async {
          expect((await core.sync.secretKeys().forEmail(server, 'ada@example.com'))?.format(), next.format());
          expect(await core.sync.secretKeys().secretKeyKeyVersion(server, userId), 2);
        },
      );
      expect(replaced['notices'], contains('replaced'));
    });

    test('only at the account’s own key version', () async {
      expect((await openWithKit(2))['problem'], 'kitStale');
      expect((await openWithKit(1))['problem'], isNot(anyOf('kitStale', 'kitWrong', 'unreadable')));
    });
  });

  group('what a refusal is called', () {
    /// A server that ends SSO with [status] and [body], and refuses every second step.
    Future<CoreService> core(int status, Map<String, Object?> body) async {
      final signedIn = ssoServer('ada@example.com').client;
      final client = MockClient((request) async {
        final path = request.url.path;
        if (path.endsWith('/auth/sso/finish')) {
          return http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});
        }
        if (path.endsWith('/auth/two-factor')) {
          return http.Response(
            jsonEncode({'type': 'urn:kemlock:problem:unauthorized'}),
            401,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response.fromStream(await signedIn.send(http.Request(request.method, request.url)..body = request.body));
      });
      final fake = fakePlatform(MemoryArea(), clientFor: (_) => client);
      final core = await CoreService.start(
        CorePlatform(
          storage: fake.storage,
          clientFor: fake.clientFor,
          deviceKeys: fake.deviceKeys,
          browserAuth: YesBrowserAuth(),
          ssoRedirect: Uri.parse('https://klavidorid.chromiumapp.org/'),
          browser: fake.browser,
          sessionKey: fake.sessionKey,
          version: fake.version,
          clock: fake.clock,
        ),
        CoreData(publicSuffixList: smallSuffixList),
      );
      await core.call('createVault', [password]);
      return core;
    }

    Future<Map<String, Object?>> signIn(CoreService core) async =>
        (await core.call('signInKlavidorSso', [
              {'server': 'https://kemlock.example.com'},
            ]))!
            as Map<String, Object?>;

    test('the reason the server names, not a wrong password', () async {
      final step = await signIn(await core(403, {'type': 'urn:kemlock:problem:account-disabled'}));
      expect(step, {'step': 'error', 'problem': 'accountDisabled'});
      expect((await signIn(await core(403, {'type': 'urn:kemlock:problem:sso-no-account'})))['problem'], 'ssoNoAccount');
    });

    test('a wrong code, not a session that ended', () async {
      final service = await core(200, {
        'status': 'two_factor_required',
        'challenge': 'sealed',
        'methods': ['totp'],
      });
      expect((await signIn(service))['step'], 'second');
      final step = await service.call('answerStep', [
        {'step': 'second', 'method': 'authenticator', 'code': '000000', 'remember': false},
      ]);
      expect(step, {'step': 'error', 'problem': 'wrongCode'});
    });

    test('something both languages have words for, whatever stops a sign-in', () {
      for (final language in ['en', 'fr']) {
        final words = {
          for (final part in ['app/$language', 'parts/account.$language', 'parts/signin.$language'])
            ...jsonDecode(File('../locales/$part.json').readAsStringSync()) as Map<String, Object?>,
        };
        for (final problem in [for (final issue in KmSignInIssue.values) issue.name, 'wrongCode', 'rateLimited']) {
          expect(words, contains('sync_problem_$problem'), reason: language);
        }
      }
    });
  });

  test('the groups of a fingerprint that are asked for are left out of what the page is given', () {
    const fingerprint = '11111 22222 33333 44444 55555 66666 77777 88888 99999 00000 12345 67890';
    expect(maskedFingerprint(fingerprint, [1, 12]), '..... 22222 33333 44444 55555 66666 77777 88888 99999 00000 12345 .....');
    expect(maskedFingerprint(fingerprint, [4, 9]), '11111 22222 33333 ..... 55555 66666 77777 88888 ..... 00000 12345 67890');
  });
}

/// A passkey that answers with [prf].
class _Passkeys implements KmPasskeyAsserter {
  _Passkeys(this.credential, this.prf);

  final Uint8List credential;
  final Uint8List prf;

  @override
  Future<KmPasskeyAssertion> assertion(KmPasskeyOptions options, Uint8List prfInput, Uri server) async => KmPasskeyAssertion(
    credentialId: credential,
    authenticatorData: Uint8List(37),
    clientData: Uint8List.fromList(utf8.encode('{}')),
    signature: Uint8List(64),
    prfOutput: Uint8List.fromList(prf),
  );
}
