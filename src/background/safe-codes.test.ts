import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveSafeCode, SafeCodeView } from '../shared/api'
import type { TrashEntry } from '../shared/trash-api'
import { harness, useClock, type Harness } from './test/harness'

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
  h.core.disk.items.safeCodes.push({
    id: 'safe-1',
    name: 'Mum',
    period: 300,
    tags: [],
    pinned: false,
    changedAt: Date.now(),
  })
})
afterEach(() => {
  vi.useRealTimers()
  h.done()
})

const live = (password?: string) =>
  h.ok<LiveSafeCode>({
    kind: 'liveSafeCode',
    id: 'safe-1',
    ...(password === undefined ? {} : { password }),
  })

describe('safe codes', () => {
  it('are listed with neither words nor digits, and say what they are now one at a time', async () => {
    const listed = await h.ok<SafeCodeView[]>({ kind: 'safeCodes' })
    expect(listed).toMatchObject([{ id: 'safe-1', name: 'Mum', compatibility: false }])
    const now = await live()
    expect(now.digits).toMatch(/^\d{6}$/)
    expect(now.words).toHaveLength(2)
    expect(JSON.stringify(listed)).not.toContain(now.digits)
  })

  it('copy their words and their digits as they are read out', async () => {
    const now = await live()
    await h.ok({ kind: 'copy', what: 'safeCodeWords', id: 'safe-1' })
    expect(h.clipboard.text).toBe(now.words!.join(' · '))
    await h.ok({ kind: 'copy', what: 'safeCodeDigits', id: 'safe-1' })
    expect(h.clipboard.text).toBe(`${now.digits.slice(0, 3)} ${now.digits.slice(3)}`)
  })

  it('show and copy nothing without the password while the whole vault asks for it', async () => {
    await h.ok({ kind: 'saveSettings', settings: { passwordReprompt: true } })
    const refused = { ok: false, error: 'repromptRequired' }
    expect(await h.send({ kind: 'liveSafeCode', id: 'safe-1' })).toEqual(refused)
    expect(await h.send({ kind: 'copy', what: 'safeCodeWords', id: 'safe-1' })).toEqual(refused)
    expect(await h.send({ kind: 'copy', what: 'safeCodeDigits', id: 'safe-1' })).toEqual(refused)
    expect((await live('correct horse')).digits).toMatch(/^\d{6}$/)
  })

  it('go to the Trash and come back', async () => {
    await h.ok({ kind: 'deleteSafeCode', id: 'safe-1' })
    expect(await h.ok<SafeCodeView[]>({ kind: 'safeCodes' })).toEqual([])
    expect(await h.ok<TrashEntry[]>({ kind: 'trash' })).toMatchObject([
      { kind: 'safeCode', id: 'safe-1', name: 'Mum' },
    ])
    await h.ok({ kind: 'restoreFromTrash', ids: ['safe-1'] })
    expect(await h.ok<SafeCodeView[]>({ kind: 'safeCodes' })).toMatchObject([{ id: 'safe-1' }])
  })
})
