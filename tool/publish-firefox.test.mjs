import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// .github/scripts/publish-firefox.mjs against a stand-in for addons.mozilla.org on this machine
const script = resolve('.github/scripts/publish-firefox.mjs')
const addon = 'kemlock@arsslensoft.com'
const secret = 'open sesame'

describe('publish-firefox.mjs', () => {
  let folder
  let server
  let requests
  let valid
  // The status of each answer to the source archive in turn; 200 once the list is empty
  let sourceAnswers
  let submitStatus

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'klavidor-publish-firefox-'))
    writeFileSync(join(folder, 'klavidor-1.0.0-firefox.zip'), 'the built zip')
    writeFileSync(join(folder, 'source.zip'), 'the source')
    requests = []
    valid = true
    sourceAnswers = []
    submitStatus = 200
    let asked = 0
    server = createServer((request, response) => {
      const chunks = []
      request.on('data', (chunk) => chunks.push(chunk))
      request.on('end', () => {
        const { method, url, headers } = request
        requests.push({ method, url, headers, body: Buffer.concat(chunks).toString() })
        const answer = (body, status = 200) => {
          response.writeHead(status, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify(body))
        }
        const upload = { uuid: 'abc123', processed: false, valid: false, version: '1.0.0' }
        if (method === 'POST') answer(upload)
        else if (method === 'GET') {
          answer(++asked < 2 ? upload : { ...upload, processed: true, valid })
        } else if (method === 'PUT') {
          const version = { id: 7, edit_url: 'https://example.invalid/7' }
          answer({ guid: addon, version }, submitStatus)
        } else {
          answer({ id: 7 }, sourceAnswers.shift())
        }
      })
    })
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
  })
  afterEach(async () => {
    await new Promise((done) => server.close(done))
    rmSync(folder, { recursive: true, force: true })
  })

  const run = (env = {}) =>
    new Promise((done) => {
      const child = spawn(
        process.execPath,
        [script, join(folder, 'klavidor-1.0.0-firefox.zip'), join(folder, 'source.zip')],
        {
          env: {
            PATH: process.env.PATH,
            AMO_BASE_URL: `http://127.0.0.1:${server.address().port}/api/v5/`,
            AMO_POLL_MS: '10',
            AMO_JWT_ISSUER: 'user:1:2',
            AMO_JWT_SECRET: secret,
            ...env,
          },
        },
      )
      let output = ''
      child.stdout.on('data', (data) => (output += data))
      child.stderr.on('data', (data) => (output += data))
      child.on('close', (status) => done({ status, output }))
    })

  it('submits a listed version, then its source, and never prints the secret', async () => {
    const { status, output } = await run()
    expect(status, output).toBe(0)
    expect(output).not.toContain(secret)
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'POST /api/v5/addons/upload/',
      'GET /api/v5/addons/upload/abc123/',
      'GET /api/v5/addons/upload/abc123/',
      `PUT /api/v5/addons/addon/${addon}/`,
      `PATCH /api/v5/addons/addon/${addon}/versions/7/`,
    ])
    const [upload, , , version, source] = requests
    expect(upload.body).toMatch(/name="channel"\r\n\r\nlisted\r\n/)
    expect(upload.body).toContain('filename="klavidor-1.0.0-firefox.zip"')
    expect(upload.body).toContain('the built zip')
    expect(JSON.parse(version.body)).toEqual({ version: { upload: 'abc123' } })
    expect(source.body).toContain('name="source"; filename="source.zip"')
    expect(source.body).toContain('the source')

    const tokens = requests.map(({ headers }) => headers.authorization.replace(/^JWT /, ''))
    expect(new Set(tokens).size).toBe(tokens.length)
    for (const token of tokens) {
      const [header, payload, signature] = token.split('.')
      expect(createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url')).toBe(
        signature,
      )
      const claims = JSON.parse(Buffer.from(payload, 'base64url'))
      expect(claims.iss).toBe('user:1:2')
      expect(claims.jti).toBeTruthy()
      expect(claims.exp - claims.iat).toBeLessThanOrEqual(300)
    }
  })

  const sourceRequests = () => requests.filter(({ method }) => method === 'PATCH').length

  it('sends the source again when the store fails on it', async () => {
    sourceAnswers = [502, 503]
    const { status, output } = await run()
    expect(status, output).toBe(0)
    expect(sourceRequests()).toBe(3)
  })

  it.each([
    ['keeps failing', [500, 500, 500, 500], 4],
    ['refuses it', [400], 1],
  ])('says how to add the source by hand when the store %s', async (_, answers, sent) => {
    sourceAnswers = [...answers]
    const { status, output } = await run({ GITHUB_SHA: 'c0ffee' })
    expect(status).not.toBe(0)
    expect(sourceRequests()).toBe(sent)
    expect(output).toContain('Version 1.0.0 is submitted, WITHOUT its source. Do not run this job')
    expect(output).toContain('git archive --format=zip -o source.zip c0ffee')
    expect(output).toContain('open https://example.invalid/7')
    expect(output).not.toContain(secret)
  })

  it('says the version may be submitted when the answer to it is a failure of the store', async () => {
    submitStatus = 502
    const { status, output } = await run()
    expect(status).not.toBe(0)
    expect(sourceRequests()).toBe(0)
    expect(output).toContain('Version 1.0.0 may be submitted all the same, without its source.')
  })

  it('submits no version when the upload does not validate', async () => {
    valid = false
    const { status } = await run()
    expect(status).not.toBe(0)
    expect(requests.some(({ method }) => method === 'PUT')).toBe(false)
  })

  it('sends the credentials to no other address', async () => {
    const { status } = await run({ AMO_BASE_URL: 'http://example.org/api/v5/' })
    expect(status).not.toBe(0)
    expect(requests).toEqual([])
  })
})

describe('the Release workflow', () => {
  it('installs nothing beside the add-on store secrets', () => {
    const workflow = readFileSync('.github/workflows/release.yml', 'utf8')
    const job = workflow.slice(workflow.indexOf('\n  firefox:'), workflow.indexOf('\n  chrome:'))
    expect(job).toContain('node .github/scripts/publish-firefox.mjs')
    expect(job).toContain('timeout-minutes:')
    expect(job).not.toMatch(/npm ci|npm install|npx|node_modules/)
  })
})
