// The browser shell's requests (docs/plans/add-browser-shell.md): the vault's password changed from the popup, the PIN that opens the
// locked vault for a few hours of the browser session, and a passkey's label and note.
//
// The PIN's wrap is made and opened by the core (ui_service.dart); this keeps it where only the extension's pages read it,
// `storage.session` (memory only: a restart forgets it, and so needs the password), and counts the tries: each is written down before
// the core is asked, and the fifth wrong one wipes the wrap. The wrap also goes [pinLifetimeMs] after it was made, when the screen
// locks, and when the computer sleeps or its clock is set back: a minute's alarm runs for as long as a PIN is kept, whether or not the
// vault is open, and a missed one is a sleep. Only the popup (the toolbar popup, a tab or the side panel) may ask.
import type { PageApi, PageRequest } from '../shared/api'
import { pinMaxTries, type PinResult, type PinStatus } from '../shared/ui-api'
import { sleepGap } from './autolock'
import type { Deps } from './deps'
import { BackgroundError } from './errors'
import { itemHasReprompt } from './reprompt'
import type { ExtensionPage, PageSender } from './senders'

const popupOnly: readonly ExtensionPage[] = ['popup']

/** What the session holds of the PIN. */
export const pinSessionKey = 'kemlock_pin'

/** The alarm that watches the PIN each minute while one is kept, and how long after it was set it goes. */
export const pinAlarm = 'klavidor-pin'
export const pinLifetimeMs = 8 * 60 * 60_000
/** How far back the clock may step (a time correction) before it counts as set back. */
const clockSlack = 60_000

/** One change of the record at a time, so a try under way can't write back a PIN that was just taken away. */
let chain: Promise<unknown> = Promise.resolve()
const serial = <T>(work: () => Promise<T>): Promise<T> => {
  const next = chain.then(work, work)
  chain = next.catch(() => undefined)
  return next
}

const removePin = async (): Promise<void> => {
  await chrome.alarms.clear(pinAlarm)
  await chrome.storage.session.remove(pinSessionKey)
}

const storedPin = async (): Promise<unknown> =>
  (await chrome.storage.session.get(pinSessionKey))[pinSessionKey]

/** Takes the PIN away: the password is asked at the next unlock. */
export const dropPin = (): Promise<void> => serial(removePin)

/**
 * The PIN's own beat, run by its alarm and at the worker's start: takes the PIN away when it is over or the screen is locked,
 * else notes that the computer was awake. It needs no open vault.
 */
export const watchPin = (now: () => number, screenLocked?: () => Promise<boolean>): Promise<void> =>
  serial(async () => {
    const stored = await storedPin()
    if (stored === undefined) {
      await chrome.alarms.clear(pinAlarm)
      return
    }
    const locked = await screenLocked?.().catch(() => false)
    if (locked === true || !isRecord(stored) || pinOver(stored, now())) return removePin()
    await chrome.storage.session.set({ [pinSessionKey]: { ...stored, seen: now() } })
  })

interface PinRecord {
  /** The core's wrap of the vault's keys under the PIN. */
  blob: string
  /** Tries since the vault last opened by the PIN, counting the one under way. */
  tries: number
  /** When the PIN stops opening the vault, in milliseconds. */
  until: number
  /** The last time the computer was seen awake with this PIN. */
  seen: number
}

/** Its hours are over, the clock was set back, or a beat was missed: the computer slept. */
const pinOver = (record: PinRecord, now: number): boolean =>
  now >= record.until ||
  record.until - now > pinLifetimeMs ||
  record.seen - now > clockSlack ||
  now - record.seen > sleepGap

const isRecord = (value: unknown): value is PinRecord =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as PinRecord).blob === 'string' &&
  typeof (value as PinRecord).tries === 'number' &&
  typeof (value as PinRecord).until === 'number' &&
  typeof (value as PinRecord).seen === 'number'

type Kind =
  | 'changePassword'
  | 'pinStatus'
  | 'pinSet'
  | 'pinRemove'
  | 'pinUnlock'
  | 'updatePasskey'
  | 'setReprompt'

export type ShellHandlers = {
  [K in Kind]: (
    message: Extract<PageRequest, { kind: K }>,
    sender: PageSender,
  ) => ReturnType<PageApi[K]>
}

/** What the background lends these handlers of its own. */
export interface ShellContext {
  check(sender: PageSender, allowed: readonly ExtensionPage[]): void
  needOpen(): Promise<void>
  touch(): Promise<void>
  changed(): Promise<void>
  /** What opening the vault does besides the core's (the session, the idle time, the icon, the first sync). */
  opened(): Promise<void>
  /** True when the browser reports automation and the guard keeps the vault locked. */
  checkAutomation(reported?: boolean): Promise<boolean>
}

export function shellHandlers(d: Deps, context: ShellContext): ShellHandlers {
  const { core } = d
  // Called inside `serial`: one try at a time, so two pages can't each have a go before either is counted
  const read = async (): Promise<PinRecord | undefined> => {
    if (!d.vault.sessionTrusted) return undefined
    const stored = await storedPin()
    if (stored === undefined) return undefined
    // Checked here too: a try can come before the alarm a sleeping computer missed
    if (isRecord(stored) && !pinOver(stored, d.now())) return stored
    await removePin()
    return undefined
  }
  const status = async (): Promise<PinStatus> => ({
    available: d.vault.sessionTrusted,
    set: (await read()) !== undefined,
  })

  return {
    changePassword: async ({ current, next }, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      await core.changePassword(current, next)
    },
    // Answers while the vault is locked: the lock screen asks it to know whether to offer the PIN
    pinStatus: async (_message, sender) => {
      context.check(sender, popupOnly)
      return serial(status)
    },
    pinSet: async ({ password, pin }, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      // Where the session may be read by a content script (Safari), nothing that opens the vault is kept in it
      if (!d.vault.sessionTrusted) throw new BackgroundError('unsupported')
      return serial(async () => {
        const blob = await core.makePin(password, pin)
        const now = d.now()
        await chrome.storage.session.set({
          [pinSessionKey]: {
            blob,
            tries: 0,
            until: now + pinLifetimeMs,
            seen: now,
          } satisfies PinRecord,
        })
        await chrome.alarms.create(pinAlarm, { periodInMinutes: 1 })
        return status()
      })
    },
    pinRemove: async (_message, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      return serial(async () => {
        await removePin()
        return status()
      })
    },
    pinUnlock: async ({ pin, automated }, sender): Promise<PinResult> => {
      context.check(sender, popupOnly)
      if (await context.checkAutomation(automated)) throw new BackgroundError('automatedBrowser')
      const outcome = await serial(async (): Promise<{ result: PinResult; opened?: boolean }> => {
        const state = await core.state()
        if (!state.exists) throw new BackgroundError('noVault')
        if (state.unlocked) return { result: { ok: true } }
        const record = await read()
        // No PIN, or it was wiped: the password is what is asked
        if (record === undefined) return { result: { ok: false, wiped: true } }
        // A worker stopped in the middle of the last try leaves the count at the limit: there is no sixth
        if (record.tries >= pinMaxTries) {
          await removePin()
          return { result: { ok: false, wiped: true } }
        }
        const tries = record.tries + 1
        // Written before the answer is checked, so a try can't be taken back by stopping the worker
        await chrome.storage.session.set({
          [pinSessionKey]: { ...record, tries } satisfies PinRecord,
        })
        const result = await core.unlockWithPin(pin, record.blob)
        if (result.ok) {
          await chrome.storage.session.set({
            [pinSessionKey]: { ...record, tries: 0 } satisfies PinRecord,
          })
          return { result: { ok: true }, opened: true }
        }
        if (tries >= pinMaxTries || result.reason === 'stale') {
          await removePin()
          return { result: { ok: false, wiped: true } }
        }
        return { result: { ok: false, left: pinMaxTries - tries } }
      })
      // Re-check automation outside `serial` so `dropPin()` never deadlocks against the PIN queue
      if (await context.checkAutomation()) throw new BackgroundError('automatedBrowser')
      if (outcome.opened === true) await context.opened()
      return outcome.result
    },
    updatePasskey: async ({ id, label, note }, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      const view = await core.updatePasskey(id, {
        ...(label === undefined ? {} : { label }),
        ...(note === undefined ? {} : { note }),
      })
      await context.changed()
      return view
    },
    setReprompt: async ({ ref, reprompt, password }, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      if (!reprompt && (await itemHasReprompt(core, ref))) {
        if (password === undefined || password === '') throw new BackgroundError('repromptRequired')
      }
      await core.setItemReprompt(ref, reprompt, password)
      await context.changed()
    },
  }
}
