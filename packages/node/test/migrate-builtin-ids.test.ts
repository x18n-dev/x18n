import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadWorkspace, migrateBuiltinIds } from '../src'

const dirs: string[] = []

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'x18n-ids-test-'))
  dirs.push(dir)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  return dir
}

afterEach(() => {
  while (dirs.length)
    rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('migrateBuiltinIds', () => {
  it('rewrites legacy ids in JSON configs', async () => {
    const dir = project({
      'locales/en.json': '{"save":"Save"}\n',
      'x18n.config.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json', format: 'json' },
        ],
        formats: { json: 'json' },
        checks: { 'unused-key': 'error' },
      }, null, 2)}\n`,
    })
    const workspace = await loadWorkspace({ cwd: dir, cache: false })
    const result = await migrateBuiltinIds(workspace, dir)
    expect(result.changes).toEqual([
      {
        file: 'x18n.config.json',
        path: 'checks.unused-key',
        from: 'unused-key',
        to: 'x18n:unused-key',
      },
      {
        file: 'x18n.config.json',
        path: 'formats.json',
        from: 'json',
        to: 'x18n:json',
      },
      {
        file: 'x18n.config.json',
        path: 'resources[0].format',
        from: 'json',
        to: 'x18n:json',
      },
    ])
    expect(result.files).toHaveLength(1)
    expect(JSON.parse(result.files[0]!.content)).toEqual({
      resources: [
        { pattern: 'locales/{locale}.json', format: 'x18n:json' },
      ],
      formats: { json: 'x18n:json' },
      checks: { 'x18n:unused-key': 'error' },
    })
    expect(readFileSync(join(dir, 'x18n.config.json'), 'utf8')).toContain('"unused-key"')
  })

  it('rewrites YAML configs and keeps comments and formatting', async () => {
    const dir = project({
      'locales/en.yml': 'save: Save\n',
      'x18n.config.yml': `# keep this comment\nsourceLocale: en\nresources:\n  - pattern: 'locales/{locale}.yaml'\n    format: yaml\nchecks:\n  unused-key: error\n  x18n:empty-translation: warning\n`,
    })
    const workspace = await loadWorkspace({ cwd: dir, cache: false })
    const result = await migrateBuiltinIds(workspace, dir)
    expect(result.changes).toEqual([
      {
        file: 'x18n.config.yml',
        path: 'checks.unused-key',
        from: 'unused-key',
        to: 'x18n:unused-key',
      },
      {
        file: 'x18n.config.yml',
        path: 'resources[0].format',
        from: 'yaml',
        to: 'x18n:yaml',
      },
    ])
    const content = result.files[0]!.content
    expect(content).toContain('# keep this comment')
    expect(content).toContain('x18n:unused-key: error')
    expect(content).toContain('x18n:empty-translation: warning')
    expect(content).toContain('format: x18n:yaml')
    expect(content).not.toContain('  unused-key')
  })

  it('rewrites YAML translate ids and formats', async () => {
    const dir = project({
      'locales/en.yml': 'save: Save\n',
      'plugin.mjs': `export default { name: 'acme', translators: [{ id: 'x18n:ai', features: {}, translate: async () => ({ items: [] }) }] }\n`,
      'x18n.config.yml': `sourceLocale: en\nresources:\n  - pattern: 'locales/{locale}.yml'\nformats:\n  yaml: jsonc\ntranslate:\n  translators:\n    - ai\n  locales:\n    de:\n      - ai\nplugins:\n  - ./plugin.mjs\n`,
    })
    const workspace = await loadWorkspace({ cwd: dir, cache: false })
    const result = await migrateBuiltinIds(workspace, dir)
    expect(result.changes).toEqual([
      {
        file: 'x18n.config.yml',
        path: 'formats.yaml',
        from: 'jsonc',
        to: 'x18n:jsonc',
      },
      {
        file: 'x18n.config.yml',
        path: 'translate.translators[0]',
        from: 'ai',
        to: 'x18n:ai',
      },
      {
        file: 'x18n.config.yml',
        path: 'translate.locales.de[0]',
        from: 'ai',
        to: 'x18n:ai',
      },
    ])
    expect(result.files[0]!.content).toContain('yaml: x18n:jsonc')
    expect(result.files[0]!.content).toContain('    - x18n:ai')
  })

  it('migrates a custom --config file', async () => {
    const dir = project({
      'custom.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json', format: 'json' },
        ],
        checks: { 'unused-key': 'error' },
      }, null, 2)}\n`,
      'locales/en.json': '{"save":"Save"}\n',
    })
    const workspace = await loadWorkspace({ cwd: dir, configFile: 'custom.json', cache: false })
    const result = await migrateBuiltinIds(workspace, dir)
    expect(result.files.map(file => file.path)).toEqual(['custom.json'])
    expect(JSON.parse(result.files[0]!.content).checks).toEqual({ 'x18n:unused-key': 'error' })
  })

  it('reports legacy ids blocked by an exact plugin id in another project', async () => {
    const files = {
      'a/locales/en.json': '{"save":"Save"}\n',
      'a/x18n.config.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
      })}\n`,
      'b/locales/en.json': '{"save":"Save"}\n',
      'b/plugin.mjs': `export default { name: 'acme', checks: [{ id: 'missing-key', defaultSeverity: 'off', run: () => [] }] }\n`,
      'b/x18n.config.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: ['./plugin.mjs'],
      })}\n`,
    }
    for (const [name, config] of [
      ['x18n.config.json', `${JSON.stringify({
        projects: ['a', 'b'],
        checks: { 'missing-key': 'error' },
      }, null, 2)}\n`],
      ['x18n.config.yml', `projects:\n  - a\n  - b\nchecks:\n  missing-key: error\n`],
      ['x18n.config.ts', `export default { projects: ['a', 'b'], checks: { 'missing-key': 'error' } }\n`],
    ] as const) {
      const dir = project({ ...files, [name]: config })
      const workspace = await loadWorkspace({ cwd: dir, cache: false })
      const result = await migrateBuiltinIds(workspace, dir)
      expect(result.files).toEqual([])
      expect(result.changes).toEqual([])
      expect(result.notes).toEqual([
        `${name}: kept checks.missing-key (missing-key) because another project defines the exact plugin id.`,
      ])
    }
  })

  it('reports TS configs without rewriting them', async () => {
    const dir = project({
      'locales/en.json': '{"save":"Save"}\n',
      'x18n.config.ts': `export default {\n  resources: [{ pattern: 'locales/{locale}.json', format: 'json' }],\n  checks: { 'unused-key': 'error' },\n}\n`,
    })
    const workspace = await loadWorkspace({ cwd: dir, cache: false })
    const result = await migrateBuiltinIds(workspace, dir)
    expect(result.files).toEqual([])
    expect(result.changes).toEqual([
      {
        file: 'x18n.config.ts',
        path: 'checks.unused-key',
        from: 'unused-key',
        to: 'x18n:unused-key',
      },
      {
        file: 'x18n.config.ts',
        path: 'resources[0].format',
        from: 'json',
        to: 'x18n:json',
      },
    ])
    expect(result.notes).toEqual(['x18n.config.ts is a TypeScript or JavaScript config; update these ids manually.'])
    expect(readFileSync(join(dir, 'x18n.config.ts'), 'utf8')).toContain('\'unused-key\'')
  })
})
