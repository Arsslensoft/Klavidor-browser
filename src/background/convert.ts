// The page requests of a change of type (src/shared/convert-api.ts): what an item can become, the new item as that type's form takes
// it, the save and its Undo. Each is for the popup (in its own window, a tab or a panel) only, after the sender is checked and the vault is known to be
// open. A draft shows the item's secrets to a form, and saving moves them into an item that may not ask for the password, so both ask
// for it when the item does. The core does the work, and refuses a read-only item and one whose secrets are hidden.
import type { ItemRef, PageRequest } from '../shared/api'
import type { ConvertPageApi, ConvertSave, ConvertSaveRequest } from '../shared/convert-api'
import { BackgroundError } from './errors'
import type { Deps } from './deps'
import type { ExtensionPage, PageSender } from './senders'

/** What a change of type takes from the background's own class. */
export interface ConvertContext {
  d: Deps
  check(sender: PageSender, allowed: readonly ExtensionPage[]): void
  needOpen(): Promise<void>
  touch(): Promise<void>
  changed(): Promise<void>
  requireReprompt(options: { refs: readonly ItemRef[]; password?: string }): Promise<void>
}

export type ConvertImpl = {
  [K in keyof ConvertPageApi]: (
    message: Extract<PageRequest, { kind: K }>,
    sender: PageSender,
  ) => ReturnType<ConvertPageApi[K]>
}

const pages: readonly ExtensionPage[] = ['popup']

/** The core's arguments of a save: the form's input is the member the target names, and nothing else of the message. */
function saveArgs(message: ConvertSaveRequest): ConvertSave {
  const { ref, to, labels, passphrase, seen, old } = message
  const input = to === 'safeCode' ? undefined : message[to]
  if (input === undefined) throw new BackgroundError('refused')
  return { ref, to, labels, passphrase, seen, input, old }
}

export function convertHandlers(c: ConvertContext): ConvertImpl {
  const { core } = c.d
  /** The sender must be a page of the extension, and the vault open; the idle time starts over. */
  const gate = async (sender: PageSender): Promise<void> => {
    c.check(sender, pages)
    await c.needOpen()
    await c.touch()
  }
  return {
    convertTargets: async ({ ref }, sender) => {
      await gate(sender)
      return core.convertTargets(ref)
    },
    convertDraft: async ({ ref, to, labels, passphrase, password }, sender) => {
      await gate(sender)
      await c.requireReprompt({ refs: [ref], password })
      return core.convertDraft({ ref, to, labels, passphrase })
    },
    convertSave: async (message, sender) => {
      await gate(sender)
      await c.requireReprompt({ refs: [message.ref], password: message.password })
      const done = await core.convertSave(saveArgs(message))
      await c.changed()
      return done
    },
    convertUndo: async ({ undo }, sender) => {
      await gate(sender)
      await core.convertUndo(undo)
      await c.changed()
    },
  }
}
