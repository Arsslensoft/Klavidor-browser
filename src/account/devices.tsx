// The account's devices, and signing another one out (its session ends and its key copy is deleted).
import { useState } from 'preact/hooks'
import type { DeviceView } from '../shared/account'
import {
  Badge,
  Button,
  Confirm,
  Group,
  Notice,
  Section,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { described } from './errors'
import { kindName, lastSeen } from './format'
import { OwnFingerprint } from './own-fingerprint'
import { account } from './send'
import { useRunner } from './use'

export function DevicesPanel() {
  const say = useToast()
  const devices = useLoad(async () => (await described(account('devices'))).devices)
  const runner = useRunner()
  const [asking, setAsking] = useState<DeviceView | null>(null)
  const [both, setBoth] = useState<[DeviceView, DeviceView] | null>(null)
  const now = Date.now()

  const signOut = (device: DeviceView) =>
    void runner.run(async () => {
      await account('signOutDevice', { deviceId: device.id })
      setAsking(null)
      say(t('account_devices_signedOut', device.name))
      await devices.reload()
    })

  // The device first, so a failure never leaves it with its approver gone
  const signOutBoth = ([device, approver]: [DeviceView, DeviceView]) =>
    void runner.run(async () => {
      try {
        await account('signOutDevice', { deviceId: device.id })
        await account('signOutDevice', { deviceId: approver.id })
        say(t('account_devices_signedOut', device.name))
        say(t('account_devices_signedOut', approver.name))
      } finally {
        setBoth(null)
        await devices.reload()
      }
    })

  return (
    <>
      <Section title={t('account_devices_title')}>
        <p class="lead">{t('account_devices_lead')}</p>
        {devices.error !== undefined ? <Notice kind="error">{devices.error}</Notice> : null}
        {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
        {devices.value === undefined ? (
          devices.loading ? (
            <p class="muted" role="status">
              {t('account_loading')}
            </p>
          ) : null
        ) : (
          <Group>
            {devices.value.map((device) => {
              const approver = devices.value?.find((other) => other.id === device.approvedBy)
              return (
                <div class="item" key={device.id}>
                  <div class="grow">
                    <div class="row names">
                      <span class="strong">{device.name}</span>
                      {device.current ? (
                        <Badge kind="accent">{t('account_devices_this')}</Badge>
                      ) : null}
                      {device.trusted ? <Badge>{t('account_devices_trusted')}</Badge> : null}
                    </div>
                    <div class="muted small">
                      {kindName(device.kind)} ·{' '}
                      {t('account_devices_lastSeen', lastSeen(device.lastSeen, now))}
                    </div>
                    {approver !== undefined ? (
                      <div class="muted small">
                        {t('account_devices_approvedBy', approver.name)}
                      </div>
                    ) : null}
                  </div>
                  {approver !== undefined && !approver.current && !device.current ? (
                    <Button
                      kind="danger"
                      disabled={runner.busy}
                      label={`${t('account_devices_signOutBoth')}: ${device.name}, ${approver.name}`}
                      onClick={() => setBoth([device, approver])}
                    >
                      {t('account_devices_signOutBoth')}
                    </Button>
                  ) : null}
                  {device.current ? null : (
                    <Button
                      kind="danger"
                      disabled={runner.busy}
                      label={t('account_devices_signOutFor', device.name)}
                      onClick={() => setAsking(device)}
                    >
                      {t('account_devices_signOut')}
                    </Button>
                  )}
                </div>
              )
            })}
          </Group>
        )}
        {asking !== null ? (
          <Confirm
            title={t('account_devices_confirmTitle', asking.name)}
            body={t('account_devices_confirmBody')}
            confirmLabel={t('account_devices_signOut')}
            cancelLabel={t('account_cancel')}
            danger
            busy={runner.busy}
            onCancel={() => setAsking(null)}
            onConfirm={() => signOut(asking)}
          />
        ) : null}
        {both !== null ? (
          <Confirm
            title={t('account_devices_bothTitle', both[0].name, both[1].name)}
            body={t('account_devices_bothBody')}
            confirmLabel={t('account_devices_signOutBoth')}
            cancelLabel={t('account_cancel')}
            danger
            busy={runner.busy}
            onCancel={() => setBoth(null)}
            onConfirm={() => signOutBoth(both)}
          />
        ) : null}
      </Section>
      <OwnFingerprint />
    </>
  )
}
