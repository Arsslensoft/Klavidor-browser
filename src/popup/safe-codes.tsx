// The Safe codes list on Home, and while a search runs. A safe code is made on the phone or the web vault, so there is no New button;
// its words and digits show on its page (safe-code-page.tsx).
import type { SafeCodeView } from '../shared/api'
import { Tile } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import './items.css'
import { RowList } from './rows'

function SafeCodeRow(props: { code: SafeCodeView; onOpen: (id: string) => void }) {
  const { code } = props
  return (
    <li class="item">
      <button
        type="button"
        class="item-main hov"
        aria-label={t('safecodes_open', code.name)}
        onClick={() => props.onOpen(code.id)}
      >
        <Tile name={code.name} />
        <span class="grow lines">
          <span class="name ellipsis">{code.name}</span>
          <span class="label ellipsis">
            {t(code.compatibility ? 'safecodes_modeCompat' : 'safecodes_modeStandard')}
          </span>
        </span>
        {code.pinned && (
          <span class="value">
            <span class="mono sub">{t('items_pinned')}</span>
          </span>
        )}
      </button>
    </li>
  )
}

export function SafeCodesPanel(props: {
  items: SafeCodeView[]
  searching: boolean
  onOpen: (id: string) => void
}) {
  const { searching } = props
  return (
    <div
      class="panel"
      role={searching ? undefined : 'tabpanel'}
      id="panel-safeCodes"
      aria-labelledby={searching ? undefined : 'tab-safeCodes'}
    >
      {searching && <h2 class="label-caps list-title">{t('safecodes_title')}</h2>}
      {props.items.length > 0 ? (
        <RowList
          items={props.items}
          row={(code) => <SafeCodeRow key={code.id} code={code} onOpen={props.onOpen} />}
        />
      ) : (
        <p class="empty muted">{t('popup_noneInTag')}</p>
      )}
    </div>
  )
}
