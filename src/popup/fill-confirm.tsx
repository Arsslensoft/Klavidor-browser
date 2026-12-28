// The question the popup asks before it fills a page that is not the plain case: an http page, a frame inside the page (a payment
// provider's), another site than the login's, or an address that looks like another site's. `fillChecked` asks the background what
// the fill would reach (`fillPlan`), asks the person if it must (including vault-password verification when re-prompt is enabled
// for the vault or item), and fills only the frame they were shown.
import { useEffect, useId, useState } from 'preact/hooks'
import type { FillPlan } from '../shared/fill-api'
import { Button, Confirm, Notice } from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import './fill.css'
import { repromptCancelled, withReprompt } from './reprompt'
import { ask } from './send'
import { PasswordInput } from './shell-settings'

/** What the popup fills with: a login, a code, a card or an identity. */
export type FillItem = { loginId?: string; codeId?: string; cardId?: string; identityId?: string }

type Wait = NonNullable<FillPlan['confirm']>

interface Pending {
  id: number
  wait: Wait
  reprompt: boolean
  done: (yes: boolean) => void
  /** When `reprompt` is true, runs the verified fill inside the dialog so wrong passwords stay open for retry. */
  verify?: (password: string) => Promise<void>
}

let nextPendingId = 1
let pending: Pending | undefined
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

/** Shows the question and answers with the person's word; a second question cancels the first. */
export function askToFill(wait: Wait): Promise<boolean> {
  pending?.done(false)
  const id = nextPendingId++
  return new Promise((resolve) => {
    pending = {
      id,
      wait,
      reprompt: false,
      done: (yes) => {
        if (pending?.id === id) pending = undefined
        notify()
        resolve(yes)
      },
    }
    notify()
  })
}

/** Shows the question with a required vault-password field, verifying via `verify` before resolving true. */
function askToFillWithPassword(
  wait: Wait,
  verify: (password: string) => Promise<void>,
): Promise<boolean> {
  pending?.done(false)
  const id = nextPendingId++
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (yes: boolean) => {
      if (settled) return
      settled = true
      if (pending?.id === id) pending = undefined
      notify()
      resolve(yes)
    }
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      if (pending?.id === id) pending = undefined
      notify()
      reject(error)
    }
    pending = {
      id,
      wait,
      reprompt: true,
      done: finish,
      verify: async (password) => {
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
 * Fills the tab with the item, after asking when the fill would reach an http page, a frame inside the page, or another site;
 * false when the person said no. Enforces vault-password re-prompt when the vault setting or per-item flag requires it.
 * A refused or failed plan does not stop the fill: the background checks the same things again and refuses what needs a yes or
 * password on its own.
 */
export async function fillChecked(tabId: number, item: FillItem): Promise<boolean> {
  let plan: FillPlan
  try {
    plan = await ask('fillPlan', { tabId, ...item })
  } catch {
    plan = { confirm: null }
  }
  const wait = plan.confirm
  if (wait === null) {
    const result = await withReprompt(
      (password) =>
        ask('fill', {
          tabId,
          ...item,
          ...(password === undefined ? {} : { password }),
        }),
      'fill',
    )
    return result !== repromptCancelled
  }
  if (plan.reprompt === true) {
    return askToFillWithPassword(wait, async (password) => {
      await ask('fill', {
        tabId,
        ...item,
        frameId: wait.frameId,
        confirmed: true,
        shownOrigin: wait.origin,
        password,
      })
    })
  }
  if (!(await askToFill(wait))) return false
  // The address the person said yes to goes with it: the frame may have gone elsewhere while they read it
  const result = await withReprompt(
    (password) =>
      ask('fill', {
        tabId,
        ...item,
        frameId: wait.frameId,
        confirmed: true,
        shownOrigin: wait.origin,
        ...(password === undefined ? {} : { password }),
      }),
    wait.reason === 'lookAlike' ? 'lookAlike' : 'fill',
  )
  return result !== repromptCancelled
}

/** Where the question shows; the popup renders it once, over every page. */
export function FillConfirmHost() {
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
      // The popup closed with the question open: it is answered no
      pending?.done(false)
    }
  }, [])
  if (pending === undefined) return null
  const current = pending
  const { wait, done } = current
  const body =
    wait.reason === 'lookAlike'
      ? t('fill_confirm_lookAlike', wait.origin, wait.lookAlikeOf ?? '')
      : t(`fill_confirm_${wait.reason}`, wait.origin)

  if (!current.reprompt) {
    return (
      <div class="fill-confirm">
        <Confirm
          title={t(`fill_confirm_${wait.reason}_title`)}
          body={body}
          confirmLabel={t('fill_confirm_yes')}
          cancelLabel={t('popup_cancel')}
          danger
          onCancel={() => done(false)}
          onConfirm={() => done(true)}
        />
      </div>
    )
  }

  const submit = async () => {
    if (busy || password === '' || current.verify === undefined) return
    const typed = password
    setBusy(true)
    setError(undefined)
    try {
      await current.verify(typed)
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
    <div class="fill-confirm">
      <div
        class="confirm danger"
        role="alertdialog"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            setPassword('')
            done(false)
          }
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <p class="title" id={titleId}>
            {t(`fill_confirm_${wait.reason}_title`)}
          </p>
          <p class="body-text" id={bodyId}>
            {body}
          </p>
          {error !== undefined && <Notice kind="error">{error}</Notice>}
          <PasswordInput
            key={current.id}
            label={t('hardening_promptPasswordLabel')}
            value={password}
            onInput={setPassword}
            autocomplete="current-password"
            hint={t('hardening_confirmPasswordHint')}
            invalid={error !== undefined}
            autofocus
          />
          <div class="actions">
            <Button
              disabled={busy}
              onClick={() => {
                setPassword('')
                done(false)
              }}
            >
              {t('popup_cancel')}
            </Button>
            <Button kind="danger" type="submit" busy={busy} disabled={password === ''}>
              {t('fill_confirm_yes')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
