// Sends (docs/plans/add-sends.md): the Sends tab and the popup's list. The first group needs no server; the second makes, lists,
// copies and opens a Send on a real Klavidor Server, and is skipped unless the run is pointed at one (see kemlock-server.spec.ts):
//
//   KLAVIDOR_SERVER_URL=https://kemlock.example KLAVIDOR_SERVER_EMAIL=me@example.com \
//   KLAVIDOR_SERVER_PASSWORD='master password' npm run test:e2e -- sends
import { expect, test, type Klavidor } from './klavidor'
import { freshTotp } from './otp'

const server = process.env.KLAVIDOR_SERVER_URL ?? ''
const email = process.env.KLAVIDOR_SERVER_EMAIL ?? ''
const masterPassword = process.env.KLAVIDOR_SERVER_PASSWORD ?? ''
const totpSecret = process.env.KLAVIDOR_SERVER_TOTP_SECRET
const secretKey = process.env.KLAVIDOR_SERVER_SECRET_KEY

/** The Sends tab, on its New Send or its Open a Send page. */
async function sendsTab(klavidor: Klavidor, page: 'new' | 'open') {
  const tab = await klavidor.context.newPage()
  await tab.goto(klavidor.url(`src/sends/index.html#${page}`))
  return tab
}

test.describe('Sends without Klavidor Server sync', () => {
  test('the Sends tab says where Sends are, and shows no form to make one', async ({
    klavidor,
  }) => {
    await klavidor.createVault()
    const tab = await sendsTab(klavidor, 'new')
    await expect(tab.getByText(/Sends need Klavidor Server sync/)).toBeVisible()
    await expect(tab.getByRole('button', { name: 'Make the link' })).toHaveCount(0)
    await expect(tab.getByRole('button', { name: 'Set up sync' })).toBeVisible()
  })

  test('the popup lists nothing and says so, and still opens a link', async ({ klavidor }) => {
    await klavidor.createVault()
    const popup = await klavidor.popup()
    await popup.getByRole('button', { name: /^Sends/ }).click()
    await expect(popup.getByText(/Sends need Klavidor Server sync/)).toBeVisible()
    await expect(popup.getByRole('button', { name: 'New Send' })).toBeDisabled()
    const opened = klavidor.context.waitForEvent('page')
    await popup.getByRole('button', { name: /^Open a Send/ }).click()
    await (await opened).waitForURL(/\/src\/sends\/index\.html#open$/)
  })

  test('Open a Send takes only a Send link, and asks the server for nothing else', async ({
    klavidor,
    site,
  }) => {
    await klavidor.createVault()
    const tab = await sendsTab(klavidor, 'open')
    await tab.getByLabel('Send link').fill('hello')
    await tab.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(tab.getByText(/isn.t a Send link/)).toBeVisible()
    expect(site.posts).toEqual([])
  })

  test('Sends are for the popup and the Sends tab: the vault answers a request from no other page', async ({
    klavidor,
  }) => {
    await klavidor.createVault()
    const answer = await klavidor.call('sends')
    expect(answer).toEqual({ ok: true, value: { available: false, place: null } })
    // Making and opening are the Sends tab's alone, which the popup the tests call from is not
    await expect(
      klavidor.call('sendOpen', { link: 'https://kem.example/#/send/x/y' }),
    ).rejects.toThrow(/refused/)
    await expect(
      klavidor.call('sendMake', {
        input: { kind: 'text', name: 'a', text: 'b', notes: '', deleteInDays: 7, hideEmail: false },
      }),
    ).rejects.toThrow(/refused/)
  })
})

test.describe('Sends on Klavidor Server', () => {
  test.skip(
    !server || !email || !masterPassword,
    'set KLAVIDOR_SERVER_URL, KLAVIDOR_SERVER_EMAIL and KLAVIDOR_SERVER_PASSWORD',
  )

  async function signIn(klavidor: Klavidor): Promise<void> {
    let step = await klavidor.call('signInKlavidor', {
      server,
      email,
      password: masterPassword,
      ...(secretKey ? { secretKey } : {}),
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
            answer: { step: 'masterPassword', password: masterPassword },
          })
          break
        case 'firstSync':
          step = await klavidor.call('answerStep', { answer: { step: 'firstSync', go: true } })
          break
        case 'approval':
          test.skip(true, 'the account wants an approval from another device')
          break
        default:
          throw new Error(`sign-in stopped at ${JSON.stringify(step)}`)
      }
    }
    expect(step.step).toBe('done')
  }

  test('makes a text Send, copies its link to the clipboard that clears itself, opens it as a recipient, lists it and deletes it', async ({
    klavidor,
  }) => {
    await klavidor.createVault()
    await signIn(klavidor)
    const secret = `the wifi password is ${Date.now()}`

    // Make it
    const make = await sendsTab(klavidor, 'new')
    await make.getByLabel('Name').fill('E2E Send')
    await make.getByLabel('Text to send').fill(secret)
    await make.getByRole('button', { name: 'Make the link' }).click()
    await expect(make.getByText('Your Send is ready')).toBeVisible()
    // The page never shows the link: it is copied
    await expect(make.getByText(/#\/send\//)).toHaveCount(0)
    await make.getByRole('button', { name: 'Copy link' }).click()
    const link = await klavidor.clipboard()
    expect(link).toMatch(/^https:\/\/.+\/#\/send\/[A-Za-z0-9_-]{22}\/[A-Za-z0-9_-]{43}$/)
    await make.close()

    // Open it as a recipient
    const open = await sendsTab(klavidor, 'open')
    await open.getByLabel('Send link').fill(link)
    await open.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(open.getByText(secret)).toBeVisible()
    await open.getByRole('button', { name: 'Close' }).click()
    await open.close()

    // List it, and delete it
    const popup = await klavidor.popup()
    await popup.getByRole('button', { name: /^Sends/ }).click()
    await expect(popup.getByText('E2E Send')).toBeVisible()
    await expect(
      popup.getByRole('button', { name: 'Details of E2E Send' }).locator('..'),
    ).toContainText(/Text · Active · Opens: 1/)
    await popup.getByRole('button', { name: 'Details of E2E Send' }).click()
    await popup.getByRole('button', { name: 'Delete E2E Send' }).click()
    await popup.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(popup.getByText('E2E Send')).toHaveCount(0)
  })

  test('a Send turned off does not open, and does again when turned on', async ({ klavidor }) => {
    await klavidor.createVault()
    await signIn(klavidor)
    const make = await sendsTab(klavidor, 'new')
    await make.getByLabel('Name').fill('E2E switch')
    await make.getByLabel('Text to send').fill('x')
    await make.getByRole('button', { name: 'Make the link' }).click()
    await make.getByRole('button', { name: 'Copy link' }).click()
    const link = await klavidor.clipboard()
    await make.close()

    const popup = await klavidor.popup()
    await popup.getByRole('button', { name: /^Sends/ }).click()
    await popup.getByRole('button', { name: 'Details of E2E switch' }).click()
    await popup.getByRole('switch', { name: 'On' }).uncheck()

    const open = await sendsTab(klavidor, 'open')
    await open.getByLabel('Send link').fill(link)
    await open.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(open.getByText(/isn.t available/)).toBeVisible()

    await popup.getByRole('switch', { name: 'On' }).check()
    await open.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(open.getByText('Close')).toBeVisible()

    await popup.getByRole('button', { name: 'Delete E2E switch' }).click()
    await popup.getByRole('button', { name: 'Delete', exact: true }).click()
  })
})
