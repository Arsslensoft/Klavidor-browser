// The warning of a web vault that is not what a Klavidor release signed (src/background/web-integrity.ts): which server, what
// is wrong, what to do, and what the extension can't see. It holds nothing of the vault, so it shows locked or not.
import { Button, Notice } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { isWebProblem } from '../shared/web-check'

export function WarningTab(props: { hash: string }) {
  const asked = new URLSearchParams(props.hash.replace(/^#/, ''))
  const server = asked.get('server') ?? ''
  const problem = asked.get('problem') ?? ''
  return (
    <main class="web-warning">
      <h1>{t('webcheck_title')}</h1>
      <Notice kind="error">{t(`webcheck_${isWebProblem(problem) ? problem : 'files'}`)}</Notice>
      <p>
        {t('webcheck_server')}
        {' · '}
        <strong class="mono">{server}</strong>
      </p>
      <p>{t('webcheck_advice')}</p>
      <p class="muted small">{t('webcheck_limits')}</p>
      <Button kind="primary" onClick={() => window.close()}>
        {t('webcheck_close')}
      </Button>
    </main>
  )
}
