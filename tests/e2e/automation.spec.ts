// The automated-browser guard in a real Chromium. Every other spec turns navigator.webdriver off (klavidor.ts); here it stays as
// the driver sets it.
import { expect, PASSWORD, test } from './klavidor'

test.use({ automated: true })

test('an automated browser is refused a vault', async ({ klavidor }) => {
  const page = await klavidor.bridge()
  expect(await page.evaluate(() => navigator.webdriver)).toBe(true)

  await expect(klavidor.call('createVault', { password: PASSWORD })).rejects.toThrow(
    'automatedBrowser',
  )
  expect((await klavidor.call('popup')).state).toMatchObject({ exists: false, unlocked: false })
})
