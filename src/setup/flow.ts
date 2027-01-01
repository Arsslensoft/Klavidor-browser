// The setup tab's steps as a pure reducer (design decision 3, specs browser-vault and
// browser-sync). Screens hold what they show; secrets (passwords, passphrases, codes) never
// enter this state, the forms keep them until they are sent. The one exception is the sheet of a
// Secret Key made during a sign-in, which its step brings and its screen shows.
import type {
  KlavidorNotice,
  SecondMethod,
  SecretKeySheet,
  SignInStep,
  SyncPlace,
  SyncStatus,
  UnsentSpace,
  VaultState,
} from '../shared/api'
import { parseAddress, type AddressProblem } from './address'

/** How the page was opened: first run, "Set up again" (#again), "Sign in again" (#signin), "Remove" (#remove). */
export type Mode = 'first' | 'again' | 'signin' | 'remove'

export type Screen =
  | { name: 'loading' }
  /** `then`: the vault locked while setup was open, and this is the step to go on with. */
  | { name: 'unlock'; wrongPasswords: number; then?: Screen }
  | { name: 'password' }
  | { name: 'place' }
  | { name: 'address' }
  | { name: 'access'; refused: boolean }
  | { name: 'form' }
  | { name: 'second'; methods: SecondMethod[]; unsupported: string[] }
  | { name: 'approval'; phrase: string[]; requestId: string }
  | { name: 'compare'; fingerprint: string; asked: number[]; mayHaveNothing?: boolean }
  /** Klavidor Server, during a passkey sign-in: whether an older copy than one seen is opened. */
  | { name: 'takeBack' }
  | { name: 'masterPassword' }
  /** Klavidor Server, during a passkey sign-in: the Secret Key is asked for. */
  | { name: 'secretKey' }
  /** Klavidor Server: the sheet of a Secret Key made during a passkey sign-in, until its last group is typed. */
  | { name: 'secretKeySheet'; sheet: SecretKeySheet }
  /** Klavidor Server: making an account (account/accountScreens.tsx). */
  | { name: 'register' }
  /** Klavidor Server: the vault moves off WebDAV into it, once the person says so. */
  | {
      name: 'move'
      source: 'webdav'
      counts: Record<string, number>
      files: number
      resumed: boolean
    }
  | { name: 'passphrase' }
  | { name: 'firstSync'; adds: number; removes: number; leaves?: boolean | undefined }
  | { name: 'unsent'; spaces: UnsentSpace[] }
  | { name: 'done'; status: SyncStatus | null; notices?: KlavidorNotice[] }
  | { name: 'remove' }
  | { name: 'removed' }

export type ScreenName = Screen['name']

/** A sync problem to show in the app's words (`message` is the background's own, when it has one). */
export interface ProblemInfo {
  problem: string
  message?: string
  /** The server may have been restored from a backup: the form offers the way out. */
  restorable?: boolean
}

export interface FlowState {
  mode: Mode
  screen: Screen
  place: SyncPlace | null
  /** The server or folder address, as accepted by parseAddress. */
  address: string
  addressError: AddressProblem | null
  error: ProblemInfo | null
  /** Where the browser syncs now, when set up again. */
  current: SyncStatus | null
  /** An unfinished replacement of the vault key may or may not have reached the server: the form says to keep both. */
  unsettled?: boolean
}

export const initialState: FlowState = {
  mode: 'first',
  screen: { name: 'loading' },
  place: null,
  address: '',
  addressError: null,
  error: null,
  current: null,
}

export type FlowEvent =
  /** The page opened: how, and the vault's state (null for #remove, which needs none). */
  | { type: 'loaded'; mode: Mode; vault: VaultState | null }
  /** The vault locked by itself while setup was open: its password first, then the same step again. */
  | { type: 'locked' }
  | { type: 'unlocked' }
  | { type: 'wrongPassword'; wrongPasswords: number }
  | { type: 'created' }
  | { type: 'place'; place: SyncPlace }
  | { type: 'register' }
  | { type: 'address'; text: string }
  | { type: 'accessRefused' }
  /** `unsettled`: an unfinished replacement of the vault key may or may not have reached the server. */
  | { type: 'accessGranted'; unsettled?: boolean }
  | { type: 'step'; step: SignInStep }
  /** A failure with no step of its own (the server check, a message the background refused). */
  | { type: 'failed'; problem: string; message?: string }
  /** What was wrong is dealt with: the step is as it was, without it. */
  | { type: 'cleared' }
  /** The background stopped since the sign-in started: it has none to answer, and the person signs in again. */
  | { type: 'lost'; message: string }
  | { type: 'back' }
  | { type: 'skip' }
  | { type: 'cancelled' }
  | { type: 'removed' }
  | { type: 'restart' }

const withScreen = (state: FlowState, screen: Screen): FlowState => ({
  ...state,
  screen,
  error: null,
})

function afterUnlock(state: FlowState): FlowState {
  if (state.mode === 'signin' && state.place !== null && state.address !== '')
    return withScreen(state, { name: 'address' })
  return withScreen(state, { name: 'place' })
}

/** The vault locked under a step: what the person chose (place, address) is kept, and the step comes back once it is open. */
function locked(state: FlowState): FlowState {
  const { screen } = state
  if (
    screen.name === 'unlock' ||
    screen.name === 'loading' ||
    screen.name === 'password' ||
    screen.name === 'remove' ||
    screen.name === 'removed'
  )
    return state
  // Asked again after the unlock: whether access was refused before says nothing then, and a Secret Key sheet's plaintext is never retained across a lock
  const then: Screen =
    screen.name === 'access'
      ? { name: 'access', refused: false }
      : screen.name === 'secretKeySheet' || screen.name === 'register'
        ? { name: 'form' }
        : screen
  return withScreen(state, { name: 'unlock', wrongPasswords: 0, then })
}

function loaded(state: FlowState, mode: Mode, vault: VaultState | null): FlowState {
  const next: FlowState = { ...state, mode }
  if (mode === 'remove') return withScreen(next, { name: 'remove' })
  if (vault === null || !vault.exists)
    return withScreen({ ...next, mode: 'first' }, { name: 'password' })
  // A vault that exists is never first-run, whichever way the page was opened
  if (next.mode === 'first') next.mode = 'again'
  next.current = vault.sync ?? null
  if (mode === 'signin' && vault.sync !== undefined) {
    next.place = vault.sync.place
    next.address = vault.sync.server
  }
  if (!vault.unlocked)
    return withScreen(next, { name: 'unlock', wrongPasswords: vault.wrongPasswords })
  return afterUnlock(next)
}

const typedAgain = new Set([
  'secretKeyTypo',
  'secretKeyInvalid',
  'secretKeyOtherAccount',
  'secretKeyNotTyped',
])

function failed(
  state: FlowState,
  problem: string,
  message?: string,
  restorable?: boolean,
): FlowState {
  const error: ProblemInfo = {
    problem,
    ...(message === undefined ? {} : { message }),
    ...(restorable === true ? { restorable } : {}),
  }
  // A wrong sync passphrase is asked again, wherever it was first typed
  if (problem === 'key') return { ...state, screen: { name: 'passphrase' }, error }
  // The second step came too late: the core dropped the sign-in, which starts again from the password
  // The server's older keys ended the sign-in: the form's screen says so and asks
  if (problem === 'challengeExpired' || problem === 'keysWentBack')
    return { ...state, screen: { name: 'form' }, error }
  // So did what an approval gave, once it was used up
  if (problem === 'approvalExpired') return { ...state, screen: { name: 'form' }, error }
  switch (state.screen.name) {
    case 'secretKey':
    case 'secretKeySheet':
      // What was typed is asked again; anything else ended the sign-in
      return typedAgain.has(problem)
        ? { ...state, error }
        : { ...state, screen: { name: 'form' }, error }
    case 'access':
      return { ...state, screen: { name: 'address' }, error }
    case 'approval':
    case 'compare':
    case 'takeBack':
      return { ...state, screen: { name: 'form' }, error }
    default:
      return { ...state, error }
  }
}

function stepped(state: FlowState, step: SignInStep): FlowState {
  switch (step.step) {
    case 'done':
      return withScreen(state, {
        name: 'done',
        status: step.status,
        ...(step.notices ? { notices: step.notices } : {}),
      })
    case 'secretKey':
      return withScreen(state, { name: 'secretKey' })
    case 'secretKeySheet': {
      const { step: _, ...sheet } = step
      return withScreen(state, { name: 'secretKeySheet', sheet })
    }
    case 'second':
      return withScreen(state, {
        name: 'second',
        methods: step.methods,
        unsupported: step.unsupported,
      })
    case 'approval':
      // The poll's answers repeat the step until it is approved
      if (state.screen.name === 'approval' && state.screen.requestId === step.requestId)
        return state
      return withScreen(state, { name: 'approval', phrase: step.phrase, requestId: step.requestId })
    case 'compare':
      return withScreen(state, {
        name: 'compare',
        fingerprint: step.fingerprint,
        asked: step.asked,
        ...(step.mayHaveNothing === true ? { mayHaveNothing: true } : {}),
      })
    case 'takeBack':
      return withScreen(state, { name: 'takeBack' })
    case 'masterPassword':
      return withScreen(state, { name: 'masterPassword' })
    case 'move':
      return withScreen(state, {
        name: 'move',
        source: step.source,
        counts: step.counts,
        files: step.files,
        resumed: step.resumed,
      })
    case 'passphrase':
      return withScreen(state, { name: 'passphrase' })
    case 'firstSync':
      return withScreen(state, {
        name: 'firstSync',
        adds: step.adds,
        removes: step.removes,
        leaves: step.leaves,
      })
    case 'unsent':
      return withScreen(state, { name: 'unsent', spaces: step.spaces })
    case 'error':
      return failed(state, step.problem, step.message, step.restorable)
  }
}

function back(state: FlowState): FlowState {
  switch (state.screen.name) {
    case 'address':
      return withScreen({ ...state, addressError: null }, { name: 'place' })
    case 'access':
    case 'form':
      return withScreen(state, { name: 'address' })
    case 'register':
      return withScreen(state, { name: 'form' })
    case 'second':
    case 'approval':
    case 'compare':
    case 'takeBack':
    case 'masterPassword':
    case 'secretKey':
    case 'secretKeySheet':
    case 'passphrase':
    case 'firstSync':
    case 'unsent':
      return withScreen(state, { name: 'form' })
    default:
      return state
  }
}

export function reduce(state: FlowState, event: FlowEvent): FlowState {
  switch (event.type) {
    case 'loaded':
      return loaded(state, event.mode, event.vault)
    case 'locked':
      return locked(state)
    case 'unlocked':
      return state.screen.name === 'unlock' && state.screen.then !== undefined
        ? withScreen(state, state.screen.then)
        : afterUnlock(state)
    case 'wrongPassword':
      return {
        ...state,
        screen: {
          ...(state.screen.name === 'unlock' ? state.screen : { name: 'unlock' }),
          wrongPasswords: event.wrongPasswords,
        },
      }
    case 'created':
      return withScreen(state, { name: 'place' })
    case 'place':
      return withScreen(
        { ...state, place: event.place, address: '', addressError: null },
        { name: 'address' },
      )
    case 'register':
      return withScreen(state, { name: 'register' })
    case 'address': {
      const parsed = parseAddress(event.text)
      if (!parsed.ok) return { ...state, addressError: parsed.reason, error: null }
      return withScreen(
        { ...state, address: parsed.address, addressError: null },
        { name: 'access', refused: false },
      )
    }
    case 'accessRefused':
      return { ...state, screen: { name: 'access', refused: true }, error: null }
    case 'accessGranted':
      return withScreen({ ...state, unsettled: event.unsettled === true }, { name: 'form' })
    case 'step':
      return stepped(state, event.step)
    case 'failed':
      return failed(state, event.problem, event.message)
    case 'cleared':
      return { ...state, error: null }
    case 'lost':
      return {
        ...state,
        screen: { name: 'form' },
        error: { problem: 'setup', message: event.message },
      }
    case 'back':
      return back(state)
    case 'skip':
      return withScreen(state, { name: 'done', status: state.current })
    case 'cancelled':
      return withScreen(state, { name: 'place' })
    case 'removed':
      return withScreen({ ...initialState, mode: 'first' }, { name: 'removed' })
    case 'restart':
      return withScreen({ ...initialState, mode: 'first' }, { name: 'password' })
  }
}

/** "Step n of total" for the screens that belong to one, or null. */
export function progressOf(state: FlowState): { step: number; total: number } | null {
  const first = state.mode === 'first'
  const stage = (() => {
    switch (state.screen.name) {
      case 'password':
        return 1
      case 'place':
      case 'address':
      case 'access':
        return 2
      case 'form':
      case 'register':
      case 'second':
      case 'approval':
      case 'compare':
      case 'masterPassword':
      case 'secretKey':
      case 'secretKeySheet':
        return 3
      case 'passphrase':
      case 'firstSync':
      case 'unsent':
      case 'move':
        return 4
      default:
        return 0
    }
  })()
  if (stage === 0) return null
  return first ? { step: stage, total: 4 } : { step: stage - 1, total: 3 }
}
