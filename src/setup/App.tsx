// The setup tab: first run, "Set up again" (#again), "Sign in again" (#signin) and "Remove Klavidor
// from this browser" (#remove). The steps are flow.ts's; each screen asks the background.
import { useEffect, useReducer, useRef } from 'preact/hooks'
import { RepromptHost } from '../popup/reprompt'
import { isAutomatedBrowser } from '../shared/automation'
import { holdSignIn } from '../shared/setup-port'
import { useVaultLock } from '../shared/vault-lock'
import { initialState, reduce, type FlowState, type Mode, type ProblemInfo } from './flow'
import { t } from './i18n'
import { heldMoveStep, MoveScreen, RegisterScreen } from './accountScreens'
import { AccessScreen, AddressScreen, FormScreen, PlaceScreen } from './placeScreens'
import { ask } from './send'
import {
  ApprovalScreen,
  CompareScreen,
  TakeBackScreen,
  FirstSyncScreen,
  MasterPasswordScreen,
  PassphraseScreen,
  SecondScreen,
  SecretKeyScreen,
  SecretKeySheetScreen,
  UnsentScreen,
} from './stepScreens'
import { Actions, FlowContext, Frame, Status, type Dispatch } from './ui'
import {
  DoneScreen,
  PasswordScreen,
  RemoveScreen,
  RemovedScreen,
  UnlockScreen,
} from './vaultScreens'

/** The screens of a sign-in that waits for its next answer in the background's memory. */
const waiting = new Set<FlowState['screen']['name']>([
  'second',
  'approval',
  'compare',
  'takeBack',
  'masterPassword',
  'secretKey',
  'secretKeySheet',
  'passphrase',
  'firstSync',
  'unsent',
  'move',
])

/** How the page was opened, from its address's fragment. */
export function modeOf(hash: string): Mode {
  switch (hash.replace(/^#/, '')) {
    case 'again':
      return 'again'
    case 'signin':
      return 'signin'
    case 'remove':
      return 'remove'
    default:
      return 'first'
  }
}

/** Reads the vault's state and routes to the first screen. */
export async function boot(dispatch: Dispatch, hash: string): Promise<void> {
  const mode = modeOf(hash)
  if (mode === 'remove') {
    dispatch({ type: 'loaded', mode, vault: null })
    return
  }
  try {
    const view = await ask('popup', isAutomatedBrowser() ? { automated: true } : undefined)
    dispatch({ type: 'loaded', mode, vault: view.state })
  } catch {
    dispatch({ type: 'failed', problem: 'setup', message: t('setup_error_load') })
  }
}

function Loading({ error, retry }: { error: ProblemInfo | null; retry: () => void }) {
  return (
    <Frame title={t('setup_loading_title')} error={error}>
      <Status>{t('setup_loading')}</Status>
      <Actions>
        <button type="button" class="secondary" onClick={retry}>
          {t('setup_retry')}
        </button>
      </Actions>
    </Frame>
  )
}

/** The screen of the step the flow is at. */
function Step({ state, dispatch }: { state: FlowState; dispatch: Dispatch }) {
  const props = { state, dispatch }
  switch (state.screen.name) {
    case 'loading':
      return <Loading error={state.error} retry={() => void boot(dispatch, window.location.hash)} />
    case 'unlock':
      return <UnlockScreen {...props} />
    case 'password':
      return <PasswordScreen {...props} />
    case 'place':
      return <PlaceScreen {...props} />
    case 'address':
      return <AddressScreen {...props} />
    case 'access':
      return <AccessScreen {...props} />
    case 'form':
      return <FormScreen {...props} />
    case 'register':
      return <RegisterScreen {...props} />
    case 'move':
      return <MoveScreen {...props} />
    case 'second':
      return <SecondScreen {...props} />
    case 'approval':
      return <ApprovalScreen {...props} />
    case 'compare':
      return <CompareScreen {...props} />
    case 'takeBack':
      return <TakeBackScreen {...props} />
    case 'masterPassword':
      return <MasterPasswordScreen {...props} />
    case 'secretKey':
      return <SecretKeyScreen {...props} />
    case 'secretKeySheet':
      return <SecretKeySheetScreen {...props} />
    case 'passphrase':
      return <PassphraseScreen {...props} />
    case 'firstSync':
      return <FirstSyncScreen {...props} />
    case 'unsent':
      return <UnsentScreen {...props} />
    case 'done':
      return <DoneScreen {...props} />
    case 'remove':
      return <RemoveScreen {...props} />
    case 'removed':
      return <RemovedScreen {...props} />
  }
}

export function App() {
  const [state, dispatch] = useReducer(reduce, initialState)
  const looked = useRef(false)

  // The vault locked: unmount any active screen (including <EmergencySheet> plaintext Secret Key and QR code) immediately
  useVaultLock(
    () => dispatch({ type: 'locked' }),
    async () =>
      (await ask('pageState', isAutomatedBrowser() ? { automated: true } : undefined)).unlocked,
  )

  // The background is kept while a sign-in waits: stopped, it would forget it. It is held on the form
  // and on the registration too, where a sign-in runs (SSO may take minutes), so that closing the
  // page at any moment is seen and ends what was begun
  const held = waiting.has(state.screen.name) || ['form', 'register'].includes(state.screen.name)
  useEffect(() => (held ? holdSignIn() : undefined), [held])

  // Going back from a waiting step leaves the sign-in: it is ended, so no session stays behind on the server
  const wasWaiting = useRef(false)
  useEffect(() => {
    const name = state.screen.name
    // A lock takes the step away and brings it back, and ends the sign-in itself
    if (name === 'loading' || name === 'unlock') return
    if (wasWaiting.current && !waiting.has(name) && name !== 'done') {
      void ask('cancelSignIn').catch(() => undefined)
    }
    wasWaiting.current = waiting.has(name)
  }, [state.screen.name])

  // A sign-in held for a move (setup was left, or the browser stopped, before the answer) is shown again before any place is chosen
  useEffect(() => {
    if (state.screen.name !== 'place' || looked.current) return
    looked.current = true
    void heldMoveStep().then((step) => {
      if (step !== null) dispatch({ type: 'step', step })
    })
  }, [state.screen.name])

  useEffect(() => {
    document.title = t('setup_title')
    document.documentElement.lang = chrome.i18n.getUILanguage()
    const start = () => void boot(dispatch, window.location.hash)
    start()
    window.addEventListener('hashchange', start)
    return () => window.removeEventListener('hashchange', start)
  }, [])

  return (
    <FlowContext.Provider value={state}>
      <Step state={state} dispatch={dispatch} />
      <RepromptHost />
    </FlowContext.Provider>
  )
}
