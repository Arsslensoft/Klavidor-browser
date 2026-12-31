import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import appEn from '../../locales/app/en.json'
import baseEn from '../../locales/en.json'
import convertEn from '../../locales/parts/convert.en.json'
import convertFr from '../../locales/parts/convert.fr.json'
import extrasEn from '../../locales/parts/extras.en.json'
import popupEn from '../../locales/parts/popup.en.json'

const src = fileURLToPath(new URL('..', import.meta.url))

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.|testing\./.test(entry.name) ? [path] : []
  })
}

// A message's name is quoted; the core's word `convertNothingFound` has no underscore
const used = new Set(
  sources(src).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/['"`](convert_[A-Za-z0-9_]*)['"`]/g)].map(
      (m) => m[1]!,
    ),
  ),
)

describe('the strings of a change of type', () => {
  it('has every string the extension asks for, in English and in French', () => {
    const missing = [...used].filter((name) => !(name in convertEn) || !(name in convertFr))
    expect(missing).toEqual([])
  })

  it('has no string the extension never asks for', () => {
    expect(Object.keys(convertEn).filter((name) => !used.has(name))).toEqual([])
  })

  it('has the same strings in both languages', () => {
    expect(Object.keys(convertFr).sort()).toEqual(Object.keys(convertEn).sort())
  })

  it('has no name the build would see twice, case aside', () => {
    const others = [
      ...Object.keys(baseEn),
      ...Object.keys(appEn),
      ...Object.keys(popupEn),
      ...Object.keys(extrasEn),
    ].map((name) => name.toLowerCase())
    const names = Object.keys(convertEn).map((name) => name.toLowerCase())
    expect(new Set(names).size).toBe(names.length)
    expect(names.filter((name) => others.includes(name))).toEqual([])
  })
})
