// The account's sign-in credentials (crates/kemlock-api-kem/src/routes/profile.rs and account.rs, and the web vault's
// `features/account/profileModel.ts`, `reauth.ts`): changing the master password, changing the sign-in address, and erasing the
// account. Each takes the password again as a fresh OPAQUE login (the last two messages of it), and a change makes the OPAQUE record
// again under the new password (or the new address, which OPAQUE binds the record to) and wraps the open root key under it; the root
// key itself does not change, so nothing else in the vault is touched. The password goes nowhere but into the key derivation.
//
// The proof and the new record are Kemlock-core's (`KmAccountChanges`, docs/opaque2-pq-spec.md 4.9): the protocol and epoch come
// from the server's profile, read anew each time, the account keeps its protocol, and an `opaque2` key is checked against the
// server's identity key, the one this browser remembers when it has one.
//
// Whether the password goes with a Secret Key is this browser's decision, never the server's: with a key held it does, and an
// account that says it has one and whose key isn't held is asked for nothing (`secretKeyRequired`).
import 'dart:typed_data';

import 'package:kemlock_core/crypto/account/argon2id.dart';
import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/secret_key.dart';
import 'package:kemlock_core/crypto/account/secret_key_copy.dart';
import 'package:kemlock_core/crypto/bytes.dart';
import 'package:kemlock_core/features/sync/kemlock/km_account_changes.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_auth_api.dart' show KmPasskeyOptions;
import 'package:kemlock_core/features/sync/kemlock/km_fresh_proof.dart';
import 'package:kemlock_core/features/sync/kemlock/km_passkey.dart';
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_core/features/sync/kemlock/km_signin.dart';

import '../failure.dart';
import 'account_context.dart';

const _webauthnProofOptionsRoute = '/account/two-factor/proof/webauthn/options';

/// What `GET /account/profile` says, as the pages read it.
Future<Object?> profileView(AccountContext c) async {
  final profile = objectOf(await c.call('GET', '/account/profile'), 'a profile');
  final profileProtocol = profile['authProtocolVersion'];
  final profileSecretKey = profile['secretKeyVersion'];
  final protocol = profileProtocol is int ? profileProtocol : 1;
  final secretKeyVersion = profileSecretKey is int ? profileSecretKey : 0;
  // Whether the master password can be the fresh proof from here: a protocol this version knows, and the Secret Key it takes
  final passwordProves = (protocol == 1 || protocol == 2) && (secretKeyVersion == 0 || secretKeyVersion == 2 && c.secretKey != null);
  return {
    'email': textOf(profile['email']) ?? '',
    'name': textOf(profile['name']),
    'sso': profile['sso'] == true,
    'hasPassword': profile['hasPassword'] != false,
    'passwordProof': passwordProves,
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

/// Kemlock-core's engine for the account's password work. One engine makes a proof and the record that follows it.
KmAccountChanges _changes(
  AccountContext c, {
  Argon2idRunner argon2 = isolateArgon2id,
  KmOpaque? opaque,
  KmOpaque2? opaque2,
  Uint8List? pinnedOpaque2ServerKey,
}) => KmAccountChanges(
  connection: c.connection,
  opaque: opaque ?? OpaqueKmOpaque(),
  opaque2: opaque2 ?? const Opaque2KmOpaque2(),
  pinnedOpaque2ServerKey: pinnedOpaque2ServerKey ?? c.pinnedOpaque2ServerKey,
  pins: c.pins,
  argon2: argon2,
  clock: c.clock,
);

/// [work] of the engine, with its refusals as the codes the pages have words for.
Future<T> _engine<T>(Future<T> Function() work) async {
  try {
    return await work();
  } on KmAccountError catch (error) {
    throw accountFailure(error);
  }
}

/// The password again, as a fresh OPAQUE login of this account: the protocol and epoch its profile names now, `/auth/opaque/start`
/// for protocol 1 and `/kem/v2/auth/login/start` for protocol 2, after the server's `kx1` key was checked and before Argon2id
/// runs. A wrong password fails here, in the client, as at sign-in (`wrongPassword`).
Future<Map<String, Object?>> passwordProof(
  AccountContext c,
  String password, {
  KmSecretKeyV2? secretKey,
  Argon2idRunner argon2 = isolateArgon2id,
  KmOpaque? opaque,
  KmOpaque2? opaque2,
  Uint8List? pinnedOpaque2ServerKey,
}) async {
  if (password.isEmpty) throw const CoreFailure('proofNeeded');
  final changes = _changes(c, argon2: argon2, opaque: opaque, opaque2: opaque2, pinnedOpaque2ServerKey: pinnedOpaque2ServerKey);
  final held = KmHeldSecretKey(v2: secretKey);
  return _engine(() async => (await changes.proveCurrent(await changes.profile(), password, secretKey: held)).body);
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
      password,
      secretKey: secretKey,
      argon2: argon2,
      opaque: opaque,
      opaque2: opaque2,
      pinnedOpaque2ServerKey: pinnedOpaque2ServerKey,
    );
    return KmFreshProof.password(body);
  }
  if (code != null) return KmFreshProof.code(code);
  return null;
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
  KmOpaque2? opaque2,
}) async {
  if (next.isEmpty || next == current) throw const CoreFailure(CoreFailure.invalid, 'the new password is the old one or empty');
  final profile = await _profile(c);
  if (profile.sso && !profile.hasPassword) throw const CoreFailure('noPassword');
  final held = KmHeldSecretKey(v2: await _keyFor(c, profile.secretKeyVersion));
  final changes = _changes(c, argon2: argon2, opaque: opaque, opaque2: opaque2);
  final (proof, credential) = await _engine(() async {
    final account = await changes.profile();
    final proved = await changes.proveCurrent(account, current, secretKey: held);
    final record = await changes.newCredential(
      account,
      c.account,
      next,
      secretKey: held,
      provedSecretKeyVersion: proved.secretKeyVersion,
    );
    return (proved.body, record);
  });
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
  KmOpaque? opaque,
  KmOpaque2? opaque2,
}) async {
  final profile = await _profile(c);
  if (!profile.hasPassword) throw const CoreFailure('noPassword');
  // Fails unless the account has this very key: the server's copy is no other, and its record is made with it
  Future<void> checkItIsTheAccounts() async {
    final copy = await secretKeyCopy(c);
    if (copy != null && copy != secretKey) throw const CoreFailure('otherSecretKey');
    await passwordProof(c, password, argon2: argon2, secretKey: secretKey, opaque: opaque, opaque2: opaque2);
  }

  if (profile.secretKeyVersion == 2) return checkItIsTheAccounts();
  // A 128-bit key is one this browser can't hold: the app replaces it
  if (profile.secretKeyVersion != 0) throw const CoreFailure('passwordProtocol');
  final changes = _changes(c, argon2: argon2, opaque: opaque, opaque2: opaque2);
  final (proof, credential) = await _engine(() async {
    final account = await changes.profile();
    final proved = await changes.proveCurrent(account, password);
    final record = await changes.newCredential(
      account,
      c.account,
      password,
      provedSecretKeyVersion: proved.secretKeyVersion,
      newSecretKey: secretKey,
    );
    return (proved.body, record);
  });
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
  KmOpaque? opaque,
  KmOpaque2? opaque2,
}) async {
  final wanted = newEmail.trim().toLowerCase();
  if (!wanted.contains('@')) throw const CoreFailure(CoreFailure.invalid, 'not an address');
  final profile = await _profile(c);
  if (profile.sso) throw const CoreFailure('forbidden');
  if (profile.email.trim().toLowerCase() == wanted) throw const CoreFailure(CoreFailure.invalid, 'the address is the same');
  final secretKey = await _keyFor(c, profile.secretKeyVersion);
  final held = KmHeldSecretKey(v2: secretKey);
  final changes = _changes(c, argon2: argon2, opaque: opaque, opaque2: opaque2);
  final second = code == null || code.trim().isEmpty ? null : code.trim();
  final (proof, credential) = await _engine(() async {
    final account = await changes.profile();
    final proved = await changes.proveCurrent(account, password, secretKey: held);
    final record = await changes.newCredential(
      account,
      c.account,
      password,
      email: wanted,
      secretKey: held,
      provedSecretKeyVersion: proved.secretKeyVersion,
    );
    return (proved.body, record);
  });
  final body = {...proof, ...credential, 'email': wanted, 'proof': ?second};
  final protocol = credential['authProtocolVersion'] == 2 ? 2 : 1;
  // Noted before the request, as the mailed link may be opened somewhere this browser never hears of: the new address is held
  // to the same Secret Key and protocol
  final noted = secretKey != null || protocol == 2;
  if (secretKey != null) {
    await c.awaitAddress?.call(wanted, protocol);
  } else if (protocol == 2) {
    await c.pins?.pinAddressChange(c.server, wanted, secretKeyVersion: 0, authProtocolVersion: protocol);
  }
  final Map<String, Object?> answer;
  await c.connection.renewIfDue();
  try {
    answer = objectOf(await c.call('POST', '/account/email', body: body, once: true), 'an answer');
  } on Object catch (error) {
    // Unless the server refused it, it may have taken it, and the key stays noted under the new address
    if (noted && kmNothingWritten(error)) await c.dropAwaitedAddress?.call(wanted);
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
  final proof = await passwordProof(c, password, argon2: argon2, secretKey: secretKey);
  final second = code == null || code.trim().isEmpty ? null : code.trim();
  await _asWrongPassword(() => c.call('DELETE', '/account', body: {...proof, 'proof': ?second}));
  return const <String, Object?>{};
}
