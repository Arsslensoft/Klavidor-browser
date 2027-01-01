// Copying, and clearing the clipboard later only if it still holds the copied value (design
// decision 14). Chrome, Edge and Opera copy through the offscreen document (a service worker has no DOM);
// Firefox's event page has `navigator.clipboard` itself; Safari's page copies through the Mac app when it can, and else with its
// own editing commands. Safari's page can't read the clipboard back, so the Mac app clears it only if its change count is the one
// the copy left (docs/plans/add-safari.md).
import { copyText } from '../shared/dom-clipboard'
import { askNative, type NativeCall } from './native'

/** Where the clipboard is written and read from. */
export interface ClipboardBackend {
  /**
   * Writes the text, which will be cleared after `seconds` (an expiry the system may keep too; none when it is 0 or less). A
   * backend that can tell later whether the clipboard is still as this left it answers a token, for `clearIfUnchanged`.
   */
  write(text: string, seconds?: number): Promise<void | number>
  /** What the clipboard holds. A backend that can't read it rejects, and has `clearIfUnchanged` instead. */
  read(): Promise<string>
  /** Clears the clipboard if nothing has changed it since the write that answered `token`. */
  clearIfUnchanged?(token: number): Promise<void>
}

export const clipboardAlarm = 'klavidor-clipboard'
const recordKey = 'kemlock_clipboard'
const hmacKeyName = 'klavidor_clipboard_key'
const offscreenPath = 'src/offscreen/index.html'

let openingOffscreen: Promise<void> | undefined

/** Ensures the MV3 offscreen document exists (shared by clipboard and automation probes). */
export function ensureOffscreenDocument(): Promise<void> {
  openingOffscreen ??= (async () => {
    const open = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
    if (open.length > 0) return
    await chrome.offscreen.createDocument({
      url: offscreenPath,
      reasons: ['CLIPBOARD'],
      justification: chrome.i18n.getMessage('bgClipboardJustification'),
    })
  })().finally(() => {
    openingOffscreen = undefined
  })
  return openingOffscreen
}

/** Chrome, Edge and Opera: the offscreen document (src/offscreen), opened when it is first needed. */
export function offscreenBackend(): ClipboardBackend {
  const ask = async (message: object): Promise<{ ok: boolean; value?: string }> => {
    await ensureOffscreenDocument()
    const answer = (await chrome.runtime.sendMessage({ target: 'offscreen', ...message })) as
      { ok: boolean; value?: string } | undefined
    if (answer === undefined || !answer.ok) throw new Error('clipboard')
    return answer
  }
  return {
    write: async (text) => void (await ask({ kind: 'write', value: text })),
    read: async () => (await ask({ kind: 'read' })).value ?? '',
  }
}

/** Firefox: the event page's own clipboard (clipboardRead and clipboardWrite). */
export function directBackend(): ClipboardBackend {
  return {
    write: (text) => navigator.clipboard.writeText(text),
    read: () => navigator.clipboard.readText(),
  }
}

/** What a page has to write the clipboard with, each a try: its own API, then the editing commands. */
export interface PageClipboardParts {
  writeText?: (text: string) => Promise<void>
  copy: (text: string) => void
}

/** The page's own clipboard: `navigator.clipboard` where it allows a write, else `execCommand('copy')`. Reads nothing. */
export function pageBackend(
  parts: PageClipboardParts = {
    writeText: (text) => navigator.clipboard.writeText(text),
    copy: copyText,
  },
): ClipboardBackend {
  return {
    async write(text) {
      try {
        if (parts.writeText !== undefined) return await parts.writeText(text)
      } catch {
        // No click behind it: the editing commands next
      }
      parts.copy(text)
    },
    read: () => Promise.reject(new Error('clipboard unreadable')),
  }
}

/**
 * Safari: the Mac app's extension handler writes the system clipboard, with no click and with the entry marked as concealed for
 * clipboard managers, and answers the pasteboard's change count. It clears the clipboard later only if that count is still the
 * one the copy left, so something copied since is never erased, and nothing is ever read back. `page` is the fallback for a
 * build whose handler is not ours: it writes, and, with no count, a copy it made is left to the person.
 */
export function safariBackend(native: NativeCall | null, page: ClipboardBackend): ClipboardBackend {
  return {
    async write(text, seconds) {
      if (native !== null) {
        try {
          const args = seconds === undefined ? { value: text } : { value: text, seconds }
          return (await askNative(native, 'write', args)).count
        } catch {
          // Not our handler, or it failed: the page tries
        }
      }
      return page.write(text)
    },
    read: () => Promise.reject(new Error('clipboard unreadable')),
    async clearIfUnchanged(token) {
      if (native === null) return
      await askNative(native, 'clear', { count: token })
    },
  }
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length !== 64 || !/^[0-9a-f]{64}$/i.test(hex)) return null
  const out = new Uint8Array(new ArrayBuffer(32))
  for (let i = 0; i < 32; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

async function importHmacKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

async function hmacDigest(key: CryptoKey, text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes))
  return toHex(mac)
}

interface Copied {
  /** Keyed HMAC-SHA256 digest of the copied text; omitted when the backend uses a change-count `token`. */
  digest?: string
  due: number
  /** What the backend answered the write: a later clear is of the clipboard only if it is still as it left it. */
  token?: number
  /** Transient clear failures seen so far; stops retrying once exhausted (e.g. unreadable fallback backend). */
  retries?: number
}

const maxClearRetries = 5
const retryTimerMs = 5_000
const minAlarmMs = 30_000

export class ClipboardManager {
  private chain: Promise<unknown> = Promise.resolve()
  /** Whether `chrome.storage.session` is known to be restricted to trusted contexts (false on Safari). */
  private trusted = true
  /** The record of a copy compared by digest when `!trusted`: Safari's `storage.session` gets no digest and no key. */
  private memory: Copied | undefined
  /** Ephemeral per-session HMAC-SHA256 key (kept in memory, and in trusted `storage.session` across worker restarts). */
  private hmacKey: CryptoKey | undefined

  constructor(
    private readonly backend: ClipboardBackend,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * When false (Safari), keeps digests and HMAC keys in memory only and wipes any session entries of them. A change count is no
   * secret, so its record stays: the page that unloads must still clear when it wakes.
   */
  setSessionTrusted(trusted: boolean): Promise<void> {
    return this.serial(async () => {
      this.trusted = trusted
      if (trusted) return
      await chrome.storage.session.remove(hmacKeyName).catch(() => undefined)
      if ((await this.sessionRecord())?.digest !== undefined) await this.removeRecord()
    })
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work)
    this.chain = next.catch(() => undefined)
    return next
  }

  private async getHmacKey(createIfMissing: boolean): Promise<CryptoKey | undefined> {
    if (this.hmacKey !== undefined) return this.hmacKey
    if (this.trusted) {
      const stored = (
        (await chrome.storage.session.get(hmacKeyName).catch(() => ({}))) as Record<string, unknown>
      )[hmacKeyName]
      if (typeof stored === 'string') {
        const parsed = fromHex(stored)
        if (parsed !== null) {
          this.hmacKey = await importHmacKey(parsed)
          return this.hmacKey
        }
      }
    }
    if (!createIfMissing) return undefined
    const raw = new Uint8Array(new ArrayBuffer(32))
    crypto.getRandomValues(raw)
    this.hmacKey = await importHmacKey(raw)
    if (this.trusted) {
      await chrome.storage.session.set({ [hmacKeyName]: toHex(raw) })
    }
    return this.hmacKey
  }

  private async sessionRecord(): Promise<Copied | undefined> {
    return (
      (await chrome.storage.session.get(recordKey).catch(() => ({}))) as Record<string, unknown>
    )[recordKey] as Copied | undefined
  }

  private async loadRecord(): Promise<Copied | undefined> {
    if (!this.trusted && this.memory !== undefined) return { ...this.memory }
    return this.sessionRecord()
  }

  private async saveRecord(record: Copied): Promise<void> {
    if (!this.trusted && record.token === undefined) {
      await this.removeRecord()
      this.memory = { ...record }
      return
    }
    this.memory = undefined
    await chrome.storage.session.set({ [recordKey]: record })
  }

  private async removeRecord(): Promise<void> {
    this.memory = undefined
    await chrome.storage.session.remove(recordKey).catch(() => undefined)
  }

  private async matchesDigest(stored: Copied): Promise<boolean> {
    if (stored.digest === undefined) return false
    const key = await this.getHmacKey(false)
    if (key === undefined) return false
    return (await hmacDigest(key, await this.backend.read())) === stored.digest
  }

  /**
   * Copies, and clears after `seconds` if nothing else was copied meanwhile. Only a keyed HMAC
   * digest (or the write's token, where the backend gives one) is kept, in session storage (the digest
   * in memory only on Safari), to compare with later.
   */
  copy(value: string, seconds: number): Promise<void> {
    return this.serial(async () => {
      const token = await this.backend.write(value, seconds)
      const due = this.now() + seconds * 1000
      const record: Copied =
        typeof token === 'number'
          ? { due, token }
          : { digest: await hmacDigest((await this.getHmacKey(true))!, value), due }
      await this.saveRecord(record)
      // A timer for the short delays, since an MV3 alarm may be clamped to >=30s if the worker suspends;
      // the alarm is the fallback when the worker has been stopped meanwhile.
      setTimeout(() => void this.clear(), Math.max(0, seconds * 1000))
      await chrome.alarms.create(clipboardAlarm, { when: due })
    })
  }

  /** Empties the clipboard if it still holds what was copied last, and it is time. */
  clear(): Promise<void> {
    return this.serial(async () => {
      const stored = await this.loadRecord()
      if (stored === undefined || this.now() < stored.due - 500) return
      try {
        // A backend that can't read (Safari's) clears by the token it gave: the clipboard's own count of changes
        if (stored.token !== undefined && this.backend.clearIfUnchanged !== undefined)
          await this.backend.clearIfUnchanged(stored.token)
        else if (await this.matchesDigest(stored)) await this.backend.write('')
        // Only remove the record once the check/clear succeeded so transient errors can retry
        await this.removeRecord()
        await chrome.alarms.clear(clipboardAlarm)
      } catch {
        const retries = (stored.retries ?? 0) + 1
        if (retries >= maxClearRetries) {
          await this.removeRecord()
          await chrome.alarms.clear(clipboardAlarm)
          return
        }
        await this.saveRecord({ ...stored, retries })
        setTimeout(() => void this.clear(), retryTimerMs)
        await chrome.alarms.create(clipboardAlarm, { when: this.now() + minAlarmMs })
      }
    })
  }

  /** Empties the clipboard immediately if it still holds what Klavidor copied last (used on lock and removal). */
  clearNow(): Promise<void> {
    return this.serial(async () => {
      const stored = await this.loadRecord()
      if (stored !== undefined) {
        try {
          if (stored.token !== undefined && this.backend.clearIfUnchanged !== undefined)
            await this.backend.clearIfUnchanged(stored.token)
          else if (await this.matchesDigest(stored)) await this.backend.write('')
        } catch {
          // Lock and removal must never fail if the clipboard backend is unavailable or unfocused
        }
        await this.removeRecord()
        await chrome.alarms.clear(clipboardAlarm).catch(() => undefined)
      }
      this.hmacKey = undefined
      if (this.trusted) {
        await chrome.storage.session.remove(hmacKeyName).catch(() => undefined)
      }
    })
  }

  async alarm(name: string): Promise<void> {
    if (name === clipboardAlarm) await this.clear()
  }
}
