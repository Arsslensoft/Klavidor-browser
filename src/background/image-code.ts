// "Add code to Klavidor" on an image (README: the right-click menu). The image is read here, the QR code in it by the core (the same
// reader as Add a code and the transfer tab), and what it holds is kept for a few minutes, in memory, until the page that adds it asks:
//
// - an `otpauth://` link goes to Add a code in the popup, previewed and named before it is added;
// - an `otpauth-migration://` link (Google Authenticator's export) goes to the transfer tab's import, which reads the image again.
//
// Getting the picture is the hard part. A `data:` address is the picture. An `http(s)` one is fetched from here, which works where the
// extension may reach the site (the all-sites access, or the site's own CORS answer). A `blob:` address, an SVG, or a picture the
// background may not fetch is asked of the content script of the frame the picture is in, which draws it as the page does. When even
// that can't, the tab in front is captured (activeTab, which the right-click gives) and the code is looked for in what is on screen.
//
// The vault may be locked: the code is read and kept, the popup or tab that opens shows the unlock first and asks after.
import type { ImageCodeTaken } from '../shared/fill-api'
import type { ToContent } from '../shared/messages'
import type { Deps } from './deps'
import { openPopup } from './popup-open'
import { injectContentScript } from './site-access'
import { websiteOf } from './site'
import { keepMs } from './tabs'

export const imageMenuId = 'klavidor-add-code'
const heldKey = 'kemlock_image_code'

/** The longest picture taken, as the characters of its data URL (the transfer tab takes 22 million). */
export const longestImage = 12 * 1024 * 1024
/** Above this a picture is held in memory only, not in the session storage. */
const sessionLimit = 2 * 1024 * 1024

type Held =
  | { kind: 'link'; link: string; host: string | null; at: number }
  | { kind: 'migration'; image: string; at: number }

/** Why an image gave no code, as the notification says it. */
export type ImageProblem = 'unreadable' | 'noQr' | 'notOtp' | 'screen'

const isSvgUrl = (address: string): boolean =>
  /^data:image\/svg/i.test(address) || /^https?:[^#?]*\.svg(?:[?#]|$)/i.test(address)

/** The base64 of bytes, in pieces the call stack can take. */
export function base64Of(bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

function isPrivateIpv4Octets(a: number, b: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  )
}

/** Parses an IPv6 literal (with optional `::` compression and embedded dotted-quad IPv4) into eight 16-bit groups. */
function parseIpv6(raw: string): number[] | null {
  // Strip zone index (e.g. `fe80::1%eth0`)
  const zone = raw.indexOf('%')
  const addr = zone >= 0 ? raw.slice(0, zone) : raw
  const halves = addr.split('::')
  if (halves.length > 2) return null

  const parsePart = (part: string, allowIpv4Tail: boolean): number[] | null => {
    if (part === '') return []
    const tokens = part.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!
      if (allowIpv4Tail && i === tokens.length - 1 && token.includes('.')) {
        const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(token)
        if (octets === null) return null
        const nums = [Number(octets[1]), Number(octets[2]), Number(octets[3]), Number(octets[4])]
        if (nums.some((n) => n > 255)) return null
        out.push((nums[0]! << 8) | nums[1]!, (nums[2]! << 8) | nums[3]!)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null
        out.push(Number.parseInt(token, 16))
      }
    }
    return out
  }

  if (halves.length === 1) {
    const groups = parsePart(halves[0]!, true)
    return groups !== null && groups.length === 8 ? groups : null
  }
  const head = parsePart(halves[0]!, false)
  const tail = parsePart(halves[1]!, true)
  if (head === null || tail === null) return null
  const missing = 8 - (head.length + tail.length)
  if (missing < 1) return null
  return [...head, ...Array<number>(missing).fill(0), ...tail]
}

/**
 * Whether [host] (a URL's `hostname`) is this machine's or a private network's: `localhost`, a name that only a local network
 * resolves, a loopback, private, link-local, multicast, transition or carrier-grade address (IPv4 and IPv6). An image there is
 * never fetched from the background, which could be made to reach what a page of a site can't.
 */
export function isPrivateHost(host: string): boolean {
  const name = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (
    name === '' ||
    name === 'localhost' ||
    // A name of one label is one a local network resolves (`nas`)
    (!name.includes('.') && !name.includes(':')) ||
    /\.(?:localhost|local|internal|lan|home|corp|intranet)$/.test(name)
  )
    return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name)
  if (v4 !== null) {
    const nums = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])]
    if (nums.some((n) => n > 255)) return true
    return isPrivateIpv4Octets(nums[0]!, nums[1]!)
  }
  if (name.includes(':')) {
    const g = parseIpv6(name)
    // Unparseable IPv6-like host: fail closed
    if (g === null) return true
    const [g0, g1, g2, g3, g4, g5] = g as [number, number, number, number, number, number]
    const zeroPrefix6 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0
    const ipv4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff
    const ipv4Translated = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0
    const nat64WellKnown =
      g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0
    const nat64Local = g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001
    const discard = g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0
    const teredo = g0 === 0x2001 && g1 === 0x0000
    const documentation = g0 === 0x2001 && g1 === 0x0db8
    const sixToFour = g0 === 0x2002
    const uniqueLocal = (g0 & 0xfe00) === 0xfc00
    const linkLocal = (g0 & 0xffc0) === 0xfe80
    const siteLocal = (g0 & 0xffc0) === 0xfec0
    const multicast = (g0 & 0xff00) === 0xff00
    return (
      zeroPrefix6 ||
      ipv4Mapped ||
      ipv4Translated ||
      nat64WellKnown ||
      nat64Local ||
      discard ||
      teredo ||
      documentation ||
      sixToFour ||
      uniqueLocal ||
      linkLocal ||
      siteLocal ||
      multicast
    )
  }
  // A bare number or a hex address (http://2130706433/) is an IPv4 address written another way
  return /^(?:0x[0-9a-f]+|\d+)$/.test(name)
}

/** Maximum raw image bytes before base64 expansion exceeds `longestImage`. */
const maxImageBytes = Math.floor(longestImage / 1.4)

/** Reads at most [limit] bytes from [response], cancelling the stream early when exceeded. */
async function readBounded(response: Response, limit: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    return bytes.length === 0 || bytes.length > limit ? null : bytes
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined || value.byteLength === 0) continue
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) return null
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** The picture at an `https` address as a data URL, or null when it can't be had, isn't a bitmap or is too long. */
export async function fetchImage(address: string): Promise<string | null> {
  try {
    const url = new URL(address)
    // Only fetch over HTTPS from the background; `http:` falls back to `viaPage` / visible screenshot
    if (url.protocol !== 'https:' || isPrivateHost(url.hostname)) return null
    // A redirect is refused: it could lead anywhere, the private network included
    const response = await fetch(address, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    })
    if (!response.ok) return null
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!type.startsWith('image/') || type.includes('svg')) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }
    const bytes = await readBounded(response, maxImageBytes)
    if (bytes === null) return null
    return `data:${type};base64,${base64Of(bytes)}`
  } catch {
    return null
  }
}

/** Where an image is drawn in the tab, in CSS pixels, and how many screenshot pixels are one of them. */
interface Rect {
  box: { x: number; y: number; width: number; height: number }
  ratio: number
}

/** The part of the screenshot [shot] the image [rect] covers, with a margin for the code's quiet zone; null when it can't be cut. */
async function cropTo(shot: string, rect: Rect): Promise<string | null> {
  try {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function')
      return null
    const bitmap = await createImageBitmap(await (await fetch(shot)).blob())
    const margin = 8 * rect.ratio
    const x = Math.max(0, Math.floor(rect.box.x * rect.ratio - margin))
    const y = Math.max(0, Math.floor(rect.box.y * rect.ratio - margin))
    const width = Math.min(bitmap.width - x, Math.ceil(rect.box.width * rect.ratio + 2 * margin))
    const height = Math.min(bitmap.height - y, Math.ceil(rect.box.height * rect.ratio + 2 * margin))
    if (width < 8 || height < 8) return null
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (context === null) return null
    context.drawImage(bitmap, x, y, width, height, 0, 0, width, height)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    return `data:image/png;base64,${base64Of(new Uint8Array(await blob.arrayBuffer()))}`
  } catch {
    return null
  }
}

/** Takes what the background needs of itself to read an image and say what came of it. */
export interface ImageHost {
  d: Deps
  /** Tells the person something went wrong, in a notification. */
  say(problem: ImageProblem): Promise<void>
}

export class ImageCodes {
  private memory: Held | undefined

  constructor(private readonly host: ImageHost) {}

  private get d(): Deps {
    return this.host.d
  }

  /** The right-click on an image was used. */
  async fromMenu(
    info: chrome.contextMenus.OnClickData,
    tab: chrome.tabs.Tab | undefined,
  ): Promise<void> {
    if (tab?.id === undefined) return
    const tabId = tab.id
    let got: { image: string; screen: boolean } | null
    try {
      got = await this.imageOf(info, tab)
    } catch {
      got = null
    }
    if (got === null) return this.host.say('unreadable')
    const image = got.image
    // The whole visible page was looked at, not the picture that was clicked: the person is told, whatever comes of it
    if (got.screen) await this.host.say('screen')
    let text: string | null
    try {
      text = await this.d.core.readQr(image)
    } catch {
      return this.host.say('unreadable')
    }
    if (text === null) return this.host.say('noQr')
    const link = text.trim()
    const lower = link.toLowerCase()
    if (lower.startsWith('otpauth://')) {
      const address = info.pageUrl ?? tab.url
      await this.hold({
        kind: 'link',
        link,
        host: address === undefined ? null : websiteOf(address),
        at: this.d.now(),
      })
      await openPopup(tabId)
    } else if (lower.startsWith('otpauth-migration://')) {
      await this.hold({ kind: 'migration', image, at: this.d.now() })
      await chrome.tabs.create({ url: chrome.runtime.getURL('src/transfer/index.html#import') })
    } else return this.host.say('notOtp')
  }

  /**
   * The picture of the image that was clicked, by the ways in the file's header; null when none works. The last way is the tab's
   * screenshot, cropped to the clicked image when the top frame says where it is drawn; otherwise it is the whole visible page
   * (`screen`), which the person is told.
   */
  private async imageOf(
    info: chrome.contextMenus.OnClickData,
    tab: chrome.tabs.Tab,
  ): Promise<{ image: string; screen: boolean } | null> {
    const src = info.srcUrl
    if (src !== undefined && src !== '') {
      if (/^data:image\//i.test(src) && !isSvgUrl(src))
        return src.length <= longestImage ? { image: src, screen: false } : null
      if (/^https?:/i.test(src) && !isSvgUrl(src)) {
        const fetched = await fetchImage(src)
        if (fetched !== null) return { image: fetched, screen: false }
      }
      const drawn = await this.viaPage(tab.id!, info.frameId ?? 0, src)
      if (drawn !== null) return { image: drawn, screen: false }
    }
    let shot: string
    try {
      shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
    } catch {
      return null
    }
    if (src !== undefined && src !== '' && (info.frameId ?? 0) === 0 && tab.id !== undefined) {
      const rect = await this.rectOf(tab.id, src)
      const cropped = rect === null ? null : await cropTo(shot, rect)
      if (cropped !== null) return { image: cropped, screen: false }
    }
    return { image: shot, screen: true }
  }

  /** Where the top frame draws the `<img>` at [src], in CSS pixels, and the screen's pixel ratio; null when it can't say. */
  private async rectOf(tabId: number, src: string): Promise<Rect | null> {
    try {
      const message: ToContent = { kind: 'imageRect', src }
      const answer = (await chrome.tabs.sendMessage(tabId, message, { frameId: 0 })) as
        { ok?: unknown; rect?: Partial<Rect['box']>; ratio?: unknown } | undefined
      const box = answer?.rect
      if (
        answer?.ok !== true ||
        box === undefined ||
        ![box.x, box.y, box.width, box.height].every(
          (n) => typeof n === 'number' && Number.isFinite(n),
        ) ||
        typeof answer.ratio !== 'number' ||
        !(answer.ratio > 0)
      )
        return null
      return { box: box as Rect['box'], ratio: answer.ratio }
    } catch {
      return null
    }
  }

  /** Asks the content script of the frame to draw the picture, giving the frame the script first when it has none. */
  private async viaPage(tabId: number, frameId: number, src: string): Promise<string | null> {
    const ask = async (): Promise<string | null> => {
      const message: ToContent = { kind: 'imageData', src }
      const answer = (await chrome.tabs.sendMessage(tabId, message, { frameId })) as
        { ok?: unknown; dataUrl?: unknown } | undefined
      return answer?.ok === true &&
        typeof answer.dataUrl === 'string' &&
        answer.dataUrl.length <= longestImage &&
        /^data:image\//i.test(answer.dataUrl)
        ? answer.dataUrl
        : null
    }
    try {
      return await ask()
    } catch {
      try {
        await injectContentScript(tabId, [frameId])
        return await ask()
      } catch {
        return null
      }
    }
  }

  /* ------------------------------------------------------------------------------------------- */
  /* What is held                                                                                   */
  /* ------------------------------------------------------------------------------------------- */

  private async hold(held: Held): Promise<void> {
    this.memory = held
    const size = held.kind === 'migration' ? held.image.length : held.link.length
    if (this.d.vault.sessionTrusted && size <= sessionLimit)
      await chrome.storage.session.set({ [heldKey]: held })
    else await chrome.storage.session.remove(heldKey).catch(() => undefined)
  }

  private async held(): Promise<Held | undefined> {
    let held = this.memory
    if (held === undefined && this.d.vault.sessionTrusted)
      held = (await chrome.storage.session.get(heldKey))[heldKey] as Held | undefined
    if (held === undefined) return undefined
    if (this.d.now() - held.at > keepMs) {
      await this.drop()
      return undefined
    }
    return held
  }

  async drop(): Promise<void> {
    this.memory = undefined
    await chrome.storage.session.remove(heldKey).catch(() => undefined)
  }

  /**
   * The code an image's menu read, for the page that adds it, once. A link is previewed by the core (a link it can't read is told
   * `notAnOtpauth`); a migration is opened as an import. A held code of the other kind stays for its own page.
   */
  async take(kind: 'link' | 'migration'): Promise<ImageCodeTaken | null> {
    const held = await this.held()
    if (held === undefined || held.kind !== kind) return null
    const { core } = this.d
    if (held.kind === 'link') {
      const preview = await core.previewCode(held.link)
      await this.drop()
      return {
        kind: 'link',
        preview: {
          otpauth: held.link,
          issuer: preview.issuer,
          account: preview.account,
          ...(held.host === null ? {} : { website: held.host }),
          ...(preview.existing === null ? {} : { existing: preview.existing }),
        },
      }
    }
    const opened = await core.transferOpenQr([held.image])
    await this.drop()
    return { kind: 'migration', opened }
  }
}
