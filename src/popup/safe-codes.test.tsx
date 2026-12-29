// @vitest-environment jsdom
import { h } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { LiveSafeCode, SafeCodeView } from '../shared/api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import { remainingText } from './safe-code-page'
import {
  background,
  button,
  change,
  click,
  input,
  installChrome,
  message,
  mount,
  settings,
  submit,
  text,
  unlockedHandlers,
  unmountAll,
  type World,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const openPopup = () => mount(h(ToastProvider, null, h(App, null)))
const t = (name: string, ...subs: string[]) => message('en', name, subs)

const mum: SafeCodeView = {
  id: 's1',
  name: 'Mum',
  tags: [],
  order: 0,
  pinned: false,
  changedAt: 0,
  note: 'Ask about the dog',
  period: 300,
  compatibility: false,
  fields: [],
  links: 0,
}

const now: LiveSafeCode = {
  id: 's1',
  digits: '482910',
  words: ['anchor', 'bottle'],
  remaining: 271,
  period: 300,
  previousDigits: '111222',
  previousWords: ['candle', 'dragon'],
}

const handlers = (world: World = {}) => ({
  ...unlockedHandlers({ safeCodes: [mum], ...world }),
  liveSafeCode: () => now,
  linkedItems: () => [],
  deleteSafeCode: () => undefined,
})

const open = async (world: World = {}, more: Parameters<typeof background.reset>[0] = {}) => {
  background.reset({ ...handlers(world), ...more })
  const root = await openPopup()
  await click(button(root, 'Safe codes 1'))
  await click(button(root, t('safecodes_open', 'Mum')))
  return root
}

beforeEach(() => {
  installChrome()
  background.reset()
})

afterEach(() => {
  unmountAll()
  vi.useRealTimers()
})

describe('safe codes on Home', () => {
  it('have a tab with their count, only when the vault holds one', async () => {
    background.reset(unlockedHandlers())
    const none = await openPopup()
    expect(button(none, 'Safe codes 0')).toBeNull()
    unmountAll()
    background.reset(handlers())
    const root = await openPopup()
    expect(button(root, 'Safe codes 1')).not.toBeNull()
  })

  it('are found by search, by name and by note', async () => {
    background.reset(handlers())
    const root = await openPopup()
    const search = root.querySelector('input[type="search"]')
    await change(search, 'dog')
    expect(button(root, t('safecodes_open', 'Mum'))).not.toBeNull()
    await change(search, 'nobody')
    expect(button(root, t('safecodes_open', 'Mum'))).toBeNull()
  })
})

describe('the Tags page', () => {
  it('lists safe codes with the rest, and opens one on its own page', async () => {
    background.reset({ ...handlers({ safeCodes: [{ ...mum, tags: ['Family'] }] }), tags: () => [] })
    const root = await openPopup()
    await click(button(root, t('tools_tagsTitle')))
    expect(text(root)).toContain('Family')
    await click(button(root, t('safecodes_open', 'Mum')))
    expect(text(root)).toContain('482 910')
  })
})

describe('a safe code’s page', () => {
  it('shows the words, the digits, how long they last and the ones before', async () => {
    const root = await open()
    expect(text(root)).toContain('anchor · bottle')
    expect(text(root)).toContain('482 910')
    expect(text(root)).toContain(t('safecodes_renews', '4:31'))
    expect(text(root)).toContain(t('safecodes_previousBoth', 'candle · dragon', '111 222'))
    // Never split over two lines
    expect(root.querySelector('.safe-previous')?.textContent).toContain('111\u00a0222')
    expect(text(root)).toContain('Ask about the dog')
    expect(text(root)).toContain(t('safecodes_elsewhere'))
  })

  it('copies the words and the digits through the background', async () => {
    const root = await open()
    await click(button(root, t('safecodes_copyWords')))
    await click(button(root, t('safecodes_copyDigits')))
    expect(background.of('copy').map((call) => call.args)).toEqual([
      { what: 'safeCodeWords', id: 's1' },
      { what: 'safeCodeDigits', id: 's1' },
    ])
  })

  it('asks for nothing until Show while the vault asks for its password', async () => {
    const root = await open({ settings: settings({ passwordReprompt: true }) })
    expect(background.of('liveSafeCode')).toEqual([])
    expect(text(root)).not.toContain('482 910')
    expect(button(root, t('safecodes_show'))).not.toBeNull()
  })

  it('shows a hidden field masked, with no Show, where its space hides secrets', async () => {
    const answer = {
      index: 0,
      name: 'Answer',
      kind: 'hidden' as const,
      hasValue: true,
      editable: true,
    }
    const root = await open({ safeCodes: [{ ...mum, fields: [answer], secretsHidden: true }] })
    expect(text(root)).toContain('Answer')
    expect(button(root, t('extras_showField', 'Answer'))).toBeNull()
    expect(button(root, t('extras_copyField', 'Answer'))).toBeNull()
  })

  it('offers to copy no words where there is no word list', async () => {
    const root = await open({}, { liveSafeCode: () => ({ ...now, words: undefined }) })
    expect(text(root)).toContain('482 910')
    expect(button(root, t('safecodes_copyWords'))).toBeNull()
    expect(button(root, t('safecodes_copyDigits'))).not.toBeNull()
  })

  it.each([
    [
      'the ask fails',
      (): Promise<never> => {
        throw new Error('failed')
      },
    ],
    ['no answer comes', () => new Promise<never>(() => {})],
  ])('takes the words off the screen once their time is over when %s', async (_, lost) => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    let gone = false
    const root = await open(
      {},
      { liveSafeCode: (() => (gone ? lost() : { ...now, remaining: 1 })) as never },
    )
    expect(text(root)).toContain('482 910')
    gone = true
    // Two ticks: the first asks, the second finds it still waiting
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(text(root)).not.toContain('482 910')
    expect(text(root)).not.toContain('anchor')
  })

  it('shows the words after the password and takes them away again after 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const root = await open(
      { settings: settings({ passwordReprompt: true }) },
      {
        liveSafeCode: ((args: { password?: string }) => {
          if (args.password === undefined) throw new Error('repromptRequired')
          return now
        }) as never,
      },
    )
    await click(button(root, t('safecodes_show')))
    const dialog = root.querySelector('.reprompt-overlay')!
    await change(input(dialog, t('hardening_promptPasswordLabel')), 'correct horse')
    await submit(dialog.querySelector('form'))
    expect(text(root)).toContain('482 910')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000)
    })
    expect(text(root)).toContain('482 910')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })
    expect(text(root)).not.toContain('482 910')
    expect(button(root, t('safecodes_show'))).not.toBeNull()
  })

  it('moves to the Trash once the question is answered', async () => {
    const root = await open()
    await click(button(root, t('safecodes_trash')))
    await click(button(root, t('popup_delete')))
    expect(background.of('deleteSafeCode')[0]?.args).toEqual({ id: 's1' })
  })
})

describe('the time left', () => {
  it('is in seconds under a minute, else in minutes and seconds', () => {
    expect(remainingText(24, 30)).toBe('24s')
    expect(remainingText(65, 300)).toBe('1:05')
    expect(remainingText(5, 300)).toBe('0:05')
  })
})
