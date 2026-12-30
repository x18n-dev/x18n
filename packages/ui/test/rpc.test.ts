import type { Workspace } from '@x18n/node'
import type { UiEditOp } from '@x18n/ui'
import type { DevframeNodeContext } from 'devframe'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadWorkspace } from '@x18n/node'
import { createX18nDevframe } from '@x18n/ui'
import { createHostContext } from 'devframe/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const fixtures = fileURLToPath(new URL('../../../test/fixtures/', import.meta.url))
let root: string
let workspace: Workspace
let ctx: DevframeNodeContext
let project: string

/** What the client receives: JSON drops `undefined` fields. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

async function uiContext(ws: Workspace): Promise<DevframeNodeContext> {
  const context = await createHostContext({
    cwd: ws.root,
    mode: 'dev',
    host: {
      mountStatic: () => {},
      resolveOrigin: () => 'http://localhost',
      getStorageDir: () => join(ws.root, '.devframe'),
    },
  })
  await createX18nDevframe(ws.projects).setup(context)
  return context
}

async function withLayers(files: Record<string, string>, run: (context: DevframeNodeContext, name: string, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'x18n-layer-rpc-'))
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), content)
  }
  const ws = await loadWorkspace({ cwd: dir, cache: false })
  try {
    const context = await uiContext(ws)
    await run(context, ws.projects[0]!.name, dir)
  }
  finally {
    ws.projects.forEach(p => p.project.dispose())
    await rm(dir, { recursive: true, force: true })
  }
}

const pkg = JSON.stringify({
  dependencies: { 'vue-i18n': '*' },
})

function layerFiles(): Record<string, string> {
  return {
    'package.json': pkg,
    'src/locales/en.json': JSON.stringify({
      'title': 'Shared title',
      'dead': 'Shared dead',
      'ghost': 'Shared ghost',
      'shared-only': 'Shared only',
    }),
    'src/locales/de.json': JSON.stringify({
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

beforeAll(async () => {
  // A fixed directory name keeps the project name (and the snapshots) stable.
  root = join(await mkdtemp(join(tmpdir(), 'x18n-ui-')), 'vue-i18n')
  await cp(join(fixtures, 'vue-i18n'), root, { recursive: true })
  workspace = await loadWorkspace({ cwd: root, cache: false })
  project = workspace.projects[0]!.name
  ctx = await uiContext(workspace)
})

afterAll(async () => {
  workspace.projects.forEach(p => p.project.dispose())
  await rm(join(root, '..'), { recursive: true, force: true })
})

describe('rpc functions', () => {
  it('summarizes projects', async () => {
    expect(wire(await ctx.rpc.invokeLocal('x18n:project'))).toMatchSnapshot()
  })

  it('lists keys with values and flags', async () => {
    expect(wire(await ctx.rpc.invokeLocal('x18n:keys', { project }))).toMatchSnapshot()
  })

  it('lists missing keys with the layer that uses them', async () => {
    const table = await ctx.rpc.invokeLocal('x18n:keys', { project })
    expect(table.rows.find(row => row.key === 'app.titel')).toMatchObject({
      key: 'app.titel',
      missingKey: true,
      values: {},
      unused: false,
      diagnostics: 1,
    })
    expect(table.rows.find(row => row.key === 'app.titel')?.missing).toEqual(['en', 'de'])
    expect(table.sourceFiles?.find(file => file.path === 'src/App.vue')?.messages).toContainEqual({ key: 'app.titel' })
  })

  it('groups definite keys by source file, including plural forms and files without a definite match', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'x18n-source-files-'))
    await cp(join(fixtures, 'i18next'), dir, { recursive: true })
    await writeFile(join(dir, 'src/App.tsx'), [
      'i18next.t("common:item", { count: 1 })',
      'i18next.t("common:item", { count: 2 })',
      'i18next.t("common:save")',
      'i18next.t(key)',
    ].join('\n'))
    // eslint-disable-next-line no-template-curly-in-string -- the fixture contains a dynamic key
    await writeFile(join(dir, 'src/Dynamic.ts'), 'i18next.t(`common:item_${suffix}`)')
    await writeFile(join(dir, 'src/Undefined.ts'), 'i18next.t("common:absent")')
    const ws = await loadWorkspace({ cwd: dir, cache: false })
    try {
      const context = await uiContext(ws)
      const table = await context.rpc.invokeLocal('x18n:keys', {})
      expect(table.sourceFiles).toEqual([
        {
          path: 'src/App.tsx',
          messages: [
            { key: 'common:item_one' },
            { key: 'common:item_other' },
            { key: 'common:save' },
          ],
          dynamic: true,
        },
        { path: 'src/Dynamic.ts', messages: [], dynamic: true },
        {
          path: 'src/Undefined.ts',
          messages: [
            { key: 'common:absent' },
          ],
          dynamic: false,
        },
      ])
    }
    finally {
      ws.projects.forEach(p => p.project.dispose())
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('details one key with usages and diagnostics', async () => {
    expect(wire(await ctx.rpc.invokeLocal('x18n:key', { project, key: 'app.greeting' }))).toMatchSnapshot()
    expect(await ctx.rpc.invokeLocal('x18n:key', { project, key: 'nope' })).toBeNull()
    const missing = await ctx.rpc.invokeLocal('x18n:key', { project, key: 'app.titel' })
    expect(missing).toMatchObject({
      key: 'app.titel',
      messages: [],
      usages: [
        { path: 'src/App.vue' },
      ],
      diagnostics: [
        {
          code: 'x18n:missing-key',
          fixes: [
            { title: 'Add "app.titel" to en' },
          ],
        },
      ],
    })
  })

  it('lists usages and the analysis', async () => {
    expect(wire(await ctx.rpc.invokeLocal('x18n:usages', { project }))).toMatchSnapshot()
    expect(wire(await ctx.rpc.invokeLocal('x18n:analysis', { project }))).toMatchSnapshot()
  })

  it('pages diagnostics, errors first, filtered by code and locale', async () => {
    const all = await ctx.rpc.invokeLocal('x18n:diagnostics', { project, page: 0 })
    expect(wire(all)).toMatchSnapshot()
    expect(all.total).toBe(all.byCode.reduce((sum, c) => sum + c.count, 0))
    expect(all.items.length).toBe(Math.min(all.total, all.pageSize))
    const severities = all.items.map(d => d.severity === 'error')
    expect(severities).toEqual(severities.toSorted((a, b) => Number(b) - Number(a)))

    const code = all.byCode[0]!.code
    const byCode = await ctx.rpc.invokeLocal('x18n:diagnostics', {
      project,
      codes: [code],
      page: 0,
    })
    expect(byCode.total).toBe(all.byCode[0]!.count)
    expect(byCode.items.every(d => d.code === code)).toBe(true)
    // Counts stay those of every code, so the page can offer the others.
    expect(byCode.byCode).toEqual(all.byCode)

    const locale = all.items.find(d => d.locale !== undefined)!.locale!
    const inLocale = await ctx.rpc.invokeLocal('x18n:diagnostics', { project, locale, page: 0 })
    expect(inLocale.items.length).toBeGreaterThan(0)
    expect(inLocale.items.every(d => d.locale === locale)).toBe(true)

    const past = await ctx.rpc.invokeLocal('x18n:diagnostics', { project, page: 1 })
    expect(past.items).toEqual([])
    expect(past.total).toBe(all.total)
    await expect(ctx.rpc.invokeLocal('x18n:diagnostics', { project, page: -1 })).rejects.toThrow()
  })

  it('explains the project', async () => {
    expect(wire(await ctx.rpc.invokeLocal('x18n:explain'))).toMatchSnapshot()
  })

  it('builds the translate prompt', async () => {
    expect(wire(await ctx.rpc.invokeLocal('x18n:translate-prompt', { project, locale: 'de' }))).toMatchSnapshot()
  })

  it('lists versioned generated selections', async () => {
    expect(wire(await ctx.rpc.invokeLocal('x18n:extract-selections', { project }))).toMatchSnapshot()
  })

  it('lists extraction candidates', async () => {
    expect(wire(await ctx.rpc.invokeLocal('x18n:extract-candidates', { project }))).toMatchSnapshot()
  })

  it('rejects invalid input', async () => {
    // @ts-expect-error a client may send anything; the schema rejects it
    await expect(ctx.rpc.invokeLocal('x18n:key', { project })).rejects.toThrow()
  })

  it('plans, refuses placeholder problems, then applies and bumps the shared state', async () => {
    const state = await ctx.rpc.sharedState.get('x18n:state')
    const ops = [
      {
        type: 'set',
        key: 'app.greeting',
        locale: 'de',
        value: 'Hallo',
      },
    ] as const
    expect(wire(await ctx.rpc.invokeLocal('x18n:plan', {
      project,
      ops: [...ops],
    }))).toMatchSnapshot()
    expect((await ctx.rpc.invokeLocal('x18n:apply', {
      project,
      ops: [...ops],
    })).applied).toBe(false)
    const applied = await ctx.rpc.invokeLocal('x18n:apply', {
      project,
      ops: [
        {
          type: 'set',
          key: 'app.greeting',
          locale: 'de',
          value: 'Hallo {name}',
        },
      ],
    })
    expect(applied.applied).toBe(true)
    expect(JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')).app.greeting).toBe('Hallo {name}')
    await expect.poll(() => state.value().revision).toBeGreaterThan(0)
    expect(state.value().changedKeys).toContain('app.greeting')
  })

  it('applies a missing-key fix and keeps replace: false', async () => {
    await withLayers({
      'package.json': pkg,
      'src/locales/en.json': JSON.stringify({ parent: 'Parent' }),
      'src/App.vue': `<template>\n  <p>{{ $t('parent.child') }}</p>\n  <p>{{ $t('fresh.key') }}</p>\n</template>\n`,
    }, async (context, name, dir) => {
      const detail = await context.rpc.invokeLocal('x18n:key', { project: name, key: 'fresh.key' })
      const fix = detail!.diagnostics[0]!.fixes[0]!
      expect(fix.ops[0]).toMatchObject({
        type: 'set',
        key: 'fresh.key',
        locale: 'en',
        value: '',
        replace: false,
      })
      const applied = await context.rpc.invokeLocal('x18n:apply', {
        project: name,
        ops: fix.ops.filter((op): op is UiEditOp => op.type !== 'extract' && op.type !== 'format'),
      })
      expect(applied.applied).toBe(true)
      expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8')).fresh.key).toBe('')

      const conflict = await context.rpc.invokeLocal('x18n:key', { project: name, key: 'parent.child' })
      const conflictFix = conflict!.diagnostics[0]!.fixes[0]!
      const skipped = await context.rpc.invokeLocal('x18n:apply', {
        project: name,
        ops: conflictFix.ops.filter((op): op is UiEditOp => op.type !== 'extract' && op.type !== 'format'),
      })
      expect(skipped.applied).toBe(true)
      expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8')).parent).toBe('Parent')
    })
  })

  it('details and fixes a missing key in a file layer', async () => {
    await withLayers({
      'package.json': pkg,
      'src/locales/en.json': JSON.stringify({ title: 'Shared title' }),
      'src/Banner.vue': `<script setup lang="ts">\nimport { useI18n } from 'vue-i18n'\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template>\n  <p>{{ t('absent') }}</p>\n</template>\n<i18n locale="en">{ "title": "Block title" }</i18n>\n`,
    }, async (context, name, dir) => {
      const analysis = await context.rpc.invokeLocal('x18n:analysis', { project: name })
      expect(analysis.undefinedUsages.find(u => u.key === 'absent')).toMatchObject({
        file: 'src/Banner.vue',
        fixes: [
          {
            ops: [
              { type: 'set', file: 'src/Banner.vue' },
            ],
          },
        ],
      })
      const table = await context.rpc.invokeLocal('x18n:keys', { project: name })
      expect(table.rows.find(row => row.key === 'absent')).toMatchObject({
        key: 'absent',
        file: 'src/Banner.vue',
        missingKey: true,
        values: {},
        missing: ['en'],
      })
      const detail = await context.rpc.invokeLocal('x18n:key', { project: name, key: 'absent', file: 'src/Banner.vue' })
      expect(detail).toMatchObject({
        key: 'absent',
        file: 'src/Banner.vue',
        messages: [],
        usages: [
          { path: 'src/Banner.vue' },
        ],
      })
      const fix = detail!.diagnostics[0]!.fixes[0]!
      const applied = await context.rpc.invokeLocal('x18n:apply', {
        project: name,
        ops: fix.ops.filter((op): op is UiEditOp => op.type !== 'extract' && op.type !== 'format'),
      })
      expect(applied.applied).toBe(true)
      expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).toContain('absent')
    })
  })
})

describe('agent tools', () => {
  it('names the tools for MCP', () => {
    expect(ctx.agent.list().tools.map(t => ({
      id: t.id,
      safety: t.safety,
      description: t.description,
      inputSchema: t.inputSchema,
    }))).toMatchSnapshot()
  })

  it('reports status, keys, check and the translate prompt', async () => {
    expect(wire(await ctx.agent.invoke('x18n:status', {}))).toMatchSnapshot()
    expect(wire(await ctx.agent.invoke('x18n:keys', { missing: 'de', values: true, limit: 2 }))).toMatchSnapshot()
    expect(wire(await ctx.agent.invoke('x18n:search', { query: 'welcome' }))).toMatchSnapshot()
    expect(wire(await ctx.agent.invoke('x18n:check', {
      only: ['x18n:missing-translation'],
    }))).toMatchSnapshot()
    expect(wire(await ctx.agent.invoke('x18n:usages', { key: 'nav.home' }))).toMatchSnapshot()
    expect(wire(await ctx.agent.invoke('x18n:get', { key: 'nav.home' }))).toMatchSnapshot()
    await expect(ctx.agent.invoke('x18n:get', { key: 'nope' })).rejects.toThrow('Key not found')
  })

  it('rejects a page size that would not advance the cursor', async () => {
    for (const limit of [0, -1, 1.5]) {
      await expect(ctx.agent.invoke('x18n:keys', { limit })).rejects.toThrow(/Expected >=1|Invalid integer/)
      await expect(ctx.agent.invoke('x18n:translate_prompt', { locale: 'de', limit })).rejects.toThrow(/Expected >=1|Invalid integer/)
    }
  })

  it('finds the stored message behind rendered text with matchTemplates', async () => {
    const query = { query: 'Hello Ada', exact: true }
    expect(await ctx.agent.invoke('x18n:search', query)).toMatchObject({ total: 0, matches: [] })
    expect(await ctx.agent.invoke('x18n:search', { ...query, matchTemplates: true })).toMatchObject({
      total: 1,
      matches: [
        {
          key: 'app.greeting',
          locale: 'en',
          value: 'Hello {name}',
          usages: [
            { path: 'src/App.vue' },
          ],
        },
      ],
    })
  })

  it('returns placeholder problems instead of writing', async () => {
    const before = await readFile(join(root, 'src/locales/de.json'), 'utf8')
    expect(wire(await ctx.agent.invoke('x18n:set_messages', {
      messages: {
        de: { 'app.greeting': 'Hallo' },
      },
    }))).toMatchSnapshot()
    expect(await readFile(join(root, 'src/locales/de.json'), 'utf8')).toBe(before)
    const written = await ctx.agent.invoke('x18n:set_messages', {
      messages: {
        de: { 'nav.about': 'Über uns' },
      },
    })
    expect(written).toMatchObject({
      applied: true,
      keys: ['nav.about'],
    })
    expect(JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')).nav.about).toBe('Über uns')
  })

  it('plans a rename and applies it on confirm', async () => {
    expect(wire(await ctx.agent.invoke('x18n:rename_key', { from: 'unused', to: 'gone' }))).toMatchSnapshot()
    expect(JSON.parse(await readFile(join(root, 'src/locales/en.json'), 'utf8')).unused).toBe('Nobody uses me')
    expect(await ctx.agent.invoke('x18n:rename_key', { from: 'unused', to: 'gone', confirm: true })).toMatchObject({ applied: true })
    expect(JSON.parse(await readFile(join(root, 'src/locales/en.json'), 'utf8')).gone).toBe('Nobody uses me')
  })

  it('deletes on confirm only', async () => {
    expect(await ctx.agent.invoke('x18n:delete_key', { key: 'gone' })).toMatchObject({ applied: false })
    expect(await ctx.agent.invoke('x18n:delete_key', { key: 'gone', confirm: true })).toMatchObject({ applied: true })
    expect(JSON.parse(await readFile(join(root, 'src/locales/en.json'), 'utf8')).gone).toBeUndefined()
  })

  it('plans an extraction', async () => {
    expect(wire(await ctx.agent.invoke('x18n:extract_plan', {}))).toMatchSnapshot()
  })

  it('plans the bulk delete of unused keys, and deletes them on confirm', async () => {
    const plan = wire(await ctx.agent.invoke('x18n:delete_unused_keys', {}))
    expect(plan).toMatchSnapshot()
    expect(plan).toMatchObject({
      applied: false,
      keys: ['linked'],
      kept: [],
    })
    expect(JSON.parse(await readFile(join(root, 'src/locales/en.json'), 'utf8')).linked).toBeDefined()
    const done = await ctx.rpc.invokeLocal('x18n:delete-unused', { project, confirm: true })
    expect(done).toMatchObject({
      applied: true,
      deleted: [
        { key: 'linked' },
      ],
    })
    expect(JSON.parse(await readFile(join(root, 'src/locales/en.json'), 'utf8')).linked).toBeUndefined()
    expect(await ctx.agent.invoke('x18n:delete_unused_keys', {})).toMatchObject({ keys: [], deleted: [] })
  })
})

describe('reviews', () => {
  it('adds reviews through apply and the agent tool, and lists them on the key, the grid and the summary', async () => {
    const applied = await ctx.rpc.invokeLocal('x18n:apply', {
      project,
      ops: [
        {
          type: 'review',
          key: 'app.title',
          locale: 'de',
          review: 'suggestion',
          suggestion: 'Meine Anwendung',
        },
      ],
    })
    expect(applied).toMatchObject({
      applied: true,
      changes: [
        { type: 'create', path: '.x18n/reviews.yml' },
      ],
    })
    expect(await ctx.agent.invoke('x18n:review', {
      key: 'app.title',
      locale: 'de',
      review: 'request-change',
      text: 'Too literal',
    })).toMatchObject({ applied: true })

    const threads = await ctx.rpc.invokeLocal('x18n:reviews', { project, open: true })
    expect(threads).toMatchObject([
      {
        key: 'app.title',
        locale: 'de',
        state: 'changes-requested',
        comments: [
          { type: 'suggestion', suggestion: 'Meine Anwendung' },
          { type: 'request-change', text: 'Too literal' },
        ],
      },
    ])
    expect((await ctx.rpc.invokeLocal('x18n:key', { project, key: 'app.title' }))?.reviews).toEqual(threads)
    expect((await ctx.rpc.invokeLocal('x18n:keys', { project })).rows.find(r => r.key === 'app.title')?.reviews).toEqual({ de: 'changes-requested' })
    expect((await ctx.rpc.invokeLocal('x18n:project')).projects[0]?.reviews).toBe(1)
    expect(await ctx.agent.invoke('x18n:reviews', { open: true })).toEqual({ threads })

    await ctx.rpc.invokeLocal('x18n:apply', {
      project,
      ops: [
        { type: 'apply-suggestion', id: threads[0]!.comments[0]!.id },
        { type: 'resolve-review', id: threads[0]!.comments[1]!.id },
      ],
    })
    expect(JSON.parse(await readFile(join(root, 'src/locales/de.json'), 'utf8')).app.title).toBe('Meine Anwendung')
    expect(await ctx.rpc.invokeLocal('x18n:reviews', { project, open: true })).toEqual([])
  })
  it('reviews and marks a component block through the edit ops', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'x18n-file-layer-'))
    await mkdir(join(dir, 'src/locales'), { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      dependencies: { 'vue-i18n': '*' },
    }))
    await writeFile(join(dir, 'src/locales/en.json'), '{ "title": "App", "dead": "Shared dead" }\n')
    await writeFile(join(dir, 'src/Banner.vue'), `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('title') }}</p>
</template>

<i18n locale="en">
{ "title": "Sale", "dead": "Block dead" }
</i18n>
<i18n locale="de">
{ "title": "Ausverkauf alt", "dead": "Block tot" }
</i18n>
`)
    await writeFile(join(dir, 'src/Global.vue'), `<template>\n  <p>{{ $t('title') }}</p>\n  <p>{{ $t('dead') }}</p>\n</template>\n`)
    await writeFile(join(dir, 'src/BlockOnly.vue'), `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('block-only') }}</p>
</template>

<i18n locale="en">
{ "block-only": "Only in this block" }
</i18n>
`)
    await writeFile(join(dir, 'src/Missing.vue'), `<template>\n  <p>{{ $t('block-only') }}</p>\n</template>\n`)
    const ws = await loadWorkspace({ cwd: dir, cache: false })
    const context = await createHostContext({
      cwd: dir,
      mode: 'dev',
      host: {
        mountStatic: () => {},
        resolveOrigin: () => 'http://localhost',
        getStorageDir: () => join(dir, '.devframe'),
      },
    })
    try {
      await createX18nDevframe(ws.projects).setup(context)
      const name = ws.projects[0]!.name
      const applied = await context.rpc.invokeLocal('x18n:apply', {
        project: name,
        ops: [
          {
            type: 'review',
            key: 'title',
            locale: 'de',
            review: 'suggestion',
            suggestion: 'Ausverkauf',
            file: 'src/Banner.vue',
          },
          {
            type: 'mark-fresh',
            key: 'title',
            locales: ['de'],
            file: 'src/Banner.vue',
          },
        ],
      })
      expect(applied).toMatchObject({ applied: true })
      const threads = wire(await context.rpc.invokeLocal('x18n:reviews', { project: name, key: 'title' })) as { key: string, file?: string, comments: { id: string }[] }[]
      expect(threads).toMatchObject([
        {
          key: 'title',
          file: 'src/Banner.vue',
        },
      ])
      await context.rpc.invokeLocal('x18n:apply', {
        project: name,
        ops: [
          {
            type: 'apply-suggestion',
            id: threads[0]!.comments[0]!.id,
          },
        ],
      })
      // The block takes the value; the shared file keeps its own message.
      expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).toContain('Ausverkauf')
      expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8'))).toEqual({ title: 'App', dead: 'Shared dead' })
      const yaml = await readFile(join(dir, '.x18n/reviews.yml'), 'utf8')
      expect(yaml).toContain('files:')
      expect(yaml).toContain('src/Banner.vue:')
      // The detail query names the file, and counts the calls that resolve to each layer.
      const detail = wire(await context.rpc.invokeLocal('x18n:key', {
        project: name,
        key: 'title',
        file: 'src/Banner.vue',
      })) as { key: string, file?: string, usages: { path: string }[], otherUsages: { file?: string, usages: { path: string }[] }[] }
      expect(detail).toMatchObject({
        key: 'title',
        file: 'src/Banner.vue',
      })
      expect(detail.usages.map(usage => usage.path)).toEqual(['src/Banner.vue'])
      expect(detail.otherUsages).toMatchObject([
        {
          usages: [
            { path: 'src/Global.vue' },
          ],
        },
      ])
      expect(detail.otherUsages[0]!.file).toBeUndefined()
      const sharedDetail = wire(await context.rpc.invokeLocal('x18n:key', {
        project: name,
        key: 'title',
      })) as { usages: { path: string }[], otherUsages: { file?: string, usages: { path: string }[] }[] }
      expect(sharedDetail.usages.map(usage => usage.path)).toEqual(['src/Global.vue'])
      expect(sharedDetail.otherUsages).toMatchObject([
        {
          file: 'src/Banner.vue',
          usages: [
            { path: 'src/Banner.vue' },
          ],
        },
      ])
      // A call whose key is defined in no layer belongs to no message list.
      const blockOnly = wire(await context.rpc.invokeLocal('x18n:key', {
        project: name,
        key: 'block-only',
        file: 'src/BlockOnly.vue',
      })) as { usages: { path: string }[], otherUsages: unknown[] }
      expect(blockOnly.usages.map(usage => usage.path)).toEqual(['src/BlockOnly.vue'])
      expect(blockOnly.otherUsages).toEqual([])
      // Unused is per message: the block's dead key is unused, the shared one is read by Global.vue.
      const analysis = wire(await context.rpc.invokeLocal('x18n:analysis', { project: name })) as { unusedMessages: { key: string, file?: string }[] }
      expect(analysis.unusedMessages).toEqual([
        { key: 'dead', file: 'src/Banner.vue' },
      ])
      const unusedPlan = wire(await context.rpc.invokeLocal('x18n:delete-unused', { project: name })) as { deleted: { key: string, file?: string, messages: { locale: string }[] }[], kept: unknown[] }
      expect(unusedPlan.deleted).toMatchObject([
        {
          key: 'dead',
          file: 'src/Banner.vue',
        },
      ])
      expect(unusedPlan.kept).toEqual([])
      await context.rpc.invokeLocal('x18n:delete-unused', {
        project: name,
        confirm: true,
      })
      // The shared dead message keeps its value and its call.
      expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8'))).toEqual({ title: 'App', dead: 'Shared dead' })
      expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).not.toContain('Block dead')
      // The agent's batch write names the file too.
      await context.agent.invoke('x18n:set_messages', {
        file: 'src/Banner.vue',
        messages: {
          de: { title: 'Neu' },
        },
      })
      expect(await readFile(join(dir, 'src/Banner.vue'), 'utf8')).toContain('Neu')
      expect(JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8'))).toEqual({ title: 'App', dead: 'Shared dead' })
      // The agent tool names the same file.
      await context.agent.invoke('x18n:review', {
        key: 'title',
        locale: 'de',
        review: 'comment',
        text: 'Note',
        file: 'src/Banner.vue',
      })
      const after = wire(await context.rpc.invokeLocal('x18n:reviews', { project: name, key: 'title' })) as { file?: string, comments: unknown[] }[]
      expect(after[0]!.comments).toHaveLength(2)
      // The review and usage filters name the layer too.
      expect(wire(await context.rpc.invokeLocal('x18n:reviews', {
        project: name,
        key: 'title',
        file: 'src/Banner.vue',
      }))).toHaveLength(1)
      expect(await context.rpc.invokeLocal('x18n:reviews', {
        project: name,
        key: 'title',
        file: 'src/Other.vue',
      })).toEqual([])
      expect(wire(await context.rpc.invokeLocal('x18n:usages', {
        project: name,
        key: 'title',
        file: 'src/Banner.vue',
      }))).toHaveLength(1)
      expect(await context.rpc.invokeLocal('x18n:usages', {
        project: name,
        key: 'title',
        file: 'src/Other.vue',
      })).toEqual([])
    }
    finally {
      ws.projects.forEach(p => p.project.dispose())
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('local message layers', () => {
  it('counts one key row per message layer in the summary', async () => {
    await withLayers(layerFiles(), async (context, name) => {
      const list = wire(await context.rpc.invokeLocal('x18n:project')) as {
        projects: { name: string, keys: number, sharedKeys: number, scopedKeys: number, usages: number, sharedUsages: number, scopedUsages: number }[]
      }
      const table = wire(await context.rpc.invokeLocal('x18n:keys', { project: name })) as { rows: unknown[] }
      expect(table.rows).toHaveLength(9)
      const summary = list.projects.find(p => p.name === name)!
      expect(summary).toMatchObject({
        keys: table.rows.length,
        sharedKeys: 4,
        scopedKeys: 5,
        usages: 7,
        sharedUsages: 2,
        scopedUsages: 5,
      })
    })
  })

  it('lists one row per message with its own unused and diagnostic state', async () => {
    await withLayers(layerFiles(), async (context, name) => {
      const table = wire(await context.rpc.invokeLocal('x18n:keys', { project: name })) as {
        rows: { key: string, file?: string, values: Record<string, string>, unused: boolean, diagnostics: number }[]
      }
      expect(table.rows.filter(row => row.key === 'title').map(row => [row.file, row.values])).toEqual([
        [
          undefined,
          { en: 'Shared title', de: 'Geteilter Titel' },
        ],
        [
          'src/Banner.vue',
          { en: 'Block title', de: 'Block-Titel' },
        ],
        [
          'src/Footer.vue',
          { en: 'Footer title', de: 'Footer-Titel' },
        ],
      ])
      const row = (key: string, file?: string) => table.rows.find(r => r.key === key && r.file === file)!
      expect(row('dead')).toMatchObject({ unused: false, diagnostics: 0 })
      expect(row('dead', 'src/Banner.vue')).toMatchObject({ unused: true, diagnostics: 1 })
      expect(row('dead', 'src/Footer.vue')).toMatchObject({ unused: true, diagnostics: 1 })
      expect(row('ghost')).toMatchObject({ unused: true, diagnostics: 1 })
      expect(row('ghost', 'src/Banner.vue')).toMatchObject({ unused: false, diagnostics: 0 })
      expect(row('shared-only')).toMatchObject({ unused: false, diagnostics: 0 })
      expect(table.rows.filter(r => r.key === 'shared-only')).toHaveLength(1)
    })
  })

  it('keeps both messages when a file reads the same key from two layers', async () => {
    const file = 'src/Both.vue'
    await withLayers({
      ...layerFiles(),
      [file]: `<script setup>
const { t } = useI18n({ useScope: 'local' })
</script>
<template>{{ t('title') }} {{ t('title') }} {{ $t('title') }} {{ t('shared-only') }}</template>
<i18n locale="en">{ "title": "Local title" }</i18n>`,
    }, async (context, name) => {
      const table = await context.rpc.invokeLocal('x18n:keys', { project: name })
      expect(table.sourceFiles?.find(source => source.path === file)?.messages).toEqual([
        { key: 'shared-only' },
        { key: 'title' },
        { key: 'title', file },
      ])
    })
  })

  it('names the message each call resolves to in x18n:usages', async () => {
    await withLayers(layerFiles(), async (context, name) => {
      interface Usage { key: string, path: string, messageFile?: string }
      const usages = wire(await context.rpc.invokeLocal('x18n:usages', { project: name })) as Usage[]
      const of = (key: string, path?: string) => usages.filter(u => u.key === key && (path === undefined || u.path === path))
      expect(of('title', 'src/Banner.vue')).toEqual([
        expect.objectContaining({ messageFile: 'src/Banner.vue' }),
        expect.objectContaining({ messageFile: 'src/Banner.vue' }),
      ])
      expect(of('title', 'src/Footer.vue')).toEqual([
        expect.objectContaining({ messageFile: 'src/Footer.vue' }),
      ])
      expect(of('title', 'src/Global.vue')[0]!.messageFile).toBeUndefined()
      // The block lacks shared-only, so the call falls back to the shared message.
      const fallback = of('shared-only', 'src/Banner.vue')
      expect(fallback).toHaveLength(1)
      expect(fallback[0]!.messageFile).toBeUndefined()
      expect(wire(await context.rpc.invokeLocal('x18n:usages', {
        project: name,
        key: 'title',
        file: 'src/Banner.vue',
      }))).toHaveLength(2)
      expect(wire(await context.rpc.invokeLocal('x18n:usages', {
        project: name,
        key: 'shared-only',
        file: 'src/Banner.vue',
      }))).toHaveLength(1)
    })
  })

  it('groups the other layers of a key and scopes its diagnostics', async () => {
    await withLayers(layerFiles(), async (context, name) => {
      interface Detail {
        key: string
        file?: string
        usages: { path: string }[]
        otherUsages: { file?: string, usages: { path: string }[] }[]
        diagnostics: { code: string, file?: string }[]
      }
      const block = wire(await context.rpc.invokeLocal('x18n:key', {
        project: name,
        key: 'title',
        file: 'src/Banner.vue',
      })) as Detail
      expect(block.usages).toHaveLength(2)
      expect(block.otherUsages.map(group => [
        group.file,
        group.usages.map(u => u.path),
      ])).toEqual([
        [
          undefined,
          ['src/Global.vue'],
        ],
        [
          'src/Footer.vue',
          ['src/Footer.vue'],
        ],
      ])
      const shared = wire(await context.rpc.invokeLocal('x18n:key', {
        project: name,
        key: 'title',
      })) as Detail
      expect(shared.usages).toHaveLength(1)
      expect(shared.otherUsages.map(group => [group.file, group.usages.length])).toEqual([
        ['src/Banner.vue', 2],
        ['src/Footer.vue', 1],
      ])
      const dead = wire(await context.rpc.invokeLocal('x18n:key', {
        project: name,
        key: 'dead',
        file: 'src/Banner.vue',
      })) as Detail
      expect(dead.diagnostics.map(d => [d.code, d.file])).toEqual([
        ['x18n:unused-key', 'src/Banner.vue'],
      ])
      const sharedDead = wire(await context.rpc.invokeLocal('x18n:key', {
        project: name,
        key: 'dead',
      })) as Detail
      expect(sharedDead.diagnostics).toEqual([])
    })
  })

  it('shows a duplicate inside one component on that file\'s row and detail', async () => {
    await withLayers({
      'package.json': pkg,
      'src/Hello.vue': `<script setup lang="ts">\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('dup') }}</p></template>\n<i18n locale="en">{ "dup": "A" }</i18n>\n<i18n locale="en">{ "dup": "B" }</i18n>\n`,
    }, async (context, name) => {
      const table = wire(await context.rpc.invokeLocal('x18n:keys', { project: name })) as {
        rows: { key: string, file?: string, diagnostics: number }[]
      }
      expect(table.rows.filter(r => r.key === 'dup')).toEqual([
        expect.objectContaining({ file: 'src/Hello.vue', diagnostics: 1 }),
      ])
      const detail = wire(await context.rpc.invokeLocal('x18n:key', {
        project: name,
        key: 'dup',
        file: 'src/Hello.vue',
      })) as { diagnostics: { code: string, file?: string }[] }
      expect(detail.diagnostics.map(d => [d.code, d.file])).toContainEqual(['x18n:key-conflict', 'src/Hello.vue'])
    })
  })

  it('shows global and parent scope blocks as unread while calls resolve to shared', async () => {
    await withLayers({
      'package.json': pkg,
      'src/locales/en.json': JSON.stringify({ base: 'Base' }),
      'src/Global.vue': `<script setup lang="ts">\nconst { t } = useI18n({ useScope: 'global' })\n</script>\n<template><p>{{ t('base') }}</p><p>{{ t('only-global') }}</p></template>\n<i18n locale="en">{ "only-global": "Global block" }</i18n>\n`,
      'src/Parent.vue': `<script setup lang="ts">\nconst { t } = useI18n({ useScope: 'parent' })\n</script>\n<template><p>{{ t('base') }}</p><p>{{ t('only-parent') }}</p></template>\n<i18n locale="en">{ "only-parent": "Parent block" }</i18n>\n`,
    }, async (context, name) => {
      const table = wire(await context.rpc.invokeLocal('x18n:keys', { project: name })) as {
        rows: { key: string, file?: string, unused: boolean, missingKey?: boolean }[]
      }
      expect(table.rows.map(r => [
        r.key,
        r.file,
        r.unused,
        r.missingKey === true,
      ]).sort()).toEqual([
        ['base', undefined, false, false],
        ['only-global', undefined, false, true],
        [
          'only-global',
          'src/Global.vue',
          true,
          false,
        ],
        ['only-parent', undefined, false, true],
        [
          'only-parent',
          'src/Parent.vue',
          true,
          false,
        ],
      ])
      const usages = wire(await context.rpc.invokeLocal('x18n:usages', { project: name })) as { key: string, messageFile?: string }[]
      expect(usages.map(u => [u.key, u.messageFile])).toEqual([
        ['base', undefined],
        ['only-global', undefined],
        ['base', undefined],
        ['only-parent', undefined],
      ])
    })
  })

  it('reads a block message through the MCP get tool with file', async () => {
    await withLayers(layerFiles(), async (context, name) => {
      const block = wire(await context.agent.invoke('x18n:get', {
        key: 'title',
        project: name,
        file: 'src/Banner.vue',
      })) as { file?: string, messages: { locale: string, value: string }[] }
      expect(block.file).toBe('src/Banner.vue')
      expect(block.messages.find(m => m.locale === 'en')?.value).toBe('Block title')
      const shared = wire(await context.agent.invoke('x18n:get', {
        key: 'title',
        project: name,
      })) as { file?: string, messages: { locale: string, value: string }[] }
      expect(shared.file).toBeUndefined()
      expect(shared.messages.find(m => m.locale === 'en')?.value).toBe('Shared title')
    })
  })
})

describe('generated extraction RPC', () => {
  it('round-trips versioned selections, rejects stale context, and leaves raw apply available', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'x18n-selections-'))
    await mkdir(join(dir, 'src'))
    await mkdir(join(dir, 'locales'))
    await writeFile(join(dir, 'locales/en.json'), '{}')
    await writeFile(join(dir, 'src/App.vue'), '<template><h1>Welcome aboard</h1><p>Another heading</p></template>')
    await writeFile(join(dir, 'x18n.config.json'), JSON.stringify({
      presets: ['vue-i18n'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    }))
    const ws = await loadWorkspace({ cwd: dir, cache: false })
    try {
      const context = await uiContext(ws)
      const candidates = await context.rpc.invokeLocal('x18n:extract-selections', {})
      expect(wire(candidates)).toMatchSnapshot()
      expect(candidates).toHaveLength(2)
      expect(candidates[0]!.context).toMatch(/^\[2,/)
      const { path, range, original, context: token } = candidates[0]!
      const item = {
        path,
        range,
        original,
        context: token,
        key: 'page.$&',
      }
      await expect(context.rpc.invokeLocal('x18n:extract-selected', {
        items: [
          { ...item, context: 'stale' },
        ],
      })).rejects.toThrow()
      expect(await readFile(join(dir, 'locales/en.json'), 'utf8')).toBe('{}')
      const result = await context.rpc.invokeLocal('x18n:extract-selected', {
        items: [item],
      })
      expect(result.applied).toBe(true)
      expect(await readFile(join(dir, 'src/App.vue'), 'utf8')).toContain('$t(\'page.$&\')')
      await expect(context.rpc.invokeLocal('x18n:extract-selected', {
        items: [item],
      })).rejects.toThrow()
      const remaining = await context.rpc.invokeLocal('x18n:extract-candidates', {})
      expect(remaining).toHaveLength(1)
      await context.rpc.invokeLocal('x18n:extract-apply', {
        items: [
          { ...remaining[0]!, key: 'manual', replacement: '{{ custom() }}' },
        ],
      })
      expect(await readFile(join(dir, 'src/App.vue'), 'utf8')).toContain('{{ custom() }}')
    }
    finally {
      ws.projects.forEach(p => p.project.dispose())
      await rm(dir, { recursive: true, force: true })
    }
  })
})
