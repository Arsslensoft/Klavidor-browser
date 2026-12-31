// The fake core's change of type (src/shared/convert-api.ts): enough of core/lib/src/vault_convert.dart for the pages and the guards
// to be tried. It turns a note into recovery codes or a login and a login into a note, by far simpler readings than the core's.
import type { ItemRef, LoginInput, NoteInput } from '../../shared/api'
import type {
  ConvertBackupInput,
  ConvertDraft,
  Converted,
  ConvertFrom,
  ConvertSave,
  ConvertTarget,
} from '../../shared/convert-api'

export interface ConvertHost {
  fail(word: string): Error
  note(id: string): { title: string; text: string; pinned: boolean; reprompt?: boolean } | undefined
  login(id: string): { name: string; username: string; password: string } | undefined
  addBackup(input: ConvertBackupInput): ItemRef
  addLogin(input: LoginInput): Promise<ItemRef>
  addNote(input: NoteInput): Promise<ItemRef>
  /** Moves the old item to the Trash. */
  trash(ref: ItemRef): Promise<void>
  /** Takes the new item away and brings the old one back. */
  takeBack(made: ItemRef, source: ItemRef): void
}

const codeLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[A-Za-z0-9]{3,}(-[A-Za-z0-9]{3,})+$/.test(line))

/** The value of a `label: value` line. */
const valueOf = (text: string, label: string): string =>
  new RegExp(`^${label}\\s*:\\s*(.+)$`, 'im').exec(text)?.[1]?.trim() ?? ''

/** The core's `seen` is a short hash of the item: this changes when the item does, and is as short. */
function digest(text: string): string {
  let hash = 0
  for (const char of text) hash = (Math.imul(hash, 31) + (char.codePointAt(0) ?? 0)) | 0
  return (hash >>> 0).toString(16)
}

export class FakeConvert {
  private last: { made: ItemRef; source: ItemRef } | undefined

  constructor(private readonly host: ConvertHost) {}

  targets(ref: ItemRef): ConvertTarget[] {
    if (ref.kind === 'login')
      return this.host.login(ref.id) === undefined ? [] : [{ kind: 'note', suggested: false }]
    const note = ref.kind === 'note' ? this.host.note(ref.id) : undefined
    if (note === undefined) return []
    const targets: ConvertTarget[] = [
      { kind: 'backupCodes', suggested: codeLines(note.text).length >= 2 },
      { kind: 'login', suggested: valueOf(note.text, 'password') !== '' },
    ]
    return targets.sort((a, b) => Number(b.suggested) - Number(a.suggested))
  }

  draft({ ref, to }: ConvertFrom): ConvertDraft {
    if (!this.targets(ref).some((target) => target.kind === to)) throw this.host.fail('invalid')
    const draft = {
      kind: to,
      seen: digest(JSON.stringify(this.host.note(ref.id) ?? this.host.login(ref.id))),
      notices: [],
      asks: false,
      fields: [],
      pinned: false,
      reprompt: false,
    }
    if (to === 'note') {
      const login = this.host.login(ref.id)!
      const text = `${login.username}\n${login.password}`
      return { ...draft, note: { title: login.name, text } }
    }
    const note = this.host.note(ref.id)!
    const marks = { pinned: note.pinned, reprompt: note.reprompt === true }
    if (to === 'backupCodes') {
      const name = note.title.replace(/recovery codes/i, '').trim()
      const text = codeLines(note.text).join('\n')
      return { ...draft, ...marks, backupCodes: { name, text } }
    }
    return {
      ...draft,
      ...marks,
      login: {
        name: note.title,
        username: valueOf(note.text, 'username'),
        password: valueOf(note.text, 'password'),
        websites: [],
        websiteRules: [],
      },
    }
  }

  async save(args: ConvertSave): Promise<Converted> {
    const { ref, to, input } = args
    if (args.seen !== this.draft(args).seen) throw this.host.fail('stale')
    const made =
      to === 'note'
        ? await this.host.addNote(input as NoteInput)
        : to === 'login'
          ? await this.host.addLogin(input as LoginInput)
          : this.host.addBackup(input as ConvertBackupInput)
    await this.host.trash(ref)
    this.last = { made, source: ref }
    return { ref: made, undo: made.id }
  }

  undo(token: string): void {
    if (this.last === undefined || this.last.made.id !== token) throw this.host.fail('notFound')
    this.host.takeBack(this.last.made, this.last.source)
    this.last = undefined
  }
}
