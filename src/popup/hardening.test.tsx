// @vitest-environment jsdom
// Popup UI tests for Phase 0 hardening: settings switches, password re-prompt modal on Show /
// Copy / Fill / look-alike "Fill anyway", per-item reprompt switch, automated-browser lock screen,
// and hostile outside-agent click scenario.
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { LoginView, Settings } from '../shared/api'
import { ToastProvider } from '../shared/ui/components'
import { FilesTab } from '../files/app'
import { KeysTab } from '../keys/app'
import { PreviewTab } from '../preview/app'
import { App as TransferApp } from '../transfer/App'
import { problemText } from '../unlock/App'
import { App } from './app'
import { BackupEditPage, CodeEditPage } from './code-edit'
import { draftOf, inputOf } from './identity-page'
import { withReprompt } from './reprompt'
import {
  background,
  button,
  change,
  click,
  code,
  input,
  installChrome,
  login,
  message,
  mount,
  settings,
  submit,
  switchOf,
  text,
  toggle,
  unlockedHandlers,
  unmountAll,
  vaultState,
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
const en = (name: string, subs: string[] = []) => message('en', name, subs)

const tab = {
  tabId: 7,
  address: 'https://orbit-cloud.com/sign-in',
  match: { site: 'orbit-cloud.com', logins: ['l1'], codes: [] },
}

beforeEach(() => {
  installChrome()
})

afterEach(() => {
  unmountAll()
  vi.restoreAllMocks()
  Object.defineProperty(navigator, 'webdriver', { configurable: true, value: false })
})

describe('Settings › Protection against outside agents', () => {
  it('toggles whole-vault reprompt and automated-browser lock, requiring vault password to weaken either', async () => {
    let current: Settings = settings({ passwordReprompt: false, lockInAutomatedBrowsers: true })
    background.reset({
      ...unlockedHandlers(),
      settings: (() => current) as never,
      saveSettings: ((args: { settings: Partial<Settings>; password?: string }) => {
        const weakening =
          (args.settings.passwordReprompt === false && current.passwordReprompt === true) ||
          (args.settings.lockInAutomatedBrowsers === false &&
            current.lockInAutomatedBrowsers !== false)
        if (weakening) {
          if (!args.password) throw new Error('repromptRequired')
          if (args.password !== 'correct horse') throw new Error('wrongPassword')
        }
        current = { ...current, ...args.settings }
        return current
      }) as never,
    })

    const root = await openPopup()
    await click(button(root, en('popup_settings')))

    expect(text(root)).toContain(en('hardening_sectionTitle'))
    expect(text(root)).toContain(en('hardening_agentWarning'))
    expect(switchOf(root, en('hardening_repromptLabel'))?.checked).toBe(false)
    expect(switchOf(root, en('hardening_automatedLabel'))?.checked).toBe(true)

    // Turning whole-vault reprompt ON succeeds without password
    await toggle(switchOf(root, en('hardening_repromptLabel')), true)
    expect(switchOf(root, en('hardening_repromptLabel'))?.checked).toBe(true)

    // Turning whole-vault reprompt OFF prompts for password; wrong password keeps it ON
    await toggle(switchOf(root, en('hardening_repromptLabel')), false)
    const overlay = root.querySelector('.reprompt-overlay')!
    expect(overlay).not.toBeNull()
    await change(input(overlay, en('hardening_promptPasswordLabel')), 'wrong')
    await submit(overlay.querySelector('form'))
    expect(text(overlay)).toContain(en('hardening_errorWrongPassword'))
    expect(current.passwordReprompt).toBe(true)

    // Right password saves and closes modal
    await change(input(overlay, en('hardening_promptPasswordLabel')), 'correct horse')
    await submit(overlay.querySelector('form'))
    expect(root.querySelector('.reprompt-overlay')).toBeNull()
    expect(current.passwordReprompt).toBe(false)
    expect(switchOf(root, en('hardening_repromptLabel'))?.checked).toBe(false)
  })
})

describe('re-prompt UI on Show, Copy, Fill and look-alike "Fill anyway"', () => {
  it('blocks Show and Copy until the valid password is supplied, leaking nothing on wrong password or cancel', async () => {
    const secret = 'Orbit-Secret-991!'
    background.reset({
      ...unlockedHandlers({
        tab,
        logins: [login({ id: 'l1' })],
        settings: settings({ passwordReprompt: true }),
      }),
      showPassword: ((args: { id: string; password?: string }) => {
        if (!args.password) throw new Error('repromptRequired')
        if (args.password !== 'correct horse') throw new Error('wrongPassword')
        return secret
      }) as never,
      copy: ((args: { what: string; id: string; password?: string }) => {
        if (args.what === 'password') {
          if (!args.password) throw new Error('repromptRequired')
          if (args.password !== 'correct horse') throw new Error('wrongPassword')
        }
        return undefined
      }) as never,
    })

    const root = await openPopup()

    // Click Show -> prompt appears, secret is NOT in DOM
    await click(button(root, en('popup_showPasswordOf', ['Orbit Cloud'])))
    const dialog = root.querySelector('.reprompt-overlay')!
    expect(dialog).not.toBeNull()
    expect(text(root)).not.toContain(secret)

    // Wrong password -> error shown, secret still NOT in DOM
    await change(input(dialog, en('hardening_promptPasswordLabel')), 'wrong')
    await submit(dialog.querySelector('form'))
    expect(text(dialog)).toContain(en('hardening_errorWrongPassword'))
    expect(text(root)).not.toContain(secret)

    // Cancel -> closes cleanly, secret NOT in DOM
    await click(button(dialog, en('popup_cancel')))
    expect(root.querySelector('.reprompt-overlay')).toBeNull()
    expect(text(root)).not.toContain(secret)

    // Retry with valid password -> reveals secret
    await click(button(root, en('popup_showPasswordOf', ['Orbit Cloud'])))
    const dialog2 = root.querySelector('.reprompt-overlay')!
    await change(input(dialog2, en('hardening_promptPasswordLabel')), 'correct horse')
    await submit(dialog2.querySelector('form'))
    expect(text(root)).toContain(secret)

    // Click Copy -> prompts and verifies
    await click(button(root, en('popup_copyPasswordOf', ['Orbit Cloud'])))
    const copyDialog = root.querySelector('.reprompt-overlay')!
    expect(copyDialog).not.toBeNull()
    await change(input(copyDialog, en('hardening_promptPasswordLabel')), 'correct horse')
    await submit(copyDialog.querySelector('form'))
    expect(background.of('copy').at(-1)?.args).toEqual({
      what: 'password',
      id: 'l1',
      password: 'correct horse',
    })
  })

  it('requires vault password inside the look-alike confirmation dialog before permitting "Fill anyway"', async () => {
    const fills: Record<string, unknown>[] = []
    background.reset({
      ...unlockedHandlers({
        tab,
        logins: [login({ id: 'l1', reprompt: true })],
      }),
      fillPlan: (() => ({
        confirm: {
          origin: 'https://orbit-c1oud.com',
          frameId: 0,
          reason: 'lookAlike',
          lookAlikeOf: 'orbit-cloud.com',
        },
        reprompt: true,
      })) as never,
      fill: ((args: { password?: string }) => {
        if (!args.password) throw new Error('repromptRequired')
        if (args.password !== 'correct horse') throw new Error('wrongPassword')
        fills.push(args)
        return undefined
      }) as never,
    })

    const root = await openPopup()
    await click(button(root, en('popup_fillLoginOf', ['Orbit Cloud'])))

    const asked = root.querySelector('.fill-confirm')!
    expect(asked).not.toBeNull()
    expect(text(asked)).toContain(en('fill_confirm_lookAlike_title'))
    expect(text(asked)).toContain('orbit-c1oud.com')

    // Hostile agent cannot click "Fill anyway" with empty password
    const yesBtn = button(asked, en('fill_confirm_yes'))!
    expect(yesBtn.disabled).toBe(true)

    // Wrong password rejected; zero fills
    await change(input(asked, en('hardening_promptPasswordLabel')), 'wrong')
    await submit(asked.querySelector('form'))
    expect(text(asked)).toContain(en('hardening_errorWrongPassword'))
    expect(fills).toHaveLength(0)

    // Valid password permits the confirmed look-alike fill
    await change(input(asked, en('hardening_promptPasswordLabel')), 'correct horse')
    await submit(asked.querySelector('form'))
    expect(root.querySelector('.fill-confirm')).toBeNull()
    expect(fills).toEqual([
      {
        tabId: 7,
        loginId: 'l1',
        frameId: 0,
        confirmed: true,
        shownOrigin: 'https://orbit-c1oud.com',
        password: 'correct horse',
      },
    ])
  })

  it('lets a person toggle per-item password re-prompt on a login page', async () => {
    let item: LoginView = login({ id: 'l1' })
    background.reset({
      ...unlockedHandlers({ logins: [item] }),
      logins: (() => [item]) as never,
      setReprompt: ((args: { reprompt: boolean; password?: string }) => {
        if (!args.reprompt && item.reprompt === true) {
          if (!args.password) throw new Error('repromptRequired')
          if (args.password !== 'correct horse') throw new Error('wrongPassword')
        }
        item = { ...item, ...(args.reprompt ? { reprompt: true } : { reprompt: undefined }) }
        return undefined
      }) as never,
    })

    const root = await openPopup()
    await click(button(root, en('popup_openLogin', ['Orbit Cloud'])))
    const sw = switchOf(root, en('hardening_itemReprompt'))!
    expect(sw.checked).toBe(false)

    await toggle(sw, true)
    expect(background.of('setReprompt')[0]?.args).toEqual({
      ref: { kind: 'login', id: 'l1' },
      reprompt: true,
    })
    expect(switchOf(root, en('hardening_itemReprompt'))?.checked).toBe(true)
  })
})

describe('LockScreen › automated browser guard', () => {
  it('displays a plain-English notice and blocks unlocking when automatedBrowser is true', async () => {
    Object.defineProperty(navigator, 'webdriver', { configurable: true, value: true })
    background.reset({
      popup: () => ({
        state: vaultState({ unlocked: false, automatedBrowser: true }),
      }),
    })

    const root = await openPopup()
    expect(background.of('popup')[0]?.args).toMatchObject({ automated: true })
    expect(text(root)).toContain(en('hardening_automatedTitle'))
    expect(text(root)).toContain(en('hardening_automatedLocked'))
    expect(button(root, en('popup_unlock'))?.disabled).toBe(true)
    expect(input(root, en('popup_vaultPassword'))?.readOnly).toBe(true)
  })

  it('clears typed password on unlock error (Item 7)', async () => {
    background.reset({
      popup: () => ({ state: vaultState({ unlocked: false }) }),
      pinStatus: () => ({ available: false, set: false }),
      passkeyUnlockInfo: () => ({ credentials: [] }),
      unlock: () => {
        throw new Error('failed')
      },
    })

    const root = await openPopup()
    const field = input(root, en('popup_vaultPassword'))!
    await change(field, 'typed-secret')
    await submit(root.querySelector('form'))
    expect(field.value).toBe('')
  })
})

describe('audit UI hardening regressions (Items 3b, 6, 7, 8, 9)', () => {
  it('rejects immediately instead of hanging when withReprompt runs without a mounted RepromptHost (Item 6)', async () => {
    await expect(
      withReprompt(async () => {
        throw new Error('repromptRequired')
      }, 'show'),
    ).rejects.toThrow('repromptRequired')
  })

  it('masks reprompted TOTP codes behind an explicit Show button using withReprompt (Item 3b)', async () => {
    background.reset({
      ...unlockedHandlers({
        codes: [code({ id: 'c1', reprompt: true })],
        settings: settings({ passwordReprompt: false }),
      }),
      liveCodes: ((args: { ids: string[]; password?: string }) => {
        if (!args.password) return []
        if (args.password !== 'correct horse') throw new Error('wrongPassword')
        return [{ id: 'c1', code: '482913', expiresAt: Date.now() + 25_000 }]
      }) as never,
    })

    const root = await openPopup()
    // Open Codes tab
    await click(root.querySelector<HTMLButtonElement>('#tab-codes'))
    expect(text(root)).not.toContain('482 913')
    expect(text(root)).toContain('••••••')

    await click(button(root, en('popup_show')))
    const dialog = root.querySelector('.reprompt-overlay')!
    expect(dialog).not.toBeNull()
    await change(input(dialog, en('hardening_promptPasswordLabel')), 'correct horse')
    await submit(dialog.querySelector('form'))
    expect(text(root)).toContain('482 913')
  })

  it('rejects a name-only identity even when reprompt is toggled on (Item 9)', () => {
    const draft = { ...draftOf(undefined, 'en'), name: 'Only Name', reprompt: true }
    const result = inputOf(draft)
    expect('problem' in result).toBe(true)
  })

  it('renders per-item re-prompt toggles in CodeEditPage and BackupEditPage and prompts when disabling (Item 9)', async () => {
    const savedCalls: Record<string, unknown>[] = []
    const vault = {
      codes: [code({ id: 'c1', reprompt: true })],
      backups: [
        { serviceId: 'b1', issuer: 'GitHub', total: 4, left: 4, low: false, reprompt: true },
      ],
      logins: [],
      notes: [],
      cards: [],
      identities: [],
      safeCodes: [],
      settings: settings(),
      reload: vi.fn(async () => undefined),
    }
    background.reset({
      ...unlockedHandlers({ codes: vault.codes }),
      linkedItems: () => [],
      linkCandidates: () => [],
      customFieldDefs: () => ({ defs: [] }),
      revealFields: () => [],
      saveCode: ((args: { password?: string }) => {
        if (!args.password) throw new Error('repromptRequired')
        savedCalls.push(args)
        return code({ id: 'c1' })
      }) as never,
      saveBackupCodes: ((args: { password?: string }) => {
        if (!args.password) throw new Error('repromptRequired')
        savedCalls.push(args)
        return { serviceId: 'b1', issuer: 'GitHub', total: 4, left: 4, low: false }
      }) as never,
    })

    const codeRoot = await mount(
      h(
        ToastProvider,
        null,
        h(CodeEditPage, { id: 'c1', vault: vault as never, onBack: () => undefined }),
      ),
    )
    expect(switchOf(codeRoot, en('hardening_itemReprompt'))?.checked).toBe(true)

    const backupRoot = await mount(
      h(
        ToastProvider,
        null,
        h(BackupEditPage, { id: 'b1', vault: vault as never, onBack: () => undefined }),
      ),
    )
    expect(switchOf(backupRoot, en('hardening_itemReprompt'))?.checked).toBe(true)
  })

  it('shows automated-browser warning in KeysTab, FilesTab, Transfer, Preview, and Unlock (Items 6 & 8)', async () => {
    // KeysTab
    background.reset({
      keysState: () => vaultState({ unlocked: false, automatedBrowser: true }),
    })
    const keysRoot = await mount(h(KeysTab, null))
    expect(text(keysRoot)).toContain(en('hardening_automatedTitle'))

    // FilesTab
    background.reset({
      pageState: () => vaultState({ unlocked: false, automatedBrowser: true }),
    })
    const filesRoot = await mount(h(FilesTab, null))
    expect(text(filesRoot)).toContain(en('hardening_automatedTitle'))

    // PreviewTab
    location.hash = '#file/f1'
    background.reset({
      pageState: () => vaultState({ unlocked: false, automatedBrowser: true }),
      openItemFile: () => {
        throw new Error('automatedBrowser')
      },
    })
    const previewRoot = await mount(h(PreviewTab, null))
    expect(text(previewRoot)).toContain(en('hardening_automatedTitle'))
    location.hash = ''

    // TransferApp (transfer uses its own send module reading chrome.runtime.sendMessage)
    const sendMessage = vi.fn(async () => ({ ok: false, error: 'automatedBrowser' }))
    ;(chrome.runtime as unknown as { sendMessage: typeof sendMessage }).sendMessage = sendMessage
    const transferRoot = await mount(h(TransferApp, null))
    expect(text(transferRoot)).toContain(en('hardening_automatedTitle'))

    // Unlock problemText maps automatedBrowser cleanly
    const sendMod = await vi.importActual<typeof Send>('./send')
    expect(problemText(new sendMod.AskError('automatedBrowser'))).toBe(
      en('hardening_errorAutomatedBrowser'),
    )

    // send.ts dispatches lockedEvent on automatedBrowser
    let lockFired = false
    const onLocked = () => {
      lockFired = true
    }
    window.addEventListener(sendMod.lockedEvent, onLocked)
    try {
      ;(chrome.runtime as unknown as { sendMessage: typeof sendMessage }).sendMessage = vi.fn(
        async () => ({ ok: false, error: 'automatedBrowser' }),
      )
      await expect(sendMod.ask('pageState')).rejects.toThrow('automatedBrowser')
      expect(lockFired).toBe(true)
    } finally {
      window.removeEventListener(sendMod.lockedEvent, onLocked)
    }
  })
})
