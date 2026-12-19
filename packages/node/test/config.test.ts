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

/** Loads a config through the built Node host, because Vitest handles dynamic imports itself. */
async function loadConfigFileInNode(file: string): Promise<unknown> {
  const script = `import { loadConfigFile } from ${JSON.stringify(nodeEntry)}; console.log(JSON.stringify(await loadConfigFile(${JSON.stringify(file)})))`
  const { stdout } = await execFileAsync(process.execPath, [
    '--input-type=module',
    '-e',
    script,
  ])
  return JSON.parse(stdout) as unknown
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
