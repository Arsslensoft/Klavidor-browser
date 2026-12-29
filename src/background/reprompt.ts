// Master-password re-prompt enforcement (Phase 0 hardening): checks whole-vault `passwordReprompt`
// and per-item `reprompt` flags in the background worker before releasing, copying, sending, or
// filling sensitive secrets — and before allowing a look-alike domain override or weakening the guard.
import type { CoreApi, ItemRef, PageApi } from '../shared/api'
import { BackgroundError } from './errors'

export type FillTargetArgs = {
  loginId?: string
  codeId?: string
  cardId?: string
  identityId?: string
}

export type CopyTargetArgs = Pick<Parameters<PageApi['copy']>[0], 'what' | 'id' | 'ref'>

/** Item refs targeted by a fill request (empty for newly generated passwords/usernames). */
export function fillRefsOf(args: FillTargetArgs): ItemRef[] {
  const refs: ItemRef[] = []
  if (args.loginId !== undefined) refs.push({ kind: 'login', id: args.loginId })
  if (args.codeId !== undefined) refs.push({ kind: 'otp', id: args.codeId })
  if (args.cardId !== undefined) refs.push({ kind: 'card', id: args.cardId })
  if (args.identityId !== undefined) refs.push({ kind: 'identity', id: args.identityId })
  return refs
}

/**
 * The item refs for a sensitive `copy` request, `[]` when a secret has no vault item ref
 * (e.g. a generated password, which still triggers whole-vault re-prompt), or `null` for
 * non-sensitive fields (username, cardholder, email, phone, generated username, decrypted text).
 */
export function copyRepromptTarget(args: CopyTargetArgs): ItemRef[] | null {
  switch (args.what) {
    case 'password':
      return [{ kind: 'login', id: args.id }]
    case 'code':
      return [{ kind: 'otp', id: args.id }]
    case 'backupCode':
      return [{ kind: 'backup-codes', id: args.id }]
    case 'cardNumber':
    case 'cardCode':
    case 'cardPin':
      return [{ kind: 'card', id: args.id }]
    case 'documentNumber':
      return [{ kind: 'identity', id: args.id }]
    case 'noteText':
      return [{ kind: 'note', id: args.id }]
    case 'field':
    case 'history':
      return args.ref === undefined ? null : [args.ref]
    // Neither a generated password nor a safe code has a switch of its own: only the whole-vault re-prompt applies
    case 'generated':
    case 'safeCodeWords':
    case 'safeCodeDigits':
      return []
    default:
      return null
  }
}

/** Maps a duplicate group's `kind` wire name to the `ItemRef['kind']` used by per-item re-prompt. */
export function duplicateRepromptKind(groupKind: string): ItemRef['kind'] | null {
  switch (groupKind) {
    case 'login':
      return 'login'
    case 'account':
      return 'otp'
    case 'service':
      return 'backup-codes'
    case 'note':
      return 'note'
    case 'card':
      return 'card'
    case 'identity':
      return 'identity'
    default:
      return null
  }
}

/** Whether a single vault item has its per-item `reprompt` flag enabled. */
export async function itemHasReprompt(core: CoreApi, ref: ItemRef): Promise<boolean> {
  switch (ref.kind) {
    case 'login':
      return (await core.logins()).find((item) => item.id === ref.id)?.reprompt === true
    case 'otp':
      return (await core.codes()).find((item) => item.id === ref.id)?.reprompt === true
    case 'backup-codes':
      return (await core.backupCodes()).find((item) => item.serviceId === ref.id)?.reprompt === true
    case 'card':
      return (await core.cards()).find((item) => item.id === ref.id)?.reprompt === true
    case 'identity':
      return (await core.identities()).find((item) => item.id === ref.id)?.reprompt === true
    case 'note':
      return (await core.notes()).find((item) => item.id === ref.id)?.reprompt === true
    default:
      return false
  }
}

/** Whether whole-vault re-prompt is enabled or any of `refs` has per-item `reprompt` enabled. */
export async function needsReprompt(
  core: CoreApi,
  refs: readonly ItemRef[] = [],
): Promise<boolean> {
  const settings = await core.settings()
  if (settings.passwordReprompt === true) return true
  for (const ref of refs) {
    if (await itemHasReprompt(core, ref)) return true
  }
  return false
}

/** Whether a fill request requires password re-prompt (whole-vault or per-item). */
export async function needsFillReprompt(core: CoreApi, args: FillTargetArgs): Promise<boolean> {
  const refs = fillRefsOf(args)
  if (refs.length === 0) return false
  return needsReprompt(core, refs)
}

/** Verifies `password` against the unlocked vault's password verifier in the core. */
export async function verifyVaultPassword(
  core: CoreApi,
  password: string | undefined,
): Promise<void> {
  if (password === undefined || password === '') throw new BackgroundError('repromptRequired')
  await core.verifyPassword(password)
}

/**
 * Enforces master-password re-prompt when required by either the whole-vault setting or per-item flags.
 * When `allowPassword` is false (e.g. from the web-page-framed menu), always throws `repromptRequired`
 * without accepting a password from that untrusted surface.
 */
export async function requireReprompt(
  core: CoreApi,
  options: {
    refs?: readonly ItemRef[]
    password?: string
    allowPassword?: boolean
    always?: boolean
  },
): Promise<void> {
  const required = options.always === true || (await needsReprompt(core, options.refs ?? []))
  if (!required) return
  if (options.allowPassword === false) throw new BackgroundError('repromptRequired')
  await verifyVaultPassword(core, options.password)
}
