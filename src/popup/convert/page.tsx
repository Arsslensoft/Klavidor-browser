// The page of a change of type: the draft of the new item, asked for once (with the vault password for an item that wants it, and a
// key's passphrase when the key is encrypted), in that type's own add form. Saving adds the new item and moves the old one to the
// Trash, or deletes or keeps one that has no Trash, as the person says. Leaving the page changes nothing, and nothing of it is kept.
import { Fragment } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ItemRef } from '../../shared/api'
import type {
  ConvertDraft,
  Converted,
  ConvertKind,
  ConvertSaveRequest,
  OldChoice,
} from '../../shared/convert-api'
import { Button, Notice, PageHeader } from '../../shared/ui/components'
import { t } from '../../shared/ui/i18n'
import { AddCode } from '../add-code'
import { EditCard } from '../card-page'
import type { Vault } from '../data'
import { EditLogin } from '../edit'
import { EditIdentity } from '../identity-page'
import { Import } from '../keys/add-key'
import { PlainContact } from '../keys/contacts'
import '../keys/keys.css'
import { keysError, wordOf } from '../keys/data'
import { Passphrase } from '../keys/parts'
import { EditNote } from '../note-page'
import { repromptCancelled, withReprompt } from '../reprompt'
import { ask } from '../send'
import { AddBackupPage } from '../tools/backup-pages'
import { isStale } from '../tools/errors'
import type { ConvertForm } from './form'
import { convertLabels } from './labels'
import { convertKindName } from './nav'

const wantsPassphrase = (word: string): boolean =>
  word === 'keyPassphraseNeeded' || word === 'keyWrongPassphrase'

/** A failure as a form can say it: nothing left to read has no words of its own. */
function readable(failure: unknown): unknown {
  return wordOf(failure) === 'convertNothingFound' ? new Error(t('popup_errorFailed')) : failure
}

export function ConvertPage(props: {
  itemRef: ItemRef
  to: ConvertKind
  vault: Vault
  onBack: () => void
  /** The new item is saved. */
  onDone: (done: Converted) => void
}) {
  const { itemRef: ref, to, vault } = props
  const [draft, setDraft] = useState<ConvertDraft>()
  const [passphrase, setPassphrase] = useState('')
  const [needsPassphrase, setNeedsPassphrase] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  // The item changed under the form: the form is drawn again from a new draft, and says why
  const [round, setRound] = useState(0)
  // The question about an original with no Trash, while it is asked: what answers it
  const [question, setQuestion] = useState<(choice: OldChoice | undefined) => void>()
  // What opened the draft, which the save says again: the vault password of an item that asks for it, and a key's passphrase
  const password = useRef<string | undefined>(undefined)
  const typedPassphrase = useRef('')
  const open = useRef(true)

  const from = () => ({
    ref,
    to,
    labels: convertLabels(),
    ...(typedPassphrase.current === '' ? {} : { passphrase: typedPassphrase.current }),
  })

  const load = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const loaded = await withReprompt(async (typed) => {
        const given = typed ?? password.current
        try {
          const answer = await ask('convertDraft', {
            ...from(),
            ...(given === undefined ? {} : { password: given }),
          })
          password.current = given
          return answer
        } catch (failure) {
          // The password was right: the passphrase is what is missing, and the next try needs both
          if (wantsPassphrase(wordOf(failure))) password.current = given
          throw failure
        }
      }, 'show')
      if (!open.current) return
      if (loaded === repromptCancelled) {
        props.onBack()
        return
      }
      setNeedsPassphrase(false)
      setDraft(loaded)
    } catch (failure) {
      if (!open.current) return
      const word = wordOf(failure)
      if (wantsPassphrase(word)) setNeedsPassphrase(true)
      if (word !== 'keyPassphraseNeeded') setError(keysError(readable(failure)))
    }
    setBusy(false)
  }

  useEffect(() => {
    open.current = true
    void load()
    return () => {
      open.current = false
    }
  }, [])

  const save: ConvertForm['save'] = async (kind, input) => {
    let old: OldChoice | undefined
    if (draft?.asks === true) {
      old = await new Promise<OldChoice | undefined>((resolve) => setQuestion(() => resolve))
      setQuestion(undefined)
      if (old === undefined) return
    }
    let done: Converted | typeof repromptCancelled
    try {
      done = await withReprompt((typed) => {
        const given = typed ?? password.current
        return ask('convertSave', {
          ...from(),
          seen: draft!.seen,
          [kind]: input,
          ...(old === undefined ? {} : { old }),
          ...(given === undefined ? {} : { password: given }),
        } as ConvertSaveRequest)
      }, 'show')
    } catch (failure) {
      if (!isStale(failure)) throw readable(failure)
      // Nothing of the old form is kept: what it held is no longer what the item holds
      setDraft(undefined)
      setRound((before) => before + 1)
      void load()
      return
    }
    if (done !== repromptCancelled) props.onDone(done)
  }

  const form: ConvertForm | undefined =
    draft === undefined ? undefined : { draft, save, changed: round > 0 }

  const shown = () => {
    if (form === undefined) return null
    const common = { vault, onBack: props.onBack, convert: form }
    const unused = () => undefined
    switch (form.draft.kind) {
      case 'login':
        return <EditLogin id={null} {...common} onSaved={unused} />
      case 'note':
        return <EditNote id={null} {...common} onSaved={unused} />
      case 'card':
        return <EditCard id={null} {...common} onSaved={unused} />
      case 'identity':
        return <EditIdentity id={null} {...common} onSaved={unused} />
      case 'code':
        return <AddCode {...common} tab={undefined} />
      case 'backupCodes':
        return <AddBackupPage {...common} onDone={unused} />
      case 'contact':
        return <PlainContact onBack={props.onBack} convert={form} />
      case 'key':
        return (
          <div class="screen">
            <PageHeader
              title={t('keys_addKey')}
              onBack={props.onBack}
              backLabel={t('popup_back')}
            />
            <div class="body">
              <Import convert={form} />
            </div>
          </div>
        )
      default:
        return null
    }
  }

  if (form === undefined) {
    return (
      <div class="screen">
        <PageHeader title={convertKindName(to)} onBack={props.onBack} backLabel={t('popup_back')} />
        <form
          class="body stack-12"
          onSubmit={(event) => {
            event.preventDefault()
            typedPassphrase.current = passphrase
            void load()
          }}
        >
          {error !== undefined && <Notice kind="error">{error}</Notice>}
          {needsPassphrase ? (
            <>
              <Passphrase
                label={t('keys_importPassphrase')}
                hint={t('keys_importPassphraseBody')}
                value={passphrase}
                onInput={setPassphrase}
                autofocus
              />
              <div class="actions">
                <Button kind="primary" type="submit" busy={busy} disabled={passphrase === ''}>
                  {t('keys_importOpen')}
                </Button>
              </div>
            </>
          ) : (
            error === undefined && (
              <p class="muted" role="status">
                {t('popup_loading')}
              </p>
            )
          )}
        </form>
      </div>
    )
  }

  return (
    <>
      <Fragment key={round}>{shown()}</Fragment>
      {question !== undefined && <OldQuestion onAnswer={question} />}
    </>
  )
}

/** "Delete the original for good?", over the form, with the choice that loses nothing focused. */
function OldQuestion(props: { onAnswer: (choice: OldChoice | undefined) => void }) {
  const keep = useRef<HTMLDivElement>(null)
  useEffect(() => {
    keep.current?.querySelector<HTMLButtonElement>('[data-choice="keep"]')?.focus()
  }, [])
  return (
    <div class="fill-confirm reprompt-overlay">
      <div
        ref={keep}
        class="confirm danger"
        role="alertdialog"
        aria-label={t('convert_deleteAsk')}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            props.onAnswer(undefined)
          }
        }}
      >
        <p class="title">{t('convert_deleteAsk')}</p>
        <div class="actions">
          <button
            type="button"
            class="btn secondary"
            data-choice="cancel"
            onClick={() => props.onAnswer(undefined)}
          >
            <span>{t('popup_cancel')}</span>
          </button>
          <Button kind="danger" onClick={() => props.onAnswer('delete')}>
            {t('convert_deleteIt')}
          </Button>
          <button
            type="button"
            class="btn secondary"
            data-choice="keep"
            onClick={() => props.onAnswer('keep')}
          >
            <span>{t('convert_keepBoth')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
