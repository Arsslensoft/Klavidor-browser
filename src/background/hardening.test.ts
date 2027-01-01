// Phase 0 hardening tests: whole-vault and per-item master-password re-prompt (show, copy, fill,
// look-alike override, guard-weakening), browser automation detection (`navigator.webdriver`),
// and simulated hostile outside-agent scenarios.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BackupCodeView,
  CardView,
  CodeView,
  CoreApi,
  FileFull,
  FileView,
  IdentityView,
  LiveCode,
  LoginView,
  MenuView,
  NoteFull,
  NoteView,
  PopupView,
  VaultState,
} from '../shared/api'
import type { FillPlan } from '../shared/fill-api'
import type { KeyView, PgpEncrypted } from '../shared/keys-api'
import type { PasskeyPrompt, PasskeyStart } from '../shared/passkeys'
import type { BackupDetail, DuplicatesView } from '../shared/tools-api'
import { isAutomatedBrowser } from '../shared/automation'
import { automatedSessionKey, automationPrefsKey } from './automation'
import { createBackground } from './background'
import { FakeCore } from './core/fake'
import { neverKey } from './vault'
import { pinSessionKey } from './shell'
import {
  content,
  harness,
  MemoryClipboard,
  menuFrame,
  popup,
  report,
  useClock,
  type Harness,
} from './test/harness'
import { assertion, creation } from './test/passkey-kit'

const orbit = 'https://orbit-cloud.com/sign-in'
const lookAlike = 'https://orbit-c1oud.com/sign-in'
const otherSite = 'https://other.example/login'
const loginFields = [
  { id: 'u', kind: 'username' },
  { id: 'p', kind: 'password' },
]
const cardFields = [{ id: 'cn', kind: 'card', part: 'cardNumber', group: 'g1' }]
const identityFields = [{ id: 'em', kind: 'identity', part: 'email', group: 'g1' }]

const fills = (h: Harness) =>
  h.mock.sentToTabs.filter((sent) => (sent.message as { kind: string }).kind === 'fill')

let h: Harness
let automated = false

beforeEach(async () => {
  useClock()
  automated = false
  h = await harness({ unlocked: true, isAutomated: () => automated })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  h.done()
})

const firstLogin = async () => (await h.ok<LoginView[]>({ kind: 'logins' }))[0]!
const firstCode = async () => (await h.ok<CodeView[]>({ kind: 'codes' }))[0]!

async function openMenuOn(
  url: string,
  fields: { id: string; kind: string; boxes?: number; part?: string; group?: string }[],
  fieldId: string,
  tabId = 7,
) {
  h.mock.tabs.set(tabId, { id: tabId, url, active: true, windowId: 1 })
  await h.ok({ kind: 'fields', fields }, content(url, tabId, 0))
  const { token } = await h.ok<{ token: string }>(
    { kind: 'openMenu', fieldId, via: 'click' },
    content(url, tabId, 0),
  )
  return token
}

describe('master-password re-prompt (whole vault)', () => {
  it('blocks show, copy, fill and look-alike override until the vault password is verified, and rejects wrong passwords', async () => {
    const login = await firstLogin()
    const code = await firstCode()
    const card = await h.ok<CardView>({
      kind: 'saveCard',
      id: null,
      input: { name: 'Corporate Visa', number: '4111111111111111', code: '987', pin: '4321' },
    })
    const identity = await h.ok<IdentityView>({
      kind: 'saveIdentity',
      id: null,
      input: {
        name: 'Passport ID',
        givenName: 'Sam',
        email: 'sam@example.com',
        documents: [{ type: 'passport', number: 'P-998877' }],
      },
    })
    const note = await h.ok<NoteView>({
      kind: 'saveNote',
      id: null,
      input: { title: 'Recovery', text: 'super-secret-recovery-note' },
    })
    await h.ok({
      kind: 'saveLogin',
      id: login.id,
      input: {
        name: login.name,
        username: login.username,
        password: 'Orbit-Cloud-7731!',
        websites: login.websites,
        fields: [{ name: 'API Token', kind: 'hidden', value: 'tok_secret_42' }],
      },
    })

    // Opt in to whole-vault password re-prompt (default is off)
    expect(
      (await h.ok<{ passwordReprompt?: boolean }>({ kind: 'settings' })).passwordReprompt,
    ).not.toBe(true)
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })

    // 1. Show password / card secret / document number / note / custom field: blocked without password & with wrong password
    expect(await h.send({ kind: 'showPassword', id: login.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(
      await h.send({ kind: 'showPassword', id: login.id, password: 'wrong password' }),
    ).toEqual({
      ok: false,
      error: 'wrongPassword',
    })
    expect(await h.ok({ kind: 'showPassword', id: login.id, password: 'correct horse' })).toBe(
      'Orbit-Cloud-7731!',
    )

    expect(await h.send({ kind: 'showSecret', what: 'cardNumber', id: card.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(
      await h.ok({
        kind: 'showSecret',
        what: 'cardNumber',
        id: card.id,
        password: 'correct horse',
      }),
    ).toBe('4111111111111111')

    const docId = identity.documents[0]!.id
    expect(
      await h.send({
        kind: 'showSecret',
        what: 'documentNumber',
        id: identity.id,
        documentId: docId,
      }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await h.ok({
        kind: 'showSecret',
        what: 'documentNumber',
        id: identity.id,
        documentId: docId,
        password: 'correct horse',
      }),
    ).toBe('P-998877')

    expect(await h.send({ kind: 'revealNote', id: note.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(
      await h.ok<{ text: string }>({
        kind: 'revealNote',
        id: note.id,
        password: 'correct horse',
      }),
    ).toMatchObject({ text: 'super-secret-recovery-note' })

    expect(
      await h.send({ kind: 'revealField', ref: { kind: 'login', id: login.id }, index: 0 }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await h.ok({
        kind: 'revealField',
        ref: { kind: 'login', id: login.id },
        index: 0,
        password: 'correct horse',
      }),
    ).toBe('tok_secret_42')

    // 2. Copy sensitive fields: blocked until verified; clipboard stays empty on refusal
    for (const req of [
      { kind: 'copy', what: 'password', id: login.id },
      { kind: 'copy', what: 'code', id: code.id },
      { kind: 'copy', what: 'backupCode', id: 'orbit' },
      { kind: 'copy', what: 'cardNumber', id: card.id },
      { kind: 'copy', what: 'cardCode', id: card.id },
      { kind: 'copy', what: 'cardPin', id: card.id },
      { kind: 'copy', what: 'documentNumber', id: identity.id, documentId: docId },
      { kind: 'copy', what: 'noteText', id: note.id },
      { kind: 'copy', what: 'field', id: login.id, ref: { kind: 'login', id: login.id }, index: 0 },
    ]) {
      expect(await h.send(req), JSON.stringify(req)).toEqual({
        ok: false,
        error: 'repromptRequired',
      })
    }
    expect(
      await h.send({ kind: 'copy', what: 'password', id: login.id, password: 'nope' }),
    ).toEqual({ ok: false, error: 'wrongPassword' })
    expect(h.clipboard.writes).toEqual([])

    await h.ok({ kind: 'copy', what: 'password', id: login.id, password: 'correct horse' })
    expect(h.clipboard.text).toBe('Orbit-Cloud-7731!')

    // Non-sensitive username copy is not gated
    await h.ok({ kind: 'copy', what: 'username', id: login.id })
    expect(h.clipboard.text).toBe('sam@example.com')

    // 3. Fill on matching site (popup & menu)
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    await report(h, orbit, loginFields, 7, 0)
    expect(await h.ok<FillPlan>({ kind: 'fillPlan', tabId: 7, loginId: login.id })).toEqual({
      confirm: null,
      reprompt: true,
    })
    expect(await h.send({ kind: 'fill', tabId: 7, loginId: login.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'fill', tabId: 7, loginId: login.id, password: 'wrong' })).toEqual({
      ok: false,
      error: 'wrongPassword',
    })
    expect(fills(h)).toHaveLength(0)

    // In-page menu iframe may NEVER supply the vault password (must confirm in Klavidor's own window)
    const token = await openMenuOn(orbit, loginFields, 'u', 7)
    const menuView = await h.ok<MenuView>(
      { kind: 'menu', tabId: 7, frameId: 0, fieldId: 'u', token },
      menuFrame,
    )
    expect(menuView.reprompt).toBe(true)
    expect(
      await h.send(
        {
          kind: 'fill',
          tabId: 7,
          frameId: 0,
          fieldId: 'u',
          loginId: login.id,
          token,
          password: 'correct horse',
        },
        menuFrame,
      ),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(fills(h)).toHaveLength(0)

    // Valid password from popup fills cleanly
    await h.ok({ kind: 'fill', tabId: 7, loginId: login.id, password: 'correct horse' })
    expect(fills(h).map((s) => (s.message as { value: string }).value)).toEqual([
      'sam@example.com',
      'Orbit-Cloud-7731!',
    ])

    // 4. Look-alike "continue anyway" override requires verified vault password
    h.mock.sentToTabs.length = 0
    h.mock.tabs.set(8, { id: 8, url: lookAlike, active: true, windowId: 1 })
    await report(h, lookAlike, loginFields, 8, 0)
    expect(await h.ok<FillPlan>({ kind: 'fillPlan', tabId: 8, loginId: login.id })).toEqual({
      confirm: {
        origin: 'https://orbit-c1oud.com',
        frameId: 0,
        reason: 'lookAlike',
        lookAlikeOf: 'orbit-cloud.com',
      },
      reprompt: true,
    })
    expect(
      await h.send({
        kind: 'fill',
        tabId: 8,
        frameId: 0,
        loginId: login.id,
        confirmed: true,
        shownOrigin: 'https://orbit-c1oud.com',
      }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await h.send({
        kind: 'fill',
        tabId: 8,
        frameId: 0,
        loginId: login.id,
        confirmed: true,
        shownOrigin: 'https://orbit-c1oud.com',
        password: 'wrong',
      }),
    ).toEqual({ ok: false, error: 'wrongPassword' })
    expect(fills(h)).toHaveLength(0)

    // Supplying the valid password allows the confirmed look-alike override
    await h.ok({
      kind: 'fill',
      tabId: 8,
      frameId: 0,
      loginId: login.id,
      confirmed: true,
      shownOrigin: 'https://orbit-c1oud.com',
      password: 'correct horse',
    })
    expect(fills(h).map((s) => (s.message as { value: string }).value)).toEqual([
      'sam@example.com',
      'Orbit-Cloud-7731!',
    ])
  })

  it('requires the vault password to turn off whole-vault re-prompt or automated-browser locking', async () => {
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })
    expect(await h.send({ kind: 'saveSettings', settings: { passwordReprompt: false } })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(
      await h.send({
        kind: 'saveSettings',
        settings: { passwordReprompt: false },
        password: 'wrong',
      }),
    ).toEqual({ ok: false, error: 'wrongPassword' })
    expect(
      await h.ok<{ passwordReprompt?: boolean }>({
        kind: 'saveSettings',
        settings: { passwordReprompt: false },
        password: 'correct horse',
      }),
    ).toMatchObject({ passwordReprompt: false })

    // Automated browser lock defaults on, so turning it off also requires the vault password
    expect(
      await h.send({ kind: 'saveSettings', settings: { lockInAutomatedBrowsers: false } }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await h.send({
        kind: 'saveSettings',
        settings: { lockInAutomatedBrowsers: false },
        password: 'wrong',
      }),
    ).toEqual({ ok: false, error: 'wrongPassword' })
    expect(
      await h.ok<{ lockInAutomatedBrowsers?: boolean }>({
        kind: 'saveSettings',
        settings: { lockInAutomatedBrowsers: false },
        password: 'correct horse',
      }),
    ).toMatchObject({ lockInAutomatedBrowsers: false })
  })

  it('never runs fillOnLoad while whole-vault re-prompt is enabled', async () => {
    await h.ok({ kind: 'saveSettings', settings: { fillOnLoad: true, passwordReprompt: true } })
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    await report(h, orbit, loginFields, 7, 0)
    await vi.advanceTimersByTimeAsync(100)
    expect(fills(h)).toHaveLength(0)
  })
})

describe('master-password re-prompt (per-item)', () => {
  it('enforces reprompt only on flagged items, persists across restarts, and blocks look-alike override', async () => {
    const protectedLogin = await firstLogin()
    const normalLogin = await h.ok<LoginView>({
      kind: 'saveLogin',
      id: null,
      input: {
        name: 'Other Site',
        username: 'alex',
        password: 'Normal-Password-123!',
        websites: ['other.example'],
      },
    })

    // Flag only Orbit Cloud with per-item reprompt (whole-vault remains off)
    await h.ok({
      kind: 'setReprompt',
      ref: { kind: 'login', id: protectedLogin.id },
      reprompt: true,
    })

    // Survives worker restart
    h = await h.restart()
    const reloaded = (await h.ok<LoginView[]>({ kind: 'logins' })).find(
      (l) => l.id === protectedLogin.id,
    )
    expect(reloaded?.reprompt).toBe(true)

    // Unflagged item works without password
    expect(await h.ok({ kind: 'showPassword', id: normalLogin.id })).toBe('Normal-Password-123!')
    await h.ok({ kind: 'copy', what: 'password', id: normalLogin.id })
    expect(h.clipboard.text).toBe('Normal-Password-123!')
    h.mock.tabs.set(9, { id: 9, url: otherSite, active: true, windowId: 1 })
    await report(h, otherSite, loginFields, 9, 0)
    await h.ok({ kind: 'fill', tabId: 9, loginId: normalLogin.id })
    expect(fills(h)).toHaveLength(2)

    // Flagged item blocks show, copy, fill, fillOnLoad and look-alike override
    h.mock.sentToTabs.length = 0
    h.clipboard.writes.length = 0
    expect(await h.send({ kind: 'showPassword', id: protectedLogin.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'copy', what: 'password', id: protectedLogin.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(h.clipboard.writes).toEqual([])

    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    await h.ok({ kind: 'saveSettings', settings: { fillOnLoad: true } })
    await report(h, orbit, loginFields, 7, 0)
    await vi.advanceTimersByTimeAsync(100)
    expect(fills(h)).toHaveLength(0)

    expect(await h.send({ kind: 'fill', tabId: 7, loginId: protectedLogin.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })

    // Look-alike override for the reprompt-flagged item is blocked without password
    h.mock.tabs.set(8, { id: 8, url: lookAlike, active: true, windowId: 1 })
    await report(h, lookAlike, loginFields, 8, 0)
    expect(
      await h.ok<FillPlan>({ kind: 'fillPlan', tabId: 8, loginId: protectedLogin.id }),
    ).toEqual({
      confirm: {
        origin: 'https://orbit-c1oud.com',
        frameId: 0,
        reason: 'lookAlike',
        lookAlikeOf: 'orbit-cloud.com',
      },
      reprompt: true,
    })
    expect(
      await h.send({
        kind: 'fill',
        tabId: 8,
        frameId: 0,
        loginId: protectedLogin.id,
        confirmed: true,
        shownOrigin: 'https://orbit-c1oud.com',
      }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(fills(h)).toHaveLength(0)

    // Valid password succeeds
    await h.ok({
      kind: 'fill',
      tabId: 8,
      frameId: 0,
      loginId: protectedLogin.id,
      confirmed: true,
      shownOrigin: 'https://orbit-c1oud.com',
      password: 'correct horse',
    })
    expect(fills(h)).toHaveLength(2)

    // Turning per-item reprompt OFF requires vault password (via setReprompt OR saveLogin)
    expect(
      await h.send({
        kind: 'setReprompt',
        ref: { kind: 'login', id: protectedLogin.id },
        reprompt: false,
      }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await h.send({
        kind: 'saveLogin',
        id: protectedLogin.id,
        input: {
          name: protectedLogin.name,
          username: protectedLogin.username,
          password: 'Orbit-Cloud-7731!',
          websites: protectedLogin.websites,
          reprompt: false,
        },
      }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    await h.ok({
      kind: 'setReprompt',
      ref: { kind: 'login', id: protectedLogin.id },
      reprompt: false,
      password: 'correct horse',
    })
    expect(await h.ok({ kind: 'showPassword', id: protectedLogin.id })).toBe('Orbit-Cloud-7731!')
  })

  it('enforces per-item reprompt on cards and identities too', async () => {
    const card = await h.ok<CardView>({
      kind: 'saveCard',
      id: null,
      input: {
        name: 'Locked Card',
        number: '4111111111112222',
        code: '321',
        reprompt: true,
      },
    })
    const identity = await h.ok<IdentityView>({
      kind: 'saveIdentity',
      id: null,
      input: {
        name: 'Locked ID',
        email: 'locked@example.com',
        reprompt: true,
      },
    })
    expect(card.reprompt).toBe(true)
    expect(identity.reprompt).toBe(true)

    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    await h.ok({ kind: 'fields', fields: [...cardFields, ...identityFields] }, content(orbit, 7, 0))
    expect(await h.send({ kind: 'fill', tabId: 7, cardId: card.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'fill', tabId: 7, identityId: identity.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(fills(h)).toHaveLength(0)

    await h.ok({ kind: 'fill', tabId: 7, cardId: card.id, password: 'correct horse' })
    expect(fills(h)).toHaveLength(1)
  })
})

describe('browser automation detection guard (navigator.webdriver)', () => {
  it('checks navigator.webdriver directly via isAutomatedBrowser()', () => {
    expect(isAutomatedBrowser({ webdriver: true })).toBe(true)
    expect(isAutomatedBrowser({ webdriver: false })).toBe(false)
    expect(isAutomatedBrowser({})).toBe(false)
    expect(isAutomatedBrowser(undefined)).toBe(false)
  })

  it('blocks unlock and locks an open vault when navigator.webdriver === true, and allows normal browsing when false', async () => {
    h.done()
    vi.stubGlobal('navigator', { webdriver: true })
    h = await harness({ unlocked: false })

    // Popup reports locked + automatedBrowser
    const view = await h.ok<PopupView>({ kind: 'popup' })
    expect(view.state.unlocked).toBe(false)
    expect(view.state.automatedBrowser).toBe(true)

    // Unlock refused even with the right password
    expect(await h.send({ kind: 'unlock', password: 'correct horse' })).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })
    expect((await h.core.state()).unlocked).toBe(false)

    // Content script gets no buttons, no focus list, and cannot open a menu
    h.mock.granted.add('<all_urls>')
    expect(await report(h, orbit, loginFields, 7, 0)).toEqual({
      buttons: false,
      listOnFocus: false,
    })
    expect(
      await h.send({ kind: 'openMenu', fieldId: 'u', via: 'click' }, content(orbit, 7, 0)),
    ).toEqual({ ok: false, error: 'automatedBrowser' })

    // Flipping navigator.webdriver back to false in the SAME automated browser session stays locked (sticky!)
    vi.stubGlobal('navigator', { webdriver: false })
    expect(await h.send({ kind: 'unlock', password: 'correct horse' })).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })

    // Fresh normal browser session (`navigator.webdriver === false`) unlocks and fills cleanly
    h.done()
    h = await harness({ unlocked: false })
    h.mock.granted.add('<all_urls>')
    expect(await h.ok({ kind: 'unlock', password: 'correct horse' })).toMatchObject({ ok: true })
    expect((await h.ok<PopupView>({ kind: 'popup' })).state.automatedBrowser).toBeUndefined()
    expect(await report(h, orbit, loginFields, 7, 0)).toEqual({
      buttons: true,
      listOnFocus: true,
    })
    const login = await firstLogin()
    await h.ok({ kind: 'fill', tabId: 7, loginId: login.id })
    expect(fills(h)).toHaveLength(2)
  })

  it('locks an already-unlocked vault immediately when automation is detected and refuses session restore on restart', async () => {
    const login = await firstLogin()
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    await report(h, orbit, loginFields, 7, 0)
    expect((await h.core.state()).unlocked).toBe(true)

    // Automation signal turns on -> fill immediately locks the vault and refuses
    automated = true
    expect(await h.send({ kind: 'fill', tabId: 7, loginId: login.id })).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })
    expect(fills(h)).toHaveLength(0)
    expect((await h.core.state()).unlocked).toBe(false)

    // Restarting worker while automated stays locked even if a session blob existed
    h.mock.session.set('kemlock_session', 'fake-session-stale')
    h = await h.restart()
    expect((await h.core.state()).unlocked).toBe(false)
    expect(await h.send({ kind: 'unlock', password: 'correct horse' })).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })
  })

  it('locks the vault when a content script reports automated: true even if the worker navigator is false', async () => {
    expect((await h.core.state()).unlocked).toBe(true)
    const answer = await h.ok<{ buttons: boolean; listOnFocus: boolean }>(
      { kind: 'fields', fields: loginFields, automated: true },
      content(orbit, 7, 0),
    )
    expect(answer).toEqual({ buttons: false, listOnFocus: false })
    expect((await h.core.state()).unlocked).toBe(false)
    expect(await h.send({ kind: 'unlock', password: 'correct horse' })).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })
  })

  it('allows automated browsers only when the user explicitly disabled the guard with their vault password', async () => {
    await h.ok({
      kind: 'saveSettings',
      settings: { lockInAutomatedBrowsers: false },
      password: 'correct horse',
    })
    expect(h.mock.local.get(automationPrefsKey)).toEqual({ lockInAutomatedBrowsers: false })

    await h.ok({ kind: 'lock' })
    automated = true
    expect(await h.ok({ kind: 'unlock', password: 'correct horse' })).toMatchObject({ ok: true })
    const login = await firstLogin()
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    await report(h, orbit, loginFields, 7, 0)
    await h.ok({ kind: 'fill', tabId: 7, loginId: login.id })
    expect(fills(h)).toHaveLength(2)
  })
})

describe('simulated hostile outside-agent scenario (Plan section 2 & 10)', () => {
  it('leaks zero secrets when an outside agent clicks Fill, Show, Copy, or look-alike Continue Anyway without password proof', async () => {
    const secretPassword = 'Orbit-Cloud-7731!'
    const secretCard = '4111111111119999'
    const secretNote = 'canary-note-secret-8821'

    const login = await firstLogin()
    const code = await firstCode()
    const card = await h.ok<CardView>({
      kind: 'saveCard',
      id: null,
      input: { name: 'Bank Card', number: secretCard, code: '777' },
    })
    const note = await h.ok<NoteView>({
      kind: 'saveNote',
      id: null,
      input: { title: 'Canary', text: secretNote },
    })

    // User opted in to master-password re-prompt
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })

    const observed: unknown[] = []
    const record = async (message: unknown, sender = popup) => {
      const reply = await h.send(message, sender)
      observed.push(reply)
      return reply
    }

    // 1. Agent opens in-page menu on legitimate site and clicks Fill
    const realToken = await openMenuOn(orbit, loginFields, 'u', 7)
    expect(
      await record(
        {
          kind: 'fill',
          tabId: 7,
          frameId: 0,
          fieldId: 'u',
          loginId: login.id,
          token: realToken,
        },
        menuFrame,
      ),
    ).toEqual({ ok: false, error: 'repromptRequired' })

    // 2. Agent navigates to look-alike domain and clicks "Continue anyway" + Fill from menu AND popup
    const lookAlikeToken = await openMenuOn(lookAlike, loginFields, 'u', 8)
    const menuFrame8 = {
      ...menuFrame,
      tab: { id: 8 } as chrome.tabs.Tab,
    }
    expect(
      await record(
        {
          kind: 'fill',
          tabId: 8,
          frameId: 0,
          fieldId: 'u',
          loginId: login.id,
          picked: true,
          confirmed: true,
          shownOrigin: 'https://orbit-c1oud.com',
          token: lookAlikeToken,
        },
        menuFrame8,
      ),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await record({
        kind: 'fill',
        tabId: 8,
        frameId: 0,
        loginId: login.id,
        confirmed: true,
        shownOrigin: 'https://orbit-c1oud.com',
      }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await record({
        kind: 'fill',
        tabId: 8,
        frameId: 0,
        loginId: login.id,
        confirmed: true,
        shownOrigin: 'https://orbit-c1oud.com',
        password: 'guessed-password',
      }),
    ).toEqual({ ok: false, error: 'wrongPassword' })

    // 3. Agent opens popup and clicks Show / Copy / Fill / Send on login, code, card and note
    for (const attempt of [
      { kind: 'showPassword', id: login.id },
      { kind: 'showPassword', id: login.id, password: 'password123' },
      { kind: 'copy', what: 'password', id: login.id },
      { kind: 'copy', what: 'code', id: code.id },
      { kind: 'showSecret', what: 'cardNumber', id: card.id },
      { kind: 'revealCard', id: card.id },
      { kind: 'revealNote', id: note.id },
      { kind: 'fill', tabId: 7, loginId: login.id },
      { kind: 'fill', tabId: 7, codeId: code.id },
    ]) {
      const reply = await record(attempt)
      expect(reply.ok).toBe(false)
    }

    // 4. Agent attempts to turn off passwordReprompt or automation lock in Settings
    expect(await record({ kind: 'saveSettings', settings: { passwordReprompt: false } })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(
      await record({ kind: 'saveSettings', settings: { lockInAutomatedBrowsers: false } }),
    ).toEqual({ ok: false, error: 'repromptRequired' })

    // Verify zero secrets leaked anywhere: zero tab fills, zero clipboard writes, zero secrets in replies
    expect(fills(h)).toHaveLength(0)
    expect(h.clipboard.writes).toEqual([])
    const dump = JSON.stringify({ observed, sentToTabs: h.mock.sentToTabs, clipboard: h.clipboard })
    expect(dump).not.toContain(secretPassword)
    expect(dump).not.toContain(secretCard)
    expect(dump).not.toContain(secretNote)

    // 5. Same agent driving an automated browser (`navigator.webdriver === true`) gets immediate lock
    automated = true
    const popupAfter = await h.ok<PopupView>({ kind: 'popup' })
    expect(popupAfter.state.unlocked).toBe(false)
    expect(popupAfter.state.automatedBrowser).toBe(true)
    expect(await h.send({ kind: 'showPassword', id: login.id, password: 'correct horse' })).toEqual(
      { ok: false, error: 'automatedBrowser' },
    )
    expect(fills(h)).toHaveLength(0)
  })
})

const keysTab = {
  id: 'klavidorid',
  url: 'chrome-extension://klavidorid/src/keys/index.html',
  origin: 'chrome-extension://klavidorid',
}
const filesTab = {
  id: 'klavidorid',
  url: 'chrome-extension://klavidorid/src/files/index.html',
  origin: 'chrome-extension://klavidorid',
}
const sendsTab = {
  id: 'klavidorid',
  url: 'chrome-extension://klavidorid/src/sends/index.html',
  origin: 'chrome-extension://klavidorid',
}
const transferTab = {
  id: 'klavidorid',
  url: 'chrome-extension://klavidorid/src/transfer/index.html',
  origin: 'chrome-extension://klavidorid',
}
const unlockTab = {
  id: 'klavidorid',
  url: 'chrome-extension://klavidorid/src/unlock/index.html',
  origin: 'chrome-extension://klavidorid',
}
const accountTab = {
  id: 'klavidorid',
  url: 'chrome-extension://klavidorid/src/account/index.html',
  origin: 'chrome-extension://klavidorid',
}

describe('audit hardening regressions (Critical / High / Medium)', () => {
  it('verifies vault password once in FakeCore.setItemReprompt and rejects invalid kinds (Item 1)', async () => {
    const login = await firstLogin()
    await h.core.setItemReprompt({ kind: 'login', id: login.id }, true)
    expect((await firstLogin()).reprompt).toBe(true)

    // Direct core call turning reprompt OFF requires valid password (matches Dart UiService)
    await expect(h.core.setItemReprompt({ kind: 'login', id: login.id }, false)).rejects.toThrow(
      'invalid',
    )
    await expect(
      h.core.setItemReprompt({ kind: 'login', id: login.id }, false, 'wrong'),
    ).rejects.toThrow('wrongPassword')
    await expect(h.core.setItemReprompt({ kind: 'file', id: 'f1' }, true)).rejects.toThrow(
      'invalid',
    )

    // Page handler verifies password ONCE (no double verifyPassword call)
    const verifySpy = vi.spyOn(h.core, 'verifyPassword')
    expect(
      await h.send({ kind: 'setReprompt', ref: { kind: 'login', id: login.id }, reprompt: false }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(verifySpy).not.toHaveBeenCalled()

    expect(
      await h.send({
        kind: 'setReprompt',
        ref: { kind: 'login', id: login.id },
        reprompt: false,
        password: 'wrong',
      }),
    ).toEqual({ ok: false, error: 'wrongPassword' })
    expect(verifySpy).toHaveBeenCalledTimes(1)

    await h.ok({
      kind: 'setReprompt',
      ref: { kind: 'login', id: login.id },
      reprompt: false,
      password: 'correct horse',
    })
    expect(verifySpy).toHaveBeenCalledTimes(2)
    expect((await firstLogin()).reprompt).toBeUndefined()
  })

  it('persists automation detection stickily across MV3 worker restarts, resists subframe clobbering, and guards all entry points (Item 2)', async () => {
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    h.mock.granted.add('<all_urls>')
    expect((await h.core.state()).unlocked).toBe(true)

    // Top frame reports automated: true -> locks vault and persists sticky flag in session storage
    expect(
      await h.ok({ kind: 'fields', fields: loginFields, automated: true }, content(orbit, 7, 0)),
    ).toEqual({ buttons: false, listOnFocus: false })
    expect((await h.core.state()).unlocked).toBe(false)
    expect(h.mock.session.get(automatedSessionKey)).toBe(true)

    // A subframe sending automated: undefined (or another tab sending automated: false) CANNOT clear detection
    expect(await h.ok({ kind: 'fields', fields: loginFields }, content(orbit, 7, 1))).toEqual({
      buttons: false,
      listOnFocus: false,
    })
    expect(
      await h.ok(
        { kind: 'fields', fields: loginFields, automated: false },
        content(otherSite, 8, 0),
      ),
    ).toEqual({ buttons: false, listOnFocus: false })

    // Restart MV3 worker (with worker-level isAutomated === false): sticky session flag keeps vault locked
    h = await h.restart()
    expect((await h.core.state()).unlocked).toBe(false)
    expect(await h.ok<VaultState>({ kind: 'pageState' })).toMatchObject({
      unlocked: false,
      automatedBrowser: true,
    })
    expect(await h.ok<VaultState>({ kind: 'keysState' }, keysTab)).toMatchObject({
      unlocked: false,
      automatedBrowser: true,
    })
    expect(await h.send({ kind: 'createVault', password: 'new strong password 123' })).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })
    expect(await h.send({ kind: 'pinUnlock', pin: '123456' })).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })
    expect(
      await h.send(
        {
          kind: 'unlockWithPasskey',
          credentialId: 'cred-1',
          prfOutput: 'A'.repeat(43),
        },
        unlockTab,
      ),
    ).toEqual({ ok: false, error: 'automatedBrowser' })
    expect(
      await h.send({ kind: 'transferUnlock', password: 'correct horse' }, transferTab),
    ).toEqual({ ok: false, error: 'automatedBrowser' })
    expect(await h.send({ kind: 'account', request: { op: 'devices' } }, accountTab)).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })
    expect(
      await h.ok<PasskeyStart>(
        {
          kind: 'passkeyBegin',
          id: '0'.repeat(32),
          type: 'create',
          conditional: false,
          options: creation(),
        },
        content(orbit, 7, 0),
      ),
    ).toEqual({ outcome: 'fallback' })
  })

  it('refuses pageState/keysState/createVault/passkeyBegin/passkeyPrompt when caller reports automated: true (Item 2)', async () => {
    // 1. Fresh locked vault: createVault with automated: true is refused
    h.done()
    h = await harness({ sample: false, unlocked: false })
    expect(
      await h.send({ kind: 'createVault', password: 'correct horse battery', automated: true }),
    ).toEqual({ ok: false, error: 'automatedBrowser' })
    expect((await h.core.state()).exists).toBe(false)

    // 2. Fresh unlocked vault: keysState({ automated: true }) locks immediately
    h.done()
    h = await harness({ unlocked: true })
    expect(await h.ok<VaultState>({ kind: 'keysState', automated: true }, keysTab)).toMatchObject({
      unlocked: false,
      automatedBrowser: true,
    })
    expect((await h.core.state()).unlocked).toBe(false)

    // 3. Fresh unlocked vault: passkeyBegin({ automated: true }) falls back and locks immediately
    h.done()
    h = await harness({ unlocked: true })
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    expect(
      await h.ok<PasskeyStart>(
        {
          kind: 'passkeyBegin',
          id: '1'.repeat(32),
          type: 'create',
          conditional: false,
          options: creation(),
          automated: true,
        },
        content(orbit, 7, 0),
      ),
    ).toEqual({ outcome: 'fallback' })
    expect((await h.core.state()).unlocked).toBe(false)

    // 4. Open passkey card then trigger automation -> passkeyPrompt reports automatedBrowser and zero choices
    h.done()
    automated = false
    h = await harness({ unlocked: true, isAutomated: () => automated })
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    h.mock.tabReply = (sent) => {
      const kind = (sent.message as { kind: string }).kind
      if (kind === 'passkeyPrompt' || kind === 'passkeyPing') return { ok: true }
      return undefined
    }
    expect(
      await h.ok<PasskeyStart>(
        {
          kind: 'passkeyBegin',
          id: '2'.repeat(32),
          type: 'create',
          conditional: false,
          options: creation(),
        },
        content(orbit, 7, 0),
      ),
    ).toEqual({ outcome: 'pending' })
    const cardMsg = h.mock.sentToTabs.find(
      (sent) => (sent.message as { kind: string }).kind === 'passkeyPrompt',
    )
    const token = (cardMsg?.message as { token: string }).token
    automated = true
    const promptView = await h.ok<PasskeyPrompt | null>(
      { kind: 'passkeyPrompt', tabId: 7, token },
      menuFrame,
    )
    expect(promptView).not.toBeNull()
    expect(promptView?.state.unlocked).toBe(false)
    expect(promptView?.state.automatedBrowser).toBe(true)
    expect(promptView?.choices).toEqual([])
  })

  it('blocks passkey signing and creation when whole-vault passwordReprompt is enabled (Item 3a)', async () => {
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    h.mock.tabReply = (sent) => {
      const kind = (sent.message as { kind: string }).kind
      if (kind === 'passkeyPrompt' || kind === 'passkeyPing') return { ok: true }
      return undefined
    }
    // Create a passkey while reprompt is off so we can test signing too
    await h.ok<PasskeyStart>(
      {
        kind: 'passkeyBegin',
        id: 'a'.repeat(32),
        type: 'create',
        conditional: false,
        options: creation(),
      },
      content(orbit, 7, 0),
    )
    const createToken = (
      h.mock.sentToTabs.find((sent) => (sent.message as { kind: string }).kind === 'passkeyPrompt')
        ?.message as { token: string }
    ).token
    await h.ok({ kind: 'passkeyAnswer', tabId: 7, token: createToken, action: 'save' }, menuFrame)
    const [savedPasskey] = await h.ok<{ id: string }[]>({ kind: 'passkeys' })
    expect(savedPasskey).toBeDefined()

    // Turn whole-vault reprompt ON
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })

    // 1. Passkey creation card carries reprompt: true and refuses action: 'save'
    await h.ok<PasskeyStart>(
      {
        kind: 'passkeyBegin',
        id: 'b'.repeat(32),
        type: 'create',
        conditional: false,
        options: creation(),
      },
      content(orbit, 7, 0),
    )
    const card2Token = (
      h.mock.sentToTabs
        .filter((sent) => (sent.message as { kind: string }).kind === 'passkeyPrompt')
        .at(-1)?.message as { token: string }
    ).token
    const createPrompt = await h.ok<PasskeyPrompt | null>(
      { kind: 'passkeyPrompt', tabId: 7, token: card2Token },
      menuFrame,
    )
    expect(createPrompt?.reprompt).toBe(true)
    expect(
      await h.send(
        { kind: 'passkeyAnswer', tabId: 7, token: card2Token, action: 'save' },
        menuFrame,
      ),
    ).toEqual({ ok: false, error: 'repromptRequired' })

    // 2. Passkey signing card carries reprompt: true and refuses action: 'use'
    await h.ok<PasskeyStart>(
      {
        kind: 'passkeyBegin',
        id: 'c'.repeat(32),
        type: 'get',
        conditional: false,
        options: assertion(),
      },
      content(orbit, 7, 0),
    )
    const signToken = (
      h.mock.sentToTabs
        .filter((sent) => (sent.message as { kind: string }).kind === 'passkeyPrompt')
        .at(-1)?.message as { token: string }
    ).token
    const signPrompt = await h.ok<PasskeyPrompt | null>(
      { kind: 'passkeyPrompt', tabId: 7, token: signToken },
      menuFrame,
    )
    expect(signPrompt?.reprompt).toBe(true)
    expect(
      await h.send(
        {
          kind: 'passkeyAnswer',
          tabId: 7,
          token: signToken,
          action: 'use',
          passkeyId: savedPasskey!.id,
        },
        menuFrame,
      ),
    ).toEqual({ ok: false, error: 'repromptRequired' })

    // Zero new passkeyDone credentials emitted after enabling reprompt
    const doneAfter = h.mock.sentToTabs.filter((sent) => {
      const msg = sent.message as { kind: string; id?: string; result?: { outcome?: string } }
      return (
        msg.kind === 'passkeyDone' &&
        msg.id !== 'a'.repeat(32) &&
        msg.result?.outcome === 'credential'
      )
    })
    expect(doneAfter).toHaveLength(0)
  })

  it('redacts liveCodes/nextCodes and gates nextHotp under per-item and whole-vault re-prompt (Item 3b)', async () => {
    const first = await firstCode()
    const second = await h.ok<CodeView>({
      kind: 'addCodeFromLink',
      otpauth: 'otpauth://hotp/Bank:sam?secret=KRSXG5CTMVRXEZLU&issuer=Bank&counter=1',
    })

    // Per-item reprompt on `second` only -> `first` still polls, `second` is redacted
    await h.ok({ kind: 'setReprompt', ref: { kind: 'otp', id: second.id }, reprompt: true })
    const partialLive = await h.ok<LiveCode[]>({
      kind: 'liveCodes',
      ids: [first.id, second.id],
    })
    expect(partialLive.map((c) => c.id)).toEqual([first.id])
    const partialNext = await h.ok<LiveCode[]>({
      kind: 'nextCodes',
      ids: [first.id, second.id],
    })
    expect(partialNext.map((c) => c.id)).toEqual([first.id])

    // nextHotp blocked without password / wrong password, succeeds with valid password
    expect(await h.send({ kind: 'nextHotp', id: second.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'nextHotp', id: second.id, password: 'wrong' })).toEqual({
      ok: false,
      error: 'wrongPassword',
    })
    const bumped = await h.ok<LiveCode>({
      kind: 'nextHotp',
      id: second.id,
      password: 'correct horse',
    })
    expect(bumped.code).toMatch(/^\d{6}$/)

    // Whole-vault reprompt -> ALL liveCodes/nextCodes redacted without password, returned with valid password
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })
    expect(await h.ok<LiveCode[]>({ kind: 'liveCodes', ids: [first.id, second.id] })).toEqual([])
    expect(await h.ok<LiveCode[]>({ kind: 'nextCodes', ids: [first.id, second.id] })).toEqual([])
    expect(await h.send({ kind: 'liveCodes', ids: [first.id], password: 'wrong' })).toEqual({
      ok: false,
      error: 'wrongPassword',
    })
    const revealed = await h.ok<LiveCode[]>({
      kind: 'liveCodes',
      ids: [first.id],
      password: 'correct horse',
    })
    expect(revealed).toHaveLength(1)
    expect(revealed[0]?.code).toMatch(/^\d{6}$/)
  })

  it('gates backupDetail under per-item and whole-vault re-prompt (Item 3c)', async () => {
    const service = await h.ok<BackupCodeView>({
      kind: 'addBackupService',
      name: 'GitHub',
      text: 'AAAA-BBBB\nCCCC-DDDD',
    })
    await h.ok({
      kind: 'setReprompt',
      ref: { kind: 'backup-codes', id: service.serviceId },
      reprompt: true,
    })

    expect(await h.send({ kind: 'backupDetail', serviceId: service.serviceId })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(
      await h.send({ kind: 'backupDetail', serviceId: service.serviceId, password: 'wrong' }),
    ).toEqual({ ok: false, error: 'wrongPassword' })
    const detail = await h.ok<BackupDetail>({
      kind: 'backupDetail',
      serviceId: service.serviceId,
      password: 'correct horse',
    })
    expect(detail.codes).toHaveLength(2)
  })

  it('gates revealFile, openItemFile, addAttachments, and removeAttachment so note plaintext and files cannot leak (Item 3d)', async () => {
    const note = await h.ok<NoteView>({
      kind: 'saveNote',
      id: null,
      input: { title: 'Secret Note', text: 'TOP-SECRET-NOTE-TEXT', reprompt: true },
    })
    const staged1 = await h.ok<{ handle: string }>(
      { kind: 'stageItemFile', data: btoa('hello file') },
      filesTab,
    )
    // addAttachments returns NoteFull (plaintext text!): must block without password
    expect(
      await h.send(
        {
          kind: 'addAttachments',
          noteId: note.id,
          files: [{ handle: staged1.handle, name: 'doc.txt', type: 'text/plain' }],
        },
        filesTab,
      ),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await h.send(
        {
          kind: 'addAttachments',
          noteId: note.id,
          files: [{ handle: staged1.handle, name: 'doc.txt', type: 'text/plain' }],
          password: 'wrong',
        },
        filesTab,
      ),
    ).toEqual({ ok: false, error: 'wrongPassword' })

    const attached = await h.ok<NoteFull>(
      {
        kind: 'addAttachments',
        noteId: note.id,
        files: [{ handle: staged1.handle, name: 'doc.txt', type: 'text/plain' }],
        password: 'correct horse',
      },
      filesTab,
    )
    const attachmentId = attached.attachments[0]!.id

    // openItemFile on protected note attachment requires password
    expect(
      await h.send({
        kind: 'openItemFile',
        ref: { kind: 'note', id: note.id },
        attachmentId,
      }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    const opened = await h.ok<{ handle: string }>({
      kind: 'openItemFile',
      ref: { kind: 'note', id: note.id },
      attachmentId,
      password: 'correct horse',
    })
    await h.ok({ kind: 'closeOpened', handle: opened.handle })

    // removeAttachment returns NoteFull: requires password
    expect(await h.send({ kind: 'removeAttachment', noteId: note.id, attachmentId })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    await h.ok({
      kind: 'removeAttachment',
      noteId: note.id,
      attachmentId,
      password: 'correct horse',
    })

    // File item under whole-vault reprompt: revealFile and openItemFile require password
    const staged2 = await h.ok<{ handle: string }>(
      { kind: 'stageItemFile', data: btoa('vault file bytes') },
      filesTab,
    )
    const savedFile = await h.ok<FileView>(
      {
        kind: 'saveFile',
        id: null,
        input: {
          name: 'Tax Return',
          notes: 'private file note',
          staged: { handle: staged2.handle, name: 'tax.pdf', type: 'application/pdf' },
        },
      },
      filesTab,
    )
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })
    expect(await h.send({ kind: 'revealFile', id: savedFile.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'openItemFile', ref: { kind: 'file', id: savedFile.id } })).toEqual(
      { ok: false, error: 'repromptRequired' },
    )
    const revealed = await h.ok<FileFull>({
      kind: 'revealFile',
      id: savedFile.id,
      password: 'correct horse',
    })
    expect(revealed.notes).toBe('private file note')
  })

  it('prevents duplicateMerge from stripping per-item re-prompt and requires vault password (Item 3e)', async () => {
    const a = await h.ok<LoginView>({
      kind: 'saveLogin',
      id: null,
      input: {
        name: 'Dup Bank Protected',
        username: 'alice@bank.example',
        password: 'bank-password-1',
        websites: ['bank.example'],
        reprompt: true,
      },
    })
    const b = await h.ok<LoginView>({
      kind: 'saveLogin',
      id: null,
      input: {
        name: 'Dup Bank Unprotected',
        username: 'alice@bank.example',
        password: 'bank-password-2',
        websites: ['bank.example'],
      },
    })

    const dups = await h.ok<DuplicatesView>({ kind: 'duplicates' })
    const group = dups.groups.find(
      (g) => g.items.some((i) => i.id === a.id) && g.items.some((i) => i.id === b.id),
    )
    expect(group).toBeDefined()

    // Trying to merge the protected login into the unprotected `b` without password is blocked
    expect(
      await h.send({
        kind: 'duplicateMerge',
        key: group!.key,
        keptId: b.id,
        picks: { password: a.id },
      }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(
      await h.send({
        kind: 'duplicateMerge',
        key: group!.key,
        keptId: b.id,
        picks: { password: a.id },
        password: 'wrong',
      }),
    ).toEqual({ ok: false, error: 'wrongPassword' })

    // Merging with valid password succeeds AND propagates reprompt: true onto surviving `b`
    await h.ok({
      kind: 'duplicateMerge',
      key: group!.key,
      keptId: b.id,
      picks: { password: a.id },
      password: 'correct horse',
    })
    const surviving = (await h.ok<LoginView[]>({ kind: 'logins' })).find((l) => l.id === b.id)
    expect(surviving?.reprompt).toBe(true)
    expect(await h.send({ kind: 'showPassword', id: b.id })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
  })

  it('gates keys, recentPasswords, copy generated, heldContent/keptBack/spaceHeldContent, and sends endpoints under whole-vault re-prompt (Item 3f)', async () => {
    // Prepare a PGP key, SSH key, encrypted message, recent password, and Send before turning reprompt ON
    const ssh = await h.ok<KeyView>({
      kind: 'generateKey',
      input: { kind: 'ssh', algorithm: 'ed25519', name: 'deploy-key' },
    })
    const pgp = await h.ok<KeyView>({
      kind: 'generateKey',
      input: {
        kind: 'pgp',
        type: 'ed25519',
        name: 'Ada',
        email: 'ada@example.org',
        expiresInYears: 2,
      },
    })
    const encrypted = await h.ok<PgpEncrypted>({
      kind: 'pgpEncrypt',
      data: { text: 'classified message' },
      contactIds: [],
      keyIds: [pgp.id],
    })
    await h.ok({
      kind: 'rememberGenerated',
      value: 'GenPass-991!',
      what: 'password',
      site: 'example.com',
    })

    // Enable Klavidor Server sync in fake core for Sends
    h.core.disk.sync = {
      place: 'kemlock',
      server: 'https://sync.example',
      account: 'sam@example.com',
      running: false,
    }
    const madeTextSend = await h.ok<{ ok: true; value: { id: string } }>(
      {
        kind: 'sendMake',
        input: {
          kind: 'text',
          name: 'Note Send',
          text: 'send-secret',
          notes: '',
          deleteInDays: 7,
          hideEmail: false,
        },
      },
      sendsTab,
    )
    const sendId = madeTextSend.value.id
    const linkResp = await h.core.sendsLink(sendId)
    expect(linkResp.ok).toBe(true)
    const openedSend = await h.ok<{ ok: true; value: { handle: string } }>(
      { kind: 'sendOpen', link: (linkResp as { ok: true; value: string }).value },
      sendsTab,
    )
    const recvHandle = openedSend.value.handle

    // Turn whole-vault reprompt ON
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })

    // Keys endpoints blocked without password
    expect(await h.send({ kind: 'exportKey', id: ssh.id, purpose: 'show' }, keysTab)).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'copyKey', id: ssh.id }, keysTab)).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(
      await h.send({ kind: 'sshSign', keyId: ssh.id, namespace: 'file', text: 'hello' }, keysTab),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    expect(await h.send({ kind: 'pgpSign', keyId: pgp.id, text: 'hello' }, keysTab)).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'pgpDecrypt', ...encrypted }, keysTab)).toEqual({
      ok: false,
      error: 'repromptRequired',
    })

    // Keys endpoints succeed with valid password
    await h.ok(
      { kind: 'exportKey', id: ssh.id, purpose: 'show', password: 'correct horse' },
      keysTab,
    )
    await h.ok({ kind: 'copyKey', id: ssh.id, password: 'correct horse' }, keysTab)
    await h.ok(
      {
        kind: 'sshSign',
        keyId: ssh.id,
        namespace: 'file',
        text: 'hello',
        password: 'correct horse',
      },
      keysTab,
    )
    await h.ok(
      { kind: 'pgpSign', keyId: pgp.id, text: 'hello', password: 'correct horse' },
      keysTab,
    )
    await h.ok({ kind: 'pgpDecrypt', ...encrypted, password: 'correct horse' }, keysTab)

    // recentPasswords & copy({ what: 'generated' })
    expect(await h.send({ kind: 'recentPasswords' })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(
      await h.send({ kind: 'copy', what: 'generated', id: '', value: 'GenPass-991!' }),
    ).toEqual({ ok: false, error: 'repromptRequired' })
    const recents = await h.ok<{ value: string }[]>({
      kind: 'recentPasswords',
      password: 'correct horse',
    })
    expect(recents.some((r) => r.value === 'GenPass-991!')).toBe(true)
    await h.ok({
      kind: 'copy',
      what: 'generated',
      id: '',
      value: 'GenPass-991!',
      password: 'correct horse',
    })

    // heldContent, keptBack, spaceHeldContent
    expect(await h.send({ kind: 'heldContent', item: 'item-1' })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    h.core.keptBackBy = {
      notKept: [{ server: 's1', count: 1, items: [{ id: 'orbit', name: 'Orbit Cloud' }] }],
      lost: [
        {
          id: 'l1',
          name: 'Bank',
          rows: [{ field: 'password', value: 'old-secret', secret: true }],
          current: [{ field: 'password', value: 'new-secret', secret: true }],
        },
      ],
    }
    // The counts and names are told without the password; what the items held is not
    expect(await h.ok({ kind: 'keptBack' })).toEqual({
      notKept: h.core.keptBackBy.notKept,
      lost: [{ id: 'l1', name: 'Bank', rows: [], withheld: true, current: [] }],
    })
    expect(await h.send({ kind: 'keptBack', contents: true })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'spaceHeldContent', id: 'space-1', item: 'item-1' })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.ok({ kind: 'keptBack', contents: true, password: 'correct horse' })).toEqual(
      h.core.keptBackBy,
    )

    // Sends endpoints: sendCopyLink, sendQr, sendCopyText, sendReadFile
    expect(await h.send({ kind: 'sendCopyLink', id: sendId })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'sendQr', id: sendId })).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'sendCopyText', handle: recvHandle }, sendsTab)).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    expect(await h.send({ kind: 'sendReadFile', handle: recvHandle, index: 0 }, sendsTab)).toEqual({
      ok: false,
      error: 'repromptRequired',
    })
    await h.ok({ kind: 'sendCopyLink', id: sendId, password: 'correct horse' })
    await h.ok({ kind: 'sendQr', id: sendId, password: 'correct horse' })
    await h.ok({ kind: 'sendCopyText', handle: recvHandle, password: 'correct horse' }, sendsTab)
  })

  it('closes the concurrent unlock + automation TOCTOU race so vault never opens (Item 4)', async () => {
    await h.ok({ kind: 'lock' })
    const realUnlock = h.core.unlock.bind(h.core)
    let releaseUnlock!: () => void
    const unlockWaiting = new Promise<void>((resolve) => {
      releaseUnlock = resolve
    })
    vi.spyOn(h.core, 'unlock').mockImplementationOnce(async (pw: string) => {
      await unlockWaiting
      return realUnlock(pw)
    })

    // Start unlock while automation is still false
    const unlockPromise = h.send({ kind: 'unlock', password: 'correct horse' })
    await Promise.resolve()

    // Automation signal arrives while scrypt unlock is still in flight
    await h.ok({ kind: 'fields', fields: loginFields, automated: true }, content(orbit, 7, 0))
    releaseUnlock()

    expect(await unlockPromise).toEqual({ ok: false, error: 'automatedBrowser' })
    expect((await h.core.state()).unlocked).toBe(false)
    expect(h.mock.session.has('kemlock_session')).toBe(false)
  })

  it('immediately clears clipboard and session PIN on automation lock and on MV3 restore (Item 5)', async () => {
    const login = await firstLogin()
    // Copy secret to clipboard and set a session PIN
    await h.ok({ kind: 'copy', what: 'password', id: login.id })
    expect(h.clipboard.text).not.toBe('')
    await h.ok({ kind: 'pinSet', password: 'correct horse', pin: '482916' })
    expect(h.mock.session.has(pinSessionKey)).toBe(true)

    // Automation signal arrives -> clipboard and PIN are wiped immediately (without advancing timers!)
    await h.ok({ kind: 'fields', fields: loginFields, automated: true }, content(orbit, 7, 0))
    expect((await h.core.state()).unlocked).toBe(false)
    expect(h.clipboard.text).toBe('')
    expect(h.mock.session.has(pinSessionKey)).toBe(false)

    // Even if a stale PIN + clipboard record somehow existed in session storage on MV3 restart, restore() wipes both
    h.clipboard.text = 'stale-secret'
    await h.mock.session.set(pinSessionKey, {
      blob: 'fake-pin-wrap:482916',
      tries: 0,
      until: Date.now() + 60_000,
      seen: Date.now(),
    })
    h = await h.restart()
    expect(h.mock.session.has(pinSessionKey)).toBe(false)
    expect((await h.core.state()).unlocked).toBe(false)
  })

  it('probes offscreen navigator.webdriver before restoring neverKey in MV3 service workers (KB-N02)', async () => {
    // Seed a `neverKey` copy on disk (equivalent to an earlier unlocked session with "Never lock" enabled)
    const blob = await h.core.exportSession()
    const disk = h.core.disk
    const mock = h.mock
    mock.local.set(neverKey, { blob, key: 'test-never-key' })

    // Case 1: offscreen probe reports automated === true -> stays locked and marks session automated
    mock.session.clear()
    mock.offscreenAutomated = true
    const automatedBg = await harness({ disk, mock, unlocked: false })
    expect((await automatedBg.core.state()).unlocked).toBe(false)
    expect(mock.session.get(automatedSessionKey)).toBe(true)
    expect(mock.local.has(neverKey)).toBe(true)

    // Case 2: probe is inconclusive (null, e.g. offscreen unavailable) -> defers auto-unlock without deleting neverKey
    mock.session.clear()
    mock.offscreenAutomated = false
    const deferredBg = await harness({
      disk,
      mock,
      unlocked: false,
      probeAutomation: async () => null,
    })
    expect((await deferredBg.core.state()).unlocked).toBe(false)
    expect(mock.local.has(neverKey)).toBe(true)

    // Case 3: offscreen probe confirms non-automated (false) -> neverKey auto-unlock succeeds
    mock.session.clear()
    mock.offscreenAutomated = false
    const confirmedBg = await harness({ disk, mock, unlocked: false })
    expect((await confirmedBg.core.state()).unlocked).toBe(true)
  })

  it('asks no offscreen document unless the build gives the probe (Firefox has none)', async () => {
    const { mock } = h
    mock.local.set(neverKey, { blob: await h.core.exportSession(), key: 'test-never-key' })
    mock.session.clear()
    mock.runtimeMessages.length = 0
    const core = new FakeCore({ disk: h.core.disk, now: () => Date.now() })
    await createBackground(core, { now: () => Date.now(), clipboard: new MemoryClipboard() })
    expect(mock.runtimeMessages).toEqual([])
    expect(mock.offscreen.created).toBe(0)
    expect((await core.state()).unlocked).toBe(false)
  })

  it('locks and refuses fill when contextTarget/focusTarget or transfer/preview report automated: true (KB-N02)', async () => {
    // 1. Right-click contextTarget reporting automated: true refuses fill and locks vault
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    h.mock.tabReply = (sent) => {
      const { kind } = sent.message as { kind: string }
      return kind === 'contextTarget'
        ? { fieldId: 'u', kind: 'username', automated: true }
        : undefined
    }
    await h.bg.onMenuClicked(
      {
        menuItemId: 'klavidor-fill-login',
        pageUrl: orbit,
        frameId: 0,
      } as chrome.contextMenus.OnClickData,
      h.mock.tabs.get(7) as chrome.tabs.Tab,
    )
    expect(fills(h)).toHaveLength(0)
    expect((await h.core.state()).unlocked).toBe(false)

    // 2. transferExportInfo & openItemFile reporting automated: true lock vault and refuse with automatedBrowser
    h.done()
    h = await harness({ unlocked: true, isAutomated: () => false })
    const transferTab = {
      id: 'klavidorid',
      url: 'chrome-extension://klavidorid/src/transfer/index.html',
      origin: 'chrome-extension://klavidorid',
    }
    expect(await h.send({ kind: 'transferExportInfo', automated: true }, transferTab)).toEqual({
      ok: false,
      error: 'automatedBrowser',
    })
    expect((await h.core.state()).unlocked).toBe(false)

    h.done()
    h = await harness({ unlocked: true, isAutomated: () => false })
    const previewTab = {
      id: 'klavidorid',
      url: 'chrome-extension://klavidorid/src/preview/index.html',
      origin: 'chrome-extension://klavidorid',
    }
    expect(
      await h.send(
        { kind: 'openItemFile', ref: { kind: 'file', id: 'f1' }, automated: true },
        previewTab,
      ),
    ).toEqual({ ok: false, error: 'automatedBrowser' })
    expect((await h.core.state()).unlocked).toBe(false)
  })
})

describe('master-password re-prompt (who the vault is shared with, and where it syncs)', () => {
  const server = 'https://sync.example'
  const refused = { ok: false, error: 'repromptRequired' }
  const wrong = { ok: false, error: 'wrongPassword' }
  const step = async () => ({ step: 'firstSync' as const, adds: 0, removes: 0 })
  /** The core's own steps for each, watched: none may run before the password is given. */
  const watched = () => {
    const core = h.core as unknown as CoreApi
    return {
      spaceInvite: (core.spaceInvite = vi.fn(async () => undefined)),
      spaceConfirm: (core.spaceConfirm = vi.fn(async () => undefined)),
      spaceGrant: (core.spaceGrant = vi.fn(async () => undefined)),
      spaceRole: (core.spaceRole = vi.fn(async () => undefined)),
      moveItem: (core.moveItem = vi.fn(async (_kind: string, id: string) => id)),
      signOut: (core.signOut = vi.fn(async () => null)),
      signInKlavidor: (core.signInKlavidor = vi.fn(step)),
      signInKlavidorSso: (core.signInKlavidorSso = vi.fn(step)),
      signInKlavidorPasskey: (core.signInKlavidorPasskey = vi.fn(step)),
      signInWebdav: (core.signInWebdav = vi.fn(step)),
    }
  }
  /** Each message, and the name its vault password goes by (a sign-in already has a `password` of its own). */
  const messages = [
    [{ kind: 'spaceInvite', id: 's1', email: 'a@example.com', role: 'member' }, 'password'],
    [{ kind: 'spaceConfirm', id: 's1', member: 'm1', digits: '11111' }, 'password'],
    [
      { kind: 'spaceGrant', id: 's1', collection: 'c1', member: 'm1', permission: 'view' },
      'password',
    ],
    [{ kind: 'spaceRole', id: 's1', member: 'm1', role: 'admin' }, 'password'],
    [{ kind: 'moveItem', itemKind: 'login', id: 'l1', space: 's1' }, 'password'],
    [{ kind: 'signOut' }, 'repromptPassword'],
    [
      { kind: 'signInKlavidor', server, email: 'a@example.com', password: 'theirs' },
      'repromptPassword',
    ],
    [{ kind: 'signInKlavidorSso', server }, 'repromptPassword'],
    [{ kind: 'signInKlavidorPasskey', server }, 'repromptPassword'],
    [
      { kind: 'signInWebdav', folder: server, username: 'a', password: 'theirs' },
      'repromptPassword',
    ],
  ] as const

  it.each(messages)('asks for the vault password before $kind', async (message, field) => {
    const core = watched()[message.kind]
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })

    expect(await h.send(message)).toEqual(refused)
    expect(await h.send({ ...message, [field]: 'not the password' })).toEqual(wrong)
    expect(core).not.toHaveBeenCalled()

    await h.ok({ ...message, [field]: 'correct horse' })
    expect(core).toHaveBeenCalledOnce()
  })

  it.each(messages)('asks nothing before $kind while the setting is off', async (message) => {
    const core = watched()[message.kind]
    await h.ok(message)
    expect(core).toHaveBeenCalledOnce()
  })

  it('asks before an item that wants the password itself is moved', async () => {
    const login = await firstLogin()
    const { moveItem } = watched()
    await h.ok({ kind: 'setReprompt', ref: { kind: 'login', id: login.id }, reprompt: true })
    const move = { kind: 'moveItem', itemKind: 'login', id: login.id, space: 's1' } as const

    expect(await h.send(move)).toEqual(refused)
    expect(moveItem).not.toHaveBeenCalled()
    await h.ok({ ...move, password: 'correct horse' })
    expect(moveItem).toHaveBeenCalledOnce()
  })

  it('asks before an account is made for this vault', async () => {
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })
    const account = vi.spyOn(h.core, 'account')
    const request = {
      op: 'register',
      server,
      email: 'a@example.com',
      name: 'A',
      password: 'theirs',
      lastGroup: 'ABCD',
    }
    expect(await h.send({ kind: 'account', request })).toEqual(refused)
    expect(account).not.toHaveBeenCalled()
  })
})
