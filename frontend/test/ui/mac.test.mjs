// The Mac side of the frontend, driven by telling the page it is on a Mac.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness, calls, nextSave, sleep, caretAfter } from './helper.mjs'

const t = harness()
const mac = () => { window.__platform = 'MacIntel' }
const doc = { path: '/Users/a/Notes/note.md', name: 'note.md', dir: '/Users/a/Notes' }
const open = (text, extra = {}, setup = mac) => t.open(text, { ...doc, ...extra }, undefined, setup)

test('shortcuts are labelled with Mac symbols, and Windows keeps Ctrl', async () => {
  const page = await open('text\n')
  const title = (name) => page.locator(`.note-toolbar [data-md="${name}"]`).getAttribute('title')
  assert.equal(await title('bold'), 'Bold (⌘B)')
  assert.equal(await title('strike'), 'Strikethrough (⌘⇧X)')
  assert.equal(await title('task'), 'To-do list (⌃⇧4)')
  assert.equal(await page.locator('#sidebar-toggle').getAttribute('title'), 'Folder sidebar (⌘⇧E)')
  await page.locator('#more').click()
  assert.match(await page.locator('#more-menu').innerText(), /⌘O[\s\S]*⌘⇧S[\s\S]*⌘F/)
  const windows = await t.open('text\n')
  assert.equal(await windows.locator('.note-toolbar [data-md="task"]').getAttribute('title'), 'To-do list (Ctrl+Shift+4)')
})

test('Cmd saves; Control+Shift+number turns the block into a list', async () => {
  const page = await open('one\n')
  await caretAfter(page, 'one')
  await page.keyboard.press('Control+Shift+Digit4')
  await page.keyboard.press('Meta+s')
  assert.equal(await nextSave(page), '- [ ] one\n')
  await page.keyboard.press('Control+Shift+Digit5')
  await page.keyboard.press('Meta+s')
  assert.equal(await nextSave(page, 2), '- one\n')
})

test('Control with a letter is left to text editing', async () => {
  const page = await open('one\n')
  await caretAfter(page, 'one')
  await page.keyboard.press('Control+o')
  await page.keyboard.press('Control+w')
  await sleep(100)
  assert.equal((await calls(page, 'PickFile')).length, 0)
  assert.equal((await calls(page, 'ConfirmClose')).length, 0)
})

test('a menu item and its key do the thing once', async () => {
  const page = await open('one\n')
  await page.keyboard.press('Meta+o')
  await page.evaluate(() => window.__mock.emit('menu', 'open'))
  assert.equal((await calls(page, 'PickFile')).length, 1)
  await sleep(600)
  await page.evaluate(() => window.__mock.emit('menu', 'open'))
  assert.equal((await calls(page, 'PickFile')).length, 2)
})

test('the folder sidebar works with / paths', async () => {
  const page = await t.open('# Bread\n', { path: '/Users/a/Notes/Recipes/bread.md', name: 'bread.md', dir: '/Users/a/Notes/Recipes' }, undefined, () => {
    window.__platform = 'MacIntel'
    window.__mockFiles = { '/Users/a/Notes/ideas.md': '# Ideas\n', '/Users/a/Notes/Recipes/bread.md': '# Bread\n' }
    window.__mockPrefs = { sidebarOpen: true, sidebarRoot: '/Users/a/Notes' }
  })
  await page.locator('[role="treeitem"][aria-selected="true"]', { hasText: 'bread.md' }).waitFor()
  await page.locator('#side-up').click()
  await page.locator('#side-name', { hasText: /^a$/ }).waitFor()
  await page.locator('[role="treeitem"]', { hasText: 'ideas.md' }).click({ modifiers: ['Meta'] })
  assert.deepEqual((await calls(page, 'OpenWindow')).map((c) => c[1]), ['/Users/a/Notes/ideas.md'])
})

test('a file sent while the first answer is on its way stays on screen', async () => {
  const page = await t.open('', { path: '', name: 'Untitled', dir: '' }, undefined, () => {
    window.__platform = 'MacIntel'
    // the event lands before GetInitial resolves
    let mock
    Object.defineProperty(window, '__mock', {
      get: () => mock,
      set: (m) => {
        mock = m
        const first = m.api.GetInitial
        m.api.GetInitial = async () => {
          const blank = await first()
          m.files['/n/sent.md'] = 'sent by the system\n'
          m.emit('doc:open', '/n/sent.md')
          return blank
        }
      },
    })
  })
  await page.locator('.note-rich', { hasText: 'sent by the system' }).waitFor()
  assert.equal(await page.locator('.tab').count(), 1)
  assert.equal(await page.title(), 'sent.md - Meadow')
})
