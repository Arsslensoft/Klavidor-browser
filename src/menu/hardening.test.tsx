// @vitest-environment jsdom
// In-page menu tests for Phase 0 hardening: automated-browser notice and vault-password re-prompt
// redirection (whole vault, per-item, and look-alike guard override).
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { LoginView, MenuView } from '../shared/api'
import type { PasskeyPrompt } from '../shared/passkeys'
import enMessages from '../../locales/parts/content.en.json'
import { App } from './App'
import type { Channel, Init } from './channel'
import type { Verdict } from './gate'
import { PasskeyApp } from './passkey-card'

const en: Record<string, string> = enMessages
const message = (name: string, subs: string[] = []): string => {
  const text = en[name]
  if (text === undefined) return ''
  const order: string[] = []
  return text.replace(/\{(\w+)\}/g, (_match, key: string) => {
    if (!order.includes(key)) order.push(key)
    return subs[order.indexOf(key)] ?? ''
  })
}

const login = (id: string, name: string, username: string, reprompt = false): LoginView => ({
  id,
  name,
  username,
  websites: [],
  websiteRules: [],
  fields: [],
  links: 0,
  tags: [],
  order: 0,
  hasPassword: true,
  strength: 3,
  previousPasswords: 0,
  health: { reused: false, weak: false, withoutItsCode: false, ignored: false },
  ...(reprompt ? { reprompt: true } : {}),
})

const baseView = (over: Partial<MenuView> = {}): MenuView => ({
  state: { exists: true, unlocked: true, wrongPasswords: 0, fileSync: 'readOnly' },
  match: { site: 'orbit-cloud.com', logins: [], codes: [] },
  logins: [],
  codes: [],
  field: { kind: 'username' },
  ...over,
})

const init: Init = {
  mode: 'menu',
  tabId: 4,
  frameId: 0,
  fieldId: 'f1',
  token: 'tok',
}

let handlers: Record<string, (args: Record<string, unknown>) => unknown>
let sendMessage: ReturnType<typeof vi.fn>
let channel: {
  permit: Mock<Channel['permit']>
  size: Mock<Channel['size']>
  close: Mock<Channel['close']>
  tracked: boolean
}

const press = (target: Element) =>
  void act(
    () =>
      void target.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
      ),
  )

const sent = (kind: string) =>
  sendMessage.mock.calls.map(([m]) => m as { kind: string }).filter((m) => m.kind === kind)

beforeEach(() => {
  handlers = {}
  sendMessage = vi.fn(async (request: { kind: string }) => {
    const handler = handlers[request.kind]
    if (handler === undefined) return { ok: false, error: 'unsupported' }
    return { ok: true, value: handler(request) }
  })
  channel = {
    tracked: true,
    permit: vi.fn<Channel['permit']>(async (): Promise<Verdict> => ({ ok: true })),
    size: vi.fn<Channel['size']>(),
    close: vi.fn<Channel['close']>(),
  }
  vi.stubGlobal('chrome', {
    i18n: { getMessage: message },
    runtime: { sendMessage },
  })
  document.body.innerHTML = ''
})

afterEach(() => {
  void act(() => render(null, document.body))
  vi.unstubAllGlobals()
})

describe('in-page menu Phase 0 hardening', () => {
  it('shows the automated-browser notice without an Unlock button when automatedBrowser is true', async () => {
    handlers.menu = () =>
      baseView({
        state: {
          exists: true,
          unlocked: false,
          wrongPasswords: 0,
          fileSync: 'readOnly',
          automatedBrowser: true,
        },
      })
    render(<App channel={channel} init={init} />, document.body)
    await vi.waitFor(() => expect(document.body.textContent).toContain(en.menu_automated_title))
    expect(document.body.textContent).toContain(en.menu_automated_body)
    expect(document.body.textContent).not.toContain(en.menu_unlock_open)
    expect(sent('openUnlock')).toHaveLength(0)
  })

  it('refuses direct fill and redirects to Klavidor window when whole-vault reprompt is enabled', async () => {
    handlers.menu = () =>
      baseView({
        reprompt: true,
        match: { site: 'orbit-cloud.com', logins: ['l1'], codes: [] },
        logins: [login('l1', 'Orbit Cloud', 'sam')],
      })
    handlers.openUnlock = () => undefined
    render(<App channel={channel} init={init} />, document.body)
    await vi.waitFor(() => expect(document.querySelector('[data-row]')).not.toBeNull())

    press(document.querySelector('[data-row]')!)
    await vi.waitFor(() => expect(document.body.textContent).toContain(en.menu_reprompt_title))
    expect(sent('fill')).toHaveLength(0)
  })

  it('blocks look-alike "Pick a login anyway" from filling in-page when reprompt is enabled', async () => {
    handlers.menu = () =>
      baseView({
        reprompt: true,
        match: {
          site: 'orbit-c1oud.com',
          logins: [],
          codes: [],
          lookAlikeOf: 'orbit-cloud.com',
        },
        logins: [login('l1', 'Orbit Cloud', 'sam')],
      })
    render(<App channel={channel} init={init} />, document.body)
    await vi.waitFor(() => expect(document.body.textContent).toContain(en.menu_pick_anyway))

    const anyway = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(en.menu_pick_anyway),
    )!
    press(anyway)
    await vi.waitFor(() => expect(document.body.textContent).toContain(en.menu_reprompt_title))
    expect(sent('fill')).toHaveLength(0)
  })

  it('redirects per-item reprompt logins to Klavidor window without filling in-page', async () => {
    handlers.menu = () =>
      baseView({
        match: { site: 'orbit-cloud.com', logins: ['l1'], codes: [] },
        logins: [login('l1', 'Orbit Cloud', 'sam', true)],
      })
    render(<App channel={channel} init={init} />, document.body)
    await vi.waitFor(() => expect(document.querySelector('[data-row]')).not.toBeNull())

    press(document.querySelector('[data-row]')!)
    await vi.waitFor(() => expect(document.body.textContent).toContain(en.menu_reprompt_title))
    expect(sent('fill')).toHaveLength(0)
  })

  it('shows automated-browser notice and blocks passkey actions on PasskeyApp (Items 2 & 3a)', async () => {
    const prompt: PasskeyPrompt = {
      state: { exists: true, unlocked: false, wrongPasswords: 0, automatedBrowser: true },
      kind: 'get',
      site: 'orbit-cloud.com',
      host: 'orbit-cloud.com',
      crossOrigin: false,
      choices: [],
    }
    handlers.passkeyPrompt = () => prompt
    render(<PasskeyApp channel={channel} init={{ ...init, mode: 'passkey' }} />, document.body)
    await vi.waitFor(() => expect(document.body.textContent).toContain(en.menu_automated_title))
    expect(document.body.textContent).toContain(en.menu_automated_body)
    expect(document.body.textContent).not.toContain(en.menu_unlock_open)
    expect(sent('passkeyAnswer')).toHaveLength(0)
  })

  it('hides Save and Sign-in passkey choices when PasskeyPrompt carries reprompt: true (Item 3a)', async () => {
    const prompt: PasskeyPrompt = {
      state: { exists: true, unlocked: true, wrongPasswords: 0 },
      kind: 'create',
      site: 'orbit-cloud.com',
      host: 'orbit-cloud.com',
      crossOrigin: false,
      user: { name: 'sam' },
      choices: [],
      reprompt: true,
    }
    handlers.passkeyPrompt = () => prompt
    render(<PasskeyApp channel={channel} init={{ ...init, mode: 'passkey' }} />, document.body)
    await vi.waitFor(() => expect(document.body.textContent).toContain(en.menu_reprompt_title))
    expect(document.body.textContent).toContain(en.menu_reprompt_body)
    expect(document.body.textContent).not.toContain(en.passkeys_save)
  })
})
