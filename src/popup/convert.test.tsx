// @vitest-environment jsdom
// "Change type" on an item's page: the menu of types, the new type's form filled from the item, the question for an original with no
// Trash, Undo, and the passwords and passphrases asked before anything of the item is shown.
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { NoteFull } from '../shared/api'
import type { ConvertDraft, ConvertTarget } from '../shared/convert-api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import { pagesUnder } from './convert/route'
import {
  background,
  button,
  change,
  click,
  input,
  installChrome,
  message,
  mount,
  note,
  settle,
  submit,
  text,
  unlockedHandlers,
  unmountAll,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const openPopup = () => mount(h(ToastProvider, null, h(App, null)))
const t = (name: string, ...subs: string[]) => message('en', name, subs)

const codes = 'aaaa-1111\nbbbb-2222'
const orbit = note({ id: 'n1', title: 'Orbit recovery codes' })
const full: NoteFull = { ...orbit, text: codes, attachments: [] }
const targets: ConvertTarget[] = [
  { kind: 'backupCodes', suggested: true },
  { kind: 'login', suggested: false },
  { kind: 'key', suggested: false },
]
const blank = { seen: 's1', notices: [], asks: false, fields: [], pinned: false, reprompt: false }
const toCodes: ConvertDraft = {
  ...blank,
  kind: 'backupCodes',
  backupCodes: { name: 'Orbit', text: codes },
}
const toKey: ConvertDraft = {
  ...blank,
  kind: 'key',
  key: {
    name: 'Server key',
    kind: 'ssh',
    algorithm: 'Ed25519',
    fingerprint: 'SHA256:abcdef',
    userIds: [],
    canBeSsh: false,
  },
}

beforeEach(() => {
  installChrome()
  background.reset()
})
afterEach(() => {
  unmountAll()
})

const open = async (extra: Parameters<typeof background.reset>[0] = {}) => {
  background.reset({
    ...unlockedHandlers({ codes: [], logins: [], notes: [orbit] }),
    revealNote: (() => full) as never,
    convertTargets: (() => targets) as never,
    convertDraft: (() => toCodes) as never,
    convertSave: (() => ({ ref: { kind: 'backup-codes', id: 'b1' }, undo: 'b1' })) as never,
    convertUndo: (() => undefined) as never,
    parseBackupCodes: ((args: { text: string }) => args.text.split('\n')) as never,
    ...extra,
  })
  const root = await openPopup()
  await click(button(root, 'Notes 1'))
  await click(button(root, 'Open Orbit recovery codes'))
  return root
}

const entries = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
]

/** Waits a little longer than the pause the pasted-codes preview makes before it asks: Save waits for it. */
const previewed = async () => {
  await new Promise((resolve) => setTimeout(resolve, 260))
  await settle()
}

const choose = async (root: HTMLElement, name: string) => {
  await click(button(root, t('convert_action')))
  await click(entries(root).find((entry) => entry.textContent?.startsWith(name)) ?? null)
}

const form = (root: HTMLElement) => root.querySelector('form.form')

describe('Change type', () => {
  it('lists the types, the suggested one first and marked', async () => {
    const root = await open()
    await click(button(root, t('convert_action')))
    expect(entries(root).map((entry) => entry.textContent)).toEqual([
      `${t('extras_kind_backup_codes')}${t('convert_suggested')}`,
      t('extras_kind_login'),
      t('extras_kind_key'),
    ])
  })

  it('is not there for an item that can become nothing, such as a read-only one', async () => {
    const root = await open({ convertTargets: (() => []) as never })
    expect(button(root, t('convert_action'))).toBeNull()
  })

  it('opens the form filled in, saves it, and takes it back with Undo', async () => {
    const root = await open()
    await choose(root, t('extras_kind_backup_codes'))
    expect(text(root)).toContain(t('convert_notice'))
    expect(input(root, t('tools_serviceName'))?.value).toBe('Orbit')
    await previewed()
    await submit(form(root))

    expect(background.of('convertSave')[0]?.args).toMatchObject({
      ref: { kind: 'note', id: 'n1' },
      to: 'backupCodes',
      seen: 's1',
      backupCodes: { name: 'Orbit', text: codes },
    })
    expect(text(root)).toContain(t('convert_done'))
    await click(button(root, t('tools_undo')))
    expect(background.of('convertUndo').map((call) => call.args)).toEqual([{ undo: 'b1' }])
  })

  it('draws the form again from the item as it is now, when it changed meanwhile', async () => {
    let drafts = 0
    let saves = 0
    const root = await open({
      convertDraft: (() => {
        drafts += 1
        const name = drafts === 1 ? 'Orbit' : 'Orbit Cloud'
        return { ...toCodes, seen: `s${drafts}`, backupCodes: { name, text: codes } }
      }) as never,
      convertSave: (() => {
        saves += 1
        if (saves === 1) throw new Error('stale')
        return { ref: { kind: 'backup-codes', id: 'b1' }, undo: 'b1' }
      }) as never,
    })
    await choose(root, t('extras_kind_backup_codes'))
    expect(text(root)).not.toContain(t('convert_changed'))
    await previewed()
    await submit(form(root))

    expect(text(root)).toContain(t('convert_changed'))
    expect(input(root, t('tools_serviceName'))?.value).toBe('Orbit Cloud')
    await previewed()
    await submit(form(root))
    expect(background.of('convertSave').map((call) => call.args)).toMatchObject([
      { seen: 's1', backupCodes: { name: 'Orbit' } },
      { seen: 's2', backupCodes: { name: 'Orbit Cloud' } },
    ])
    expect(text(root)).toContain(t('convert_done'))
  })

  it('changes nothing when the form is left', async () => {
    const root = await open()
    await choose(root, t('extras_kind_backup_codes'))
    await click(button(root, t('popup_cancel')))
    expect(background.of('convertSave')).toEqual([])
    expect(text(root)).toContain('Orbit recovery codes')
  })

  it('shows the key that was found, to be added as the import form adds one', async () => {
    const root = await open({ convertDraft: (() => toKey) as never })
    await choose(root, t('extras_kind_key'))
    expect(text(root)).toContain('SHA256:abcdef')
    await submit(root.querySelector('form.keys-form'))
    expect(background.of('convertSave')[0]?.args).toMatchObject({
      to: 'key',
      key: { name: 'Server key' },
    })
  })

  it('says the earlier versions stay only where the original can not be deleted', async () => {
    let asks = false
    const root = await open({
      convertDraft: (() => ({ ...toCodes, asks, notices: ['historyStays'] })) as never,
    })
    await choose(root, t('extras_kind_backup_codes'))
    expect(text(root)).toContain(t('convert_historyStays'))

    await click(button(root, t('popup_cancel')))
    asks = true
    await choose(root, t('extras_kind_backup_codes'))
    expect(text(root)).toContain(t('convert_noticeNoTrash'))
    expect(text(root)).not.toContain(t('convert_historyStays'))
  })

  it('asks what becomes of an original with no Trash', async () => {
    const root = await open({ convertDraft: (() => ({ ...toCodes, asks: true })) as never })
    await choose(root, t('extras_kind_backup_codes'))
    expect(text(root)).toContain(t('convert_noticeNoTrash'))

    await previewed()
    await submit(form(root))
    expect(text(root)).toContain(t('convert_deleteAsk'))
    await click(button(root, t('convert_keepBoth')))
    expect(background.of('convertSave')[0]?.args).toMatchObject({ old: 'keep' })
  })

  it('says so when the original could not be deleted and both are kept', async () => {
    const root = await open({
      convertDraft: (() => ({ ...toCodes, asks: true })) as never,
      convertSave: (() => ({
        ref: { kind: 'backup-codes', id: 'b1' },
        undo: 'b1',
        originalKept: true,
      })) as never,
    })
    await choose(root, t('extras_kind_backup_codes'))
    await previewed()
    await submit(form(root))
    await click(button(root, t('convert_deleteIt')))
    expect(text(root)).toContain(t('convert_originalKept'))
  })

  it('asks for the vault password of an item that wants it, and says it again to save', async () => {
    const root = await open({
      convertDraft: ((args: { password?: string }) => {
        if (args.password === undefined) throw new Error('repromptRequired')
        return toCodes
      }) as never,
    })
    await choose(root, t('extras_kind_backup_codes'))
    expect(input(root, t('tools_serviceName'))).toBeNull()

    await change(input(root, t('hardening_promptPasswordLabel')), 'correct horse')
    await submit(root.querySelector('.reprompt-overlay form'))
    await previewed()
    await submit(form(root))
    expect(background.of('convertSave')[0]?.args).toMatchObject({ password: 'correct horse' })
  })

  it('asks for the passphrase of an encrypted key', async () => {
    const root = await open({
      convertDraft: ((args: { passphrase?: string }) => {
        if (args.passphrase === undefined) throw new Error('keyPassphraseNeeded')
        return toKey
      }) as never,
    })
    await choose(root, t('extras_kind_key'))
    await change(input(root, t('keys_importPassphrase')), 'open sesame')
    await submit(root.querySelector('form'))
    expect(text(root)).toContain('SHA256:abcdef')
  })
})

describe('what a draft carries that the form has no box for', () => {
  const hidden = { name: 'Password', kind: 'hidden' as const, value: 'Hunter2-hunter2' }
  const values = () =>
    [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].map(
      (box) => ({ value: box.value, type: box.type }),
    )

  it('is shown with recovery codes, hidden values masked, and saved', async () => {
    const root = await open({
      convertDraft: (() => ({
        ...toCodes,
        fields: [hidden],
        backupCodes: { ...toCodes.backupCodes!, website: 'orbit.test' },
      })) as never,
    })
    await choose(root, t('extras_kind_backup_codes'))
    expect(values()).toContainEqual({ value: 'orbit.test', type: 'text' })
    expect(values()).toContainEqual({ value: 'Hunter2-hunter2', type: 'password' })
    await previewed()
    await submit(form(root))
    expect(background.of('convertSave')[0]?.args).toMatchObject({
      backupCodes: { fields: [hidden] },
    })
  })

  it('is shown with a one-time code, and saved', async () => {
    const found = { issuer: 'Orbit', account: 'sam', website: 'orbit.test', note: 'spare phone' }
    const root = await open({
      convertTargets: (() => [{ kind: 'code', suggested: true }]) as never,
      convertDraft: (() => ({ ...blank, kind: 'code', code: found, fields: [hidden] })) as never,
    })
    await choose(root, t('extras_kind_otp'))
    expect(text(root)).toContain('orbit.test')
    expect(values()).toContainEqual({ value: 'spare phone', type: 'textarea' })
    expect(values()).toContainEqual({ value: 'Hunter2-hunter2', type: 'password' })
    await click(button(root, t('popup_add')))
    expect(background.of('convertSave')[0]?.args).toMatchObject({
      code: { name: 'Orbit', note: 'spare phone', fields: [hidden] },
    })
  })

  it('is shown with a contact, a password among its fields masked', async () => {
    const root = await open({
      convertTargets: (() => [{ kind: 'contact', suggested: false }]) as never,
      convertDraft: (() => ({
        ...blank,
        kind: 'contact',
        contact: { name: 'Sam' },
        fields: [hidden],
      })) as never,
    })
    await choose(root, t('extras_kind_contact'))
    expect(values()).toContainEqual({ value: 'Hunter2-hunter2', type: 'password' })
  })

  it('offers a new login no code to link, so never the one being changed', async () => {
    const login = { name: 'Orbit', username: 'sam', password: 'p', websites: [], websiteRules: [] }
    const root = await open({
      convertDraft: (() => ({ ...blank, kind: 'login', login })) as never,
    })
    await choose(root, t('extras_kind_login'))
    expect(input(root, t('popup_fieldName'))?.value).toBe('Orbit')
    expect(input(root, t('popup_twoStepCode'))).toBeNull()
    expect(text(root)).not.toContain(t('extras_linksTitle'))
  })

  it('is shown with a key: its note, its expiry and its fields', async () => {
    const key = { ...toKey.key!, note: 'the laptop key', expiresOn: '2030-01-01' }
    const root = await open({
      convertDraft: (() => ({ ...toKey, fields: [hidden], key })) as never,
    })
    await choose(root, t('extras_kind_key'))
    expect(values()).toContainEqual({ value: 'the laptop key', type: 'textarea' })
    expect(values()).toContainEqual({ value: '2030-01-01', type: 'text' })
    expect(values()).toContainEqual({ value: 'Hunter2-hunter2', type: 'password' })
    await submit(root.querySelector('form.keys-form'))
    expect(background.of('convertSave')[0]?.args).toMatchObject({
      key: { note: 'the laptop key', fields: [hidden] },
    })
  })
})

describe('the pages under a change of type', () => {
  const home = { name: 'home' } as const

  it('lead back to the key or contact it started on', () => {
    expect(pagesUnder([home, { name: 'keys' }], { kind: 'contact', id: 'c1' })).toEqual([
      home,
      {
        name: 'keys',
        start: { name: 'contact', id: 'c1' },
        under: { name: 'list', tab: 'contacts' },
      },
    ])
  })

  it('are left as they are where they already lead there', () => {
    const onKey = [home, { name: 'keys', start: { name: 'key', id: 'k1' } } as const]
    expect(pagesUnder(onKey, { kind: 'key', id: 'k1' })).toEqual(onKey)
    const onNote = [home, { name: 'note', id: 'n1' } as const]
    expect(pagesUnder(onNote, { kind: 'note', id: 'n1' })).toEqual(onNote)
  })
})
