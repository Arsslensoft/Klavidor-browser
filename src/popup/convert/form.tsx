// What a type's add form takes when it shows an item's change of type: the draft it starts from, the save that stands for its own,
// and the notices above it. Such a form keeps no draft across the popup closing: leaving it changes nothing.
import { useState } from 'preact/hooks'
import type { ItemKind } from '../../shared/api'
import type { ConvertDraft, ConvertInputs } from '../../shared/convert-api'
import { Notice, TextField } from '../../shared/ui/components'
import { t } from '../../shared/ui/i18n'
import { FieldsEditor, useItemExtras } from '../item-extras'

export interface ConvertForm {
  draft: ConvertDraft
  /** The item changed while an earlier form of it was open: this one holds the newest version. */
  changed?: boolean
  /**
   * Saves the new item from what the form holds, asking first what becomes of an original that has no Trash. It returns without
   * saving when the person leaves that question, and throws as a save does.
   */
  save<K extends keyof ConvertInputs>(kind: K, input: ConvertInputs[K]): Promise<void>
}

export function ConvertNotices(props: { convert: ConvertForm }) {
  const { notices, asks } = props.convert.draft
  return (
    <>
      {props.convert.changed === true && <Notice kind="warn">{t('convert_changed')}</Notice>}
      <Notice>
        {t(
          notices.includes('filesStay')
            ? 'convert_filesStay'
            : asks
              ? 'convert_noticeNoTrash'
              : 'convert_notice',
        )}
      </Notice>
      {/* An original with no Trash may be deleted, and its earlier versions with it */}
      {notices.includes('historyStays') && !asks && <Notice>{t('convert_historyStays')}</Notice>}
      {notices.includes('codesUnsure') && <Notice kind="warn">{t('convert_codesUnsure')}</Notice>}
    </>
  )
}

/**
 * What a draft carries that its type's form has no box for: shown with the form's own, so that it is checked before saving (a
 * hidden value stays masked), and sent back with the form's input. Nothing without a change of type.
 */
export function useCarried(
  convert: ConvertForm | undefined,
  kind: ItemKind,
  carried: { note?: string; website?: string; expiresOn?: string } | undefined,
) {
  const [note, setNote] = useState(carried?.note)
  const fields = convert?.draft.fields ?? []
  const restored = convert === undefined ? undefined : { fields }
  const extras = useItemExtras(kind, null, undefined, restored)
  const unused = () => undefined
  return {
    problem: extras.problem,
    members: () => ({ ...(note === undefined ? {} : { note }), ...extras.members() }),
    shown: (
      <>
        {carried?.website !== undefined && (
          <TextField
            label={t('popup_fieldWebsite')}
            value={carried.website}
            readOnly
            onInput={unused}
          />
        )}
        {carried?.expiresOn !== undefined && (
          <TextField
            label={t('items_fieldExpiresOn')}
            value={carried.expiresOn}
            readOnly
            onInput={unused}
          />
        )}
        {note !== undefined && (
          <TextField label={t('popup_fieldNote')} value={note} multiline onInput={setNote} />
        )}
        {fields.length > 0 && <FieldsEditor {...extras.fieldsProps} />}
      </>
    ),
  }
}
