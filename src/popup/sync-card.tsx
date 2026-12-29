// The settings' sync card: where the vault syncs, when it last did, and what stopped it, in the
// app's words.
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import type { SyncStatus, UnsentChoice, UnsentSpace } from '../shared/api'
import type { HeldContentView, HeldItemView } from '../shared/spaces-api'
import { Button, Confirm, Group, Notice, Section, useLoad, useToast } from '../shared/ui/components'
import { errorMessage, formatDateTime, problemMessage, t, tCount } from '../shared/ui/i18n'
import { AccountActions } from './account-actions'
import { openSetup } from './links'
import { MissingFileChoice } from './missing-file'
import { HeldContent, HeldWhyText, KeptBack } from './held'
import { repromptCancelled, withReprompt } from './reprompt'
import { ask } from './send'
import {
  HomeChangeQuestion,
  placeNames,
  rememberPlace,
  signInProblems,
  useWhileRunning,
} from './sync-state'
import { isWebProblem } from '../shared/web-check'

/** What an entry the removal guard names is, in the popup's words (kinds the core doesn't know show as "Item"). */
const kindNames: Record<string, string> = {
  code: 'popup_removalKindCode',
  backupCodes: 'popup_removalKindBackupCodes',
  login: 'popup_removalKindLogin',
  note: 'popup_removalKindNote',
  file: 'popup_removalKindFile',
  card: 'popup_removalKindCard',
  identity: 'popup_removalKindIdentity',
  safeCode: 'popup_removalKindSafeCode',
  key: 'popup_removalKindKey',
  passkey: 'popup_removalKindPasskey',
  contact: 'popup_removalKindContact',
}

/** "would remove 6 of 22 items", and the names behind the number when the sync can give them. */
function RemovalList(props: { status: SyncStatus }) {
  const items = props.status.pendingRemovalItems ?? []
  const count = props.status.pendingRemovals ?? items.length
  return (
    <div class="removal-review">
      <p class="removal-review-title">{t('popup_removalsListTitle')}</p>
      {items.length === 0 ? (
        <p class="muted small">{t('popup_removalsNoList')}</p>
      ) : (
        <ul class="removal-list">
          {items.map((item, index) => (
            <li key={index}>
              <span class="removal-name">
                {item.name === '' ? t('popup_removalsUnnamed') : item.name}
              </span>
              <span class="muted removal-kind">
                {t(kindNames[item.kind] ?? 'popup_removalKindOther')}
              </span>
            </li>
          ))}
        </ul>
      )}
      {count > items.length && items.length > 0 && (
        <p class="removal-more">{t('popup_removalsMore', count - items.length)}</p>
      )}
    </div>
  )
}

/** Shared items never sent, which signing out would take off this browser: the person says what becomes of them. */
function UnsentItems(props: {
  spaces: UnsentSpace[]
  busy: boolean
  onStay: () => void
  onChoice: (choice: UnsentChoice) => void
}) {
  return (
    <div class="removal-guard" role="group" aria-labelledby="unsent-title">
      <p class="removal-title" id="unsent-title">
        {t('popup_unsentTitle')}
      </p>
      <p class="removal-hint">{t('popup_unsentLead')}</p>
      <ul class="removal-list">
        {props.spaces.map((space) => (
          <li key={space.id}>
            <span class="removal-name">{space.name}</span>
            <span class="muted removal-kind">{tCount('popup_unsentItems', space.count)}</span>
          </li>
        ))}
      </ul>
      {hidden(props.spaces) > 0 && (
        <p class="removal-hint">{tCount('popup_unsentHidden', hidden(props.spaces))}</p>
      )}
      <div class="actions split">
        <Button kind="primary" disabled={props.busy} onClick={props.onStay}>
          {t('popup_unsentStay')}
        </Button>
        <Button busy={props.busy} onClick={() => props.onChoice('keep')}>
          {t('popup_unsentKeep')}
        </Button>
        <Button kind="danger" disabled={props.busy} onClick={() => props.onChoice('leave')}>
          {t('popup_unsentLeave')}
        </Button>
      </div>
    </div>
  )
}

const hidden = (spaces: UnsentSpace[]) =>
  spaces.reduce((sum, space) => sum + (space.cannotKeep ?? 0), 0)

/** The one question about every held item that carries no signature: what each holds can be opened first. */
function HeldTogether(props: {
  items: HeldItemView[]
  name: (item: HeldItemView) => string
  unexpected: boolean
  detail: (item: HeldItemView) => JSX.Element
  onKeepAll: () => void
  onLater: () => void
}) {
  const [opened, setOpened] = useState<string[]>([])
  return (
    <Group pad>
      <p class="strong">{tCount('popup_heldUnchecked', props.items.length)}</p>
      {props.items.map((item) =>
        opened.includes(item.id) ? (
          props.detail(item)
        ) : (
          <button
            key={item.id}
            type="button"
            class="link-btn hov"
            aria-expanded="false"
            onClick={() => setOpened((before) => [...before, item.id])}
          >
            {props.name(item)}
          </button>
        ),
      )}
      <p>{t('popup_heldNotLatest')}</p>
      <p>{t('popup_heldSettle')}</p>
      {props.unexpected && <Notice kind="warn">{t('popup_heldUnexpected')}</Notice>}
      <div class="actions start">
        <Button kind="primary" onClick={props.onLater}>
          {t('popup_heldNotNow')}
        </Button>
        <Button onClick={props.onKeepAll}>{t('popup_heldKeepAll')}</Button>
      </div>
    </Group>
  )
}

/** Items of the own vault the sync holds back: how many, and each one to keep or delete. */
function OwnHeld(props: { lastSync: number | undefined }) {
  const say = useToast()
  const [shown, setShown] = useState(false)
  // A deleted held item is gone from every device, so it is asked about first
  const [deleting, setDeleting] = useState<HeldItemView>()
  const [looked, setLooked] = useState<{ id: string; content: HeldContentView | null }>()
  const held = useLoad<HeldItemView[]>(() => ask('heldItems'), [props.lastSync])
  const items = held.value ?? []
  // Those without a signature are asked about together
  const unsigned = items.filter((item) => item.why === 'noSignature' && item.deleted !== true)
  const together = useLoad(async () => {
    if (!shown || unsigned.length === 0) return undefined
    const contents = new Map<string, HeldContentView | null>()
    let verifiedPassword: string | undefined
    for (const item of unsigned) {
      const content = await withReprompt((password) => {
        if (password !== undefined) verifiedPassword = password
        const pw = password ?? verifiedPassword
        return ask('heldContent', { item: item.id, ...(pw === undefined ? {} : { password: pw }) })
      }, 'show')
      if (content === repromptCancelled) return undefined
      contents.set(item.id, content)
    }
    return { contents, unexpected: await ask('heldUnsignedUnexpected') }
  }, [shown, unsigned.map((item) => item.id).join(' '), props.lastSync])
  const [waiting, setWaiting] = useState(0)
  if (items.length === 0) return null
  // One that neither opens nor has an earlier copy can only be deleted: it stays on its own
  const asked = unsigned.filter((item) => {
    const content = together.value?.contents.get(item.id)
    return content !== undefined && (content !== null || item.canKeep)
  })
  const release = async (item: HeldItemView, keep: boolean, seen?: string) => {
    try {
      if (keep) await ask('keepHeld', { item: item.id, ...(seen === undefined ? {} : { seen }) })
      else await ask('deleteHeld', { item: item.id })
    } catch (error) {
      // What was looked at may have changed since: it is read again before it can be kept
      say(
        error instanceof Error && error.message === 'stale'
          ? t('popup_heldChanged')
          : errorMessage(error),
      )
    }
    setLooked(undefined)
    await held.reload()
  }
  const keepAll = async () => {
    try {
      const left = await ask('keepAllHeld', {
        shown: asked.map((item) => {
          const seen = together.value?.contents.get(item.id)?.seen
          return { item: item.id, ...(seen === undefined ? {} : { seen }) }
        }),
      })
      setWaiting(left.length)
    } catch (error) {
      say(errorMessage(error))
    }
    await held.reload()
    await together.reload()
  }
  const look = async (item: HeldItemView) => {
    try {
      const content = await withReprompt(
        (password) =>
          ask('heldContent', {
            item: item.id,
            ...(password === undefined ? {} : { password }),
          }),
        'show',
      )
      if (content !== repromptCancelled) setLooked({ id: item.id, content })
    } catch {
      say(t('popup_heldFailed'))
    }
  }
  const name = (item: HeldItemView) => (item.name === '' ? item.id.slice(0, 8) : item.name)
  const row = (item: HeldItemView) => (
    <div key={item.id}>
      <div class="grant-row">
        <span class="grow ellipsis">{name(item)}</span>
        {item.canKeep && (
          <button
            type="button"
            class="link-btn hov"
            aria-label={`${t('popup_heldKeep')}: ${name(item)}`}
            onClick={() => void release(item, true)}
          >
            {t('popup_heldKeep')}
          </button>
        )}
        <button
          type="button"
          class="link-btn hov"
          aria-label={`${t('spaces_heldLook')}: ${name(item)}`}
          onClick={() => void look(item)}
        >
          {t('spaces_heldLook')}
        </button>
        <button
          type="button"
          class="link-btn quiet"
          aria-label={`${t('popup_heldDelete')}: ${name(item)}`}
          onClick={() => setDeleting(item)}
        >
          {t('popup_heldDelete')}
        </button>
      </div>
      <HeldWhyText item={item} />
      {looked?.id === item.id &&
        (looked.content === null ? (
          <Notice kind="warn">{t('spaces_heldCantRead')}</Notice>
        ) : (
          <HeldContent
            own
            content={looked.content}
            onKeep={(seen) => void release(item, true, seen)}
          />
        ))}
    </div>
  )
  return (
    <div class="removal-guard" role="group" aria-labelledby="held-title">
      <p class="removal-title" id="held-title">
        {tCount('popup_held', items.length)}
      </p>
      {!shown ? (
        <div class="actions start">
          <Button onClick={() => setShown(true)}>{t('popup_heldShow')}</Button>
        </div>
      ) : (
        <>
          <p class="removal-hint">{t('popup_heldBody')}</p>
          {deleting !== undefined && (
            <Confirm
              title={t('popup_heldDeleteTitle', name(deleting))}
              body={t('popup_heldDeleteBody')}
              confirmLabel={t('popup_heldDelete')}
              cancelLabel={t('popup_cancel')}
              danger
              onCancel={() => setDeleting(undefined)}
              onConfirm={() => {
                setDeleting(undefined)
                void release(deleting, false)
              }}
            />
          )}
          {waiting > 0 && <Notice kind="warn">{tCount('popup_heldWaiting', waiting)}</Notice>}
          {asked.length > 0 && (
            <HeldTogether
              items={asked}
              name={name}
              unexpected={together.value?.unexpected === true}
              detail={(item) => row(item)}
              onKeepAll={() => void keepAll()}
              onLater={() => setShown(false)}
            />
          )}
          {items.filter((item) => !asked.includes(item)).map((item) => row(item))}
        </>
      )}
    </div>
  )
}

/** What the last check of the server's web vault found: "can't be checked" is said, and never taken for a pass. */
function WebCheckRow() {
  const say = useToast()
  const found = useLoad(() => ask('webCheck'))
  const [asking, setAsking] = useState(false)
  const check = found.value
  if (check === undefined || check === null) return null
  const text =
    check.result === 'verified'
      ? t('webcheck_verified', formatDateTime(check.at))
      : t(`webcheck_${check.result}`)
  const accept = async () => {
    setAsking(false)
    try {
      await ask('webAccept')
    } catch (error) {
      say(errorMessage(error))
    }
    await found.reload()
  }
  if (isWebProblem(check.result))
    return (
      <Notice kind="error">
        <p>{`${t('webcheck_row')}. ${text} ${t('webcheck_advice')}`}</p>
        {(check.result === 'older' || check.result === 'unsignedNow') && (
          <div class="actions start">
            <Button onClick={() => setAsking(true)}>{t('webcheck_mine')}</Button>
          </div>
        )}
        {asking && (
          <Confirm
            title={t('webcheck_mine')}
            body={t('webcheck_mineBody')}
            confirmLabel={t('webcheck_mineConfirm')}
            cancelLabel={t('popup_cancel')}
            danger
            onCancel={() => setAsking(false)}
            onConfirm={() => void accept()}
          />
        )}
      </Notice>
    )
  return (
    <p class="muted small">
      {t('webcheck_row')}
      {' · '}
      {text}
    </p>
  )
}

function Row(props: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt>{props.label}</dt>
      <dd class={props.mono ? 'mono' : undefined}>{props.value}</dd>
    </>
  )
}

export function SyncCard() {
  const say = useToast()
  const status = useLoad(() => ask('syncStatus'))
  const [current, setCurrent] = useState<SyncStatus | null | undefined>(undefined)
  const [asking, setAsking] = useState<'removals' | 'signOut' | undefined>()
  const [unsent, setUnsent] = useState<UnsentSpace[]>()
  const [reviewing, setReviewing] = useState(false)
  const [busy, setBusy] = useState(false)

  const shown = current !== undefined ? current : status.value
  const update = (next: SyncStatus | null) => {
    setCurrent(next)
    void rememberPlace(next)
  }
  useWhileRunning(shown, update)

  const signOut = (choice?: UnsentChoice) =>
    void run(async () => {
      const waiting = await withReprompt(
        (repromptPassword) =>
          ask('signOut', {
            ...(choice === undefined ? {} : { choice }),
            ...(repromptPassword === undefined ? {} : { repromptPassword }),
          }),
        'sync',
      )
      if (waiting === repromptCancelled) return ask('syncStatus')
      setUnsent(waiting?.length ? waiting : undefined)
      // Still signed in while the question stands
      return waiting?.length ? ask('syncStatus') : null
    })

  const run = async (work: () => Promise<SyncStatus | null>) => {
    setBusy(true)
    try {
      update(await work())
    } catch (error) {
      say(errorMessage(error))
    } finally {
      setBusy(false)
      setAsking(undefined)
      setReviewing(false)
    }
  }

  if (status.loading) return <Section title={t('popup_sync')} />
  if (status.error !== undefined && shown === undefined) {
    return (
      <Section title={t('popup_sync')}>
        <Notice kind="error">{status.error}</Notice>
      </Section>
    )
  }
  if (shown === null || shown === undefined) {
    return (
      <Section title={t('popup_sync')}>
        <Group pad>
          <p class="muted">{t('popup_syncOff')}</p>
          <div class="actions start">
            <Button onClick={() => openSetup('again')}>{t('popup_setUpSync')}</Button>
          </div>
        </Group>
      </Section>
    )
  }

  const removals = shown.problem === 'removals' || (shown.pendingRemovals ?? 0) > 0
  const needsSignIn = shown.problem !== undefined && signInProblems.includes(shown.problem)
  const showProblem = shown.problem !== undefined && shown.problem !== 'removals'
  const pending = shown.pendingRemovals ?? 0

  return (
    <Section title={t('popup_sync')}>
      <Group class="sync-card">
        <dl class="kvs">
          <Row label={t('popup_syncPlace')} value={t(placeNames[shown.place])} />
          {shown.server !== '' && <Row label={t('popup_syncServer')} value={shown.server} mono />}
          {shown.account !== undefined && (
            <Row label={t('popup_syncAccount')} value={shown.account} />
          )}
          <Row
            label={t('popup_syncLast')}
            value={shown.lastSync === undefined ? t('popup_never') : formatDateTime(shown.lastSync)}
          />
          {shown.deviceName !== undefined && (
            <Row label={t('popup_syncDevice')} value={shown.deviceName} />
          )}
        </dl>

        <div class="sync-body">
          <AccountActions place={shown.place} problem={shown.problem} />
          {shown.place === 'kemlock' && <OwnHeld lastSync={shown.lastSync} />}
          {shown.place === 'kemlock' && <KeptBack lastSync={shown.lastSync} />}
          {shown.place === 'kemlock' && <WebCheckRow />}
          {shown.homeChange !== undefined && (
            <HomeChangeQuestion change={shown.homeChange} onStatus={update} />
          )}
          {shown.blockedItems !== undefined && (
            <Notice kind="warn">
              <p>{t('popup_blockedItems', shown.blockedItems.join(', '))}</p>
            </Notice>
          )}
          {shown.unsentFiles !== undefined && (
            <Notice kind="warn">
              <p>{t('popup_unsentFiles', shown.unsentFiles.join(', '))}</p>
            </Notice>
          )}

          {showProblem && (
            <Notice kind="warn">
              <p>{problemMessage(shown.problem ?? '')}</p>
              {needsSignIn && (
                <div class="actions start">
                  <Button kind="warn" onClick={() => openSetup('signin')}>
                    {t('popup_signInAgain')}
                  </Button>
                </div>
              )}
            </Notice>
          )}

          {shown.problem === 'missing' && (
            <MissingFileChoice
              busy={busy || shown.running}
              onRestart={() =>
                void run(async () => {
                  await ask('restartSyncFile', {})
                  return ask('syncStatus')
                })
              }
            />
          )}

          {removals && asking !== 'removals' && (
            <div class="removal-guard" role="group" aria-labelledby="removal-title">
              <p class="removal-title" id="removal-title">
                {shown.scopeSize !== undefined
                  ? t('popup_removalsOf', pending, shown.scopeSize)
                  : t('popup_removalsCount', pending)}
              </p>
              <p class="removal-hint">{t('popup_removalsKeepHint')}</p>
              {reviewing && <RemovalList status={shown} />}
              <div class="actions split">
                <Button
                  kind="primary"
                  busy={busy}
                  onClick={() => void run(() => ask('keepRemovals'))}
                >
                  {t('popup_removalsKeep')}
                </Button>
                <Button
                  disabled={busy}
                  expanded={reviewing}
                  label={reviewing ? t('popup_removalsHide') : undefined}
                  onClick={() => setReviewing(!reviewing)}
                >
                  {t('popup_removalsReview')}
                </Button>
                <Button kind="danger" disabled={busy} onClick={() => setAsking('removals')}>
                  {t('popup_removalsRemove')}
                </Button>
              </div>
            </div>
          )}
          {asking === 'removals' && (
            <Confirm
              title={t('popup_removalsTitle', pending)}
              body={t('popup_removalsBody')}
              confirmLabel={t('popup_removalsRemove')}
              cancelLabel={t('popup_cancel')}
              danger
              busy={busy}
              onCancel={() => setAsking(undefined)}
              onConfirm={() => void run(() => ask('confirmRemovals'))}
            />
          )}

          {unsent !== undefined ? (
            <UnsentItems
              spaces={unsent}
              busy={busy}
              onStay={() => setUnsent(undefined)}
              onChoice={signOut}
            />
          ) : asking === 'signOut' ? (
            <Confirm
              title={t('popup_signOutTitle')}
              body={t('popup_signOutBody')}
              confirmLabel={t('popup_signOut')}
              cancelLabel={t('popup_cancel')}
              danger
              busy={busy}
              onCancel={() => setAsking(undefined)}
              onConfirm={() => signOut()}
            />
          ) : (
            asking !== 'removals' && (
              <div class="actions split">
                <Button
                  kind="primary"
                  busy={busy || shown.running}
                  onClick={() => void run(() => ask('syncNow'))}
                >
                  {busy || shown.running ? t('popup_syncing') : t('popup_syncNow')}
                </Button>
                <Button onClick={() => setAsking('signOut')}>{t('popup_signOut')}</Button>
              </div>
            )
          )}
        </div>
      </Group>
    </Section>
  )
}
