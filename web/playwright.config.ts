import { defineConfig, devices } from '@playwright/test'

// The browser journey in e2e/, run against a whole Compose stack by
// tests/e2e/run-journey.sh, which sets the E2E_* variables. There is no default
// base URL on purpose: the journey registers accounts and uploads documents, so
// it must never run against a stack someone uses.
const baseURL = process.env.E2E_BASE_URL
if (!baseURL) throw new Error('Set E2E_BASE_URL, or run tests/e2e/run-journey.sh')

export default defineConfig({
  testDir: './e2e',
  // One journey, one browser, no retries: a flaky step should fail loudly.
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  outputDir: 'test-results',
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
