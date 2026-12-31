// The page of an item a change of type made, or gave back.
import type { ItemRef } from '../../shared/api'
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
