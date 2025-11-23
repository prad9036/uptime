const { chromium } = require('playwright')

async function run() {
  const url = process.env.TARGET_URL
  if (!url) {
    console.error('TARGET_URL not set.')
    process.exit(1)
  }

  const browser = await chromium.launch()
  const page = await browser.newPage()

  console.log(`Opening: ${url}`)
  const response = await page.goto(url)

  if (!response || response.status() >= 400) {
    console.error(`Initial load failed with status ${response ? response.status() : 'no response'}`)
  }

  await page.waitForTimeout(10000)

  console.log('Refreshing...')
  const refresh = await page.reload()
  if (!refresh || refresh.status() >= 400) {
    console.error(`Refresh failed with status ${refresh ? refresh.status() : 'no response'}`)
  }

  await page.screenshot({ path: 'screenshot.jpg' })
  console.log('Screenshot saved.')

  await browser.close()
  console.log('Done.')
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
