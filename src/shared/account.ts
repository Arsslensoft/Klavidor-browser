// The account's own calls (docs/plans/add-browser-account.md, decision A3): one page message, `account`, carries `{ op, ...args }`.
// The ops, their arguments and their answers are listed here once; the background validates each request by its op's spec before the
// core sees it, so a field a sender adds, or one of the wrong kind or size, never gets that far. Every answer is JSON, and times are
// milliseconds since the epoch unless a field says the server's own text.
import type { SecretKeySheet, SignInStep, SyncProblem } from './api'

/* ----------------------------------------------------------------------------------------------- */
/* What the account's pages show                                                                     */
/* ----------------------------------------------------------------------------------------------- */

/** A device of the account (`GET /kem/v1/devices`). */
export interface DeviceView {
  id: string
  name: string
  /** The server's kind: `kemlock-android`, `kemlock-ios`, `kemlock-browser`, `kemlock-web`, ... */
  kind: string
  /** This browser. */
  current: boolean
  /** The server holds a trusted-device copy of the root key for it. */
  trusted: boolean
  createdAt?: number | null
  lastSeen?: number | null
  /** The id of the device that approved this one, when one did. */
  approvedBy?: string | null
}

/** A new device waiting to be approved. */
export interface ApprovalView {
  id: string
  /** What the asking device calls itself, which it picks; left out when it says one of its words. */
  deviceName?: string | null
  deviceKind: string
  /** The requester's address, cut to its /24 or /48. */
  ip: string
  /** How many more wrong answers are taken before the request is denied. The words are never sent here. */
  triesLeft: number
  /** The request came back with another key than it was first seen with, and was denied for it. */
  keyChanged?: boolean
  /** False when the server gave no key, or words other than the key's: the request is only to be denied. */
  canApprove: boolean
  ageSeconds: number
  createdAt: number
  expiresAt: number
}

export type EmergencyKind = 'view' | 'takeover'
export type EmergencyState =
  'invited' | 'accepted' | 'confirmed' | 'recovery-initiated' | 'approved' | 'rejected'

export interface EmergencyGrant {
  id: string
  grantorId: string
  granteeEmail: string
  granteeId: string | null
  kind: EmergencyKind
  waitDays: number
  state: EmergencyState
  recoveryInitiatedAt: string | null
  /** While a request runs: when the timer can open access, at the wait's end or later (the server's RFC 3339 text). */
  dueAt: string | null
  /** While a request runs: whether a warning reached the owner. Absent on a server that doesn't say. */
  ownerTold?: boolean
  createdAt: string
}

export interface GrantView {
  grant: EmergencyGrant
  /** On the contact's side: who named them. */
  grantorEmail: string | null
  /** On the grantor's side: the contact shared their keys, which confirming seals the root key to. */
  hasKeys: boolean
}

/** The account's Recovery Kit as the server keeps it: the record, never a piece. */
export interface KitRecord {
  kitId: string
  threshold: number
  shares: number
  keyVersion: number
  createdAt: string
  /** Whether the kit is for the account's current key version: only then do its pieces open the account. */
  current: boolean
}

export type TwoStepMethod = 'totp' | 'webauthn' | 'email' | 'yubikey' | 'duo'

export interface TwoStepView {
  methods: { method: TwoStepMethod; enabled: boolean }[]
  recoveryCodes: boolean
  /** The address codes are mailed to, when the email method is on. */
  email: string | null
  /** Whether this server can mail a code. */
  emailOffered: boolean
}

/** The account's profile (`GET /kem/v1/account/profile`). */
export interface ProfileView {
  /** The address the account signs in with now. */
  email: string
  name: string | null
  /** An identity provider owns the name and the address: they are read-only. */
  sso: boolean
  /** The account has a master password; one that signs in through SSO only may not. */
  hasPassword: boolean
  /**
   * The master password can be a fresh proof from here: the account signs in with protocol 1 or 2, and its Secret Key, when it
   * has one, is here. Any other account has a password the core can't prove again (`passwordProtocol`), so it gives a code or a key.
   */
  passwordProof: boolean
  /** 2 for an account with a Secret Key, 0 for one without. */
  secretKeyVersion: number
  /** This browser holds the account's Secret Key. */
  secretKeyHeld: boolean
  /** The key held here isn't the one of the account's server copy. */
  secretKeyDiffers?: boolean
  /** Why replacing the vault key is offered: an old copy of it opened the vault, or a Secret Key was just added. */
  replaceVaultKey?: 'oldCopy' | 'secretKeyAdded' | null
  /** With `replaceVaultKey`: the server has to be updated before the replacement can be made. */
  replaceAfterUpdate?: boolean
  /** New devices may ask to be approved; null on a server that has no such switch. */
  allowDeviceRequests: boolean | null
  /** Whether this browser can assert a passkey or security key for a fresh proof. */
  webauthnProof?: boolean
  /** An address change waits for its link to be opened. */
  pendingEmail: string | null
  /** A second step is on: a change asks a fresh proof of it beside the password. */
  twoStep: boolean
  /** The server can send mail: without it a new address can't be checked, so it can't be changed. */
  mail: boolean
}

/** One security key: its slot (1 to 5) and the name it was given. */
export interface SecurityKeyView {
  id: number
  name: string
}

/** One of the account's passkeys. */
export interface PasskeyView {
  id: string
  name: string
  /** It holds a wrap of the root key, so it opens the vault at sign-in. */
  prf: boolean
  createdAt: string | null
  lastUsedAt: string | null
}

/** One breach of an address, as the server cut Have I Been Pwned's answer down. */
export interface BreachView {
  name: string
  title: string
  domain: string
  /** `YYYY-MM-DD`. */
  breachDate: string
  dataClasses: string[]
  isVerified: boolean
}

/** What the operator turned on for the email lookup, what this account proved, and the addresses the page may offer. */
export interface BreachConfigView {
  enabled: boolean
  /** Addresses of the vault may be looked up, not only the account's. */
  vaultEmails: boolean
  /** The server can mail a code, and the account's address has to be proven first. */
  proofRequired: boolean
  proven: boolean
  accountEmail: string
  /** The vault's logins' usernames that look like addresses, each once, when `vaultEmails` allows them. */
  emails: string[]
}

/**
 * The fresh proof a request that takes one carries: a code typed (a mailed code, an authenticator code, the recovery code), the
 * master password (which the core turns into a fresh OPAQUE login), or `webauthn: true` (the core asks a passkey or security key of
 * the account via the server's connector page).
 */
export interface FreshProof {
  proof?: string
  password?: string
  webauthn?: boolean
}

export type MoveSource = 'webdav'
export type MoveStep = 'sync' | 'copy' | 'files' | 'check' | 'oldStore' | 'done'

/** What a finished move did (the app's record's `result`). */
export interface MoveResult {
  /** The entries that moved, by kind. */
  moved?: Record<string, number>
  files?: number
  /** What happened to the old store: `fileLeft`. */
  oldStore?: string
  changed?: number
  unreadable?: number
  unconfirmed?: number
  skipped?: number
}

/** Where the move stands. */
export interface MoveStatus {
  /** A vault that syncs with WebDAV and hasn't moved. */
  offered: boolean
  source?: MoveSource
  /** A sign-in is held, waiting for the person to say the vault moves. */
  held: boolean
  running: boolean
  step?: MoveStep
  done: number
  total: number
  finished: boolean
  result?: MoveResult
  /** Why the last run stopped: a move problem (`unreadable`, `fileMissing`, `checkFailed`, `newer`, `filesNeedPhone`,
   *  `oldStoreGone`, `editedMeanwhile`) or a sync problem (`removals`, `network`, `auth`, ...). */
  problem?: string
  /** With `held`: what the move would do, as setup shows it before anything is written. */
  counts?: Record<string, number>
  /** With `held`: the attached files the vault's notes name, which a browser can't move. */
  files?: number
  /** With `held`: an earlier move stopped part way and goes on. */
  resumed?: boolean
}

/* ----------------------------------------------------------------------------------------------- */
/* The ops                                                                                           */
/* ----------------------------------------------------------------------------------------------- */

/** No arguments, or no answer but an empty object. */
type None = object

export interface AccountOps {
  /** Makes an account and signs in with it: answers the steps a sign-in does. */
  register: {
    args: {
      server: string
      email: string
      name: string
      password: string
      inviteToken?: string
      /** The new Secret Key's last group, typed from its sheet. */
      lastGroup: string
    }
    result: SignInStep
  }
  /** Makes the Secret Key of the account about to be made, and answers its sheet. */
  secretKeyNew: {
    args: { server: string; email: string }
    result: SecretKeySheet | { step: 'error'; problem: SyncProblem }
  }
  /** The sheet again, after the vault password. */
  secretKeySheet: { args: { password: string }; result: SecretKeySheet }
  /**
   * The sheet of the key to add to this account. `existing` when the account has its key already: its sheet comes only with
   * this browser's password as `unlock`.
   */
  secretKeyStart: {
    args: { unlock?: string }
    result: (SecretKeySheet & { existing?: boolean }) | { existing: true; secretKey?: undefined }
  }
  /** Whether the server takes only signed changes, of the vault or of a space; null when it doesn't say. */
  signedOnly: { args: { space?: string }; result: { required: boolean | null } }
  /** Asks it to, from now on: the account page for the vault, a space's page for a space. */
  requireSignedOnly: {
    args: { space?: string }
    /** `left`: changes that could not be signed, so the setting stayed off. */
    result: { left?: { id: string; name: string | null; collection?: string }[] }
  }
  /** Takes the key of the account's server copy over the one held here, on the person's word. */
  secretKeyUse: { args: None; result: None }
  /** Gives the account its Secret Key, once the sheet's last group is typed; `password` when it has a master password. */
  secretKeyAdd: { args: { lastGroup: string } & FreshProof; result: None }

  moveStatus: { args: None; result: MoveStatus }
  /** Starts the move, or goes on with one that stopped; `choice` answers the removal guard's question. */
  moveStart: { args: { choice?: 'keep' | 'remove' }; result: MoveStatus }
  /** The person doesn't move after all: the held sign-in is ended. */
  moveCancel: { args: None; result: MoveStatus }

  devices: { args: None; result: { devices: DeviceView[] } }
  signOutDevice: { args: { deviceId: string }; result: None }
  /** `clockWrong`: this device's clock is far from the server's. */
  approvals: {
    args: None
    result: { needsProof: boolean; approvals: ApprovalView[]; clockWrong?: boolean }
  }
  /** The account's own fingerprint, which a new device compares after this one approved it. */
  fingerprint: { args: None; result: { fingerprint: string } }
  /** Lets new devices ask to be approved, or stops them; letting them again takes a fresh proof. */
  deviceRequests: { args: { allow: boolean } & FreshProof; result: None }
  /** Words of the public list that start with what was typed, once three letters are there. */
  approvalCompletions: { args: { typed: string }; result: { words: string[] } }
  /** `words` are all five of the new device's; the proof goes to a server that takes one. */
  approve: { args: { id: string; words: string[] } & FreshProof; result: None }
  deny: { args: { id: string }; result: None }

  emergency: {
    args: None
    /** `mailConfigured` false: the server sends no email, so only signed-in devices tell of a request (absent: older server). */
    result: { trusted: GrantView[]; grantors: GrantView[]; mailConfigured?: boolean }
  }
  emergencyInvite: {
    args: { email: string; kind: 'view'; waitDays: number }
    result: EmergencyGrant
  }
  emergencyRevoke: { args: { id: string }; result: None }
  /**
   * The contact accepts or asks, the grantor approves or refuses. Approving skips the rest of the wait, so it alone takes a fresh
   * proof.
   */
  emergencyStep: {
    args: { id: string; step: 'accept' | 'initiate' | 'approve' | 'reject' } & FreshProof
    result: EmergencyGrant
  }
  /** What the grantor compares before confirming: the contact's fingerprint, 12 groups of 5 digits. */
  emergencyContact: {
    args: { id: string }
    result: { name: string; kind: EmergencyKind; waitDays: number; fingerprint: string }
  }
  /** Seals the root key to the contact, if their fingerprint is still the one shown. */
  emergencyConfirm: { args: { id: string; fingerprint: string }; result: EmergencyGrant }
  /** The contact's side once approved: fetches the sealed key and says whether it opens. */
  emergencyKey: {
    args: { id: string }
    result: { grantorId: string; kind: EmergencyKind; opens: boolean; server: string }
  }

  /** `firstNeedsProof`: the server wants a fresh proof with an account's first kit. */
  recoveryKit: { args: None; result: { kit: KitRecord | null; firstNeedsProof?: boolean } }
  /** Mails the one-time code that proves the owner, which replacing a kit and the recovery code take. */
  proofRequest: { args: None; result: None }
  /** Makes a kit and holds it in the core: its pieces are shown once. */
  kitMake: { args: None; result: { kitId: string; pieces: string[] } }
  kitCancel: { args: None; result: None }
  /** Keeps the kit made, once one piece is typed back; `proof` replaces an old kit. */
  kitKeep: { args: { piece: string } & FreshProof; result: { kit: KitRecord | null } }
  kitRemove: { args: { proof: string }; result: None }

  twoStep: { args: None; result: TwoStepView }
  totpBegin: { args: None; result: { secret: string; uri: string } }
  /** Turns the authenticator app on with a code from it; the server always wants a fresh proof beside it (password, or a step's code). */
  totpConfirm: { args: { code: string } & FreshProof; result: None }
  emailBegin: { args: { address: string }; result: None }
  /** `code` is the one mailed to `address`, not the proof: the fresh proof is `proof`, `password`, or `webauthn`. */
  emailConfirm: { args: { address: string; code: string } & FreshProof; result: None }
  emailOff: { args: FreshProof; result: None }
  /** The account's recovery code, or null when it has none; `proof` is a fresh proof that isn't the code. */
  recoveryCode: { args: { proof?: string }; result: { code: string | null } }
  /** Turns the authenticator app off, on a fresh proof. */
  totpOff: { args: FreshProof; result: None }

  /** The security keys, a second step. */
  securityKeys: { args: None; result: { keys: SecurityKeyView[] } }
  /** Makes a security key in the server's own connector page and turns the method on; a fresh proof is always needed. */
  securityKeyAdd: { args: { name: string } & FreshProof; result: { keys: SecurityKeyView[] } }
  securityKeyRemove: { args: { slot: number } & FreshProof; result: { keys: SecurityKeyView[] } }
  /** The passkeys of the account. */
  passkeys: { args: None; result: { passkeys: PasskeyView[] } }
  passkeyAdd: { args: { name: string } & FreshProof; result: { passkey: PasskeyView } }
  /** Removes a passkey, on a fresh proof (the server always asks one). */
  passkeyRemove: { args: { id: string } & FreshProof; result: None }

  profile: { args: None; result: ProfileView }
  /** Changes the master password; `signOutOthers` (default true) ends the other devices' sessions. */
  changePassword: {
    args: { current: string; next: string; signOutOthers?: boolean; proof?: string }
    result: { signedOutOthers: boolean }
  }
  /** Asks to change the sign-in address: the server mails a link to the new one. */
  emailChange: {
    args: { newEmail: string; password: string; proof?: string }
    result: { pendingEmail: string; expiresAt: string | null }
  }
  emailChangeCancel: { args: None; result: None }
  /** Opens the mailed link (or its token). */
  emailChangeConfirm: { args: { token: string }; result: { email: string } }
  /** Erases the account; `typed` is the address typed back. */
  deleteAccount: { args: { typed: string; password: string; proof?: string }; result: None }

  /** What replacing the vault key will touch and what blocks it, or that an unfinished one waits. */
  vaultKeyPlan: { args: None; result: VaultKeyPlan }
  /** Begins it; it goes on while the page answers its questions (`vaultKeyState`, `vaultKeySaved`, `vaultKeyProof`). */
  vaultKeyStart: {
    args: {
      password?: string
      newSecretKey?: boolean
      /** Someone may have a copy of the vault or the server: a new Secret Key is then not left out, and spaces get new keys. */
      copied?: boolean
      makeKit?: boolean
      /** The emergency contacts whose fingerprint was compared, as "grant fingerprint"; the others are removed. */
      keep?: string[]
      dropConflicts?: boolean
      /** The items under an older key that are left behind. */
      goOnWithout?: string[]
      page?: string
    }
    result: VaultKeyState
  }
  vaultKeyResume: { args: VaultKeyPasswordArgs; result: VaultKeyState }
  /** Moves the shared spaces an earlier replacement left on the old key. */
  vaultKeySpaces: { args: VaultKeyPasswordArgs; result: VaultKeyState }
  /**
   * Drops the new keys of an unfinished replacement; one whose keys are in is `finished` instead. `unused` were never put in
   * use; `unknown` is forgotten with no telling.
   */
  vaultKeyAbandon: {
    args: { page?: string }
    result: { outcome: 'finished' | 'superseded' | 'unused' | 'unknown' | 'nothing' }
  }
  /** Deletes, on every device, an item that doesn't open and so stops a replacement. */
  /** `space` for an item of a shared space; `hash` is the content the item was listed with. */
  vaultKeyDeleteItem: {
    args: { id: string; revision: number; hash?: string; space?: string }
    result: Record<string, never>
  }
  /**
   * Where it stands; `used` says the person typed or clicked on the page since it last asked, `seen` that they took note of
   * what is to be destroyed. The new kit and Secret Key go to the `page` that runs it alone.
   */
  vaultKeyState: {
    args: { used?: boolean; page?: string; seen?: boolean }
    result: VaultKeyState
  }
  /** A piece of the new kit and the new Secret Key's last group, typed back; `cancel` changes nothing. */
  vaultKeySaved: {
    args: { piece?: string; lastGroup?: string; cancel?: boolean; page?: string }
    result: VaultKeyState
  }
  vaultKeyProof: {
    args: { proof?: string; webauthn?: boolean; cancel?: boolean; page?: string }
    result: VaultKeyState
  }

  breachConfig: { args: None; result: BreachConfigView }
  breachCheck: { args: { email: string }; result: { breaches: BreachView[] } }
  breachProofStart: { args: None; result: None }
  breachProofFinish: { args: { code: string }; result: None }
}

export type AccountOp = keyof AccountOps

interface VaultKeyPasswordArgs {
  password?: string
  page?: string
}

/** An item of the vault a replacement says something about; `name` where this browser has opened it. */
export interface VaultKeyItem {
  id: string
  kind: string
  name: string | null
}

/** An item that doesn't open, as it was listed: deleting it names exactly that. */
export type VaultKeyBroken = VaultKeyItem & { revision: number; hash?: string }

/** Why a shared space did not move to the new keys (the core's words). */
export interface VaultKeySpaceIssue {
  space: string
  name: string
  reason:
    | 'unreadableItems'
    | 'membersReturned'
    | 'needsSync'
    | 'olderKeys'
    | 'keysMarked'
    | 'unreachable'
    | 'failed'
  /** With `unreadableItems`. */
  items: VaultKeyBroken[]
}

export interface VaultKeyContact {
  grantId: string
  email: string
  /** Null when the contact's keys can't be checked: the contact is removed. */
  fingerprint: string | null
}

export interface VaultKeyPlan {
  /** A replacement was begun and not finished: the rest is absent, and it is resumed. */
  pending: boolean
  hasPassword: boolean
  /** A second step, or a passkey for an account with no password, is asked. */
  needsProof: boolean
  webauthnProof: boolean
  holdsSecretKey: boolean
  server: string
  email: string
  keyVersion?: number
  secretKeyVersion?: number
  canNewSecretKey?: boolean
  /** Whether the passkeys that open the vault can go on doing it. */
  keepsPasskeys?: boolean
  hasKit?: boolean
  items?: number
  sends?: number
  spaces?: number
  passkeys?: number
  contacts?: VaultKeyContact[]
  /** Shared spaces still wait on an earlier replacement. */
  previousKeys?: boolean
  blockers?: { issue: string; space: string | null; spaceName?: string }[]
  /** An unfinished replacement this version can't read, or one of another account: it can only be dropped. */
  unreadable?: boolean
  otherAccount?: boolean
  /** Items with two versions waiting to be merged. */
  conflicts?: number
  /** The other servers that hold copies. */
  replicas?: string[]
  /** Items a sync holds back, and items under an older key. */
  held?: VaultKeyItem[]
  older?: VaultKeyItem[]
  /** Items that don't open: each is deleted before the key can be replaced. */
  broken?: VaultKeyBroken[]
  /** Shared spaces in which some items will not open until their key is replaced. */
  spacesLosingKeys?: string[]
  /** Old shared spaces where someone else has to confirm this account again afterwards. */
  reconfirmSpaces?: string[]
  /** A passkey copy of an old kind opened the vault: it is taken that someone may have a copy. */
  oldPasskeyCopy?: boolean
  /** False while the server can't replace everything a copy of the vault key could open. */
  replacesSafely?: boolean
  /** False where the server takes no passkey copy of the vault key. */
  takesPasskeyCopies?: boolean
  /** Shared spaces whose keys are still to be replaced. */
  spaceKeysToReplace?: boolean
}

export interface VaultKeyResult {
  stage: 'done' | 'spacesPending' | 'notInstalled' | 'signInNeeded' | 'superseded'
  keyVersion: number
  fingerprint: string | null
  /** Whether a new Recovery Kit and a new Secret Key were made for it. Absent after only the spaces were finished. */
  newKit?: boolean
  newSecretKey?: boolean
  /** In one answer only, as the sheet of the new Secret Key is. */
  kitPieces: string[] | null
  sheet: SecretKeySheet | null
  /** Why it stopped short. */
  issue: string | null
  issueItems: VaultKeyItem[]
  droppedPasskeys: number
  droppedContacts: number
  droppedRecovery: number
  /** Servers that still hold old copies, and those that keep them until they are updated. */
  replicasPending: string[]
  replicasKeepingOldCopies: string[]
  pendingSpaces: number
  /** The shared spaces still on their old keys. */
  pendingSpaceNames?: string[]
  leftBehind: VaultKeyItem[]
  reconfirmSpaces: string[]
  /** Shared spaces whose keys only an owner can replace. */
  spacesToAsk: string[]
  /** Shared spaces in which some items don't open until their key is replaced. */
  spacesLosingKeys: string[]
  /** Why each shared space that waits does. */
  spaceIssues: VaultKeySpaceIssue[]
  /** Only this device knows that shared keys are still to be replaced. */
  finishOnThisDevice: boolean
  /** With `superseded`: the server may have taken this try's keys before others took their place. */
  mayHaveBeenInstalled: boolean
}

export interface VaultKeyState {
  running: boolean
  phase?: string
  done?: number
  total?: number
  /** What it waits for. */
  ask?: 'save' | 'proof' | null
  save?: { kitPieces: string[] | null; sheet: SecretKeySheet | null }
  /** The server did not take the proof given last. */
  proofRefused?: boolean
  /** Why the last one stopped. */
  error?: string
  space?: string
  spaceName?: string
  items?: VaultKeyItem[]
  /** A kit and Secret Key were shown for a replacement that was dropped: they were never put in use. */
  destroy?: boolean
  result?: VaultKeyResult
}
export type AccountRequest = { [K in AccountOp]: { op: K } & AccountOps[K]['args'] }[AccountOp]
export type AccountResult<K extends AccountOp = AccountOp> = AccountOps[K]['result']

/* ----------------------------------------------------------------------------------------------- */
/* Validating a request                                                                              */
/* ----------------------------------------------------------------------------------------------- */

type Check = (value: unknown) => boolean
interface Field {
  check: Check
  optional: boolean
}

const text =
  (max: number, min = 0): Check =>
  (value) =>
    typeof value === 'string' && value.length >= min && value.length <= max
const oneOf =
  (...allowed: readonly string[]): Check =>
  (value) =>
    typeof value === 'string' && allowed.includes(value)
const int =
  (min: number, max: number): Check =>
  (value) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
const bool: Check = (value) => typeof value === 'boolean'
const texts =
  (count: number, max: number): Check =>
  (value) =>
    Array.isArray(value) && value.length <= count && value.every(text(max, 1))
/** An id the server or the core made: a UUID, or a kit's id. */
const id = text(64, 1)
/** A server address: an http or https URL; the core refuses http before anything is sent. */
const address: Check = (value) => {
  if (!text(2048, 1)(value)) return false
  try {
    const { protocol } = new URL(value as string)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}
const req = (check: Check): Field => ({ check, optional: false })
const opt = (check: Check): Field => ({ check, optional: true })

/** A proof or a code a person types: short, and never empty when it is asked for. */
const proof = text(256, 1)
/** A password as typed: not empty, and as long as a master password may be. */
const password = text(4096, 1)
const freshProof = { proof: opt(proof), password: opt(password), webauthn: opt(bool) }

const specs: { [K in AccountOp]: Record<string, Field> } = {
  register: {
    server: req(address),
    email: req(text(320, 3)),
    name: req(text(200)),
    password: req(text(4096, 1)),
    inviteToken: opt(text(512, 1)),
    lastGroup: req(text(64)),
  },
  secretKeyNew: { server: req(address), email: req(text(320, 3)) },
  secretKeySheet: { password: req(text(4096, 1)) },
  secretKeyStart: { unlock: opt(text(4096, 1)) },
  secretKeyUse: {},
  signedOnly: { space: opt(id) },
  requireSignedOnly: { space: opt(id) },
  secretKeyAdd: { lastGroup: req(text(64, 1)), ...freshProof },
  moveStatus: {},
  moveStart: { choice: opt(oneOf('keep', 'remove')) },
  moveCancel: {},
  devices: {},
  signOutDevice: { deviceId: req(id) },
  approvals: {},
  fingerprint: {},
  deviceRequests: { allow: req(bool), ...freshProof },
  approvalCompletions: { typed: req(text(40, 1)) },
  approve: {
    id: req(id),
    words: req((value) => Array.isArray(value) && value.length === 5 && value.every(text(40, 1))),
    ...freshProof,
  },
  deny: { id: req(id) },
  emergency: {},
  emergencyInvite: {
    email: req(text(320, 3)),
    kind: req(oneOf('view')),
    waitDays: req(int(1, 90)),
  },
  emergencyRevoke: { id: req(id) },
  emergencyStep: {
    id: req(id),
    step: req(oneOf('accept', 'initiate', 'approve', 'reject')),
    ...freshProof,
  },
  emergencyContact: { id: req(id) },
  emergencyConfirm: { id: req(id), fingerprint: req(text(100, 1)) },
  emergencyKey: { id: req(id) },
  recoveryKit: {},
  proofRequest: {},
  kitMake: {},
  kitCancel: {},
  kitKeep: { piece: req(text(300, 1)), ...freshProof },
  kitRemove: { proof: req(proof) },
  twoStep: {},
  totpBegin: {},
  totpConfirm: { code: req(text(16, 1)), ...freshProof },
  emailBegin: { address: req(text(320, 3)) },
  emailConfirm: { address: req(text(320, 3)), code: req(text(16, 1)), ...freshProof },
  emailOff: { ...freshProof },
  recoveryCode: { proof: opt(proof) },
  totpOff: { ...freshProof },
  securityKeys: {},
  securityKeyAdd: { name: req(text(100, 1)), ...freshProof },
  securityKeyRemove: { slot: req(int(1, 5)), ...freshProof },
  passkeys: {},
  passkeyAdd: { name: req(text(100, 1)), ...freshProof },
  passkeyRemove: { id: req(id), ...freshProof },
  profile: {},
  changePassword: {
    current: req(password),
    next: req(password),
    signOutOthers: opt(bool),
    proof: opt(proof),
  },
  emailChange: { newEmail: req(text(320, 3)), password: req(password), proof: opt(proof) },
  emailChangeCancel: {},
  emailChangeConfirm: { token: req(text(2048, 8)) },
  deleteAccount: { typed: req(text(320, 1)), password: req(password), proof: opt(proof) },
  vaultKeyPlan: {},
  vaultKeyStart: {
    password: opt(password),
    newSecretKey: opt(bool),
    copied: opt(bool),
    makeKit: opt(bool),
    keep: opt(texts(64, 200)),
    dropConflicts: opt(bool),
    goOnWithout: opt(texts(5000, 64)),
    page: opt(text(64)),
  },
  vaultKeyResume: { password: opt(password), page: opt(text(64)) },
  vaultKeySpaces: { password: opt(password), page: opt(text(64)) },
  vaultKeyAbandon: { page: opt(text(64)) },
  vaultKeyDeleteItem: {
    id: req(text(64, 1)),
    revision: req(int(0, Number.MAX_SAFE_INTEGER)),
    hash: opt(text(128, 1)),
    space: opt(id),
  },
  vaultKeyState: { used: opt(bool), page: opt(text(64)), seen: opt(bool) },
  vaultKeySaved: {
    piece: opt(text(300)),
    lastGroup: opt(text(64)),
    cancel: opt(bool),
    page: opt(text(64)),
  },
  vaultKeyProof: {
    proof: opt(proof),
    webauthn: opt(bool),
    cancel: opt(bool),
    page: opt(text(64)),
  },
  breachConfig: {},
  breachCheck: { email: req(text(320, 3)) },
  breachProofStart: {},
  breachProofFinish: { code: req(text(16, 1)) },
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A fresh request of the op's own fields, or null when the op isn't one or a field is missing, of the wrong kind or too big. */
export function parseAccountRequest(raw: unknown): AccountRequest | null {
  if (!isRecord(raw) || typeof raw.op !== 'string' || !Object.hasOwn(specs, raw.op)) return null
  const spec = specs[raw.op as AccountOp]
  const out: Record<string, unknown> = { op: raw.op }
  for (const [name, field] of Object.entries(spec)) {
    const value = Object.hasOwn(raw, name) ? raw[name] : undefined
    if (value === undefined) {
      if (field.optional) continue
      return null
    }
    if (!field.check(value)) return null
    out[name] = value
  }
  return out as unknown as AccountRequest
}

/** Every op, for the tests and the fake core. */
export const accountOps = Object.keys(specs) as AccountOp[]
