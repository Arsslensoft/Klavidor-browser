// A change of type through the background: who may ask, the vault password an item wants before its secrets go to a form or into
// another item, and the save and its Undo.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginView, NoteView } from '../shared/api'
import type { ConvertDraft, Converted } from '../shared/convert-api'
import { harness, popup, setup, useClock, type Harness } from './test/harness'

const refused = { ok: false, error: 'repromptRequired' }
const labels = {}
const codes = 'aaaa-1111\nbbbb-2222'

const unlockTab = {
  id: 'klavidorid',
  url: 'chrome-extension://klavidorid/src/unlock/index.html',
  origin: 'chrome-extension://klavidorid',
}

let h: Harness

beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  h.done()
})

const notes = () => h.ok<NoteView[]>({ kind: 'notes' })

async function addNote(): Promise<{ kind: 'note'; id: string }> {
  const input = { title: 'Orbit recovery codes', text: codes }
  const saved = await h.ok<NoteView>({ kind: 'saveNote', id: null, input })
  return { kind: 'note', id: saved.id }
}

const backupCodes = { name: 'Orbit', text: codes }

describe('a change of type', () => {
  it('is for the popup only', async () => {
    const ref = await addNote()
    for (const message of [
      { kind: 'convertTargets', ref } as const,
      { kind: 'convertDraft', ref, to: 'backupCodes', labels } as const,
      { kind: 'convertSave', ref, to: 'backupCodes', labels, seen: 'x', backupCodes } as const,
      { kind: 'convertUndo', undo: 'x' } as const,
    ]) {
      for (const sender of [unlockTab, setup])
        expect(await h.send(message, sender), message.kind).toEqual({
          ok: false,
          error: 'refused',
        })
    }
    expect(h.core.calls).not.toContain('convertDraft')
    expect(h.core.calls).not.toContain('convertSave')
  })

  it('saves the new item, moves the old one to the Trash, and takes it back', async () => {
    const ref = await addNote()
    const draft = await h.ok<ConvertDraft>({
      kind: 'convertDraft',
      ref,
      to: 'backupCodes',
      labels,
    })
    expect(draft.backupCodes).toEqual({ name: 'Orbit', text: codes })
    expect((await notes()).map((note) => note.id)).toContain(ref.id)

    const { seen } = draft
    const done = await h.ok<Converted>(
      { kind: 'convertSave', ref, to: 'backupCodes', labels, seen, backupCodes },
      popup,
    )
    expect(done.ref.kind).toBe('backup-codes')
    expect((await notes()).map((note) => note.id)).not.toContain(ref.id)

    await h.ok({ kind: 'convertUndo', undo: done.undo })
    expect((await notes()).map((note) => note.id)).toContain(ref.id)
  })

  it('refuses a save without the input of its type', async () => {
    const ref = await addNote()
    const save = { kind: 'convertSave', ref, to: 'backupCodes', labels, seen: 'x' } as const
    expect(await h.send(save)).toEqual({ ok: false, error: 'refused' })
    expect(h.core.calls).not.toContain('convertSave')
  })

  it('asks for the vault password before an item that wants it shows or moves its secrets', async () => {
    const login = (await h.ok<LoginView[]>({ kind: 'logins' }))[0]!
    const ref = { kind: 'login', id: login.id } as const
    await h.ok({ kind: 'setReprompt', ref, reprompt: true })
    const draft = { kind: 'convertDraft', ref, to: 'note', labels } as const
    const save = {
      kind: 'convertSave',
      ref,
      to: 'note',
      labels,
      seen: 'x',
      note: { title: login.name, text: 'x' },
    } as const

    for (const message of [draft, save]) {
      expect(await h.send(message), message.kind).toEqual(refused)
      expect(await h.send({ ...message, password: 'wrong' }), message.kind).toEqual({
        ok: false,
        error: 'wrongPassword',
      })
    }
    expect(h.core.calls).not.toContain('convertDraft')
    expect(h.core.calls).not.toContain('convertSave')

    const { seen } = await h.ok<ConvertDraft>({ ...draft, password: 'correct horse' })
    await h.ok({ ...save, seen, password: 'correct horse' })
  })

  it('asks for it too when the whole vault asks', async () => {
    const ref = await addNote()
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })
    expect(await h.send({ kind: 'convertDraft', ref, to: 'backupCodes', labels })).toEqual(refused)
  })
})
