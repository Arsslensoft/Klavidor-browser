// A safe code's page (mobile/lib/features/safe_codes): the two words large, the six digits, how long they last and, just after a
// change, the ones before. The core works them out, a second at a time while the page is on show; with the vault's re-prompt on, they
// show for half a minute after the password. Making, editing, rotating and QR sharing stay on the phone and the web vault.
import { useEffect, useState } from 'preact/hooks'
import type { ItemRef, LiveSafeCode, SafeCodeView } from '../shared/api'
import { Button, Group, Notice, PageHeader, Ring, Section, useToast } from '../shared/ui/components'
import { errorMessage, formatDate, t } from '../shared/ui/i18n'
import { useCopy } from './copy'
import type { Vault } from './data'
import { FieldsSection, LinksSection } from './item-extras'
import { DeleteQuestion } from './items-ui'
import { ChangeType } from './convert/nav'
import { repromptCancelled, withReprompt } from './reprompt'
import type { Route } from './route'
import { ask } from './send'

/** How long what was shown after the password stays on screen. */
const shownFor = 30_000

/** Six digits in two groups of three, as the app writes them. */
export const digitGroups = (digits: string): string => digits.replace(/^(\d{3})(\d{3})$/, '$1 $2')

/** The groups of digits inside a sentence, which never wraps between them. */
const digitsInText = (digits: string): string => digitGroups(digits).replace(' ', '\u00a0')

/** The two words, as the app writes them. */
export const wordPair = (words: string[]): string => words.join(' · ')

/** "24s" where it changes in under a minute, else minutes and seconds (the app's). */
export function remainingText(seconds: number, period: number): string {
  if (period < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** What the safe code says now: asked every second, or, when the vault asks for its password again, once per Show. */
function useLiveSafeCode(id: string, locked: boolean) {
  const [shown, setShown] = useState<{ value: LiveSafeCode; at: number } | undefined>()
  const [now, setNow] = useState(() => Date.now())
  const say = useToast()

  /** [at] is when it was asked for: the core's clock is never behind it, so what is shown never outlasts what was computed. */
  const show = (value: LiveSafeCode, at: number) => {
    setShown({ value, at })
    setNow(Date.now())
  }

  useEffect(() => {
    let stopped = false
    let running = false
    setShown(undefined)
    const tick = async () => {
      // With the re-prompt on, only the countdown moves: the background answers nothing without the password
      if (locked) {
        setNow(Date.now())
        return
      }
      // A page nobody sees shows no codes: it asks again once it is in front
      // Without a new answer the clock still moves on: a code whose time is over must not stay as the current one
      if (running || document.visibilityState === 'hidden') {
        setNow(Date.now())
        return
      }
      running = true
      const asked = Date.now()
      try {
        const value = await ask('liveSafeCode', { id })
        if (!stopped) show(value, asked)
      } catch {
        // The next tick asks again; a locked vault is noticed by ask() itself. The clock moves on all the same
        if (!stopped) setNow(Date.now())
      } finally {
        running = false
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), 1000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [id, locked])

  // The second the code changes, by the clock that asked for it
  const ends =
    shown === undefined ? 0 : (Math.floor(shown.at / 1000) + shown.value.remaining) * 1000
  const left = Math.ceil((ends - now) / 1000)
  const over = left <= 0 || (locked && shown !== undefined && now - shown.at >= shownFor)
  const value: LiveSafeCode | undefined =
    shown === undefined || over ? undefined : { ...shown.value, remaining: left }

  const reveal = async () => {
    try {
      // Taken at the try that answers, not while the password is typed
      let asked = Date.now()
      const result = await withReprompt((password) => {
        asked = Date.now()
        return ask('liveSafeCode', { id, ...(password === undefined ? {} : { password }) })
      }, 'show')
      if (result !== repromptCancelled) show(result, asked)
    } catch (error) {
      say(errorMessage(error))
    }
  }

  // Known once an answer came: the word list could not be read
  const noWords = shown !== undefined && shown.value.words === undefined

  return { value, noWords, reveal, hide: () => setShown(undefined) }
}

function LiveCard(props: { code: SafeCodeView; locked: boolean }) {
  const { code, locked } = props
  const { value, noWords, reveal, hide } = useLiveSafeCode(code.id, locked)
  const copy = useCopy()
  // The app turns the countdown to the warning colour in the last seconds
  const warn = value !== undefined && value.remaining <= (code.compatibility ? 5 : 20)
  return (
    <Group pad>
      <div class="safe-code">
        <p class="muted">{t('safecodes_prompt')}</p>
        {value === undefined ? (
          locked && (
            <>
              <p class="muted">{t('safecodes_locked')}</p>
              <Button kind="primary" icon="eye" onClick={() => void reveal()}>
                {t('safecodes_show')}
              </Button>
            </>
          )
        ) : (
          <>
            {value.words !== undefined && <p class="safe-words">{wordPair(value.words)}</p>}
            <p class="safe-digits mono">{digitGroups(value.digits)}</p>
            <p class="safe-timing">
              <Ring
                remaining={value.remaining}
                period={value.period}
                warn={warn}
                size={18}
                label={t('popup_secondsLeft', value.remaining)}
              />
              <span>{t('safecodes_renews', remainingText(value.remaining, value.period))}</span>
            </p>
            <p class="label">
              {t(code.compatibility ? 'safecodes_modeCompat' : 'safecodes_modeStandard')}
            </p>
            {value.previousDigits !== undefined && (
              <p class="label safe-previous">
                {value.previousWords === undefined
                  ? t('safecodes_previousDigits', digitsInText(value.previousDigits))
                  : t(
                      'safecodes_previousBoth',
                      wordPair(value.previousWords),
                      digitsInText(value.previousDigits),
                    )}
              </p>
            )}
            {locked && (
              <Button icon="eyeOff" onClick={hide}>
                {t('safecodes_hide')}
              </Button>
            )}
          </>
        )}
        <div class="actions start">
          {!noWords && (
            <Button icon="copy" onClick={() => void copy('safeCodeWords', code.id)}>
              {t('safecodes_copyWords')}
            </Button>
          )}
          <Button icon="copy" onClick={() => void copy('safeCodeDigits', code.id)}>
            {t('safecodes_copyDigits')}
          </Button>
        </div>
      </div>
    </Group>
  )
}

export function SafeCodePage(props: {
  id: string
  vault: Vault
  onBack: () => void
  onRoute: (route: Route) => void
}) {
  const { vault } = props
  const code = vault.safeCodes.find((candidate) => candidate.id === props.id)
  const say = useToast()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  if (code === undefined)
    return (
      <div class="screen">
        <PageHeader
          title={t('safecodes_title')}
          onBack={props.onBack}
          backLabel={t('popup_back')}
        />
        <div class="body">
          <Notice>{t('safecodes_gone')}</Notice>
        </div>
      </div>
    )

  const ref: ItemRef = { kind: 'safe-code', id: code.id }
  const remove = async () => {
    setBusy(true)
    try {
      await ask('deleteSafeCode', { id: code.id })
      await vault.reload()
      props.onBack()
    } catch (error) {
      say(errorMessage(error))
      setBusy(false)
      setAsking(false)
    }
  }

  return (
    <div class="screen">
      <PageHeader title={code.name} onBack={props.onBack} backLabel={t('popup_back')} />
      <div class="body tight items-page">
        <LiveCard code={code} locked={vault.settings.passwordReprompt === true} />
        <p class="strength-line">{t('safecodes_elsewhere')}</p>
        {code.note !== undefined && (
          <Section title={t('safecodes_note')}>
            <Group pad>
              <p class="note-text">{code.note}</p>
            </Group>
          </Section>
        )}
        <FieldsSection item={ref} fields={code.fields} secretsHidden={code.secretsHidden} />
        <LinksSection item={ref} onRoute={props.onRoute} readOnly />
        {code.tags.length > 0 && <p class="strength-line">{code.tags.join(' · ')}</p>}
        {code.rotatedAt !== undefined && (
          <p class="strength-line">{t('safecodes_rotatedOn', formatDate(code.rotatedAt))}</p>
        )}
        {/* A safe code in a space the account may only read can't be moved to the Trash */}
        {code.space?.canEdit !== false &&
          (asking ? (
            <DeleteQuestion
              title={t('safecodes_trashTitle')}
              body={t('items_deleteBody', code.name)}
              busy={busy}
              onCancel={() => setAsking(false)}
              onConfirm={() => void remove()}
            />
          ) : (
            <div class="actions start">
              <ChangeType kind="safe-code" id={code.id} text />
              <Button kind="danger" icon="trash" onClick={() => setAsking(true)}>
                {t('safecodes_trash')}
              </Button>
            </div>
          ))}
      </div>
    </div>
  )
}
