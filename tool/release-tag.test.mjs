import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// .github/scripts/check-release-tag.sh, run in a repository made for it
const script = resolve('.github/scripts/check-release-tag.sh')
const workflow = readFileSync('.github/workflows/release.yml', 'utf8')

describe.skipIf(process.platform === 'win32')('check-release-tag.sh', () => {
  let repo
  const settings = [
    'user.name=t',
    'user.email=t@example.com',
    'commit.gpgsign=false',
    'tag.gpgsign=false',
  ]
  const git = (...args) =>
    execFileSync('git', [...settings.flatMap((setting) => ['-c', setting]), ...args], {
      cwd: repo,
      encoding: 'utf8',
    }).trim()
  const commit = (message) => {
    git('commit', '-q', '--allow-empty', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  const check = (tag, sha) =>
    spawnSync('bash', [script, tag], { cwd: repo, env: { ...process.env, GITHUB_SHA: sha } }).status

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'klavidor-release-tag-'))
    git('init', '-q')
  })
  afterEach(() => rmSync(repo, { recursive: true, force: true }))

  it('takes only a tag on the commit the run built, and that commit on main', () => {
    const first = commit('one')
    const second = commit('two')
    git('update-ref', 'refs/remotes/origin/main', second)
    git('tag', '-a', 'v1.0.0', '-m', 'one', second)
    expect(check('v1.0.0', second)).toBe(0)
    expect(check('v1.0.0', first)).not.toBe(0)
    expect(check('v2.0.0', second)).not.toBe(0)
    git('checkout', '-q', first)
    const aside = commit('aside')
    git('tag', '-a', 'v1.0.1', '-m', 'aside', aside)
    expect(check('v1.0.1', aside)).not.toBe(0)
  })
})

describe('the Release workflow', () => {
  it('checks the tag before it releases, and checks out no tag it has not checked', () => {
    expect(workflow).toContain('.github/scripts/check-release-tag.sh "${TAG}"')
    expect(workflow).not.toContain('ref: refs/tags/')
  })
})

// The first word of each command in a workflow's `run:` blocks: what a runner starts
function commands(yaml) {
  const found = []
  let block = -1
  for (const line of yaml.split('\n')) {
    if (line.trimStart().startsWith('#')) continue
    const run = /^ *(?:- )?run: *(.*)$/.exec(line)
    let script = ''
    if (run) {
      block = /^[|>]/.test(run[1]) ? line.indexOf('run:') : -1
      if (block < 0) script = run[1]
    } else if (
      block >= 0 &&
      (line.trim() === '' || line.length - line.trimStart().length > block)
    ) {
      script = line
    } else {
      block = -1
    }
    for (const command of script.split(/&&|\|\||;|\||\$\(/)) {
      const words = command.trim().split(/\s+/)
      const first = words.find((word) => !/^(if|then|else|!|sudo|exec|time|env|\w+=.*)$/.test(word))
      if (first) found.push(first.replaceAll('"', '').replace(/^\.\//, ''))
    }
  }
  return found
}

describe('the scripts the workflows run by their path', () => {
  it('are executable in the repository', () => {
    const modes = new Map(
      execFileSync('git', ['ls-files', '-s'], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .map((line) => [line.split('\t')[1], line.split(' ')[0]]),
    )
    const run = new Set(
      readdirSync('.github', { recursive: true })
        .filter((name) => name.endsWith('.yml'))
        .flatMap((name) => commands(readFileSync(join('.github', name), 'utf8')))
        // A list in a run block can start a line with any file's name: scripts only
        .filter((command) => modes.has(command) && /\.(sh|py|mjs)$/.test(command)),
    )
    expect([...run]).toContain('.github/scripts/check-release-tag.sh')
    expect([...run].filter((path) => modes.get(path) !== '100755')).toEqual([])
  })
})
