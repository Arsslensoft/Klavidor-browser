// Replacing the account's vault key (docs/crypto.md, "Rotating the root key"), for when a password change is not enough: someone
// may have had a copy of the vault. The core does the work (rotation_service.dart) and this answers what it asks: what to keep
// is shown and typed back before anything changes, and the second step is asked when the server wants one.
import { useEffect, useRef, useState } from 'preact/hooks'
import type { VaultKeyBroken, VaultKeyItem, VaultKeyResult, VaultKeyState } from '../shared/account'
import type { SecretKeySheet } from '../shared/api'
import { Button, Group, Notice, Section, Switch, TextField, useLoad } from '../shared/ui/components'
import { EmergencySheet } from '../shared/ui/emergency-sheet'
import { FingerprintCheck } from '../shared/ui/fingerprint-check'
import { t, tCount } from '../shared/ui/i18n'
import { describe, described } from './errors'
import { displayPiece } from './model'
import { ProofField } from './proof'
import { account, codeOf } from './send'
import { useRunner } from './use'

/** How often a replacement under way is read, in milliseconds. */
export const rotationEvery = 1000

/** The new kit and Secret Key, on screen and on paper: they are shown before anything changes. */
function ToKeep(props: { kitPieces: string[] | null; sheet: SecretKeySheet | null }) {
  return (
    <>
      <div class="keep-sheets">
        {props.sheet === null ? null : (
          <>
            <h3 class="subtitle">{t('account_vaultKey_newSecretKey')}</h3>
            <EmergencySheet sheet={props.sheet} />
          </>
        )}
        {props.kitPieces === null ? null : (
          <Group pad class="kit-sheet">
            <h3 class="subtitle">{t('account_vaultKey_newKit')}</h3>
            <p class="muted small">{t('account_recovery_sheetLead')}</p>
            <ol class="pieces">
              {props.kitPieces.map((piece, index) => (
                <li key={piece}>
                  <span class="piece-n">{t('account_recovery_piece', index + 1)}</span>
                  <code class="mono piece">{displayPiece(piece)}</code>
                </li>
              ))}
            </ol>
          </Group>
        )}
      </div>
      <div class="actions start no-print">
        <Button icon="copy" onClick={() => window.print()}>
          {t('account_recovery_print')}
        </Button>
      </div>
    </>
  )
}

/** Items a replacement says something about, under [title]. */
function Items(props: { title?: string; items: VaultKeyItem[] | undefined }) {
  if (props.items === undefined || props.items.length === 0) return null
  return (
    <div>
      {props.title === undefined ? null : <p>{props.title}</p>}
      <ul>
        {props.items.map((item) => (
          <li key={item.id}>{item.name ?? t('account_vaultKey_unnamed')}</li>
        ))}
      </ul>
    </div>
  )
}

/** The heading of a step that takes the place of another: focus goes to it, so that it is read out. */
function StepTitle(props: { text: string }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  return (
    <h3 class="subtitle no-print" tabIndex={-1} ref={heading}>
      {props.text}
    </h3>
  )
}

/** Items that don't open, each deleted by name after being asked about. */
function Broken(props: {
  items: VaultKeyBroken[]
  busy: boolean
  onDelete: (item: VaultKeyBroken) => void
}) {
  const [asked, setAsked] = useState<string>()
  return (
    <>
      {props.items.map((item) => {
        const name = item.name ?? t('account_vaultKey_unnamed')
        return (
          <div key={item.id} class="actions start">
            <span class="strong">{name}</span>
            <Button
              kind={asked === item.id ? 'danger' : 'secondary'}
              disabled={props.busy}
              label={t('account_vaultKey_deleteNamed', name)}
              onClick={() => (asked === item.id ? props.onDelete(item) : setAsked(item.id))}
            >
              {t('account_vaultKey_delete')}
            </Button>
            {asked === item.id ? (
              <Notice kind="warn">{t('account_vaultKey_deleteAsk')}</Notice>
            ) : null}
          </div>
        )
      })}
    </>
  )
}

/** Which kit and Secret Key are good after a result, and which to destroy. */
function Valid(props: { result: VaultKeyResult; holdsSecretKey: boolean }) {
  const result = props.result
  if (result.stage === 'notInstalled' || result.stage === 'signInNeeded')
    return <Notice kind="warn">{t('account_vaultKey_keepBoth')}</Notice>
  if (result.stage === 'superseded') return null
  // Finishing the spaces makes no kit and no key, and ends none
  if (result.newKit === undefined)
    return <Notice kind="info">{t('account_vaultKey_kitUnchanged')}</Notice>
  return (
    <>
      <Notice kind="warn">
        {t(result.newKit ? 'account_vaultKey_useNewKit' : 'account_vaultKey_noKit')}
      </Notice>
      {result.newSecretKey || props.holdsSecretKey ? (
        <Notice kind={result.newSecretKey ? 'warn' : 'info'}>
          {t(result.newSecretKey ? 'account_vaultKey_useNewKey' : 'account_vaultKey_keyUnchanged')}
        </Notice>
      ) : null}
    </>
  )
}

/** The issues whose own words say that nothing changed: once the new keys are in they are said otherwise. */
const afterInstall = ['failed', 'unreachable', 'signInAgain']

function Result(props: {
  result: VaultKeyResult
  holdsSecretKey: boolean
  takesPasskeyCopies: boolean
  busy: boolean
  onDelete: (item: VaultKeyBroken, space: string) => void
}) {
  const result = props.result
  const changed = result.stage === 'done' || result.stage === 'spacesPending'
  const unstored = result.issue === 'notStored'
  const stage =
    result.stage === 'superseded' && result.mayHaveBeenInstalled
      ? 'supersededMaybe'
      : unstored
        ? 'notStored'
        : result.stage
  return (
    <>
      <Notice kind={changed && !unstored ? 'ok' : 'warn'}>
        {t(`account_vaultKey_stage_${stage}`)}
      </Notice>
      {result.issue === null || result.issue === 'spacesPending' || unstored ? null : (
        <Notice kind="warn">
          {changed && afterInstall.includes(result.issue)
            ? t(`account_vaultKey_in_${result.issue}`)
            : describe(result.issue)}
        </Notice>
      )}
      <Items items={result.issueItems} />
      <Valid result={result} holdsSecretKey={props.holdsSecretKey} />
      {changed && result.droppedPasskeys > 0 ? (
        <Notice kind="warn">
          {t(
            props.takesPasskeyCopies
              ? 'account_vaultKey_passkeysDropped'
              : 'account_vaultKey_passkeysDroppedServer',
          )}
        </Notice>
      ) : null}
      {changed && result.droppedContacts > 0 ? (
        <Notice kind="warn">{t('account_vaultKey_contactsDropped')}</Notice>
      ) : null}
      {changed && result.droppedRecovery > 0 ? (
        <Notice kind="warn">{t('account_vaultKey_recoveryDropped')}</Notice>
      ) : null}
      {changed && result.replicasPending.length > 0 ? (
        <Notice kind="warn">
          {t('account_vaultKey_replicas', result.replicasPending.join(', '))}
        </Notice>
      ) : null}
      {changed && result.replicasKeepingOldCopies.length > 0 ? (
        <Notice kind="warn">
          {t('account_vaultKey_replicasKept', result.replicasKeepingOldCopies.join(', '))}
        </Notice>
      ) : null}
      <Items title={t('account_vaultKey_leftBehind')} items={result.leftBehind} />
      {result.spaceIssues.map((waiting) => (
        <div key={waiting.space}>
          <Notice kind="warn">{t(`account_vaultKey_space_${waiting.reason}`, waiting.name)}</Notice>
          <Broken
            items={waiting.items}
            busy={props.busy}
            onDelete={(item) => props.onDelete(item, waiting.space)}
          />
        </div>
      ))}
      {result.finishOnThisDevice ? (
        <Notice kind="warn">{t('account_vaultKey_finishHere')}</Notice>
      ) : null}
      {result.spacesLosingKeys.length > 0 ? (
        <Notice kind="warn">
          {t('account_vaultKey_losingKeys', result.spacesLosingKeys.join(', '))}
        </Notice>
      ) : null}
      {result.spaceIssues.length === 0 && (result.pendingSpaceNames ?? []).length > 0 ? (
        <Notice kind="warn">
          {t('account_vaultKey_pendingSpaces', result.pendingSpaceNames!.join(', '))}
        </Notice>
      ) : null}
      {result.reconfirmSpaces.length > 0 ? (
        <Notice kind="warn">
          {t('account_vaultKey_reconfirm', result.reconfirmSpaces.join(', '))}
        </Notice>
      ) : null}
      {result.spacesToAsk.length > 0 ? (
        <Notice kind="warn">
          {t('account_vaultKey_spacesToAsk', result.spacesToAsk.join(', '))}
        </Notice>
      ) : null}
      {result.kitPieces !== null || result.sheet !== null ? (
        <ToKeep kitPieces={result.kitPieces} sheet={result.sheet} />
      ) : null}
      {changed && result.fingerprint !== null ? (
        <details class="no-print">
          <summary>{t('account_vaultKey_technical')}</summary>
          <p>{t('account_vaultKey_fingerprint', result.keyVersion)}</p>
          <p class="mono">{result.fingerprint}</p>
        </details>
      ) : null}
    </>
  )
}

/** [next], with what the answer before it showed to keep: a finished replacement gives its kit and Secret Key once. */
function keeping(held: VaultKeyState | undefined, next: VaultKeyState): VaultKeyState {
  const before = held?.result
  const result = next.result
  if (before === undefined || result === undefined || before.stage !== result.stage) return next
  return {
    ...next,
    result: {
      ...result,
      kitPieces: result.kitPieces ?? before.kitPieces,
      sheet: result.sheet ?? before.sheet,
    },
  }
}

export function VaultKeyPanel() {
  const plan = useLoad(() => described(account('vaultKeyPlan')))
  const [state, setState] = useState<VaultKeyState | undefined>()
  const runner = useRunner()
  const [password, setPassword] = useState('')
  const [copied, setCopied] = useState(false)
  const [newKey, setNewKey] = useState(true)
  const [makeKit, setMakeKit] = useState(true)
  const [dropConflicts, setDropConflicts] = useState(false)
  const [goOnWithout, setGoOnWithout] = useState(false)
  // The fingerprint that was typed for each contact, as it was compared
  const [compared, setCompared] = useState<Record<string, string>>({})
  const [round, setRound] = useState(0)
  const [proof, setProof] = useState('')
  const [piece, setPiece] = useState('')
  const [lastGroup, setLastGroup] = useState('')
  const [dropping, setDropping] = useState(false)
  const [outcome, setOutcome] = useState<
    'finished' | 'superseded' | 'unused' | 'unknown' | 'nothing'
  >()
  // What is kept is out of sight while a part of it is asked, so it is typed from what was saved
  const [hidden, setHidden] = useState(false)
  // Which page asks: the new kit and Secret Key go to the one that runs the replacement
  const page = useRef(crypto.randomUUID()).current
  // Whether the person did something on the page since it was last read, which counts against the idle time
  const used = useRef(false)
  const p = plan.value
  const running = state?.running === true

  const show = (next: VaultKeyState) => setState((held) => keeping(held, next))
  // The plan is read again: nothing typed or compared for the one before holds for it
  const reread = async () => {
    setPassword('')
    setCopied(false)
    setNewKey(true)
    setDropConflicts(false)
    setGoOnWithout(false)
    setCompared({})
    setRound((n) => n + 1)
    setProof('')
    setPiece('')
    setLastGroup('')
    setDropping(false)
    setHidden(false)
    await plan.reload()
  }

  useEffect(() => {
    account('vaultKeyState', { page }).then(show, () => undefined)
    const input = () => {
      used.current = true
    }
    document.addEventListener('keydown', input, true)
    document.addEventListener('pointerdown', input, true)
    return () => {
      document.removeEventListener('keydown', input, true)
      document.removeEventListener('pointerdown', input, true)
    }
  }, [])
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => {
      const since = used.current
      used.current = false
      account('vaultKeyState', { used: since, page }).then(
        (next) => {
          show(next)
          if (!next.running) void reread()
        },
        () => undefined,
      )
    }, rotationEvery)
    return () => clearInterval(timer)
  }, [running])

  const answered = (work: () => Promise<VaultKeyState>) =>
    void runner.run(async () => {
      const next = await work()
      show(next)
      setProof('')
      if (!next.running) await reread()
    })
  const given = () => (password === '' ? {} : { password })
  const contacts = p?.contacts ?? []
  // Someone may have a copy: the person says so, or an old passkey copy opened the vault
  const forced = copied || p?.oldPasskeyCopy === true
  // A server that can't replace passkeys' copies with the key is updated before that is said of a key that has passkeys
  const updateFirst = p?.replacesSafely === false && (p.passkeys ?? 0) > 0
  const older = p?.older ?? []
  const start = () => {
    const keep = contacts
      .filter((one) => one.fingerprint !== null && compared[one.grantId] === one.fingerprint)
      .map((one) => `${one.grantId} ${compared[one.grantId]}`)
    setOutcome(undefined)
    setState(undefined)
    answered(async () => {
      try {
        return await account('vaultKeyStart', {
          ...given(),
          page,
          newSecretKey: p?.canNewSecretKey === true && (forced || newKey),
          copied: forced,
          makeKit: makeKit || p?.hasPassword === false,
          keep,
          dropConflicts,
          goOnWithout: goOnWithout ? older.map((item) => item.id) : [],
        })
      } catch (error) {
        if (codeOf(error) === 'contactChanged') await reread()
        throw error
      }
    })
  }
  const resume = (op: 'vaultKeyResume' | 'vaultKeySpaces') => {
    setOutcome(undefined)
    answered(() => account(op, { ...given(), page }))
  }
  const abandon = () =>
    void runner.run(async () => {
      const answer = await account('vaultKeyAbandon', { page })
      setOutcome(answer.outcome)
      setState(await account('vaultKeyState', { page }))
      await reread()
    })
  const seen = () =>
    void runner.run(async () => {
      setState(await account('vaultKeyState', { page, seen: true }))
      setOutcome(undefined)
    })
  const remove = (item: VaultKeyBroken, space?: string) =>
    void runner.run(async () => {
      try {
        await account('vaultKeyDeleteItem', {
          id: item.id,
          revision: item.revision,
          ...(item.hash === undefined ? {} : { hash: item.hash }),
          ...(space === undefined ? {} : { space }),
        })
        if (space !== undefined) show(await account('vaultKeyState', { page }))
      } finally {
        await reread()
      }
    })

  const passwordField =
    p?.hasPassword === true ? (
      <TextField
        label={t('account_signin_passwordAgain')}
        type="password"
        value={password}
        onInput={setPassword}
        autocomplete="current-password"
      />
    ) : null
  const needsPassword = p?.hasPassword === true && password === ''

  const body = () => {
    if (state?.running === true) {
      if (state.ask === 'save' && state.save !== undefined) {
        const save = state.save
        const cancel = (
          <Button
            disabled={runner.busy}
            onClick={() => answered(() => account('vaultKeySaved', { cancel: true, page }))}
          >
            {t('account_cancel')}
          </Button>
        )
        if (!hidden)
          return (
            <>
              <StepTitle key="keep" text={t('account_vaultKey_keepTitle')} />
              <Notice kind="warn">{t('account_vaultKey_keepFirst')}</Notice>
              <ToKeep kitPieces={save.kitPieces} sheet={save.sheet} />
              <div class="actions start no-print">
                <Button kind="primary" onClick={() => setHidden(true)}>
                  {t('account_vaultKey_saved')}
                </Button>
                {cancel}
              </div>
            </>
          )
        return (
          <>
            <StepTitle key="type" text={t('account_vaultKey_keepTitle')} />
            <Notice kind="warn">{t('account_vaultKey_keepFirst')}</Notice>
            <div class="actions start">
              <Button disabled={runner.busy} onClick={() => setHidden(false)}>
                {t('account_vaultKey_showAgain')}
              </Button>
            </div>
            <form
              class="stack-12 no-print"
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                if (!runner.busy)
                  answered(() =>
                    account('vaultKeySaved', {
                      ...(save.kitPieces === null ? {} : { piece }),
                      ...(save.sheet === null ? {} : { lastGroup }),
                      page,
                    }),
                  )
              }}
            >
              {save.kitPieces === null ? null : (
                <TextField
                  label={t('account_recovery_typeBack')}
                  value={piece}
                  onInput={setPiece}
                  mono
                  multiline
                />
              )}
              {save.sheet === null ? null : (
                <TextField
                  label={t('account_vaultKey_lastGroup')}
                  value={lastGroup}
                  onInput={setLastGroup}
                  mono
                />
              )}
              <div class="actions start">
                <Button type="submit" kind="primary" busy={runner.busy}>
                  {t('account_vaultKey_kept')}
                </Button>
                {cancel}
              </div>
            </form>
          </>
        )
      }
      if (state.ask === 'proof')
        return (
          <Group pad>
            {state.proofRefused === true ? (
              <Notice kind="error">{t('account_vaultKey_proofRefused')}</Notice>
            ) : null}
            <StepTitle text={t('account_vaultKey_proofAgain')} />
            <ProofField value={proof} onInput={setProof} />
            <div class="actions start">
              <Button
                kind="primary"
                busy={runner.busy}
                disabled={proof.trim() === ''}
                onClick={() =>
                  answered(() => account('vaultKeyProof', { proof: proof.trim(), page }))
                }
              >
                {t('account_vaultKey_continue')}
              </Button>
              {p?.webauthnProof === true ? (
                <Button
                  disabled={runner.busy}
                  onClick={() => answered(() => account('vaultKeyProof', { webauthn: true, page }))}
                >
                  {t('account_vaultKey_usePasskey')}
                </Button>
              ) : null}
              <Button
                disabled={runner.busy}
                onClick={() => answered(() => account('vaultKeyProof', { cancel: true, page }))}
              >
                {t('account_cancel')}
              </Button>
            </div>
          </Group>
        )
      return (
        <Notice>
          {t(`account_vaultKey_phase_${state.phase ?? 'plan'}`)}
          {state.total !== undefined && state.total > 0
            ? ` ${t('account_vaultKey_progress', state.done ?? 0, state.total)}`
            : ''}
        </Notice>
      )
    }

    if (p === undefined)
      return plan.loading ? (
        <p class="muted" role="status">
          {t('account_loading')}
        </p>
      ) : null

    if (p.pending) {
      // One that can't be taken up again can still be let go of
      const resumable = p.unreadable !== true && p.otherAccount !== true
      return (
        <Group pad>
          <p>
            {p.unreadable === true
              ? describe('unreadableJournal')
              : p.otherAccount === true
                ? describe('otherAccount')
                : t('account_vaultKey_unfinished')}
          </p>
          {resumable ? passwordField : null}
          {dropping ? (
            <Notice kind="warn">
              {t(resumable ? 'account_vaultKey_abandonAsk' : 'account_vaultKey_forgetAsk')}
            </Notice>
          ) : null}
          <div class="actions start">
            {resumable && !dropping ? (
              <Button
                kind="primary"
                busy={runner.busy}
                disabled={needsPassword}
                onClick={() => resume('vaultKeyResume')}
              >
                {t('account_vaultKey_finish')}
              </Button>
            ) : null}
            <Button
              kind={dropping ? 'danger' : 'secondary'}
              disabled={runner.busy}
              onClick={dropping ? abandon : () => setDropping(true)}
            >
              {t('account_vaultKey_abandon')}
            </Button>
            {dropping ? (
              <Button disabled={runner.busy} onClick={() => setDropping(false)}>
                {t('account_cancel')}
              </Button>
            ) : null}
          </div>
        </Group>
      )
    }

    if (p.previousKeys === true)
      return (
        <Group pad>
          <p>{t('account_vaultKey_spacesLeft')}</p>
          {passwordField}
          <div class="actions start">
            <Button
              kind="primary"
              busy={runner.busy}
              disabled={needsPassword}
              onClick={() => resume('vaultKeySpaces')}
            >
              {t('account_vaultKey_finish')}
            </Button>
          </div>
        </Group>
      )

    // What a copy could open can't all be replaced on this server yet
    if (p.oldPasskeyCopy === true && p.replacesSafely === false)
      return (
        <Group pad>
          <Notice kind="warn">{t('account_secretKey_updateAfterCopy')}</Notice>
        </Group>
      )

    const blockers = (p.blockers ?? []).filter(
      (one) =>
        !(one.issue === 'unsyncedVersions' && dropConflicts) &&
        !(one.issue === 'olderItems' && goOnWithout),
    )
    // Spaces left with their old keys by an earlier replacement, which can be taken up again
    const spaceKeys =
      p.spaceKeysToReplace !== true ? null : (
        <Group pad>
          <p>{t('account_vaultKey_spaceKeysLeft')}</p>
          {passwordField}
          <div class="actions start">
            <Button
              busy={runner.busy}
              disabled={needsPassword}
              onClick={() => resume('vaultKeySpaces')}
            >
              {t('account_vaultKey_finish')}
            </Button>
          </div>
        </Group>
      )
    const conflicts = p.conflicts ?? 0
    const replicas = p.replicas ?? []
    const reconfirm = p.reconfirmSpaces ?? []
    return (
      <>
        {spaceKeys}
        <Group pad>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy && blockers.length === 0 && !needsPassword) start()
            }}
          >
            {blockers.map((blocker) => (
              <Notice key={`${blocker.issue} ${blocker.space}`} kind="warn">
                {blocker.spaceName === undefined ? '' : `${blocker.spaceName}: `}
                {describe(blocker.issue)}
              </Notice>
            ))}
            {(p.broken ?? []).length > 0 ? (
              <div class="stack-12">
                <p>{t('account_vaultKey_broken')}</p>
                <Broken items={p.broken ?? []} busy={runner.busy} onDelete={remove} />
              </div>
            ) : null}
            <Items title={t('account_vaultKey_held')} items={p.held} />
            <Items title={t('account_vaultKey_older')} items={older} />
            {older.length > 0 ? (
              <Switch
                checked={goOnWithout}
                label={t('account_vaultKey_goOnWithout')}
                onChange={setGoOnWithout}
              />
            ) : null}
            {conflicts > 0 ? (
              <Switch
                checked={dropConflicts}
                label={t('account_vaultKey_dropConflicts')}
                detail={tCount('account_vaultKey_dropConflictsDetail', conflicts)}
                onChange={setDropConflicts}
              />
            ) : null}
            {(p.spacesLosingKeys ?? []).length > 0 ? (
              <Notice kind="warn">
                {t('account_vaultKey_losingKeysBefore', p.spacesLosingKeys!.join(', '))}
              </Notice>
            ) : null}
            {/* An account with no password gets a new Secret Key too, though none can be asked for */}
            {forced &&
            p.canNewSecretKey !== true &&
            (p.secretKeyVersion ?? 0) > 0 &&
            !p.hasPassword ? (
              <Notice>{t('account_vaultKey_newKeyCopied')}</Notice>
            ) : null}
            {reconfirm.length > 0 ? (
              <Notice>{t('account_vaultKey_reconfirm', reconfirm.join(', '))}</Notice>
            ) : null}
            {replicas.length > 0 ? (
              <p class="muted small">{t('account_vaultKey_replicasToo', replicas.join(', '))}</p>
            ) : null}
            {passwordField}
            <Switch
              checked={forced}
              disabled={p.oldPasskeyCopy === true || updateFirst}
              label={t('account_vaultKey_copied')}
              detail={t(
                p.replacesSafely === false && p.canNewSecretKey !== true
                  ? 'account_vaultKey_copiedDetailSpaces'
                  : 'account_vaultKey_copiedDetail',
              )}
              onChange={setCopied}
            />
            {updateFirst ? <Notice>{t('account_vaultKey_copiedUpdateFirst')}</Notice> : null}
            {p.canNewSecretKey === true ? (
              <>
                <Switch
                  checked={forced || newKey}
                  disabled={forced}
                  label={t('account_vaultKey_newKey')}
                  detail={t(
                    p.oldPasskeyCopy === true
                      ? 'account_vaultKey_newKeyOldCopy'
                      : copied
                        ? 'account_vaultKey_newKeyCopied'
                        : newKey
                          ? 'account_vaultKey_newKeyDetail'
                          : 'account_vaultKey_keepKeyWarning',
                  )}
                  onChange={setNewKey}
                />
              </>
            ) : null}
            {p.hasPassword ? (
              <Switch
                checked={makeKit}
                label={t('account_vaultKey_makeKit')}
                detail={t(
                  !makeKit && p.hasKit === true
                    ? 'account_vaultKey_noKitWarning'
                    : 'account_vaultKey_makeKitDetail',
                )}
                onChange={setMakeKit}
              />
            ) : null}
            {p.keepsPasskeys === false && (p.passkeys ?? 0) > 0 ? (
              <Notice kind="warn">
                {t(
                  p.takesPasskeyCopies === false
                    ? 'account_vaultKey_passkeysStop'
                    : 'account_vaultKey_passkeysWill',
                )}
              </Notice>
            ) : null}
            {contacts.length > 0 ? <p>{t('account_vaultKey_contacts')}</p> : null}
            {contacts.map((contact) => (
              <div key={`${contact.grantId} ${round}`} class="stack-12">
                <span class="strong">{contact.email || t('account_emergency_noAddress')}</span>
                {contact.fingerprint === null ? (
                  <p class="muted small">{t('account_vaultKey_contactUnchecked')}</p>
                ) : (
                  <FingerprintCheck
                    digits={contact.fingerprint}
                    show={(masked) => <p class="fingerprint mono">{masked}</p>}
                    ask={(numbers) => t('account_emergency_typeGroups', numbers)}
                    groupLabel={(number) => t('account_emergency_group', number)}
                    wrong={t('account_emergency_groupsWrong')}
                    onMatch={(digits) =>
                      setCompared((held) => ({ ...held, [contact.grantId]: digits ?? '' }))
                    }
                  />
                )}
              </div>
            ))}
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={blockers.length > 0 || needsPassword}
              >
                {t('account_vaultKey_replace')}
              </Button>
            </div>
          </form>
        </Group>
      </>
    )
  }

  return (
    <Section title={t('account_vaultKey_title')}>
      <p class="lead no-print">{t('account_vaultKey_lead')}</p>
      {plan.error !== undefined ? <Notice kind="error">{plan.error}</Notice> : null}
      {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
      {state?.running === false && state.error !== undefined ? (
        <>
          <Notice kind="error">
            {state.spaceName === undefined ? '' : `${state.spaceName}: `}
            {describe(state.error)}
          </Notice>
          <Items items={state.items} />
        </>
      ) : null}
      {outcome === 'finished' ? (
        <Notice kind="ok">{t('account_vaultKey_abandonFinished')}</Notice>
      ) : null}
      {outcome === 'unknown' ? (
        <Notice kind="warn">{t('account_vaultKey_forgotten')}</Notice>
      ) : null}
      {outcome === 'unused' || (state?.running === false && state.destroy === true) ? (
        <>
          <Notice kind="warn">{t('account_vaultKey_destroy')}</Notice>
          <div class="actions start no-print">
            <Button disabled={runner.busy} onClick={seen}>
              {t('account_vaultKey_destroyed')}
            </Button>
          </div>
        </>
      ) : null}
      {state?.running === false && state.result !== undefined ? (
        <Result
          result={state.result}
          holdsSecretKey={p?.holdsSecretKey === true}
          takesPasskeyCopies={p?.takesPasskeyCopies !== false}
          busy={runner.busy}
          onDelete={remove}
        />
      ) : null}
      {body()}
    </Section>
  )
}
