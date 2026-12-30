// Submits a release's Firefox zip to Firefox Add-ons (addons.mozilla.org) as a new listed version,
// with the source archive, for the Release workflow's Firefox job (README.md, Releases). AMO API
// v5 (https://mozilla.github.io/addons-server/topics/api/). Node's own crypto and fetch only:
// nothing is installed where the secrets are.
//
//   node .github/scripts/publish-firefox.mjs klavidor-0.1.0-firefox.zip source.zip
//
// The credentials come from the environment and are never printed: AMO_JWT_ISSUER and
// AMO_JWT_SECRET, the key and secret of addons.mozilla.org's "Manage API Keys". The add-on is the
// one manifests/firefox.json names, listed there by hand the first time. AMO signs the version and
// reviews it in its own time: this does not wait. Compatibility comes from the manifest.
import { createHmac, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

const need = (name) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

const AMO = 'https://addons.mozilla.org/api/v5/'
// Only a stand-in on this machine (the tests) may take AMO's place: the credentials go nowhere else
const base = process.env.AMO_BASE_URL || AMO
if (base !== AMO && !/^http:\/\/127\.0\.0\.1:\d+\/api\/v5\/$/.test(base)) {
  throw new Error('AMO_BASE_URL may only name a stand-in on 127.0.0.1')
}
// Validation takes seconds to minutes: asked again every few seconds, ten minutes in all
const wait = Number(process.env.AMO_POLL_MS || 5_000)
const tries = 120

const issuer = need('AMO_JWT_ISSUER')
const secret = need('AMO_JWT_SECRET')
const [zipPath, sourcePath] = process.argv.slice(2)
if (!zipPath || !sourcePath) {
  throw new Error('usage: publish-firefox.mjs <firefox.zip> <source.zip>')
}
const manifest = JSON.parse(
  await readFile(new URL('../../manifests/firefox.json', import.meta.url), 'utf8'),
)
const addon = manifest.browser_specific_settings.gecko.id

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** A token for one request: AMO takes each only once, for five minutes at the most. */
function token() {
  const now = Math.floor(Date.now() / 1000)
  const claims = { iss: issuer, jti: randomUUID(), iat: now, exp: now + 300 }
  const signed = `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url(claims)}`
  return `${signed}.${createHmac('sha256', secret).update(signed).digest('base64url')}`
}

/** One call to AMO, failing with the store's own words when it is not a success. */
async function call(what, method, path, body) {
  const headers = { Authorization: `JWT ${token()}`, Accept: 'application/json' }
  if (typeof body === 'string') headers['Content-Type'] = 'application/json'
  // Five minutes for one request at the most: a connection that goes quiet ends
  const signal = AbortSignal.timeout(300_000)
  const options = { method, headers, body, redirect: 'error', signal }
  const response = await fetch(new URL(path, base), options)
  const text = await response.text()
  if (!response.ok) {
    const error = new Error(`${what}: HTTP ${response.status} ${text}`)
    throw Object.assign(error, { status: response.status })
  }
  return JSON.parse(text)
}

/** No answer, or the store's own failure: the request may or may not have taken effect. */
const unsure = (error) => error.status === undefined || error.status >= 500

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** How to give a submitted version its source, when this run could not. */
const byHand = (version, page) =>
  [
    'Add its source by hand:',
    `  1. git archive --format=zip -o source.zip ${process.env.GITHUB_SHA || '<the commit>'}`,
    `  2. open ${page || 'https://addons.mozilla.org/developers/addons'}`,
    `     (the add-on, Manage Status & Versions, version ${version})`,
    '  3. upload source.zip under Source code, and save',
  ].join('\n')

const file = async (path) => new File([await readFile(path)], basename(path))

const form = new FormData()
form.set('channel', 'listed')
form.set('upload', await file(zipPath))
const source = new FormData()
source.set('source', await file(sourcePath))

let upload = await call('Upload', 'POST', 'addons/upload/', form)
const uuid = String(upload.uuid)
if (!/^[0-9a-f-]+$/i.test(uuid)) throw new Error('Upload: AMO gave no upload id')
for (let attempt = 0; !upload.processed && attempt < tries; attempt++) {
  await pause(wait)
  upload = await call('Validation', 'GET', `addons/upload/${uuid}/`)
}
if (!upload.processed) throw new Error('Validation did not finish in time')
if (!upload.valid) throw new Error(`Validation failed: ${JSON.stringify(upload.validation)}`)
console.log('Firefox Add-ons: uploaded and validated')

// The version string AMO read from the zip
const number = upload.version || 'of this release'
let submitted
try {
  submitted = await call(
    'New version',
    'PUT',
    `addons/addon/${addon}/`,
    JSON.stringify({ version: { upload: uuid } }),
  )
  if (!Number.isInteger(submitted.version?.id)) throw new Error('New version: AMO gave no id')
} catch (error) {
  if (!unsure(error)) throw error
  const message = [
    error.message,
    `Version ${number} may be submitted all the same, without its source.`,
    'Look on addons.mozilla.org: if it is not there, run this job again; if it is, do not.',
    byHand(number),
  ].join('\n')
  // Thrown, not printed and exited, so that all of it is written out before the process ends
  throw new Error(message, { cause: error })
}
const { id, edit_url: page } = submitted.version

// The source archive can only be sent as a form, to the version. The version is submitted by now,
// and this job cannot submit it a second time: a failure that may pass is tried again
for (let attempt = 1; ; attempt++) {
  try {
    await call('Source archive', 'PATCH', `addons/addon/${addon}/versions/${id}/`, source)
    break
  } catch (error) {
    console.error(error.message)
    if (unsure(error) && attempt < 4) {
      await pause(wait * attempt)
      continue
    }
    const message = [
      `Version ${number} is submitted, WITHOUT its source. Do not run this job again.`,
      byHand(number, page),
    ].join('\n')
    throw new Error(message, { cause: error })
  }
}
console.log(`Firefox Add-ons: submitted version ${number} with its source`)
