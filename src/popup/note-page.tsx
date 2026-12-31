// A note's page, and the page that adds or edits one (mobile/lib/features/notes): its title and text, copying the text through the
// clipboard that clears itself, and the files it holds: listed always, and, with Klavidor Server sync, downloaded, removed and added
// (the files tab holds the file picker).
import { useState } from 'preact/hooks'
import type { AttachmentView, NoteFull } from '../shared/api'
import {
  Button,
  Confirm,
  Group,
  LinkButton,
  Notice,
  PageHeader,
  Section,
  Switch,
  TextField,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { sendProblemText } from '../shared/sends-text'
import { errorMessage, t, tCount } from '../shared/ui/i18n'
import { useCopy } from './copy'
import type { Vault } from './data'
import {
  fileDetail,
  fileError,
  fileReady,
  fileUploaded,
  canPreview,
  fileSyncOf,
  filesWritable,
  noteFileLimit,
  openFilesTab,
  openPreview,
  useDownload,
} from './file-actions'
import './files.css'
import { allTags } from './format'
import {
  FieldsEditor,
  FieldsSection,
  LinkPicker,
  LinksSection,
  useItemExtras,
  type ExtrasDraft,
} from './item-extras'
import { HistorySection } from './item-history'
import { DeleteQuestion, ItemBar } from './items-ui'
import { ConvertNotices, type ConvertForm } from './convert/form'
import { ItemRepromptToggle, repromptCancelled, withReprompt } from './reprompt'
import type { Route } from './route'
import { ask } from './send'
import { openSendsTab } from './sends'
import { useSyncStatus } from './sync-state'
import { TagEditor } from './tools/tag-editor'
import { useDraft } from './use-draft'

/** The most characters a note holds (the app's limit). */
export const noteTextLimit = 10_000

function Gone(props: { onBack: () => void }) {
  return (
    <div class="screen">
      <PageHeader title={t('items_notes')} onBack={props.onBack} backLabel={t('popup_back')} />
      <div class="body">
        <Notice>{t('items_noteGone')}</Notice>
      </div>
    </div>
  )
}

export function NotePage(props: {
  id: string
  vault: Vault
  onBack: () => void
  onRoute: (route: Route) => void
}) {
  const { vault } = props
  const note = vault.notes.find((candidate) => candidate.id === props.id)
  const [revealed, setRevealed] = useState<NoteFull | undefined>()
  const [lockedNote, setLockedNote] = useState(false)
  const full = useLoad(async () => {
    setLockedNote(false)
    setRevealed(undefined)
    try {
      return await ask('revealNote', { id: props.id })
    } catch (error) {
      if (error instanceof Error && error.message === 'repromptRequired') {
        setLockedNote(true)
        return undefined
      }
      throw error
    }
  }, [props.id, note?.changedAt])
  const copy = useCopy()
  const say = useToast()
  const [sync] = useSyncStatus()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const { busy: downloading, failed, download } = useDownload({ kind: 'note', id: props.id })
  const [removing, setRemoving] = useState<AttachmentView | undefined>()
  const [removeBusy, setRemoveBusy] = useState(false)
  if (note === undefined) return <Gone onBack={props.onBack} />

  const unlockNote = async () => {
    try {
      const opened = await withReprompt(
        (password) =>
          ask('revealNote', {
            id: note.id,
            ...(password === undefined ? {} : { password }),
          }),
        'show',
      )
      if (opened !== repromptCancelled) {
        setRevealed(opened)
        setLockedNote(false)
      }
    } catch (error) {
      say(errorMessage(error))
    }
  }

  const remove = async () => {
    setBusy(true)
    try {
      await ask('deleteNote', { id: note.id })
      await vault.reload()
      props.onBack()
    } catch (error) {
      say(errorMessage(error))
      setBusy(false)
      setAsking(false)
    }
  }
  const text: NoteFull | undefined = revealed ?? full.value
  const ref = { kind: 'note' as const, id: note.id }
  // Files are kept wherever the vault syncs (or nowhere), and are added or removed in a space the account may write to
  const fileSync = sync === undefined ? undefined : fileSyncOf(sync)
  const canDownload = filesWritable(fileSync)
  const canChange = canDownload && note.space?.canEdit !== false
  const removeFile = async (file: AttachmentView) => {
    setRemoveBusy(true)
    try {
      const done = await withReprompt(
        (password) =>
          ask('removeAttachment', {
            noteId: note.id,
            attachmentId: file.id,
            ...(password === undefined ? {} : { password }),
          }),
        'show',
      )
      if (done !== repromptCancelled) {
        await full.reload()
        await vault.reload()
      }
    } catch (error) {
      say(fileError(error))
    } finally {
      setRemoveBusy(false)
      setRemoving(undefined)
    }
  }
  // Sends are Klavidor Server's: the button is there only where the vault syncs with it
  const canSend = sync !== undefined && sync !== null && sync.place === 'kemlock'
  // The background reads the note and keeps its text for the Sends tab; the tab is opened with a token, never with the text
  const send = async () => {
    try {
      const made = await withReprompt(
        (password) =>
          ask('sendFromNote', {
            id: note.id,
            ...(password === undefined ? {} : { password }),
          }),
        'send',
      )
      if (made === repromptCancelled) return
      if (!made.ok) {
        say(sendProblemText(made))
        return
      }
      openSendsTab('new', made.value.token)
    } catch (error) {
      say(errorMessage(error))
    }
  }
  return (
    <div class="screen">
      <ItemBar
        name={note.title}
        onBack={props.onBack}
        onEdit={() => props.onRoute({ name: 'noteEdit', id: note.id })}
        onDelete={() => setAsking(true)}
        deleteLabel={t('items_deleteNote')}
        readOnly={note.space?.canEdit === false}
        itemRef={{ kind: 'note', id: note.id }}
      />
      {/* A read-only item never asks, because the core would refuse the delete */}
      {asking && note.space?.canEdit !== false && (
        <DeleteQuestion
          title={t('items_deleteNoteTitle')}
          body={t('items_deleteBody', note.title)}
          busy={busy}
          onCancel={() => setAsking(false)}
          onConfirm={() => void remove()}
        />
      )}
      <div class="body tight items-page">
        {full.error !== undefined && <Notice kind="error">{full.error}</Notice>}
        {lockedNote && text === undefined && (
          <Group pad>
            <p class="muted">{t('hardening_noteLocked')}</p>
            <div class="actions start">
              <Button kind="primary" icon="eye" onClick={() => void unlockNote()}>
                {t('hardening_noteShow')}
              </Button>
            </div>
          </Group>
        )}
        {text !== undefined && (
          <>
            <Group>
              <p class="note-text">{text.text === '' ? t('items_noText') : text.text}</p>
            </Group>
            {text.text !== '' && (
              <div class="actions start">
                <Button icon="copy" onClick={() => void copy('noteText', note.id)}>
                  {t('items_copyText')}
                </Button>
                {canSend && (
                  <Button icon="link" onClick={() => void send()}>
                    {t('sends_sendNote')}
                  </Button>
                )}
              </div>
            )}
            {(text.attachments.length > 0 || canChange) && (
              <Section title={t('items_filesTitle', text.attachments.length)}>
                {removing !== undefined && (
                  <div class="login-confirm">
                    <Confirm
                      title={t('files_removeTitle')}
                      body={t('files_removeBody', removing.name)}
                      confirmLabel={t('files_remove')}
                      cancelLabel={t('popup_cancel')}
                      danger
                      busy={removeBusy}
                      onCancel={() => setRemoving(undefined)}
                      onConfirm={() => void removeFile(removing)}
                    />
                  </div>
                )}
                {text.attachments.length > 0 && (
                  <Group>
                    {text.attachments.map((file) => (
                      <div key={file.id} class="note-file">
                        <span class="grow lines">
                          <span class="ellipsis">{file.name}</span>
                          <span class="label ellipsis">
                            {[
                              fileDetail(file),
                              fileUploaded(fileSync, file.onServer) ? '' : t('files_notUploaded'),
                            ]
                              .filter((part) => part !== '')
                              .join(' · ')}
                          </span>
                        </span>
                        {canDownload && (
                          <span class="note-file-actions">
                            {canPreview(file) && (
                              <LinkButton
                                label={t('files_previewNamed', file.name)}
                                disabled={!fileReady(fileSync)}
                                onClick={() =>
                                  openPreview({ kind: 'note', id: note.id, attachmentId: file.id })
                                }
                              >
                                {t('files_preview')}
                              </LinkButton>
                            )}
                            <LinkButton
                              label={t('files_downloadNamed', file.name)}
                              disabled={!fileReady(fileSync) || downloading !== undefined}
                              onClick={() => void download(file.id, file.name)}
                            >
                              {downloading === file.id ? t('files_preparing') : t('files_download')}
                            </LinkButton>
                            {canChange && (
                              <LinkButton
                                quiet
                                label={t('files_removeNamed', file.name)}
                                onClick={() => setRemoving(file)}
                              >
                                {t('files_remove')}
                              </LinkButton>
                            )}
                          </span>
                        )}
                      </div>
                    ))}
                  </Group>
                )}
                {failed !== undefined && <Notice kind="error">{failed}</Notice>}
                {fileSync === 'readOnly' && text.attachments.length > 0 && (
                  <p class="strength-line">{t('files_needSync')}</p>
                )}
                {canChange && text.attachments.length < noteFileLimit && (
                  <div class="files-add">
                    <Button icon="plus" onClick={() => openFilesTab(`attach/${note.id}`)}>
                      {t('files_addFiles')}
                    </Button>
                  </div>
                )}
              </Section>
            )}
          </>
        )}
        {/* Tags are changed in place; a note in a space the account may only read shows them */}
        {note.space?.canEdit === false ? (
          note.tags.length > 0 && <p class="strength-line">{note.tags.join(' · ')}</p>
        ) : (
          <Section title={t('tools_tags')}>
            <Group pad>
              <TagEditor
                kind="note"
                id={note.id}
                tags={note.tags}
                suggestions={allTags(
                  vault.codes,
                  vault.logins,
                  vault.notes,
                  vault.cards,
                  vault.identities,
                )}
                onChange={() => void vault.reload()}
              />
            </Group>
          </Section>
        )}
        <FieldsSection item={ref} fields={note.fields} />
        {note.space?.canEdit !== false && (
          <ItemRepromptToggle
            item={ref}
            reprompt={note.reprompt === true}
            onChanged={() => vault.reload()}
          />
        )}
        <LinksSection
          item={ref}
          onRoute={props.onRoute}
          onChanged={() => void vault.reload()}
          readOnly={note.space?.canEdit === false}
        />
        <HistorySection
          item={ref}
          onChanged={() => void vault.reload()}
          readOnly={note.space?.canEdit === false}
        />
      </div>
    </div>
  )
}

export function EditNote(props: {
  /** The note to change, or null for a new one. */
  id: string | null
  vault: Vault
  onBack: () => void
  onSaved: (id: string) => void
  /** What was typed before the popup closed on this form. */
  restore?: Record<string, unknown>
  /** A new note filled from an item of another type, which takes its place. */
  convert?: ConvertForm
}) {
  const { vault, convert } = props
  const drafted = convert?.draft.note
  const [kept] = useState(
    () =>
      (convert === undefined ? (props.restore ?? {}) : { fields: convert.draft.fields }) as {
        title?: string
        text?: string
        pinned?: boolean
        reprompt?: boolean
      } & ExtrasDraft,
  )
  const note = props.id === null ? undefined : vault.notes.find((item) => item.id === props.id)
  const full = useLoad<NoteFull | undefined>(async () => {
    if (props.id === null) return undefined
    const id = props.id
    const loaded = await withReprompt(
      (password) => ask('revealNote', { id, ...(password === undefined ? {} : { password }) }),
      'show',
    )
    if (loaded === repromptCancelled) {
      props.onBack()
      return undefined
    }
    return loaded
  }, [props.id])
  // The note as the form started from it: a sync may change `note` while the form is open
  const [opened] = useState(() => note)
  const [title, setTitle] = useState(kept.title)
  const [text, setText] = useState(kept.text)
  const [pinned, setPinned] = useState(kept.pinned)
  const [reprompt, setReprompt] = useState(kept.reprompt)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const extras = useItemExtras(
    'note',
    props.id === null ? null : { kind: 'note', id: props.id },
    note?.fields,
    kept,
  )
  // A change of type is not kept across the popup closing: leaving the form changes nothing
  const endDraft = useDraft(
    'note',
    props.id,
    convert === undefined
      ? {
          ...(title === undefined ? {} : { title }),
          ...(text === undefined ? {} : { text }),
          ...(pinned === undefined ? {} : { pinned }),
          ...(reprompt === undefined ? {} : { reprompt }),
          ...extras.changes,
        }
      : {},
  )
  const cancel = () => {
    endDraft()
    props.onBack()
  }

  if (props.id !== null && note === undefined) return <Gone onBack={props.onBack} />
  // An existing note saves only once its text is read: saving the empty box would erase it
  const loaded = props.id === null || full.value !== undefined
  const shownTitle = title ?? drafted?.title ?? note?.title ?? ''
  const shownText = text ?? drafted?.text ?? full.value?.text ?? ''
  const shownPin = pinned ?? convert?.draft.pinned ?? note?.pinned ?? false
  const shownReprompt = reprompt ?? convert?.draft.reprompt ?? note?.reprompt === true
  // What an item of another type holds may be longer than a note takes when typed: it is kept, never cut
  const limit = Math.max(noteTextLimit, drafted?.text.length ?? 0)
  const over = shownText.length - limit

  const save = async () => {
    if (shownTitle.trim() === '') {
      setError(t('items_noteNeedsTitle'))
      return
    }
    if (over > 0) {
      setError(tCount('items_noteTooLong', over))
      return
    }
    if (extras.problem !== undefined) {
      setError(extras.problem)
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const input = {
        title: shownTitle.trim(),
        text: shownText,
        pinned: shownPin,
        ...(shownReprompt !== (opened?.reprompt === true) || shownReprompt || convert !== undefined
          ? { reprompt: shownReprompt }
          : {}),
      }
      if (convert !== undefined) {
        await convert.save('note', { ...input, ...extras.members() })
        setBusy(false)
        return
      }
      // What was not typed here is not written over what the note holds by now
      const base =
        opened === undefined
          ? undefined
          : {
              title: title === undefined ? input.title : opened.title.trim(),
              text: full.value?.text ?? '',
              pinned: pinned === undefined ? input.pinned : (opened.pinned ?? false),
            }
      const saved = await withReprompt(
        (password) =>
          ask('saveNote', {
            id: props.id,
            input: { ...input, ...(base === undefined ? {} : { base }), ...extras.members() },
            ...(password === undefined ? {} : { password }),
          }),
        'setting',
      )
      if (saved === repromptCancelled) {
        setBusy(false)
        return
      }
      endDraft()
      await vault.reload()
      props.onSaved(saved.id)
    } catch (failure) {
      if (failure instanceof Error && failure.message === 'notStored') endDraft()
      setError(errorMessage(failure))
      setBusy(false)
    }
  }

  return (
    <div class="screen">
      <PageHeader
        title={props.id === null ? t('items_newNote') : t('items_editNote')}
        onBack={cancel}
        backLabel={t('popup_back')}
      />
      <form
        class="form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div class="body form-body">
          {convert !== undefined && <ConvertNotices convert={convert} />}
          {(error ?? full.error) !== undefined && (
            <Notice kind="error">{error ?? full.error}</Notice>
          )}
          <TextField label={t('items_fieldTitle')} value={shownTitle} onInput={setTitle} />
          <TextField
            label={t('items_fieldText')}
            value={shownText}
            multiline
            readOnly={!loaded}
            onInput={setText}
          />
          <p class={over > 0 ? 'char-count over' : 'char-count'} aria-live="polite">
            {over > 0
              ? tCount('items_noteTooLong', over)
              : `${shownText.length} / ${limit}`}
          </p>
          <Group>
            <Switch checked={shownPin} label={t('items_pin')} onChange={setPinned} />
            <Switch
              checked={shownReprompt}
              label={t('hardening_itemReprompt')}
              detail={t('hardening_itemRepromptDetail')}
              onChange={setReprompt}
            />
          </Group>
          <FieldsEditor {...extras.fieldsProps} />
          {/* A change of type keeps the links of the item it takes the place of */}
          {convert === undefined && <LinkPicker {...extras.linkProps} />}
        </div>
        <div class="foot-bar">
          <Button tall onClick={cancel}>
            {t('popup_cancel')}
          </Button>
          <Button
            kind="primary"
            tall
            type="submit"
            busy={busy}
            disabled={!loaded || extras.loading}
          >
            {t('popup_save')}
          </Button>
        </div>
      </form>
    </div>
  )
}
