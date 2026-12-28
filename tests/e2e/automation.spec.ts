// The automated-browser guard in a real Chromium. Every other spec turns navigator.webdriver off (kemlock.ts); here it stays as
// the driver sets it.
import { expect, PASSWORD, test } from './kemlock'

test.use({ automated: true })

test('an automated browser is refused a vault', async ({ kemlock }) => {
  const page = await kemlock.bridge()
  expect(await page.evaluate(() => navigator.webdriver)).toBe(true)

  await expect(kemlock.call('createVault', { password: PASSWORD })).rejects.toThrow(
    'automatedBrowser',
  )
  expect((await kemlock.call('popup')).state).toMatchObject({ exists: false, unlocked: false })
})
