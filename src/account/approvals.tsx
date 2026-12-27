// Devices waiting to be approved. The new device shows five words; this browser never shows them, it asks for all five, which the
// core compares with the words it works out from the request's one-time key. The root key is sealed to that key only when they
// match, with a fresh proof where the server takes one. A word may be completed from the public word list, which says nothing
// about which word is right.
import { useRef, useState } from 'preact/hooks'
import type { ApprovalView } from '../shared/account'
import { Button, Group, Notice, Section, TextField, useToast } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { describe } from './errors'
import { kindName, plainNetwork, relativeAge } from './format'
import { useFreshProof } from './fresh-proof'
import { approvalTries, approvalWords, canApprove, completionLetters } from './model'
import { OwnFingerprint } from './own-fingerprint'
import { account, codeOf } from './send'
import { useRunner } from './use'

const places = Array.from({ length: approvalWords }, (_, at) => at)

/** One of the new device's words, with the words of the list that start with it once three letters are typed. */
function WordField(props: { place: number; value: string; onInput: (value: string) => void }) {
  const [offered, setOffered] = useState<string[]>([])
  const latest = useRef('')
  const box = useRef<HTMLDivElement>(null)
  /** Choosing a word goes on to the next field, as typing it and pressing Tab would. */
  const goOn = () => {
    const own = box.current?.querySelector('input')
    const fields = [...(box.current?.closest('form')?.querySelectorAll('input') ?? [])]
    const next = own ? fields[fields.indexOf(own) + 1] : undefined
    ;(next ?? own)?.focus()
  }
  const input = (value: string) => {
    props.onInput(value)
    const typed = value.trim()
    latest.current = typed
    if (typed.length < completionLetters) {
      setOffered([])
      return
    }
    void account('approvalCompletions', { typed }).then(
      ({ words }) => {
        // A slower answer for fewer letters is left aside
        if (latest.current === typed) setOffered(words.filter((word) => word !== typed))
      },
      () => setOffered([]),
    )
  }
  return (
    <div class="stack-6" ref={box}>
      <TextField
        label={t('account_approvals_word', props.place)}
        value={props.value}
        onInput={input}
        autocomplete="off"
        mono
      />
      {/* Always there, so that the words offered are read out as they come */}
      <div class="actions start" aria-live="polite">
        {offered.map((word) => (
          <Button
            key={word}
            onClick={() => {
              latest.current = word
              setOffered([])
              props.onInput(word)
              goOn()
            }}
          >
            {word}
          </Button>
        ))}
      </div>
    </div>
  )
}

/** Why a request can only be denied. */
function refusedWhy(approval: ApprovalView) {
  if (approval.keyChanged === true) return 'account_approvals_keyChanged'
  if (approval.triesLeft <= 0) return 'account_error_tooManyTries'
  return 'account_approvals_nokey'
}

function Request({
  approval,
  needsProof,
  reload,
}: {
  approval: ApprovalView
  needsProof: boolean
  reload: () => Promise<void>
}) {
  const say = useToast()
  const runner = useRunner()
  const proof = useFreshProof(needsProof)
  const [typed, setTyped] = useState<string[]>([])
  const [answered, setAnswered] = useState(false)
  // The asking device picks its own name, which could say anything: the request is headed by the kind of app
  const name = approval.deviceName?.trim()
  const words = places.map((at) => (typed[at] ?? '').trim())
  const complete = words.every((word) => word !== '') && proof.given

  const approve = () =>
    void runner.run(async () => {
      try {
        await account('approve', { id: approval.id, words, ...proof.args })
      } catch (error) {
        // The request is gone by then, and its own place for the words with it
        if (codeOf(error) === 'tooManyTries') say(describe('tooManyTries'))
        await reload()
        throw error
      }
      setAnswered(true)
      say(t('account_approvals_approved'))
      await reload()
    })
  const deny = () =>
    void runner.run(async () => {
      await account('deny', { id: approval.id })
      setAnswered(true)
      say(t('account_approvals_denied'))
      await reload()
    })

  return (
    <li class="request">
      <div class="request-head">
        <span class="strong">{kindName(approval.deviceKind)}</span>
        <span class="muted small">
          {approval.ip === '' ? null : <>{plainNetwork(approval.ip)} · </>}
          {relativeAge(approval.ageSeconds)}
        </span>
      </div>
      {name ? <p class="muted small">{t('account_approvals_calls', name)}</p> : null}
      <form
        class="stack-12"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (!runner.busy && !answered && complete && canApprove(approval)) approve()
        }}
      >
        {canApprove(approval) ? (
          <>
            <p class="muted small">{t('account_approvals_check')}</p>
            {places.map((at) => (
              <WordField
                key={at}
                place={at + 1}
                value={typed[at] ?? ''}
                onInput={(word) =>
                  setTyped((before) => places.map((i) => (i === at ? word : (before[i] ?? ''))))
                }
              />
            ))}
            {approval.triesLeft < approvalTries ? (
              <p class="muted small" role="status">
                {t('account_approvals_tries', approval.triesLeft)}
              </p>
            ) : null}
            {proof.field}
          </>
        ) : (
          <Notice kind="error">{t(refusedWhy(approval))}</Notice>
        )}
        {proof.error !== undefined ? <Notice kind="error">{proof.error}</Notice> : null}
        {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
        <div class="actions start">
          <Button
            type="submit"
            kind="primary"
            busy={runner.busy}
            disabled={answered || !complete || !canApprove(approval)}
          >
            {t('account_approvals_approve')}
          </Button>
          <Button disabled={runner.busy || answered} onClick={deny}>
            {t('account_approvals_deny')}
          </Button>
        </div>
      </form>
    </li>
  )
}

export function ApprovalsPanel(props: {
  approvals: ApprovalView[] | undefined
  /** The server wants a fresh proof with an approval. */
  needsProof: boolean
  clockWrong?: boolean
  reload: () => Promise<void>
}) {
  const { approvals, needsProof, clockWrong, reload } = props
  return (
    <>
      <Section title={t('account_approvals_title')}>
        <p class="lead">{t('account_approvals_lead')}</p>
        {clockWrong === true ? <Notice kind="warn">{t('account_approvals_clock')}</Notice> : null}
        {approvals === undefined ? (
          <p class="muted" role="status">
            {t('account_loading')}
          </p>
        ) : approvals.length === 0 ? (
          <Group pad>
            <p class="muted">{t('account_approvals_none')}</p>
          </Group>
        ) : (
          <ul class="requests plain">
            {approvals.map((approval) => (
              <Request
                key={approval.id}
                approval={approval}
                needsProof={needsProof}
                reload={reload}
              />
            ))}
          </ul>
        )}
      </Section>
      <OwnFingerprint />
    </>
  )
}
