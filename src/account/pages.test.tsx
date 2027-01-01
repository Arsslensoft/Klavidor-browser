// @vitest-environment jsdom
// The account page's panels rendered over a mocked `account`: what a person sees and presses, and what the page then asks of the core.
import type * as SendModule from './send'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FakeAccount,
  fakeFingerprint,
  fakeLastGroup,
  fakePassword,
  fakePhrase,
  fakeProof,
} from '../background/core/fake-account'
import type { AccountRequest, VaultKeyResult } from '../shared/account'
import { ToastProvider } from '../shared/ui/components'
import { lockChannel, type LockChannel } from '../shared/vault-lock-testing'
import { flushFrames, frameStubs, makeGetMessage } from '../setup/testkit'
import { App } from './App'
import { account, AccountError } from './send'
import { withReprompt } from '../popup/reprompt'

vi.mock('./send', async (original) => ({
  ...(await original<typeof SendModule>()),
  account: vi.fn(),
}))

const root = join(import.meta.dirname, '..', '..')
const read = (file: string): Record<string, string> =>
  JSON.parse(readFileSync(join(root, file), 'utf8')) as Record<string, string>
const messages = {
  ...read('locales/parts/account.en.json'),
  ...read('locales/parts/secretkey.en.json'),
  ...read('locales/app/en.json'),
}

let fake: FakeAccount
let container: HTMLElement
let asked: AccountRequest[]
let failure: string | undefined
let profileGate: Promise<void> | undefined
let channel: LockChannel

beforeEach(() => {
  fake = new FakeAccount(() => Date.now())
  asked = []
  failure = undefined
  profileGate = undefined
  vi.mocked(account).mockReset()
  vi.mocked(account).mockImplementation(((op: string, args?: object) => {
    const request = { op, ...(args ?? {}) } as AccountRequest
    asked.push(request)
    if (failure !== undefined) return Promise.reject(new AccountError(failure))
    const gate = op === 'profile' ? profileGate : undefined
    return (gate ?? Promise.resolve())
      .then(() => fake.call(request))
      .catch((error: Error) => Promise.reject(new AccountError(error.message)))
  }) as never)
  channel = lockChannel('klavidorid')
  vi.stubGlobal('chrome', {
    i18n: { getMessage: makeGetMessage(messages), getUILanguage: () => 'en' },
    tabs: { create: vi.fn() },
    // The password meter asks the background itself: a password of one repeated word is weak here
    runtime: {
      ...channel.runtime,
      sendMessage: vi.fn(async (message: { kind: string; password?: string }) => {
        if (message.kind !== 'passwordStrength') throw new Error(`unexpected ${message.kind}`)
        const score = /^(.+?)\1+$/.test(message.password ?? '') ? 1 : 4
        return { ok: true, value: { score, guessesLog10: 9 } }
      }),
    },
  })
  vi.stubGlobal('print', vi.fn())
  for (const [name, value] of Object.entries(frameStubs())) vi.stubGlobal(name, value)
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(async () => {
  vi.useRealTimers()
  await act(() => {
    render(null, container)
  })
  await flushFrames()
  container.remove()
  window.history.replaceState(null, '', '#')
  vi.unstubAllGlobals()
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve()
  })

const open = async (hash = '') => {
  window.history.replaceState(null, '', `#${hash}`)
  await act(() => {
    render(
      <ToastProvider>
        <App />
      </ToastProvider>,
      container,
    )
  })
  await settle()
}

const text = () => container.textContent ?? ''

const button = (label: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').trim().startsWith(label),
  )
  if (found === undefined) throw new Error(`no button "${label}" in: ${text()}`)
  return found
}

const click = async (label: string) => {
  await act(() => {
    button(label).click()
  })
  await settle()
}

const type = async (label: string, value: string) => {
  const found = [...container.querySelectorAll('label')].find(
    (l) => l.htmlFor !== '' && (l.textContent ?? '').startsWith(label),
  )
  const input = found === undefined ? null : document.getElementById(found.htmlFor)
  if (input === null) throw new Error(`no field "${label}" in: ${text()}`)
  await act(() => {
    ;(input as HTMLInputElement).value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // A new password's score is asked of the background
  await settle()
}

/** Types into the last field whose label starts with [label]: the proof's, when the panel's own field has the same word. */
const typeLast = async (label: string, value: string) => {
  const found = [...container.querySelectorAll('label')].filter(
    (l) => l.htmlFor !== '' && (l.textContent ?? '').startsWith(label),
  )
  const last = found.at(-1)
  const input = last === undefined ? null : document.getElementById(last.htmlFor)
  if (input === null) throw new Error(`no field "${label}" in: ${text()}`)
  await act(() => {
    ;(input as HTMLInputElement).value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const sentOps = () => asked.map((request) => request.op)

/** Presses the last button that starts with [label]: the panel's own, when the row that opened it has the same word. */
const clickLast = async (label: string) => {
  const found = [...container.querySelectorAll('button')].filter((b) =>
    (b.textContent ?? '').trim().startsWith(label),
  )
  const last = found.at(-1)
  if (last === undefined) throw new Error(`no button "${label}" in: ${text()}`)
  await act(() => {
    last.click()
  })
  await settle()
}

/** Closes the page and opens it again, so what it loaded is read afresh. */
const reopen = async (hash = '') => {
  await act(() => {
    render(null, container)
  })
  await open(hash)
}

describe('the approvals', () => {
  it('say none are waiting', async () => {
    await open('approvals')
    expect(text()).toContain('No device is waiting')
  })

  it('say when this device’s clock is wrong', async () => {
    fake.state.clockWrong = true
    await open('approvals')
    expect(text()).toContain('clock is wrong')
  })

  /** The five words of the new device, typed. */
  const typeWords = async (words: string[] = fakePhrase) => {
    for (const [at, word] of words.entries()) await type(`Word ${at + 1}`, word)
  }

  it('ask for all five words of the new device, never show them, and approve when they match', async () => {
    fake.addApproval({ id: 'r1', deviceName: 'Klavidor · Firefox' })
    await open('approvals')
    expect(text()).toContain('Klavidor · Firefox')
    for (const word of fakePhrase) expect(text()).not.toContain(word)
    await typeWords(['badge', 'fresh', 'jolly', 'moss'])
    expect(button('Approve').disabled).toBe(true)
    await type('Word 5', ' Quartz ')
    await click('Approve')
    expect(asked.find((request) => request.op === 'approve')).toEqual({
      op: 'approve',
      id: 'r1',
      words: ['badge', 'fresh', 'jolly', 'moss', 'Quartz'],
    })
    expect(fake.state.approvals).toEqual([])
  })

  it('offer the words of the public list once three letters are typed', async () => {
    fake.addApproval({ id: 'r1' })
    await open('approvals')
    await type('Word 1', 'ba')
    expect(sentOps()).not.toContain('approvalCompletions')
    await type('Word 1', 'bad')
    expect(button('badger').disabled).toBe(false)
    // Read out as they come, and choosing one goes on to the next field
    expect(button('badger').closest('[aria-live="polite"]')).not.toBeNull()
    await click('badge')
    expect(text()).not.toContain('badger')
    const fields = [...container.querySelectorAll<HTMLInputElement>('.request input')]
    expect(document.activeElement).toBe(fields[1])
  })

  it('head a request with its kind of app, its own name beneath, and do without one', async () => {
    fake.addApproval({ id: 'r1', deviceName: 'fresh quartz', deviceKind: 'kemlock-android' })
    fake.addApproval({ id: 'r2', deviceName: null })
    await open('approvals')
    const heads = [...container.querySelectorAll('.request-head .strong')].map((e) => e.textContent)
    expect(heads).toEqual(['Klavidor for Android', 'Klavidor for browsers'])
    expect(text()).toContain('It calls itself “fresh quartz”.')
    expect(text().match(/It calls itself/g)).toHaveLength(1)
  })

  it('count the wrong words down and deny the request at the third try', async () => {
    fake.addApproval({ id: 'r1' })
    await open('approvals')
    await typeWords(['moss', 'moss', 'moss', 'moss', 'moss'])
    await click('Approve')
    expect(text()).toContain("Those aren't the words")
    expect(text()).toContain('Wrong tries left: 2')
    await click('Approve')
    await click('Approve')
    expect(fake.state.approvals).toEqual([])
    expect(text()).toContain('the request was denied')
  })

  it('send the fresh proof a server asks with an approval', async () => {
    fake.state.approvalProof = true
    fake.addApproval({ id: 'r1' })
    await open('approvals')
    await typeWords()
    expect(button('Approve').disabled).toBe(true)
    await typeLast('Master password', fakePassword)
    await click('Approve')
    expect(asked.find((request) => request.op === 'approve')).toEqual({
      op: 'approve',
      id: 'r1',
      words: fakePhrase,
      password: fakePassword,
    })
    expect(fake.state.approvals).toEqual([])
  })

  it('cannot approve a request that has no key, and can still deny it', async () => {
    fake.addApproval({ id: 'r1', canApprove: false })
    await open('approvals')
    expect(text()).toContain("can't be approved from here")
    expect(button('Approve').disabled).toBe(true)
    await click('Deny')
    expect(asked.some((request) => request.op === 'deny')).toBe(true)
  })

  it('say that a request which changed was denied', async () => {
    fake.addApproval({ id: 'r1', canApprove: false, keyChanged: true, triesLeft: 0 })
    await open('approvals')
    expect(text()).toContain('changed after you first saw it')
    expect(button('Approve').disabled).toBe(true)
  })
})

describe('the devices', () => {
  it('keep the name each signed in with, from before the rename or after it', async () => {
    fake.state.devices = fake.state.devices.map((d) =>
      d.current ? d : { ...d, name: 'Klavidor · Firefox' },
    )
    await open('devices')
    expect(text()).toContain('Klavidor · Chrome')
    expect(text()).toContain('Klavidor · Firefox')
  })

  it('name the device that approved another, and sign out both', async () => {
    fake.state.devices = [
      ...fake.state.devices,
      {
        id: 'device-new',
        name: 'Klavidor · Firefox',
        kind: 'kemlock-browser',
        current: false,
        trusted: false,
        createdAt: Date.now(),
        lastSeen: Date.now(),
        approvedBy: 'device-phone',
      },
    ]
    await open('devices')
    expect(text()).toContain('Approved by Klavidor on Pixel 9')
    await click('Sign out both')
    await clickLast('Sign out both')
    expect(fake.state.devices.map((d) => d.id)).toEqual(['device-this'])
  })

  it('are listed, and another one is signed out after a question', async () => {
    await open('devices')
    expect(text()).toContain('Klavidor · Chrome')
    expect(text()).toContain('This browser')
    expect(text()).toContain('Klavidor on Pixel 9')
    // This browser has no Sign out of its own
    expect(
      [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Sign out'),
    ).toHaveLength(1)
    await click('Sign out')
    expect(text()).toContain('Sign out Klavidor on Pixel 9?')
    expect(sentOps()).not.toContain('signOutDevice')
    const confirm = [...container.querySelectorAll('.confirm button')].find(
      (b) => b.textContent === 'Sign out',
    ) as HTMLButtonElement
    await act(() => {
      confirm.click()
    })
    await settle()
    expect(asked).toContainEqual({ op: 'signOutDevice', deviceId: 'device-phone' })
    expect(container.querySelectorAll('.item')).toHaveLength(1)
  })
})

describe('emergency access', () => {
  it('names a contact, and confirms them only after the fingerprint is shown', async () => {
    await open('emergency')
    await click('Add a contact')
    await type('Their email', 'ada@example.com')
    await click('Send the invitation')
    expect(asked).toContainEqual({
      op: 'emergencyInvite',
      email: 'ada@example.com',
      kind: 'view',
      waitDays: 7,
    })
    expect(text()).toContain('ada@example.com')
    // The contact accepts (the fake is one account on both sides)
    const [grant] = fake.state.trusted
    await fake.call({ op: 'emergencyStep', id: grant!.grant.id, step: 'accept' })
    await reopen('emergency')
    expect(text()).toContain('Needs confirming')
    await click('Confirm')
    const groups = fakeFingerprint('ada@example.com').split(' ')
    // Four of the twelve groups are left out, to be read out by the contact and typed
    expect(text().split('.....')).toHaveLength(5)
    expect(sentOps()).not.toContain('emergencyConfirm')
    expect(button('The numbers match').disabled).toBe(true)
    for (const label of [...container.querySelectorAll('label')]) {
      const number = /^Group (\d+)$/.exec(label.textContent?.trim() ?? '')?.[1]
      if (number !== undefined) await type(`Group ${number}`, groups[Number(number) - 1]!)
    }
    await click('The numbers match')
    expect(asked).toContainEqual({
      op: 'emergencyConfirm',
      id: grant!.grant.id,
      fingerprint: fakeFingerprint('ada@example.com'),
    })
    expect(fake.state.trusted[0]!.grant.state).toBe('confirmed')
  })

  it('says that an address is not known, and never shows an empty line for it', async () => {
    const grant = {
      grantorId: 'me',
      granteeId: 'ada',
      kind: 'view' as const,
      waitDays: 7,
      state: 'confirmed' as const,
      recoveryInitiatedAt: null,
      dueAt: null,
      createdAt: '2026-12-26T00:00:00Z',
    }
    fake.state.trusted = [
      { grant: { ...grant, id: 'g1', granteeEmail: '' }, grantorEmail: null, hasKeys: true },
    ]
    fake.state.grantors = [
      {
        grant: { ...grant, id: 'g2', grantorId: 'their-id', granteeEmail: '' },
        grantorEmail: null,
        hasKeys: true,
      },
    ]
    await open('emergency')
    expect(
      [...container.querySelectorAll('.names .strong')].map((name) => name.textContent),
    ).toEqual(['Address not known', 'Address not known'])
    expect(text()).not.toContain('their-id')
  })

  it('approves before the wait ends only after saying what it gives, with a fresh proof', async () => {
    const view = {
      grant: {
        id: 'g1',
        grantorId: 'me',
        granteeEmail: 'ada@example.com',
        granteeId: 'ada',
        kind: 'view' as const,
        waitDays: 7,
        state: 'recovery-initiated' as const,
        recoveryInitiatedAt: new Date().toISOString(),
        dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        createdAt: new Date().toISOString(),
      },
      grantorEmail: null,
      hasKeys: true,
    }
    fake.state.trusted.push(view)
    await open('emergency')
    expect(text()).toContain('Asked for access')
    expect(text()).toContain('3 d left')
    await click('Approve')
    expect(text()).toContain('gets access to your vault at once')
    expect(sentOps()).not.toContain('emergencyStep')
    await type('Master password', fakePassword)
    await click('Approve now')
    expect(asked).toContainEqual({
      op: 'emergencyStep',
      id: 'g1',
      step: 'approve',
      password: fakePassword,
    })
    expect(fake.state.trusted[0]!.grant.state).toBe('approved')
  })

  it('tells a contact that an ended wait still needs a warning to reach the owner', async () => {
    const view = {
      grant: {
        id: 'g3',
        grantorId: 'ben',
        granteeEmail: 'me@example.com',
        granteeId: 'me',
        kind: 'view' as const,
        waitDays: 1,
        state: 'recovery-initiated' as const,
        recoveryInitiatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        dueAt: new Date(Date.now() - 86_400_000).toISOString(),
        ownerTold: false,
        createdAt: new Date().toISOString(),
      },
      grantorEmail: 'ben@example.com',
      hasKeys: false,
    }
    fake.state.grantors.push(view)
    await open('emergency')
    expect(text()).toContain('Access opens a day after a warning has reached the owner.')
    view.grant.ownerTold = true
    await reopen('emergency')
    expect(text()).not.toContain('a day after a warning has reached')
    expect(text()).toContain('can be approved from')
  })

  it('lets a contact accept, ask, and fetch the key, and says whether it opens', async () => {
    fake.state.grantors.push({
      grant: {
        id: 'g2',
        grantorId: 'ben',
        granteeEmail: 'me@example.com',
        granteeId: 'me',
        kind: 'view',
        waitDays: 1,
        state: 'invited',
        recoveryInitiatedAt: null,
        dueAt: null,
        createdAt: new Date().toISOString(),
      },
      grantorEmail: 'ben@example.com',
      hasKeys: false,
    })
    await open('emergency')
    expect(text()).toContain('ben@example.com')
    await click('Accept')
    // A grant is confirmed by the grantor, who is the other account: the fake walks it on
    const grant = fake.state.grantors[0]!.grant
    grant.state = 'approved'
    await reopen('emergency')
    await click('Get the key')
    expect(asked).toContainEqual({ op: 'emergencyKey', id: 'g2' })
    expect(text()).toContain("ben@example.com's key was released")
    expect(text()).toContain('Open the web vault')
  })
})

describe('the account’s own fingerprint', () => {
  it('numbers the twelve groups, which the device being approved asks for by number', async () => {
    await open('approvals')
    const groups = [...container.querySelectorAll('.fingerprint.numbered li')]
    expect(groups).toHaveLength(12)
    expect(groups[11]?.textContent).toMatch(/^12 \d{5}$/)
  })
})

describe('emergency access without mail', () => {
  it('says where a contact is set up that only signed-in devices will tell of a request', async () => {
    await open('emergency')
    await click('Add a contact')
    expect(text()).not.toContain('sends no email')
    fake.state.mailConfigured = false
    await reopen('emergency')
    await click('Add a contact')
    expect(text()).toContain('Only your signed-in devices will tell you')
  })
})

describe('the Recovery Kit', () => {
  it('is made, shown once, and kept only after a piece is typed back', async () => {
    await open('recovery')
    expect(text()).toContain('no Recovery Kit')
    await click('Make a Recovery Kit')
    const pieces = [...container.querySelectorAll('.piece')].map((p) => p.textContent ?? '')
    expect(pieces).toHaveLength(3)
    expect(pieces[0]).toContain('BMCKIT1-')
    // A piece that isn't one of them is told apart before anything is sent
    await type('Type one piece back', 'BMCKIT1-NOPE')
    await click('Keep this kit')
    expect(sentOps()).not.toContain('kitKeep')
    expect(text()).toContain("isn't one of the pieces")
    await type('Type one piece back', pieces[1]!.toLowerCase())
    await click('Keep this kit')
    expect(sentOps()).toContain('kitKeep')
    expect(fake.state.kit?.current).toBe(true)
    expect(text()).toContain('Kit ')
  })

  it('is replaced only with a fresh code, which the old kit needs', async () => {
    fake.state.kit = {
      kitId: 'OLDKIT22',
      threshold: 2,
      shares: 3,
      keyVersion: 1,
      createdAt: new Date().toISOString(),
      current: true,
    }
    await open('recovery')
    await click('Make a new kit')
    const piece = (container.querySelector('.piece')?.textContent ?? '').trim()
    await type('Type one piece back', piece)
    expect(button('Keep this kit').disabled).toBe(true)
    await type('Code', 'wrong')
    await click('Keep this kit')
    expect(text()).toContain('server refused')
    await type('Code', fakeProof)
    await click('Keep this kit')
    expect(fake.state.kit?.kitId).not.toBe('OLDKIT22')
  })

  it('asks the fresh proof a server wants with the first kit', async () => {
    fake.state.firstKitProof = true
    await open('recovery')
    await click('Make a Recovery Kit')
    const piece = (container.querySelector('.piece')?.textContent ?? '').trim()
    await type('Type one piece back', piece)
    expect(button('Keep this kit').disabled).toBe(true)
    await typeLast('Master password', fakePassword)
    await click('Keep this kit')
    expect(fake.state.kit?.current).toBe(true)
  })

  it('is printed from the tab', async () => {
    await open('recovery')
    await click('Make a Recovery Kit')
    await click('Print')
    expect(window.print).toHaveBeenCalled()
  })
})

describe('the second steps', () => {
  it('turn the authenticator app on with the secret, a code and the master password', async () => {
    await open('steps')
    await click('Set up')
    expect(text()).toContain('JBSW Y3DP EHPK 3PXP')
    await type('Code', '123456')
    // No second step is on, so the proof is the master password, which the button waits for
    expect(button('Confirm').disabled).toBe(true)
    await type('Master password', fakePassword)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', password: fakePassword })
    expect(fake.state.methods).toEqual([{ method: 'totp', enabled: true }])
  })

  it('turn the app on beside another step with a code of that step, never the password', async () => {
    fake.state.methods.push({ method: 'email', enabled: true })
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    expect(text()).not.toContain('Use my master password instead')
    expect(text()).not.toContain('Master password')
    expect(button('Confirm').disabled).toBe(true)
    await typeLast('Code', fakeProof)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', proof: fakeProof })
    expect(fake.state.methods.map((m) => m.method).sort()).toEqual(['email', 'totp'])
  })

  it('turn the email step on with the mailed code and the master password', async () => {
    await open('steps')
    const row = [...container.querySelectorAll('.item')].find((item) =>
      (item.textContent ?? '').includes('Emailed code'),
    )
    await act(() => {
      ;(row!.querySelector('button') as HTMLButtonElement).click()
    })
    await type('Address', 'sam@example.com')
    await click('Send the code')
    await type('Code', '654321')
    await type('Master password', fakePassword)
    await clickLast('Confirm')
    expect(asked).toContainEqual({
      op: 'emailConfirm',
      address: 'sam@example.com',
      code: '654321',
      password: fakePassword,
    })
    expect(fake.state.methods).toEqual([{ method: 'email', enabled: true }])
  })

  it('offer only a code to an account with no master password that holds a passkey', async () => {
    fake.state.hasPassword = false
    fake.state.passkeys = [
      {
        id: 'p1',
        name: 'Laptop',
        prf: true,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    ]
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    expect(text()).not.toContain('Use my master password instead')
    expect(text()).not.toContain('Master password')
    await typeLast('Code', fakeProof)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', proof: fakeProof })
  })

  it('ask a code, not the password, of an account the core can not prove the password of', async () => {
    // A Secret Key or protocol 2 account: the core refuses its password proof with passwordProtocol
    fake.state.passwordProof = false
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    expect(text()).not.toContain('Master password')
    expect(text()).not.toContain('Use my master password instead')
    expect(button('Confirm').disabled).toBe(true)
    await typeLast('Code', fakeProof)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', proof: fakeProof })
  })

  it('wait for the profile before a proof is asked, so a code is asked when the password can not prove', async () => {
    // The profile (it reads the account's prelogin) is slow; the account can not prove with its password
    fake.state.passwordProof = false
    let release = () => {}
    profileGate = new Promise<void>((resolve) => {
      release = resolve
    })
    await open('steps')
    expect(button('Set up').disabled).toBe(true)
    await act(async () => {
      release()
    })
    await settle()
    expect(button('Set up').disabled).toBe(false)
    await click('Set up')
    await type('Code', '123456')
    expect(text()).not.toContain('Master password')
    await typeLast('Code', fakeProof)
    expect(button('Confirm').disabled).toBe(false)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', proof: fakeProof })
  })

  it('gate second-step setup behind a passkey on passwordless accounts', async () => {
    fake.state.hasPassword = false
    await open('steps')
    expect(text()).toContain(
      'Add a passkey before setting up a second step on an account with no master password.',
    )
    const setUps = [...container.querySelectorAll('button')].filter(
      (b) => b.textContent === 'Set up',
    ) as HTMLButtonElement[]
    expect(setUps).toHaveLength(2)
    expect(setUps.every((b) => b.disabled)).toBe(true)
    expect(button('Add a key').disabled).toBe(true)
    expect(button('Add a passkey').disabled).toBe(false)
    await click('Add a passkey')
    await type('Name of the passkey', 'Laptop')
    expect(text()).not.toContain('Master password')
    await click('Add the passkey')
    expect(asked).toContainEqual({ op: 'passkeyAdd', name: 'Laptop' })
    // Once a passkey exists, second-step setup is enabled and the notice clears
    expect(text()).not.toContain(
      'Add a passkey before setting up a second step on an account with no master password.',
    )
    const enabledSetUps = [...container.querySelectorAll('button')].filter(
      (b) => b.textContent === 'Set up',
    ) as HTMLButtonElement[]
    expect(enabledSetUps.every((b) => !b.disabled)).toBe(true)
    expect(button('Add a key').disabled).toBe(false)
  })

  it('say what the server refused when the proof is wrong, in words of the page', async () => {
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    await type('Master password', 'not my password')
    await click('Confirm')
    expect(text()).toContain("That isn't your master password")
    expect(fake.state.methods).toEqual([])
  })

  it('ask for the fresh code to show the recovery code once a step is on', async () => {
    fake.state.methods.push({ method: 'totp', enabled: true })
    fake.state.recoveryCode = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    await open('steps')
    const shows = () =>
      [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Show')
    await act(() => {
      shows()[0]!.click()
    })
    // The row's button stays; the panel's is the second, and waits for the code
    expect(shows()[1]!.disabled).toBe(true)
    await type('Code', fakeProof)
    await act(() => {
      shows()[1]!.click()
    })
    await settle()
    expect(text()).toContain('ABCD EFGH JKLM')
  })
})

describe('the security keys and passkeys', () => {
  it('add a key with a name and the master password while no second step is on', async () => {
    await open('steps')
    await click('Add a key')
    await type('Name of the key', 'YubiKey 5')
    expect(button('Add the key').disabled).toBe(true)
    await type('Master password', fakePassword)
    await click('Add the key')
    expect(asked).toContainEqual({
      op: 'securityKeyAdd',
      name: 'YubiKey 5',
      password: fakePassword,
    })
    expect(fake.state.securityKeys).toEqual([{ id: 1, name: 'YubiKey 5' }])
    expect(text()).toContain('YubiKey 5')
  })

  it('remove a key only with a fresh code of the step that is on, not the password', async () => {
    fake.state.securityKeys = [{ id: 1, name: 'YubiKey 5' }]
    fake.state.methods.push({ method: 'webauthn', enabled: true })
    await open('steps')
    await click('Remove')
    await clickLast('Remove')
    expect(sentOps()).not.toContain('securityKeyRemove')
    expect(text()).not.toContain('Use my master password instead')
    await typeLast('Code', fakeProof)
    await clickLast('Remove')
    expect(asked).toContainEqual({ op: 'securityKeyRemove', slot: 1, proof: fakeProof })
    expect(fake.state.securityKeys).toEqual([])
    expect(fake.state.methods).toEqual([])
  })

  it('say when the server cannot make a key yet', async () => {
    fake.state.connectorCreates = false
    await open('steps')
    await click('Add a key')
    await type('Master password', fakePassword)
    await click('Add the key')
    expect(text()).toContain("can't make security keys or passkeys yet")
    expect(fake.state.securityKeys).toEqual([])
  })

  it('add a passkey that opens the vault, with the master password, and remove it with a proof', async () => {
    await open('steps')
    await click('Add a passkey')
    await type('Name of the passkey', 'Laptop')
    expect(button('Add the passkey').disabled).toBe(true)
    await type('Master password', fakePassword)
    await click('Add the passkey')
    expect(asked).toContainEqual({ op: 'passkeyAdd', name: 'Laptop', password: fakePassword })
    expect(text()).toContain('Laptop')
    expect(text()).toContain('Opens the vault')
    await click('Remove')
    expect(text()).toContain('Remove Laptop?')
    const id = fake.state.passkeys[0]!.id
    // The same proof panel as a key's removal: nothing is sent until the proof is typed
    await clickLast('Remove')
    expect(sentOps()).not.toContain('passkeyRemove')
    await type('Master password', fakePassword)
    await clickLast('Remove')
    expect(asked).toContainEqual({ op: 'passkeyRemove', id, password: fakePassword })
    expect(fake.state.passkeys).toEqual([])
  })

  it('remove a passkey beside a second step with a code of it', async () => {
    fake.state.methods.push({ method: 'totp', enabled: true })
    fake.state.passkeys = [
      {
        id: 'p1',
        name: 'Laptop',
        prf: true,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    ]
    await open('steps')
    await click('Remove')
    expect(text()).not.toContain('Use my master password instead')
    await typeLast('Code', fakeProof)
    await clickLast('Remove')
    expect(asked).toContainEqual({ op: 'passkeyRemove', id: 'p1', proof: fakeProof })
    expect(fake.state.passkeys).toEqual([])
  })

  it('turn the authenticator app off with a fresh code', async () => {
    fake.state.methods.push({ method: 'totp', enabled: true })
    await open('steps')
    await click('Turn off')
    expect(
      [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Turn off').at(-1)!
        .disabled,
    ).toBe(true)
    // A second step is on, so the master password is no proof
    expect(text()).not.toContain('Use my master password instead')
    await type('Code', fakeProof)
    await clickLast('Turn off')
    expect(asked).toContainEqual({ op: 'totpOff', proof: fakeProof })
    expect(fake.state.methods).toEqual([])
  })

  it('say that YubiKey codes and Duo are not supported, instead of sending to the web vault', async () => {
    await open('steps')
    expect(text()).toContain("YubiKey codes and Duo aren't supported")
    expect(text()).not.toContain('set up in the web vault')
  })

  it('prove two-step setup and key removal with a passkey or security key', async () => {
    fake.state.hasPassword = false
    fake.state.passkeys = [
      {
        id: 'p1',
        name: 'Laptop',
        prf: true,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    ]
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    await click('Use a passkey or security key instead')
    expect(text()).toContain('asks for your passkey or security key')
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', webauthn: true })
    expect(fake.state.methods).toEqual([{ method: 'totp', enabled: true }])

    // Turning TOTP off can also use a WebAuthn proof when the account holds a passkey
    await click('Turn off')
    await click('Use a passkey or security key instead')
    await clickLast('Turn off')
    expect(asked).toContainEqual({ op: 'totpOff', webauthn: true })
    expect(fake.state.methods).toEqual([])
  })
})

describe('the sign-in panel', () => {
  const newPassword = 'a brand new passphrase'

  it('changes the master password and signs the other devices out', async () => {
    await open('signin')
    await click('Change')
    await type('Current master password', fakePassword)
    await type('New master password', newPassword)
    await type('New master password again', newPassword)
    await click('Change the password')
    expect(asked).toContainEqual({
      op: 'changePassword',
      current: fakePassword,
      next: newPassword,
      signOutOthers: true,
    })
    expect(fake.state.password).toBe(newPassword)
    expect(fake.state.devices.map((d) => d.id)).toEqual(['device-this'])
  })

  it('holds back a new password that is short or typed differently twice', async () => {
    await open('signin')
    await click('Change')
    await type('Current master password', fakePassword)
    await type('New master password', 'short')
    await type('New master password again', 'short')
    expect(text()).toContain('needs at least 12 characters')
    expect(button('Change the password').disabled).toBe(true)
    await type('New master password', newPassword)
    expect(text()).toContain('The two new passwords differ')
    expect(button('Change the password').disabled).toBe(true)
    await type('New master password', 'passwordpassword')
    await type('New master password again', 'passwordpassword')
    expect(text()).toContain('too easy to guess')
    expect(button('Change the password').disabled).toBe(true)
    expect(sentOps()).not.toContain('changePassword')
  })

  it('says the current password is wrong', async () => {
    await open('signin')
    await click('Change')
    await type('Current master password', 'not it')
    await type('New master password', newPassword)
    await type('New master password again', newPassword)
    await click('Change the password')
    expect(text()).toContain("That isn't your master password")
    expect(fake.state.password).toBe(fakePassword)
  })

  it('asks for a code beside the password when a second step is on', async () => {
    fake.state.methods.push({ method: 'totp', enabled: true })
    await open('signin')
    await click('Change')
    await type('Current master password', fakePassword)
    await type('New master password', newPassword)
    await type('New master password again', newPassword)
    expect(button('Change the password').disabled).toBe(true)
    await type('Code', fakeProof)
    await click('Change the password')
    expect(asked).toContainEqual({
      op: 'changePassword',
      current: fakePassword,
      next: newPassword,
      signOutOthers: true,
      proof: fakeProof,
    })
  })

  it('asks for a new address, then finishes with the token of the mailed link', async () => {
    await open('signin')
    expect(text()).toContain('You sign in with sam@example.com')
    await act(() => {
      ;[...container.querySelectorAll('button')]
        .filter((b) => b.textContent === 'Change')[1]!
        .click()
    })
    await type('New address', 'sam@new.example')
    await type('Your master password', fakePassword)
    await click('Send the link')
    expect(asked).toContainEqual({
      op: 'emailChange',
      newEmail: 'sam@new.example',
      password: fakePassword,
    })
    expect(text()).toContain('Waiting for sam@new.example to be confirmed')
    await type('Link or token from the mail', 'https://server.example/confirm?token=good-token')
    await click('Confirm')
    expect(asked).toContainEqual({
      op: 'emailChangeConfirm',
      token: 'https://server.example/confirm?token=good-token',
    })
    expect(text()).toContain('You sign in with sam@new.example')
  })

  it('cancels a change of address that is waiting', async () => {
    fake.state.pendingEmail = 'sam@new.example'
    await open('signin')
    await click('Cancel the change')
    expect(sentOps()).toContain('emailChangeCancel')
    expect(fake.state.pendingEmail).toBeNull()
  })

  it('deletes the account only after the address is typed, the password given and a last question', async () => {
    await open('signin')
    await click('Delete...')
    await type('Type sam@example.com', 'someone@else.example')
    await type('Your master password', fakePassword)
    expect(button('Delete the account').disabled).toBe(true)
    await type('Type sam@example.com', 'SAM@example.com')
    await click('Delete the account')
    expect(sentOps()).not.toContain('deleteAccount')
    expect(text()).toContain('Delete the account for good?')
    await clickLast('Delete for good')
    expect(asked).toContainEqual({
      op: 'deleteAccount',
      typed: 'SAM@example.com',
      password: fakePassword,
    })
    expect(fake.state.erased).toBe(true)
  })

  it('keeps the account when the password is wrong, and asks the question again', async () => {
    await open('signin')
    await click('Delete...')
    await type('Type sam@example.com', 'sam@example.com')
    await type('Your master password', 'nope')
    await click('Delete the account')
    await clickLast('Delete for good')
    expect(text()).toContain("That isn't your master password")
    expect(fake.state.erased).toBe(false)
    expect(container.querySelector('.confirm')).toBeNull()
  })
})

describe('the Secret Key', () => {
  it('is added after the warning, once the sheet’s last group is typed back', async () => {
    await open('signin')
    await click('Add a Secret Key')
    expect(text()).toContain('older version')
    expect(sentOps()).not.toContain('secretKeyStart')
    await click('Make the Emergency Sheet')
    expect(text()).toContain('KL2-')
    await click('I saved it')
    expect(text()).not.toContain('KL2-')
    await click('Show the sheet again')
    expect(text()).toContain('KL2-')
    await click('I saved it')
    await type('Last group of your Secret Key', fakeLastGroup)
    await type('Your master password', fakePassword)
    await clickLast('Add a Secret Key')
    expect(asked).toContainEqual({
      op: 'secretKeyAdd',
      lastGroup: fakeLastGroup,
      password: fakePassword,
    })
    expect(text()).not.toContain('KL2-')
    expect(text()).toContain('Show Emergency Sheet')
  })

  it('takes the account’s key on a second yes, and shows no sheet while the two differ', async () => {
    fake.state.secretKeyVersion = 2
    fake.state.secretKeyDiffers = true
    await open('signin')
    expect(text()).toContain('holds another Secret Key')
    expect(text()).not.toContain('Show Emergency Sheet')
    await click('Use the account’s key')
    expect(sentOps()).not.toContain('secretKeyUse')
    await click('Use the account’s key')
    expect(sentOps()).toContain('secretKeyUse')
    expect(text()).toContain('Show Emergency Sheet')
  })

  it('of an account that has one already is shown only with this browser’s password', async () => {
    fake.state.secretKeyCopy = true
    await open('signin')
    await click('Add a Secret Key')
    await click('Make the Emergency Sheet')
    expect(text()).not.toContain('KL2-')
    await type('This browser', fakePassword)
    await clickLast('Show Emergency Sheet')
    expect(text()).toContain('KL2-')
  })

  it('offers replacing the vault key once one was added', async () => {
    fake.state.secretKeyVersion = 2
    fake.state.replaceVaultKey = 'secretKeyAdded'
    await open('signin')
    expect(text()).toContain('still work without it')
    await click('Replace the vault key')
    expect(window.location.hash).toBe('#vaultkey')
  })

  it('says to update the server first where it can’t replace the vault key safely', async () => {
    fake.state.secretKeyVersion = 2
    fake.state.replaceVaultKey = 'oldCopy'
    fake.state.replaceAfterUpdate = true
    await open('signin')
    expect(text()).toContain('Update your server, then replace your vault key.')
    expect(text()).not.toContain('Replace the vault key')
  })

  it('has its sheet shown again only after this browser’s password', async () => {
    fake.state.secretKeyVersion = 2
    await open('signin')
    await click('Show Emergency Sheet')
    await type('This browser', 'not it')
    await clickLast('Show Emergency Sheet')
    expect(text()).toContain("That isn't this browser's password")
    expect(text()).not.toContain('KL2-')
    await type('This browser', fakePassword)
    await clickLast('Show Emergency Sheet')
    expect(text()).toContain('KL2-')
  })
})

describe('signed changes only', () => {
  it('is offered for the vault while the server still takes others, and turned on', async () => {
    fake.state.signedOnly[''] = false
    await open('signin')
    // The card asks the server once the profile it sits under is shown
    await vi.waitFor(() => expect(text()).toContain("A device that doesn't sign yet is refused"))
    await click('Take signed changes only')
    expect(asked).toContainEqual({ op: 'requireSignedOnly' })
    await vi.waitFor(() => expect(text()).not.toContain('Take signed changes only'))
  })

  it('is not offered when the server doesn’t say', async () => {
    await open('signin')
    expect(text()).not.toContain('Take signed changes only')
  })
})

describe('the sign-in requests switch', () => {
  const flip = async () => {
    const label = [...container.querySelectorAll('label')].find((l) =>
      (l.textContent ?? '').startsWith('Let new devices'),
    )
    await act(() => {
      label!.querySelector('input')!.click()
    })
    await settle()
  }

  it('turns off freely, and on again only with a fresh proof', async () => {
    await open('signin')
    await flip()
    expect(asked).toContainEqual({ op: 'deviceRequests', allow: false })
    await flip()
    expect(fake.state.allowDeviceRequests).toBe(false)
    await typeLast('Master password', fakePassword)
    await click('Turn on')
    expect(asked).toContainEqual({ op: 'deviceRequests', allow: true, password: fakePassword })
    expect(fake.state.allowDeviceRequests).toBe(true)
  })

  it('is not offered by a server without it', async () => {
    fake.state.allowDeviceRequests = null
    await open('signin')
    expect(text()).not.toContain('Let new devices')
  })
})

describe('the move', () => {
  it('says a sign-in is held and points to setup, which shows what moves', async () => {
    fake.state.move = {
      offered: true,
      held: true,
      running: false,
      done: 0,
      total: 0,
      finished: false,
    }
    await open('move')
    expect(text()).toContain('Continue in setup')
    expect(text()).not.toContain('Move the vault')
    await click("Don't move")
    expect(sentOps()).toContain('moveCancel')
  })

  it('lets a move that stopped be tried again or abandoned', async () => {
    fake.state.move = {
      offered: true,
      held: false,
      running: false,
      done: 1,
      total: 4,
      finished: false,
      step: 'copy',
      problem: 'oldStoreGone',
    }
    await open('move')
    expect(text()).toContain('set up no more')
    await click('Abandon the move')
    expect(sentOps()).toContain('moveCancel')
  })
})

describe('the page', () => {
  it('says what to do when the vault is locked, or sync is not Klavidor Server', async () => {
    failure = 'locked'
    await open('approvals')
    expect(text()).toContain('Klavidor is locked')
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    failure = 'notKlavidor'
    await click('Try again')
    expect(text()).toContain("doesn't sync with Klavidor Server")
    expect(button('Set up Klavidor Server')).toBeDefined()
  })

  it('takes the panels down at once when the vault locks, with a Recovery Kit that was being made', async () => {
    await open('recovery')
    await click('Make a Recovery Kit')
    expect(container.querySelectorAll('.piece')).toHaveLength(3)

    failure = 'locked'
    await act(() => {
      channel.lock()
    })
    await settle()

    expect(container.querySelectorAll('.piece')).toHaveLength(0)
    expect(text()).toContain('Klavidor is locked')
    expect(container.querySelector('[role="tablist"]')).toBeNull()
  })

  it('shows the way forward for a page that came to the front without hearing the lock', async () => {
    await open('approvals')
    Object.assign(chrome.runtime, {
      sendMessage: async () => ({
        ok: true,
        value: { exists: true, unlocked: false, wrongPasswords: 0 },
      }),
    })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await settle()
    expect(text()).toContain('Klavidor is locked')
  })

  it('opens at the section its address names, and shows how many approvals wait', async () => {
    fake.addApproval({ id: 'a' })
    await open('devices')
    expect(container.querySelector('#tab-devices')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('#tab-approvals')?.textContent).toContain('1')
  })
})

describe('replacing the vault key', () => {
  const contactDigits = (first: number) =>
    Array.from({ length: 12 }, (_, at) => String(first + at).padStart(5, '0')).join(' ')

  /** Types the groups the page asks for, as they are in [digits]. */
  const compare = async (digits: string) => {
    const groups = digits.split(' ')
    const labels = [...container.querySelectorAll('label')]
      .map((label) => /^Group (\d+)$/.exec((label.textContent ?? '').trim()))
      .filter((found) => found !== null)
    expect(labels).toHaveLength(4)
    for (const [label, number] of labels) await type(label, groups[Number(number) - 1]!)
  }

  it('makes a new Secret Key and kit, and changes nothing until both are typed back', async () => {
    await open('vaultkey')
    expect(button('Replace the vault key').disabled).toBe(true)
    await type('Your master password', fakePassword)
    await click('Replace the vault key')
    expect(asked.find((request) => request.op === 'vaultKeyStart')).toMatchObject({
      newSecretKey: true,
      copied: false,
      makeKit: true,
      keep: [],
    })
    expect(text()).toContain('KL2-AAAAA-BBBBB')
    // Nothing of it is on screen while a part is asked
    await click('I saved them')
    expect(text()).not.toContain('KL2-AAAAA-BBBBB')

    await type('Type one piece back', 'FAKEPIECEONE')
    await type('Last group of the new Secret Key', 'AAAAA')
    await click('I kept them')
    expect(text()).toContain('That isn’t the last group')
    await type('Last group of the new Secret Key', 'BBBBB')
    await click('I kept them')
    expect(text()).toContain('Your vault key is replaced.')
    expect(text()).toContain('Your new Recovery Kit is the one that works now.')
    expect(text()).toContain('Your new Secret Key is the one to use now.')
  })

  it('warns that leaving the kit out leaves none, before and after', async () => {
    fake.vaultKey = { hasKit: true }
    await open('vaultkey')
    const makeKit = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][2]!
    await act(() => makeKit.click())
    expect(text()).toContain('Your old kit stops working and you will have none.')
    await type('Your master password', fakePassword)
    await click('Replace the vault key')
    await click('I saved them')
    await type('Last group of the new Secret Key', 'BBBBB')
    await click('I kept them')
    expect(text()).toContain('You have no Recovery Kit now.')
  })

  it('says nothing of the kit after only the shared spaces were finished', async () => {
    fake.rotating = {
      running: false,
      result: {
        stage: 'done',
        issue: null,
        issueItems: [],
        keyVersion: 2,
        fingerprint: null,
        kitPieces: null,
        sheet: null,
        droppedPasskeys: 0,
        droppedContacts: 0,
        droppedRecovery: 0,
        replicasPending: [],
        replicasKeepingOldCopies: [],
        pendingSpaces: 0,
        leftBehind: [],
        reconfirmSpaces: [],
        spacesToAsk: [],
        spacesLosingKeys: [],
        spaceIssues: [],
        finishOnThisDevice: false,
        mayHaveBeenInstalled: false,
      },
    }
    await open('vaultkey')
    expect(text()).toContain('This changes neither your Recovery Kit nor your Secret Key.')
    expect(text()).not.toContain('Destroy')
  })

  it('deletes an item that doesn’t open only after asking', async () => {
    fake.vaultKey = { broken: [{ id: 'i1', kind: 'login', name: 'Bank', revision: 3 }] }
    await open('vaultkey')
    await click('Delete')
    expect(asked.map((request) => request.op)).not.toContain('vaultKeyDeleteItem')
    expect(text()).toContain('This can’t be undone.')
    await click('Delete')
    expect(asked.find((request) => request.op === 'vaultKeyDeleteItem')).toEqual({
      op: 'vaultKeyDeleteItem',
      id: 'i1',
      revision: 3,
    })
    expect(text()).not.toContain('Bank')
  })

  const after = (more: Partial<VaultKeyResult>): VaultKeyResult => ({
    stage: 'spacesPending',
    issue: 'spacesPending',
    issueItems: [],
    keyVersion: 2,
    fingerprint: null,
    kitPieces: null,
    sheet: null,
    droppedPasskeys: 0,
    droppedContacts: 0,
    droppedRecovery: 0,
    replicasPending: [],
    replicasKeepingOldCopies: [],
    pendingSpaces: 1,
    leftBehind: [],
    reconfirmSpaces: [],
    spacesToAsk: [],
    spacesLosingKeys: [],
    spaceIssues: [],
    finishOnThisDevice: false,
    mayHaveBeenInstalled: false,
    ...more,
  })

  it('says why each shared space waits, and deletes what doesn’t open in it after asking', async () => {
    fake.rotating = {
      running: false,
      result: after({
        spaceIssues: [
          {
            space: 's1',
            name: 'Family',
            reason: 'unreadableItems',
            items: [{ id: 'i1', kind: 'login', name: 'Bank', revision: 3, hash: 'h1' }],
          },
          { space: 's2', name: 'Work', reason: 'membersReturned', items: [] },
        ],
        finishOnThisDevice: true,
        spacesLosingKeys: ['Travel'],
      }),
    }
    await open('vaultkey')
    expect(text()).toContain('Family: some items don’t open.')
    expect(text()).toContain('Work: people who had been removed are back')
    expect(text()).toContain('Finish on this device')
    expect(text()).toContain('until an owner or admin replaces their key: Travel')
    await click('Delete')
    await click('Delete')
    expect(fake.deleted).toEqual([
      { op: 'vaultKeyDeleteItem', id: 'i1', revision: 3, hash: 'h1', space: 's1' },
    ])
    expect(text()).not.toContain('Bank')
  })

  it('doesn’t say a replacement was finished when other keys took its place', async () => {
    fake.vaultKey = { pending: true }
    fake.abandoned = 'superseded'
    await open('vaultkey')
    await click('Drop the new key')
    await click('Drop the new key')
    expect(sentOps()).toContain('vaultKeyAbandon')
    expect(text()).not.toContain('finished instead')
  })

  it('doesn’t say to add a passkey again where the server takes no copy', async () => {
    fake.vaultKey = { takesPasskeyCopies: false }
    fake.rotating = {
      running: false,
      result: after({ stage: 'done', issue: null, droppedPasskeys: 1 }),
    }
    await open('vaultkey')
    expect(text()).toContain('can’t set them up for that again until it is updated')
    expect(text()).not.toContain('Add them again')
  })

  it('keeps every kit of a try the server may have taken before other keys', async () => {
    fake.rotating = {
      running: false,
      result: after({ stage: 'superseded', issue: null, mayHaveBeenInstalled: true }),
    }
    await open('vaultkey')
    expect(text()).toContain('destroy nothing until a sign-in shows which work')
    expect(text()).not.toContain('doesn’t open your vault')
  })

  it('doesn’t say nothing changed once the new keys are in', async () => {
    fake.rotating = { running: false, result: after({ issue: 'unreachable' }) }
    await open('vaultkey')
    expect(text()).toContain('Your new keys are in use.')
    expect(text()).not.toContain('Nothing was lost')
  })

  it('asks no code before the server asks for one', async () => {
    fake.vaultKey = { needsProof: true }
    await open('vaultkey')
    const labels = [...container.querySelectorAll('label')].map((label) => label.textContent ?? '')
    expect(labels.some((label) => label.startsWith('Code'))).toBe(false)
  })

  it('says to destroy what was shown for a replacement that was cancelled', async () => {
    await open('vaultkey')
    await type('Your master password', fakePassword)
    await click('Replace the vault key')
    await click('Cancel')
    expect(text()).toContain('they were never put in use')
  })

  it('keeps only a contact compared as the plan shows them now', async () => {
    const contact = { grantId: 'g1', email: 'friend@vault.example' }
    fake.vaultKey = { contacts: [{ ...contact, fingerprint: contactDigits(11111) }] }
    await open('vaultkey')
    await compare(contactDigits(11111))
    // A run that ends reads the plan again, and the contact's keys are other ones now
    fake.vaultKey = { contacts: [{ ...contact, fingerprint: contactDigits(22222) }] }
    await type('Your master password', 'not the password')
    await click('Replace the vault key')
    expect(asked.filter((request) => request.op === 'vaultKeyStart').at(-1)).toMatchObject({
      keep: [`g1 ${contactDigits(11111)}`],
    })
    await type('Your master password', fakePassword)
    await click('Replace the vault key')
    expect(asked.filter((request) => request.op === 'vaultKeyStart').at(-1)).toMatchObject({
      keep: [],
    })
  })

  it('drops an unfinished replacement only after asking', async () => {
    fake.vaultKey = { pending: true }
    await open('vaultkey')
    await click('Drop the new key')
    expect(asked.map((request) => request.op)).not.toContain('vaultKeyAbandon')
    expect(text()).toContain('Drop the new key?')
    await click('Drop the new key')
    expect(asked.map((request) => request.op)).toContain('vaultKeyAbandon')
    expect(text()).toContain('they were never put in use')
  })

  it('can only drop one it can’t take up again', async () => {
    fake.vaultKey = { pending: true, otherAccount: true }
    await open('vaultkey')
    expect(text()).toContain('of another account')
    expect(text()).not.toContain('Finish replacing')
  })

  it.each(['otherAccount', 'unreadable'] as const)(
    'never says to destroy what was saved when it forgets one (%s)',
    async (why) => {
      fake.vaultKey = { pending: true, [why]: true }
      fake.abandoned = 'unknown'
      await open('vaultkey')
      await click('Drop the new key')
      expect(text()).toContain('may be what opens that account')
      await click('Drop the new key')
      expect(asked.map((request) => request.op)).toContain('vaultKeyAbandon')
      expect(text()).toContain('they may be what opens that account')
      expect(text()).not.toContain('Destroy')
    },
  )

  it('leaves the new Secret Key out only when nobody may have a copy', async () => {
    await open('vaultkey')
    const boxes = () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    const [copied, newKey] = boxes()
    await act(() => newKey!.click())
    expect(text()).toContain('whoever opened your old vault may have it too')
    await act(() => copied!.click())
    expect(boxes()[1]!.checked).toBe(true)
    expect(boxes()[1]!.disabled).toBe(true)
  })

  it('takes an old passkey copy as one someone may have', async () => {
    fake.vaultKey = { oldPasskeyCopy: true }
    await open('vaultkey')
    await type('Your master password', fakePassword)
    await click('Replace the vault key')
    expect(asked.find((request) => request.op === 'vaultKeyStart')).toMatchObject({
      copied: true,
      newSecretKey: true,
    })
  })

  it('starts nothing after an old passkey copy while the server has to be updated', async () => {
    fake.vaultKey = { oldPasskeyCopy: true, replacesSafely: false }
    await open('vaultkey')
    expect(text()).toContain('Update your server, then replace your vault key.')
    expect(text()).not.toContain('Secret Key is made')
    expect(container.querySelector('button[type="submit"]')).toBeNull()
  })

  it('says before the password that a server with passkeys is updated to replace a copied key', async () => {
    fake.vaultKey = { replacesSafely: false, takesPasskeyCopies: false, passkeys: 1 }
    await open('vaultkey')
    const copied = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(copied.disabled).toBe(true)
    expect(text()).toContain('update your server first: your passkeys depend on it')
    // The person's own replacement still goes ahead, with no such claim
    await type('Your master password', fakePassword)
    await click('Replace the vault key')
    expect(asked.find((request) => request.op === 'vaultKeyStart')).toMatchObject({ copied: false })
  })

  it('takes the word that someone has a copy where there is no passkey to lose', async () => {
    fake.vaultKey = { replacesSafely: false, passkeys: 0 }
    await open('vaultkey')
    expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(
      false,
    )
    expect(text()).not.toContain('update your server first')
  })

  it('promises no new Secret Key and no passkeys back from a server that can give neither', async () => {
    fake.vaultKey = {
      replacesSafely: false,
      takesPasskeyCopies: false,
      keepsPasskeys: false,
      passkeys: 1,
      canNewSecretKey: false,
    }
    await open('vaultkey')
    expect(text()).toContain('Also replaces the keys of the shared spaces you manage.')
    expect(text()).not.toContain('and your Secret Key')
    expect(text()).not.toContain('Add them again')
  })

  it('says a proof was refused, and sends the one given next', async () => {
    fake.rotating = { running: true, ask: 'proof', proofRefused: true }
    await open('vaultkey')
    expect(text()).toContain('That wasn’t accepted. Try again.')
    await type('Code', fakeProof)
    await click('Continue')
    expect(asked.at(-1)).toMatchObject({ op: 'vaultKeyProof', proof: fakeProof })
  })

  it('finishes an unfinished replacement with the password alone', async () => {
    fake.vaultKey = { pending: true }
    await open('vaultkey')
    await type('Your master password', fakePassword)
    await click('Finish replacing')
    expect(asked.find((request) => request.op === 'vaultKeyResume')).toEqual({
      op: 'vaultKeyResume',
      password: fakePassword,
      page: expect.any(String),
    })
  })

  it('mounts RepromptHost so whole-vault password re-prompt dialogs work on the account page (KB-N01)', async () => {
    await open('approvals')
    const submitted: string[] = []
    let calls = 0
    const pending = withReprompt(async (pw) => {
      calls += 1
      if (pw === undefined) throw new Error('repromptRequired')
      submitted.push(pw)
      return 'verified'
    }, 'setting')
    await settle()
    const overlay = container.querySelector('.reprompt-overlay')
    expect(overlay).not.toBeNull()
    const input = overlay!.querySelector<HTMLInputElement>('input[type="password"]')!
    await act(() => {
      input.value = 'correct horse'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(() => {
      overlay!
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await settle()
    expect(await pending).toBe('verified')
    expect(calls).toBe(2)
    expect(submitted).toEqual(['correct horse'])
  })
})
