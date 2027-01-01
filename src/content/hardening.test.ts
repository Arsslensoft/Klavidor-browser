// @vitest-environment jsdom
// Content script automation signal tests: reports `automated: true` when `navigator.webdriver` is
// true, omits it in normal browsing, and renders no autofill buttons when background refuses.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Controller, type Call } from './controller'
import { startPasskeyBridge, type BridgeRuntime } from './passkey-bridge'
import { passkeyMarker } from './passkey-protocol'

const geometry = {
  rect: () => ({ left: 10, top: 10, width: 200, height: 32 }),
  elementsAt: () => [],
  viewport: () => ({ width: 1024, height: 768 }),
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('content controller automation detection', () => {
  it('reports automated: true when navigator.webdriver is true and renders no buttons', async () => {
    document.body.innerHTML =
      '<form><input type="email" autocomplete="username"><input type="password"></form>'
    const calls: { kind: string; args: unknown }[] = []
    const call: Call = vi.fn(async (kind, args) => {
      calls.push({ kind, args })
      if (kind === 'fields') return { buttons: false, listOnFocus: false } as never
      return undefined as never
    })
    const controller = new Controller({
      doc: document,
      call,
      pageUrl: 'chrome-extension://id/src/menu/index.html',
      label: 'Fill',
      origin: 'https://orbit-cloud.com',
      isTop: true,
      geometry,
      isAutomated: () => true,
    })

    await controller.scan()
    expect(calls[0]?.kind).toBe('fields')
    expect((calls[0]?.args as { automated?: boolean }).automated).toBe(true)
    expect(document.querySelectorAll('klavidor-badge')).toHaveLength(0)

    // contextTarget also reports automated: true so right-click/command autofill can enforce the guard (KB-N02)
    const input = document.querySelector<HTMLInputElement>('input[type="email"]')!
    input.focus()
    expect(controller.contextTarget()).toMatchObject({ kind: 'username', automated: true })
    controller.stop()
  })

  it('omits automated when navigator.webdriver is false (normal browsing)', async () => {
    document.body.innerHTML =
      '<form><input type="email" autocomplete="username"><input type="password"></form>'
    const calls: { kind: string; args: unknown }[] = []
    const call: Call = vi.fn(async (kind, args) => {
      calls.push({ kind, args })
      if (kind === 'fields') return { buttons: true, listOnFocus: true } as never
      return undefined as never
    })
    const controller = new Controller({
      doc: document,
      call,
      pageUrl: 'chrome-extension://id/src/menu/index.html',
      label: 'Fill',
      origin: 'https://orbit-cloud.com',
      isTop: true,
      geometry,
      isAutomated: () => false,
    })

    await controller.scan()
    expect(calls[0]?.kind).toBe('fields')
    expect('automated' in (calls[0]?.args as object)).toBe(false)
    controller.stop()
  })

  it('retries reporting automated: true on next scan when initial fields call fails (Item 10)', async () => {
    let attempts = 0
    const call: Call = vi.fn(async (kind) => {
      if (kind === 'fields') {
        attempts += 1
        if (attempts === 1) throw new Error('worker waking')
        return { buttons: false, listOnFocus: false } as never
      }
      return undefined as never
    })
    const controller = new Controller({
      doc: document,
      call,
      pageUrl: 'chrome-extension://id/src/menu/index.html',
      label: 'Fill',
      origin: 'https://orbit-cloud.com',
      isTop: true,
      geometry,
      isAutomated: () => true,
    })

    await controller.scan()
    expect(attempts).toBe(1)
    await controller.scan()
    expect(attempts).toBe(2)
    controller.stop()
  })

  it('sends automated: true on passkeyBegin when navigator.webdriver is true (Item 2)', async () => {
    const sent: unknown[] = []
    const runtime: BridgeRuntime = {
      id: 'ext',
      sendMessage: vi.fn(async (msg) => {
        sent.push(msg)
        return { ok: true, value: { outcome: 'fallback' } }
      }),
      onMessage: { addListener: vi.fn() },
    }
    const listeners: ((event: MessageEvent) => void)[] = []
    const fakeWin = {
      top: null as unknown,
      self: null as unknown,
      navigator: { webdriver: true },
      addEventListener: (_type: string, fn: (event: MessageEvent) => void) => listeners.push(fn),
    }
    fakeWin.top = fakeWin
    fakeWin.self = fakeWin
    startPasskeyBridge(fakeWin as unknown as Window, runtime)

    const posted: unknown[] = []
    const fakePort = {
      postMessage: (m: unknown) => posted.push(m),
      close: vi.fn(),
      onmessage: null,
    }
    for (const fn of listeners) {
      fn({
        source: fakeWin,
        data: {
          [passkeyMarker]: 1,
          op: 'begin',
          id: 'a'.repeat(32),
          type: 'get',
          conditional: false,
          options: { challenge: 'abc' },
        },
        ports: [fakePort],
      } as unknown as MessageEvent)
    }
    await Promise.resolve()
    expect(sent[0]).toMatchObject({ kind: 'passkeyBegin', automated: true })
  })
})
