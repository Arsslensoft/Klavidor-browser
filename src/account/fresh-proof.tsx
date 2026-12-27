// The fresh proof a panel asks for beside what it does, ready to send: what may prove is read from the account only when the panel
// needs a proof (`enabled`).
import { useState } from 'preact/hooks'
import { useLoad } from '../shared/ui/components'
import { described } from './errors'
import { proofArgs, proofGiven, proofPlan, settleProof, startProof, type ProofState } from './model'
import { account } from './send'
import { FreshProofField } from './step-proof'

export function useFreshProof(enabled: boolean) {
  const known = useLoad(async () => {
    if (!enabled) return undefined
    const [steps, profile, passkeys] = await Promise.all([
      described(account('twoStep')),
      described(account('profile')),
      described(account('passkeys')),
    ])
    return { steps, profile, holdsKey: passkeys.passkeys.length > 0 }
  }, [enabled])
  const found = known.value
  const plan = proofPlan(found?.steps, {
    hasPassword: found?.profile.hasPassword !== false,
    passwordProof: found?.profile.passwordProof !== false,
    holdsKey: found?.holdsKey === true,
    webauthnProof: found?.profile.webauthnProof !== false,
  })
  const [held, setHeld] = useState<ProofState | null>(null)
  const value = settleProof(held ?? startProof(plan.password), plan.password, plan.webauthn)
  return {
    /** The arguments to send with the request; none where nothing proves. */
    args: enabled ? proofArgs(value) : {},
    /** Nothing more is waited for: the proof is given, or none is asked. */
    given: !enabled || (found !== undefined && (!plan.needed || proofGiven(value))),
    error: known.error,
    field:
      enabled && found !== undefined && plan.needed ? (
        <FreshProofField
          value={value}
          onChange={setHeld}
          password={plan.password}
          webauthn={plan.webauthn}
        />
      ) : null,
    clear: () => setHeld(null),
  }
}
