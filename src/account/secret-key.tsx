// The account's Secret Key: the Emergency Sheet again, after this browser's password, or a key for an account that has none, once its
// sheet's last group is typed back.
import { useState } from 'preact/hooks'
import type { ProfileView } from '../shared/account'
import type { SecretKeySheet } from '../shared/api'
import { Button, Group, Notice, TextField, useToast } from '../shared/ui/components'
import { EmergencySheet } from '../shared/ui/emergency-sheet'
import { t } from '../shared/ui/i18n'
import { ProofField } from './proof'
import { account } from './send'
import { useRunner } from './use'

type Flow =
  | { name: 'idle' }
  /** This browser's password is asked before the sheet is shown again. */
  | { name: 'unlock' }
  /** Adding, when the account has its key already: the same before its sheet is shown. */
  | { name: 'unlockAdd' }
  | { name: 'show'; sheet: SecretKeySheet }
  /** Adding a key: older devices are warned of first. */
  | { name: 'warn' }
  /** The key held here isn't the account's copy: the account's is taken on a yes. */
  | { name: 'use' }
  /** `saved`: the sheet is out of sight while its last group is asked, so it is typed from what was saved. */
  | { name: 'add'; sheet: SecretKeySheet; saved?: boolean }

export function SecretKeyCard(props: { profile: ProfileView; reload: () => Promise<void> }) {
  const { profile, reload } = props
  const say = useToast()
  const runner = useRunner()
  const [flow, setFlow] = useState<Flow>({ name: 'idle' })
  const [browserPassword, setBrowserPassword] = useState('')
  const [lastGroup, setLastGroup] = useState('')
  const [password, setPassword] = useState('')
  const [proof, setProof] = useState('')
  // An account with no master password keeps its version 0: a key this browser holds is its key all the same
  const has = profile.secretKeyVersion === 2 || profile.secretKeyHeld
  // Without a master password the server asks a proof only to write over a damaged copy, and says so
  const needsProof = profile.hasPassword
    ? profile.twoStep
    : profile.twoStep && (runner.code === 'proofNeeded' || proof !== '')

  const open = (next: Flow) => {
    setFlow(next)
    setBrowserPassword('')
    setLastGroup('')
    setPassword('')
    setProof('')
    runner.clear()
  }
  const show = () =>
    void runner.run(async () => {
      const sheet = await account('secretKeySheet', { password: browserPassword })
      open({ name: 'show', sheet })
    })
  const start = (unlock?: string) =>
    void runner.run(async () => {
      const answer = await account('secretKeyStart', unlock === undefined ? {} : { unlock })
      open(answer.secretKey === undefined ? { name: 'unlockAdd' } : { name: 'add', sheet: answer })
    })
  const takeAccountKey = () =>
    void runner.run(async () => {
      await account('secretKeyUse')
      open({ name: 'idle' })
      await reload()
    })
  const add = () =>
    void runner.run(async () => {
      await account('secretKeyAdd', {
        lastGroup: lastGroup.trim(),
        ...(profile.hasPassword ? { password } : {}),
        ...(needsProof ? { proof: proof.trim() } : {}),
      })
      open({ name: 'idle' })
      say(t('account_secretKey_added'))
      await reload()
    })
  const addable =
    lastGroup.trim() !== '' &&
    (!profile.hasPassword || password !== '') &&
    (!needsProof || proof.trim() !== '')
  // The password asked here is this browser's, not the account's
  const unlocking = flow.name === 'unlock' || flow.name === 'unlockAdd'
  const error =
    unlocking && runner.code === 'wrongPassword'
      ? t('account_secretKey_wrongPassword')
      : runner.error

  return (
    <>
      <Group>
        <div class="item">
          <div class="grow">
            <span class="strong">{t('account_secretKey_title')}</span>
            <div class="muted small">
              {t(
                !has
                  ? 'account_secretKey_off'
                  : profile.hasPassword
                    ? 'account_secretKey_on'
                    : 'account_secretKey_onNoPassword',
              )}
            </div>
          </div>
          {profile.secretKeyDiffers === true ? null : (
            <Button disabled={runner.busy} onClick={() => open({ name: has ? 'unlock' : 'warn' })}>
              {t(has ? 'account_secretKey_show' : 'account_secretKey_add')}
            </Button>
          )}
        </div>
      </Group>
      {profile.hasPassword && profile.secretKeyVersion < 2 ? (
        <Group pad class="no-print">
          {/* A 128-bit key is replaced in the app: this page can't */}
          <Notice kind="info">
            {t(
              profile.secretKeyVersion === 1
                ? 'account_secretKey_strongerApp'
                : 'account_secretKey_stronger',
            )}
          </Notice>
        </Group>
      ) : null}
      {profile.secretKeyDiffers === true ? (
        <Group pad>
          <Notice kind="warn">{t('account_secretKey_differs')}</Notice>
          {flow.name === 'use' ? <p>{t('account_secretKey_useWarn')}</p> : null}
          <div class="actions start">
            <Button
              busy={runner.busy}
              onClick={() => (flow.name === 'use' ? takeAccountKey() : open({ name: 'use' }))}
            >
              {t('account_secretKey_use')}
            </Button>
            {flow.name === 'use' ? (
              <Button disabled={runner.busy} onClick={() => open({ name: 'idle' })}>
                {t('account_cancel')}
              </Button>
            ) : null}
          </div>
        </Group>
      ) : null}
      {error !== null ? <Notice kind="error">{error}</Notice> : null}

      {profile.replaceVaultKey ? (
        <Group pad class="no-print">
          <Notice kind="warn">
            {t(
              profile.replaceAfterUpdate === true
                ? profile.replaceVaultKey === 'oldCopy'
                  ? 'account_secretKey_updateAfterCopy'
                  : 'account_secretKey_updateAfterAdd'
                : profile.replaceVaultKey === 'oldCopy'
                  ? 'account_secretKey_replaceAfterCopy'
                  : 'account_secretKey_replaceAfterAdd',
            )}
          </Notice>
          {profile.replaceAfterUpdate === true ? null : (
            <div class="actions start">
              <Button
                onClick={() => {
                  window.location.hash = 'vaultkey'
                }}
              >
                {t('account_secretKey_replaceVaultKey')}
              </Button>
            </div>
          )}
        </Group>
      ) : null}

      {unlocking ? (
        <Group pad>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (runner.busy || browserPassword === '') return
              if (flow.name === 'unlockAdd') start(browserPassword)
              else show()
            }}
          >
            <TextField
              label={t('account_secretKey_browserPassword')}
              type="password"
              value={browserPassword}
              onInput={setBrowserPassword}
              autocomplete="current-password"
            />
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={browserPassword === ''}
              >
                {t('account_secretKey_show')}
              </Button>
              <Button disabled={runner.busy} onClick={() => open({ name: 'idle' })}>
                {t('account_cancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}

      {flow.name === 'warn' ? (
        <Group pad>
          <Notice kind="warn">{t('account_secretKey_olderWarn')}</Notice>
          <div class="actions start">
            <Button kind="primary" busy={runner.busy} onClick={() => start()}>
              {t('account_secretKey_make')}
            </Button>
            <Button disabled={runner.busy} onClick={() => open({ name: 'idle' })}>
              {t('account_cancel')}
            </Button>
          </div>
        </Group>
      ) : null}

      {flow.name === 'show' || (flow.name === 'add' && flow.saved !== true) ? (
        <>
          <EmergencySheet sheet={flow.sheet} />
          <div class="actions start no-print">
            <Button onClick={() => window.print()}>{t('secretkey_print')}</Button>
            {flow.name === 'show' ? (
              <Button onClick={() => open({ name: 'idle' })}>{t('account_secretKey_done')}</Button>
            ) : (
              <>
                <Button kind="primary" onClick={() => setFlow({ ...flow, saved: true })}>
                  {t('secretkey_saved')}
                </Button>
                <Button onClick={() => open({ name: 'idle' })}>{t('account_cancel')}</Button>
              </>
            )}
          </div>
        </>
      ) : null}

      {flow.name === 'add' && flow.saved === true ? (
        <Group pad class="no-print">
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy && addable) add()
            }}
          >
            <div class="actions start">
              <Button disabled={runner.busy} onClick={() => setFlow({ ...flow, saved: false })}>
                {t('secretkey_showAgain')}
              </Button>
            </div>
            <TextField
              label={t('secretkey_lastGroup')}
              value={lastGroup}
              onInput={setLastGroup}
              hint={t('secretkey_lastGroupHint')}
              mono
            />
            {profile.hasPassword ? (
              <TextField
                label={t('account_signin_passwordAgain')}
                type="password"
                value={password}
                onInput={setPassword}
                autocomplete="current-password"
              />
            ) : null}
            {needsProof ? <ProofField value={proof} onInput={setProof} /> : null}
            <div class="actions start">
              <Button type="submit" kind="primary" busy={runner.busy} disabled={!addable}>
                {t('account_secretKey_add')}
              </Button>
              <Button disabled={runner.busy} onClick={() => open({ name: 'idle' })}>
                {t('account_cancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}
    </>
  )
}
