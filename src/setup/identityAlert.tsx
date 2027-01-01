// The server shows another identity than this browser holds it to: said where it stopped a sign-in or a sign-up, with the way to
// accept the new one, in two presses.
import { useState } from 'preact/hooks'
import type { FlowState } from './flow'
import { t } from './i18n'
import { ask } from './send'
import { Alert, Status, type Dispatch } from './ui'

interface Props {
  state: FlowState
  dispatch: Dispatch
  busy: boolean
  run: (work: () => Promise<void>) => Promise<void>
  /** What is said once the new identity will be accepted: what the person does next. */
  next: string
}

export function IdentityAlert({ state, dispatch, busy, run, next }: Props) {
  const [accepting, setAccepting] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const accept = () =>
    void run(async () => {
      await ask('forgetServerIdentity', { server: state.address })
      setAccepting(false)
      setAccepted(true)
      dispatch({ type: 'cleared' })
    })

  if (state.error?.problem !== 'serverIdentity')
    return accepted && !busy && state.error === null ? <Status>{next}</Status> : null

  return (
    <Alert>
      <p>{t('setup_identity_changed', state.address)}</p>
      {accepting ? <p>{t('setup_identity_sure')}</p> : null}
      <div class="inline-actions">
        <button
          type="button"
          class="secondary small"
          disabled={busy}
          onClick={() => (accepting ? accept() : setAccepting(true))}
        >
          {t(accepting ? 'setup_identity_accept_yes' : 'setup_identity_accept')}
        </button>
      </div>
    </Alert>
  )
}
