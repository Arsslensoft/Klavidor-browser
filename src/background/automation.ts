// Browser automation guard preferences & detection state (Phase 0 hardening).
//
// Like passkey preferences (passkey-prefs.ts), `lockInAutomatedBrowsers` is mirrored in clear in
// `storage.local` so the background can enforce staying locked while the vault is still sealed
// (before `core.settings()` can be read). Default is `true` (agent-safe).
//
// Once automation is detected anywhere in this browser session (worker, extension page, or content
// script), `klavidor_automated_detected = true` is persisted stickily in `chrome.storage.session` so
// MV3 worker restarts or subframes sending `automated: undefined` cannot clear detection.
import type { Settings } from '../shared/api'
import { detect } from '../shared/capabilities'
import { ensureOffscreenDocument } from './clipboard'

export const automationPrefsKey = 'kemlock_automation_prefs'
export const automatedSessionKey = 'klavidor_automated_detected'

/**
 * Probes `navigator.webdriver` via the MV3 offscreen document (which has a real DOM `Window`).
 * Returns `true` when automated, `false` when confirmed non-automated, or `null` when unavailable/inconclusive.
 */
export async function probeOffscreenAutomation(): Promise<boolean | null> {
  if (!detect().offscreen) return null
  try {
    await ensureOffscreenDocument()
    const answer = (await chrome.runtime.sendMessage({
      target: 'offscreen',
      kind: 'webdriver',
    })) as { ok?: unknown; automated?: unknown } | undefined
    if (answer?.ok === true && typeof answer.automated === 'boolean') return answer.automated
    return null
  } catch {
    return null
  }
}

export interface AutomationPrefs {
  /** Keep the vault locked and refuse autofill when browser automation is detected (default true). */
  lockInAutomatedBrowsers: boolean
}

export async function readAutomationPrefs(): Promise<AutomationPrefs> {
  const stored = (
    (await chrome.storage.local.get(automationPrefsKey).catch(() => ({}))) as Record<
      string,
      unknown
    >
  )[automationPrefsKey] as Partial<AutomationPrefs> | undefined
  return { lockInAutomatedBrowsers: stored?.lockInAutomatedBrowsers !== false }
}

export async function mirrorAutomationPrefs(
  settings: Pick<Settings, 'lockInAutomatedBrowsers'>,
): Promise<void> {
  await chrome.storage.local.set({
    [automationPrefsKey]: {
      lockInAutomatedBrowsers: settings.lockInAutomatedBrowsers !== false,
    },
  })
}

export async function readAutomatedDetected(): Promise<boolean> {
  const stored = (
    (await chrome.storage.session.get(automatedSessionKey).catch(() => ({}))) as Record<
      string,
      unknown
    >
  )[automatedSessionKey]
  return stored === true
}

export async function markAutomatedDetected(): Promise<void> {
  await chrome.storage.session.set({ [automatedSessionKey]: true }).catch(() => undefined)
}

/**
 * Tracks browser automation signals across the background context (`isAutomated`), extension pages,
 * content tabs reporting `navigator.webdriver === true`, and MV3 session storage.
 */
export class AutomationState {
  private readonly automatedTabs = new Set<number>()
  private sticky = false

  constructor(private readonly isAutomated: () => boolean) {}

  /**
   * Records a tab's automation signal. A subframe or tab sending `automated: undefined` or `false`
   * NEVER clears a previously detected automation signal.
   */
  async reportTab(tabId: number, automated: boolean | undefined): Promise<void> {
    if (automated !== true) return
    this.automatedTabs.add(tabId)
    this.sticky = true
    await markAutomatedDetected()
  }

  /** Drops a closed tab from the per-tab set (sticky session detection remains active). */
  forgetTab(tabId: number): void {
    this.automatedTabs.delete(tabId)
  }

  /**
   * True when the background context, any trusted page or content script in this session, or
   * MV3 session storage has reported browser automation.
   */
  async detected(reported?: boolean): Promise<boolean> {
    if (reported === true || this.isAutomated()) {
      this.sticky = true
      await markAutomatedDetected()
      return true
    }
    if (this.sticky || this.automatedTabs.size > 0) return true
    if (await readAutomatedDetected()) {
      this.sticky = true
      return true
    }
    return false
  }
}
