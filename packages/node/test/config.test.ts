import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { importModule, loadConfigFile } from '../src/config'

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

  it('does not swallow runtime errors from a natively loaded module', async () => {
    const dir = makeTempDir()
    const file = join(dir, 'throws.mjs')
    writeFileSync(file, 'throw new Error("config boom")\n')
    await expect(importModule(file)).rejects.toThrow('config boom')
  })
})
