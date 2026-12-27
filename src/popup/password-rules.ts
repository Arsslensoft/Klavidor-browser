// The rules for a new vault password, as the app and setup have them (docs/plans/add-browser-shell.md): twelve characters, and a score
// from the estimator that is not weak.
import { useEffect, useState } from 'preact/hooks'
import { passwordMinLength } from '../shared/ui-api'
import { ask } from './send'

/** The score from which a password is not weak: below it a new vault password is refused. */
export const minScore = 3

export const longEnough = (password: string): boolean => [...password].length >= passwordMinLength

/** The five levels the meter shows for a score 0 to 4: a typed password lights at least one, nothing typed none. */
export function litBars(password: string, score: number | undefined): number {
  if (password === '' || score === undefined) return 0
  return Math.max(0, Math.min(4, score)) + 1
}

/** Long enough, not weak, and the two typed alike. */
export function canChange(password: string, confirm: string, score: number | undefined): boolean {
  return (
    longEnough(password) &&
    score !== undefined &&
    score >= minScore &&
    confirm.length > 0 &&
    password === confirm
  )
}

/**
 * The estimator's score for [password], asked of the core as it is typed: undefined while it is being asked, 0 for nothing typed. An
 * answer for an earlier password is never taken as this one's.
 */
export function useScore(password: string, userInputs: string[] = []): number | undefined {
  const inputs = userInputs.map((input) => input.trim().slice(0, 200)).filter(Boolean)
  const asked = JSON.stringify([password, ...inputs])
  const [held, setHeld] = useState<{ asked: string; score: number } | undefined>()
  useEffect(() => {
    if (password === '') return
    let current = true
    ask('passwordStrength', {
      password,
      // Every password asked about here is being set: scored as the rule that takes it scores
      isNew: true,
      ...(inputs.length === 0 ? {} : { userInputs: inputs }),
    }).then(
      (answer) => {
        if (current) setHeld({ asked, score: answer.score })
      },
      () => {
        if (current) setHeld(undefined)
      },
    )
    return () => {
      current = false
    }
  }, [asked])
  if (password === '') return 0
  return held?.asked === asked ? held.score : undefined
}
