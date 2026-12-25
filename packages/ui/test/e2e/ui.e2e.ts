import type { Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { buildReport, fixture, project, serveStatic, startUi } from './workspace'

function runCli(root: string, args: string[]): Promise<void> {
  const bin = fileURLToPath(new URL('../../../cli/bin.mjs', import.meta.url))
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [bin, ...args], { cwd: root }, error => error
      ? reject(error)
      : resolve())
  })
}

test('fills the German gap in the selected source file and keeps unrelated gaps on clearing it', async ({ page }) => {
  const checkout = 'src/checkout/Page.vue'
  const admin = 'src/admin/Page.vue'
  const { root, dispose } = await project({
    'x18n.config.json': JSON.stringify({
      presets: ['vue-i18n'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    }),
    'locales/en.json': JSON.stringify({ checkout: 'Checkout', admin: 'Admin', shared: 'Back' }),
    'locales/de.json': JSON.stringify({ shared: 'Zurück' }),
    [checkout]: `<script setup>import Admin from '../admin/Page.vue'</script>
<template><Admin />{{ $t('checkout') }} {{ $t('shared') }}</template>`,
    [admin]: `<template>{{ $t('admin') }} {{ $t('shared') }}</template>`,
  })
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: 'Keys', exact: true }).click()
    await page.getByRole('button', { name: 'Source file', exact: true }).click()
    await expect(page.getByRole('button', { name: admin, exact: true })).toBeVisible()
    const search = page.getByRole('textbox', { name: 'Search source files' })
    await search.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
    await expect(search).toBeFocused()
    await search.fill('checkout/')
    await expect(page.getByRole('button', { name: admin, exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: checkout, exact: true }).click()
    const rows = page.locator('[data-key]')
    await expect(rows).toHaveCount(2)
    await expect(page.locator('[data-key="shared"]')).toBeVisible()
    const missing = page.getByRole('combobox', { name: 'Missing in', exact: true })
    await missing.selectOption('de')
    await expect(rows).toHaveCount(1)
    await page.locator('[data-key="checkout"] [data-locale="de"]').dblclick()
    const editor = page.getByLabel('Value of checkout in de')
    await editor.fill('Zur Kasse')
    await editor.press('Enter')
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'locales/de.json'), 'utf8')).checkout).toBe('Zur Kasse')
    await expect(rows).toHaveCount(0)

    await writeFile(join(root, checkout), '<template><p>Done</p></template>')
    await expect(page.getByText('No translation usages remain in this file.')).toBeVisible()
    await expect(page.getByText(checkout, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Clear source file' }).click()
    await expect(missing).toHaveValue('de')
    await expect(rows).toHaveCount(1)
    await expect(page.locator('[data-key="admin"]')).toBeVisible()
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('saves grid edits on Enter and leaves focus in search on blur', async ({ page }) => {
  const { root, dispose } = await fixture()
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await openKeys(page)
    const cell = page.locator('[data-key="nav.about"] [data-locale="de"]')
    await cell.dblclick()
    await page.getByLabel('Value of nav.about in de').fill('Über uns')
    await page.keyboard.press('Enter')
    await expect.poll(async () => {
      try {
        return JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')).nav.about
      }
      catch {
        return undefined
      }
    }).toBe('Über uns')
    await expect(cell).toContainText('Über uns')
    await expect(page.getByRole('grid')).toBeFocused()

    // Clicking search saves the edit, but subsequent keystrokes belong to search.
    await cell.dblclick()
    await page.getByLabel('Value of nav.about in de').fill('Info')
    const search = page.getByRole('textbox', { name: 'Search keys and values' })
    await search.click()
    await expect(cell).toContainText('Info')
    await expect(search).toBeFocused()
    await page.keyboard.type('refund')
    await page.keyboard.press('Enter')
    await expect(search).toHaveValue('refund')
    await expect(page.getByRole('grid')).toBeFocused()
    expect(JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')).nav.about).toBe('Info')
    expect(await readFile(join(root, 'src/App.vue'), 'utf8')).toContain(`v-t="'nav.about'"`)
  }
  finally {
    child.kill()
    await dispose()
  }
})

// Release each save after the next interaction, regardless of network speed.
async function controlReplies(page: Page) {
  let replies = Promise.resolve()
  await page.routeWebSocket('**/*', (socket) => {
    const server = socket.connectToServer()
    server.onMessage(async (message) => {
      await replies
      socket.send(message)
    })
  })
  return () => {
    const gate = Promise.withResolvers<void>()
    replies = gate.promise
    return gate.resolve
  }
}

test('a pending save respects later clicks and edits when grid rows move', async ({ page }) => {
  const { root, dispose } = await fixture()
  const { info, child } = await startUi(root)
  try {
    const holdReplies = await controlReplies(page)
    await page.goto(info.link!)
    await openKeys(page)
    // Fixing the placeholder removes the first row from this filtered list.
    await page.getByText('With problems').click()
    const cell = page.locator('[data-key="app.greeting"] [data-locale="de"]')
    await cell.dblclick()
    await page.getByLabel('Value of app.greeting in de').fill('Hallo {name}')
    const releaseTab = holdReplies()
    await page.keyboard.press('Tab')
    const next = page.locator('[data-key="nav.about"] [data-locale="en"]')
    await next.click()
    releaseTab()
    await expect(cell).toHaveCount(0)
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('Value of nav.about in en')).toBeFocused()

    // Without a later click, Tab advances to the next locale.
    await page.getByLabel('Value of nav.about in en').fill('About us')
    await page.keyboard.press('Tab')
    await expect(next).toContainText('About us')
    await expect(page.getByRole('grid')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('Value of nav.about in de')).toBeFocused()

    // A click outside the grid can leave no element focused.
    await page.getByLabel('Value of nav.about in de').fill('Info')
    const releaseEnter = holdReplies()
    await page.keyboard.press('Enter')
    await page.getByText('Arrows or j/k to move').click()
    releaseEnter()
    await expect(next).toHaveCount(0)
    await expect(page.getByRole('grid')).not.toBeFocused()

    // The first edit changes the search order while the second draft is still open.
    await page.getByText('With problems').click()
    await page.getByLabel('Search keys and values').fill('y')
    await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '2')
    const title = page.locator('[data-key="app.title"] [data-locale="en"]')
    await title.dblclick()
    await page.getByLabel('Value of app.title in en').fill('Discover my app')
    const releaseBlur = holdReplies()
    await page.locator('[data-key="unused"] [data-locale="en"]').dblclick()
    const draft = page.getByLabel('Value of unused in en')
    await draft.fill('Joyful work')
    releaseBlur()
    await expect(title).toContainText('Discover my app')
    await expect(page.locator('[data-key="unused"]')).toHaveAttribute('data-row', '0')
    await expect(draft).toBeFocused()
    await expect(draft).toHaveValue('Joyful work')
    await page.keyboard.press('Escape')
    expect(JSON.parse(await readFile(join(root, 'src/locales/en.json'), 'utf8')).unused).toBe('Nobody uses me')

    // Reverse the order while the other row has a rename in progress.
    await page.locator('[data-key="unused"] [data-locale="en"]').dblclick()
    await page.getByLabel('Value of unused in en').fill('No one needs this key')
    const releaseRename = holdReplies()
    const key = page.locator('[data-key="app.title"]')
    await key.locator('[data-col="0"]').click()
    await page.keyboard.press('r')
    const name = page.getByLabel('New name for app.title')
    await name.fill('app.heading')
    releaseRename()
    await expect(key).toHaveAttribute('data-row', '0')
    await expect(name).toBeFocused()
    await expect(name).toHaveValue('app.heading')
    await page.keyboard.press('Escape')
    await expect(key).toContainText('app.title')
  }
  finally {
    child.kill()
    await dispose()
  }
})

for (const action of ['Tab', 'a click', 'a double-click']) {
  test(`keeps a filtered draft until the user leaves with ${action}`, async ({ page }) => {
    const { root, dispose } = await fixture()
    const { info, child } = await startUi(root)
    try {
      const holdReplies = await controlReplies(page)
      await page.goto(info.link!)
      await openKeys(page)
      await page.getByText('With problems').click()
      const row = page.locator('[data-key="app.greeting"]')
      await row.locator('[data-locale="de"]').dblclick()
      await page.getByLabel('Value of app.greeting in de').fill('Hallo {name}')
      const release = holdReplies()
      await row.locator('[data-locale="en"]').dblclick()
      const draft = page.getByLabel('Value of app.greeting in en')
      await draft.fill('Hi {name}')
      release()
      await expect(row).toContainText('Hallo {name}')
      await expect(draft).toBeFocused()
      await expect(draft).toHaveValue('Hi {name}')
      const english = join(root, 'src/locales/en.json')
      expect(JSON.parse(await readFile(english, 'utf8')).app.greeting).toBe('Hello {name}')

      // Tab advances on the replacement row. A click must reach the row under the pointer.
      if (action === 'Tab') {
        await page.keyboard.press('Tab')
      }
      else if (action === 'a double-click') {
        // The second click lands in blank space after the last row moves up.
        await page.locator('[data-key="unused"] [data-locale="en"]').dblclick()
      }
      else {
        await page.locator('[data-key="nav.about"] [data-locale="en"]').click()
      }
      await expect(row).toHaveCount(0)
      if (action === 'a double-click') {
        await expect(page.getByLabel('Value of unused in en')).toBeFocused()
      }
      else {
        await expect(page.getByRole('grid')).toBeFocused()
        await page.keyboard.press('Enter')
        const target = action === 'Tab'
          ? 'linked in de'
          : 'nav.about in en'
        await expect(page.getByLabel(`Value of ${target}`)).toBeFocused()
      }
      await expect.poll(() => readFile(english, 'utf8')).toContain('Hi {name}')
    }
    finally {
      child.kill()
      await dispose()
    }
  })
}

test('file changes follow the visible editor without scrolling back to an offscreen selection', async ({ page }) => {
  const { root, dispose } = await fixture()
  const english = join(root, 'src/locales/en.json')
  const values: Record<string, unknown> = JSON.parse(await readFile(english, 'utf8'))
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await openKeys(page)
    const grid = page.getByRole('grid')
    await grid.locator('[data-row="0"]').waitFor()
    const count = Number(await grid.getAttribute('aria-rowcount'))

    // The default cursor has never been selected. Keep reading at the top.
    for (let i = 0; i < 100; i++)
      values[`aaa${i}`] = `Text ${i}`
    await writeFile(english, JSON.stringify(values))
    await expect(grid).toHaveAttribute('aria-rowcount', String(count + 100))
    await expect(grid).toHaveJSProperty('scrollTop', 0)
    const cell = grid.locator('[data-key="aaa0"] [data-locale="en"]')
    await cell.click()
    await grid.evaluate(el => el.scrollTo(0, 1600))
    await expect(cell).toHaveCount(0)
    values.a = 'First'
    await writeFile(english, JSON.stringify(values))
    await expect(grid).toHaveAttribute('aria-rowcount', String(count + 101))
    await expect(grid).toHaveJSProperty('scrollTop', 1600)

    // Move an open editor past the old end of the virtual list.
    await grid.evaluate(el => el.scrollTo(0, 0))
    await cell.dblclick()
    const draft = page.getByLabel('Value of aaa0 in en')
    await draft.fill('Keep writing')
    for (let i = 0; i < 120; i++)
      values[`a${i}`] = `More ${i}`
    await writeFile(english, JSON.stringify(values))
    await expect(grid).toHaveAttribute('aria-rowcount', String(count + 221))
    await expect(draft).toBeInViewport()
    await expect(draft).toBeFocused()
    await page.keyboard.type(' here')
    await expect(draft).toHaveValue('Keep writing here')
    await page.keyboard.press('Escape')
    await expect(cell).toContainText('Text 0')

    // A key removed from the file must not leave an invisible editor swallowing keys.
    await page.keyboard.press('Enter')
    await draft.fill('Unfinished')
    delete values.aaa0
    await writeFile(english, JSON.stringify(values))
    await expect(draft).toHaveCount(0)
    await expect(grid).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('Value of aaa1 in en')).toBeFocused()
    expect(await readFile(english, 'utf8')).not.toContain('Unfinished')
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('edits a value on the key page with save and cancel', async ({ page }) => {
  const { root, dispose } = await fixture()
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: 'Keys', exact: true }).click()
    await page.locator('[data-key="nav.about"] [role="gridcell"]').first().dblclick()
    const value = page.locator('[data-locale="de"]').getByTitle('Edit', { exact: true })
    const editor = page.getByRole('group', { name: 'Value of nav.about in de' })

    await value.dblclick()
    await editor.getByRole('textbox').fill('Verworfen')
    await editor.getByRole('button', { name: 'Cancel' }).click()
    await expect(editor).toHaveCount(0)
    await expect(value).not.toContainText('Verworfen')

    await value.dblclick()
    await editor.getByRole('textbox').fill('Über uns')
    await editor.getByRole('button', { name: 'Save' }).click()
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')).nav.about).toBe('Über uns')
    await expect(editor).toHaveCount(0)
    await expect(value).toContainText('Über uns')
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('the grid context menu renames a key and deletes a value', async ({ page }) => {
  const { root, dispose } = await fixture()
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: 'Keys', exact: true }).click()

    await page.locator('[data-key="nav.about"] [data-col="0"]').click({ button: 'right' })
    await page.getByRole('menu', { name: 'Actions for nav.about' }).getByRole('menuitem', { name: 'Rename key' }).click()
    await page.getByLabel('New name for nav.about').fill('nav.aboutUs')
    await page.keyboard.press('Enter')
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'src/locales/en.json'), 'utf8')).nav.aboutUs).toBe('About')
    await expect.poll(() => readFile(join(root, 'src/App.vue'), 'utf8')).toContain(`v-t="'nav.aboutUs'"`)

    // The context menu event on the grid opens the menu at the cursor cell. Headless Chromium on
    // macOS does not synthesize that event from Shift+F10, so dispatch it directly.
    const cell = page.locator('[data-key="nav.aboutUs"] [data-locale="de"]')
    await cell.click()
    await page.locator('[role="grid"]').dispatchEvent('contextmenu')
    const menu = page.getByRole('menu', { name: 'Actions for nav.aboutUs in de' })
    const remove = menu.getByRole('menuitem', { name: 'Delete in de' })
    await remove.click()
    await menu.getByRole('menuitem', { name: 'Click again to confirm' }).click()
    await expect(menu).toHaveCount(0)
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')).nav.aboutUs).toBeUndefined()

    // A missing translation is reported on the source message; its fixes show on the cell they fill.
    await page.locator('[data-key="pages.about.title"] [data-locale="de"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy the source value' }).click()
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')).pages?.about?.title).toBe('About us')
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('refuses unauthenticated clients', async ({ page, request }) => {
  const { root, dispose } = await fixture()
  const { info, child } = await startUi(root)
  try {
    const body = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    }
    const headers = { 'origin': new URL(info.url).origin, 'accept': 'application/json, text/event-stream', 'content-type': 'application/json' }
    expect((await request.post(info.mcp.url, { headers, data: body })).status()).toBe(401)
    expect((await request.post(info.mcp.url, {
      headers: { ...headers, authorization: 'Bearer nope' },
      data: body,
    })).status()).toBe(401)

    await page.goto(info.url)
    await expect(page.getByRole('heading', { name: 'Connect to x18n' })).toBeVisible()
    await page.getByLabel('Auth code').fill('000000')
    await page.getByRole('button', { name: 'Connect' }).click()
    await expect(page.getByText('That code did not work')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Keys', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Keys', exact: true }).click()
    await expect(page.locator('[data-key]')).toHaveCount(0)
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('the locale bar hides a locale in every view and remembers it', async ({ page }) => {
  const { root, dispose } = await fixture()
  const outDir = join(root, '.x18n/report')
  await buildReport(root, outDir)
  const server = await serveStatic(outDir)
  try {
    await page.goto(`${server.url}#/keys`)
    const de = page.locator('[data-key="nav.home"] [data-locale="de"]')
    await expect(de).toContainText('Start')
    await page.locator('[data-locale-toggle="de"]').click()
    await expect(page.locator('[data-locale-toggle="de"]')).toHaveAttribute('aria-pressed', 'false')
    await expect(de).toHaveCount(0)
    await expect(page.locator('[data-key="nav.home"] [data-locale="en"]')).toContainText('Home')

    await page.goto(`${server.url}#/keys/nav.home`)
    await page.reload()
    await expect(page.locator('[data-locale="en"]')).toContainText('Home')
    await expect(page.locator('[data-locale="de"]')).toHaveCount(0)

    await page.getByRole('button', { name: 'Show all', exact: true }).click()
    await expect(page.locator('[data-locale="de"]')).toContainText('Start')
  }
  finally {
    server.close()
    await dispose()
  }
})

test('locales reorder by dragging and flags can be turned off', async ({ page }) => {
  const { root, dispose } = await fixture()
  const outDir = join(root, '.x18n/report')
  await buildReport(root, outDir)
  const server = await serveStatic(outDir)
  try {
    await page.goto(`${server.url}#/keys`)
    const headers = page.getByRole('columnheader')
    await expect(headers).toHaveText(['Key', /^en/, /^de/])
    await page.locator('[data-locale-toggle="de"]').dragTo(page.locator('[data-locale-toggle="en"]'), {
      targetPosition: { x: 2, y: 2 },
    })
    await expect(headers).toHaveText(['Key', /^de/, /^en/])
    await page.reload()
    await expect(headers).toHaveText(['Key', /^de/, /^en/])

    await expect(page.locator('[role="columnheader"] [data-flag]')).toHaveCount(2)
    await page.getByTitle('Show flags').click()
    await expect(page.locator('[data-flag]')).toHaveCount(0)
  }
  finally {
    server.close()
    await dispose()
  }
})

test('the UI speaks the requested language and remembers a picked one', async ({ page }) => {
  const { root, dispose } = await fixture()
  const outDir = join(root, '.x18n/report')
  await buildReport(root, outDir)
  const server = await serveStatic(outDir)
  try {
    // The VS Code panel passes `vscode.env.language`, which writes regions in lower case.
    await page.goto(`${server.url}?lang=zh-tw`)
    await expect(page.getByRole('link', { name: '鍵', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hant')

    await page.goto(server.url)
    await page.getByRole('button', { name: 'Language' }).click()
    await page.getByRole('menuitemradio', { name: 'Deutsch' }).click()
    await expect(page.getByRole('link', { name: 'Schlüssel', exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('link', { name: 'Schlüssel', exact: true })).toBeVisible()
  }
  finally {
    server.close()
    await dispose()
  }
})

test('the static report renders keys without edit controls', async ({ page }) => {
  const { root, dispose } = await fixture()
  const outDir = join(root, '.x18n/report')
  await buildReport(root, outDir)
  const server = await serveStatic(outDir)
  try {
    await page.goto(server.url)
    await expect(page.getByText('Read-only report')).toBeVisible()
    await page.getByRole('link', { name: 'Keys', exact: true }).click()
    await expect(page.locator('[data-key="nav.home"] [data-locale="de"]')).toContainText('Start')
    await page.locator('[data-key="nav.about"] [data-locale="de"]').dblclick()
    await expect(page.getByLabel('Value of nav.about in de')).toHaveCount(0)
    await page.locator('[data-key="app.greeting"] [role="gridcell"]').first().dblclick()
    await expect(page.getByRole('heading', { name: 'app.greeting' })).toBeVisible()
    await expect(page.locator('[data-placeholder]', { hasText: '{name}' })).toBeVisible()
    await expect(page.getByTitle('Edit', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Copy translate prompt' })).toHaveCount(0)
    // Diagnostics come a page at a time; the SPA must ask exactly what the build dumped.
    await page.goto(`${server.url}#/diagnostics`)
    await expect(page.getByText('x18n:placeholder-mismatch').first()).toBeVisible()
    await page.getByRole('button', { name: /unused-key/ }).click()
    await expect(page.locator('main').getByText('is not used.').first()).toBeVisible()
    await expect(page.locator('main').getByText('has different placeholders')).toHaveCount(0)
    await page.goto(`${server.url}#/locales/de`)
    await expect(page.getByText(/placeholder-mismatch/).first()).toBeVisible()
  }
  finally {
    server.close()
    await dispose()
  }
})

test('the static report explains dynamic-only files and clears the source file on project switch', async ({ page }) => {
  const { root, dispose } = await project({
    'x18n.config.json': JSON.stringify({
      projects: ['apps/*'],
      presets: ['vue-i18n'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    }),
    'apps/shop/locales/en.json': JSON.stringify({ item: 'Item', spare: 'Spare' }),
    'apps/shop/src/Cart.vue': '<template>{{ $t("item") }}</template>',
    'apps/shop/src/Item.vue': '<template>{{ $t(key) }}</template>',
    'apps/support/locales/en.json': JSON.stringify({ help: 'Help' }),
  })
  const outDir = join(root, '.x18n/report')
  await buildReport(root, outDir)
  const server = await serveStatic(outDir)
  try {
    await page.goto(`${server.url}#/keys`)
    const projects = page.getByRole('combobox', { name: 'Project', exact: true })
    await projects.selectOption('apps/shop')
    await expect(page.locator('[data-key="spare"]')).toBeVisible()
    await page.getByRole('button', { name: 'Source file', exact: true }).click()
    await page.getByRole('button', { name: 'src/Cart.vue', exact: true }).click()
    await expect(page.locator('[data-key="item"]')).toBeVisible()
    await expect(page.locator('[data-key="spare"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'src/Cart.vue', exact: true }).click()
    await page.getByRole('button', { name: 'src/Item.vue', exact: true }).click()
    const notice = page.getByText('This file contains dynamic usages whose keys cannot be determined.')
    await expect(notice).toBeVisible()
    await expect(page.locator('[data-key]')).toHaveCount(0)

    await projects.selectOption('apps/support')
    await expect(page.locator('[data-key="help"]')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Clear source file' })).toHaveCount(0)
    await expect(notice).toHaveCount(0)
  }
  finally {
    server.close()
    await dispose()
  }
})

test('a wide key page lists every key in a sidebar, as a tree or a list', async ({ page }) => {
  const { root, dispose } = await fixture()
  const outDir = join(root, '.x18n/report')
  await buildReport(root, outDir)
  const server = await serveStatic(outDir)
  try {
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.goto(`${server.url}#/keys/nav.home`)
    const sidebar = page.locator('aside')
    // The open key's folder is open, so its key shows.
    await expect(sidebar.getByRole('link', { name: 'home', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(sidebar.getByRole('link', { name: 'about', exact: true })).toBeVisible()

    await sidebar.getByRole('button', { name: 'List view' }).click()
    await expect(sidebar.getByRole('link', { name: 'nav.about', exact: true })).toBeVisible()
    await sidebar.getByRole('link', { name: 'nav.about', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'nav.about' })).toBeVisible()

    await page.setViewportSize({ width: 900, height: 900 })
    await expect(sidebar).toBeHidden()
  }
  finally {
    server.close()
    await dispose()
  }
})

test('shows the translation states and notes that formats report', async ({ page }) => {
  const unit = (id: string, source: string, target?: string, state?: string): string => `      <trans-unit id="${id}">
        <source>${source}</source>${target === undefined
          ? ''
          : `\n        <target${state
            ? ` state="${state}"`
            : ''}>${target}</target>`}
        <note from="description">${id} button</note>
      </trans-unit>`
  const xliff = (lang: string, units: string[]): string => `<?xml version="1.0" encoding="UTF-8" ?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="en" ${lang === 'en'
    ? ''
    : `target-language="${lang}" `}datatype="plaintext" original="app">
    <body>
${units.join('\n')}
    </body>
  </file>
</xliff>
`
  const { root, dispose } = await project({
    'x18n.config.json': JSON.stringify({
      resources: [
        { pattern: 'locale/messages.{locale}.xlf' },
      ],
    }),
    'locale/messages.en.xlf': xliff('en', [
      unit('save', 'Save'),
      unit('open', 'Open'),
    ]),
    'locale/messages.de.xlf': xliff('de', [
      unit('save', 'Save', 'Speichern', 'needs-review-translation'),
      unit('open', 'Open', 'Öffnen', 'final'),
    ]),
  })
  const outDir = join(root, '.x18n/report')
  await buildReport(root, outDir)
  const server = await serveStatic(outDir)
  try {
    await page.goto(`${server.url}#/keys`)
    await expect(page.locator('[data-key="save"] [data-locale="de"]').getByTitle('Needs review')).toBeVisible()
    await page.getByLabel('Translation state').selectOption('reviewed')
    await expect(page.locator('[data-key]')).toHaveCount(1)
    await expect(page.locator('[data-key="open"]')).toBeVisible()

    await page.goto(`${server.url}#/keys/save`)
    const de = page.locator('[data-locale="de"]')
    await expect(de.getByText('Needs review')).toBeVisible()
    await expect(de.getByText('save button')).toBeVisible()
  }
  finally {
    server.close()
    await dispose()
  }
})

for (const mode of ['one', 'file', 'selected']) {
  test(`extracts an edited key through the ${mode} action`, async ({ page }) => {
    const { root, dispose } = await project({
      'x18n.config.json': JSON.stringify({
        presets: ['vue-i18n'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
      }),
      'locales/en.json': '{}',
      'src/App.vue': '<template><h1>Welcome aboard</h1></template>',
    })
    const { info, child } = await startUi(root)
    try {
      await page.goto(info.link!)
      await page.getByRole('link', { name: 'Extract', exact: true }).click()
      await page.getByRole('textbox', { name: 'Key', exact: true }).fill('page.$&')
      if (mode === 'one') {
        await page.getByRole('button', { name: 'Extract this string', exact: true }).click()
      }
      else if (mode === 'file') {
        await page.getByRole('button', { name: 'Extract this file', exact: true }).click()
      }
      else {
        await page.getByRole('checkbox').check()
        await page.getByRole('button', { name: 'Extract (1)', exact: true }).click()
      }
      await expect.poll(() => readFile(join(root, 'src/App.vue'), 'utf8')).toContain('$t(\'page.$&\')')
      await expect.poll(async () => JSON.parse(await readFile(join(root, 'locales/en.json'), 'utf8')).page?.['$&']).toBe('Welcome aboard')
      await expect(page.getByText('No hard-coded strings found.')).toBeVisible()
    }
    finally {
      child.kill()
      await dispose()
    }
  })
}

test('refreshing extraction rows keeps only edits to the same selection', async ({ page }) => {
  const { root, dispose } = await project({
    'x18n.config.json': JSON.stringify({
      presets: ['vue-i18n'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    }),
    'locales/en.json': '{}',
    'src/App.vue': '<template><p>Keep this draft</p><p>Same message</p><p>Same message</p></template>',
  })
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: 'Extract', exact: true }).click()
    const keys = page.getByRole('textbox', { name: 'Key', exact: true })
    const picks = page.getByRole('checkbox')
    await keys.nth(0).fill('keep.edit')
    await picks.nth(0).check()
    await keys.nth(1).fill('first.edit')
    await picks.nth(1).check()
    await page.getByRole('button', { name: 'Extract this string', exact: true }).nth(1).click()
    await expect(keys).toHaveCount(2)
    await expect(keys.nth(0)).toHaveValue('keep.edit')
    await expect(picks.nth(0)).toBeChecked()
    await expect(picks.nth(1)).not.toBeChecked()
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('a changed namespace clears a pick at the same source range', async ({ page }) => {
  const app = (namespace: string): string => `export const App = () => <h1>Welcome aboard</h1>
export default withTranslation('${namespace}')(App)`
  const { root, dispose } = await project({
    'x18n.config.json': JSON.stringify({
      presets: ['react-i18next'],
      namespace: { default: 'translation' },
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
    }),
    'locales/en/translation.json': '{}',
    'locales/en/other.json': '{}',
    'src/App.tsx': app('translation'),
  })
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: 'Extract', exact: true }).click()
    const key = page.getByRole('textbox', { name: 'Key', exact: true }).first()
    const pick = page.getByRole('checkbox').first()
    await key.fill('translation:edited')
    await pick.check()
    await writeFile(join(root, 'src/App.tsx'), app('other'))
    await expect(pick).not.toBeChecked()
    await expect(key).toHaveValue('translation:welcomeAboard')
  }
  finally {
    child.kill()
    await dispose()
  }
})

function layerProject(): Record<string, string> {
  const value = (data: object): string => JSON.stringify(data)
  return {
    'package.json': value({
      dependencies: { 'vue-i18n': '*' },
    }),
    'src/locales/en.json': value({
      'title': 'Shared title',
      'dead': 'Shared dead',
      'ghost': 'Shared ghost',
      'shared-only': 'Shared only',
    }),
    'src/locales/de.json': value({
      'title': 'Geteilter Titel',
      'dead': 'Geteilt tot',
      'ghost': 'Geteilt Geist',
      'shared-only': 'Nur geteilt',
    }),
    'src/Global.vue': `<template>\n  <p>{{ $t('title') }}</p>\n  <p>{{ $t('dead') }}</p>\n</template>\n`,
    'src/Banner.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template>\n  <p>{{ t('title') }}</p>\n  <p>{{ t('title') }}</p>\n  <p>{{ t('ghost') }}</p>\n  <p>{{ t('shared-only') }}</p>\n</template>\n<i18n locale="en">{ "title": "Block title", "dead": "Block dead", "ghost": "Block ghost" }</i18n>\n<i18n locale="de">{ "title": "Block-Titel", "dead": "Block tot", "ghost": "Block Geist" }</i18n>\n`,
    'src/Footer.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template>\n  <p>{{ t('title') }}</p>\n</template>\n<i18n locale="en">{ "title": "Footer title", "dead": "Footer dead" }</i18n>\n<i18n locale="de">{ "title": "Footer-Titel", "dead": "Footer tot" }</i18n>\n`,
  }
}

async function openKeys(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Keys', exact: true }).click()
}

test('lists shared and block messages as separate rows and opens each detail', async ({ page }) => {
  const { root, dispose } = await project(layerProject())
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await openKeys(page)
    const titleRows = page.locator('[data-key="title"]')
    await expect(titleRows).toHaveCount(3)
    const banner = titleRows.filter({ hasText: 'src/Banner.vue' })
    const footer = titleRows.filter({ hasText: 'src/Footer.vue' })
    await expect(banner).toContainText('Block title')
    await expect(footer).toContainText('Footer title')
    await expect(titleRows.filter({ hasText: 'Shared title' })).not.toContainText('src/Banner.vue')
    await expect(titleRows.filter({ hasText: 'Shared title' })).not.toContainText('src/Footer.vue')

    await page.getByRole('button', { name: 'Source file', exact: true }).click()
    await page.getByRole('button', { name: 'src/Banner.vue', exact: true }).click()
    await expect(titleRows).toHaveCount(1)
    await expect(banner).toContainText('Block title')
    await expect(page.locator('[data-key="shared-only"]')).toBeVisible()
    await expect(page.locator('[data-key="dead"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Clear source file' }).click()
    await expect(titleRows).toHaveCount(3)
    await banner.locator('[data-locale="en"]').dblclick()
    await expect(page.getByLabel('Value of title in en')).toBeFocused()
    await expect(banner.getByRole('textbox')).toHaveValue('Block title')
    await page.keyboard.press('Escape')

    await banner.locator('[data-col="0"]').dblclick()
    await expect(page).toHaveURL(/\/keys\/title\?file=src%2FBanner\.vue$/)
    await expect(page.locator('body')).toContainText('src/Banner.vue')
    await expect(page.getByText('Block title').first()).toBeVisible()
    await expect(page.getByText('Shared title')).toHaveCount(0)

    await openKeys(page)
    await titleRows.filter({ hasText: 'Shared title' }).locator('[data-col="0"]').dblclick()
    await expect(page).toHaveURL(/\/keys\/title$/)
    await expect(page.getByText('Shared title').first()).toBeVisible()
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('shows other layers and layer usage counts on a key page', async ({ page }) => {
  const { root, dispose } = await project(layerProject())
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await openKeys(page)
    await page.locator('[data-key="title"]').filter({ hasText: 'src/Banner.vue' }).locator('[data-col="0"]').dblclick()
    await expect(page).toHaveURL(/\/keys\/title\?file=src%2FBanner\.vue$/)
    await expect(page.getByText('Usages (2/4)')).toBeVisible()
    await expect(page.getByText('Other layers (2)')).toBeVisible()
    await expect(page.locator('body')).toContainText('src/Footer.vue')
    await expect(page.locator('body')).toContainText('Shared')

    await openKeys(page)
    await page.locator('[data-key="title"]').filter({ hasText: 'Shared title' }).locator('[data-col="0"]').dblclick()
    await expect(page).toHaveURL(/\/keys\/title$/)
    await expect(page.getByText('Usages (1/4)')).toBeVisible()
    await expect(page.getByText('Other layers (3)')).toBeVisible()
    await expect(page.locator('body')).toContainText('src/Banner.vue')
    await expect(page.locator('body')).toContainText('src/Footer.vue')
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('labels usages by their layer and links to that message', async ({ page }) => {
  const { root, dispose } = await project(layerProject())
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: 'Usages', exact: true }).click()
    await page.getByRole('tab', { name: /^All/ }).click()
    const blockLinks = page.locator('a[href="#/keys/title?file=src%2FBanner.vue"]')
    await expect(blockLinks).toHaveCount(2)
    await expect(blockLinks.first().locator('..')).toContainText('src/Banner.vue')
    const sharedLink = page.locator('a[href="#/keys/title"]')
    await expect(sharedLink).toHaveCount(1)
    await expect(sharedLink.locator('..')).toContainText('Shared')
    const fallbackLink = page.locator('a[href="#/keys/shared-only"]')
    await expect(fallbackLink).toHaveCount(1)
    await expect(fallbackLink.locator('..')).toContainText('Shared')

    await blockLinks.first().click()
    await expect(page).toHaveURL(/\/keys\/title\?file=src%2FBanner\.vue$/)
    await expect(page.getByText('Block title').first()).toBeVisible()
    await page.getByRole('link', { name: 'Usages', exact: true }).click()
    await page.getByRole('tab', { name: /^All/ }).click()
    await page.locator('a[href="#/keys/title"]').click()
    await expect(page).toHaveURL(/\/keys\/title$/)
    await expect(page.getByText('Shared title').first()).toBeVisible()
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('lists unused messages by layer and deletes only the unused message', async ({ page }) => {
  const { root, dispose } = await project(layerProject())
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: 'Usages', exact: true }).click()
    await page.getByRole('tab', { name: /^Unused/ }).click()
    const bannerDead = page.locator('a[href="#/keys/dead?file=src%2FBanner.vue"]')
    const footerDead = page.locator('a[href="#/keys/dead?file=src%2FFooter.vue"]')
    const sharedGhost = page.locator('a[href="#/keys/ghost"]')
    await expect(bannerDead).toHaveCount(1)
    await expect(footerDead).toHaveCount(1)
    await expect(sharedGhost).toHaveCount(1)
    await expect(page.locator('a[href="#/keys/dead"]')).toHaveCount(0)
    await expect(bannerDead).toContainText('src/Banner.vue')
    await expect(footerDead).toContainText('src/Footer.vue')
    await expect(sharedGhost).toContainText('Shared')

    await page.getByRole('button', { name: 'Delete unused keys' }).click()
    await page.getByRole('button', { name: 'Delete 3 keys' }).click()
    await expect(page.getByRole('status')).toContainText('Deleted keys: 3. Changed files: 4.')
    const en = JSON.parse(await readFile(join(root, 'src/locales/en.json'), 'utf8')) as Record<string, string>
    const de = JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')) as Record<string, string>
    expect(en).toEqual({ 'title': 'Shared title', 'dead': 'Shared dead', 'shared-only': 'Shared only' })
    expect(de).toEqual({ 'title': 'Geteilter Titel', 'dead': 'Geteilt tot', 'shared-only': 'Nur geteilt' })
    const banner = await readFile(join(root, 'src/Banner.vue'), 'utf8')
    expect(banner).toContain('Block ghost')
    expect(banner).not.toContain('Block dead')
    const footer = await readFile(join(root, 'src/Footer.vue'), 'utf8')
    expect(footer).toContain('Footer title')
    expect(footer).not.toContain('Footer dead')
    await expect(page.locator('a[href="#/keys/dead?file=src%2FBanner.vue"]')).toHaveCount(0)
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('keeps reviews of one key and locale separate per layer', async ({ page }) => {
  const { root, dispose } = await project(layerProject())
  await runCli(root, [
    'review',
    'comment',
    'title',
    '--locale',
    'de',
    '--text',
    'Shared note',
    '--author',
    'Ada <ada@example.com>',
  ])
  await runCli(root, [
    'review',
    'comment',
    'title',
    '--locale',
    'de',
    '--text',
    'Block note',
    '--file',
    'src/Banner.vue',
    '--author',
    'Ada <ada@example.com>',
  ])
  await runCli(root, [
    'review',
    'comment',
    'title',
    '--locale',
    'de',
    '--text',
    'Footer note',
    '--file',
    'src/Footer.vue',
    '--author',
    'Ada <ada@example.com>',
  ])
  const { info, child } = await startUi(root)
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: /^Reviews/ }).click()
    const shared = page.locator('article').filter({
      has: page.locator('a[href="#/keys/title"]'),
    })
    const block = page.locator('article').filter({
      has: page.locator('a[href="#/keys/title?file=src%2FBanner.vue"]'),
    })
    const footer = page.locator('article').filter({
      has: page.locator('a[href="#/keys/title?file=src%2FFooter.vue"]'),
    })
    await expect(shared).toContainText('Geteilter Titel')
    await expect(block).toContainText('Block-Titel')
    await expect(footer).toContainText('Footer-Titel')
    await block.locator('a[href="#/keys/title?file=src%2FBanner.vue"]').click()
    await expect(page).toHaveURL(/\/keys\/title\?file=src%2FBanner\.vue$/)
    await expect(page.getByText('Block-Titel')).toBeVisible()
  }
  finally {
    child.kill()
    await dispose()
  }
})

test('reports a failed extraction, keeps the row and clears the banner on retry', async ({ page }) => {
  test.skip(process.platform === 'win32', 'chmod has no read-only folder on Windows')
  const { root, dispose } = await project({
    'x18n.config.json': JSON.stringify({
      presets: ['vue-i18n'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    }),
    'locales/en.json': '{}',
    'src/App.vue': '<template><p>First string</p></template>',
  })
  const { info, child } = await startUi(root)
  const locales = join(root, 'locales')
  const messages = join(locales, 'en.json')
  try {
    await page.goto(info.link!)
    await page.getByRole('link', { name: 'Extract', exact: true }).click()
    // The write happens in the RPC, so a read-only folder fails after the click and not on the page.
    await chmod(locales, 0o500)
    await chmod(messages, 0o400)
    await page.getByRole('button', { name: 'Extract this string', exact: true }).click()
    const alert = page.getByRole('alert')
    await expect(alert).toBeVisible()
    await expect(alert).toContainText('Not done')
    await expect(page.getByRole('textbox', { name: 'Key', exact: true })).toHaveCount(1)
    await expect(page.getByText('No hard-coded strings found.')).toHaveCount(0)

    await chmod(locales, 0o700)
    await chmod(messages, 0o600)
    await page.getByRole('button', { name: 'Extract this string', exact: true }).click()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect.poll(async () => JSON.parse(await readFile(messages, 'utf8')).firstString).toBe('First string')
  }
  finally {
    await chmod(locales, 0o700).catch(() => {})
    await chmod(messages, 0o600).catch(() => {})
    child.kill()
    await dispose()
  }
})
