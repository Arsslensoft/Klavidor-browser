// Making an account (docs/crypto.md, "Master key", "The root key" and the web vault's `registerAccount`): the master key from the
// password, OPAQUE's registration in two requests, a new root key wrapped under the password and a Secret Key made on this device,
// and the account's key pairs, bundle and sealed private keys, all sent by the registration's finish. The password and the Secret
// Key go nowhere but into the key derivation; the server is given of the key only a copy sealed under the root key.
//
// A server that lists `opaque2` and signs in with `signIn: 2` gets an `opaque2` account (`/kem/v2/auth/register/*`,
// docs/opaque2-pq-spec.md 4.12), else an `opaque1` one (`/kem/v1/accounts/register/*`). Signing up remembers nothing of the
// server: the sign-in that follows does.
import 'dart:typed_data';

import 'package:klavidor_core/core/ids.dart';
import 'package:klavidor_core/crypto/account/argon2id.dart';
import 'package:klavidor_core/crypto/account/bundle.dart';
import 'package:klavidor_core/crypto/account/encoding.dart';
import 'package:klavidor_core/crypto/account/keys.dart';
import 'package:klavidor_core/crypto/account/kx1.dart';
import 'package:klavidor_core/crypto/account/password_wrap.dart';
import 'package:klavidor_core/crypto/account/private_keys.dart';
import 'package:klavidor_core/crypto/account/secret_key.dart';
import 'package:klavidor_core/crypto/account/secret_key_copy.dart';
import 'package:klavidor_core/crypto/account/sig1.dart';
import 'package:klavidor_core/crypto/bytes.dart';
import 'package:klavidor_core/crypto/opaque/opaque2_client.dart' show Opaque2RegistrationState, opaque2CredentialId;
import 'package:klavidor_core/crypto/opaque/opaque_client.dart' show OpaqueException;
import 'package:klavidor_core/features/sync/klavidor/km_api.dart';
import 'package:klavidor_core/features/sync/klavidor/km_auth_api.dart';
import 'package:klavidor_core/features/sync/klavidor/km_signin.dart'
    show KmOpaque, KmOpaque2, Opaque2KmOpaque2, OpaqueKmOpaque, kmCheckServerKeys;

/// What the server answers a finished registration with.
typedef Registered = ({String userId, bool admin});

/// A bundle, its signature and the sealed private keys of a new account, as the registration sends them.
Future<Map<String, Object?>> newAccountKeys(String accountId, Uint8List root, int keyVersion) async {
  final kx1 = await Kx1.generate();
  final sig1 = await Sig1.generate();
  final bundle = KeyBundle(
    accountId: uuidBytes(accountId),
    keyVersion: keyVersion,
    kx1PublicKey: kx1.publicKey,
    sig1PublicKey: sig1.publicKey,
  );
  final keys = AccountKeys.fromRoot(root);
  try {
    return {
      'publicBundle': b64urlEncode(bundle.bytes),
      'bundleSignature': b64urlEncode(await signBundle(bundle, sig1.privateKey)),
      'sealedPrivateKeys': b64urlEncode(
        await sealPrivateKeys(
          privateKeysKey: keys.privateKeysKey,
          accountId: uuidBytes(accountId),
          keyVersion: keyVersion,
          kx1PrivateKey: kx1.privateKey,
          sig1PrivateKey: sig1.privateKey,
        ),
      ),
    };
  } finally {
    keys.dispose();
    wipe(kx1.privateKey);
    wipe(sig1.privateKey);
  }
}

/// Whether the server's config says sign-ups are open, from the raw `GET /config` answer (the engine's [KmConfig] leaves it out).
/// A server that doesn't say is taken as open: its registration answers 403 when it isn't.
Future<bool> signupsOpen(KmApi api, Uri server) async {
  final config = await api.call('GET', server, '/config', proof: false);
  return config?['signupsAllowed'] != false;
}

/// Registers an account on [server]. [inviteToken] is the token of an invitation link, which lets an invited address register while
/// sign-ups are closed. [secretKey] is the account's new Secret Key; its sealed copy for the person's other devices goes along with
/// [sealCopy], for a server that lists `secret-key`. [offersOpaque2] is whether it lists `opaque2`, and
/// [pinnedOpaque2ServerKey] the identity key this browser remembers for it. [stillWanted] is asked before the account is made, and
/// throws when it mustn't be any more. Throws the server's [KmError]: 403 for closed sign-ups, 409 for an address that has an
/// account; and core's sign-in error for a server whose sign-in keys don't check, before anything is derived from the password.
Future<Registered> registerAccount({
  required KmApi api,
  required Uri server,
  required String email,
  required String name,
  required String password,
  required KmSecretKeyV2 secretKey,
  bool sealCopy = false,
  bool offersOpaque2 = false,
  Uint8List? pinnedOpaque2ServerKey,
  String? inviteToken,
  void Function()? stillWanted,
  KmOpaque? opaque,
  KmOpaque2? opaque2,
  Argon2idRunner argon2 = isolateArgon2id,
  String Function()? newId,
}) async {
  final userId = (newId ?? newUuid)();
  const settings = Argon2idSettings();
  final salt = randomBytes(Argon2idSettings.saltLength);
  // The active epoch's key, checked as a sign-in checks it. A server that doesn't sign in with it couldn't sign the account
  // in either, and gets an `opaque1` one
  KmServerKey? key;
  if (offersOpaque2) {
    final prelogin = await KmAuthApi(api).prelogin(server, email);
    if (prelogin.signIn == 2) {
      await kmCheckServerKeys(prelogin, remembered: pinnedOpaque2ServerKey);
      key = prelogin.serverKeys.first;
    }
  }
  final masterKey = await deriveMasterKey(password, salt, settings: settings, runner: argon2);
  Uint8List? root;
  Uint8List? authSecret;
  try {
    authSecret = derive2skdAuthSecretV3(passwordKey: masterKey, secretKey: secretKey.bytes, salt: salt);
    final newRoot = root = newRootKey();

    // What both registrations' finish take, over the record's export key
    Future<Map<String, Object?>> finish(Uint8List upload, Uint8List exportKey, Object? epoch) async {
      final wrapped = await wrapRootWithPasswordV3(
        passwordKey: masterKey,
        secretKey: secretKey.bytes,
        exportKey: exportKey,
        accountId: uuidBytes(userId),
        keyVersion: 1,
        rootKey: newRoot,
      );
      final copy = sealCopy
          ? await sealSecretKey(rootKey: newRoot, accountId: uuidBytes(userId), keyVersion: 1, secretKey: secretKey)
          : null;
      final body = {
        'userId': userId,
        'email': email,
        if (name.isNotEmpty) 'name': name,
        'upload': b64urlEncode(upload),
        // The epoch the record was made under. An older server names none and refuses a field it doesn't know
        'opaqueEpoch': ?epoch,
        'kdf': {
          'memoryKib': settings.memoryKiB,
          'iterations': settings.iterations,
          'parallelism': settings.parallelism,
          'salt': b64urlEncode(salt),
        },
        ...await newAccountKeys(userId, newRoot, 1),
        'wrappedRootKey': b64urlEncode(wrapped),
        'secretKeyVersion': 2,
        if (copy != null) 'sealedSecretKey': b64urlEncode(copy),
        'inviteToken': ?inviteToken,
      };
      stillWanted?.call();
      return body;
    }

    Map<String, Object?>? done;
    var made = false;
    if (key != null) {
      final auth = KmAuthApi(api);
      final protocol = opaque2 ?? const Opaque2KmOpaque2();
      final first = await protocol.registerStart(
        authSecret,
        credentialId: opaque2CredentialId(email),
        epoch: key.epoch,
        serverKx1Public: key.kx1Public,
      );
      Uint8List? exportKey;
      try {
        final started = await auth.opaque2RegisterStart(server, email, first.request, epoch: key.epoch, inviteToken: inviteToken);
        if (started.epoch != key.epoch) throw const KmError(KmProblem.server, message: 'a registration answer of another epoch');
        final second = await protocol.registerFinish(first.state, authSecret, started.response);
        exportKey = second.exportKey;
        done = await auth.opaque2RegisterFinish(server, await finish(second.upload, second.exportKey, key.epoch));
        made = true;
      } on OpaqueException catch (error) {
        throw KmError(KmProblem.server, message: 'the opaque2 registration answer did not verify: ${error.message}');
      } on KmError catch (error) {
        // The administrator turned it off meanwhile: an `opaque1` account is made
        if (error.status != 400 || error.slug != 'opaque2-not-offered') rethrow;
      } finally {
        final state = first.state;
        if (state is Opaque2RegistrationState) state.dispose();
        if (exportKey != null) wipe(exportKey);
      }
    }
    if (!made) {
      final protocol = opaque ?? OpaqueKmOpaque();
      final first = protocol.registerStart(authSecret);
      final started = await api.call(
        'POST',
        server,
        '/accounts/register/start',
        body: {'email': email, 'request': b64urlEncode(first.request), 'inviteToken': ?inviteToken},
        proof: false,
      );
      final response = started?['response'];
      if (response is! String) throw const KmError(KmProblem.server, message: 'a registration answer');
      final second = protocol.registerFinish(first.state, b64urlDecode(response));
      try {
        // Which server key the registration was started against. Sent back only when the server named one
        final body = await finish(second.upload, second.exportKey, started?['opaqueEpoch']);
        done = await api.call('POST', server, '/accounts/register/finish', body: body, proof: false);
      } finally {
        wipe(second.exportKey);
      }
    }
    return (userId: (done?['userId'] as String?) ?? userId, admin: done?['admin'] == true);
  } finally {
    wipe(masterKey);
    if (authSecret != null) wipe(authSecret);
    if (root != null) wipe(root);
  }
}
