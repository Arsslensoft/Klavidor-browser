// Whether the web vault of a Klavidor Server the person is signed in to is the one its release signed: when a tab opens it, the
// signed manifest is fetched, both signatures are checked in the core against the keys built in here, and every file it lists
// is fetched and compared. A server can answer this check differently from the page, so a pass is never a proof; a mismatch is
// always a warning.
import {
  isWebProblem,
  webUnchecked,
  type WebCheck,
  type WebManifestSignature,
  type WebProblem,
  type WebResult,
} from '../shared/web-check'
import { WEB_MANIFEST_KEYS, type WebManifestKey } from '../shared/web-manifest-keys'

/** What is kept in `storage.local` for each server: nothing secret. */
export const webServersKey = 'kemlock_web_servers'

interface ServerRecord {
  /** The highest release whose web vault passed. */
  highest?: string
  check?: { result: WebResult; at: number }
  /** When a check began that has not ended: kept, so a worker stopped in one does not leave an old pass standing. */
  running?: number
  /** When the person was last shown a warning, and of what. */
  warned?: { problem: WebProblem; at: number }
  /** The vault no longer syncs there: nothing is checked, and only [highest] is kept. */
  left?: true
}

type Records = Record<string, ServerRecord>

/** The files a server's signed list names. */
interface Signed {
  hashes: Map<string, string>
  index: string
}

/** An address to ask for, and the hash its answer has to have. */
interface Wanted {
  url: string
  hash: string
  mayBeMissing?: boolean
}

/** The results that came with a signed list, against which another address can be compared. */
const listed: readonly WebResult[] = ['verified', 'files', 'release', 'older']

const manifestLimit = 1024 * 1024
const signatureLimit = 16 * 1024
const configLimit = 256 * 1024
const fileLimit = 32 * 1024 * 1024
const totalLimit = 128 * 1024 * 1024
const filesLimit = 4000
/**
 * A page that changes its address often has all its files read once in this long, the address alone in between, and it is warned
 * of once in ten times that.
 */
const againMs = 60_000
const warnAgainMs = 10 * againMs
/** How long one check may take: a server that answers slowly enough would otherwise never be told of. */
const checkLimitMs = 120_000
/** How long a server that looked wrong is left before it is looked at again. */
const settleMs = 5_000

export interface WebIntegrityHost {
  verify(input: WebManifestSignature): Promise<boolean>
  /** Shows the person the warning. */
  warn(server: string, problem: WebProblem): Promise<void>
  now(): number
  /** Waits for a server's answer to settle before a second look. */
  settle?(): Promise<void>
  fetch?: typeof fetch
  keys?: readonly WebManifestKey[]
}

/** A server's address as its web root: no trailing slash, https only. */
export function webRoot(server: string): string | null {
  try {
    const url = new URL(server)
    if (url.protocol !== 'https:') return null
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

/** Whether [address] is a page of the web vault served at [root], and not one of the API's own. */
export function isWebVaultPage(address: string, root: string): boolean {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return false
  }
  const page = `${url.origin}${url.pathname}`
  if (page !== root && !page.startsWith(`${root}/`)) return false
  return !/^\/(kem|admin\/v1|fed\/v1)(\/|$)/.test(page.slice(root.length))
}

/** Releases by their numbers, a candidate before its release: negative when [a] is older than [b]. */
export function compareReleases(a: string, b: string): number {
  const split = (text: string) => {
    const [numbers = '', candidate] = (text.split('+')[0] ?? '').split(/-(.*)/s)
    return { numbers: numbers.split('.'), candidate: candidate?.split('.') ?? [] }
  }
  const part = (x: string, y: string) =>
    /^\d+$/.test(x) && /^\d+$/.test(y) ? Number(x) - Number(y) : x < y ? -1 : x > y ? 1 : 0
  const x = split(a)
  const y = split(b)
  for (let at = 0; at < Math.max(x.numbers.length, y.numbers.length); at++) {
    const difference = part(x.numbers[at] ?? '0', y.numbers[at] ?? '0')
    if (difference !== 0) return difference
  }
  if (x.candidate.length === 0 || y.candidate.length === 0)
    return y.candidate.length - x.candidate.length
  for (let at = 0; at < Math.min(x.candidate.length, y.candidate.length); at++) {
    const difference = part(x.candidate[at]!, y.candidate[at]!)
    if (difference !== 0) return difference
  }
  return x.candidate.length - y.candidate.length
}

const base64 = (bytes: Uint8Array): string => {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

const sha384 = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  base64(new Uint8Array(await crypto.subtle.digest('SHA-384', bytes)))

/** What the page opened at [address] has to answer, or nothing when that is the root or a file the list does not speak of. */
function opened(root: string, address: string, list: Signed): Wanted | undefined {
  const page = new URL(address)
  const bare = `${page.origin}${page.pathname}`
  const path = bare.startsWith(`${root}/`) ? bare.slice(root.length + 1) : ''
  // Asked with its query, as the tab asked: a server can answer the two differently
  const url = `${bare}${page.search}`
  if (path === '')
    return page.search === '' ? undefined : { url: `${root}/${page.search}`, hash: list.index }
  if (unlisted.includes(path)) return undefined
  const own = list.hashes.get(path)
  if (own !== undefined) return { url, hash: own }
  // An address the server has no file for answers with the app's page, or 404 where it looks like a file's
  const file = path.startsWith('assets/') || (path.split('/').at(-1) ?? '').includes('.')
  return { url, hash: list.index, mayBeMissing: file }
}

/** A listed path that stays under the web root. */
const safePath = (path: string): boolean =>
  path !== '' &&
  !/^[/\\]|[\\?#%]|^[a-z][a-z0-9+.-]*:/i.test(path) &&
  path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')

/** No answer at all: a network failure or a timeout. */
class Unreachable extends Error {}

/** A check that took too long. */
class Unfinished extends Error {}

/** What a server answered: the bytes of a 200 that fits, else only its status (0 for a redirect, which is not followed). */
type Answer = { bytes: Uint8Array<ArrayBuffer> } | { status: number }

/** A gateway's word that the server is away, which says nothing of what it serves. */
const away = (status: number) => status === 502 || status === 503 || status === 504

/** Served beside the web vault and not listed in its manifest. */
const unlisted = ['web-manifest.json', 'web-manifest.sig.json', 'web-build.json']

const object = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const parse = (bytes: Uint8Array): Record<string, unknown> | null => {
  try {
    return object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
  } catch {
    return null
  }
}

export class WebIntegrity {
  private readonly running = new Map<string, Promise<void>>()
  private chain: Promise<unknown> = Promise.resolve()
  /** The last signed list read from each server, while the worker lives. */
  private readonly signed = new Map<string, Signed>()

  constructor(private readonly host: WebIntegrityHost) {}

  /**
   * A tab shows [address]. [signedIn] is the server the open vault syncs with, null when it is open and syncs with none (the
   * servers kept are then forgotten), and undefined while it is locked and can't say.
   */
  async visited(address: string, signedIn: string | null | undefined): Promise<void> {
    // The vault syncs with none of them now: the highest release each passed with stays, for a later sign-in
    if (signedIn === null)
      return void (await this.change((all) =>
        Object.fromEntries(
          Object.entries(all).flatMap(([root, { highest }]): [string, ServerRecord][] =>
            highest === undefined ? [] : [[root, { highest, left: true }]],
          ),
        ),
      ))
    const current = signedIn === undefined ? null : webRoot(signedIn)
    let records = await this.records()
    if (current !== null && (records[current] === undefined || records[current]?.left === true))
      records = await this.change((all) => {
        const highest = all[current]?.highest
        return { ...all, [current]: highest === undefined ? {} : { highest } }
      })
    const root = Object.keys(records).find(
      (one) => records[one]?.left !== true && isWebVaultPage(address, one),
    )
    if (root === undefined) return
    // One at a time for a server: an address opened during a check waits for the list that check reads
    const work: Promise<void> = (this.running.get(root) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.check(root, address))
      .finally(() => {
        if (this.running.get(root) === work) this.running.delete(root)
      })
    this.running.set(root, work)
    return work
  }

  /** What the last check of [server] found; one that has not ended is said so, unless a warning stands. */
  async last(server: string): Promise<WebCheck | null> {
    const root = webRoot(server)
    if (root === null) return null
    const { check, running } = (await this.records())[root] ?? {}
    if (running !== undefined && !(check !== undefined && isWebProblem(check.result)))
      return { server: root, result: 'unfinished', at: running }
    return check === undefined ? null : { server: root, ...check }
  }

  /**
   * The person says they changed what [server] serves themselves, back to an older release or to a web vault they built:
   * what was seen of it before is forgotten. No other warning is taken back this way.
   */
  async accept(server: string): Promise<void> {
    const root = webRoot(server)
    if (root === null) return
    await this.running.get(root)?.catch(() => undefined)
    await this.change((all) => {
      const result = all[root]?.check?.result
      if (result !== 'older' && result !== 'unsignedNow') return all
      this.signed.delete(root)
      return { ...all, [root]: {} }
    })
  }

  private async check(root: string, address: string): Promise<void> {
    const before = (await this.records())[root] ?? {}
    const now = this.host.now()
    // Within the minute the files are not all read again, but the address that was opened is still compared
    if (
      before.check !== undefined &&
      before.running === undefined &&
      now - before.check.at < againMs
    ) {
      const list = this.signed.get(root)
      if (list !== undefined) {
        if (await this.matches(root, address, list)) return
      }
      // A worker started again holds no list: a check of its own, where there was one to compare with
      else if (!listed.includes(before.check.result)) return
    }
    await this.change((all) => {
      const record = all[root]
      return record === undefined ? all : { ...all, [root]: { ...record, running: now } }
    })
    let found = await this.attempt(root, address, before)
    if (isWebProblem(found.result)) {
      // A server updated while it was looked at answers with parts of two releases: all of it is looked at again, with a
      // list read anew, before anything is said. A second look that can't be made takes nothing back
      await (this.host.settle?.() ?? new Promise((done) => setTimeout(done, settleMs)))
      const again = await this.attempt(root, address, before)
      if (!(webUnchecked as readonly string[]).includes(again.result)) found = again
    }
    const { result, release } = found
    // A check that could not be made takes back no warning
    if (
      (result === 'unreachable' || result === 'unfinished') &&
      before.check !== undefined &&
      isWebProblem(before.check.result)
    ) {
      await this.change((all) => {
        const record = all[root]
        if (record === undefined) return all
        const { running: _running, ...kept } = record
        return { ...all, [root]: kept }
      })
      return
    }
    await this.record(root, before, result, now, release)
  }

  private async attempt(
    root: string,
    address: string,
    before: ServerRecord,
  ): Promise<{ result: WebResult; release?: string }> {
    try {
      return await this.run(root, address, before)
    } catch (error) {
      return { result: error instanceof Unfinished ? 'unfinished' : 'unreachable' }
    }
  }

  /** Whether [address] alone is still served as the list read last says. */
  private async matches(root: string, address: string, list: Signed): Promise<boolean> {
    const wanted = opened(root, address, list) ?? { url: `${root}/`, hash: list.index }
    // No answer says nothing of what is served
    return this.same([wanted], this.host.now() + checkLimitMs).catch(() => true)
  }

  /** Keeps what was found, and shows the warning it calls for. */
  private async record(
    root: string,
    before: ServerRecord,
    result: WebResult,
    at: number,
    release?: string,
  ): Promise<void> {
    const now = this.host.now()
    const problem = isWebProblem(result) ? result : undefined
    const warn =
      problem !== undefined &&
      (before.warned?.problem !== problem || now - before.warned.at >= warnAgainMs)
    await this.change((all) => {
      // Signed out meanwhile: nothing of this server is kept
      const record = all[root]
      if (record === undefined || record.left) return all
      const { running: _running, ...kept } = record
      return {
        ...all,
        [root]: {
          ...kept,
          check: { result, at },
          ...(result === 'verified' && release !== undefined ? { highest: release } : {}),
          ...(warn ? { warned: { problem, at: now } } : {}),
        },
      }
    })
    if (warn) await this.host.warn(root, problem)
  }

  private async run(
    root: string,
    address: string,
    record: ServerRecord,
  ): Promise<{ result: WebResult; release?: string }> {
    const until = this.host.now() + checkLimitMs
    const keys = this.host.keys ?? WEB_MANIFEST_KEYS
    if (keys.length === 0) return { result: 'noKeys' }
    // The access the person gave the server at sign-in; no more is asked for here
    const allowed = await chrome.permissions
      .contains({ origins: [`https://${new URL(root).hostname}/*`] })
      .catch(() => false)
    if (!allowed) return { result: 'noAccess' }
    // From a server that was signed before, any other answer is a warning, unless a gateway says it is away. From one that never
    // was, a 404 says what it lacks and the rest says nothing
    const without = (status: number, lacking: WebResult): WebResult => {
      if (record.highest !== undefined) return away(status) ? 'unreachable' : 'unsignedNow'
      return status === 404 ? lacking : 'unreachable'
    }
    const manifest = await this.get(`${root}/web-manifest.json`, manifestLimit)
    if ('status' in manifest) return { result: without(manifest.status, 'noWebVault') }
    const signatures = await this.get(`${root}/web-manifest.sig.json`, signatureLimit)
    if ('status' in signatures) return { result: without(signatures.status, 'unsigned') }
    const signed = parse(signatures.bytes)
    if (
      signed === null ||
      typeof signed.keyId !== 'string' ||
      typeof signed.ed25519 !== 'string' ||
      typeof signed.mldsa65 !== 'string'
    )
      return { result: 'badSignature' }
    const key = keys.find((one) => one.keyId === signed.keyId)
    if (key === undefined) return { result: 'unknownKey' }
    const valid = await this.host.verify({
      manifest: base64(manifest.bytes),
      ed25519: signed.ed25519,
      mldsa65: signed.mldsa65,
      publicEd25519: key.ed25519,
      publicMldsa65: key.mldsa65,
    })
    if (!valid) return { result: 'badSignature' }
    // Parsed only once the signatures held: these are the bytes that were signed
    const content = parse(manifest.bytes)
    const files = object(content?.files)
    const release = content?.release
    if (content?.version !== 1 || files === null || typeof release !== 'string')
      return { result: 'badSignature' }
    // An older release than one seen is older whatever else the server says, or keeps to itself
    if (record.highest !== undefined && compareReleases(release, record.highest) < 0)
      return { result: 'older' }
    // A server that keeps its version to itself still has its files compared
    const config = await this.get(`${root}/kem/v1/config`, configLimit).catch(() => null)
    const served = config !== null && 'bytes' in config ? parse(config.bytes) : null
    if (served !== null && served.version !== release) return { result: 'release' }
    if (!(await this.sameFiles(root, address, files, until))) return { result: 'files' }
    // Without the server's version the check could not be made whole
    if (typeof served?.version !== 'string') return { result: 'unreachable' }
    return { result: 'verified', release }
  }

  /** Whether every listed file is served with its listed hash, and the pages of the app serve the listed `index.html`. */
  private async sameFiles(
    root: string,
    address: string,
    files: Record<string, unknown>,
    until: number,
  ): Promise<boolean> {
    const entries = Object.entries(files)
    const index = object(files['index.html'])?.sha384
    if (entries.length > filesLimit || typeof index !== 'string') return false
    const wanted: Wanted[] = []
    const hashes = new Map<string, string>()
    for (const [path, entry] of entries) {
      const hash = object(entry)?.sha384
      if (!safePath(path) || typeof hash !== 'string') return false
      hashes.set(path, hash)
      wanted.push({ url: `${root}/${path}`, hash })
    }
    const list = { hashes, index }
    this.signed.set(root, list)
    // The root, and the page the person opened: the server could serve other content there than under the file's own name
    wanted.push({ url: `${root}/`, hash: index })
    const page = opened(root, address, list)
    if (page !== undefined) wanted.push(page)
    return this.same(wanted, until)
  }

  private async same(wanted: readonly Wanted[], until: number): Promise<boolean> {
    let total = 0
    let at = 0
    let same = true
    const next = async (): Promise<void> => {
      while (same && at < wanted.length) {
        if (this.host.now() > until) throw new Unfinished()
        const { url, hash, mayBeMissing } = wanted[at++]!
        const answer = await this.get(url, fileLimit)
        if ('status' in answer) {
          if (!(mayBeMissing === true && answer.status === 404)) same = false
          continue
        }
        total += answer.bytes.length
        if (total > totalLimit || (await sha384(answer.bytes)) !== hash) same = false
      }
    }
    await Promise.all(Array.from({ length: 4 }, next))
    return same
  }

  /**
   * What the server answers at [url]. Asked as the page asks, with the cookies a proxy in front of the server may want, never
   * from a cache, and no redirect is followed. The body is read as it comes and left once it is over [limit]. Throws when
   * nothing answers.
   */
  private async get(url: string, limit: number): Promise<Answer> {
    try {
      const response = await (this.host.fetch ?? fetch)(url, {
        cache: 'no-store',
        credentials: 'include',
        redirect: 'manual',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(30_000),
      })
      if (response.status !== 200) return { status: response.status }
      const chunks: Uint8Array[] = []
      let length = 0
      const reader = response.body?.getReader()
      while (reader !== undefined) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.length
        if (length > limit) {
          await reader.cancel().catch(() => undefined)
          return { status: response.status }
        }
        chunks.push(value)
      }
      const bytes = new Uint8Array(length)
      let at = 0
      for (const chunk of chunks) {
        bytes.set(chunk, at)
        at += chunk.length
      }
      return { bytes }
    } catch {
      throw new Unreachable()
    }
  }

  private async records(): Promise<Records> {
    const stored = (await chrome.storage.local.get(webServersKey))[webServersKey] as unknown
    return (object(stored) as Records | null) ?? {}
  }

  /** Reads, changes and writes the records, one change at a time. */
  private change(edit: (all: Records) => Records): Promise<Records> {
    const work = async (): Promise<Records> => {
      const next = edit(await this.records())
      if (Object.keys(next).length === 0) await chrome.storage.local.remove(webServersKey)
      else await chrome.storage.local.set({ [webServersKey]: next })
      return next
    }
    const next = this.chain.then(work, work)
    this.chain = next.catch(() => undefined)
    return next
  }
}
