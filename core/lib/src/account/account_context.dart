// What every call of the account's own routes has: a connection to the server with the session's tokens, the opened account, and the
// words an approval is shown in. The connection renews the access token and seals each new session before it is used (KmConnection).
import 'dart:typed_data';

import 'package:klavidor_core/core/public_suffix_list.dart';
import 'package:klavidor_core/crypto/account/bundle.dart' show KeyBundle;
import 'package:klavidor_core/crypto/account/encoding.dart';
import 'package:klavidor_core/crypto/account/secret_key.dart';
import 'package:klavidor_core/crypto/account/sig2.dart' show SigSuite;
import 'package:klavidor_core/features/sync/klavidor/km_account.dart';
import 'package:klavidor_core/features/sync/klavidor/km_account_changes.dart' show KmAccountError, KmAccountIssue;
import 'package:klavidor_core/features/sync/klavidor/km_api.dart';
import 'package:klavidor_core/features/sync/klavidor/km_approvals.dart';
import 'package:klavidor_core/features/sync/klavidor/km_passkey.dart';
import 'package:klavidor_core/features/sync/klavidor/km_secret_key_store.dart';

import '../failure.dart';
import 'kit_pieces.dart';

class AccountContext {
  AccountContext({
    required this.connection,
    required this.account,
    this.words,
    this.passkeys,
    this.suffixes,
    this.pinnedOpaque2ServerKey,
    this.secretKey,
    this.secretKeyKeyVersion,
    this.keepSecretKey,
    this.noteAddress,
    this.awaitAddress,
    this.dropAwaitedAddress,
    this.pins,
    this.approvalMemory,
    this.clock = DateTime.now,
  });

  /// The account's Secret Key as this browser holds it; null when the account has none, or this browser never had it.
  final KmSecretKeyV2? secretKey;

  /// The account key version [secretKey] was proved at; null when none was kept beside it.
  final int? secretKeyKeyVersion;

  /// Keeps a Secret Key that was opened from the server's copy or made here.
  final Future<void> Function(KmSecretKeyV2 key, {int? keyVersion})? keepSecretKey;

  /// Notes that [email] is an address of this account, so a sign-in with it finds the Secret Key kept here.
  final Future<void> Function(String email)? noteAddress;

  /// The same for an address a change of the account waits on, held to [authProtocolVersion] too, which
  /// [dropAwaitedAddress] gives up.
  final Future<void> Function(String email, int authProtocolVersion)? awaitAddress;
  final Future<void> Function(String email)? dropAwaitedAddress;

  /// What this browser holds the account's sign-ins to: a proof or a new record at a lower version is refused.
  final KmSecretKeyStore? pins;

  /// The tries of each request to sign in, kept across restarts of the background.
  final KmApprovalMemory? approvalMemory;

  /// The server's `opaque2` identity key as this browser remembers it: a password proof checks the server against it.
  final Uint8List? pinnedOpaque2ServerKey;

  final KmConnection connection;

  /// The opened account. Its keys are wiped when the call that made this ends.
  final KmAccount account;

  /// EFF's large list, for the five words of an approval; null when the extension was given none.
  final List<String>? words;

  /// The browser's passkey/security-key asserter (via the server's connector page), for WebAuthn fresh proofs; null where unavailable.
  final KmPasskeyAsserter? passkeys;

  /// The Public Suffix List, for checking a WebAuthn rpId against [server].
  final PublicSuffixList? suffixes;
  final DateTime Function() clock;

  KmApi get api => connection.api;
  Uri get server => connection.server;

  /// One request under `/kem/v1` with the access token. A 204 answers an empty object, and a 404 null when [absentIsNull]. A body that
  /// carries the password proved again (`loginState`, at the top or in `proof.password`) or any fresh `proof` (a one-time code or a
  /// WebAuthn assertion) is not run again after a 401: its proof is spent, and the answer is the server refusing the proof, not a token
  /// that ended. [once] is for a write whose 401 doesn't say that it wasn't made ([kmNothingWritten]).
  Future<Map<String, Object?>?> call(String method, String route, {Object? body, bool absentIsNull = false, bool once = false}) =>
      connection.call(
        (token) => api.call(method, server, route, token: token, body: body, absentIsNull: absentIsNull),
        replay: !once && !kmCarriesLoginState(body) && !_carriesProof(body),
      );
}

bool _carriesProof(Object? body) {
  if (body is! Map<String, Object?>) return false;
  final proof = body['proof'];
  if (proof is String) return proof.trim().isNotEmpty;
  if (proof is Map<String, Object?>) return proof.isNotEmpty;
  return false;
}

/// The 60 digits of [account]'s own public-key bundle, worked out from the keys it holds and never taken from the server: what
/// the two devices of an approval each show.
String fingerprintOfAccount(KmAccount account) => KeyBundle(
  accountId: uuidBytes(account.accountId),
  keyVersion: account.keyVersion,
  kx1PublicKey: account.kx1PublicKey,
  sig1PublicKey: account.sig1PublicKey,
  sigSuite: SigSuite.fromPublicKeyLength(account.sig1PublicKey.length),
).fingerprintDigits;

/// [fingerprint] with the groups [asked] names (from 1) left out, for the person to type from the other device.
String maskedFingerprint(String fingerprint, List<int> asked) {
  final groups = fingerprint.split(' ');
  return [for (final (i, group) in groups.indexed) asked.contains(i + 1) ? '.....' : group].join(' ');
}

/// A time as the pages take it: epoch milliseconds, or null.
int? millis(DateTime? time) => time?.millisecondsSinceEpoch;

/// The text of [value] if it is a string, else null.
String? textOf(Object? value) => value is String ? value : null;

/// [value] as an object, or a [CoreFailure] when it is none.
Map<String, Object?> objectOf(Object? value, String what) =>
    value is Map<String, Object?> ? value : throw CoreFailure(CoreFailure.failed, 'an answer without $what');

const _problemPrefix = 'urn:kemlock:problem:';

String _problemName(String slug) => slug.startsWith(_problemPrefix) ? slug.substring(_problemPrefix.length) : slug;

/// Whether [error] says that a write of the account is still running: what it changes isn't known yet.
bool accountBusy(Object? error) => error is KmError && error.status == 503 && _problemName(error.slug ?? '') == 'account-busy';

/// The refusal code a server problem `type` slug (`urn:kemlock:problem:<slug>`) stands for, or null when the slug has no dedicated
/// page message (so [accountFailure] falls back to the status code and message).
String? _slugRefusal(String? slug) {
  if (slug == null || slug.isEmpty) return null;
  return switch (_problemName(slug)) {
    'account-busy' => 'accountBusy',
    'add-passkey-first' => 'addPasskeyFirst',
    'sign-in-again' => 'signInAgain',
    'last-way-in' => 'lastWayIn',
    'email-change-stale' => 'emailChangeStale',
    'account-disabled' => 'accountDisabled',
    'account-changed' => 'accountChanged',
    'sso-managed' => 'ssoManaged',
    'mail-off' || 'no-mail' => 'noMail',
    'already-exists' => 'conflict',
    'secret-key-required' => 'secretKeyRequired',
    'proof-required' => 'proofNeeded',
    // A code or confirmation the server didn't take: never the wrong-password text
    'proof-refused' => 'proofWrong',
    _ => null,
  };
}

/// The code a 400 or 422 stands for. Matches a known problem `type` [slug] first; otherwise most are `badRequest`, and the refusals of
/// a fresh proof (`crates/klavidor-api-kem/src/routes/two_step.rs`) have words of their own, so the page says what to do instead of a
/// generic refusal.
String _refusal(String? detail, {String? slug}) {
  final bySlug = _slugRefusal(slug);
  if (bySlug != null) return bySlug;
  final text = (detail ?? '').toLowerCase();
  if (text.contains('fresh proof is needed')) return 'proofNeeded';
  if (text.contains('not the password')) return 'proofNotPassword';
  if (text.contains('wrong or has run out')) return 'proofWrong';
  if (text.contains('login state') || text.contains('login has expired')) return 'proofExpired';
  return 'badRequest';
}

/// What [error] is as the one code the pages read: the engine's own failures named by their kind (`rateLimited`, `sessionEnded`,
/// `phraseMismatch`, `pieceChecksum`, ...), never their text, which can carry what was typed.
Object accountFailure(Object error) {
  switch (error) {
    case CoreFailure():
      return error;
    case KmAccountError(:final issue, :final detail):
      final code = switch (issue) {
        // The server is not the one the account was made on, or one rolled back: nothing was sent
        KmAccountIssue.downgrade => CoreFailure.failed,
        KmAccountIssue.unsupported => 'passwordProtocol',
        _ => issue.name,
      };
      return CoreFailure(code, detail ?? '');
    case KmError(:final problem, :final status, :final message, :final slug):
      final code =
          _slugRefusal(slug) ??
          switch (problem) {
            KmProblem.server => switch (status) {
              400 || 422 => _refusal(message, slug: slug),
              403 => 'forbidden',
              404 => 'notFound',
              409 => 'conflict',
              _ => 'server',
            },
            _ => problem.name,
          };
      return CoreFailure(code, 'the server answered $status${message == null ? '' : ': $message'}');
    case KmApprovalError(:final issue):
      return CoreFailure(issue == KmApprovalIssue.proofRefused ? 'proofWrong' : issue.name);
    case PieceError(:final problem):
      return CoreFailure('piece${problem.name[0].toUpperCase()}${problem.name.substring(1)}');
    case MalformedException() || CorruptedException():
      return const CoreFailure('unreadable');
    default:
      return error;
  }
}

/// Runs [request] and throws what a failure of it is as the one code the pages read ([accountFailure]), so the words of the server's
/// refusal of a fresh proof reach the page from the call itself, not only through the service that dispatches it.
Future<T> asFailure<T>(Future<T> Function() request) async {
  try {
    return await request();
  } on Object catch (error) {
    final failure = accountFailure(error);
    if (identical(failure, error)) rethrow;
    throw failure;
  }
}
