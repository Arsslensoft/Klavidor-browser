// Reliable browser automation detection (Phase 0 hardening): checks the standard WebDriver signal
// (`navigator.webdriver === true`) without depending on brittle user-agent sniffing. Cleanly
// mockable in tests by defining `navigator.webdriver` or injecting an `isAutomated` callback.

/** Minimal navigator shape needed to check for browser automation. */
export interface AutomationNavigator {
  readonly webdriver?: unknown
}

/**
 * True when the current browser context reports that it is driven by automation (`navigator.webdriver === true`).
 */
export function isAutomatedBrowser(nav?: AutomationNavigator): boolean {
  const target = nav ?? (typeof navigator === 'undefined' ? undefined : navigator)
  return target?.webdriver === true
}

/**
 * True when the current context can authoritatively report `navigator.webdriver` (a DOM Window context
 * where `webdriver` is a boolean). Chromium/Edge MV3 service workers have `typeof window === 'undefined'`
 * and omit `navigator.webdriver` on `WorkerNavigator`, so this returns `false` there.
 */
export function hasWebdriverSignal(nav?: AutomationNavigator): boolean {
  if (nav === undefined && typeof window === 'undefined') return false
  const target = nav ?? (typeof navigator === 'undefined' ? undefined : navigator)
  return typeof target?.webdriver === 'boolean'
}
