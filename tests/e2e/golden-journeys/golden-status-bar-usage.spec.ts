import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

test('@golden opens usage limits and reaches usage history from the status bar', async ({
  orcaPage
}) => {
  await orcaPage.setViewportSize({ width: 960, height: 720 })
  await waitForSessionReady(orcaPage)
  await orcaPage.evaluate(() => {
    const store = window.__store!
    store.setState({
      statusBarVisible: true,
      statusBarItems: ['cursor'],
      statusBarUsageMode: 'compact',
      statusBarCompactChangeNoticeDismissed: true,
      usagePercentageDisplayChangeNoticeDismissed: true,
      usagePercentageDisplay: 'used',
      rateLimits: {
        ...store.getState().rateLimits,
        cursor: {
          provider: 'cursor',
          status: 'ok',
          session: { usedPercent: 32, windowMinutes: 300, resetsAt: null, resetDescription: null },
          weekly: null,
          error: null,
          updatedAt: Date.now()
        }
      }
    })
  })

  const entry = orcaPage.getByRole('button', { name: 'Usage history and limits' })
  await entry.click()
  const menu = orcaPage.getByRole('menu')
  await expect(menu.getByText('32%', { exact: true })).toBeVisible()
  await orcaPage.keyboard.press('Escape')
  await expect(entry).toBeFocused()
  await orcaPage.keyboard.press('Enter')
  await menu.getByRole('menuitem', { name: 'Usage details & history' }).click()
  await expect(orcaPage.getByTestId('usage-provider-select')).toBeVisible()
})
