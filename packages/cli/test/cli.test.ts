import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { version } from '../package.json' with { type: 'json' }

// Git hooks set GIT_DIR and friends; they would point every git call here at the repo running the hook.
for (const name of Object.keys(process.env).filter(name => name.startsWith('GIT_')))
  delete process.env[name]

const bin = fileURLToPath(new URL('../bin.mjs', import.meta.url))
const fixtures = fileURLToPath(new URL('../../../test/fixtures/', import.meta.url))
let work: string

interface Result { stdout: string, stderr: string, code: number }

function x18n(cwd: string, args: string[], input?: string): Promise<Result> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [bin, ...args, '--no-cache'], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
    }, (error, stdout, stderr) => {
      resolve({
        stdout,
        stderr,
        code: error
          ? Number(error.code ?? 1)
          : 0,
      })
    })
    if (input !== undefined) {
      child.stdin!.write(input)
      child.stdin!.end()
    }
  })
}

async function tempProject(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(work, 'project-'))
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), content)
  }
  return dir
}

async function fixture(name: string): Promise<string> {
  const dir = join(work, `${name}-${Math.random().toString(36).slice(2)}`)
  await cp(join(fixtures, name), dir, { recursive: true })
  await writeFile(join(dir, '.gitignore'), '')
  return dir
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'x18n-cli-'))
})

afterAll(async () => {
  // Windows can keep a directory locked for a moment after the process using it exits.
  await rm(work, { recursive: true, force: true, maxRetries: 5 })
})

function json(result: Result): any {
  return JSON.parse(result.stdout)
}

// Every test spawns the binary, some spawn git too, and Windows runners are slow at both.
describe('x18n binary', { timeout: 30_000 }, () => {
  it('prints its version', async () => {
    const { stdout } = await x18n(work, ['--version'])
    expect(stdout).toContain(`x18n/${version}`)
  })

  it.each([
    {
      args: ['keys', '--bogus', '--json'],
      command: 'keys',
      message: 'Unknown option `--bogus`',
    },
    {
      args: ['--json', 'get'],
      command: 'get',
      message: 'missing required args for command `get <key>`',
    },
    {
      args: ['keys', '--limit', '--json'],
      command: 'keys',
      message: 'option `--limit <n>` value is missing',
    },
    {
      args: ['--bogus', '--json'],
      command: 'status',
      message: 'Unknown option `--bogus`',
    },
  ])('prints a JSON envelope for parser errors: $args', async ({ args, command, message }) => {
    const result = await x18n(work, args)
    expect(result.code).toBe(2)
    expect(result.stderr).toBe('')
    expect(json(result)).toEqual({
      x18n: 2,
      command,
      data: null,
      diagnostics: [],
      errors: [
        { name: 'CACError', why: message },
      ],
    })
  })

  it.each([
    ['keys', '--bogus'],
    ['keys', '--bogus', '--no-json'],
    ['keys', '--bogus', '--', '--json'],
  ])('keeps parser errors as text without JSON mode: %j', async (...args) => {
    const result = await x18n(work, args)
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('error: Unknown option `--bogus`\n')
  })

  it.each([
    [
      '--root',
      'get',
      'keys',
      '--limit=2',
      '--limit.foo=1',
      '--json',
    ],
    [
      '--no-json',
      '--json',
      'keys',
      '--limit=2',
      '--limit.foo=1',
    ],
    [
      '-no-x.y',
      'keys',
      '--json',
      '--no-limit=2',
      '--no-limit=2.foo',
    ],
    ['keys', '--==2', '--=.foo=1', '--json'],
  ])('prints the original error when parsing fails before command matching: %j', async (...args) => {
    const result = await x18n(work, args)
    expect(result.code).toBe(2)
    expect(result.stderr).toBe('')
    expect(json(result)).toMatchObject({
      command: 'keys',
      data: null,
      errors: [
        {
          name: 'TypeError',
          why: expect.stringContaining('foo'),
        },
      ],
    })
  })

  it.each([
    ['--json', '--no-json'],
    ['--', '--json'],
  ])('keeps early parser errors as text when JSON is disabled: %j', async (...flags) => {
    const result = await x18n(work, [
      'keys',
      '--limit=2',
      '--limit.foo=1',
      ...flags,
    ])
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('foo')
  })

  it('check prints diagnostics with code frames and fails on errors', async () => {
    const dir = await fixture('vue-i18n')
    const result = await x18n(dir, ['check'])
    expect(result.code).toBe(1)
    expect(result.stdout).toContain('src/locales/de.json:4:6\n ERROR  "app.greeting" in de has different placeholders than en: missing name.  x18n:placeholder-mismatch\n')
    expect(result.stdout).toMatch(/✖ \d+ errors?(?: {2}⚠ \d+ warnings?)? {2}\d+ files?\n$/)
  })

  it('check reports only the files it is given', async () => {
    const dir = await fixture('vue-i18n')
    const app = await x18n(dir, ['check', 'src/App.vue'])
    expect(app.code).toBe(1)
    expect(app.stdout).toContain('src/App.vue:17:15')
    expect(app.stdout).not.toContain('src/locales/')
    expect(app.stdout).toMatch(/✖ 1 error {2}1 file\n$/)

    const locales = await x18n(dir, ['check', 'src/locales/de.json'])
    expect(locales.stdout).toContain('src/locales/de.json')
    expect(locales.stdout).not.toContain('src/App.vue')

    // Tools such as lint-staged pass absolute paths, and files x18n does not read simply have no diagnostics.
    expect((await x18n(dir, [
      'check',
      join(dir, 'src/App.vue'),
    ])).stdout).toContain('src/App.vue:17:15')
    expect((await x18n(dir, ['check', 'package.json'])).stdout).toBe('Found no errors.\n')
  })

  it('check --json follows the contract', async () => {
    const dir = await fixture('i18next')
    const result = await x18n(dir, ['check', '--json'])
    const data = json(result)
    expect(data.x18n).toBe(2)
    expect(data.command).toBe('check')
    expect(data.diagnostics.find((d: any) => d.code === 'x18n:placeholder-mismatch')).toMatchObject({
      key: 'auth:login.submit',
      locale: 'de',
      file: 'public/locales/de/auth.json',
      range: { line: 4, column: 6 },
    })
  })

  it('check narrows with --only and fails on --max-warnings', async () => {
    const dir = await fixture('vue-i18n')
    expect((await x18n(dir, ['check', '--only', 'x18n:empty-translation'])).code).toBe(0)
    expect((await x18n(dir, [
      'check',
      '--only',
      'x18n:empty-translation',
      '--max-warnings',
      '0',
    ])).code).toBe(1)
    const github = await x18n(dir, [
      'check',
      '--only',
      'x18n:empty-translation',
      '--reporter',
      'x18n:github',
    ])
    expect(github.stdout).toContain('::warning file=src/locales/de.json,line=8,col=6')
  })

  it('keeps a plugin check named required-locales separate from the built-in check', async () => {
    const dir = await tempProject({
      'locales/en.json': '{}',
      'x18n.config.ts': `export default {
  resources: [{ pattern: 'locales/{locale}.json' }],
  plugins: [{
    name: 'acme',
    checks: [{
      id: 'required-locales',
      defaultSeverity: 'off',
      run: () => [{ message: 'Acme requires German.' }],
    }],
  }],
  checks: {
    'required-locales': 'warning',
    'x18n:required-locales': ['error', { locales: ['fr'] }],
  },
}`,
    })
    const plugin = await x18n(dir, [
      'check',
      '--only',
      'required-locales',
      '--json',
    ])
    expect(plugin.code).toBe(0)
    expect(json(plugin).diagnostics).toMatchObject([
      { code: 'required-locales', severity: 'warning', message: 'Acme requires German.' },
    ])

    const both = await x18n(dir, ['check', '--reporter', 'x18n:sarif'])
    expect(both.code).toBe(1)
    const [run] = json(both).runs
    expect(run.tool.driver.rules).toEqual([
      { id: 'required-locales' },
      { id: 'x18n:required-locales', helpUri: 'https://x18n.dev/checks/required-locales' },
    ])
    expect(run.results).toContainEqual(expect.objectContaining({ ruleId: 'required-locales', level: 'warning' }))
    expect(run.results).toContainEqual(expect.objectContaining({ ruleId: 'x18n:required-locales', level: 'error' }))
  })

  it('check --locale selects a required locale even when it has no resource', async () => {
    const dir = await fixture('vue-i18n')
    await writeFile(join(dir, 'x18n.config.json'), '{"checks":{"x18n:required-locales":["warning",{"locales":["fr","ja"]}]}}')
    const result = await x18n(dir, [
      'check',
      '--only',
      'x18n:required-locales',
      '--locale',
      'fr',
      '--strict',
      '--json',
    ])
    expect(result.code).toBe(1)
    expect(json(result).diagnostics).toEqual([
      {
        project: basename(dir),
        code: 'x18n:required-locales',
        severity: 'error',
        locale: 'fr',
        message: 'No resource found for required locale "fr".',
        fixes: [],
      },
    ])
  })

  it('check --locale matches the locales of a missing translation exactly', async () => {
    const dir = await fixture('vue-i18n')
    const full = JSON.stringify({
      header: { de: 'Header' },
      title: 'Title',
    })
    await writeFile(join(dir, 'src/locales/en.json'), full)
    await writeFile(join(dir, 'src/locales/de.json'), full)
    await writeFile(join(dir, 'src/locales/pt.json'), full)
    await writeFile(join(dir, 'src/locales/pt-BR.json'), '{}')
    const missing = async (locale: string): Promise<string[]> => json(await x18n(dir, [
      'check',
      '--only',
      'x18n:missing-translation',
      '--locale',
      locale,
      '--json',
    ])).diagnostics.map((d: any) => d.message).sort()
    expect(await missing('pt-BR')).toEqual([
      '"header.de" is missing in pt-BR.',
      '"title" is missing in pt-BR.',
    ])
    expect(await missing('pt')).toEqual([])
    expect(await missing('de')).toEqual([])
  })

  it('check --update-baseline writes a stable baseline that leaves out known diagnostics', async () => {
    const dir = await fixture('vue-i18n')
    const file = join(dir, '.x18n/check-baseline.json')
    const update = await x18n(dir, ['check', '--update-baseline'])
    expect(update.code).toBe(0)
    expect(update.stderr).toContain('Wrote 6 diagnostics to the baseline .x18n/check-baseline.json.')
    expect(update.stdout).toContain('Found no errors.\n\nThe baseline left out 6 known diagnostics.\n')
    const written = await readFile(file, 'utf8')
    const { diagnostics } = JSON.parse(written)
    expect(diagnostics[0]).toEqual({
      path: 'src/App.vue',
      code: 'x18n:missing-key',
      key: 'app.titel',
      locale: 'en',
      message: '"app.titel" is not defined in en.',
      count: 1,
    })
    expect(diagnostics.find((e: any) => e.code === 'x18n:unused-key')).not.toHaveProperty('locale')
    expect(diagnostics.map((e: any) => `${e.path} ${e.code} ${e.key}`)).toEqual(diagnostics.map((e: any) => `${e.path} ${e.code} ${e.key}`).sort())
    expect((await x18n(dir, ['check', '--update-baseline'])).code).toBe(0)
    expect(await readFile(file, 'utf8')).toBe(written)

    const known = json(await x18n(dir, ['check', '--json']))
    expect(known.diagnostics).toEqual([])
    expect(known.data.baseline).toEqual({ suppressed: 6, fixed: 0 })

    // A moved line stays known; one more identical diagnostic in the same file is new.
    const app = join(dir, 'src/App.vue')
    const source = await readFile(app, 'utf8')
    await writeFile(app, source.replace('<header>', '<header>\n    <p>moved</p>'))
    expect((await x18n(dir, ['check'])).code).toBe(0)
    await writeFile(app, source.replace(`<p>{{ title }}</p>`, `<p>{{ title }}</p>\n    <p>{{ $t('app.titel') }}</p>`))
    const duplicate = await x18n(dir, ['check', '--json'])
    expect(duplicate.code).toBe(1)
    expect(json(duplicate).diagnostics).toMatchObject([
      {
        code: 'x18n:missing-key',
        key: 'app.titel',
        file: 'src/App.vue',
        range: { line: 19 },
      },
    ])
    expect(json(duplicate).data.baseline).toEqual({ suppressed: 6, fixed: 0 })

    await writeFile(app, source.replace('app.titel', 'app.new'))
    const mixed = await x18n(dir, ['check', 'src/App.vue'])
    expect(mixed.code).toBe(1)
    expect(mixed.stdout).toContain('Known diagnostic occurrences absent from this check: 1.')
    expect(mixed.stdout).toContain('Review the reported diagnostics before updating. An update can accept new diagnostics in the selected scope.')

    // Fixed diagnostics are counted, and --update-baseline drops them.
    await writeFile(app, source.replace(`<p>{{ $t('app.titel') }}</p>`, ''))
    const fixed = await x18n(dir, ['check'])
    expect(fixed.code).toBe(0)
    expect(fixed.stdout).toContain('The baseline left out 5 known diagnostics.')
    expect(fixed.stdout).toContain('Known diagnostic occurrences absent from this check: 1.')
    expect(fixed.stdout).toContain('Check which projects, checks, locales and file paths this baseline covers before updating it.')
    expect(fixed.stdout).not.toContain('Review the reported diagnostics')

    await x18n(dir, [
      'check',
      '--update-baseline',
      '--skip',
      'x18n:unused-key',
    ])
    expect(JSON.parse(await readFile(file, 'utf8')).diagnostics).toHaveLength(5)
    expect(json(await x18n(dir, ['check', '--json'])).data.baseline).toEqual({ suppressed: 5, fixed: 0 })
  })

  it('check counts unmatched occurrences of a known diagnostic', async () => {
    const dir = await fixture('vue-i18n')
    const app = join(dir, 'src/App.vue')
    const source = await readFile(app, 'utf8')
    const usage = `<p>{{ $t('app.titel') }}</p>`
    const args = ['check', '--only', 'x18n:missing-key']
    await writeFile(app, source.replace(usage, [usage, usage, usage].join('\n')))
    expect((await x18n(dir, [...args, '--update-baseline'])).code).toBe(0)

    await writeFile(app, source)
    const result = await x18n(dir, args)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('Known diagnostic occurrences absent from this check: 2.')
    expect(json(await x18n(dir, [...args, '--json'])).data.baseline).toEqual({ suppressed: 1, fixed: 2 })
    const excluded = await x18n(dir, [
      'check',
      '--skip',
      'x18n:missing-key',
      '--json',
    ])
    expect(json(excluded).data.baseline).toEqual({ suppressed: 0, fixed: 0 })
  })

  it('check --baseline reads another file, and fails on a new diagnostic', async () => {
    const dir = await fixture('vue-i18n')
    await x18n(dir, [
      'check',
      '--update-baseline',
      '--baseline',
      'baseline.json',
      '--skip',
      'x18n:missing-key',
    ])
    const result = await x18n(dir, [
      'check',
      '--baseline',
      'baseline.json',
      '--json',
    ])
    expect(result.code).toBe(1)
    expect(json(result).diagnostics).toMatchObject([
      { code: 'x18n:missing-key' },
    ])
    // Without the file nothing is left out, and the JSON has no baseline.
    const all = json(await x18n(dir, ['check', '--json']))
    expect(all.diagnostics).toHaveLength(6)
    expect(all.data).not.toHaveProperty('baseline')
    const custom = 'team\'s baseline.json'
    await writeFile(join(dir, custom), '{')
    const args = [
      'check',
      'src/App.vue',
      '--baseline',
      custom,
    ]
    const invalid = await x18n(dir, args)
    expect(invalid.code).toBe(2)
    const invalidJson = await x18n(dir, [...args, '--json'])
    expect(invalidJson.code).toBe(2)
    for (const message of [invalid.stderr, json(invalidJson).errors[0].why]) {
      expect(message).toContain(`${custom} is not valid. Correct this file or restore a known-good copy.`)
      expect(message).toContain('choose the projects, checks, locales and file paths this file should cover')
      expect(message).toContain('Use --update-baseline with the same baseline file, working directory and workspace configuration')
      expect(message).toContain('Rebuilding can accept new diagnostics in the selected scope.')
    }
  })

  it('status, keys, get and locales return JSON', async () => {
    const dir = await fixture('i18next')
    const status = json(await x18n(dir, ['status', '--json'])).data.projects[0]
    expect(status).toMatchObject({ sourceLocale: 'en', resources: 4, keys: 6 })
    const keys = json(await x18n(dir, ['keys', '--json', '--limit', '2'])).data.projects[0]
    expect(keys).toMatchObject({
      total: 6,
      nextCursor: '2',
      keys: [
        { key: 'auth:login.submit' },
        { key: 'auth:login.title' },
      ],
    })
    const search = async (...args: string[]): Promise<string[]> => json(await x18n(dir, ['search', ...args, '--json'])).data.projects[0].matches.map((m: any) => `${m.key}:${m.locale}`)
    expect(await search('anmelden', '--exact')).toEqual(['auth:login.title:de', 'auth:login.submit:de'])
    expect(await search('sgn n')).toEqual(['auth:login.submit:en'])
    expect(await search('sgn n', '--exact')).toEqual([])
    const get = json(await x18n(dir, ['get', 'common:save', '--json'])).data.projects[0]
    expect(get.messages.map((m: any) => [m.locale, m.value])).toEqual([
      ['en', 'Save'],
      ['de', 'Speichern'],
    ])
    const locales = json(await x18n(dir, ['locales', '--json'])).data.projects[0]
    expect(locales.locales.map((l: any) => l.code)).toEqual(['en', 'de'])
  })

  it('finds the stored message behind rendered text with --match-templates', async () => {
    const dir = await fixture('vue-i18n')
    const args = [
      'search',
      'Hello Ada',
      '--exact',
      '--json',
    ]
    expect(json(await x18n(dir, args)).data.projects[0].matches).toEqual([])
    expect(json(await x18n(dir, [...args, '--match-templates'])).data.projects[0].matches).toMatchObject([
      {
        key: 'app.greeting',
        locale: 'en',
        value: 'Hello {name}',
        usages: [
          { file: 'src/App.vue' },
        ],
      },
    ])
  })

  it('review comments, suggests, applies and resolves', async () => {
    const dir = await fixture('i18next')
    const author = ['--author', 'Ada <ada@example.com>']
    expect((await x18n(dir, [
      'review',
      'request-change',
      'auth:login.title',
      '--locale',
      'de',
      '--text',
      'Too short',
      ...author,
    ])).code).toBe(0)
    expect((await x18n(dir, [
      'review',
      'suggest',
      'auth:login.title',
      '--locale',
      'de',
      '--value',
      'Einloggen',
      ...author,
    ])).code).toBe(0)
    const threads = json(await x18n(dir, ['review', 'list', '--json'])).data.projects[0].threads
    expect(threads).toMatchObject([
      {
        key: 'auth:login.title',
        locale: 'de',
        state: 'changes-requested',
        comments: [
          {
            type: 'request-change',
            text: 'Too short',
            author: { name: 'Ada', email: 'ada@example.com' },
          },
          { type: 'suggestion', suggestion: 'Einloggen' },
        ],
      },
    ])
    const [request, suggestion] = threads[0].comments
    const check = json(await x18n(dir, ['check', '--json']))
    expect(check.diagnostics.find((d: any) => d.code === 'x18n:review-changes-requested')).toMatchObject({ key: 'auth:login.title', locale: 'de', severity: 'info' })

    expect((await x18n(dir, ['review', 'apply-suggestion', suggestion.id])).code).toBe(0)
    expect(JSON.parse(await readFile(join(dir, 'public/locales/de/auth.json'), 'utf8')).login.title).toBe('Einloggen')
    expect((await x18n(dir, ['review', 'resolve', request.id])).code).toBe(0)
    expect((await x18n(dir, ['review', 'list', '--open'])).stdout).toBe('No open reviews.\n')
    expect((await x18n(dir, ['review', 'list'])).stdout).toContain('auth:login.title  de\n')
    expect(json(await x18n(dir, ['get', 'auth:login.title', '--json'])).data.projects[0].reviews[0].comments).toHaveLength(2)

    const missing = await x18n(dir, [
      'review',
      'comment',
      'auth:login.title',
      '--text',
      'Hm',
    ])
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain('pass --locale <locale>')
  })

  it('addresses a component block with --file', async () => {
    const dir = await fixture('vue-i18n')
    await writeFile(join(dir, 'src/Banner.vue'), `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('title') }}</p>
</template>

<i18n locale="en">
{ "title": "Sale" }
</i18n>
<i18n locale="de">
{ "title": "Ausverkauf alt" }
</i18n>
`)
    const author = ['--author', 'Ada <ada@example.com>']
    expect((await x18n(dir, [
      'review',
      'suggest',
      'title',
      '--locale',
      'de',
      '--value',
      'Ausverkauf',
      '--file',
      'src/Banner.vue',
      ...author,
    ])).code).toBe(0)
    const threads = json(await x18n(dir, ['review', 'list', '--json'])).data.projects[0].threads
    expect(threads).toMatchObject([
      {
        key: 'title',
        file: 'src/Banner.vue',
        locale: 'de',
      },
    ])
    expect((await x18n(dir, ['review', 'list', 'title'])).stdout).toContain('title  src/Banner.vue  de')
    expect((await x18n(dir, ['review', 'apply-suggestion', threads[0].comments[0].id])).code).toBe(0)
    expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).toContain('Ausverkauf')
    // Neither the suggestion nor the shared file was touched.
    expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8')).title).toBeUndefined()

    expect((await x18n(dir, [
      'set',
      'title',
      '--locale',
      'en',
      '--value',
      'Sale 2',
      '--file',
      'src/Banner.vue',
    ])).code).toBe(0)
    expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).toContain('Sale 2')

    expect((await x18n(dir, [
      'apply',
      '-',
      '--file',
      'src/Banner.vue',
    ], '{"en":{"title":"Sale 3"}}')).code).toBe(0)
    expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).toContain('Sale 3')

    expect((await x18n(dir, [
      'delete',
      'title',
      '--file',
      'src/Banner.vue',
    ])).code).toBe(0)
    const banner = await readFile(join(dir, 'src/Banner.vue'), 'utf8')
    expect(banner).not.toContain('Sale 3')
    expect(banner).not.toContain('Ausverkauf')
  })

  it('check --json reports block messages per layer', async () => {
    const jsonText = (value: object): string => `${JSON.stringify(value, null, 2)}\n`
    const dir = await tempProject({
      'package.json': jsonText({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': jsonText({ title: 'Shared title', dead: 'Shared dead', base: 'Base' }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p><p>{{ $t(\'dead\') }}</p></template>\n',
      'src/Banner.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Banner title", "dead": "Banner dead" }</i18n>\n`,
      'src/Footer.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Footer title", "dead": "Footer dead" }</i18n>\n`,
      'src/Local.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p><p>{{ t('new-local') }}</p></template>\n<i18n locale="en">{ "title": "Local title" }</i18n>\n`,
      'src/GlobalBlock.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'global' })\n</script>\n<template><p>{{ t('base') }}</p><p>{{ t('only-global') }}</p></template>\n<i18n locale="en">{ "only-global": "Global block" }</i18n>\n`,
      'src/Parent.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'parent' })\n</script>\n<template><p>{{ t('base') }}</p><p>{{ t('only-parent') }}</p></template>\n<i18n locale="en">{ "only-parent": "Parent block" }</i18n>\n`,
    })
    const result = await x18n(dir, ['check', '--json'])
    expect(result.code).toBe(1)
    const data = json(result)
    expect(data.diagnostics.filter((d: { code: string }) => d.code === 'x18n:key-conflict')).toEqual([])
    expect(data.diagnostics.filter((d: { code: string }) => d.code === 'x18n:missing-key').map((d: { key: string, file: string }) => [d.key, d.file]).sort()).toEqual([
      ['new-local', 'src/Local.vue'],
      ['only-global', 'src/GlobalBlock.vue'],
      ['only-parent', 'src/Parent.vue'],
    ])
    expect(data.diagnostics.filter((d: { code: string }) => d.code === 'x18n:unused-key').map((d: { key: string, file: string }) => [d.key, d.file]).sort()).toEqual([
      ['dead', 'src/Banner.vue'],
      ['dead', 'src/Footer.vue'],
      ['only-global', 'src/GlobalBlock.vue'],
      ['only-parent', 'src/Parent.vue'],
    ])
    expect(data.diagnostics.filter((d: { code: string }) => d.code === 'x18n:missing-translation')).toEqual([])
  })

  it('check --fix writes a missing block key and a missing block locale into the component', async () => {
    const jsonText = (value: object): string => `${JSON.stringify(value, null, 2)}\n`
    const dir = await tempProject({
      'package.json': jsonText({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': jsonText({ title: 'Shared' }),
      'src/locales/de.json': jsonText({ title: 'Geteilt' }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n',
      'src/Local.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p><p>{{ t('local-only') }}</p><p>{{ t('new-local') }}</p></template>\n<i18n locale="en">{ "title": "Local title", "local-only": "Local only" }</i18n>\n`,
    })
    const before = await readFile(join(dir, 'src/locales/de.json'), 'utf8')
    const fixed = json(await x18n(dir, ['check', '--fix', '--json']))
    expect(fixed.diagnostics.filter((d: { code: string }) => d.code === 'x18n:missing-key')).toEqual([])
    const local = await readFile(join(dir, 'src/Local.vue'), 'utf8')
    expect(local).toContain('new-local')
    expect(local).toContain('<i18n locale="de">')
    expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8'))).toEqual({ title: 'Shared' })
    expect(await readFile(join(dir, 'src/locales/de.json'), 'utf8')).toBe(before)
    // The new key itself now needs its de value; a second fix round fills that in the inserted block.
    json(await x18n(dir, ['check', '--fix', '--json']))
    const after = json(await x18n(dir, ['check', '--json']))
    expect(after.diagnostics.filter((d: { code: string }) => d.code === 'x18n:missing-key')).toEqual([])
    expect(after.diagnostics.filter((d: { code: string }) => d.code === 'x18n:missing-translation')).toEqual([])
    expect(await readFile(join(dir, 'src/locales/de.json'), 'utf8')).toBe(before)
  })

  it('fixes a missing key of a global call in the shared layer, not its component block', async () => {
    const jsonText = (value: object): string => `${JSON.stringify(value, null, 2)}\n`
    const dir = await tempProject({
      'package.json': jsonText({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': jsonText({ title: 'Shared' }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p><p>{{ $t(\'new-global\') }}</p></template>\n',
      'src/Local.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Local title" }</i18n>\n`,
    })
    const fixed = json(await x18n(dir, ['check', '--fix', '--json']))
    expect(fixed.diagnostics.filter((d: { code: string }) => d.code === 'x18n:missing-key')).toEqual([])
    expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8'))).toEqual({ 'title': 'Shared', 'new-global': '' })
    expect(await readFile(join(dir, 'src/Local.vue'), 'utf8')).not.toContain('new-global')
  })

  it('names the layer in search and delete --unused JSON', async () => {
    const jsonText = (value: object): string => `${JSON.stringify(value, null, 2)}\n`
    const dir = await tempProject({
      'package.json': jsonText({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': jsonText({ title: 'Title shared', ghost: 'Shared ghost' }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n',
      'src/Banner.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Title banner", "dead": "Dead banner" }</i18n>\n`,
    })
    const search = json(await x18n(dir, ['search', 'Title', '--json'])).data.projects[0].matches
    expect(search.map((m: { key: string, file?: string, value: string }) => [m.key, m.file, m.value])).toEqual([
      ['title', undefined, 'Title shared'],
      ['title', 'src/Banner.vue', 'Title banner'],
    ].sort((a, b) => (a[1] ?? '').localeCompare(b[1] ?? '')))
    expect(search.find((m: { file?: string }) => m.file === 'src/Banner.vue').usages).toHaveLength(1)

    const plan = json(await x18n(dir, [
      'delete',
      '--unused',
      '--dry-run',
      '--json',
    ]))
    expect(plan.data.keys).toEqual(['dead', 'ghost'])
    expect(plan.data.deleted).toEqual([
      {
        key: 'dead',
        file: 'src/Banner.vue',
        messages: [
          { locale: 'en', file: 'src/Banner.vue' },
        ],
      },
      {
        key: 'ghost',
        messages: [
          { locale: 'en', file: 'src/locales/en.json' },
        ],
      },
    ])
    expect(plan.data.changes.map((c: { file: string }) => c.file).sort()).toEqual(['src/Banner.vue', 'src/locales/en.json'])

    json(await x18n(dir, ['delete', '--unused', '--json']))
    expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8'))).toEqual({ title: 'Title shared' })
    expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).toContain('Title banner')
    expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).not.toContain('Dead banner')
  })

  it('doctor explains detected presets', async () => {
    const dir = await fixture('i18next')
    const projects = json(await x18n(dir, ['doctor', '--json'])).data.projects
    expect(projects[0].presets).toContainEqual({ name: 'react-i18next', reason: 'detected' })
    expect(projects[0].config.origins).toMatchSnapshot()
    const { stdout } = await x18n(dir, ['doctor'])
    expect(stdout).toContain('config: none (detection only)\npresets:\n  ✓ react-i18next (detected)')
  })

  it('migrates legacy built-in ids in config and reports them', async () => {
    const dir = await tempProject({
      'locales/en.json': '{"save":"Save"}\n',
      'x18n.config.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json', format: 'json' },
        ],
        checks: { 'unused-key': 'error' },
      }, null, 2)}\n`,
    })
    const result = await x18n(dir, ['doctor', '--json'])
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('warning: legacy built-in id "unused-key" in checks.unused-key is deprecated; using "x18n:unused-key"')
    expect(result.stderr).toContain('warning: legacy built-in id "json" in resources[0].format is deprecated; using "x18n:json"')
    const project = json(result).data.projects[0]
    expect(project.config.checks).toEqual({ 'x18n:unused-key': 'error' })
    expect(project.config.resources[0].format).toBe('x18n:json')
    expect(project.configMigrations).toEqual([
      {
        path: 'checks.unused-key',
        from: 'unused-key',
        to: 'x18n:unused-key',
        origin: 'user',
      },
      {
        path: 'resources[0].format',
        from: 'json',
        to: 'x18n:json',
        origin: 'user',
      },
    ])
    const human = await x18n(dir, ['doctor'])
    expect(human.stdout).toContain('config migrations:')
    expect(human.stdout).toContain('checks.unused-key: unused-key -> x18n:unused-key')
  })

  it('migrates legacy built-in ids in CLI flags', async () => {
    const dir = await fixture('vue-i18n')
    const result = await x18n(dir, [
      'check',
      '--only',
      'placeholder-mismatch',
      '--skip',
      'unused-key',
      '--reporter',
      'json',
      '--json',
    ])
    expect(result.stderr).toContain('warning: legacy built-in id "placeholder-mismatch" in --only is deprecated; using "x18n:placeholder-mismatch"')
    expect(result.stderr).toContain('warning: legacy built-in id "unused-key" in --skip is deprecated; using "x18n:unused-key"')
    expect(result.stderr).toContain('warning: legacy built-in id "json" in --reporter is deprecated; using "x18n:json"')
    expect(json(result).diagnostics.some((d: { code: string }) => d.code === 'x18n:placeholder-mismatch')).toBe(true)

    const prompt = await x18n(dir, [
      'prompt',
      'translate',
      '--to',
      'de',
      '--check',
      'identical-to-source',
      '--json',
    ])
    expect(prompt.stderr).toContain('warning: legacy built-in id "identical-to-source" in --check is deprecated; using "x18n:identical-to-source"')
  })

  it('migrate builtin-ids rewrites JSON configs, supports --dry-run and is idempotent', async () => {
    const dir = await tempProject({
      'locales/en.json': '{"save":"Save"}\n',
      'x18n.config.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json', format: 'json' },
        ],
        checks: { 'unused-key': 'error' },
      }, null, 2)}\n`,
    })
    const dry = await x18n(dir, [
      'migrate',
      'builtin-ids',
      '--dry-run',
      '--json',
    ])
    expect(dry.code).toBe(0)
    expect(json(dry).data.written).toBe(false)
    expect(json(dry).data.files).toHaveLength(1)
    expect(await readFile(join(dir, 'x18n.config.json'), 'utf8')).toContain('"unused-key"')

    const result = await x18n(dir, ['migrate', 'builtin-ids'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('wrote x18n.config.json')
    expect(result.stdout).toContain('x18n.config.json: checks.unused-key: unused-key -> x18n:unused-key')
    expect(result.stdout).toContain('x18n.config.json: resources[0].format: json -> x18n:json')
    const migrated = JSON.parse(await readFile(join(dir, 'x18n.config.json'), 'utf8')) as {
      checks: Record<string, string>
      resources: { format: string }[]
    }
    expect(migrated.checks).toEqual({ 'x18n:unused-key': 'error' })
    expect(migrated.resources[0]?.format).toBe('x18n:json')

    const again = await x18n(dir, ['migrate', 'builtin-ids'])
    expect(again.stdout).toBe('No built-in ids to migrate.\n')
  })

  it('migrate builtin-ids honors --config and uses the first project reporters for flags', async () => {
    const dir = await tempProject({
      'custom.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json', format: 'json' },
        ],
        checks: { 'unused-key': 'error' },
      }, null, 2)}\n`,
      'locales/en.json': '{"save":"Save"}\n',
    })
    const result = await x18n(dir, [
      'migrate',
      'builtin-ids',
      '--config',
      'custom.json',
    ])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('wrote custom.json')
    const migrated = JSON.parse(await readFile(join(dir, 'custom.json'), 'utf8')) as { checks: Record<string, string> }
    expect(migrated.checks).toEqual({ 'x18n:unused-key': 'error' })

    const monorepo = await tempProject({
      'a/locales/en.json': '{"save":"Save"}\n',
      'a/x18n.config.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
      })}\n`,
      'b/locales/en.json': '{"save":"Save"}\n',
      'b/plugin.mjs': `export default { name: 'acme', reporters: [{ id: 'pretty', report: () => 'acme' }] }\n`,
      'b/x18n.config.json': `${JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: ['./plugin.mjs'],
      })}\n`,
      'x18n.config.json': `${JSON.stringify({
        projects: ['a', 'b'],
      })}\n`,
    })
    const reported = await x18n(monorepo, ['check', '--reporter', 'pretty'])
    expect(reported.code).toBe(0)
    expect(reported.stderr).toContain('warning: legacy built-in id "pretty" in --reporter is deprecated; using "x18n:pretty"')
    expect(reported.stdout).toContain('x18n:unused-key')

    const rejected = await x18n(monorepo, [
      'migrate',
      'builtin-ids',
      '--project',
      'a',
    ])
    expect(rejected.code).toBe(2)
    expect(rejected.stderr).toContain('migrate builtin-ids works on the whole workspace; leave out --project')
  })

  it('migrate builtin-ids reports TS configs without rewriting them', async () => {
    const dir = await tempProject({
      'locales/en.json': '{"save":"Save"}\n',
      'x18n.config.ts': `export default {\n  resources: [{ pattern: 'locales/{locale}.json', format: 'json' }],\n  checks: { 'unused-key': 'error' },\n}\n`,
    })
    const result = await x18n(dir, ['migrate', 'builtin-ids', '--json'])
    expect(result.code).toBe(0)
    expect(json(result).data).toMatchObject({
      files: [],
      changes: [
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
      ],
      notes: ['x18n.config.ts is a TypeScript or JavaScript config; update these ids manually.'],
    })
    expect(await readFile(join(dir, 'x18n.config.ts'), 'utf8')).toContain('\'unused-key\'')
  })

  it('set, rename and delete write files; --dry-run does not', async () => {
    const dir = await fixture('vue-i18n')
    const en = join(dir, 'src/locales/en.json')
    const before = await readFile(en, 'utf8')
    const dry = await x18n(dir, [
      'set',
      'nav.contact',
      '--value',
      'Contact',
      '--dry-run',
    ])
    expect(dry.stdout).toContain('+     "contact": "Contact"')
    expect(await readFile(en, 'utf8')).toBe(before)

    expect((await x18n(dir, [
      'set',
      'nav.contact',
      '--value',
      'Contact',
    ])).code).toBe(0)
    expect(JSON.parse(await readFile(en, 'utf8')).nav.contact).toBe('Contact')

    expect((await x18n(dir, ['rename', 'nav.contact', 'nav.reach'])).code).toBe(0)
    expect(JSON.parse(await readFile(en, 'utf8')).nav).toEqual({ home: 'Home', about: 'About', reach: 'Contact' })

    expect((await x18n(dir, ['delete', 'nav.reach'])).code).toBe(0)
    expect(await readFile(en, 'utf8')).toBe(before)
  })

  it('delete --unused lists, keeps and deletes unused keys; --dry-run writes nothing', async () => {
    const dir = await fixture('vue-i18n')
    const en = join(dir, 'src/locales/en.json')
    const before = await readFile(en, 'utf8')
    const dry = await x18n(dir, ['delete', '--unused', '--dry-run'])
    expect(dry.code).toBe(0)
    expect(dry.stdout).toContain('delete unused  en src/locales/en.json, de src/locales/de.json\n')
    expect(dry.stdout).toMatch(/Would delete \d+ unused keys in 2 files \(dry run\)\.\n$/)
    expect(await readFile(en, 'utf8')).toBe(before)

    const plan = json(await x18n(dir, [
      'delete',
      '--unused',
      'unused',
      '--dry-run',
      '--json',
    ]))
    expect(plan.command).toBe('delete')
    expect(plan.data).toMatchObject({
      applied: false,
      keys: ['unused'],
      deleted: [
        {
          key: 'unused',
          messages: [
            { locale: 'en', file: 'src/locales/en.json' },
            { locale: 'de', file: 'src/locales/de.json' },
          ],
        },
      ],
      kept: [],
    })
    expect(plan.data.changes.map((c: { file: string }) => c.file).sort()).toEqual(['src/locales/de.json', 'src/locales/en.json'])
    expect(await readFile(en, 'utf8')).toBe(before)

    const done = json(await x18n(dir, [
      'delete',
      '--unused',
      'unused',
      '--json',
    ]))
    expect(done.data.applied).toBe(true)
    expect(JSON.parse(await readFile(en, 'utf8'))).not.toHaveProperty('unused')
    expect(JSON.parse(await readFile(join(dir, 'src/locales/de.json'), 'utf8'))).not.toHaveProperty('unused')
    expect(json(await x18n(dir, ['keys', '--unused', '--json'])).data.projects[0].keys).not.toContain('unused')
  })

  it('check --fix adds missing keys; --fix=unsafe also deletes unused ones; --dry-run writes nothing', async () => {
    const dir = await fixture('vue-i18n')
    const en = join(dir, 'src/locales/en.json')
    const de = join(dir, 'src/locales/de.json')
    const before = await readFile(en, 'utf8')

    const dry = await x18n(dir, ['check', '--fix', '--dry-run'])
    expect(dry.stderr).toContain('+     "titel": ""')
    expect(dry.stderr).toContain('Would fix 2 problems in 2 files (dry run).\n2 problems only have an unsafe fix; run with --fix=unsafe to apply them.\n')
    expect(dry.stdout).toContain('x18n:missing-key')
    expect(dry.stdout).toContain('x18n:missing-translation')
    expect(await readFile(en, 'utf8')).toBe(before)

    const safe = json(await x18n(dir, ['check', '--fix', '--json']))
    expect(safe.data.projects[0].fix).toEqual({
      applied: true,
      fixed: 2,
      skipped: 2,
      files: ['src/locales/en.json', 'src/locales/de.json'],
      warnings: [],
    })
    expect(safe.diagnostics.map((d: { code: string }) => d.code)).not.toContain('x18n:missing-key')
    expect(JSON.parse(await readFile(en, 'utf8')).app.titel).toBe('')
    expect(JSON.parse(await readFile(de, 'utf8')).pages.about.title).toBe('')
    expect(JSON.parse(await readFile(en, 'utf8'))).toHaveProperty('unused')

    const unsafe = await x18n(dir, [
      'check',
      '--fix=unsafe',
      '--only',
      'x18n:unused-key',
    ])
    expect(unsafe.stderr).toContain('Fixed 2 problems in 2 files.\n')
    expect(unsafe.stdout).not.toContain('x18n:unused-key')
    expect(JSON.parse(await readFile(en, 'utf8'))).not.toHaveProperty('unused')
    expect(JSON.parse(await readFile(de, 'utf8'))).not.toHaveProperty('unused')
  })

  it('check refuses a --fix level it does not know, --fix with --watch and --dry-run without --fix', async () => {
    const dir = await fixture('vue-i18n')
    for (const args of [
      ['--fix=hard'],
      ['--fix', '--watch'],
      ['--dry-run'],
    ]) {
      const result = await x18n(dir, ['check', ...args, '--json'])
      expect(result.code).not.toBe(0)
      expect(json(result).errors[0].name).toBe('X18N4008')
    }
  })

  it('delete without a key or --unused is a usage error', async () => {
    const dir = await fixture('vue-i18n')
    const result = await x18n(dir, ['delete', '--json'])
    expect(result.code).not.toBe(0)
    expect(json(result).errors[0].name).toBe('X18N4008')
  })

  it('rename refuses an existing target with exit code 1', async () => {
    const dir = await fixture('vue-i18n')
    const result = await x18n(dir, [
      'rename',
      'nav.home',
      'nav.about',
      '--json',
    ])
    expect(result.code).toBe(1)
    expect(json(result).errors[0].name).toBe('X18N4002')
  })

  it('apply validates placeholders before writing', async () => {
    const dir = await fixture('vue-i18n')
    const bad = await x18n(dir, ['apply', '-', '--json'], JSON.stringify({
      de: { 'app.greeting': 'Hallo' },
    }))
    expect(bad.code).toBe(1)
    expect(json(bad).data.rejected).toEqual([
      {
        key: 'app.greeting',
        locale: 'de',
        missing: ['name'],
        extra: [],
      },
    ])
    const good = await x18n(dir, ['apply', '-'], JSON.stringify({
      de: { 'app.greeting': 'Hallo {name}', 'pages.about.title': 'Über uns' },
    }))
    expect(good.code).toBe(0)
    const de = JSON.parse(await readFile(join(dir, 'src/locales/de.json'), 'utf8'))
    expect(de.pages.about.title).toBe('Über uns')
  })

  it('fill adds missing keys', async () => {
    const dir = await fixture('vue-i18n')
    await x18n(dir, ['fill', '--copy-source'])
    const de = JSON.parse(await readFile(join(dir, 'src/locales/de.json'), 'utf8'))
    expect(de.pages.about.title).toBe('About us')
  })

  it('init writes a config, schema prints JSON Schema', async () => {
    const dir = await fixture('vue-i18n')
    const result = await x18n(dir, ['init'])
    expect(result.code).toBe(0)
    expect(await readFile(join(dir, 'x18n.config.ts'), 'utf8')).toContain('pattern: \'src/locales/{locale}.{ext}\'')
    expect(JSON.parse((await x18n(dir, ['schema', 'plugin'])).stdout).title).toBe('x18n YAML plugin')
  })

  it('errors on config problems with exit code 2', async () => {
    const dir = await fixture('vue-i18n')
    await writeFile(join(dir, 'x18n.config.json'), '{ "sourceLocal": "en" }')
    const result = await x18n(dir, ['status'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('[X18N0001]')
  })

  it('reports stale translations from git history', async () => {
    const dir = await fixture('vue-i18n')
    const git = (args: string[], date: string): Promise<void> => new Promise((resolve, reject) => {
      const env = {
        ...process.env,
        GIT_AUTHOR_NAME: 'Ada',
        GIT_AUTHOR_EMAIL: 'ada@example.com',
        GIT_COMMITTER_NAME: 'Ada',
        GIT_COMMITTER_EMAIL: 'ada@example.com',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      }
      execFile('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: dir, env }, error => error
        ? reject(error)
        : resolve())
    })
    await git(['init', '-q'], '')
    await git(['add', '-A'], '')
    await git(['commit', '-q', '-m', 'first'], '2026-01-01T00:00:00Z')
    const en = JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8'))
    await writeFile(join(dir, 'src/locales/en.json'), JSON.stringify({
      ...en,
      app: { ...en.app, title: 'My Great App' },
    }, null, 2))
    await git(['commit', '-q', '-am', 'second'], '2026-02-01T00:00:00Z')

    const check = json(await x18n(dir, [
      'check',
      '--only',
      'x18n:stale-translation',
      '--json',
    ]))
    expect(check.diagnostics).toMatchObject([
      {
        code: 'x18n:stale-translation',
        key: 'app.title',
        locale: 'de',
        file: 'src/locales/de.json',
      },
    ])
    expect(check.diagnostics[0].message).toMatch(/^"app.title" in de is older than en \(source changed 2026-02-01 in [0-9a-f]{7}\)\.$/)
    expect(check.data.projects[0].coverage.find((c: any) => c.locale === 'de').outdated).toBe(1)
    const prompt = json(await x18n(dir, [
      'prompt',
      'translate',
      '--to',
      'de',
      '--stale',
      '--json',
    ]))
    expect(prompt.data.items.find((item: any) => item.key === 'app.title')).toMatchObject({ source: 'My Great App', previousSource: 'My App' })
    // `--check` loads the history too, for `x18n:stale-translation`.
    const checked = json(await x18n(dir, [
      'prompt',
      'translate',
      '--to',
      'de',
      '--check',
      'x18n:identical-to-source,x18n:stale-translation',
      '--json',
    ]))
    expect(checked.data.items.find((item: any) => item.key === 'app.title')).toMatchObject({
      previousSource: 'My App',
      issues: [
        { code: 'x18n:stale-translation' },
      ],
    })
  })

  it('shows the values of related locales in the translate prompt', async () => {
    const dir = await fixture('vue-i18n')
    await writeFile(join(dir, 'src/locales/de-CH.json'), JSON.stringify({
      app: { title: 'Meine App' },
    }, null, 2))
    const related = await x18n(dir, [
      'prompt',
      'translate',
      '--to',
      'de-CH',
      '--keys',
      'pages.home.*',
      '--no-context',
    ])
    expect(related.code).toBe(0)
    expect(related.stdout).toMatchSnapshot()
    const off = json(await x18n(dir, [
      'prompt',
      'translate',
      '--to',
      'de-CH',
      '--no-related',
      '--json',
    ]))
    expect(off.data.items.filter((item: any) => item.related)).toEqual([])
    // `--related` names the locales: the target itself and the source never count. Review prompts show them too.
    const named = json(await x18n(dir, [
      'prompt',
      'review',
      '--locale',
      'de',
      '--related',
      'de-CH,en',
      '--keys',
      'app.*',
      '--json',
    ]))
    expect(named.data.items.map((item: any) => [item.key, item.related])).toEqual([
      ['app.greeting', undefined],
      [
        'app.title',
        [
          { locale: 'de-CH', value: 'Meine App' },
        ],
      ],
    ])
  })

  it('prints the shipped skills as prompts', async () => {
    const dir = await fixture('vue-i18n')
    const setup = await x18n(dir, ['prompt', 'setup'])
    expect(setup.code).toBe(0)
    expect(setup.stdout).toContain('# Set up x18n')
    expect(setup.stdout).toContain('# Migrate from i18n-ally')
    expect(setup.stdout).not.toContain('name: x18n-setup')
    const check = await x18n(dir, ['prompt', 'check'])
    expect(check.code).toBe(0)
    expect(check.stdout).toContain('x18n check')
    expect(check.stdout).not.toContain('name: x18n-check')
  })

  it('translate writes machine-translated values, and review approve --machine approves them in a batch', async () => {
    const dir = await fixture('vue-i18n')
    await writeFile(join(dir, 'fake-translator.mjs'), `export default () => ({
  name: 'fake',
  translators: [{
    id: 'fake',
    features: { placeholders: 'raw', context: true, feedback: true, update: true, glossary: 'prompt', batch: { maxItems: 20 }, paid: false },
    async translate(batch) {
      return { items: batch.items.map(item => ({ id: item.id, text: '[' + batch.to + '] ' + item.text })), model: 'fake-1' }
    },
  }],
})
`)
    await writeFile(join(dir, 'x18n.config.yml'), 'plugins:\n  - ./fake-translator.mjs\n')
    const estimate = json(await x18n(dir, [
      'translate',
      '--to',
      'de',
      '--estimate',
      '--json',
    ]))
    expect(estimate.data.items).toEqual([
      {
        key: 'nav.about',
        locale: 'de',
        translator: 'fake',
        kind: 'fresh',
      },
      {
        key: 'pages.about.title',
        locale: 'de',
        translator: 'fake',
        kind: 'fresh',
      },
    ])
    expect(estimate.data.estimate).toEqual([
      {
        translator: 'fake',
        items: 2,
        characters: 13,
        batches: 1,
        paid: false,
      },
    ])

    expect((await x18n(dir, ['translators'])).stdout).toBe('fake  placeholders: raw, context: yes, glossary: prompt, batch: 20, free\n  de: fake\n')

    const result = await x18n(dir, ['translate', '--to', 'de'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('2 translated: write 2 values (marked as machine-translated), suggest 0.')
    const de = JSON.parse(await readFile(join(dir, 'src/locales/de.json'), 'utf8'))
    expect(de.nav.about).toBe('[de] About')
    expect(de.pages.about.title).toBe('[de] About us')
    expect(await readFile(join(dir, '.x18n/reviews.yml'), 'utf8')).toContain('translator: fake')

    const preview = await x18n(dir, [
      'review',
      'approve',
      '--machine',
      '--dry-run',
    ])
    expect(preview.stdout).toBe('Would approve 2 messages:\n  nav.about  de  "[de] About"  (fake)\n  pages.about.title  de  "[de] About us"  (fake)\n')
    const approve = json(await x18n(dir, [
      'review',
      'approve',
      '--machine',
      '--author',
      'Ada',
      '--json',
    ]))
    expect(approve.data.approved).toHaveLength(2)
    expect(approve.data.applied).toBe(true)
    expect(json(await x18n(dir, [
      'review',
      'approve',
      '--machine',
      '--json',
    ])).data.approved).toEqual([])
    const batch = await x18n(dir, ['review', 'approve', '--locale', 'de'])
    expect(batch.code).toBe(1)
    expect(batch.stderr).toContain('pass <key>')
  })

  it('translate fails with a coded error when no translator is configured', async () => {
    const dir = await fixture('vue-i18n')
    const result = await x18n(dir, ['translate', '--to', 'de', '--json'])
    expect(result.code).toBe(1)
    expect(json(result).errors[0]).toMatchObject({ name: 'X18N6001', why: 'No translator for de' })
  })

  it('keeps the JSON contract of every read command', async () => {
    const dir = await fixture('vue-i18n')
    const name = basename(dir)
    for (const args of [
      ['status'],
      ['keys', '--values'],
      ['get', 'app.greeting'],
      ['search', 'my app'],
      ['usages'],
      ['locales'],
      ['check'],
      ['review', 'list'],
      ['delete', '--unused', '--dry-run'],
      [
        'prompt',
        'translate',
        '--to',
        'de',
        '--format',
        'json',
      ],
    ]) {
      const result = await x18n(dir, [...args, '--json'])
      expect(result.stdout.replaceAll(name, '<fixture>')).toMatchSnapshot(args.join(' '))
    }
  }, 60_000)
})
