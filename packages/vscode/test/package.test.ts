import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commands as serverCommands } from '@x18n/lsp'
import { expect, it } from 'vitest'
import { commands } from '../src/generated/meta'

const dist = fileURLToPath(new URL('../dist', import.meta.url))

/** The bundled LSP UI server reads devframe client assets from `dist/public`. */
it('ships the built UI SPA beside the server bundle', async () => {
  await expect(access(join(dist, 'public', 'index.html'))).resolves.toBeUndefined()
})

/** The language client registers `executeCommandProvider` commands itself, so the extension must not register them again. */
it('registers no command the language client already owns', async () => {
  const sources = await Promise.all(['commands.ts', 'reviews.ts'].map(file => readFile(fileURLToPath(new URL(`../src/${file}`, import.meta.url)), 'utf8')))
  const registered = sources.flatMap(source => [
    ...source.matchAll(/register\(commands\.(\w+)/g),
  ].map(match => match[1]!))
  const owned = new Set(Object.values(serverCommands))
  expect(registered.map(name => commands[name as keyof typeof commands]).filter(command => owned.has(command as never))).toEqual([])
})
