// The "Change type" action of an item's page, next to its Delete: a menu of the types the item can become, those recognised in its
// content first. It shows where the popup can open the new type's form (ConvertNav), and only when the core says the item can
// become something: a read-only item, one whose secrets are hidden, a passkey or a file has no action.
import { createContext } from 'preact'
import { useContext, useEffect, useState } from 'preact/hooks'
import type { ItemKind, ItemRef } from '../../shared/api'
import type { ConvertKind, ConvertTarget } from '../../shared/convert-api'
import type { IconName } from '../../shared/ui/icons'
import { t } from '../../shared/ui/i18n'
import { NewMenu } from '../new-menu'
import { ask } from '../send'

/** Opens the form of the type `to`, filled from the item. */
export const ConvertNav = createContext<((ref: ItemRef, to: ConvertKind) => void) | null>(null)

const names: Record<ConvertKind, string> = {
  login: 'extras_kind_login',
  note: 'extras_kind_note',
  code: 'extras_kind_otp',
  backupCodes: 'extras_kind_backup_codes',
  card: 'extras_kind_card',
  identity: 'extras_kind_identity',
  contact: 'extras_kind_contact',
  key: 'extras_kind_key',
  safeCode: 'extras_kind_safe_code',
}

const icons: Record<ConvertKind, IconName> = {
  login: 'password',
  note: 'stickyNote',
  code: 'timer',
  backupCodes: 'listOrdered',
  card: 'card',
  identity: 'idCard',
  contact: 'user',
  key: 'key',
  safeCode: 'shieldCheck',
}

export const convertKindName = (kind: ConvertKind): string => t(names[kind])

export function ChangeType(props: {
  kind: ItemKind
  id: string
  /** A button with its name, for the foot of a page; the icon alone for a header. */
  text?: boolean
}) {
  const open = useContext(ConvertNav)
  const [targets, setTargets] = useState<ConvertTarget[]>([])
  const { kind, id } = props
  const offered = open !== null

  useEffect(() => {
    setTargets([])
    if (!offered) return
    let alive = true
    ask('convertTargets', { ref: { kind, id } }).then(
      (found) => alive && setTargets(Array.isArray(found) ? found : []),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [kind, id, offered])

  const [first] = targets
  if (open === null || first === undefined) return null
  return (
    <NewMenu
      label={t('convert_action')}
      heading={t('convert_to')}
      icon="swap"
      {...(props.text === true ? { text: true } : {})}
      start={first.kind}
      entries={targets.map((target) => ({
        id: target.kind,
        label: convertKindName(target.kind),
        icon: icons[target.kind],
        ...(target.suggested ? { badge: t('convert_suggested') } : {}),
        run: () => open({ kind, id }, target.kind),
      }))}
    />
  )
}
