// Moving an item between the vault and a space. Between owners it may take a new id: what the popup keeps by the old one
// follows it.
import { renameDraft } from '../shared/drafts'
import type { SpaceItemKind } from '../shared/spaces-api'
import { repromptCancelled, withReprompt } from './reprompt'
import { ask } from './send'

/**
 * Moves the item and answers the id it has now, or `repromptCancelled` when the vault password was asked and not given.
 * `password` is one the person has just typed for the same action, so they are not asked for it twice.
 */
export async function moveItem(args: {
  itemKind: SpaceItemKind
  id: string
  space: string | null
  collection?: string
  password?: string | undefined
}): Promise<string | typeof repromptCancelled> {
  const { password, ...move } = args
  const moved: unknown = await withReprompt((typed) => {
    const given = typed ?? password
    return ask('moveItem', { ...move, ...(given === undefined ? {} : { password: given }) })
  }, 'share')
  if (moved === repromptCancelled) return repromptCancelled
  if (typeof moved !== 'string' || moved === args.id) return args.id
  await renameDraft(args.id, moved)
  return moved
}
