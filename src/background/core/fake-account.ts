// The account's own calls for `FakeCore` (the tests and a development build): devices, approvals, emergency access, a Recovery Kit,
// second steps and the move, in memory, following the contract of src/shared/account.ts and the server's own rules (the states of a
// grant, the proof a change takes, the words an approval is shown in), not its crypto.
import type {
  AccountOp,
  AccountRequest,
  AccountResult,
  ApprovalView,
  BreachView,
  DeviceView,
  EmergencyGrant,
  GrantView,
  KitRecord,
  MoveStatus,
  PasskeyView,
  SecurityKeyView,
  TwoStepMethod,
  VaultKeyPlan,
  VaultKeyState,
} from '../../shared/account'
import type { SecretKeySheet, SignInStep } from '../../shared/api'

/** What the core's own failures look like to the pages: a `KlavidorError` whose message is one code word. */
export class FakeAccountError extends Error {
  constructor(word: string) {
    super(word)
    this.name = 'KlavidorError'
  }
}

/** The proof the fake accepts for a change that asks for one. */
export const fakeProof = '123456'
/** The master password the fake account has. */
export const fakePassword = 'correct horse battery staple'
/** The address the fake account signs in with. */
export const fakeEmail = 'sam@example.com'
/** The words a fake request's new device shows. */
export const fakePhrase = ['badge', 'fresh', 'jolly', 'moss', 'quartz']
/** The public word list the fake completes from, the phrase's words among others. */
const fakeWords = ['badge', 'badger', 'fresh', 'freshman', 'jolly', 'moss', 'mossy', 'quartz']
/** The last group of the fake Secret Key, the one typed back. */
export const fakeLastGroup = 'QRSTV'

/** An Emergency Sheet of a key that opens nothing. */
export const fakeSheet = (server: string, email: string): SecretKeySheet => ({
  server,
  email,
  secretKey: `KL2-${'ABCDE-'.repeat(10)}${fakeLastGroup}`,
  qr: { size: 1, modules: '1' },
})

const iso = (ms: number): string => new Date(ms).toISOString()
const normalizePiece = (text: string): string => text.replace(/\s+/g, '').toUpperCase()

/** A fingerprint of 12 groups of 5 digits, the same for the same text. */
export function fakeFingerprint(text: string): string {
  let h = 2166136261
  const groups: string[] = []
  for (let i = 0; i < 12; i += 1) {
    for (const char of `${text}:${i}`) h = Math.imul(h ^ char.charCodeAt(0), 16777619) >>> 0
    groups.push(String(h % 100000).padStart(5, '0'))
  }
  return groups.join(' ')
}

export interface FakeAccountState {
  devices: DeviceView[]
  approvals: ApprovalView[]
  /** The server wants a fresh proof with an approval. */
  clockWrong?: boolean
  approvalProof: boolean
  /** Whether new devices may ask to be approved; null on a server without the switch. */
  allowDeviceRequests: boolean | null
  /** 2 once the account has a Secret Key, which this browser then holds. */
  secretKeyVersion: number
  secretKeyDiffers: boolean
  /** The server holds a copy of a key although the profile says none. */
  secretKeyCopy: boolean
  /** Whether only signed changes are taken: of the vault under '', of a space under its id. */
  signedOnly: Record<string, boolean | null>
  replaceVaultKey: 'oldCopy' | 'secretKeyAdded' | null
  replaceAfterUpdate?: boolean
  /** The server wants a fresh proof with an account's first Recovery Kit. */
  firstKitProof: boolean
  trusted: GrantView[]
  grantors: GrantView[]
  /** Whether the server sends email; left out, as an older server does. */
  mailConfigured?: boolean
  kit: KitRecord | null
  methods: { method: TwoStepMethod; enabled: boolean }[]
  recoveryCode: string | null
  email: string | null
  move: MoveStatus
  securityKeys: SecurityKeyView[]
  passkeys: PasskeyView[]
  /** The account's sign-in address and its master password. */
  signInEmail: string
  password: string
  /** The account has a master password (one that single sign-on made has none, and proves with a code). */
  hasPassword: boolean
  /** The core can make the master password proof (the first protocol, no Secret Key): the other accounts prove with a code. */
  passwordProof: boolean
  pendingEmail: string | null
  /** The account was erased. */
  erased: boolean
  /** Whether the server's connector page can make credentials (the server change this feature needs). */
  connectorCreates: boolean
  /** The data breach lookup: what the operator set, what the account proved. */
  breach: {
    enabled: boolean
    vaultEmails: boolean
    proofRequired: boolean
    proven: boolean
    emails: string[]
    results: Record<string, BreachView[]>
  }
}

export class FakeAccount {
  readonly state: FakeAccountState
  /** Emails that have an account already. */
  readonly registered = new Set<string>(['taken@example.com'])
  /** The ops asked, in order, for the tests. */
  readonly asked: AccountOp[] = []
  /** The ops that fail, with the code word they fail with. */
  readonly failing = new Map<AccountOp, string>()
  proofs = 0
  private pending: { kitId: string; pieces: string[] } | null = null
  private nextId = 1

  constructor(private readonly now: () => number = () => Date.now()) {
    this.state = {
      devices: [
        {
          id: 'device-this',
          name: 'Klavidor · Chrome',
          kind: 'kemlock-browser',
          current: true,
          trusted: false,
          createdAt: now() - 86_400_000,
          lastSeen: now(),
        },
        {
          id: 'device-phone',
          name: 'Klavidor on Pixel 9',
          kind: 'kemlock-android',
          current: false,
          trusted: true,
          createdAt: now() - 30 * 86_400_000,
          lastSeen: now() - 3_600_000,
        },
      ],
      approvals: [],
      approvalProof: false,
      allowDeviceRequests: true,
      secretKeyVersion: 0,
      secretKeyDiffers: false,
      secretKeyCopy: false,
      signedOnly: {},
      replaceVaultKey: null,
      firstKitProof: false,
      trusted: [],
      grantors: [],
      kit: null,
      methods: [],
      recoveryCode: null,
      email: null,
      move: {
        offered: false,
        held: false,
        running: false,
        done: 0,
        total: 0,
        finished: false,
      },
      securityKeys: [],
      passkeys: [],
      signInEmail: fakeEmail,
      password: fakePassword,
      hasPassword: true,
      passwordProof: true,
      pendingEmail: null,
      erased: false,
      connectorCreates: true,
      breach: {
        enabled: true,
        vaultEmails: true,
        proofRequired: false,
        proven: false,
        emails: [],
        results: {},
      },
    }
  }

  /** A request from a new device, as the core would list it. */
  addApproval(approval: Partial<ApprovalView> = {}): ApprovalView {
    const id = approval.id ?? `request-${this.nextId++}`
    const full: ApprovalView = {
      id,
      deviceName: 'Klavidor · Firefox',
      deviceKind: 'kemlock-browser',
      ip: '203.0.113.0',
      triesLeft: 3,
      canApprove: true,
      ageSeconds: 5,
      createdAt: this.now() - 5000,
      expiresAt: this.now() + 14 * 60_000,
      ...approval,
    }
    this.state.approvals.push(full)
    return full
  }

  private grant(email: string, kind: EmergencyGrant['kind'], waitDays: number): EmergencyGrant {
    return {
      id: `grant-${this.nextId++}`,
      grantorId: 'account-me',
      granteeEmail: email,
      granteeId: `account-${email}`,
      kind,
      waitDays,
      state: 'invited',
      recoveryInitiatedAt: null,
      dueAt: null,
      createdAt: iso(this.now()),
    }
  }

  private find(id: string): GrantView {
    const view = [...this.state.trusted, ...this.state.grantors].find((v) => v.grant.id === id)
    if (view === undefined) throw new FakeAccountError('notFound')
    return view
  }

  private need(methodsOn = this.state.methods.some((m) => m.enabled), proof?: string): void {
    if (!methodsOn) return
    if (proof === undefined || proof === '') throw new FakeAccountError('proofNeeded')
    if (proof !== fakeProof) throw new FakeAccountError('badRequest')
  }

  /**
   * A fresh proof as the server takes it: a code, a WebAuthn assertion (when the account holds a passkey or security key), or the
   * master password (which counts only while no second step is on). Always asked when [required], else only beside a second step.
   */
  private fresh(
    request: { proof?: string; password?: string; webauthn?: boolean },
    required = false,
  ): void {
    const stepOn = this.state.methods.some((m) => m.enabled)
    // As the server: an account with nothing to prove with (no password, no second step, no key or passkey) is let through
    const { state } = this
    const holdsKey = state.securityKeys.length > 0 || state.passkeys.length > 0
    const nothing = !state.hasPassword && !stepOn && !holdsKey
    if (required && nothing && !request.password && !request.proof && !request.webauthn) return
    if (request.webauthn === true) {
      if (!holdsKey) throw new FakeAccountError('proofNeeded')
      return
    }
    if (request.password !== undefined && request.password !== '') {
      if (stepOn) throw new FakeAccountError('proofNotPassword')
      if (request.password !== this.state.password) throw new FakeAccountError('wrongPassword')
      return
    }
    if (required || stepOn) this.need(true, request.proof)
  }

  private enableMethod(method: TwoStepMethod): void {
    this.state.methods = [
      ...this.state.methods.filter((m) => m.method !== method),
      { method, enabled: true },
    ]
    this.state.recoveryCode ??= 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  }

  /** The vault key's replacement, as `vaultKeyState` tells it. */
  rotating: VaultKeyState = { running: false }
  private keyVersion = 1
  /** What the next plan of a replacement says beyond the usual. */
  vaultKey: Partial<VaultKeyPlan> = {}
  /** The changes that can't be signed, when turning signed changes on. */
  unsigned: NonNullable<AccountResult<'requireSignedOnly'>['left']> = []
  /** What dropping an unfinished replacement answers. */
  abandoned: AccountResult<'vaultKeyAbandon'>['outcome'] = 'unused'
  /** The deletions of items that don't open, as they were asked. */
  deleted: AccountRequest[] = []

  async call(request: AccountRequest): Promise<AccountResult> {
    this.asked.push(request.op)
    const failure = this.failing.get(request.op)
    if (failure !== undefined) throw new FakeAccountError(failure)
    const { state } = this
    switch (request.op) {
      case 'register': {
        const email = request.email.trim().toLowerCase()
        if (this.registered.has(email))
          return { step: 'error', problem: 'accountExists' } as SignInStep
        if (request.server.startsWith('http://'))
          return { step: 'error', problem: 'insecure' } as SignInStep
        if (request.lastGroup.trim().toUpperCase() !== fakeLastGroup)
          return { step: 'error', problem: 'secretKeyNotTyped' } as SignInStep
        state.secretKeyVersion = 2
        this.registered.add(email)
        return {
          step: 'done',
          status: {
            place: 'kemlock',
            server: request.server,
            account: request.email,
            deviceName: 'Klavidor · Chrome',
            running: false,
          },
        }
      }
      case 'moveStatus':
        return { ...state.move }
      case 'moveStart':
        state.move = {
          ...state.move,
          running: false,
          held: false,
          finished: true,
          step: 'done',
          result: { moved: { login: 2, otp: 1 }, files: 0, oldStore: 'fileLeft' },
        }
        return { ...state.move }
      case 'moveCancel':
        state.move = { ...state.move, held: false }
        return { ...state.move }

      case 'devices':
        return { devices: state.devices.map((d) => ({ ...d })) }
      case 'signOutDevice': {
        const device = state.devices.find((d) => d.id === request.deviceId)
        if (device === undefined) throw new FakeAccountError('notFound')
        if (device.current) throw new FakeAccountError('invalid')
        state.devices = state.devices.filter((d) => d.id !== request.deviceId)
        return {}
      }
      case 'secretKeyNew':
        return fakeSheet(request.server, request.email.trim())
      case 'secretKeySheet':
        // The browser's vault password, which the fake keeps the same as the account's
        if (request.password !== state.password) throw new FakeAccountError('wrongPassword')
        return fakeSheet('https://kem.example.com', state.signInEmail)
      case 'secretKeyStart':
        if (!state.secretKeyCopy)
          return fakeSheet('https://kem.example.com', state.signInEmail)
        if (request.unlock === undefined) return { existing: true }
        if (request.unlock !== state.password) throw new FakeAccountError('wrongPassword')
        return { ...fakeSheet('https://kem.example.com', state.signInEmail), existing: true }
      case 'signedOnly':
        return { required: state.signedOnly[request.space ?? ''] ?? null }
      case 'requireSignedOnly':
        if (this.unsigned.length > 0) return { left: this.unsigned }
        state.signedOnly[request.space ?? ''] = true
        return {}
      case 'secretKeyUse':
        state.secretKeyDiffers = false
        return {}
      case 'secretKeyAdd':
        if (request.lastGroup.trim().toUpperCase() !== fakeLastGroup)
          throw new FakeAccountError('secretKeyNotTyped')
        if (state.hasPassword && request.password !== state.password)
          throw new FakeAccountError('wrongPassword')
        if (state.methods.some((m) => m.enabled)) this.need(true, request.proof)
        state.secretKeyVersion = 2
        state.replaceVaultKey = 'secretKeyAdded'
        return {}
      case 'deviceRequests':
        if (state.allowDeviceRequests === null) throw new FakeAccountError('badRequest')
        if (request.allow) this.fresh(request, true)
        state.allowDeviceRequests = request.allow
        return {}
      case 'approvals':
        return {
          needsProof: state.approvalProof,
          ...(state.clockWrong ? { clockWrong: true } : {}),
          approvals: state.approvals.map((a) => ({ ...a })),
        }
      case 'fingerprint':
        return {
          fingerprint:
            '11111 22222 33333 44444 55555 66666 77777 88888 99999 00000 12345 67890',
        }
      case 'approvalCompletions': {
        const typed = request.typed.trim().toLowerCase()
        return {
          words: typed.length < 3 ? [] : fakeWords.filter((word) => word.startsWith(typed)),
        }
      }
      case 'approve': {
        const approval = state.approvals.find((a) => a.id === request.id)
        if (approval === undefined) throw new FakeAccountError('notFound')
        if (!approval.canApprove) throw new FakeAccountError('noKey')
        const typed = request.words.map((word) => word.trim().toLowerCase())
        if (
          typed.length !== fakePhrase.length ||
          fakePhrase.some((word, at) => typed[at] !== word)
        ) {
          approval.triesLeft -= 1
          if (approval.triesLeft > 0) throw new FakeAccountError('wrongWords')
          state.approvals = state.approvals.filter((a) => a.id !== request.id)
          throw new FakeAccountError('tooManyTries')
        }
        if (state.approvalProof) this.fresh(request, true)
        state.approvals = state.approvals.filter((a) => a.id !== request.id)
        return {}
      }
      case 'deny': {
        if (!state.approvals.some((a) => a.id === request.id))
          throw new FakeAccountError('notFound')
        state.approvals = state.approvals.filter((a) => a.id !== request.id)
        return {}
      }

      case 'emergency':
        return {
          trusted: structuredClone(state.trusted),
          grantors: structuredClone(state.grantors),
          ...(state.mailConfigured === undefined ? {} : { mailConfigured: state.mailConfigured }),
        }
      case 'emergencyInvite': {
        if (state.trusted.some((v) => v.grant.granteeEmail === request.email))
          throw new FakeAccountError('conflict')
        const grant = this.grant(request.email, request.kind, request.waitDays)
        state.trusted.push({ grant, grantorEmail: null, hasKeys: false })
        return { ...grant }
      }
      case 'emergencyRevoke': {
        this.find(request.id)
        state.trusted = state.trusted.filter((v) => v.grant.id !== request.id)
        state.grantors = state.grantors.filter((v) => v.grant.id !== request.id)
        return {}
      }
      case 'emergencyStep': {
        const view = this.find(request.id)
        type State = EmergencyGrant['state']
        const next: Record<typeof request.step, [State, State]> = {
          accept: ['invited', 'accepted'],
          initiate: ['confirmed', 'recovery-initiated'],
          approve: ['recovery-initiated', 'approved'],
          reject: ['recovery-initiated', 'rejected'],
        }
        const [from, to] = next[request.step]
        if (view.grant.state !== from) throw new FakeAccountError('badRequest')
        if (request.step === 'approve') this.fresh(request, true)
        view.grant.state = to
        if (to === 'recovery-initiated') {
          view.grant.recoveryInitiatedAt = iso(this.now())
          view.grant.dueAt = iso(this.now() + view.grant.waitDays * 86_400_000)
        }
        if (to === 'accepted') view.hasKeys = true
        return { ...view.grant }
      }
      case 'emergencyContact': {
        const { grant, hasKeys } = this.find(request.id)
        if (grant.state !== 'accepted' || !hasKeys) throw new FakeAccountError('invalid')
        return {
          name: grant.granteeEmail,
          kind: grant.kind,
          waitDays: grant.waitDays,
          fingerprint: fakeFingerprint(grant.granteeEmail),
        }
      }
      case 'emergencyConfirm': {
        const view = this.find(request.id)
        if (view.grant.state !== 'accepted') throw new FakeAccountError('invalid')
        if (request.fingerprint !== fakeFingerprint(view.grant.granteeEmail))
          throw new FakeAccountError('changed')
        view.grant.state = 'confirmed'
        return { ...view.grant }
      }
      case 'emergencyKey': {
        const { grant } = this.find(request.id)
        if (grant.state !== 'approved') throw new FakeAccountError('forbidden')
        return {
          grantorId: grant.grantorId,
          kind: grant.kind,
          opens: true,
          server: 'https://kem.example.com',
        }
      }

      case 'recoveryKit':
        return {
          kit: state.kit === null ? null : { ...state.kit },
          ...(state.firstKitProof ? { firstNeedsProof: true } : {}),
        }
      case 'proofRequest':
        this.proofs += 1
        return {}
      case 'kitMake': {
        const kitId = `K${String(this.nextId++).padStart(7, '0')}`.replace(/[01]/g, '2')
        const pieces = [1, 2, 3].map(
          (n) => `BMCKIT1-${kitId}-23${n}-${'ABCDEFGH'.repeat(6).slice(0, 52)}-ABCD`,
        )
        this.pending = { kitId, pieces }
        return { kitId, pieces: [...pieces] }
      }
      case 'kitCancel':
        this.pending = null
        return {}
      case 'kitKeep': {
        const pending = this.pending
        if (pending === null) throw new FakeAccountError('invalid')
        const typed = normalizePiece(request.piece)
        if (!pending.pieces.some((p) => normalizePiece(p) === typed))
          throw new FakeAccountError('pieceMismatch')
        if (state.kit !== null) this.need(true, request.proof)
        else if (state.firstKitProof) this.fresh(request, true)
        state.kit = {
          kitId: pending.kitId,
          threshold: 2,
          shares: 3,
          keyVersion: 1,
          createdAt: iso(this.now()),
          current: true,
        }
        this.pending = null
        return { kit: { ...state.kit } }
      }
      case 'kitRemove':
        this.need(true, request.proof)
        state.kit = null
        return {}

      case 'twoStep':
        return {
          methods: state.methods.map((m) => ({ ...m })),
          recoveryCodes: state.recoveryCode !== null,
          email: state.email,
          emailOffered: true,
        }
      case 'totpBegin':
        return {
          secret: 'JBSWY3DPEHPK3PXP',
          uri: 'otpauth://totp/Klavidor:sam@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Klavidor',
        }
      case 'totpConfirm':
        if (request.code !== '123456') throw new FakeAccountError('badRequest')
        this.fresh(request, true)
        state.methods = [
          ...state.methods.filter((m) => m.method !== 'totp'),
          { method: 'totp', enabled: true },
        ]
        state.recoveryCode ??= 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        return {}
      case 'emailBegin':
        return {}
      case 'emailConfirm':
        if (request.code !== '654321') throw new FakeAccountError('badRequest')
        this.fresh(request, true)
        state.methods = [
          ...state.methods.filter((m) => m.method !== 'email'),
          { method: 'email', enabled: true },
        ]
        state.email = request.address
        state.recoveryCode ??= 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        return {}
      case 'emailOff':
        this.fresh(request, true)
        state.methods = state.methods.filter((m) => m.method !== 'email')
        state.email = null
        return {}
      case 'recoveryCode':
        this.need(state.recoveryCode !== null, request.proof)
        return { code: state.recoveryCode }
      case 'totpOff':
        this.fresh(request, true)
        state.methods = state.methods.filter((m) => m.method !== 'totp')
        return {}

      case 'securityKeys':
        return { keys: state.securityKeys.map((k) => ({ ...k })) }
      case 'securityKeyAdd': {
        if (!state.connectorCreates) throw new FakeAccountError('connectorOld')
        if (state.securityKeys.length >= 5) throw new FakeAccountError('conflict')
        this.fresh(request, true)
        const taken = new Set(state.securityKeys.map((k) => k.id))
        let id = 1
        while (taken.has(id)) id += 1
        state.securityKeys = [...state.securityKeys, { id, name: request.name.trim() }]
        this.enableMethod('webauthn')
        return { keys: state.securityKeys.map((k) => ({ ...k })) }
      }
      case 'securityKeyRemove': {
        if (!state.securityKeys.some((k) => k.id === request.slot))
          throw new FakeAccountError('notFound')
        this.fresh(request, true)
        state.securityKeys = state.securityKeys.filter((k) => k.id !== request.slot)
        if (state.securityKeys.length === 0)
          state.methods = state.methods.filter((m) => m.method !== 'webauthn')
        return { keys: state.securityKeys.map((k) => ({ ...k })) }
      }
      case 'passkeys':
        return { passkeys: state.passkeys.map((p) => ({ ...p })) }
      case 'passkeyAdd': {
        if (!state.connectorCreates) throw new FakeAccountError('connectorOld')
        if (state.passkeys.length >= 5) throw new FakeAccountError('conflict')
        this.fresh(request, true)
        const passkey: PasskeyView = {
          id: `passkey-${this.nextId++}`,
          name: request.name.trim(),
          prf: true,
          createdAt: iso(this.now()),
          lastUsedAt: null,
        }
        state.passkeys = [...state.passkeys, passkey]
        return { passkey: { ...passkey } }
      }
      case 'passkeyRemove': {
        if (!state.passkeys.some((p) => p.id === request.id)) throw new FakeAccountError('notFound')
        this.fresh(request, true)
        state.passkeys = state.passkeys.filter((p) => p.id !== request.id)
        return {}
      }

      case 'profile':
        return {
          email: state.signInEmail,
          name: 'Sam',
          sso: false,
          hasPassword: state.hasPassword,
          passwordProof: state.passwordProof,
          webauthnProof: true,
          secretKeyVersion: state.secretKeyVersion,
          secretKeyHeld: state.secretKeyVersion === 2,
          secretKeyDiffers: state.secretKeyDiffers,
          replaceVaultKey: state.replaceVaultKey,
          ...(state.replaceAfterUpdate === true ? { replaceAfterUpdate: true } : {}),
          allowDeviceRequests: state.allowDeviceRequests,
          pendingEmail: state.pendingEmail,
          twoStep: state.methods.some((m) => m.enabled),
          mail: true,
        }
      case 'changePassword': {
        if (request.current !== state.password) throw new FakeAccountError('wrongPassword')
        if (request.next === request.current) throw new FakeAccountError('invalid')
        if (state.methods.some((m) => m.enabled)) this.need(true, request.proof)
        state.password = request.next
        const others = request.signOutOthers !== false
        if (others) state.devices = state.devices.filter((d) => d.current)
        return { signedOutOthers: others }
      }
      case 'emailChange': {
        if (request.password !== state.password) throw new FakeAccountError('wrongPassword')
        if (state.methods.some((m) => m.enabled)) this.need(true, request.proof)
        const wanted = request.newEmail.trim().toLowerCase()
        if (wanted === state.signInEmail) throw new FakeAccountError('invalid')
        state.pendingEmail = wanted
        return { pendingEmail: wanted, expiresAt: iso(this.now() + 24 * 3_600_000) }
      }
      case 'emailChangeCancel':
        state.pendingEmail = null
        return {}
      case 'emailChangeConfirm': {
        if (state.pendingEmail === null || !request.token.includes('good'))
          throw new FakeAccountError('badRequest')
        state.signInEmail = state.pendingEmail
        state.pendingEmail = null
        return { email: state.signInEmail }
      }
      case 'deleteAccount': {
        if (request.typed.trim().toLowerCase() !== state.signInEmail)
          throw new FakeAccountError('addressMismatch')
        if (request.password !== state.password) throw new FakeAccountError('wrongPassword')
        if (state.methods.some((m) => m.enabled)) this.need(true, request.proof)
        state.erased = true
        return {}
      }

      case 'breachConfig':
        return {
          enabled: state.breach.enabled,
          vaultEmails: state.breach.vaultEmails,
          proofRequired: state.breach.proofRequired,
          proven: state.breach.proven,
          accountEmail: state.signInEmail,
          emails: state.breach.vaultEmails ? [...state.breach.emails] : [],
        }
      case 'breachCheck': {
        const { breach } = state
        if (!breach.enabled) throw new FakeAccountError('breachOff')
        const own = request.email.trim().toLowerCase() === state.signInEmail
        if (!own && !breach.vaultEmails) throw new FakeAccountError('emailNotAllowed')
        if (own && breach.proofRequired && !breach.proven)
          throw new FakeAccountError('emailProofRequired')
        return { breaches: (breach.results[request.email.trim().toLowerCase()] ?? []).map((b) => ({ ...b })) }
      }
      case 'breachProofStart':
        this.proofs += 1
        return {}
      case 'breachProofFinish':
        if (request.code !== '246810') throw new FakeAccountError('badRequest')
        state.breach.proven = true
        return {}
      case 'vaultKeyPlan':
        return {
          pending: false,
          hasPassword: true,
          needsProof: false,
          webauthnProof: false,
          holdsSecretKey: false,
          server: 'https://vault.example',
          email: 'me@vault.example',
          keyVersion: this.keyVersion,
          secretKeyVersion: 2,
          canNewSecretKey: true,
          keepsPasskeys: true,
          hasKit: state.kit !== null,
          items: 3,
          sends: 0,
          spaces: 0,
          passkeys: 0,
          contacts: [],
          previousKeys: false,
          blockers: [],
          ...this.vaultKey,
        }
      case 'vaultKeyStart':
        if (request.password !== state.password) return { running: false, error: 'wrongPassword' }
        this.rotating = {
          running: true,
          phase: 'items',
          ask: 'save',
          save: {
            kitPieces: request.makeKit === false ? null : ['FAKEPIECEONE', 'FAKEPIECETWO'],
            sheet:
              request.newSecretKey === true
                ? {
                    server: 'https://vault.example',
                    email: 'me@vault.example',
                    secretKey: 'KL2-AAAAA-BBBBB',
                    qr: { size: 1, modules: '1' },
                  }
                : null,
          },
        }
        return this.rotating
      case 'vaultKeySaved':
        if (request.cancel === true)
          this.rotating = { running: false, error: 'cancelled', destroy: true }
        else {
          const save = this.rotating.save
          if (save?.kitPieces != null && !save.kitPieces.includes(request.piece ?? ''))
            throw new FakeAccountError('pieceMismatch')
          if (save?.sheet != null && request.lastGroup !== 'BBBBB')
            throw new FakeAccountError('secretKeyMismatch')
          this.keyVersion += 1
          this.rotating = {
            running: false,
            result: {
              stage: 'done',
              keyVersion: this.keyVersion,
              fingerprint: '11111 22222',
              newKit: save?.kitPieces != null,
              newSecretKey: save?.sheet != null,
              kitPieces: null,
              sheet: null,
              issue: null,
              issueItems: [],
              droppedPasskeys: 0,
              droppedContacts: 0,
              droppedRecovery: 0,
              replicasPending: [],
              replicasKeepingOldCopies: [],
              pendingSpaces: 0,
              leftBehind: [],
              reconfirmSpaces: [],
              spacesToAsk: [],
              spacesLosingKeys: [],
              spaceIssues: [],
              finishOnThisDevice: false,
              mayHaveBeenInstalled: false,
            },
          }
        }
        return this.rotating
      case 'vaultKeyState':
        if (request.seen === true) this.rotating = { running: false }
        return this.rotating
      case 'vaultKeyResume':
      case 'vaultKeySpaces':
      case 'vaultKeyProof':
        return this.rotating
      case 'vaultKeyAbandon':
        this.rotating = { running: false }
        this.vaultKey = {}
        return { outcome: this.abandoned }
      case 'vaultKeyDeleteItem':
        this.deleted.push(request)
        for (const space of this.rotating.result?.spaceIssues ?? [])
          space.items = space.items.filter((item) => item.id !== request.id)
        this.vaultKey.broken = (this.vaultKey.broken ?? []).filter((item) => item.id !== request.id)
        return {}
    }
  }
}
