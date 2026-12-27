import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = new URL('../.github/scripts/next-version.mjs', import.meta.url)
const DAY = 24 * 60 * 60
const repositories = []

afterEach(() => {
  for (const root of repositories.splice(0)) rmSync(root, { recursive: true, force: true })
})

// A repository released as v1.0.0, then the commits given, each `age` days old
function outputs(...commits) {
  const root = mkdtempSync(join(tmpdir(), 'next-version-'))
  repositories.push(root)
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  }
  const git = (args, extra = {}) =>
    execFileSync('git', args, { cwd: root, env: { ...env, ...extra } })
  const commit = (subject, age, { body, author } = {}) => {
    const date = `${Math.floor(Date.now() / 1000) - age * DAY} +0000`
    const message = ['-m', subject, ...(body ? ['-m', body] : [])]
    git(['commit', '--quiet', '--allow-empty', ...message], {
      GIT_COMMITTER_DATE: date,
      ...(author ? { GIT_AUTHOR_EMAIL: author } : {}),
    })
  }
  git(['init', '--quiet'])
  mkdirSync(join(root, '.github/scripts'), { recursive: true })
  copyFileSync(script, join(root, '.github/scripts/next-version.mjs'))
  writeFileSync(join(root, 'package.json'), '{ "version": "1.0.0" }\n')
  commit('feat(popup): the first release', 30)
  git(['tag', 'v1.0.0'])
  for (const [subject, age, more] of commits) commit(subject, age, more)
  const printed = execFileSync(process.execPath, ['.github/scripts/next-version.mjs'], {
    cwd: root,
    env,
    encoding: 'utf8',
  })
  return Object.fromEntries(
    printed
      .split('\n')
      .filter((line) => /^\w+=/.test(line))
      .map((line) => line.split('=')),
  )
}

describe('next-version', () => {
  it('holds dependency updates that are on their own for 7 days', () => {
    const next = outputs(['fix(deps): bump one', 2], ['chore(deps): bump a tool', 20])
    expect(next).toMatchObject({ release: 'false', due: 'false', version: '' })
  })

  it('releases them once the oldest has waited 7 days', () => {
    const next = outputs(['fix(deps): bump one', 8], ['fix(deps): bump another', 1])
    expect(next).toMatchObject({ release: 'true', due: 'true', version: '1.0.1' })
  })

  it('reads no footer in the release notes a dependency update quotes', () => {
    const body = 'Release notes of another project.\n\nBREAKING CHANGE: it dropped Node 18.'
    const author = '49699333+dependabot[bot]@users.noreply.github.com'
    const bot = outputs(
      ['fix(deps): bump one', 2, { body, author }],
      [
        'fix(deps): bump another',
        1,
        { body: `${body}\x1e${'a'.repeat(40)}\x1fx\x1f1\x1ffeat: x\x1f`, author },
      ],
    )
    expect(bot).toMatchObject({ release: 'false', due: 'false', version: '' })
    const person = outputs(['fix(popup): a fault', 0, { body }])
    expect(person).toMatchObject({ release: 'true', version: '2.0.0' })
  })

  it('takes them along with a fix or a feature at once', () => {
    const fix = outputs(['fix(deps): bump one', 1], ['fix(popup): a fault', 0])
    expect(fix).toMatchObject({ release: 'true', due: 'false', version: '1.0.1' })
    const feature = outputs(['fix(deps): bump one', 1], ['feat(popup): a thing', 0])
    expect(feature).toMatchObject({ release: 'true', version: '1.1.0' })
  })
})
