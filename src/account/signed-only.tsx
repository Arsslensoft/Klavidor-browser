// The offer to take only signed changes, for the person's own vault or a shared space, while the server still takes others too.
import { useEffect, useState } from 'preact/hooks'
import type { AccountResult } from '../shared/account'
import { Button, Group, Notice, useToast } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { account } from './send'
import { useRunner } from './use'

export function SignedOnlyCard({ space }: { space?: string }) {
  const say = useToast()
  const runner = useRunner()
  const [offered, setOffered] = useState(false)
  const [left, setLeft] = useState<NonNullable<AccountResult<'requireSignedOnly'>['left']>>([])
  useEffect(() => {
    let current = true
    account('signedOnly', space === undefined ? {} : { space }).then(
      (answer) => {
        if (current) setOffered(answer.required === false)
      },
      // A server that can't be asked is offered nothing
      () => undefined,
    )
    return () => {
      current = false
    }
  }, [space])
  if (!offered) return null
  const turnOn = () =>
    void runner.run(async () => {
      const answer = await account('requireSignedOnly', space === undefined ? {} : { space })
      setLeft(answer.left ?? [])
      if (answer.left !== undefined) return
      setOffered(false)
      say(t('account_signed_done'))
    })
  return (
    <Group pad>
      <span class="strong">{t('account_signed_title')}</span>
      <p class="muted small">
        {t(space === undefined ? 'account_signed_warn' : 'account_signed_warnSpace')}
      </p>
      {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
      {left.length > 0 ? (
        <Notice kind="warn">
          {t('account_signed_left')}
          <ul>
            {left.map((item) => (
              <li key={item.id}>
                {item.name ?? t('account_vaultKey_unnamed')}
                {item.collection === undefined ? '' : ` (${item.collection})`}
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      <div class="actions start">
        <Button busy={runner.busy} onClick={turnOn}>
          {t('account_signed_turnOn')}
        </Button>
      </div>
    </Group>
  )
}
