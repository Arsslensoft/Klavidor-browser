import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// .github/scripts/check-zips.sh: what the jobs that release and publish hold their files to
const script = resolve('.github/scripts/check-zips.sh')
const workflow = readFileSync('.github/workflows/release.yml', 'utf8')

describe.skipIf(process.platform === 'win32')('check-zips.sh', () => {
  let folder
  let sums
  const line = (name, content) => `${createHash('sha256').update(content).digest('hex')}  ${name}`
  const check = () =>
    spawnSync('bash', [script, folder], { env: { ...process.env, SUMS: sums } }).status

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'klavidor-release-files-'))
    writeFileSync(join(folder, 'a-chrome.zip'), 'chrome')
    writeFileSync(join(folder, 'a-firefox.zip'), 'firefox')
    // As the Compare job's output gives it: without the last newline
    sums = [line('a-chrome.zip', 'chrome'), line('a-firefox.zip', 'firefox')].join('\n')
    writeFileSync(join(folder, 'SHA256SUMS'), `${sums}\n`)
  })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  it('takes the compared files and no others', () => {
    expect(check()).toBe(0)
    writeFileSync(join(folder, 'b-chrome.zip'), 'more')
    expect(check()).not.toBe(0)
  })

  it('refuses a changed file, even with sums that match it', () => {
    writeFileSync(join(folder, 'a-firefox.zip'), 'changed')
    expect(check()).not.toBe(0)
    const changed = [line('a-chrome.zip', 'chrome'), line('a-firefox.zip', 'changed')].join('\n')
    writeFileSync(join(folder, 'SHA256SUMS'), `${changed}\n`)
    expect(check()).not.toBe(0)
  })
})

describe('the Release workflow', () => {
  it('checks the files in every job that takes them from the Compare job', () => {
    const jobs = workflow.split(/^(?= {2}[a-z]+:$)/m)
    // The release and the three stores; the Compare job makes the artifact, as files/
    const artifact = 'name: release-files\n          path: files\n'
    const readers = jobs.filter((job) => job.includes(artifact))
    expect(readers.length).toBeGreaterThanOrEqual(4)
    for (const job of readers) {
      expect(job).toContain('SUMS: ${{ needs.compare.outputs.sums }}')
      expect(job).toContain('.github/scripts/check-zips.sh files')
    }
  })
})
