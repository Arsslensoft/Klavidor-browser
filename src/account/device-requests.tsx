// Whether new devices may ask to be approved. Off looks from outside like an address with no account. Turning it off is free; turning
// it on again takes a fresh proof.
import { useState } from 'preact/hooks'
import { Button, Group, Notice, Switch, useToast } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { useFreshProof } from './fresh-proof'
import { account } from './send'
import { useRunner } from './use'

export function DeviceRequests(props: { allowed: boolean; reload: () => Promise<void> }) {
  const { allowed, reload } = props
  const say = useToast()
  const runner = useRunner()
  const [turningOn, setTurningOn] = useState(false)
  const proof = useFreshProof(turningOn)

  const set = (allow: boolean) =>
    void runner.run(async () => {
      await account('deviceRequests', { allow, ...(allow ? proof.args : {}) })
      setTurningOn(false)
      proof.clear()
      say(t(allow ? 'account_requests_on' : 'account_requests_off'))
      await reload()
    })

  return (
    <Group pad>
      <Switch
        checked={allowed}
        label={t('account_requests_switch')}
        detail={t('account_requests_hint')}
        onChange={(on) => {
          runner.clear()
          if (on) setTurningOn(true)
          else set(false)
        }}
      />
      {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
      {turningOn && !allowed ? (
        <form
          class="stack-12"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (!runner.busy && proof.given) set(true)
          }}
        >
          {proof.field}
          {proof.error !== undefined ? <Notice kind="error">{proof.error}</Notice> : null}
          <div class="actions start">
            <Button type="submit" kind="primary" busy={runner.busy} disabled={!proof.given}>
              {t('account_requests_confirm')}
            </Button>
            <Button disabled={runner.busy} onClick={() => setTurningOn(false)}>
              {t('account_cancel')}
            </Button>
          </div>
        </form>
      ) : null}
    </Group>
  )
}
