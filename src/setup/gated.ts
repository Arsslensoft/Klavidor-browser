// The sign-ins the background may want the vault password for first (the whole-vault re-prompt): each says where this vault
// syncs, so <RepromptHost /> asks in Klavidor's own window and the request is made again with what was typed.
import { type repromptCancelled, withReprompt } from '../popup/reprompt'
import type { PageApi, SignInStep } from '../shared/api'
import { ask } from './send'

type SignIn = 'signInKlavidor' | 'signInKlavidorSso' | 'signInKlavidorPasskey' | 'signInWebdav'

/** The step the sign-in answers, or `repromptCancelled` when the password was asked and not given. */
export function askSignIn<K extends SignIn>(
  kind: K,
  args: Parameters<PageApi[K]>[0],
): Promise<SignInStep | typeof repromptCancelled> {
  return withReprompt((repromptPassword) => {
    const sent = { ...args, ...(repromptPassword === undefined ? {} : { repromptPassword }) }
    return ask(kind, ...([sent] as Parameters<PageApi[K]>)) as Promise<SignInStep>
  }, 'sync')
}
