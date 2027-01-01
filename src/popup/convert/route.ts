// The pages a change of type goes to and comes back to.
import type { ItemRef } from '../../shared/api'
import type { KeysRoute } from '../keys/route'
import type { Route } from '../route'

export function routeOfItem(ref: ItemRef): Route {
  const { id } = ref
  switch (ref.kind) {
    case 'login':
    case 'note':
    case 'card':
    case 'identity':
      return { name: ref.kind, id }
    case 'safe-code':
      return { name: 'safeCode', id }
    case 'otp':
      return { name: 'codeEdit', id }
    case 'backup-codes':
      return { name: 'backupService', serviceId: id }
    case 'contact':
      return { name: 'keys', start: { name: 'contact', id } }
    case 'ssh-key':
    case 'pgp-key':
    case 'certificate':
    case 'key':
      return { name: 'keys', start: { name: 'key', id } }
    default:
      return { name: 'home' }
  }
}

/** The pages under a change of type of `ref`. The keys screens keep their own place, so the item's is written on their page. */
export function pagesUnder(pages: Route[], ref: ItemRef): Route[] {
  const at = pages.at(-1)
  const item = routeOfItem(ref)
  if (at?.name !== 'keys' || item.name !== 'keys') return pages
  // Opened on the item itself: leaving goes back there as it is
  if (at.start !== undefined && 'id' in at.start && at.start.id === ref.id) return pages
  const list: KeysRoute = { name: 'list', tab: ref.kind === 'contact' ? 'contacts' : 'keys' }
  return [...pages.slice(0, -1), { ...item, under: list }]
}
