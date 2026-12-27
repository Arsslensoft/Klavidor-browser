// The check of a server's web vault: what is warned of, what is only "can't be checked", and what is never asked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebProblem } from '../shared/web-check'
import { installChromeMock, type ChromeMock } from './test/chrome-mock'
import { compareReleases, isWebVaultPage, WebIntegrity } from './web-integrity'

const server = 'https://vault.example'
const keys = [{ keyId: 'k1', ed25519: 'ed-public', mldsa65: 'pq-public' }]

let mock: ChromeMock
let served: Map<string, string>
/** Answers that are not a file: a status, or a failure to answer at all. */
let answers: Map<string, () => Response>
let warned: WebProblem[]
let now: number
let checker: WebIntegrity

const sha384 = async (text: string) =>
  btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest('SHA-384', new TextEncoder().encode(text))),
    ),
  )

/** A server with this web vault, its manifest signed or not. */
async function serve(
  release: string,
  files: Record<string, string>,
  signature: string | null = 'signed',
) {
  answers = new Map()
  served = new Map([[`${server}/kem/v1/config`, JSON.stringify({ version: release })]])
  const listed: Record<string, { sha384: string }> = {}
  for (const [path, text] of Object.entries(files)) {
    listed[path] = { sha384: await sha384(text) }
    served.set(`${server}/${path}`, text)
  }
  served.set(`${server}/`, files['index.html']!)
  served.set(`${server}/login`, files['index.html']!)
  served.set(
    `${server}/web-manifest.json`,
    JSON.stringify({ version: 1, release, commit: '', files: listed }),
  )
  if (signature !== null)
    served.set(
      `${server}/web-manifest.sig.json`,
      JSON.stringify({ keyId: 'k1', ed25519: signature, mldsa65: signature }),
    )
}

const fetched = vi.fn(async (input: string | URL | Request) => {
  const answer = answers.get(String(input))
  if (answer !== undefined) return answer()
  const body = served.get(String(input))
  return body === undefined ? new Response('not found', { status: 404 }) : new Response(body)
})

beforeEach(async () => {
  mock = installChromeMock()
  mock.granted.add('https://vault.example/*')
  warned = []
  now = 1_000_000
  fetched.mockClear()
  checker = new WebIntegrity({
    verify: async (input) => input.ed25519 === 'signed' && input.mldsa65 === 'signed',
    warn: async (_server, problem) => void warned.push(problem),
    now: () => now,
    settle: async () => undefined,
    fetch: fetched as typeof fetch,
    keys,
  })
  await serve('0.6.0', { 'index.html': '<p>vault</p>', 'assets/app.js': 'app()' })
})
afterEach(() => mock.uninstall())

/** A visit long enough after the last for the files to be read again. */
const visit = async (signedIn: string | null | undefined = server, page = `${server}/login`) => {
  now += 3_600_000
  await checker.visited(page, signedIn)
  return (await checker.last(server))?.result
}

describe('a server’s web vault', () => {
  it('passes when the signature holds and every file is the listed one', async () => {
    expect(await visit()).toBe('verified')
    expect(warned).toEqual([])
  })

  it('is checked while the vault is locked too, once the server is known', async () => {
    await visit()
    served.set(`${server}/assets/app.js`, 'steal()')
    expect(await visit(undefined)).toBe('files')
    expect(warned).toEqual(['files'])
  })

  it('warns of a changed file, a changed page and a signature that does not hold', async () => {
    served.set(`${server}/assets/app.js`, 'steal()')
    expect(await visit()).toBe('files')
    await serve('0.6.0', { 'index.html': '<p>vault</p>' })
    served.set(`${server}/login`, '<p>another page</p>')
    expect(await visit()).toBe('files')
    await serve('0.6.0', { 'index.html': '<p>vault</p>' }, 'forged')
    expect(await visit()).toBe('badSignature')
    expect(warned).toEqual(['files', 'files', 'badSignature'])
  })

  it('warns of an older release, and of a signature that is gone', async () => {
    await visit()
    await serve('0.5.9', { 'index.html': '<p>old</p>' })
    expect(await visit()).toBe('older')
    await serve('0.6.1', { 'index.html': '<p>vault</p>' }, null)
    expect(await visit()).toBe('unsignedNow')
    expect(warned).toEqual(['older', 'unsignedNow'])
  })

  it('says it cannot check, without warning, a web vault that was never signed', async () => {
    await serve('0.6.0', { 'index.html': '<p>vault</p>' }, null)
    expect(await visit()).toBe('unsigned')
    expect(warned).toEqual([])
  })

  it('asks a server nothing without access to it or a key to check against', async () => {
    mock.granted.clear()
    expect(await visit()).toBe('noAccess')
    checker = new WebIntegrity({
      verify: async () => true,
      warn: async () => undefined,
      now: () => now,
      fetch: fetched as typeof fetch,
      keys: [],
    })
    expect(await visit()).toBe('noKeys')
    expect(fetched).not.toHaveBeenCalled()
  })

  it('leaves other sites and the API’s own pages alone, and forgets the server at sign-out', async () => {
    await checker.visited('https://other.example/', server)
    await checker.visited(`${server}/kem/v1/webauthn`, server)
    expect(fetched).not.toHaveBeenCalled()
    await checker.visited(`${server}/login`, null)
    await checker.visited(`${server}/login`, undefined)
    expect(fetched).not.toHaveBeenCalled()
  })
})

describe('an answer that is not the file', () => {
  const status = (code: number) => () => new Response(null, { status: code })
  const failed = () => {
    throw new TypeError('Failed to fetch')
  }

  it('is a changed file, once the manifest holds: a redirect or an error', async () => {
    for (const code of [302, 404, 500, 503]) {
      answers.set(`${server}/assets/app.js`, status(code))
      expect(await visit(), `${code}`).toBe('files')
    }
  })

  it('warns when a signed server answers otherwise for its manifest or signature, and not when it is away', async () => {
    await visit()
    for (const [code, result] of [
      [500, 'unsignedNow'],
      [302, 'unsignedNow'],
      [503, 'unreachable'],
    ] as const) {
      await serve('0.6.0', { 'index.html': '<p>vault</p>' })
      await visit()
      answers.set(`${server}/web-manifest.sig.json`, status(code))
      expect(await visit(), `${code}`).toBe(result)
    }
    await serve('0.6.0', { 'index.html': '<p>vault</p>' })
    await visit()
    answers.set(`${server}/web-manifest.json`, failed)
    expect(await visit()).toBe('unreachable')
  })

  it('compares the files of a server that hides its version', async () => {
    answers.set(`${server}/kem/v1/config`, status(500))
    served.set(`${server}/assets/app.js`, 'steal()')
    expect(await visit()).toBe('files')
  })

  it('compares an opened address with a dot, and takes a 404 there', async () => {
    served.set(`${server}/login.html`, '<p>copied sign-in</p>')
    expect(await visit(server, `${server}/login.html`)).toBe('files')
    expect(await visit(server, `${server}/nothing.html`)).toBe('verified')
  })

  it('stops reading a body over its limit', async () => {
    let cancelled = false
    answers.set(
      `${server}/web-manifest.sig.json`,
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull: (stream) => stream.enqueue(new Uint8Array(8 * 1024)),
            cancel: () => {
              cancelled = true
            },
          }),
        ),
    )
    expect(await visit()).toBe('unreachable')
    expect(cancelled).toBe(true)
  })

  it('keeps the highest release of a server signed out of, for the next sign-in', async () => {
    await visit()
    await checker.visited(`${server}/login`, null)
    fetched.mockClear()
    await checker.visited(`${server}/login`, undefined)
    expect(fetched).not.toHaveBeenCalled()
    await serve('0.5.9', { 'index.html': '<p>old</p>' })
    expect(await visit()).toBe('older')
  })
})

describe('what a server does between two looks', () => {
  it('has every address compared, within the minute too', async () => {
    await visit()
    served.set(`${server}/login.html`, '<p>another page</p>')
    now += 5_000
    await checker.visited(`${server}/login.html`, server)
    expect((await checker.last(server))?.result).toBe('files')
    expect(warned).toEqual(['files'])
  })

  it('compares an address opened while a check runs', async () => {
    served.set(`${server}/other`, '<p>another page</p>')
    now += 3_600_000
    await Promise.all([
      checker.visited(`${server}/login`, server),
      checker.visited(`${server}/other`, server),
    ])
    expect((await checker.last(server))?.result).toBe('files')
  })

  it('is not believed about an older release for keeping its version to itself', async () => {
    await visit()
    const big = () => new Response('x'.repeat(300 * 1024))
    answers.set(`${server}/kem/v1/config`, big)
    expect(await visit()).toBe('unreachable')
    for (const answer of [() => new Response('no', { status: 403 }), big]) {
      await serve('0.5.9', { 'index.html': '<p>old</p>' })
      answers.set(`${server}/kem/v1/config`, answer)
      expect(await visit()).toBe('older')
    }
  })
})

describe('before anything is said', () => {
  const withSettle = (settle: () => Promise<unknown>) =>
    new WebIntegrity({
      verify: async (input) => input.ed25519 === 'signed' && input.mldsa65 === 'signed',
      warn: async (_server, problem) => void warned.push(problem),
      now: () => now,
      settle: async () => void (await settle()),
      fetch: fetched as typeof fetch,
      keys,
    })

  it('looks again, so a server updated during a check is not called changed', async () => {
    served.set(`${server}/assets/app.js`, 'the next release')
    checker = withSettle(() => serve('0.6.1', { 'index.html': '<p>next</p>' }))
    expect(await visit()).toBe('verified')
    expect(warned).toEqual([])
  })

  it('reads the list anew when a page opened within the minute differs', async () => {
    await visit()
    await serve('0.6.1', { 'index.html': '<p>next</p>' })
    now += 5_000
    await checker.visited(`${server}/login`, server)
    expect((await checker.last(server))?.result).toBe('verified')
    expect(warned).toEqual([])
  })

  it('keeps a warning when the second look cannot be made', async () => {
    served.set(`${server}/assets/app.js`, 'steal()')
    checker = withSettle(async () => {
      answers.set(`${server}/web-manifest.json`, () => new Response(null, { status: 503 }))
    })
    expect(await visit()).toBe('files')
    expect(warned).toEqual(['files'])
  })

  it('compares an opened address with its query', async () => {
    served.set(`${server}/?v=2`, '<p>another page</p>')
    expect(await visit(server, `${server}/?v=2`)).toBe('files')
    served.set(`${server}/login?next=vault`, '<p>vault</p>')
    expect(await visit(server, `${server}/login?next=vault`)).toBe('verified')
  })

  it('says a check that takes too long is not finished, and keeps no pass standing', async () => {
    await visit()
    served.set(`${server}/assets/app.js`, 'app()')
    answers.set(`${server}/kem/v1/config`, () => {
      now += 600_000
      return new Response(JSON.stringify({ version: '0.6.0' }))
    })
    expect(await visit()).toBe('unfinished')
    expect(warned).toEqual([])
  })

  it('forgets an older release only when the person says it is their doing', async () => {
    await visit()
    await serve('0.5.9', { 'index.html': '<p>old</p>' })
    expect(await visit()).toBe('older')
    await checker.accept(server)
    expect(await visit()).toBe('verified')
    served.set(`${server}/assets/app.js`, 'steal()')
    served.set(`${server}/index.html`, 'x')
    expect(await visit()).toBe('files')
    await checker.accept(server)
    expect((await checker.last(server))?.result).toBe('files')
  })
})

describe('addresses and releases', () => {
  it('takes a server under a path as its web root', () => {
    expect(isWebVaultPage('https://h.example/vault/login', 'https://h.example/vault')).toBe(true)
    expect(isWebVaultPage('https://h.example/vaultx', 'https://h.example/vault')).toBe(false)
    expect(isWebVaultPage('https://h.example/vault/kem/v1/x', 'https://h.example/vault')).toBe(
      false,
    )
  })

  it('orders releases by their numbers', () => {
    expect(compareReleases('0.10.0', '0.9.9')).toBeGreaterThan(0)
    expect(compareReleases('0.6.0', '0.6.0')).toBe(0)
    expect(compareReleases('0.6.0-rc.1', '0.6.0')).toBeLessThan(0)
    expect(compareReleases('0.6.0-rc.10', '0.6.0-rc.2')).toBeGreaterThan(0)
  })
})
