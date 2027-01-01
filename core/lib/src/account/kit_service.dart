// The account's Recovery Kit on the server (crates/klavidor-api-kem/src/routes/recovery_kit.rs): the non-secret record of a kit made
// here, which is kept only after the person typed one piece back, and replaced or removed behind the fresh proof the server asks for.
import 'package:klavidor_core/crypto/account/encoding.dart';
import 'package:klavidor_core/features/sync/klavidor/km_api.dart' show KmError, kmNothingWritten;

import '../failure.dart';
import 'account_context.dart';
import 'kit.dart';

const _route = '/account/recovery-kit';

/// The account's kit as the server keeps it, or null when it has none. The wrap stays on the server and in the sign-in that opens it.
Future<Map<String, Object?>?> kitRecord(AccountContext c) async {
  final record = await c.call('GET', _route, absentIsNull: true);
  if (record == null) return null;
  return {
    'kitId': record['kitId'],
    'threshold': record['threshold'],
    'shares': record['shares'],
    'keyVersion': record['keyVersion'],
    'createdAt': record['createdAt'],
    'current': record['current'] == true,
  };
}

/// Mails the one-time code that proves the owner, which replacing or removing a kit and showing the recovery code take.
Future<Object?> proofRequest(AccountContext c) async {
  await c.call('POST', '/account/two-factor/proof');
  return const <String, Object?>{};
}

/// A piece as it is compared: upper case, no spaces.
String normalizePiece(String text) => text.replaceAll(RegExp(r'\s+'), '').toUpperCase();

/// Makes a kit for the account's root key. The pieces come back once to be shown; the server holds nothing until [keepKit].
Future<MadeKit> makeKitFor(AccountContext c) =>
    makeRecoveryKit(rootKey: c.account.rootKey, accountId: uuidBytes(c.account.accountId), keyVersion: c.account.keyVersion);

/// Keeps [kit] on the server once [typed] is one of its pieces: the first kit, or, with a [proof], in place of the old one, whose
/// pieces then stop working. [firstProof] makes the fresh proof a server that lists `approval-proof` wants for the first kit.
Future<Object?> keepKit(
  AccountContext c,
  MadeKit kit, {
  required String typed,
  String? proof,
  Future<Object?> Function()? firstProof,
}) async {
  final wanted = normalizePiece(typed);
  if (wanted.isEmpty || !kit.pieces.any((piece) => normalizePiece(piece) == wanted)) throw const CoreFailure('pieceMismatch');
  final body = {'kitId': kit.kitId, 'keyVersion': kit.keyVersion, 'wrappedKey': b64urlEncode(kit.wrappedKey)};
  final existing = await kitRecord(c);
  // Kept by an earlier try whose answer never came
  if (existing?['kitId'] == kit.kitId) return existing;
  if (existing != null && (proof == null || proof.trim().isEmpty)) throw const CoreFailure('proofNeeded');
  final fresh = existing == null ? await firstProof?.call() : proof!.trim();
  await c.connection.renewIfDue();
  try {
    await c.call(existing == null ? 'POST' : 'PUT', _route, body: {...body, 'proof': ?fresh}, once: true);
  } on Object catch (error) {
    // A conflict may answer a second sending of this very write
    final conflict = error is KmError && error.status == 409;
    if (kmNothingWritten(error) && !conflict) rethrow;
    // It may have been kept all the same: the record says which kit the account has. Until it names this one, neither the
    // old pieces nor the new ones are called void
    const unconfirmed = CoreFailure('kitUnconfirmed', 'the server may have kept the new kit');
    final Map<String, Object?>? kept;
    try {
      kept = await kitRecord(c);
    } on Object {
      throw unconfirmed;
    }
    if (kept?['kitId'] == kit.kitId) return kept;
    if (conflict) rethrow;
    throw unconfirmed;
  }
  return kitRecord(c);
}

/// Removes the kit, behind the fresh proof.
Future<Object?> removeKit(AccountContext c, String proof) async {
  if (proof.trim().isEmpty) throw const CoreFailure('proofNeeded');
  await c.call('DELETE', _route, body: {'proof': proof.trim()});
  return const <String, Object?>{};
}
