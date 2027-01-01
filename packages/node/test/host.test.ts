import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNodeHost, loadWorkspace } from '../src'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'x18n-node-'))
  await mkdir(join(root, '.git'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function write(files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

describe('createNodeHost', () => {
  it('writes into missing directories, reads back and deletes', async () => {
    const host = createNodeHost(root)
    await host.writeFile('locales/de/common.json', '{}\n')
    expect(await readFile(join(root, 'locales/de/common.json'), 'utf8')).toBe('{}\n')
    expect(await host.readFile('locales/de/common.json')).toBe('{}\n')
    await host.deleteFile('locales/de/common.json')
    expect(await host.readFile('locales/de/common.json')).toBeUndefined()
  })

  it('globs with gitignore, including nested ignore files', async () => {
    await write({
      '.gitignore': 'ignored/\n',
      'src/a.ts': '',
      'ignored/b.ts': '',
      'src/gen/.gitignore': '*.ts\n',
      'src/gen/c.ts': '',
    })
    const host = createNodeHost(root)
    expect(await host.glob(['**/*.ts'], { gitignore: true })).toEqual(['src/a.ts'])
    expect(await host.glob(['**/*.ts'])).toEqual(['ignored/b.ts', 'src/a.ts', 'src/gen/c.ts'])
    await writeFile(join(root, '.gitignore'), 'ignored/\nsrc/\n')
    host.invalidateTree?.()
    expect(await host.glob(['**/*.ts'], { gitignore: true })).toEqual([])
  })

  it('answers isIgnored for a literal path, including glob characters', async () => {
    await write({
      '.gitignore': 'ignored/\npages/\\[id\\].vue\n',
      'src/a.ts': '',
      'ignored/b.ts': '',
      'pages/[id].vue': '',
      'pages/i.vue': '',
    })
    const host = createNodeHost(root)
    expect(await host.isIgnored?.('src/a.ts')).toBe(false)
    expect(await host.isIgnored?.('ignored/b.ts')).toBe(true)
    expect(await host.isIgnored?.('pages/[id].vue')).toBe(true)
    expect(await host.isIgnored?.('pages/i.vue')).toBe(false)
    await writeFile(join(root, '.gitignore'), 'ignored/\n')
    host.invalidateTree?.()
    expect(await host.isIgnored?.('pages/[id].vue')).toBe(false)
  })

  it('persists the cache across hosts', async () => {
    const host = createNodeHost(root)
    await host.cache!.set('k', 'v')
    await host.flush()
    expect(await createNodeHost(root).cache!.get('k')).toBe('v')
  })

  it('keeps entries the session never read', async () => {
    const seed = createNodeHost(root)
    await seed.cache!.set('scan', 'old')
    await seed.cache!.set('translation', 'Speichern')
    await seed.flush()

    const host = createNodeHost(root)
    expect(await host.cache!.get('scan')).toBe('old')
    await host.cache!.set('scan', 'new')
    await host.flush()

    const next = createNodeHost(root)
    expect(await next.cache!.get('scan')).toBe('new')
    expect(await next.cache!.get('translation')).toBe('Speichern')
  })

  it('prunes only the namespace a run rebuilt', async () => {
    const seed = createNodeHost(root)
    await seed.cache!.set('scan:stale', 'old')
    await seed.cache!.set('scan:fresh', 'old')
    await seed.cache!.set('translate:a', 'Speichern')
    await seed.flush()

    const host = createNodeHost(root)
    expect(await host.cache!.get('scan:fresh')).toBe('old')
    await host.cache!.set('scan:fresh', 'new')
    await host.cache!.prune!('scan:')
    await host.flush()

    const next = createNodeHost(root)
    expect(await next.cache!.get('scan:fresh')).toBe('new')
    expect(await next.cache!.get('scan:stale')).toBeUndefined()
    expect(await next.cache!.get('translate:a')).toBe('Speichern')
  })

  it('spends a prune on the flush that applies it', async () => {
    const seed = createNodeHost(root)
    await seed.cache!.set('scan:old', 'old')
    await seed.flush()

    const first = createNodeHost(root)
    await first.cache!.prune!('scan:')
    await first.flush()

    // Another command writes a scan entry while the first process is still running.
    const second = createNodeHost(root)
    await second.cache!.set('scan:other', 'new')
    await second.flush()

    await first.cache!.set('translate:a', 'Speichern')
    await first.flush()

    const next = createNodeHost(root)
    expect(await next.cache!.get('scan:old')).toBeUndefined()
    expect(await next.cache!.get('scan:other')).toBe('new')
    expect(await next.cache!.get('translate:a')).toBe('Speichern')
  })

  it('preserves set and prune calls that arrive while flush is writing to disk', async () => {
    const seed = createNodeHost(root)
    await seed.cache!.set('scan:stale', 'old')
    await seed.flush()

    const host = createNodeHost(root)
    await host.cache!.set('k1', 'v1')
    // Start flush, then immediately enqueue another set and a prune while mkdir/writeFile are awaiting.
    const flushing = host.flush()
    await host.cache!.set('k2', 'v2')
    await host.cache!.prune!('scan:')
    await flushing
    await host.flush()

    const next = createNodeHost(root)
    expect(await next.cache!.get('k1')).toBe('v1')
    expect(await next.cache!.get('k2')).toBe('v2')
    expect(await next.cache!.get('scan:stale')).toBeUndefined()
  })

  it('skips rewriting the disk cache when prune finds no stale entries and nothing changed', async () => {
    const cacheDir = join(root, '.cache')
    const seed = createNodeHost(root, { cacheDir })
    await seed.cache!.set('scan:a', '1')
    await seed.cache!.set('scan:b', '2')
    await seed.flush()

    const [bucket] = await readdir(cacheDir)
    const cacheFile = join(cacheDir, bucket!, 'cache.v3')
    const past = new Date(Date.now() - 10_000)
    await utimes(cacheFile, past, past)
    const before = (await stat(cacheFile)).mtimeMs

    const warm = createNodeHost(root, { cacheDir })
    expect(await warm.cache!.get('scan:a')).toBe('1')
    expect(await warm.cache!.get('scan:b')).toBe('2')
    await warm.cache!.set('scan:a', '1')
    await warm.cache!.prune!('scan:')
    await warm.flush()

    const after = (await stat(cacheFile)).mtimeMs
    expect(after).toBe(before)
  })

  it('re-reads the cache when another process rewrites it inside the stat window', async () => {
    const cacheDir = join(root, '.cache')
    const seed = createNodeHost(root, { cacheDir })
    await seed.cache!.set('scan:a', 'old')
    await seed.flush()

    const [bucket] = await readdir(cacheDir)
    const cacheFile = join(cacheDir, bucket!, 'cache.v3')
    const base = new Date(Date.now() - 10_000)
    await utimes(cacheFile, base, base)
    const sizeBefore = (await stat(cacheFile)).size

    vi.useFakeTimers()
    try {
      // The cache is loaded while its mtime is still inside the safety window.
      vi.setSystemTime(base.getTime() + 400)
      const host = createNodeHost(root, { cacheDir })
      expect(await host.cache!.get('scan:a')).toBe('old')

      // Another process rewrites the same entry with a same-size value, and coarse mtime resolution
      // leaves the stat unchanged.
      const other = createNodeHost(root, { cacheDir })
      expect(await other.cache!.get('scan:a')).toBe('old')
      await other.cache!.set('scan:a', 'new')
      await other.flush()
      expect((await stat(cacheFile)).size).toBe(sizeBefore)
      await utimes(cacheFile, base, base)

      // After the window has passed, the first host flushes its own entry and must merge the disk copy.
      vi.setSystemTime(base.getTime() + 1500)
      await host.cache!.set('translate:a', 'Speichern')
      await host.flush()
    }
    finally {
      vi.useRealTimers()
    }

    const next = createNodeHost(root, { cacheDir })
    expect(await next.cache!.get('scan:a')).toBe('new')
    expect(await next.cache!.get('translate:a')).toBe('Speichern')
  })

  it('ignores a corrupt cache file and rebuilds it on flush', async () => {
    const cacheDir = join(root, '.cache')
    const seed = createNodeHost(root, { cacheDir })
    await seed.cache!.set('scan:a', '1')
    await seed.flush()

    const [bucket] = await readdir(cacheDir)
    const cacheFile = join(cacheDir, bucket!, 'cache.v3')
    await writeFile(cacheFile, 'not a valid v8 payload')

    const host = createNodeHost(root, { cacheDir })
    expect(await host.cache!.get('scan:a')).toBeUndefined()
    await host.cache!.set('scan:a', 'rebuilt')
    await host.flush()

    expect(await createNodeHost(root, { cacheDir }).cache!.get('scan:a')).toBe('rebuilt')
  })

  it('reads the review identity from git config', async () => {
    await rm(join(root, '.git'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['config', 'user.name', 'Ada'], { cwd: root })
    execFileSync('git', ['config', 'user.email', 'ada@example.com'], { cwd: root })
    expect(await createNodeHost(root).identity!()).toEqual({ name: 'Ada', email: 'ada@example.com' })
  })

  it('reports file events when watching', async () => {
    const host = createNodeHost(root)
    const events: string[] = []
    const watcher = host.watch!(['**/*'], list => events.push(...list.map(e => `${e.type}:${e.path}`)))
    await new Promise(resolve => setTimeout(resolve, 200))
    await write({ 'a.json': '{}' })
    await expect.poll(() => events, { timeout: 3000 }).toContain('create:a.json')
    watcher.dispose()
  })

  it('drops the gitignore cache when a watched file changes', async () => {
    await write({
      '.gitignore': 'ignored/\n',
      'src/a.ts': '',
      'ignored/b.ts': '',
    })
    const host = createNodeHost(root)
    expect(await host.glob(['**/*.ts'], { gitignore: true })).toEqual(['src/a.ts'])
    const events: string[] = []
    const watcher = host.watch!(['**/*'], list => events.push(...list.map(e => `${e.type}:${e.path}`)))
    await new Promise(resolve => setTimeout(resolve, 200))
    await writeFile(join(root, '.gitignore'), 'ignored/\nsrc/\n')
    await expect.poll(() => events, { timeout: 3000 }).toContain('change:.gitignore')
    expect(await host.glob(['**/*.ts'], { gitignore: true })).toEqual([])
    watcher.dispose()
  })
})

describe('loadWorkspace', () => {
  const locales = { 'locales/en.json': '{"a":"A"}', 'locales/de.json': '{}' }

  it.each([
    ['x18n.config.ts', 'export default { sourceLocale: \'de\' }'],
    ['x18n.config.mjs', 'export default { sourceLocale: \'de\' }'],
    ['x18n.config.yml', 'sourceLocale: de\n'],
    ['x18n.config.json', '{ "sourceLocale": "de" }'],
  ])('loads %s', async (file, content) => {
    await write({ ...locales, [file]: content })
    const workspace = await loadWorkspace({
      cwd: join(root, 'locales'),
      cache: false,
    })
    expect(workspace.configFile).toBe(join(root, file))
    expect(workspace.projects[0]!.project.sourceLocale).toBe('de')
  })

  it('keeps translated answers while a scan rewrites the cache', async () => {
    const seed = createNodeHost(root)
    await seed.cache!.set('translate:seed', 'Speichern')
    await seed.cache!.set('scan:stale', 'old')
    await seed.flush()

    await write({
      'x18n.config.json': '{ "sourceLocale": "en" }',
      'locales/en.json': '{"a":"A"}',
      'src/a.ts': 't(\'a\')',
    })
    const [loaded] = (await loadWorkspace({ cwd: root })).projects
    await loaded!.host.flush()

    const next = createNodeHost(root)
    expect(await next.cache!.get('translate:seed')).toBe('Speichern')
    expect(await next.cache!.get('scan:stale')).toBeUndefined()
  })

  it('resolves preset factories in a TS config without a project install', async () => {
    await write({
      ...locales,
      'x18n.config.ts': [
        'import { i18next } from \'@x18n/builtins/presets/i18next\'',
        'import { reactI18next } from \'@x18n/builtins/presets/react-i18next\'',
        'import { defineConfig } from \'@x18n/core\'',
        'export default defineConfig({ presets: [i18next(), reactI18next()] })',
      ].join('\n'),
    })
    const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
    expect(loaded!.project.explain().presets.map(p => [p.name, p.reason])).toEqual([
      ['i18next', 'listed'],
      ['react-i18next', 'listed'],
    ])
  })

  it('reports invalid YAML config keys', async () => {
    await write({ 'x18n.config.yml': 'sourceLocal: de\n' })
    await expect(loadWorkspace({ cwd: root, cache: false })).rejects.toMatchObject({ code: 'X18N0001' })
  })

  it('runs without a config file on detection', async () => {
    await write({ ...locales, 'package.json': '{"dependencies":{"vue-i18n":"9"}}' })
    const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
    expect(loaded!.project.keys()).toEqual(['a'])
    expect(loaded!.project.explain().presets.find(p => p.name === 'vue-i18n')?.reason).toBe('detected')
  })

  it('loads monorepo projects that inherit the root config', async () => {
    await write({
      'x18n.config.json': '{ "projects": ["apps/*"], "sourceLocale": "de" }',
      'apps/web/locales/de.json': '{"a":"A"}',
      'apps/docs/locales/de.json': '{"b":"B"}',
      'apps/docs/x18n.config.json': '{ "name": "documentation" }',
    })
    const workspace = await loadWorkspace({ cwd: root, cache: false })
    expect(workspace.projects.map(p => [
      p.name,
      p.project.sourceLocale,
      p.project.keys(),
    ])).toEqual([
      [
        'documentation',
        'de',
        ['b'],
      ],
      [
        'apps/web',
        'de',
        ['a'],
      ],
    ])
    const only = await loadWorkspace({ cwd: root, cache: false, project: 'apps/web' })
    expect(only.projects.map(p => p.name)).toEqual(['apps/web'])
  })

  it('does not expand a literal projects path into nested directories', async () => {
    await write({
      'x18n.config.json': '{ "projects": ["apps/web"], "sourceLocale": "en" }',
      'apps/web/locales/en.json': '{"a":"A"}',
      'apps/web/locales/de.json': '{"a":"A"}',
      'apps/web/src/a/b/x.ts': 'export const x = t("a")',
      'apps/web/src/c/y.ts': '',
      'apps/docs/locales/en.json': '{"b":"B"}',
    })
    const workspace = await loadWorkspace({ cwd: root, cache: false })
    expect(workspace.projects.map(p => p.name)).toEqual(['apps/web'])
    expect(workspace.projects[0]!.project.keys()).toEqual(['a'])
  })

  it('scans git-ignored source files with `usage.gitignore: false`', async () => {
    await write({
      ...locales,
      '.gitignore': 'sources/\n',
      'sources/app/page.ts': 'export const x = t("a")',
    })
    const usages = async (gitignore?: boolean): Promise<string[]> => {
      await write({
        'x18n.config.json': JSON.stringify({
          usage: {
            calls: [
              { callee: 't' },
            ],
            gitignore,
          },
        }),
      })
      const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
      return loaded!.project.usages().map(u => `${u.usage.path}:${u.usage.key}`)
    }
    expect(await usages()).toEqual([])
    expect(await usages(false)).toEqual(['sources/app/page.ts:a'])
  })

  it('keeps usages in a source path that contains glob characters', async () => {
    await write({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'locales/en.json': `${JSON.stringify({ hello: 'Hello', onlyHere: 'Only' }, null, 2)}\n`,
      'pages/[id].vue': `<template>{{ $t('hello') }} {{ $t('onlyHere') }}</template>\n`,
    })
    const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
    const project = loaded!.project
    expect(project.usages({ path: 'pages/[id].vue' }).map(item => item.usage.key).sort()).toEqual(['hello', 'onlyHere'])
    await writeFile(join(root, 'pages/[id].vue'), `<template>{{ $t('hello') }} {{ $t('onlyHere') }} {{ $t('hello') }}</template>\n`)
    await project.update([
      { type: 'change', path: 'pages/[id].vue' },
    ])
    expect(project.usages({ path: 'pages/[id].vue' }).map(item => item.usage.key).sort()).toEqual([
      'hello',
      'hello',
      'onlyHere',
    ])
  })

  it('loads each config below a root without one as its own project', async () => {
    await write({
      'apps/web/x18n.config.json': '{ "sourceLocale": "de" }',
      'apps/web/locales/de.json': '{"a":"A"}',
      'apps/shop/x18n.config.json': '{ "projects": ["packages/*"], "sourceLocale": "fr" }',
      'apps/shop/packages/cart/x18n.config.json': '{ "name": "cart" }',
      'apps/shop/packages/cart/locales/fr.json': '{"b":"B"}',
      'node_modules/lib/x18n.config.json': '{}',
    })
    const workspace = await loadWorkspace({ cwd: root, cache: false })
    expect(workspace.root).toBe(root)
    expect(workspace.projects.map(p => [
      p.name,
      p.project.sourceLocale,
      p.project.keys(),
    ])).toEqual([
      [
        'cart',
        'fr',
        ['b'],
      ],
      [
        'apps/web',
        'de',
        ['a'],
      ],
    ])
  })

  it('loads YAML plugins referenced from the config', async () => {
    await write({
      ...locales,
      'x18n.config.json': '{ "plugins": ["./acme.x18n-plugin.yml"] }',
      'acme.x18n-plugin.yml': 'name: acme\nconfig:\n  sourceLocale: de\n',
    })
    const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
    expect(loaded!.project.sourceLocale).toBe('de')
  })

  it('lets a YAML plugin name a preset typegen target', async () => {
    await write({
      'locales/en.json': '{"app":{"title":"Hello"}}',
      'package.json': '{"dependencies":{"vue-i18n":"11"}}',
      'tsconfig.json': '{}',
      'x18n.config.json': JSON.stringify({
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: ['./acme.x18n-plugin.yml'],
        typegen: true,
      }),
      'acme.x18n-plugin.yml': 'name: acme\ntypegen: vue-i18n\n',
    })
    const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
    expect(loaded!.project.typegen()?.content).toContain('interface DefineLocaleMessage')
  })

  it('detects presets from the workspace packages of a monorepo', async () => {
    await write({
      'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
      'packages/app/package.json': '{"dependencies":{"vue-i18n":"11"}}',
      'packages/app/locales/en.json': '{"a":"A"}',
      'packages/app/src/App.vue': '<template>{{ $t(\'a\') }}</template>',
    })
    const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
    expect(loaded!.project.explain().presets.find(p => p.name === 'vue-i18n')?.reason).toBe('detected')
    expect(loaded!.project.analyze().unused).toEqual([])
  })

  it('falls back to i18n-ally settings without a config', async () => {
    await write({
      '.vscode/settings.json': '{\n  // comments are fine\n  "i18n-ally.localesPaths": ["lang"],\n  "i18n-ally.sourceLanguage": "de",\n  "i18n-ally.keysInUse": ["runtime.*"],\n  "i18n-ally.enabledFrameworks": ["vue"],\n}\n',
      'lang/de.json': '{"a":"A","runtime":{"x":"X"}}',
      'lang/index.ts': 'export {}',
      'src/a.ts': 't(\'a\')',
    })
    const workspace = await loadWorkspace({
      cwd: join(root, 'src'),
      cache: false,
    })
    const project = workspace.projects[0]!.project
    expect(workspace.configFile).toBeUndefined()
    expect(workspace.projects[0]!.configFile).toBe(join(root, '.vscode/settings.json'))
    expect(project.sourceLocale).toBe('de')
    expect(project.locales).toEqual(['de'])
    expect(project.analyze().unused).toEqual([])
  })

  it('guesses locale files when the i18n-ally paths are stale, and prefers a config file', async () => {
    await write({
      '.vscode/settings.json': '{ "i18n-ally.localesPaths": ["app/i18n"] }',
      'packages/app/src/i18n/locales/en.json': '{"a":"A"}',
    })
    expect((await loadWorkspace({ cwd: root, cache: false })).projects[0]!.project.keys()).toEqual(['a'])
    await write({ 'x18n.config.json': '{ "resources": [{ "pattern": "packages/app/src/i18n/locales/{locale}.json" }], "sourceLocale": "fr" }' })
    const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
    expect(loaded!.configFile).toBe(join(root, 'x18n.config.json'))
    expect(loaded!.project.sourceLocale).toBe('fr')
  })

  describe('execute: true', () => {
    const config = (pattern: string): string => JSON.stringify({
      sourceLocale: 'en',
      presets: ['vue-i18n'],
      resources: [
        { pattern, execute: true },
      ],
      usage: {
        include: ['src/**/*.ts'],
      },
      history: false,
    })

    it('runs a TS locale file that is not static, read-only (#136)', async () => {
      await write({
        'package.json': '{ "type": "module" }',
        'x18n.config.json': config('i18n/{locale}.ts'),
        'i18n/en.ts': 'import { farewell } from \'../shared/text\'\nconst text = String(\'Hello\')\nexport default { greeting: text, nested: { farewell } }\n',
        'shared/text.ts': 'export const farewell: string = \'Bye\'\n',
        'src/main.ts': 't(\'greeting\')\nt(\'nested.farewell\')\n',
      })
      const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
      const project = loaded!.project
      expect(project.keys()).toEqual(['greeting', 'nested.farewell'])
      expect(project.message('greeting', 'en')?.value).toBe('Hello')
      const analysis = project.analyze()
      expect(analysis.diagnostics.filter(d => d.code === 'invalid-resource')).toEqual([])
      expect(analysis.undefinedUsages).toEqual([])
      expect(project.resources.find(r => r.path === 'i18n/en.ts')?.readonly).toBe(true)
    })

    it('calls a loader export with the locale, and re-runs on change', async () => {
      await write({
        'x18n.config.json': config('i18n/{locale}.mjs'),
        'i18n/en.mjs': 'export default async locale => ({ locale })\n',
        'i18n/de.mjs': 'export default async locale => ({ locale })\n',
      })
      const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
      const project = loaded!.project
      expect(project.message('locale', 'de')?.value).toBe('de')
      await write({ 'i18n/de.mjs': 'const value = [\'chan\', \'ged\'].join(\'\')\nexport default () => ({ locale: value })\n' })
      await project.update([
        { type: 'change', path: 'i18n/de.mjs' },
      ])
      expect(project.message('locale', 'de')?.value).toBe('changed')
    })

    it('reports a file that throws as X18N2005', async () => {
      await write({
        'x18n.config.json': config('i18n/{locale}.mjs'),
        'i18n/en.mjs': 'throw new Error(\'boom\')\n',
      })
      const [loaded] = (await loadWorkspace({ cwd: root, cache: false })).projects
      const messages = loaded!.project.analyze().diagnostics.filter(d => d.code === 'invalid-resource').map(d => d.message)
      expect(messages).toEqual([
        expect.stringMatching(/i18n\/en\.mjs could not be executed: boom \(X18N2005\)/),
      ])
    })
  })
})
