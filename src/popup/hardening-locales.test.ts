import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import appEn from '../../locales/app/en.json'
import baseEn from '../../locales/en.json'
import hardeningEn from '../../locales/parts/hardening.en.json'
import hardeningFr from '../../locales/parts/hardening.fr.json'

const src = join(import.meta.dirname, '..')
const parts = join(import.meta.dirname, '..', '..', 'locales', 'parts')
const fr = hardeningFr as Record<string, string>

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.|testing\./.test(entry.name) ? [path] : []
  })
}

const asked = new Set(
  sources(src)
    .map((file) => readFileSync(file, 'utf8'))
    .flatMap((code) =>
      [...code.matchAll(/['"`](hardening_[A-Za-z0-9_]+)['"`]/g)].map((m) => m[1]!),
    ),
)

const placeholders = (text: string): string[] => [
  ...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!)),
]

function otherNames(): string[] {
  const others = readdirSync(parts)
    .filter((file) => file.endsWith('.en.json') && file !== 'hardening.en.json')
    .flatMap((file) =>
      Object.keys(JSON.parse(readFileSync(join(parts, file), 'utf8')) as Record<string, string>),
    )
  return [...others, ...Object.keys(baseEn), ...Object.keys(appEn)].map((name) =>
    name.toLowerCase(),
  )
}

describe('the Phase 0 hardening strings', () => {
  it('are the same names in English and French', () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(hardeningEn).sort())
  })

  it('have browser-legal names, hardening_ first, unique without regard to case or other parts', () => {
    const names = Object.keys(hardeningEn)
    for (const name of names) expect(name).toMatch(/^hardening_[A-Za-z0-9_]+$/)
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length)
    const others = otherNames()
    expect(names.filter((name) => others.includes(name.toLowerCase()))).toEqual([])
  })

  it('keep the same placeholders in both languages, and no plural or select', () => {
    for (const [name, text] of Object.entries(hardeningEn)) {
      expect(placeholders(fr[name]!), name).toEqual(placeholders(text))
      expect(text, name).not.toMatch(/\{\s*\w+\s*,/)
    }
  })

  it('include every name the code asks for, and every string is asked for', () => {
    expect([...asked].filter((name) => !(name in hardeningEn))).toEqual([])
    expect(Object.keys(hardeningEn).filter((name) => !asked.has(name))).toEqual([])
  })

  it('write French that is French, not English again', () => {
    const same = Object.entries(hardeningEn)
      .filter(([name, text]) => fr[name] === text)
      .map(([name]) => name)
    expect(same).toEqual([])
  })
})
