// What the check of a server's web vault found (src/background/web-integrity.ts), as the popup and the warning page read it.

/** What the core checks: the manifest's bytes as served and both signatures, with the keys they are held to, in base64. */
export interface WebManifestSignature {
  manifest: string
  ed25519: string
  mldsa87: string
  publicEd25519: string
  publicMldsa87: string
}

/** Why the web vault could not be checked: said, never taken as fine. */
export const webUnchecked = [
  'noKeys',
  'unsigned',
  'unreachable',
  'noAccess',
  'noWebVault',
  // Under way, or given up after too long
  'unfinished',
] as const
export type WebUnchecked = (typeof webUnchecked)[number]

/** What the person is warned of. */
export const webProblems = [
  'files',
  'badSignature',
  'unknownKey',
  'release',
  'older',
  'unsignedNow',
] as const
export type WebProblem = (typeof webProblems)[number]

export type WebResult = 'verified' | WebUnchecked | WebProblem

export interface WebCheck {
  /** The server's address. */
  server: string
  result: WebResult
  /** When it was checked, in milliseconds. */
  at: number
}

export const isWebProblem = (result: string): result is WebProblem =>
  (webProblems as readonly string[]).includes(result)
