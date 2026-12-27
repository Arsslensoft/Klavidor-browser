// The public halves of the keys a Klavidor Server release signs its web vault's manifest with (the server's
// docs/web-integrity.md). Empty until the owner makes the keys with the server repository's
// .github/scripts/make-web-manifest-keys.mjs, which prints one line to paste here: with none, no web vault can be checked, and
// nothing says one was.

export interface WebManifestKey {
  /** The first 32 hex characters of SHA-256 over both public keys. */
  keyId: string
  /** Standard base64 of the 32 bytes. */
  ed25519: string
  /** Standard base64 of the 1952 bytes. */
  mldsa65: string
}

export const WEB_MANIFEST_KEYS: readonly WebManifestKey[] = []
