// The Emergency Sheet of a Secret Key: what a person prints or saves as PDF. The master password's line is left empty, to be
// written by hand. Only extension pages show it.
import { QrImage } from '../../transfer/qr'
import type { SecretKeySheet } from '../api'
import './emergency-sheet.css'
import { t } from './i18n'

/** The sheet itself: it alone prints (emergency-sheet.css), so a button beside it calls `window.print()`. */
export function EmergencySheet({ sheet }: { sheet: SecretKeySheet }) {
  return (
    <div class="emergency-sheet">
      <p class="sheet-title">{t('secretkey_title')}</p>
      <p>{t('secretkey_lead')}</p>
      <dl>
        <dt>{t('secretkey_server')}</dt>
        <dd>{sheet.server}</dd>
        <dt>{t('secretkey_email')}</dt>
        <dd>{sheet.email}</dd>
        <dt>{t('secretkey_key')}</dt>
        <dd class="sheet-key mono">{sheet.secretKey}</dd>
        <dt>{t('secretkey_password')}</dt>
        <dd class="sheet-line" />
      </dl>
      <QrImage code={sheet.qr} label={t('secretkey_qr')} px={220} />
      <p class="sheet-small">{t('secretkey_scan')}</p>
    </div>
  )
}
