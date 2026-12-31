// Changing an item's type: an import often brings recovery codes, keys and logins in as notes. `ConvertCoreApi` is what the
// background calls in the Dart core (core/lib/src/vault_convert.dart, answered by name), `ConvertPageApi` what the popup may ask
// the background, which checks the sender and asks for the vault password of an item that wants it. A draft holds the item's
// secrets, for the form that shows them: it goes to the page that asked and nowhere else.
import type {
  CardFull,
  CardInput,
  CodePreview,
  FieldInput,
  IdentityFull,
  IdentityInput,
  ItemRef,
  LoginInput,
  NoteInput,
  WebsiteRuleView,
} from './api'
import type { CryptoWarning } from './keys-api'

/** The types an item can become, by the core's names. A safe code is only ever a source. */
export type ConvertKind =
  'login' | 'note' | 'code' | 'backupCodes' | 'card' | 'identity' | 'contact' | 'key' | 'safeCode'

export const convertTargetKinds: readonly ConvertKind[] = [
  'login',
  'note',
  'code',
  'backupCodes',
  'card',
  'identity',
  'contact',
  'key',
]

/** A type an item can become; `suggested` when its content is recognised as one. */
export interface ConvertTarget {
  kind: ConvertKind
  suggested: boolean
}

/** What the form says on top, besides to check what was filled in. */
export type ConvertNotice = 'filesStay' | 'historyStays' | 'codesUnsure'

/** What becomes of an original that has no Trash. */
export type OldChoice = 'delete' | 'keep'

/** The labels the core gives a value that has no place in the new type, by the core's keys. */
export type ConvertLabels = Record<string, string>

export interface ConvertLoginDraft {
  name: string
  username: string
  password: string
  websites: string[]
  websiteRules: WebsiteRuleView[]
  note?: string
}

export interface ConvertNoteDraft {
  title: string
  text: string
}

/** As a code read from a page: what it would be called, and the code that has its secret already. No secret comes. */
export type ConvertCodeDraft = Pick<CodePreview, 'issuer' | 'account' | 'website' | 'existing'> & {
  note?: string
}

export interface ConvertBackupDraft {
  name: string
  /** The codes, one to a line. */
  text: string
  note?: string
  website?: string
}

export interface ConvertContactDraft {
  name: string
  company?: string
  email?: string
  phone?: string
  address?: string
  note?: string
}

/** A key as the import form says it before adding it; its private half stays in the core. */
export interface ConvertKeyDraft {
  name: string
  kind: 'ssh' | 'signing' | 'exchange' | 'pgp' | 'other'
  algorithm: string
  fingerprint: string
  userIds: string[]
  canBeSsh: boolean
  warnings?: CryptoWarning[]
  note?: string
  expiresOn?: string
  /** The vault holds this key already. */
  held?: { id: string; name: string }
}

/** The new item as its type's form takes it, under the member its `kind` names. Nothing is saved yet. */
export interface ConvertDraft {
  kind: ConvertKind
  /** What the item was when the draft was read: the save says it again, and is refused as `stale` once the item changed. */
  seen: string
  notices: ConvertNotice[]
  /** The original has no Trash: saving asks what becomes of it. */
  asks: boolean
  /** The custom fields, hidden values too. */
  fields: FieldInput[]
  pinned: boolean
  reprompt: boolean
  login?: ConvertLoginDraft
  note?: ConvertNoteDraft
  code?: ConvertCodeDraft
  backupCodes?: ConvertBackupDraft
  card?: CardFull
  identity?: IdentityFull
  contact?: ConvertContactDraft
  key?: ConvertKeyDraft
}

export interface ConvertCodeInput {
  name: string
  note?: string
  fields?: FieldInput[]
}

export interface ConvertBackupInput {
  name: string
  text: string
  note?: string
  fields?: FieldInput[]
}

export interface ConvertContactInput extends ConvertContactDraft {
  fields?: FieldInput[]
}

export interface ConvertKeyInput {
  name: string
  asSsh?: boolean
  note?: string
  fields?: FieldInput[]
}

/** What each type's form holds, by the type. */
export interface ConvertInputs {
  login: LoginInput
  note: NoteInput
  code: ConvertCodeInput
  backupCodes: ConvertBackupInput
  card: CardInput
  identity: IdentityInput
  contact: ConvertContactInput
  key: ConvertKeyInput
}

export interface ConvertFrom {
  ref: ItemRef
  to: ConvertKind
  labels: ConvertLabels
  /** An encrypted key's. */
  passphrase?: string
}

export interface ConvertSave extends ConvertFrom {
  seen: string
  input: ConvertInputs[keyof ConvertInputs]
  old?: OldChoice
}

/** The new item, and what `convertUndo` takes back the change with. */
export interface Converted {
  ref: ItemRef
  undo: string
  /** The original was to be deleted and could not be: both are there. */
  originalKept?: boolean
}

/** What the background calls in the core. */
export interface ConvertCoreApi {
  /** What the item can become, suggested first; empty for one that can't change its type here. */
  convertTargets(ref: ItemRef): Promise<ConvertTarget[]>
  convertDraft(args: ConvertFrom): Promise<ConvertDraft>
  /** Adds the new item and moves, deletes or keeps the old one: a deletion only once the new item is written. */
  convertSave(args: ConvertSave): Promise<Converted>
  /** The new item goes and the old one comes back, links included. */
  convertUndo(undo: string): Promise<void>
}

/** A save as a page sends it: the form's input under the member `to` names, so that each is checked as its type's own. */
export type ConvertSaveRequest = ConvertFrom & { [K in keyof ConvertInputs]?: ConvertInputs[K] } & {
  seen: string
  old?: OldChoice
  password?: string
}

/** What the extension's own pages may ask the background (each request is `{ kind, ...args }`). */
export interface ConvertPageApi {
  convertTargets(args: { ref: ItemRef }): Promise<ConvertTarget[]>
  convertDraft(args: ConvertFrom & { password?: string }): Promise<ConvertDraft>
  convertSave(args: ConvertSaveRequest): Promise<Converted>
  convertUndo(args: { undo: string }): Promise<void>
}
