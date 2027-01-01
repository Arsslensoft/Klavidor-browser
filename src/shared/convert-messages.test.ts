// A save of a change of type may carry what the core keeps of an item on purpose, longer than a form takes when it is typed; the
// ordinary saves keep their own limits.
import { describe, expect, it } from 'vitest'
import { maxConvertedText } from './convert-messages'
import { parsePageMessage } from './messages'

const long = 'x'.repeat(30_000)
const fields = [{ name: 'Recovery', kind: 'hidden', value: long }]
const save = (to: string, input: object) => ({
  kind: 'convertSave',
  ref: { kind: 'note', id: 'n1' },
  to,
  seen: 's',
  labels: {},
  [to]: input,
})
const login = { name: 'Orbit', username: 'sam', password: 'p', websites: [] }

describe('the save of a change of type', () => {
  it.each([
    ['login', login],
    ['card', { name: 'Orbit' }],
    ['identity', { name: 'Sam' }],
  ])('takes a long note and long field values of a %s', (to, input) => {
    expect(parsePageMessage(save(to, { ...input, note: long, fields }))).not.toBeNull()
  })

  it.each([
    ['note', { title: 'Orbit', text: 'x', fields }],
    ['code', { name: 'Orbit', note: long, fields }],
    ['backupCodes', { name: 'Orbit', text: 'a', note: long, fields }],
    ['contact', { name: 'Sam', note: long, fields }],
    ['key', { name: 'laptop', note: long, fields }],
  ])('takes long values of a %s', (to, input) => {
    expect(parsePageMessage(save(to, input))).toMatchObject({ [to]: input })
  })

  it('has a limit still', () => {
    const note = 'x'.repeat(maxConvertedText + 1)
    expect(parsePageMessage(save('login', { ...login, note }))).toBeNull()
  })

  it('leaves an ordinary save its own', () => {
    const message = { kind: 'saveLogin', id: null, input: { ...login, note: long } }
    expect(parsePageMessage(message)).toBeNull()
  })
})
