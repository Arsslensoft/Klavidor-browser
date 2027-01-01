// Where the vault syncs, as Home shows it: a banner when sync stopped, and the line at the foot.
import { useEffect, useState } from 'preact/hooks'
import type { HomeChange, Settings, SyncPlace, SyncStatus } from '../shared/api'
import { Button, Confirm, Notice, useToast } from '../shared/ui/components'
import { errorMessage, formatDateTime, hasMessage, problemMessage, t } from '../shared/ui/i18n'
import { Icon } from '../shared/ui/icons'
import { openSetup } from './links'
import { ask } from './send'

export const placeNames: Record<SyncPlace, string> = {
  kemlock: 'popup_placeKlavidor',
  webdav: 'popup_placeWebdav',
}

/** The problems a new sign-in answers; setup holds the sign-in steps, not the popup. */
export const signInProblems = [
  'auth',
  'sessionEnded',
  'sessionReused',
  // The server refuses the key that confirms this browser: a new sign-in makes another
  'deviceKeyRefused',
  'klavidorAddress',
  // The sign-in says what the server answered, and only there can the person go on with it
  'keysWentBack',
]

/** Problems a new run may clear by itself: Sync now is offered. */
const retryProblems = [
  'network',
  'older',
  'klavidorOlder',
  'serverStorage',
  'deviceKeyRefused',
  'deviceKeyBusy',
]

const placeKey = 'kemlock_sync_place'

/** The place Klavidor last synced with, kept in this browser so the lock screen can name it. */
export async function savedPlace(): Promise<SyncPlace | undefined> {
  try {
    const stored = (await chrome.storage.local.get(placeKey))[placeKey]
    return stored === 'kemlock' || stored === 'webdav' ? stored : undefined
  } catch {
    return undefined
  }
}

export async function rememberPlace(status: SyncStatus | null): Promise<void> {
  try {
    await chrome.storage.local.set({ [placeKey]: status === null ? 'none' : status.place })
  } catch {
    // The lock screen then says nothing of where the vault syncs.
  }
}

/** How often a running sync is asked whether it is done. */
const runningEveryMs = 1000

/** Reads the status again while a sync runs, so that what is shown ends when the sync does. */
export function useWhileRunning(
  status: SyncStatus | null | undefined,
  update: (next: SyncStatus | null) => void,
): void {
  const [failed, setFailed] = useState(0)
  useEffect(() => {
    if (!status?.running) return
    let alive = true
    const timer = setTimeout(() => {
      ask('syncStatus').then(
        (next) => {
          if (alive) update(next)
        },
        () => {
          if (alive) setFailed((times) => times + 1)
        },
      )
    }, runningEveryMs)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [status, failed])
}

/** `undefined` while it loads or when it can't be read; `null` when the vault doesn't sync. */
export function useSyncStatus(): [
  SyncStatus | null | undefined,
  (next: SyncStatus | null) => void,
] {
  const [status, setStatus] = useState<SyncStatus | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    ask('syncStatus').then(
      (value) => {
        if (!alive) return
        setStatus(value)
        void rememberPlace(value)
      },
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [])
  const update = (next: SyncStatus | null) => {
    setStatus(next)
    void rememberPlace(next)
  }
  useWhileRunning(status, update)
  return [status, update]
}

/** "just now", "2 min ago", "3 h ago", or the date. */
export function agoText(at: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return t('popup_agoNow')
  if (minutes < 60) return t('popup_agoMinutes', minutes)
  if (minutes < 24 * 60) return t('popup_agoHours', Math.floor(minutes / 60))
  return formatDateTime(at)
}

/** What stopped sync, in the app's words, with what can be done about it from here. */
export function SyncBanner(props: {
  status: SyncStatus
  onStatus: (status: SyncStatus | null) => void
  onReview: () => void
}) {
  const { status } = props
  const say = useToast()
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const removals = status.problem === 'removals' || (status.pendingRemovals ?? 0) > 0
  const problem = status.problem
  // A new address the server names is said beside whatever else is wrong; the question itself is on the sync card
  const moved =
    status.homeChange === undefined ? null : (
      <div class="sync-banner" role="alert">
        <Icon name="warning" size={16} weight={2} />
        <div class="grow">
          <p>{t('popup_homeChangeBanner')}</p>
          <div class="actions start">
            <Button onClick={props.onReview}>{t('popup_removalsReview')}</Button>
          </div>
        </div>
      </div>
    )
  // Nothing syncs while the vault key is replaced, and the replacement may be waiting for the person
  const rotating =
    status.keysRotating !== true ? null : (
      <div class="sync-banner" role="status">
        <Icon name="warning" size={16} weight={2} />
        <div class="grow">
          <p>{t('popup_keysRotating')}</p>
        </div>
      </div>
    )
  if (problem === undefined && !removals)
    return rotating === null ? (
      moved
    ) : (
      <>
        {rotating}
        {moved}
      </>
    )
  // A problem the app has no words for gets the general line, with both ways on.
  const unknown = problem !== undefined && !removals && !hasMessage(`sync_problem_${problem}`)
  const signIn = problem !== undefined && (signInProblems.includes(problem) || unknown)
  const retry = problem !== undefined && (retryProblems.includes(problem) || unknown)
  // A server restored from a backup serves older data for good: only the person can say to take it
  const restored = status.place === 'kemlock' && problem === 'klavidorOlder'

  const run = async (request: 'syncNow' | 'acceptRestored') => {
    setBusy(true)
    try {
      props.onStatus(await ask(request))
    } catch (error) {
      say(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {rotating}
      <div class="sync-banner" role="alert">
        <Icon name="warning" size={16} weight={2} />
        <div class="grow">
          <p>
            {removals
              ? status.scopeSize !== undefined
                ? t('popup_removalsOf', status.pendingRemovals ?? 0, status.scopeSize)
                : t('popup_removalsCount', status.pendingRemovals ?? 0)
              : problemMessage(problem ?? '')}
          </p>
          <div class="actions start">
            {signIn && (
              <Button kind="warn" onClick={() => openSetup('signin')}>
                {t('popup_signInAgain')}
              </Button>
            )}
            {/* The missing file's answers are on the sync card, as what the removal guard names is */}
            {(removals || problem === 'missing') && (
              <Button onClick={props.onReview}>{t('popup_removalsReview')}</Button>
            )}
            {retry && (
              <Button busy={busy} onClick={() => void run('syncNow')}>
                {busy ? t('popup_syncing') : t('popup_syncNow')}
              </Button>
            )}
            {restored && (
              <Button disabled={busy} onClick={() => setAsking(true)}>
                {t('popup_restored')}
              </Button>
            )}
          </div>
        </div>
        {asking && (
          <Confirm
            title={t('popup_restoredTitle')}
            body={t('popup_restoredBody')}
            confirmLabel={t('popup_restored')}
            cancelLabel={t('popup_restoredCancel')}
            danger
            busy={busy}
            onCancel={() => setAsking(false)}
            onConfirm={() => {
              setAsking(false)
              void run('acceptRestored')
            }}
          />
        )}
      </div>
      {moved}
    </>
  )
}

/**
 * The server names a new home or a new address: the old one and the new ones are shown, and nothing is sent there until the
 * person agrees.
 */
export function HomeChangeQuestion(props: {
  change: HomeChange
  onStatus: (status: SyncStatus | null) => void
}) {
  const say = useToast()
  const [busy, setBusy] = useState(false)
  const change = props.change
  const answer = async (agree: boolean) => {
    setBusy(true)
    try {
      props.onStatus(await ask('answerHomeChange', { key: change.key, agree }))
    } catch (error) {
      say(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  const moves = change.newHome !== change.oldHome
  return (
    <Notice kind="warn">
      <p class="strong">{t(moves ? 'popup_homeChangeMoved' : 'popup_homeChangeAdded')}</p>
      <p>
        {t('popup_homeChangeNow')} <span class="mono">{change.oldHome}</span>
      </p>
      {change.added.map((address) => (
        <p key={address}>
          {t('popup_homeChangeNew')} <span class="mono">{address}</span>
        </p>
      ))}
      {moves && !change.added.includes(change.newHome) ? (
        <p>
          {t('popup_homeChangeHome')} <span class="mono">{change.newHome}</span>
        </p>
      ) : null}
      {change.unbrokenChain === false ? <p class="strong">{t('popup_homeChangeMissed')}</p> : null}
      <p>{t('popup_homeChangeAdvice')}</p>
      <div class="actions start">
        <Button disabled={busy} onClick={() => void answer(false)}>
          {t('popup_homeChangeRefuse')}
        </Button>
        <Button kind="danger" busy={busy} onClick={() => void answer(true)}>
          {t('popup_homeChangeAgree')}
        </Button>
      </div>
    </Notice>
  )
}

/** "Klavidor Server · synced 2 min ago", and how long until the vault locks by itself. */
export function SyncFooter(props: { status: SyncStatus | null | undefined; settings: Settings }) {
  const { status } = props
  const minutes = props.settings.autoLockMinutes
  let locks: string
  if (minutes < 0) locks = t('shell_locksNever')
  else if (minutes === 0) locks = t('shell_locksOnRestart')
  else
    locks = t(
      'popup_locksAfter',
      minutes >= 60 ? t('popup_idleHours', minutes / 60) : t('popup_idleMinutes', minutes),
    )
  let line = ''
  let tone: 'ok' | 'warn' = 'ok'
  if (status !== null && status !== undefined) {
    const place = t(placeNames[status.place])
    if (status.problem !== undefined || (status.pendingRemovals ?? 0) > 0) {
      line = t('popup_footerStopped', place)
      tone = 'warn'
    } else if (status.running) line = t('popup_footerSyncing', place)
    else if (status.lastSync === undefined) line = t('popup_footerNever', place)
    else line = t('popup_footerSynced', place, agoText(status.lastSync))
  }
  return (
    <footer class="home-foot">
      {line !== '' ? (
        <span class="sync-line">
          <span class={tone === 'warn' ? 'dot warn' : 'dot'} aria-hidden="true" />
          {line}
        </span>
      ) : (
        <span />
      )}
      <span class="idle">{locks}</span>
    </footer>
  )
}
