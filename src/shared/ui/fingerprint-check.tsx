// Comparing a fingerprint before something is trusted over it: the other side reads theirs out, and the person types four of the
// twelve groups. Which four is picked here, once the keys have arrived, and those are never shown, so they can't be copied.
import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { TextField } from './components'

/** How many groups are typed. */
export const askedGroups = 4

/** [askedGroups] of the twelve groups, numbered from 1, distinct and in ascending order. */
export function pickGroups(): number[] {
  const groups = Array.from({ length: 12 }, (_, index) => index + 1)
  const picked: number[] = []
  while (picked.length < askedGroups) {
    // Four random bits; a number past the last group is drawn again, so that every group is as likely as another
    const at = crypto.getRandomValues(new Uint8Array(1))[0]! & 15
    picked.push(...groups.splice(at, 1))
  }
  return picked.sort((a, b) => a - b)
}

/** The fingerprint with the [asked] groups left out. */
export function withoutGroups(digits: string, asked: readonly number[]): string {
  return digits
    .split(' ')
    .map((group, index) => (asked.includes(index + 1) ? '.....' : group))
    .join(' ')
}

/** Whether [typed] are the groups of [digits] that [asked] names, in that order. */
export function groupsMatch(
  digits: string,
  asked: readonly number[],
  typed: readonly string[],
): boolean {
  const groups = digits.split(' ')
  return asked.every((number, index) => {
    const group = groups[number - 1]
    return group !== undefined && (typed[index] ?? '').replace(/\s+/g, '') === group
  })
}

const fresh = (digits: string) => ({ digits, asked: pickGroups(), typed: [] as string[] })

export function FingerprintCheck(props: {
  /** The twelve groups, separated by spaces. */
  digits: string
  /** How the groups that aren't asked are shown. */
  show: (masked: string) => ComponentChildren
  ask: (numbers: string) => string
  groupLabel: (number: number) => string
  wrong: string
  /** Told after each key: the fingerprint when every asked group was typed as it is, else undefined. */
  onMatch: (digits: string | undefined) => void
}) {
  const [held, setHeld] = useState(() => fresh(props.digits))
  // Another fingerprint is another comparison: other groups, and nothing typed
  if (held.digits !== props.digits) setHeld(fresh(props.digits))
  const match = groupsMatch(props.digits, held.asked, held.typed)
  const filled = held.asked.every(
    (_, index) => (held.typed[index] ?? '').replace(/\s+/g, '').length >= 5,
  )

  const type = (index: number, value: string) => {
    const typed = held.asked.map((_, at) => (at === index ? value : (held.typed[at] ?? '')))
    setHeld({ ...held, typed })
    props.onMatch(groupsMatch(held.digits, held.asked, typed) ? held.digits : undefined)
  }

  return (
    <>
      {props.show(withoutGroups(props.digits, held.asked))}
      <p>{props.ask(held.asked.join(', '))}</p>
      {held.asked.map((number, index) => (
        <TextField
          key={number}
          label={props.groupLabel(number)}
          value={held.typed[index] ?? ''}
          onInput={(value) => type(index, value)}
          mono
        />
      ))}
      {filled && !match ? (
        <p class="muted" role="alert">
          {props.wrong}
        </p>
      ) : null}
    </>
  )
}
