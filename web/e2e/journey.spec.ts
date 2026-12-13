import { basename } from 'node:path'

import { expect, test } from '@playwright/test'

// Set by tests/e2e/run-journey.sh: a fresh admin email, a throwaway password,
// the setup code issued for that email, and a PDF holding E2E_PHRASE.
function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Set ${name}, or run tests/e2e/run-journey.sh`)
  return value
}

const email = required('E2E_EMAIL')
const password = required('E2E_PASSWORD')
const setupCode = required('E2E_SETUP_CODE')
const pdf = required('E2E_PDF')
const phrase = required('E2E_PHRASE')

test('the first admin uploads a PDF and gets an answer that cites it', async ({ browser, page }) => {
  await test.step('register as the first administrator with the setup code', async () => {
    await page.goto('/register')
    await page.getByLabel('Name', { exact: true }).fill('E2E Admin')
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByLabel('Setup code', { exact: true }).fill(setupCode)
    await page.getByRole('button', { name: 'Create account' }).click()
    // Registering signs in and lands on the chat.
    await expect(page.getByLabel('Message', { exact: true })).toBeVisible()
  })

  // A fresh browser context: no cookies from registering, so this is a real sign-in.
  const context = await browser.newContext()
  const user = await context.newPage()

  await test.step('sign in', async () => {
    await user.goto('/login')
    await user.getByLabel('Email', { exact: true }).fill(email)
    await user.getByLabel('Password', { exact: true }).fill(password)
    await user.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(user.getByLabel('Message', { exact: true })).toBeVisible()
  })

  await test.step('open the admin console from the account menu', async () => {
    await user.getByRole('button', { name: /E2E Admin/ }).click()
    await user.getByRole('menuitem', { name: 'Admin' }).click()
    await expect(user).toHaveURL(/\/admin$/)
    await expect(user.getByRole('heading', { name: 'Overview' })).toBeVisible()
  })

  await test.step('upload a PDF', async () => {
    await user.goto('/admin/documents')
    await user.locator('#admin-upload').setInputFiles(pdf)
    // The queue row reads "Indexed · N chunk(s)" once the rag-service has embedded it.
    const row = user
      .getByRole('region', { name: 'Add documents' })
      .getByRole('listitem')
      .filter({ hasText: basename(pdf) })
    await expect(row).toContainText(/Indexed · \d+ chunks?/, { timeout: 90_000 })
  })

  await test.step('ask a question and see the answer cite the PDF', async () => {
    await user.goto('/')
    const composer = user.getByLabel('Message', { exact: true })
    await composer.fill('What is the test phrase in the uploaded document?')
    await composer.press('Enter')

    const sources = user.getByRole('region', { name: 'Sources' })
    const toggle = sources.getByRole('button', { name: /^Answered from \d+ passages?/ })
    await expect(toggle).toBeVisible({ timeout: 90_000 })
    await toggle.click()
    // The cited passage is the uploaded document's text.
    await expect(sources.getByText(phrase)).toBeVisible()
  })

  await context.close()
})
