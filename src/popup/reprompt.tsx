// Master-password re-prompt dialog for popup actions (Phase 0 hardening): asks for the vault
// password in Klavidor's own window before showing, copying, filling, sending, or weakening
// protection. Verification always happens in the background worker; nothing is leaked on cancel
// or wrong password.
import { useEffect, useId, useState } from 'preact/hooks'
import type { ItemRef } from '../shared/api'
import { Button, Group, Notice, Switch, useToast } from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import { PasswordInput } from './shell-settings'
import { ask } from './send'

/** Returned by `withReprompt` when the person cancels the password prompt. */
export const repromptCancelled = Symbol('repromptCancelled')

export type RepromptReason =
  'show' | 'copy' | 'fill' | 'lookAlike' | 'send' | 'setting' | 'share' | 'sync'

const reasonText: Record<RepromptReason, string> = {
  show: 'hardening_promptShow',
  copy: 'hardening_promptCopy',
  fill: 'hardening_promptFill',
  lookAlike: 'hardening_promptLookAlike',
  send: 'hardening_promptSend',
  setting: 'hardening_promptSetting',
  share: 'hardening_promptShare',
  sync: 'hardening_promptSync',
}

interface PendingPrompt {
  id: number
  reason: RepromptReason
  submit: (password: string) => Promise<void>
  cancel: () => void
}

let nextPromptId = 1
let pending: PendingPrompt | undefined
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

function askReprompt(
  reason: RepromptReason,
  verify: (password: string) => Promise<void>,
): Promise<boolean> {
  // Never hang if called from a page that has not mounted <RepromptHost />
  if (listeners.size === 0) return Promise.reject(new Error('repromptRequired'))
  pending?.cancel()
  return new Promise((resolve, reject) => {
    let settled = false
    const id = nextPromptId++
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      if (pending?.id === id) pending = undefined
      notify()
      resolve(ok)
    }
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      if (pending?.id === id) pending = undefined
      notify()
      reject(error)
    }
    const cancel = () => finish(false)
    pending = {
      id,
      reason,
      cancel,
      submit: async (password) => {
        try {
          await verify(password)
          finish(true)
        } catch (error) {
          if (error instanceof Error && error.message === 'wrongPassword') throw error
          fail(error)
        }
      },
    }
    notify()
  })
}

/**
 * Runs `run` without a password first; if the background answers `repromptRequired`, prompts the
 * person for their vault password and re-runs `run(password)` until verified or cancelled.
 */
export async function withReprompt<T>(
  run: (password?: string) => Promise<T>,
  reason: RepromptReason,
): Promise<T | typeof repromptCancelled> {
  try {
    return await run(undefined)
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'repromptRequired') throw error
  }
  let output: T | undefined
  const ok = await askReprompt(reason, async (password) => {
    output = await run(password)
  })
  return ok ? (output as T) : repromptCancelled
}

/** Renders the password re-prompt overlay once in the popup, above every page. */
export function RepromptHost() {
  const [, setTick] = useState(0)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const titleId = useId()
  const bodyId = useId()

  useEffect(() => {
    const listener = () => {
      setPassword('')
      setBusy(false)
      setError(undefined)
      setTick((tick) => tick + 1)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      pending?.cancel()
    }
  }, [])

  if (pending === undefined) return null
  const current = pending

  const onSubmit = async () => {
    if (busy || password === '') return
    const typed = password
    setBusy(true)
    setError(undefined)
    try {
      await current.submit(typed)
      if (pending !== current) return
      setPassword('')
    } catch (failure) {
      if (pending !== current) return
      setPassword('')
      setError(
        failure instanceof Error && failure.message === 'wrongPassword'
          ? t('hardening_errorWrongPassword')
          : errorMessage(failure),
      )
      setBusy(false)
    }
  }

  return (
    <div class="fill-confirm reprompt-overlay">
      <div
        class="confirm"
        role="alertdialog"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            setPassword('')
            current.cancel()
          }
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void onSubmit()
          }}
        >
          <p class="title" id={titleId}>
            {t('hardening_promptTitle')}
          </p>
          <p class="body-text" id={bodyId}>
            {t(reasonText[current.reason])}
          </p>
          {error !== undefined && <Notice kind="error">{error}</Notice>}
          <PasswordInput
            key={current.id}
            label={t('hardening_promptPasswordLabel')}
            value={password}
            onInput={setPassword}
            autocomplete="current-password"
            invalid={error !== undefined}
            autofocus
          />
          <div class="actions">
            <Button
              disabled={busy}
              onClick={() => {
                setPassword('')
                current.cancel()
              }}
            >
              {t('popup_cancel')}
            </Button>
            <Button kind="primary" type="submit" busy={busy} disabled={password === ''}>
              {t('hardening_promptConfirm')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}

/** Per-item switch on a login, card, identity or note page to require vault-password re-prompt. */
export function ItemRepromptToggle(props: {
  item: ItemRef
  reprompt: boolean
  onChanged: () => Promise<void>
}) {
  const say = useToast()
  const [busy, setBusy] = useState(false)

  const toggle = async (next: boolean) => {
    setBusy(true)
    try {
      const result = await withReprompt(
        (password) =>
          ask('setReprompt', {
            ref: props.item,
            reprompt: next,
            ...(password === undefined ? {} : { password }),
          }),
        'setting',
      )
      if (result !== repromptCancelled) await props.onChanged()
    } catch (failure) {
      say(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Group>
      <Switch
        label={t('hardening_itemReprompt')}
        detail={t('hardening_itemRepromptDetail')}
        checked={props.reprompt}
        disabled={busy}
        onChange={(checked) => void toggle(checked)}
      />
    </Group>
  )
}
