// When to offer replacing the vault key: an old copy of it, made for a passkey, opened the vault, or the account was just given
// a Secret Key. Kept in the open vault until the key was replaced. It is offered only where the server can do it safely.
import 'package:klavidor_core/features/sync/klavidor/km_api.dart';
import 'package:klavidor_core/features/sync/klavidor/km_host.dart' show KmVaultValues;

/// The record of an old passkey copy that opened the vault, which the replacement of the vault key reads too: it then takes it
/// that someone may have a copy.
const oldPasskeyCopyKey = 'backmycodes_kemlock_old_passkey_copy';

const secretKeyAddedKey = 'backmycodes_kemlock_secret_key_added';

Future<void> noteOldPasskeyCopy(KmVaultValues values, String accountId, int keyVersion) =>
    values.save(oldPasskeyCopyKey, {'accountId': accountId, 'keyVersion': keyVersion});

Future<void> noteSecretKeyAdded(KmVaultValues values, String accountId, int keyVersion) =>
    values.save(secretKeyAddedKey, {'accountId': accountId, 'keyVersion': keyVersion});

/// Whether the server at [server] keeps the passkeys and the Secret Key through a replacement of the vault key. False when
/// it can't be asked: nothing is offered then.
Future<bool> serverReplacesSafely(KmApi api, Uri server) async {
  try {
    return (await api.config(server)).replacesVaultKeySafely;
  } on Object {
    return false;
  }
}

/// Why a replacement of the vault key is offered to [accountId], whose keys are at [keyVersion]: `oldCopy`, `secretKeyAdded`,
/// or null. Nothing is offered once the key was replaced.
Future<String?> vaultKeyOffer(KmVaultValues values, String accountId, int keyVersion) async {
  Future<bool> noted(String key) async {
    final stored = await values.load(key);
    if (stored is! Map<String, Object?> || stored['accountId'] != accountId) return false;
    final at = stored['keyVersion'];
    return at is! int || at >= keyVersion;
  }

  if (await noted(oldPasskeyCopyKey)) return 'oldCopy';
  if (await noted(secretKeyAddedKey)) return 'secretKeyAdded';
  return null;
}
