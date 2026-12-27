// The warning tab: a page of the extension of its own, which the server it warns of has no hand in.
import '../shared/fonts.css'
import '../shared/tokens.css'
import '../shared/ui/ui.css'
import './warning.css'
import { render } from 'preact'
import { WarningTab } from './app'

try {
  document.documentElement.lang = chrome.i18n.getUILanguage()
} catch {
  // The page keeps the language its HTML says.
}

render(<WarningTab hash={location.hash} />, document.getElementById('app')!)
