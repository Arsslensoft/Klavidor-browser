// The account's sign-in credentials (crates/kemlock-api-kem/src/routes/profile.rs and account.rs, and the web vault's
// `features/account/profileModel.ts`, `reauth.ts`): changing the master password, changing the sign-in address, and erasing the
// account. Each takes the password again as a fresh OPAQUE login (the last two messages of it), and a change makes the OPAQUE record
// again under the new password (or the new address, which OPAQUE binds the record to) and wraps the open root key under it; the root
// key itself does not change, so nothing else in the vault is touched. The password goes nowhere but into the key derivation.
//
// Only an account on the first OPAQUE protocol can be re-keyed from here, as the web vault does: the web vault registers `opaque1`
// with the default key settings and the server refuses a downgrade, so for any other account the calls stop with
// `passwordProtocol` before anything is sent.
//
// Whether the password goes with a Secret Key is this browser's decision, never the server's: with a key held it does, and an
// account that says it has one and whose key isn't held is asked for nothing (`secretKeyRequired`).
import 'dart:typed_data';

import 'package:kemlock_core/crypto/account/argon2id.dart';
import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/password_wrap.dart';
import 'package:kemlock_core/crypto/account/secret_key.dart';
import 'package:kemlock_core/crypto/account/secret_key_copy.dart';
import 'package:kemlock_core/crypto/account/sig2.dart';
import 'package:kemlock_core/crypto/bytes.dart';
import 'package:kemlock_core/crypto/opaque/opaque2_client.dart' show Opaque2LoginState, opaque2CredentialId, verifyOpaque2ServerKey;
import 'package:kemlock_core/crypto/opaque/opaque_client.dart' show OpaqueException, OpaqueFailure, OpaqueLoginState;
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_auth_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_fresh_proof.dart';
import 'package:kemlock_core/features/sync/kemlock/km_passkey.dart';
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_core/features/sync/kemlock/km_signin.dart';

import '../failure.dart';
import 'account_context.dart';

const _credentialsRoute = '/account/credentials/start';
const _webauthnProofOptionsRoute = '/account/two-factor/proof/webauthn/options';

/// What `GET /account/profile` says, as the pages read it.
Future<Object?> profileView(AccountContext c) async {
  final profile = objectOf(await c.call('GET', '/account/profile'), 'a profile');
  final profileProtocol = profile['authProtocolVersion'];
  final profileSecretKey = profile['secretKeyVersion'];
  final expectedProtocol = profileProtocol is int ? profileProtocol : 1;
  final secretKeyVersion = profileSecretKey is int ? profileSecretKey : 0;
  final profileAllows =
      (expectedProtocol == 1 || expectedProtocol == 2) && (secretKeyVersion == 0 || secretKeyVersion == 2 && c.secretKey != null);
  return {
    'email': textOf(profile['email']) ?? '',
    'name': textOf(profile['name']),
    'sso': profile['sso'] == true,
    'hasPassword': profile['hasPassword'] != false,
    'passwordProof': profileAllows && await _passwordProves(c, textOf(profile['email']), expectedProtocol: expectedProtocol),
    'webauthnProof': c.passkeys != null,
    'pendingEmail': textOf(profile['pendingEmail']),
    'twoStep': profile['twoStep'] == true,
    'mail': profile['mail'] == true,
    'secretKeyVersion': secretKeyVersion,
    'secretKeyHeld': c.secretKey != null,
    'secretKeyDiffers': await _secretKeyDiffers(c),
    // Null on a server that has no such switch
    'allowDeviceRequests': switch (profile['allowDeviceRequests']) {
      final bool allowed => allowed,
      _ => null,
    },
  };
}

/// Whether the master password can be the fresh proof from here: the core makes it as a fresh OPAQUE login (protocol 1 or 2,
/// `passwordProof`), and refuses any other account with `passwordProtocol`, so those are asked a code or a key instead.
/// Answers true when the server can't say (the call itself then says why).
Future<bool> _passwordProves(AccountContext c, String? email, {int expectedProtocol = 1}) async {
  if (email == null || email.isEmpty) return true;
  try {
    final prelogin = await KmAuthApi(c.api, clock: c.clock).prelogin(c.server, email);
    return prelogin.authProtocolVersion >= expectedProtocol && (prelogin.authProtocolVersion == 1 || prelogin.authProtocolVersion == 2);
  } on Object {
    return true;
  }
}

/// The address the server holds for the account now (a change of address leaves the one the session was opened with behind).
Future<({String email, String? pendingEmail, bool hasPassword, bool sso, int authProtocolVersion, int secretKeyVersion})> _profile(
  AccountContext c,
) async {
  final profile = objectOf(await c.call('GET', '/account/profile'), 'a profile');
  final email = textOf(profile['email']);
  if (email == null || email.isEmpty) throw const CoreFailure(CoreFailure.failed, 'a profile with no address');
  final protocol = profile['authProtocolVersion'];
  final secretKey = profile['secretKeyVersion'];
  return (
    email: email,
    pendingEmail: textOf(profile['pendingEmail']),
    hasPassword: profile['hasPassword'] != false,
    sso: profile['sso'] == true,
    authProtocolVersion: protocol is int ? protocol : 1,
    secretKeyVersion: secretKey is int ? secretKey : 0,
  );
}

/// The Secret Key the server keeps a sealed copy of, opened with the root key; null when it keeps none, or one that doesn't
/// open: that one is as good as none, and may be written again.
Future<KmSecretKeyV2?> secretKeyCopy(AccountContext c) async {
  final keys = objectOf(await c.call('GET', '/account/keys'), 'the account keys');
  final sealed = textOf(keys['sealedSecretKey']);
  if (sealed == null) return null;
  try {
    return await openSecretKey(
      rootKey: c.account.rootKey,
      accountId: uuidBytes(c.account.accountId),
      keyVersion: c.account.keyVersion,
      sealed: b64urlDecode(sealed),
    );
  } on CorruptedException {
    return null;
  } on MalformedException {
    return null;
  }
}

/// The account's Secret Key: the one this browser holds, else the server's copy, kept from now on. A held key gives way only to
/// the copy of a higher key version than it was kept at, which is the key that replaced it.
Future<KmSecretKeyV2?> accountSecretKey(AccountContext c) async {
  final held = c.secretKey;
  if (held != null && c.account.keyVersion <= (c.secretKeyKeyVersion ?? 1)) return held;
  final copy = await secretKeyCopy(c);
  if (copy == null) return held;
  await c.keepSecretKey?.call(copy);
  return copy;
}

/// The key to show on a sheet or to wrap a passkey's copy with: [accountSecretKey], unless the server's copy is another one at
/// the same key version (`secretKeyDiffers`): nothing is made from either until the person said which is the account's.
Future<KmSecretKeyV2?> agreedSecretKey(AccountContext c) async {
  final key = await accountSecretKey(c);
  if (key == null) return null;
  final copy = await secretKeyCopy(c);
  if (copy != null && copy != key) throw const CoreFailure('secretKeyDiffers');
  return key;
}

/// Takes the key of the server's copy over the one this browser holds, on the person's word.
Future<Object?> useAccountSecretKey(AccountContext c) async {
  final copy = await secretKeyCopy(c) ?? (throw const CoreFailure('secretKeyNotHeld'));
  await c.keepSecretKey?.call(copy);
  return const <String, Object?>{};
}

/// Whether the key held here and the server's copy disagree; false when the copy can't be asked.
Future<bool> _secretKeyDiffers(AccountContext c) async {
  if (c.secretKey == null) return false;
  try {
    await agreedSecretKey(c);
    return false;
  } on CoreFailure catch (error) {
    return error.code == 'secretKeyDiffers';
  } on Object {
    return false;
  }
}

/// The key the password goes with, for an account whose profile says [version]; null for one with no Secret Key.
Future<KmSecretKeyV2?> _keyFor(AccountContext c, int version) async {
  if (version == 1) throw const CoreFailure('passwordProtocol');
  if (version == 0 && c.secretKey == null) return null;
  return await accountSecretKey(c) ?? (throw const CoreFailure('secretKeyRequired'));
}

/// Verifies the server's `opaque2` `kx1` key and epoch from [prelogin] under its `sig2` identity key before any password-derived bytes
/// leave the browser, matching `KmAccountChanges._verifiedServerKey`.
Future<({int epoch, Uint8List kx1Public})> _verifiedServerKey(
  AccountContext c,
  KmPrelogin prelogin, {
  Uint8List? pinnedOpaque2ServerKey,
}) async {
  CoreFailure refuse(String why) => CoreFailure(CoreFailure.failed, why);
  final key = prelogin.serverKx1Public;
  final signature = prelogin.serverKx1Sig;
  if (key == null || signature == null || key.length != Kx1.publicKeyLength || signature.length != Sig2.signatureLength) {
    throw refuse('missing or malformed opaque2 server key in prelogin');
  }
  // Only a key this browser already holds vouches for the server: one the server names now would vouch for itself
  final identity = pinnedOpaque2ServerKey;
  if (identity == null || identity.length != Sig2.publicKeyLength) {
    throw const CoreFailure('serverKeyUnknown', 'this browser holds no opaque2 identity key for the server');
  }
  final advertised = (await c.api.config(c.server)).opaque2IdentityKey;
  if (advertised != null && !constantTimeEquals(identity, advertised)) {
    throw refuse('opaque2 server identity key changed');
  }
  final ok = await verifyOpaque2ServerKey(
    epoch: prelogin.opaqueEpoch,
    serverKx1Public: key,
    signature: signature,
    identityPublicKey: identity,
  );
  if (!ok) throw refuse('opaque2 serverKx1Sig verification failed');
  return (epoch: prelogin.opaqueEpoch, kx1Public: key);
}

/// Protocol 2 (`opaque2`) fresh password proof over `/kem/v2/auth/login/start`, matching `KmAccountChanges._proveOpaque2`.
Future<Map<String, Object?>> _proveOpaque2(
  KmAuthApi auth,
  Uri server,
  String email,
  Uint8List authSecret,
  ({int epoch, Uint8List kx1Public}) serverKey, {
  required KmOpaque2 opaque2,
}) async {
  final started = await opaque2.start(
    authSecret,
    credentialId: opaque2CredentialId(email),
    epoch: serverKey.epoch,
    serverKx1Public: serverKey.kx1Public,
  );
  try {
    final first = await auth.opaque2LoginStart(server, email, started.request);
    final ({Uint8List finalization, Uint8List exportKey}) finished;
    try {
      finished = await opaque2.finish(started.state, authSecret, first.response);
    } on OpaqueException catch (error) {
      if (error.failure == OpaqueFailure.authentication) throw const CoreFailure('wrongPassword');
      throw const CoreFailure('passwordProtocol');
    }
    wipe(finished.exportKey);
    return {'loginState': first.loginState, 'finalization': b64urlEncode(finished.finalization)};
  } finally {
    final state = started.state;
    if (state is Opaque2LoginState) state.dispose();
  }
}

/// The password again, as a fresh OPAQUE login for [email]: the master key from the server's key settings, followed by protocol 1
/// (`/auth/opaque/start`) or protocol 2 (`/kem/v2/auth/login/start`, verifying the server's `kx1` key before Argon2id runs). A wrong
/// password fails here, in the client, as at sign-in (`wrongPassword`). The export key the login makes is wiped.
Future<Map<String, Object?>> passwordProof(
  AccountContext c,
  String email,
  String password, {
  Argon2idRunner argon2 = isolateArgon2id,
  KmOpaque? opaque,
  KmOpaque2? opaque2,
  Uint8List? pinnedOpaque2ServerKey,
  bool allowProtocol2 = true,
  int expectedProtocol = 1,
  KmSecretKeyV2? secretKey,
}) async {
  if (password.isEmpty) throw const CoreFailure('proofNeeded');
  if (expectedProtocol != 1 && (!allowProtocol2 || expectedProtocol != 2)) {
    throw const CoreFailure('passwordProtocol');
  }
  final auth = KmAuthApi(c.api, clock: c.clock);
  final prelogin = await auth.prelogin(c.server, email);
  final protocol = prelogin.authProtocolVersion;
  if (protocol < expectedProtocol) {
    throw CoreFailure(CoreFailure.failed, 'prelogin downgraded authProtocolVersion from $expectedProtocol to $protocol');
  }
  if (protocol != 1 && (!allowProtocol2 || protocol != 2)) throw const CoreFailure('passwordProtocol');
  final serverKey = protocol == 2
      ? await _verifiedServerKey(c, prelogin, pinnedOpaque2ServerKey: pinnedOpaque2ServerKey ?? c.pinnedOpaque2ServerKey)
      : null;
  final settings = prelogin.settings;
  final salt = prelogin.salt;
  if (settings == null || salt == null) throw const CoreFailure('noPassword');
  checkArgon2Bounds(settings, salt);
  final masterKey = await deriveMasterKey(password, salt, settings: settings, runner: argon2);
  var authSecret = masterKey;
  try {
    if (secretKey != null) authSecret = derive2skdAuthSecretV3(passwordKey: masterKey, secretKey: secretKey.bytes, salt: salt);
    if (serverKey != null) {
      return await _proveOpaque2(auth, c.server, email, authSecret, serverKey, opaque2: opaque2 ?? const Opaque2KmOpaque2());
    }
    final protocol1 = opaque ?? OpaqueKmOpaque();
    final started = protocol1.start(authSecret);
    try {
      final first = await auth.opaqueStart(c.server, email, started.request);
      final ({Uint8List finalization, Uint8List exportKey}) finished;
      try {
        finished = protocol1.finish(started.state, first.response);
      } on OpaqueException catch (error) {
        if (error.failure == OpaqueFailure.authentication) throw const CoreFailure('wrongPassword');
        throw const CoreFailure('passwordProtocol');
      }
      wipe(finished.exportKey);
      return {'loginState': first.loginState, 'finalization': b64urlEncode(finished.finalization)};
    } finally {
      final state = started.state;
      if (state is OpaqueLoginState) state.dispose();
    }
  } finally {
    if (!identical(authSecret, masterKey)) wipe(authSecret);
    wipe(masterKey);
  }
}

/// Reads the WebAuthn request options for a fresh proof (`POST /account/two-factor/proof/webauthn/options`). Null on 404 (the account
/// has no security key or passkey).
Future<KmPasskeyOptions?> proofWebauthnOptions(AccountContext c) async {
  final json = await c.call('POST', _webauthnProofOptionsRoute, absentIsNull: true);
  if (json == null) return null;
  final wrapped = json['options'];
  if (wrapped is! Map<String, Object?>) throw const CoreFailure(CoreFailure.failed, 'an answer with no options');
  final inner = wrapped['publicKey'];
  final options = inner is Map<String, Object?> ? inner : wrapped;
  final challenge = options['challenge'];
  final rpId = options['rpId'];
  if (challenge is! String || rpId is! String || rpId.isEmpty) {
    throw const CoreFailure(CoreFailure.failed, 'malformed webauthn proof options');
  }
  final allowed = options['allowCredentials'];
  final verification = options['userVerification'];
  try {
    return KmPasskeyOptions(
      sealedChallenge: '',
      challenge: b64urlDecode(challenge),
      rpId: rpId,
      credentialIds: [
        if (allowed is List<Object?>)
          for (final credential in allowed.whereType<Map<String, Object?>>())
            if (credential['id'] is String) b64urlDecode(credential['id']! as String),
      ],
      userVerification: verification is String ? verification : 'required',
    );
  } on MalformedException catch (error) {
    throw CoreFailure(CoreFailure.failed, error.message);
  }
}

/// Proves the owner with a security key or passkey of the account: fetches proof options from the server, verifies the `rpId`, asks the
/// browser's asserter (the server's own connector page), wipes any PRF output, and returns `PublicKeyCredential.toJSON()`.
Future<Map<String, Object?>> webauthnProof(AccountContext c, {KmPasskeyAsserter? passkeys}) async {
  final asserter = passkeys ?? c.passkeys;
  if (asserter == null) {
    throw const CoreFailure(CoreFailure.unavailable, 'the browser gave no page that asks passkeys');
  }
  final options = await proofWebauthnOptions(c);
  if (options == null) throw const CoreFailure('proofNeeded', 'no security key or passkey on the account');
  if (!kmPasskeyRpIdAllowed(options.rpId, c.server, suffixes: c.suffixes)) {
    throw const CoreFailure(CoreFailure.failed, 'passkey rpId does not match server');
  }
  final KmPasskeyAssertion assertion;
  try {
    // A proof opens nothing: with no input the server's page works out no PRF output
    assertion = await asserter.assertion(options, Uint8List(0), c.server);
  } on KmSignInError catch (error) {
    if (error.issue == KmSignInIssue.cancelled) throw const CoreFailure('cancelled');
    throw CoreFailure(CoreFailure.failed, error.detail ?? error.issue.name);
  }
  final prf = assertion.prfOutput;
  try {
    return kmPasskeyCredential(assertion);
  } finally {
    if (prf != null) wipe(prf);
  }
}

/// The fresh proof a request that takes one carries: a WebAuthn assertion (`{webauthn: ...}`), the password as a fresh OPAQUE login
/// (`{password: {loginState, finalization}}`), else the code typed (a mailed code, an authenticator code or the recovery code), else
/// null. Built through [KmFreshProof] so the wire format matches `kemlock-core`.
Future<Object?> freshProof(
  AccountContext c, {
  String? code,
  String? password,
  bool webauthn = false,
  KmPasskeyAsserter? passkeys,
  Argon2idRunner argon2 = isolateArgon2id,
  KmOpaque? opaque,
  KmOpaque2? opaque2,
  Uint8List? pinnedOpaque2ServerKey,
}) async => (await freshProofOf(
  c,
  code: code,
  password: password,
  webauthn: webauthn,
  passkeys: passkeys,
  argon2: argon2,
  opaque: opaque,
  opaque2: opaque2,
  pinnedOpaque2ServerKey: pinnedOpaque2ServerKey,
))?.resolve();

/// [freshProof] before it is written for the request, as the engine's own calls take it.
Future<KmFreshProof?> freshProofOf(
  AccountContext c, {
  String? code,
  String? password,
  bool webauthn = false,
  KmPasskeyAsserter? passkeys,
  Argon2idRunner argon2 = isolateArgon2id,
  KmOpaque? opaque,
  KmOpaque2? opaque2,
  Uint8List? pinnedOpaque2ServerKey,
}) async {
  if (webauthn) return KmFreshProof.webauthn(await webauthnProof(c, passkeys: passkeys));
  if (password != null && password.isNotEmpty) {
    final profile = await _profile(c);
    final secretKey = await _keyFor(c, profile.secretKeyVersion);
    final body = await passwordProof(
      c,
      profile.email,
      password,
      secretKey: secretKey,
      argon2: argon2,
      opaque: opaque,
      opaque2: opaque2,
      pinnedOpaque2ServerKey: pinnedOpaque2ServerKey,
      expectedProtocol: profile.authProtocolVersion,
    );
    return KmFreshProof.password(body);
  }
  if (code != null) return KmFreshProof.code(code);
  return null;
}

/// The record that replaces the account's password record: a master key from [password] and a new salt, OPAQUE registered again
/// (under [email] when the address is changing), the registration's ticket, and the open root key wrapped under both keys. With
/// [secretKey] both take the Secret Key too, and a server that lists `secret-key` is given its sealed copy.
Future<Map<String, Object?>> _newCredential(
  AccountContext c,
  String password, {
  String? email,
  Argon2idRunner argon2 = isolateArgon2id,
  Uint8List Function(int)? random,
  KmOpaque? opaque,
  KmSecretKeyV2? secretKey,
}) async {
  const settings = Argon2idSettings();
  final sealCopy = secretKey != null && (await c.api.config(c.server)).features.contains('secret-key');
  final salt = (random ?? randomBytes)(Argon2idSettings.saltLength);
  final masterKey = await deriveMasterKey(password, salt, settings: settings, runner: argon2);
  Uint8List? exportKey;
  var authSecret = masterKey;
  try {
    if (secretKey != null) authSecret = derive2skdAuthSecretV3(passwordKey: masterKey, secretKey: secretKey.bytes, salt: salt);
    final protocol = opaque ?? OpaqueKmOpaque();
    final first = protocol.registerStart(authSecret);
    final started = objectOf(
      await c.call('POST', _credentialsRoute, body: {'request': b64urlEncode(first.request), 'email': ?email}),
      'a registration answer',
    );
    final response = started['response'];
    final ticket = started['ticket'];
    if (response is! String || ticket is! String) throw const CoreFailure(CoreFailure.failed, 'a registration answer');
    final second = protocol.registerFinish(first.state, b64urlDecode(response));
    exportKey = second.exportKey;
    final accountId = uuidBytes(c.account.accountId);
    final wrapped = secretKey == null
        ? await wrapRootWithPassword(
            masterKey: masterKey,
            exportKey: exportKey,
            accountId: accountId,
            keyVersion: c.account.keyVersion,
            rootKey: c.account.rootKey,
          )
        : await wrapRootWithPasswordV3(
            passwordKey: masterKey,
            secretKey: secretKey.bytes,
            exportKey: exportKey,
            accountId: accountId,
            keyVersion: c.account.keyVersion,
            rootKey: c.account.rootKey,
          );
    final copy = !sealCopy
        ? null
        : await sealSecretKey(rootKey: c.account.rootKey, accountId: accountId, keyVersion: c.account.keyVersion, secretKey: secretKey);
    return {
      'ticket': ticket,
      'upload': b64urlEncode(second.upload),
      'kdf': {
        'memoryKib': settings.memoryKiB,
        'iterations': settings.iterations,
        'parallelism': settings.parallelism,
        'salt': b64urlEncode(salt),
      },
      'wrappedRootKey': b64urlEncode(wrapped),
      if (secretKey != null) 'secretKeyVersion': 2,
      if (copy != null) 'sealedSecretKey': b64urlEncode(copy),
    };
  } finally {
    if (!identical(authSecret, masterKey)) wipe(authSecret);
    wipe(masterKey);
    if (exportKey != null) wipe(exportKey);
  }
}

/// A server answer of 401 to a request that carried a password proof is a wrong password the client could not see.
Future<T> _asWrongPassword<T>(Future<T> Function() request) async {
  try {
    return await request();
  } on CoreFailure {
    rethrow;
  } on Object catch (error) {
    final failure = accountFailure(error);
    if (failure is CoreFailure && failure.code == 'auth') throw const CoreFailure('wrongPassword');
    rethrow;
  }
}

/// What a write of the account that failed with [error] is: unless the server refused the request itself, it may have been
/// made, and the page is told [unconfirmed]; else the refusal as a page names it, a 401 being a wrong password where
/// [password] says the request carried one.
Object accountWriteFailure(Object error, String unconfirmed, {bool password = false}) {
  if (!kmNothingWritten(error)) return CoreFailure(unconfirmed, 'the change may have been made');
  final failure = accountFailure(error);
  return password && failure is CoreFailure && failure.code == 'auth' ? const CoreFailure('wrongPassword') : failure;
}

/// Changes the master password. With [signOutOthers] the other devices' sessions end at once and the server gives this device new
/// tokens, which are stored here: the old ones stopped working with the others.
Future<Object?> changePassword(
  AccountContext c, {
  required String current,
  required String next,
  bool signOutOthers = true,
  String? code,
  Argon2idRunner argon2 = isolateArgon2id,
  KmOpaque? opaque,
}) async {
  if (next.isEmpty || next == current) throw const CoreFailure(CoreFailure.invalid, 'the new password is the old one or empty');
  final profile = await _profile(c);
  if (profile.sso && !profile.hasPassword) throw const CoreFailure('noPassword');
  if (profile.authProtocolVersion != 1) throw const CoreFailure('passwordProtocol');
  final secretKey = await _keyFor(c, profile.secretKeyVersion);
  final proof = await passwordProof(c, profile.email, current, argon2: argon2, allowProtocol2: false, secretKey: secretKey, opaque: opaque);
  final credential = await _newCredential(c, next, argon2: argon2, secretKey: secretKey, opaque: opaque);
  return _replacePassword(c, proof, credential, signOutOthers: signOutOthers, code: code);
}

/// Gives an account with a password and no Secret Key one: the password stays, and [secretKey] goes with it from now on. An answer
/// that never comes is read back from the profile, and an account that has a key already counts only when it is this one: a
/// key is never replaced by another here.
Future<void> addSecretKey(
  AccountContext c, {
  required String password,
  required KmSecretKeyV2 secretKey,
  String? code,
  Argon2idRunner argon2 = isolateArgon2id,
}) async {
  final profile = await _profile(c);
  if (!profile.hasPassword) throw const CoreFailure('noPassword');
  if (profile.authProtocolVersion != 1) throw const CoreFailure('passwordProtocol');
  // Fails unless the account has this very key: the server's copy is no other, and its record is made with it
  Future<void> checkItIsTheAccounts() async {
    final copy = await secretKeyCopy(c);
    if (copy != null && copy != secretKey) throw const CoreFailure('otherSecretKey');
    await passwordProof(c, profile.email, password, argon2: argon2, allowProtocol2: false, secretKey: secretKey);
  }

  if (profile.secretKeyVersion == 2) return checkItIsTheAccounts();
  if (profile.secretKeyVersion != 0) throw const CoreFailure('passwordProtocol');
  final proof = await passwordProof(c, profile.email, password, argon2: argon2, allowProtocol2: false);
  final credential = await _newCredential(c, password, argon2: argon2, secretKey: secretKey);
  try {
    await _replacePassword(c, proof, credential, signOutOthers: false, code: code);
  } on CoreFailure catch (failure) {
    if (failure.code != 'passwordUnconfirmed') rethrow;
    // The profile says whether the account took it; not saying so yet is no refusal
    try {
      if ((await _profile(c)).secretKeyVersion == 2) return await checkItIsTheAccounts();
    } on Object {
      // Nothing was learned
    }
    throw const CoreFailure('secretKeyUnconfirmed', 'the account may have taken the key');
  }
}

Future<Map<String, Object?>> _replacePassword(
  AccountContext c,
  Map<String, Object?> proof,
  Map<String, Object?> credential, {
  required bool signOutOthers,
  String? code,
}) async {
  final second = code == null || code.trim().isEmpty ? null : code.trim();
  final body = {...proof, ...credential, 'signOutOthers': signOutOthers, 'proof': ?second};
  await c.connection.renewIfDue();
  try {
    final answer = await c.connection.callReplacing(
      (token) async => objectOf(await c.api.call('PUT', c.server, '/account/password', token: token, body: body), 'an answer'),
      tokensOf: (answer) => switch (answer['tokens']) {
        final Map<String, Object?> tokens => KmTokens.fromResponse(tokens, c.clock().millisecondsSinceEpoch),
        _ => null,
      },
    );
    return {'signedOutOthers': answer['tokens'] is Map<String, Object?>};
  } on Object catch (error) {
    // A conflict may answer a second sending of this very write, so the keys are read before it is called refused
    if (_conflict(error)) {
      final Object? kept;
      try {
        kept = (await c.call('GET', '/account/keys'))?['wrappedRootKey'];
      } on Object {
        throw const CoreFailure('passwordUnconfirmed', 'the change may have been made');
      }
      if (kept == credential['wrappedRootKey']) return {'signedOutOthers': signOutOthers};
    }
    throw accountWriteFailure(error, 'passwordUnconfirmed', password: true);
  }
}

bool _conflict(Object error) => error is KmError && error.status == 409;

/// Keeps a sealed copy of [secretKey] with an account that has no password, for its other devices and its passkeys. Another
/// key's copy is never written over (`otherSecretKey`); [proof] is needed to replace one that doesn't open.
Future<void> saveSecretKeyCopy(AccountContext c, KmSecretKeyV2 secretKey, {Object? proof}) async {
  if (!(await c.api.config(c.server)).features.contains('secret-key')) throw const CoreFailure('secretKeyUnsupported');
  final existing = await secretKeyCopy(c);
  if (existing != null) {
    if (existing != secretKey) throw const CoreFailure('otherSecretKey');
    return;
  }
  final sealed = await sealSecretKey(
    rootKey: c.account.rootKey,
    accountId: uuidBytes(c.account.accountId),
    keyVersion: c.account.keyVersion,
    secretKey: secretKey,
  );
  await c.connection.renewIfDue();
  try {
    await c.call(
      'PUT',
      '/account/secret-key',
      body: {'sealedSecretKey': b64urlEncode(sealed), 'keyVersion': c.account.keyVersion, 'proof': ?proof},
      once: true,
    );
  } on Object catch (error) {
    final failure = accountWriteFailure(error, 'secretKeyUnconfirmed');
    // A conflict may answer a second sending of this very write, so the copy is read before it is called refused
    final conflict = _conflict(error);
    if (kmNothingWritten(error) && !conflict) throw failure;
    final KmSecretKeyV2? kept;
    try {
      kept = await secretKeyCopy(c);
    } on Object {
      throw conflict ? const CoreFailure('secretKeyUnconfirmed', 'the change may have been made') : failure;
    }
    if (kept != secretKey) throw failure;
  }
}

/// Asks to change the sign-in address. The server mails a link to the new one and changes nothing until it is opened; the password is
/// the same, and its record is made again because OPAQUE binds the record to the address.
Future<Object?> requestEmailChange(
  AccountContext c, {
  required String newEmail,
  required String password,
  String? code,
  Argon2idRunner argon2 = isolateArgon2id,
}) async {
  final wanted = newEmail.trim().toLowerCase();
  if (!wanted.contains('@')) throw const CoreFailure(CoreFailure.invalid, 'not an address');
  final profile = await _profile(c);
  if (profile.sso) throw const CoreFailure('forbidden');
  if (profile.email.trim().toLowerCase() == wanted) throw const CoreFailure(CoreFailure.invalid, 'the address is the same');
  if (profile.authProtocolVersion != 1) throw const CoreFailure('passwordProtocol');
  final secretKey = await _keyFor(c, profile.secretKeyVersion);
  final proof = await passwordProof(c, profile.email, password, argon2: argon2, allowProtocol2: false, secretKey: secretKey);
  final second = code == null || code.trim().isEmpty ? null : code.trim();
  final credential = await _newCredential(c, password, email: wanted, argon2: argon2, secretKey: secretKey);
  final body = {...proof, ...credential, 'email': wanted, 'proof': ?second};
  // Noted before the request, as the mailed link may be opened somewhere this browser never hears of
  if (secretKey != null) await c.awaitAddress?.call(wanted);
  final Map<String, Object?> answer;
  await c.connection.renewIfDue();
  try {
    answer = objectOf(await c.call('POST', '/account/email', body: body, once: true), 'an answer');
  } on Object catch (error) {
    // Unless the server refused it, it may have taken it, and the key stays noted under the new address
    if (secretKey != null && kmNothingWritten(error)) await c.dropAwaitedAddress?.call(wanted);
    throw accountWriteFailure(error, 'emailUnconfirmed', password: true);
  }
  return {'pendingEmail': textOf(answer['pendingEmail']) ?? wanted, 'expiresAt': textOf(answer['expiresAt'])};
}

/// Takes the pending change of address back.
Future<Object?> cancelEmailChange(AccountContext c) async {
  String? waiting;
  try {
    waiting = (await _profile(c)).pendingEmail;
  } on Object {
    waiting = null;
  }
  await c.call('DELETE', '/account/email');
  if (waiting != null) await c.dropAwaitedAddress?.call(waiting);
  return const <String, Object?>{};
}

/// Opens the mailed link: [token] is the proof, so no session is needed. Accepts the whole link or the token alone. The sessions end
/// with a new address, so this browser signs in again afterwards.
Future<Object?> confirmEmailChange(AccountContext c, String linkOrToken) async {
  final token = emailTokenOf(linkOrToken);
  if (token == null) throw const CoreFailure(CoreFailure.invalid, 'no token');
  // The address waiting for this account, read while the session still stands: the link may be another account's
  String? waiting;
  try {
    final profile = await _profile(c);
    if (profile.secretKeyVersion == 2) waiting = profile.pendingEmail?.trim().toLowerCase();
  } on Object {
    waiting = null;
  }
  final answer = objectOf(await c.api.call('POST', c.server, '/account/email/confirm', body: {'token': token}, proof: false), 'an answer');
  final email = textOf(answer['email']) ?? '';
  if (waiting != null && email.trim().toLowerCase() == waiting) await c.noteAddress?.call(email);
  return {'email': email};
}

/// The token of what was pasted: the `token` of a link's query or fragment, or the text itself when it is none.
String? emailTokenOf(String pasted) {
  final text = pasted.trim();
  if (text.isEmpty) return null;
  final uri = Uri.tryParse(text);
  if (uri != null && uri.hasScheme) {
    final fromQuery = uri.queryParameters['token'];
    if (fromQuery != null && fromQuery.isNotEmpty) return fromQuery;
    final fragment = uri.fragment;
    final at = fragment.indexOf('token=');
    if (at >= 0) {
      final rest = fragment.substring(at + 6);
      final end = rest.indexOf('&');
      final value = end < 0 ? rest : rest.substring(0, end);
      return value.isEmpty ? null : Uri.decodeComponent(value);
    }
    return null;
  }
  return RegExp(r'^[A-Za-z0-9_.~-]{8,}$').hasMatch(text) ? text : null;
}

/// Erases the account, its vault, files, Sends and devices, after the address was typed back (the page checks that; the core checks it
/// again) and the password given. [code] is the second step's fresh proof when one is on. The server answers 204, or 202 when deleted
/// accounts get a grace period; either way the sessions are over, and the caller signs this browser out of Klavidor Server.
Future<Object?> deleteAccount(
  AccountContext c, {
  required String typed,
  required String password,
  String? code,
  Argon2idRunner argon2 = isolateArgon2id,
}) async {
  final profile = await _profile(c);
  if (typed.trim().toLowerCase() != profile.email.trim().toLowerCase()) throw const CoreFailure('addressMismatch');
  final secretKey = await _keyFor(c, profile.secretKeyVersion);
  final proof = await passwordProof(
    c,
    profile.email,
    password,
    argon2: argon2,
    expectedProtocol: profile.authProtocolVersion,
    secretKey: secretKey,
  );
  final second = code == null || code.trim().isEmpty ? null : code.trim();
  await _asWrongPassword(() => c.call('DELETE', '/account', body: {...proof, 'proof': ?second}));
  return const <String, Object?>{};
}
