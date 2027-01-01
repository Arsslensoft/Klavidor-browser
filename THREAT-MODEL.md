# Threat model: Klavidor for browsers

<!-- threat-model-format: 1 -->

## System

Klavidor for browsers is a Manifest V3 browser extension for Chrome, Edge, Opera, Firefox, and Safari (wrapped in a macOS/iOS app extension via `tool/safari/`). It combines a TypeScript/Preact UI and background worker (`src/`) with a Dart-to-WebAssembly core (`core/`, depending on pinned `klavidor_core`) that holds an ML-KEM-1024/AES-256-GCM encrypted vault, fills logins/TOTP/cards/identities, acts as a WebAuthn passkey provider, and syncs with a user-chosen Klavidor Server or WebDAV folder. Users install zips from GitHub Releases (store publishing is off until `PUBLISH_STORES` is enabled); extensions install with no standing website access until granted. Does not ship: `core/test/`, `test/`, `tests/`, `docs/`, `*.test.*`, and app-sync generators (`tool/tokens.mjs`, `tool/locales.mjs`, `tool/icons/render.sh`, `tool/app.mjs`).

## Principals

- P1 Malicious webpage / cross-origin iframe: Arbitrary web content visited by the user. Controls: page DOM, CSS, layout, JS in the page MAIN world, form submissions, `window.postMessage`, `navigator.credentials` options, image URLs, and attempts to frame `web_accessible_resources`. Trusted for: nothing.
- P2 Co-resident browser extension / compromised renderer: Another installed extension or compromised tab renderer. Controls: cross-extension messaging attempts, tab navigation races, and content-script-accessible storage if not isolated. Trusted for: nothing.
- P3 Sync server / WebDAV / shared-space peer / external API: The configured Klavidor Server or WebDAV server, other members of a shared space, Send creators, and optional third-party APIs (HIBP, email forwarders). Controls: sync blobs, space chain records, WebSocket live frames, SSO/WebAuthn connector redirects, received Sends, file attachments, and API responses. Trusted for: availability and storage/delivery of opaque ciphertext; not trusted with plaintext secrets or unverified space membership/keys.
- P4 Network attacker: Active on-path attacker between browser and remote endpoints. Controls: cleartext HTTP traffic, DNS responses, and TLS MITM attempts if HTTPS is bypassed. Trusted for: nothing.
- P5 Local user / physical bystander at unlocked browser: The human operating the browser, or someone with temporary access to an unlocked workstation or browser profile backup. Controls: UI clicks, vault password, import files, clipboard, and optional settings (e.g., all-sites access, auto-lock timeout). Trusted for: intentional vault actions while authenticated; bystanders are not trusted past idle/sleep/screen-lock or password re-verification prompts.
- P6 Repository contributor / CI pipeline / upstream dependency: Maintainers, PR authors, npm/pub packages, and GitHub Actions runners. Controls: source changes, lockfiles, and build/release workflows. Trusted for: only what reproducible dual-runner builds and pinned lockfiles verify.

## Assets

- A1 Vault & space secrets: Master/browser password, ML-KEM-1024 vault private key, login passwords, TOTP/backup secrets, payment cards, identity numbers, passkey private keys, PGP/SSH keys, secure notes, and file attachments.
- A2 Session & device credentials: Per-session sealing key (`storage.session`), "never lock" wrapping key (IndexedDB), non-extractable DPoP ECDSA P-256 device key, Klavidor Server bearer/refresh tokens, and email-forwarder API tokens.
- A3 User authentication & site integrity: WebAuthn passkey signatures, autofill target binding (preventing silent or cross-origin/look-alike credential theft), and shared-space edit/read-only/hidden-password enforcement.
- A4 Extension origin & native host boundary: Integrity of extension pages (`chrome-extension://` / `moz-extension://` / `safari-web-extension://`), Safari native pasteboard handler, and release artifacts/store credentials.

## Wanted

- W1 Malicious webpage or iframe exfiltrates vault secrets, triggers silent autofill, or obtains a passkey signature without explicit user consent on a verified matching origin (clickjacking, origin/frame spoofing, menu-token forgery, cross-origin iframe abuse). Where: S1, S2, S3, S4. Why: direct theft of user credentials or account takeover.
- W2 Bypass of background message/port sender authentication or role separation allowing a content script, embedded menu frame, or another extension to invoke privileged page handlers or bypass hidden-password/read-only space grants. Where: S1, S3, S6. Why: collapses the extension's core trust boundary.
- W3 Code execution or XSS in an extension page or sandbox escape via untrusted content (previewed attachments, imported files, received Sends, QR payloads, or CSP weakening). Where: S7, S9. Why: full compromise of unlocked vault and extension permissions.
- W4 Exposure or persistence of unlocked vault keys, plaintext secrets, or clipboard values across lock, idle, sleep, screen lock, worker unload on Safari, or vault removal. Where: S5, S7, S8. Why: breaks lock and data-erasure guarantees.
- W5 SSRF, credential/token leakage, or downgrade to cleartext HTTP in background image fetching, sync/SSO/WebAuthn connector flows, the live WebSocket, HIBP queries, or forwarder API calls. Where: S2, S6. Why: leaks session tokens or reaches internal network hosts.
- W6 Supply-chain compromise, non-reproducible release zip tampering, or CI secret exfiltration in build/release workflows. Where: S9. Why: compromises all users of published builds.
- W7 Unauthorized credential export or space-policy bypass (exporting Trash/space items or history in plaintext, using unverified/disallowed space passkeys, or editing read-only space items) (assumed). Where: S4, S6, S7. Why: violates space isolation and export safety guarantees.

## Not wanted

- N1 Defects solely in the browser engine, the Klavidor mobile app, or Klavidor Server (including core vault cryptography owned by the app/server). Reason: handled elsewhere. Source: `SECURITY.md` (Scope).
- N2 Offline access to the vault when the user explicitly selects the "Never lock" setting and an attacker copies the browser profile files (both `storage.local` and IndexedDB). Reason: accepted risk disclosed in the setting warning. Source: `src/background/vault.ts` (`neverKey`), `src/background/core/never-key.ts`.
- N3 Defects confined to non-shipping tests, fixtures, or local app-sync generator scripts (`core/test/`, `test/`, `tests/`, `tool/app.mjs`, `tool/tokens.mjs`, `tool/locales.mjs`) that do not affect the built extension zips or CI release security. Reason: does not ship. Source: `README.md`, `CLAUDE.md`, `tool/build.mjs`.

## Validation

- V1 A finding must name the principal, concrete entry point (message/DOM/network/file/workflow), crossed trust boundary, exact source path and symbol where the control fails or is missing, and the resulting security impact on an asset.
- V2 Unit and security regression tests run with `npm test` (Vitest) and `(cd core && dart test)` (including `core/test/audit_security_test.dart`); static checks run with `npm run lint`, `npm run typecheck`, and `(cd core && dart analyze --fatal-infos)`; end-to-end Chromium tests run with `npm run build && npm run test:e2e`.

## Surfaces

### S1 Background message and port router

- paths: `src/background/index.ts`, `src/background/router.ts`, `src/background/senders.ts`, `src/background/background.ts`, `src/shared/messages.ts`, `src/shared/*-messages.ts`
- reached by: P1, P2, P3, P5
- input: `chrome.runtime.onMessage` payloads, `chrome.runtime.onConnect` ports, and browser-supplied `MessageSender` metadata.
- invariants:
  - I1 Sender identity is derived exclusively from browser-reported `sender.id`, `sender.url`, `sender.origin`, `sender.tab`, and `sender.frameId`; unknown extension paths and foreign extensions are rejected. Enforced: `src/background/senders.ts` `identifySender`.
  - I2 Content-script senders may execute only `parseContentMessage` handlers; page-only handlers (`parsePageMessage`) reject content senders with `refused`, and all payloads are parsed into bounded fresh objects. Enforced: `src/background/router.ts` `route`, `src/shared/messages.ts` `parseContentMessage`, `parsePageMessage`.
  - I3 Every page handler enforces an explicit `ExtensionPage` allowlist and requires an open vault before accessing secrets. Enforced: `src/background/background.ts` `Background.check`, `Background.needOpen`.
  - I4 Keepalive ports disconnect any sender other than their allowed extension pages (`sends`; `files`/`popup`/`preview`). Enforced: `src/background/sends.ts` `acceptSendsPort`, `src/background/item-files.ts` `acceptItemFilesPort`.
  - I5 Unexpected failures return generic error codes and never log or return raw exception messages containing user input. Enforced: `src/background/router.ts` `run`, `core/lib/src/js/bridge.dart` `_failed`.
- sinks: Vault unlock/mutation, secret reveal, autofill dispatch, clipboard operations, sync/account RPCs, file handles.

### S2 Content scripts, autofill, form capture and QR image reading

- paths: `src/content/**`, `src/background/fill.ts`, `src/background/fill-handlers.ts`, `src/background/forms.ts`, `src/background/site.ts`, `src/background/site-access.ts`, `src/background/exclusions.ts`, `src/background/image-code.ts`, `src/background/cards.ts`, `src/background/identities.ts`, `src/background/picks.ts`
- reached by: P1, P2, P5
- input: Untrusted webpage DOM/CSS/layout, form submissions, `<img>` URLs, navigation events, and user fill triggers.
- invariants:
  - I6 Site matching uses only the browser-reported frame URL/origin (`frameAddress`), never page claims or top-tab URLs for subframes. Enforced: `src/background/senders.ts` `frameAddress`.
  - I7 Autofill re-checks site match, HTTPS/look-alike confirmation, hidden-password denial (`refuseHidden`), and top-frame visibility for cross-origin card/identity subframes (`topSees`) before sending secrets to a single `(tabId, frameId, documentId)`. Enforced: `src/background/fill.ts` `Filler.fillLogin`, `Filler.fillForm`, `Filler.topSees`.
  - I8 Content scripts accept messages only from `chrome.runtime.id`, reject `fill`/`fillCustom` on origin mismatch, and write only to connected, editable, strictly visible, in-reach inputs bounded to `longestValue` via the cached native value setter. Enforced: `src/content/index.ts` `start`, `src/content/controller.ts` `Controller.handle`, `src/content/fill.ts` `fillEntry`.
  - I9 Background QR image fetches block private/loopback/local hosts (`isPrivateHost`), disable redirects (`redirect: 'error'`), omit credentials/referrer, reject SVGs, and cap size (`longestImage`); data-URL parsing rejects non-raster/SVG payloads. Enforced: `src/background/image-code.ts` `fetchImage`, `core/lib/src/qr.dart` `parseImageDataUrl`.
  - I10 Punycode decoding rejects overflow, out-of-range code points, and UTF-16 surrogates; user regex match rules are validated before compilation. Enforced: `core/lib/src/matching.dart` `punycodeDecode`, `core/lib/src/item_extras.dart` `patternRefusal`.
- sinks: Writing credentials/codes/cards/identities into page DOM, background `fetch()` on page image URLs, `chrome.tabs.captureVisibleTab`, saving captured credentials.

### S3 In-page menu and save/passkey prompt (`web_accessible_resources`)

- paths: `src/menu/**`, `src/content/frame.ts`, `src/content/gate.ts`
- reached by: P1, P2, P5
- input: Page attempts to frame `src/menu/index.html`, forge `postMessage`, clickjack (opacity/clip/filter/popover/reposition), or race save prompts.
- invariants:
  - I11 The menu iframe is mounted in a closed shadow root on the top layer and binds a private `MessagePort` only upon matching a 128-bit per-instance URL-hash nonce. Enforced: `src/content/frame.ts` `MenuFrame`, `src/menu/channel.ts` `parseHash`, `connect`.
  - I12 Menu actions require a live, tab/frame/field-scoped 128-bit background token within `menuGraceMs`/`reshowMs`; save prompt responses must match the exact offer shown (`refuseUnlessShown`). Where the browser cannot confirm that the menu was in plain view, the menu never fills a card or an identity, and in Safari no saved login or code either: those are filled from the extension's own window. Enforced: `src/background/background.ts` `Background.authorizeMenu`, `Background.authorizeSave`, `Background.refuseUnlessShown`.
  - I13 Clicks and keys in the menu are allowed only after `Gate` confirms plain view via IntersectionObserver v2 (when available) and content-script `plainView`/`plainAt`/`coverOver` checks for the required delay and pointer movement on auto-opened menus. Enforced: `src/menu/gate.ts` `Gate`, `src/menu/channel.ts` `open`, `src/content/gate.ts` `coverOver`.
- sinks: Executing `fill`, `unlock`, `saveLogin`, `passkeyAnswer`, or `hideButtonHere` from a webpage-embedded iframe.

### S4 WebAuthn passkey provider and passkey unlock

- paths: `src/content/passkey-*.ts`, `src/background/passkey*.ts`, `src/unlock/**`, `core/lib/src/passkey_service.dart`, `core/lib/src/passkey_unlock.dart`
- reached by: P1, P2, P5
- input: Untrusted page `navigator.credentials.create`/`.get` options, `window.postMessage` requests to the bridge, and local WebAuthn PRF outputs.
- invariants:
  - I14 The MAIN-world script holds no secrets and scrubs extension URLs from error stacks; the ISOLATED-world bridge accepts messages only from `event.source === win`, enforces `publickey-credentials-*` Permissions Policy and cross-origin user activation (`allowedHere`), and accepts completions only from `runtime.id`. Enforced: `src/content/passkey-page.ts` `scrubError`, `src/content/passkey-bridge.ts` `allowedHere`, `startPasskeyBridge`.
  - I15 Passkey creation/signing binds `origin` and ancestor `topOrigin` (`crossTop` via `webNavigation`) from browser metadata, verifies `rpId` against the Public Suffix List (`checkRp`), requires explicit menu-card confirmation with a live 128-bit token (`modal`), and checks that the target document is still waiting (`waiting`). Enforced: `src/background/passkey-provider.ts` `PasskeyProvider.begin`, `PasskeyProvider.use`, `core/lib/src/passkey_service.dart` `PasskeyService.checkRp`, `PasskeyService.sign`.
  - I16 Shared-space passkeys fail closed unless the verified space chain, grants, and space policy allow use. Enforced: `core/lib/src/passkey_service.dart` `PasskeyService._mayUse`.
  - I35 A passkey of an algorithm this version doesn't know is never offered to a site or signed with, and still counts against a second registration; ML-DSA passkeys are signed with but not made. Enforced: Klavidor-core's `canUsePasskey` and `heldPasskeys`, `core/lib/src/passkey_service.dart` `PasskeyService.holds`, `src/background/passkey-request.ts` `serveCreate`.
  - I17 Local passkey-unlock registration and unlocking are restricted to the `unlock` extension page. Enforced: `src/background/passkey-unlock.ts` `passkeyUnlockHandlers`.
- sinks: Generating/signing WebAuthn credentials with vault/space private keys, unlocking the local vault via PRF.

### S5 Vault storage, session sealing, clipboard, auto-lock and Wasm core

- paths: `src/background/vault.ts`, `src/background/autolock.ts`, `src/background/clipboard.ts`, `src/background/core/**`, `src/offscreen/**`, `core/lib/main.dart`, `core/lib/src/core_service.dart`, `core/lib/src/vault_*.dart`, `core/lib/src/session_seal.dart`, `core/lib/src/storage_area.dart`, `core/lib/src/keys_*.dart`, `core/lib/src/pgp_service.dart`, `core/lib/src/js/**`
- reached by: P2, P5 (and P1 indirectly via S1–S4)
- input: Vault passwords, sealed session blobs, extension storage/IndexedDB records, clipboard text, alarms/idle state.
- invariants:
  - I18 Unlocked vault keys are stored in `storage.session` only when content-script access is provably blocked (`TRUSTED_CONTEXTS` or Mozilla vendor default); otherwise `sessionKept` is false and the vault locks on worker unload. Enforced: `src/shared/capabilities.ts` `limitSessionToTrusted`, `src/background/vault.ts` `VaultSession.restore`.
  - I19 Session blobs are AES-256-GCM sealed under a per-session 32-byte key rotated and zeroed on lock; optional "never lock" wraps that key under a non-extractable IndexedDB AES-GCM key and deletes both on lock or setting change. Enforced: `core/lib/src/session_seal.dart` `sealSession`, `core/lib/src/vault_service.dart` `VaultService.setSessionKey`, `src/background/core/never-key.ts` `wrapperOver`.
  - I20 Password unlock and `verifyPassword` persist the incremented failure count before verifying the password; locking clears session keys, runs in-memory forgetters, closes menus, and broadcasts lock to open pages; removal clears storage, IndexedDB databases, and registered scripts. Enforced: `core/lib/src/vault_service.dart` `VaultService.unlock`, `src/background/vault.ts` `VaultSession.lock`, `VaultSession.removed`.
  - I21 The offscreen clipboard listener accepts messages only from `sender.id === chrome.runtime.id` with `sender.tab === undefined`; clipboard auto-clear keeps only an HMAC-SHA-256 digest under a per-session key (or Safari's change count) and clears only if unchanged; locking or removing the vault clears a copied secret at once. Enforced: `src/offscreen/main.ts` `isRequest`, `src/background/clipboard.ts` `ClipboardManager.copy`, `ClipboardManager.clear`, `ClipboardManager.clearNow`.
  - I33 With the password asked again for the whole vault or for an item, revealing, filling, exporting and sensitive account actions need the vault password, which is never taken from the menu framed in a web page. Enforced: `src/background/reprompt.ts` `requireReprompt`.
  - I34 In a browser that reports it is driven by automation (`navigator.webdriver`), the vault stays locked and nothing is filled unless the person turned that guard off; a detection holds for the browser session. Software that drives a browser without that signal is not detected. Enforced: `src/background/automation.ts` `AutomationState`, `probeOffscreenAutomation`.
- sinks: Decrypting/persisting vault keys, writing/reading system clipboard, PGP/SSH key operations, wiping vault state.

### S6 Sync, Klavidor Server account, spaces, SSO and outbound APIs

- paths: `src/background/sync.ts`, `src/background/account.ts`, `src/background/identity.ts`, `src/background/live.ts`, `src/background/spaces.ts`, `src/background/passkey.ts`, `src/background/username.ts`, `src/background/reports.ts`, `core/lib/src/sync_service.dart`, `core/lib/src/spaces_service.dart`, `core/lib/src/spaces/**`, `core/lib/src/account/**`, `core/lib/src/pwned.dart`, `core/lib/src/username_tools.dart`, `core/lib/src/js/fetch_client.dart`, `core/lib/src/js/device_keys.dart`
- reached by: P3, P4, P5
- input: Klavidor Server/WebDAV responses, live WebSocket frames, SSO/WebAuthn connector redirect URLs, HIBP and email-forwarder responses.
- invariants:
  - I22 Sync sign-in and `identity.launchWebAuthFlow` / WebAuthn connector flows require `https:` and verify redirect origin and random `state` nonce; all core HTTP requests set `credentials: 'omit'` and `cache: 'no-store'`, and calls that carry a forwarder's token follow no redirects. Enforced: `core/lib/src/sync_service.dart` `addressProblem`, `src/background/identity.ts` `browserAuth`, `src/background/passkey.ts` `readAnswer`, `core/lib/src/js/fetch_client.dart` `FetchClient.send`.
  - I23 The live WebSocket's token and proof are sent as subprotocols, and only to a `wss:` address that ends in `/kem/v1/live` and has no user info, query or fragment. Enforced: `src/background/live.ts` `liveAddress`, `liveProtocols`, `LiveManager.attempt`.
  - I24 DPoP device private keys are generated non-extractable (ECDSA P-256) in IndexedDB; shared-space edits and hidden-password reveals/copies enforce verified-chain guards (`editGuard`, `refuseHidden`). Enforced: `core/lib/src/js/device_keys.dart` `WebCryptoDeviceKeys.create`, `src/background/spaces.ts` `refuseHidden`, `core/lib/src/passkey_service.dart` `PasskeyService.update`.
  - I36 The second device key (ML-DSA-87), which signs beside the DPoP proof for a server that lists `device-proof-2`, is a seed sealed by a non-extractable AES-256-GCM IndexedDB key made for it alone, in the record of its P-256 pair, written only where none is and deleted with that record. Unlike the P-256 key, the seed is in the extension's memory while it signs. Enforced: `core/lib/src/js/device_keys.dart` `WebCryptoDeviceKeys.secondKey`, `_addSecond`.
  - I25 Pwned Passwords sends only 5-char SHA-1 prefixes with `Add-Padding: true` and caps responses at 1 MiB; email-forwarder API tokens are never returned to UI pages. Enforced: `core/lib/src/pwned.dart` `PwnedPasswords.range`, `core/lib/src/username_tools.dart` `maskedUsernameSettings`.
  - I37 Klavidor Server sign-in remembers the server's identity key and holds an address to the sign-in protocol and Secret Key version it proved; no password-derived value goes to another identity key. Nothing drops them without a second press: "Server was restored" drops one account's two version pins and keeps the identity and Secret Keys; accepting a new identity forgets only that server's key. Enforced: `core/lib/src/klavidor_pins.dart` `KlavidorPins`, `core/lib/src/secret_keys.dart` `KlavidorSecretKeys.forgetServerProof`, `core/lib/src/sync_service.dart` `SyncService.forgetServerProof`, `forgetServerIdentity`.
- sinks: Authenticated network requests, merging remote vault/space state, device approval/emergency-access decisions.

### S7 Extension UI pages, file preview, Sends and import/export

- paths: `src/popup/**`, `src/setup/**`, `src/account/**`, `src/transfer/**`, `src/sends/**`, `src/files/**`, `src/preview/**`, `src/keys/**`, `src/background/transfer.ts`, `src/background/sends.ts`, `src/background/item-files.ts`, `src/background/items.ts`, `src/background/keys.ts`, `core/lib/src/transfer_service.dart`, `core/lib/src/sends.dart`, `core/lib/src/item_files.dart`
- reached by: P3, P5 (rendering untrusted imports, received Sends, and shared attachments)
- input: Imported password-manager/KeePass/QR files, received Send payloads/files, vault attachments, URL hash targets.
- invariants:
  - I26 Vault exports require password re-verification (`_confirm`), exclude Trash and shared-space items via `exportScope`, strip history from plaintext formats, and are restricted to the `transfer` page. Enforced: `src/background/transfer.ts` `check`, `core/lib/src/transfer_service.dart` `TransferService.export`.
  - I27 File preview restricts blob MIME types to a strict allowlist (`image/*`, `application/pdf`, `text/plain` — never `text/html`), bounds text to 1 MiB (`maxTextBytes`), validates hash IDs (`targetFromHash`), and revokes object URLs on lock/unload. Enforced: `src/preview/kind.ts` `previewKind`, `blobType`, `targetFromHash`, `src/preview/app.tsx` `PreviewTab`.
  - I28 Extension pages holding decrypted text, the setup page with its Secret Key and Emergency Sheet included, subscribe to `useVaultLock`, accepting lock broadcasts only from the extension origin (`fromExtension`), and wipe UI state on lock; staged/opened file handles are released on port disconnect. Enforced: `src/shared/vault-lock.ts` `useVaultLock`, `fromExtension`, `src/background/item-files.ts` `ItemFileHandles.disconnected`.
- sinks: Rendering untrusted attachments/Sends in extension origin, exporting plaintext vault files, merging imported credentials into vault.

### S8 Safari native messaging host

- paths: `src/background/native.ts`, `tool/safari/SafariWebExtensionHandler.swift`, `manifests/safari.json`
- reached by: P5 (via extension background on macOS/iOS)
- input: Native messaging dictionaries (`kemlock`, `cmd`, `value`, `seconds`, `count`).
- invariants:
  - I29 Both sides enforce protocol version `1` and a strict command allowlist (`write`, `clear`, `screenLocked`); clipboard writes are marked concealed (`org.nspasteboard.ConcealedType` on macOS; `.localOnly` + `.expirationDate` on iOS) and clears verify `changeCount` without reading clipboard contents. Enforced: `src/background/native.ts` `askNative`, `tool/safari/SafariWebExtensionHandler.swift` `SafariWebExtensionHandler.answer`, `write`, `clear`.
- sinks: macOS/iOS system pasteboard writes/clears, `CGSessionCopyCurrentDictionary` screen-lock check.

### S9 Manifests, build, packaging and release CI

- paths: `manifests/**`, `tool/**`, `.github/workflows/**`, `.github/scripts/**`, `core/pubspec.lock`, `package-lock.json`
- reached by: P6
- input: Repository source, dependency lockfiles, git tags/commits, CI triggers, store secrets.
- invariants:
  - I30 Extension manifests enforce `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'` CSP, install with zero standing host permissions, and set `use_dynamic_url: true` for Chrome's `src/menu/index.html`. Enforced: `manifests/base.json`, `manifests/chrome.json`.
  - I31 Reproducible release builds archive from git commits (`git archive`), enforce lockfiles (`dart pub get --enforce-lockfile`, `npm ci`), and publish only after two independent runners produce byte-identical zips. Enforced: `tool/build.sh`, `.github/workflows/release.yml` (`compare` job).
  - I32 Release store-publishing jobs pin actions by commit SHA, disable `persist-credentials`, run `npm ci --ignore-scripts`, and isolate store secrets in the `stores` environment gated by `PUBLISH_STORES == 'true'`. Enforced: `.github/workflows/release.yml` (`firefox`, `chrome`, `edge` jobs).
- sinks: Published release zips, GitHub Releases, browser store submissions, CI signing/publishing secrets.

## Global invariants

- G1 Secrets remain inside the background/Wasm core and never enter content scripts or the page world except a single explicitly authorized fill value or WebAuthn assertion for one verified origin/frame. Enforced: `src/background/router.ts` `route`, `src/background/fill.ts` `Filler.fillLogin`, `src/background/passkey-provider.ts` `PasskeyProvider.use`.
- G2 The extension installs with no standing host access; site-wide content/passkey scripts are registered only while optional permissions are granted and unregistered on revocation or vault removal. Enforced: `manifests/base.json`, `src/background/site-access.ts` `syncContentScripts`, `src/background/passkey-scripts.ts` `syncPasskeyScripts`.
- G3 Locking the vault invalidates unlocked session keys, clears in-memory caches/drafts, ends pending passkey requests, closes in-page menus, and notifies open extension pages to wipe decrypted UI state. Enforced: `src/background/vault.ts` `VaultSession.lock`, `src/shared/vault-lock.ts` `broadcastLocked`.
