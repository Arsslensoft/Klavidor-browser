// The Klavidor Server account in the browser (docs/plans/add-browser-account.md). The first group needs no server: the account page
// says what to do while the vault doesn't sync with Klavidor Server. The second needs a real one, so it is skipped unless
// KLAVIDOR_SERVER_URL, KLAVIDOR_SERVER_EMAIL and KLAVIDOR_SERVER_PASSWORD are set (see kemlock-server.spec.ts for how), and the account
// should have no other trusted device, so that its key opens with the master password. Making an account is tried only with
// KLAVIDOR_SERVER_REGISTER=1, against a server whose sign-ups are open.
import { expect, Klavidor, test } from './klavidor'
import { freshTotp } from './otp'
import { control, passwordBoxes } from './ui'

const server = process.env.KLAVIDOR_SERVER_URL ?? ''
const email = process.env.KLAVIDOR_SERVER_EMAIL ?? ''
const masterPassword = process.env.KLAVIDOR_SERVER_PASSWORD ?? ''
const totpSecret = process.env.KLAVIDOR_SERVER_TOTP_SECRET
const secretKey = process.env.KLAVIDOR_SERVER_SECRET_KEY

/** The account the run was given. */
const given = { email, password: masterPassword, secretKey }

async function signIn(klavidor: Klavidor, as: typeof given = given): Promise<void> {
  let step = await klavidor.call('signInKlavidor', {
    server,
    email: as.email,
    password: as.password,
    ...(as.secretKey ? { secretKey: as.secretKey } : {}),
  })
  for (let i = 0; i < 6 && step.step !== 'done'; i++) {
    switch (step.step) {
      case 'second':
        test.skip(
          !totpSecret,
          'the account asks for a second step: set KLAVIDOR_SERVER_TOTP_SECRET',
        )
        step = await klavidor.call('answerStep', {
          answer: {
            step: 'second',
            method: 'authenticator',
            code: await freshTotp(totpSecret!),
            remember: false,
          },
        })
        break
      case 'masterPassword':
        step = await klavidor.call('answerStep', {
          answer: { step: 'masterPassword', password: as.password },
        })
        break
      case 'firstSync':
        step = await klavidor.call('answerStep', { answer: { step: 'firstSync', go: true } })
        break
      case 'move':
        test.skip(true, 'this vault would move: the test starts from a vault with no old store')
        break
      default:
        test.skip(true, `the sign-in stopped at ${step.step}`)
    }
  }
  expect(step.step).toBe('done')
}

test.describe('the account page, with no server', () => {
  test('says the vault does not sync with Klavidor Server, and offers to set it up', async ({
    klavidor,
  }) => {
    await klavidor.createVault()
    const page = await klavidor.account('devices')
    await expect(page.getByText(/doesn.t sync with Klavidor Server/i)).toBeVisible()
    await expect(control(page, /set up klavidor server/i)).toBeVisible()
    // No section is shown while there is nothing to show
    await expect(page.getByRole('tablist')).toHaveCount(0)
  })
})

test.describe('the account on a Klavidor Server', () => {
  test.skip(
    !server || !email || !masterPassword,
    'set KLAVIDOR_SERVER_URL, KLAVIDOR_SERVER_EMAIL and KLAVIDOR_SERVER_PASSWORD',
  )

  test('lists this browser among the devices, and none waiting for approval', async ({
    klavidor,
  }) => {
    await klavidor.createVault()
    await signIn(klavidor)
    const page = await klavidor.account('approvals')
    await expect(page.getByText(/no device is waiting/i)).toBeVisible()
    await control(page, /^devices$/i).click()
    await expect(
      page.getByText(/Klavidor · (Chrome|Edge|Opera|Firefox|Safari)/).first(),
    ).toBeVisible()
    await expect(page.getByText(/this browser/i).first()).toBeVisible()
  })

  test('shows emergency access, the Recovery Kit and the second steps of the account', async ({
    klavidor,
  }) => {
    await klavidor.createVault()
    await signIn(klavidor)
    const page = await klavidor.account('emergency')
    await expect(page.getByRole('heading', { name: /emergency access/i })).toBeVisible()
    await control(page, /^recovery kit$/i).click()
    await expect(page.getByRole('heading', { name: /recovery kit/i }).first()).toBeVisible()
    await control(page, /^second steps$/i).click()
    await expect(page.getByText(/authenticator app/i).first()).toBeVisible()
  })

  test('makes a Recovery Kit that is shown once, and keeps it after one piece is typed back', async ({
    klavidor,
  }) => {
    test.slow()
    await klavidor.createVault()
    await signIn(klavidor)
    const page = await klavidor.account('recovery')
    const noKit = await page.getByText(/this account has no recovery kit/i).isVisible()
    test.skip(!noKit, 'the account has a kit already: replacing it needs a code from its mail')
    await control(page, /make a recovery kit/i).click()
    const pieces = await page.locator('code.piece').allInnerTexts()
    expect(pieces).toHaveLength(3)
    await page.getByLabel(/type one piece back/i).fill(pieces[0]!)
    // A server may ask a fresh proof with the first kit, which the master password gives
    const proof = page.getByLabel(/^master password$/i)
    if (await proof.isVisible()) await proof.fill(masterPassword)
    await control(page, /keep this kit/i).click()
    await expect(page.getByText(/kit [A-Z2-7]{8}/)).toBeVisible()
  })

  test('says what the vault would move, or that there is nothing to move', async ({ klavidor }) => {
    await klavidor.createVault()
    await signIn(klavidor)
    const page = await klavidor.account('move')
    await expect(page.getByText(/nothing to move/i)).toBeVisible()
  })
})

test.describe('making an account', () => {
  test.skip(
    !server || process.env.KLAVIDOR_SERVER_REGISTER !== '1',
    'set KLAVIDOR_SERVER_URL and KLAVIDOR_SERVER_REGISTER=1, against a server whose sign-ups are open',
  )

  test('creates an account, signs in as a device and syncs, and a clean browser needs its Secret Key', async ({
    klavidor,
    site,
  }, testInfo) => {
    test.slow()
    await klavidor.createVault()
    const address = `klavidor-e2e-${Date.now()}@example.com`
    const password = 'an account password that is long enough 7!'
    // The Emergency Sheet of the new Secret Key first, then its last group typed back
    const sheet = (await klavidor.call('account', {
      request: { op: 'secretKeyNew', server, email: address },
    })) as { secretKey: string }
    const lastGroup = sheet.secretKey.split('-').at(-1)!
    const step = await klavidor.call('account', {
      request: { op: 'register', server, email: address, name: 'E2E', password, lastGroup },
    })
    expect(step).toMatchObject({ step: 'done' })
    const status = await klavidor.call('syncNow')
    expect(status).toMatchObject({ place: 'kemlock', account: address })
    expect(status.problem).toBeUndefined()
    // The page the person sees names this browser
    const page = await klavidor.account('devices')
    await expect(page.getByText(/this browser/i).first()).toBeVisible()
    expect(await passwordBoxes(page).count()).toBe(0)

    const clean = await Klavidor.launch(site, klavidor.options, testInfo)
    try {
      await clean.createVault()
      const asked = await clean.call('signInKlavidor', { server, email: address, password })
      expect(asked).toMatchObject({ step: 'error', problem: 'wrongPasswordOrSecretKey' })
      await signIn(clean, { email: address, password, secretKey: sheet.secretKey })
      expect((await clean.call('syncNow')).problem).toBeUndefined()
    } finally {
      await clean.close()
    }
  })
})
