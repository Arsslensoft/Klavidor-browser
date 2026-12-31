// What a type's add form takes when it shows an item's change of type: the draft it starts from, the save that stands for its own,
// and the notices above it. Such a form keeps no draft across the popup closing: leaving it changes nothing.
import type { ConvertDraft, ConvertInputs } from '../../shared/convert-api'
import { Notice } from '../../shared/ui/components'
import { t } from '../../shared/ui/i18n'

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
