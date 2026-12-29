import { afterEach, expect, it, vi } from 'vitest'
import { askedGroups, pickGroups } from './fingerprint-check'

afterEach(() => vi.restoreAllMocks())

/** The random source, giving these bytes one after the other, then zeros. */
function randomBytes(...bytes: number[]) {
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
    const view = array as unknown as Uint8Array
    for (let at = 0; at < view.length; at++) view[at] = bytes.shift() ?? 0
    return array
  })
}

it('asks for distinct groups of the twelve, in order', () => {
  for (let round = 0; round < 200; round++) {
    const asked = pickGroups()
    expect(asked).toHaveLength(askedGroups)
    expect(new Set(asked).size).toBe(askedGroups)
    expect(asked).toEqual([...asked].sort((a, b) => a - b))
    expect(asked.every((group) => group >= 1 && group <= 12)).toBe(true)
  }
})

it('draws again when a number falls outside the groups, so none is picked more often', () => {
  // 15, 13 and 12 name none of the twelve groups: wrapped around, they would pick 4, 2 and 1
  randomBytes(15, 13, 12, 11, 10, 9, 8)
  expect(pickGroups()).toEqual([9, 10, 11, 12])
})
