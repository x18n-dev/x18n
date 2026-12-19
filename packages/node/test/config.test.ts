import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { importModule, loadConfigFile } from '../src/config'

const execFileAsync = promisify(execFile)
const nodeEntry = new URL('../dist/index.mjs', import.meta.url).href

/** Runs a script against the built Node host, because Vitest handles dynamic imports itself. */
async function runInNode<T>(body: string): Promise<T> {
  const script = `import { createPluginLoader, loadConfigFile } from ${JSON.stringify(nodeEntry)};\n${body}`
  const { stdout } = await execFileAsync(process.execPath, [
    '--input-type=module',
    '-e',
    script,
  ])
  return JSON.parse(stdout) as T
}

/** Loads a config through the built Node host, because Vitest handles dynamic imports itself. */
async function loadConfigFileInNode(file: string): Promise<unknown> {
  return runInNode(`console.log(JSON.stringify(await loadConfigFile(${JSON.stringify(file)})))`)
}

const dirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'x18n-config-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length)
    rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('config loading', () => {
  it('loads native ESM and TS configs and picks up edits on reload', async () => {
    const dir = makeTempDir()
    const mjsFile = join(dir, 'x18n.config.mjs')
    writeFileSync(mjsFile, 'export default { sourceLocale: "en" }\n')
    expect(await loadConfigFile(mjsFile)).toEqual({ sourceLocale: 'en' })

    writeFileSync(mjsFile, 'export default { sourceLocale: "de" }\n')
    expect(await loadConfigFile(mjsFile)).toEqual({ sourceLocale: 'de' })

    const tsFile = join(dir, 'x18n.config.ts')
    writeFileSync(tsFile, 'const locale: string = "fr"\nexport default { sourceLocale: locale }\n')
    expect(await loadConfigFile(tsFile)).toEqual({ sourceLocale: 'fr' })

    writeFileSync(tsFile, 'const locale: string = "ja"\nexport default { sourceLocale: locale }\n')
    expect(await loadConfigFile(tsFile)).toEqual({ sourceLocale: 'ja' })
  })

  it('falls back to jiti for x18n package aliases and non-strippable TS syntax', async () => {
    const dir = makeTempDir()
    const aliasFile = join(dir, 'alias.config.ts')
    writeFileSync(aliasFile, 'import { defineConfig } from "@x18n/core"\nexport default defineConfig({ sourceLocale: "es" })\n')
    expect(await loadConfigFile(aliasFile)).toEqual({ sourceLocale: 'es' })

    const enumFile = join(dir, 'enum.config.ts')
    writeFileSync(enumFile, 'enum Lang { En = "en" }\nexport default { sourceLocale: Lang.En }\n')
    expect(await loadConfigFile(enumFile)).toEqual({ sourceLocale: 'en' })
  })

  function writeConfig(dir: string, name: string, source: string): string {
    const file = join(dir, name)
    writeFileSync(file, source)
    return file
  }

  const normalizePath = (path: string): string => path.replaceAll('\\', '/')

  it('reloads a CommonJS config after its file changes', async () => {
    const dir = makeTempDir()
    const file = writeConfig(dir, 'x18n.config.ts', 'module.exports = { sourceLocale: "en" }\n')
    const result = await runInNode<unknown[]>(`
      import { writeFileSync } from 'node:fs'
      const first = await loadConfigFile(${JSON.stringify(file)})
      writeFileSync(${JSON.stringify(file)}, 'module.exports = { sourceLocale: "de" }\\n')
      const second = await loadConfigFile(${JSON.stringify(file)})
      console.log(JSON.stringify([first, second]))
    `)
    expect(result).toEqual([
      { sourceLocale: 'en' },
      { sourceLocale: 'de' },
    ])
  })

  it('reloads a changed relative helper of an ESM config', async () => {
    const dir = makeTempDir()
    const helper = join(dir, 'locale.ts')
    writeFileSync(helper, 'export const locale = "en"\n')
    const file = writeConfig(dir, 'x18n.config.ts', 'import { locale } from "./locale.ts"\nexport default { sourceLocale: locale }\n')
    const result = await runInNode<unknown[]>(`
      import { writeFileSync } from 'node:fs'
      const first = await loadConfigFile(${JSON.stringify(file)})
      writeFileSync(${JSON.stringify(helper)}, 'export const locale = "de"\\n')
      const second = await loadConfigFile(${JSON.stringify(file)})
      console.log(JSON.stringify([first, second]))
    `)
    expect(result).toEqual([
      { sourceLocale: 'en' },
      { sourceLocale: 'de' },
    ])
  })

  it('runs a config that throws a runtime SyntaxError once and surfaces the error', async () => {
    const dir = makeTempDir()
    const file = writeConfig(dir, 'throws.config.mjs', 'globalThis.__x18nConfigRuns = (globalThis.__x18nConfigRuns ?? 0) + 1\nthrow new SyntaxError("runtime boom")\n')
    const result = await runInNode<{ message: string, runs: number }>(`
      try {
        await loadConfigFile(${JSON.stringify(file)})
      }
      catch (error) {
        console.log(JSON.stringify({ message: error.message, runs: globalThis.__x18nConfigRuns }))
      }
    `)
    expect(result.runs).toBe(1)
    expect(result.message).toContain('runtime boom')
  })

  it('falls back to jiti for CJS globals in a plugin factory', async () => {
    const dir = makeTempDir()
    writeConfig(dir, 'plugin.ts', 'export default () => ({ name: __dirname })\n')
    const result = await runInNode<{ name: string }>(`
      const loadPlugin = createPluginLoader(${JSON.stringify(dir)})
      console.log(JSON.stringify(await loadPlugin('./plugin.ts', undefined)))
    `)
    expect(result).toEqual({
      name: normalizePath(dir),
    })
  })

  it('falls back to jiti for __dirname in a config module', async () => {
    const dir = makeTempDir()
    const file = writeConfig(dir, 'dirname.config.ts', 'export default { sourceLocale: "en", name: __dirname }\n')
    expect(await loadConfigFileInNode(file)).toEqual({
      sourceLocale: 'en',
      name: normalizePath(dir),
    })
  })

  it('falls back to jiti for __filename in a config module', async () => {
    const dir = makeTempDir()
    const file = writeConfig(dir, 'filename.config.ts', 'export default { sourceLocale: "en", name: __filename }\n')
    expect(await loadConfigFileInNode(file)).toEqual({
      sourceLocale: 'en',
      name: normalizePath(file),
    })
  })

  it('falls back to jiti for require() in a config module', async () => {
    const dir = makeTempDir()
    const file = writeConfig(dir, 'require.config.ts', 'const path = require("node:path")\nexport default { sourceLocale: "en", name: path.basename("/a/b") }\n')
    expect(await loadConfigFileInNode(file)).toEqual({ sourceLocale: 'en', name: 'b' })
  })

  it('falls back to jiti for CJS globals in a config factory', async () => {
    const dir = makeTempDir()
    const file = writeConfig(dir, 'factory.config.ts', 'export default () => ({ sourceLocale: "en", name: __dirname })\n')
    expect(await loadConfigFileInNode(file)).toEqual({
      sourceLocale: 'en',
      name: normalizePath(dir),
    })
  })

  it('falls back to jiti for a directory import in a config', async () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, 'directory'))
    writeFileSync(join(dir, 'directory/index.mjs'), 'export default { sourceLocale: "fr" }\n')
    const file = writeConfig(dir, 'directory.config.ts', 'import config from "./directory"\nexport default config\n')
    expect(await loadConfigFileInNode(file)).toEqual({ sourceLocale: 'fr' })
  })

  it('does not swallow runtime errors from a natively loaded module', async () => {
    const dir = makeTempDir()
    const file = join(dir, 'throws.mjs')
    writeFileSync(file, 'throw new Error("config boom")\n')
    await expect(importModule(file)).rejects.toThrow('config boom')
  })
})
