// What a held item holds, and the changes a sync could not keep: for the own vault (the sync card) and for a server space.
import { useEffect, useState } from 'preact/hooks'
import type { HeldContentView, HeldItemView, HeldRow, KeptBackView } from '../shared/spaces-api'
import { Button, Confirm, Group, Notice, useLoad, useToast } from '../shared/ui/components'
import { errorMessage, t, tCount } from '../shared/ui/i18n'
import { repromptCancelled, withReprompt } from './reprompt'
import { ask } from './send'

/** The words for a value of a held item: a field this page knows, or the name it has in the item. */
function heldLabel(row: HeldRow): string {
  const known = {
    name: 'popup_fieldName',
    username: 'popup_fieldUsername',
    password: 'popup_fieldPassword',
    website: 'popup_fieldWebsite',
    note: 'popup_fieldNote',
    number: 'items_number',
    cardholder: 'items_cardholder',
    code: 'spaces_heldCode',
    pin: 'items_pinLabel',
    secret: 'spaces_heldSecret',
    file: 'spaces_heldFile',
  } as const
  if (row.field === 'field' || row.field === 'other') return row.label ?? ''
  return t(known[row.field])
}

/** Why an item is held, in words. */
export function HeldWhyText(props: { item: HeldItemView }) {
  const why = props.item.why
  return why === undefined ? null : <p class="muted small">{t(`popup_heldWhy_${why}`)}</p>
}

/** The rows of a held or replaced item; a secret one is shown only on request. */
function HeldRows(props: { rows: HeldRow[] }) {
  const [shown, setShown] = useState<Record<number, boolean>>({})
  return (
    <>
      {props.rows.map((row, index) => (
        <div key={index} class="grant-row">
          <span class="muted">{heldLabel(row)}</span>
          <span class="grow">
            {row.withheld === true
              ? t('spaces_heldWithheld')
              : row.secret === true && shown[index] !== true
                ? '••••••••'
                : row.value}
          </span>
          {row.secret === true && row.withheld !== true && (
            <button
              type="button"
              class="link-btn quiet"
              aria-label={`${t(shown[index] === true ? 'popup_hide' : 'popup_show')}: ${heldLabel(row)}`}
              onClick={() => setShown((before) => ({ ...before, [index]: before[index] !== true }))}
            >
              {shown[index] === true ? t('popup_hide') : t('popup_show')}
            </button>
          )}
        </div>
      ))}
    </>
  )
}

/** What a held item holds, and who wrote it, before it may be kept. An item of the own vault has no writer to name. */
export function HeldContent(props: {
  content: HeldContentView
  onKeep: (seen: string) => void
  own?: boolean
}) {
  const { writer, rows, seen } = props.content
  return (
    <Group pad>
      <p class="muted">{t('spaces_heldCheck')}</p>
      {props.own === true ? null : (
        <p>
          {writer === undefined ? t('spaces_heldWriterUnknown') : t('spaces_heldWriter', writer)}
        </p>
      )}
      <HeldRows rows={rows} />
      <div class="actions start">
        <Button kind="primary" onClick={() => props.onKeep(seen)}>
          {t('spaces_heldKeep')}
        </Button>
      </div>
    </Group>
  )
}

/**
 * What the last sync could not keep: changes a server dropped, and newer versions that older ones took the place of
 * when keys changed. Each can be saved again.
 */
export function KeptBack(props: { space?: string; lastSync?: number }) {
  const say = useToast()
  const [dropping, setDropping] = useState<KeptBackView['lost'][number]>()
  const [replacing, setReplacing] = useState<KeptBackView['lost'][number]>()
  const at = props.space === undefined ? {} : { space: props.space }
  const found = useLoad<KeptBackView>(() => ask('keptBack', at), [props.space, props.lastSync])
  // The contents the vault password was given for, until a sync may have changed them
  const [opened, setOpened] = useState<KeptBackView>()
  useEffect(() => setOpened(undefined), [props.space, props.lastSync])
  const notKept = (found.value?.notKept ?? []).filter((change) => change.count > 0)
  const lost = (found.value?.lost ?? []).map((version) =>
    version.withheld === true
      ? (opened?.lost.find((other) => other.id === version.id) ?? version)
      : version,
  )
  if (notKept.length === 0 && lost.length === 0) return null
  const act = async (work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (error) {
      say(errorMessage(error))
    }
    await found.reload()
  }
  const show = async () => {
    try {
      const full = await withReprompt(
        (password) =>
          ask('keptBack', {
            ...at,
            contents: true,
            ...(password === undefined ? {} : { password }),
          }),
        'show',
      )
      if (full !== repromptCancelled) setOpened(full)
    } catch (error) {
      say(errorMessage(error))
    }
  }
  return (
    <div class="removal-guard" role="group">
      {dropping !== undefined && (
        <Confirm
          title={t('popup_lostDropTitle', dropping.name || dropping.id.slice(0, 8))}
          body={t('popup_lostDropBody')}
          confirmLabel={t('popup_lostDrop')}
          cancelLabel={t('popup_cancel')}
          danger
          onCancel={() => setDropping(undefined)}
          onConfirm={() => {
            setDropping(undefined)
            void act(() => ask('forgetLost', { item: dropping.id, ...at }))
          }}
        />
      )}
      {replacing !== undefined && (
        <Confirm
          title={t('popup_lostReplaceTitle', replacing.name || replacing.id.slice(0, 8))}
          body={t('popup_lostReplaceBody')}
          confirmLabel={t('popup_lostReplace')}
          cancelLabel={t('popup_cancel')}
          danger
          onCancel={() => setReplacing(undefined)}
          onConfirm={() => {
            setReplacing(undefined)
            void act(() => ask('saveAgain', { item: replacing.id, from: 'lost', ...at }))
          }}
        />
      )}
      {notKept.map((change, index) => (
        <div key={index}>
          <Notice kind="warn">
            {change.address === undefined
              ? tCount('popup_notKeptElsewhere', change.count)
              : tCount('popup_notKept', change.count, change.address)}
          </Notice>
          {change.items.map((item, position) => (
            <div key={position} class="grant-row">
              <span class="grow ellipsis">{item.name || t('popup_notKeptUnnamed')}</span>
              {item.id !== undefined && (
                <button
                  type="button"
                  class="link-btn hov"
                  onClick={() => void act(() => ask('saveAgain', { item: item.id!, from: 'kept' }))}
                >
                  {t('popup_saveAgain')}
                </button>
              )}
            </div>
          ))}
          <p>{t('popup_notKeptAgain')}</p>
          <div class="actions start">
            <Button
              onClick={() =>
                void act(() =>
                  ask('forgetNotKept', {
                    server: change.server,
                    count: change.count,
                    ...(change.latest === undefined ? {} : { latest: change.latest }),
                  }),
                )
              }
            >
              {t('popup_gotIt')}
            </Button>
          </div>
        </div>
      ))}
      {lost.map((version) => (
        <Group pad key={version.id}>
          <p>{t('popup_lost', version.name || version.id.slice(0, 8))}</p>
          {version.withheld === true ? (
            <div class="actions start">
              <Button onClick={() => void show()}>{t('popup_lostShow')}</Button>
            </div>
          ) : (
            <HeldRows rows={version.rows} />
          )}
          {version.withheld !== true && version.current !== undefined && (
            <>
              <p class="strong">{t('popup_lostCurrent')}</p>
              <HeldRows rows={version.current} />
            </>
          )}
          <div class="actions start">
            {version.canSave !== false && (
              <Button
                onClick={() => {
                  if (version.current !== undefined) setReplacing(version)
                  else void act(() => ask('saveAgain', { item: version.id, from: 'lost', ...at }))
                }}
              >
                {t('popup_saveAgain')}
              </Button>
            )}
            <button type="button" class="link-btn quiet" onClick={() => setDropping(version)}>
              {t('popup_lostDrop')}
            </button>
          </div>
        </Group>
      ))}
    </div>
  )
}
