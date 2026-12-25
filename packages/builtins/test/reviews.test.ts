import type { EditOp, Format, HistoryProvider, KeyString, LocaleCode, MessageChange, Plugin, Project, ReviewEdit, UserConfig } from '@x18n/core'
import { renderPrompt } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { createTestProject, json } from './_utils'

const locales = {
  'locales/en.json': json({
    login: { title: 'Log in' },
    save: 'Save',
  }),
  'locales/de.json': json({
    login: { title: 'Einloggen' },
    save: 'Speichern',
  }),
}

const ada = { name: 'Ada', email: 'ada@example.com' }
const time = '2026-10-15T09:12:00.000Z'

async function setup(files: Record<string, string> = {}, config: UserConfig = {}): Promise<{ project: Project, files: Map<string, string> }> {
  return createTestProject({
    ...locales,
    ...files,
  }, {
    resources: [
      { pattern: 'locales/{locale}.json' },
    ],
    ...config,
  })
}

async function run(project: Project, ...ops: EditOp[]): Promise<void> {
  await project.apply(project.plan(ops))
}

function review(key: KeyString, locale: LocaleCode, type: Extract<EditOp, { type: 'review' }>['review'], extra: { text?: string, suggestion?: string, id: string }): EditOp {
  return {
    type: 'review',
    key,
    locale,
    review: type,
    author: ada,
    time,
    ...extra,
  }
}

describe('reviews', () => {
  it('keeps a block review in the file layer', async () => {
    const { project, files } = await setup({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('title') }}</p>
</template>

<i18n locale="en">
{ "title": "Sale" }
</i18n>
`,
    })
    await run(project, {
      type: 'review',
      key: 'title',
      locale: 'en',
      review: 'comment',
      text: 'Check this',
      id: 'cccccc',
      file: 'src/Banner.vue',
    })
    const yaml = files.get('.x18n/reviews.yml')!
    expect(yaml).toContain('files:')
    expect(yaml).toContain('src/Banner.vue:')
    // The review belongs to the block, so a filter that names only the key still finds it, and the thread says which file.
    expect(project.reviews({ key: 'title', file: 'src/Banner.vue' })).toHaveLength(1)
    expect(project.reviews({ key: 'title' }).map(thread => [thread.key, thread.file])).toEqual([
      ['title', 'src/Banner.vue'],
    ])
  })

  it('keeps the threads of the other layer when a delete names a file', async () => {
    const { project } = await setup({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('save') }}</p>
</template>

<i18n locale="en">
{ "save": "Save block" }
</i18n>
`,
    })
    await run(project, review('save', 'en', 'comment', { text: 'shared note', id: 'aaaaaa' }))
    await run(project, {
      type: 'review',
      key: 'save',
      locale: 'en',
      review: 'comment',
      text: 'block note',
      id: 'bbbbbb',
      author: ada,
      time,
      file: 'src/Banner.vue',
    })
    await run(project, {
      type: 'delete',
      key: 'save',
      locales: 'all',
      file: 'src/Banner.vue',
    })
    expect(project.message('save', 'en')?.value).toBe('Save')
    expect(project.message('save', 'en', 'src/Banner.vue')).toBeUndefined()
    // Only the deleted layer's thread goes: the shared `save` is still there, and so is its review.
    expect(project.reviews({ key: 'save' }).map(thread => [thread.file, thread.comments[0]?.text])).toEqual([
      [undefined, 'shared note'],
    ])
  })

  it('reports a change request on a block message with its file', async () => {
    const { project } = await setup({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('save') }}</p>
</template>

<i18n locale="en">
{ "save": "Save block" }
</i18n>
<i18n locale="de">
{ "save": "Block speichern" }
</i18n>
`,
    })
    await run(project, {
      type: 'review',
      key: 'save',
      locale: 'de',
      review: 'request-change',
      text: 'Use "Sichern".',
      id: 'cccccc',
      author: ada,
      time,
      file: 'src/Banner.vue',
    })
    const diagnostic = project.analyze().diagnostics.find(d => d.code === 'x18n:review-changes-requested')!
    expect(diagnostic).toMatchObject({
      key: 'save',
      file: 'src/Banner.vue',
      locale: 'de',
      location: { path: 'src/Banner.vue' },
    })
  })

  it('moves and deletes threads in every layer when no file is named', async () => {
    const { project } = await setup({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('save') }}</p>
</template>

<i18n locale="en">
{ "save": "Save block" }
</i18n>
<i18n locale="de">
{ "save": "Block speichern" }
</i18n>
`,
    })
    await run(project, review('save', 'de', 'comment', { text: 'shared note', id: 'aaaaaa' }))
    await run(project, {
      type: 'review',
      key: 'save',
      locale: 'de',
      review: 'comment',
      text: 'block note',
      id: 'bbbbbb',
      author: ada,
      time,
      file: 'src/Banner.vue',
    })
    expect(project.reviews({ key: 'save' }).map(t => [t.file, t.comments[0]?.text]).sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''))).toEqual([
      [undefined, 'shared note'],
      ['src/Banner.vue', 'block note'],
    ])

    await run(project, { type: 'rename', from: 'save', to: 'store' })
    expect(project.message('store', 'en', 'src/Banner.vue')?.value).toBe('Save block')
    expect(project.message('store', 'en')?.value).toBe('Save')
    expect(project.reviews({ key: 'store' }).map(t => [t.key, t.file]).sort((a, b) => (a[1] ?? '').localeCompare(b[1] ?? ''))).toEqual([
      ['store', undefined],
      ['store', 'src/Banner.vue'],
    ])
    expect(project.reviews({ key: 'save' })).toEqual([])

    await run(project, { type: 'delete', key: 'store' })
    expect(project.message('store', 'en', 'src/Banner.vue')).toBeUndefined()
    expect(project.message('store', 'en')).toBeUndefined()
    expect(project.reviews()).toEqual([])
  })

  it('applies a suggestion to the block message it names, not the shared one', async () => {
    const { project, files } = await setup({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('save') }}</p>
</template>

<i18n locale="de">
{ "save": "Block speichern" }
</i18n>
`,
    })
    await run(project, {
      type: 'review',
      key: 'save',
      locale: 'de',
      review: 'suggestion',
      suggestion: 'Sichern',
      id: 'dddddd',
      author: ada,
      time,
      file: 'src/Banner.vue',
    })
    await run(project, {
      type: 'apply-suggestion',
      id: 'dddddd',
    })
    expect(project.message('save', 'de', 'src/Banner.vue')?.value).toBe('Sichern')
    expect(project.message('save', 'de')?.value).toBe('Speichern')
    expect(files.get('locales/de.json')).toContain('Speichern')
  })

  it('marks a block message fresh in its own layer', async () => {
    const { project, files } = await setup({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('save') }}</p>
</template>

<i18n locale="en">
{ "save": "Save block" }
</i18n>
<i18n locale="de">
{ "save": "Block speichern" }
</i18n>
`,
    })
    await run(project, {
      type: 'mark-fresh',
      key: 'save',
      locales: ['de'],
      file: 'src/Banner.vue',
    })
    const data = parse(files.get('.x18n/reviews.yml')!) as {
      files?: Record<string, { sources?: Record<string, Record<string, string>> }>
      sources?: Record<string, Record<string, string>>
    }
    // The source record belongs to the block, and the shared layer records nothing.
    expect(data.files?.['src/Banner.vue']?.sources?.save?.de).toBeDefined()
    expect(data.sources?.save?.de).toBeUndefined()
  })

  it('clears stale-translation with mark-fresh --file on a src block', async () => {
    const day = 86_400_000
    const change = (at: number, value: string): MessageChange => ({ updatedAt: at * day, revision: `r${at}`, value })
    const history: HistoryProvider = {
      id: 'fake',
      async load() {
        return {
          changes: new Map(),
          files: new Map([
            [
              'src/components/Banner.vue',
              new Map([
                [
                  'title',
                  new Map([
                    [
                      'en',
                      change(5, 'Sale!'),
                    ],
                    [
                      'de',
                      change(2, 'Angebot'),
                    ],
                  ]),
                ],
              ]),
            ],
          ]),
        }
      },
    }
    const { project } = await setup({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      '.x18n/reviews.yml': 'x18n: 1\n',
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'
const { t } = useI18n({ useScope: 'local' })
</script>
<template><h2>{{ t('title') }}</h2></template>
<i18n locale="en" src="./Banner.en.json"></i18n>
<i18n locale="de" src="./Banner.de.json"></i18n>
`,
      'src/components/Banner.en.json': json({ title: 'Sale!' }),
      'src/components/Banner.de.json': json({ title: 'Angebot' }),
    }, {
      plugins: [
        {
          name: 'fake-history',
          histories: [history],
        },
      ],
    })
    await project.loadHistory()
    const stale = () => project.analyze().diagnostics.filter(d => d.code === 'x18n:stale-translation').map(d => [d.key, d.locale, d.file])
    expect(stale()).toEqual([
      ['title', 'de', 'src/components/Banner.vue'],
    ])
    await run(project, {
      type: 'mark-fresh',
      key: 'title',
      locales: ['de'],
      file: 'src/components/Banner.vue',
    })
    expect(stale()).toEqual([])
  })

  it('writes comments to .x18n/reviews.yml, sorted by key', async () => {
    const { project, files } = await setup()
    await run(project, review('save', 'de', 'comment', { text: 'Fine?', id: 'aaaaaa' }), review('login.title', 'de', 'request-change', { text: 'Too formal, use "Anmelden".', id: 'bbbbbb' }))
    expect(files.get('.x18n/reviews.yml')).toMatchInlineSnapshot(`
      "# yaml-language-server: $schema=https://x18n.dev/schema/reviews.json
      x18n: 1
      threads:
        login.title:
          de:
            - id: bbbbbb
              type: request-change
              author:
                name: Ada
                email: ada@example.com
              time: 2026-10-15T09:12:00.000Z
              text: Too formal, use "Anmelden".
        save:
          de:
            - id: aaaaaa
              type: comment
              author:
                name: Ada
                email: ada@example.com
              time: 2026-10-15T09:12:00.000Z
              text: Fine?
      "
    `)
    expect(project.reviews().map(t => [t.key, t.locale, t.state])).toEqual([
      ['login.title', 'de', 'changes-requested'],
      ['save', 'de', 'commented'],
    ])
    expect(project.get('save')?.reviews[0]?.comments[0]).toMatchObject({ id: 'aaaaaa', text: 'Fine?', stale: false })
  })

  it('fills in ids and times, and keeps them when planning again', async () => {
    const { project } = await setup()
    const plan = project.plan([
      {
        type: 'review',
        key: 'save',
        locale: 'de',
        review: 'comment',
        text: 'Hm',
      },
    ])
    const op = plan.ops[0]
    expect(op?.type === 'review' && op.id).toMatch(/^[a-z0-9]{6}$/)
    expect(op?.type === 'review' && op.time).toMatch(/^\d{4}-\d\d-\d\dT/)
    await project.apply(plan)
    expect(project.reviews()[0]?.comments[0]?.id).toBe(op?.type === 'review' && op.id)
  })

  it('marks an approval stale once the value changes', async () => {
    const { project } = await setup()
    await run(project, review('save', 'de', 'approve', { id: 'aaaaaa' }))
    expect(project.reviews()[0]).toMatchObject({
      state: 'approved',
      comments: [
        { value: 'Speichern', stale: false },
      ],
    })
    await run(project, {
      type: 'set',
      key: 'save',
      locale: 'de',
      value: 'Sichern',
    })
    expect(project.reviews()[0]).toMatchObject({
      state: 'stale-approval',
      comments: [
        { stale: true },
      ],
    })
  })

  it('applies a suggestion: sets the value and resolves it in one plan', async () => {
    const { project, files } = await setup()
    await run(project, review('login.title', 'de', 'suggestion', { suggestion: 'Anmelden', id: 'aaaaaa' }))
    expect(project.reviews()[0]?.state).toBe('suggested')
    const plan = project.plan([
      { type: 'apply-suggestion', id: 'aaaaaa' },
    ])
    expect(plan.changes.map(c => c.path)).toEqual(['locales/de.json', '.x18n/reviews.yml'])
    await project.apply(plan)
    expect(JSON.parse(files.get('locales/de.json')!).login.title).toBe('Anmelden')
    expect(project.reviews()[0]?.comments[0]?.resolved).toBe(true)
    expect(project.reviews({ open: true })).toEqual([])
    expect(() => project.plan([
      { type: 'apply-suggestion', id: 'aaaaaa' },
    ])).toThrow(expect.objectContaining({ code: 'X18N5005' }))
    expect(() => project.plan([
      { type: 'resolve-review', id: 'nope' },
    ])).toThrow(expect.objectContaining({ code: 'X18N5004' }))
  })

  it('moves threads with a rename and drops them with a delete', async () => {
    const { project } = await setup()
    await run(project, review('login.title', 'de', 'comment', { text: 'a', id: 'aaaaaa' }), review('save', 'de', 'comment', { text: 'b', id: 'bbbbbb' }))
    await run(project, { type: 'rename-prefix', from: 'login', to: 'auth' })
    expect(project.reviews().map(t => t.key)).toEqual(['auth.title', 'save'])
    await run(project, { type: 'delete', key: 'save' })
    expect(project.reviews().map(t => t.key)).toEqual(['auth.title'])
  })

  it('reports open change requests, with a fix that resolves them', async () => {
    const { project } = await setup()
    await run(project, review('save', 'de', 'request-change', { text: 'Use "Sichern".', id: 'aaaaaa' }))
    const diagnostic = project.analyze().diagnostics.find(d => d.code === 'x18n:review-changes-requested')!
    expect(diagnostic).toMatchObject({
      severity: 'info',
      key: 'save',
      locale: 'de',
      message: 'Change requested by Ada for "save" in de: Use "Sichern".',
      location: { path: 'locales/de.json' },
    })
    await project.apply(project.plan(diagnostic.fixes[0]!.ops))
    expect(project.analyze().diagnostics.some(d => d.code === 'x18n:review-changes-requested')).toBe(false)
  })

  it('rejects comments on unknown keys and suggestions without a value', async () => {
    const { project } = await setup()
    expect(() => project.plan([
      {
        type: 'review',
        key: 'nope',
        locale: 'de',
        review: 'comment',
      },
    ])).toThrow(expect.objectContaining({ code: 'X18N4006' }))
    expect(() => project.plan([
      {
        type: 'review',
        key: 'save',
        locale: 'de',
        review: 'suggestion',
      },
    ])).toThrow(expect.objectContaining({ code: 'X18N4008' }))
  })

  it('reports an unreadable review file and refuses to overwrite it', async () => {
    const { project } = await setup({ '.x18n/reviews.yml': 'x18n: 2\n' })
    expect(project.analyze().diagnostics.find(d => d.location?.path === '.x18n/reviews.yml')?.message).toContain('X18N5001')
    expect(() => project.plan([
      {
        type: 'review',
        key: 'save',
        locale: 'de',
        review: 'comment',
      },
    ])).toThrow(expect.objectContaining({ code: 'X18N5003' }))
    // Renames still work, without touching the file.
    expect(project.plan([
      { type: 'rename', from: 'save', to: 'store' },
    ]).changes.map(c => c.path).sort()).toEqual(['locales/de.json', 'locales/en.json'])
  })

  it('asks review prompts to leave suggestions for a human', async () => {
    const { project } = await setup()
    expect(renderPrompt(project.prompt('review', 'de'))).toContain('`x18n review suggest <key> --locale de --value <text> --text <why>`')
  })

  it('is off with `review.enabled: false`', async () => {
    const { project } = await setup({}, {
      review: { enabled: false },
    })
    expect(project.reviewFile).toBeUndefined()
    expect(renderPrompt(project.prompt('review', 'de'))).toContain('`x18n set <key> --locale de --value <text>`')
    expect(() => project.plan([
      {
        type: 'review',
        key: 'save',
        locale: 'de',
        review: 'comment',
      },
    ])).toThrow('`review.enabled` is false')
  })

  it('reloads when the review file changes on disk', async () => {
    const { project, files } = await setup()
    files.set('.x18n/reviews.yml', 'x18n: 1\nthreads:\n  save:\n    de:\n      - { id: abcdef, type: comment, time: "2026-01-01T00:00:00Z", text: hi }\n')
    const change = await project.update([
      { type: 'create', path: '.x18n/reviews.yml' },
    ])
    expect(change?.keys).toEqual(['save'])
    expect(project.reviews()[0]?.comments[0]?.text).toBe('hi')
  })
})

describe('source records', () => {
  const day = 86_400_000
  // Git says the German title is older than the English one.
  const git: HistoryProvider = {
    id: 'fake',
    async load() {
      const at = (d: number): MessageChange => ({ updatedAt: d * day })
      return {
        changes: new Map<KeyString, Map<LocaleCode, MessageChange>>([
          [
            'login.title',
            new Map([
              [
                'en',
                at(5),
              ],
              [
                'de',
                at(2),
              ],
            ]),
          ],
          [
            'save',
            new Map([
              [
                'en',
                at(5),
              ],
              [
                'de',
                at(2),
              ],
            ]),
          ],
        ]),
      }
    },
  }
  const plugins = [
    {
      name: 'fake-history',
      histories: [git],
    },
  ]
  const stale = (project: Project): readonly KeyString[] => project.analyze().coverage.find(c => c.locale === 'de')!.outdated

  it('`mark-fresh` makes a translation fresh until its source changes', async () => {
    const { project } = await setup({}, { plugins })
    await project.loadHistory()
    expect(stale(project)).toEqual(['login.title', 'save'])
    await run(project, { type: 'mark-fresh', key: 'save' })
    expect(stale(project)).toEqual(['login.title'])
    await run(project, {
      type: 'set',
      key: 'save',
      locale: 'en',
      value: 'Store',
    })
    expect(stale(project)).toEqual(['login.title', 'save'])
  })

  it('records the source of a translation written by x18n, once the project has a review file', async () => {
    const { project, files } = await setup({}, { plugins })
    await project.loadHistory()
    expect(project.plan([
      {
        type: 'set',
        key: 'save',
        locale: 'de',
        value: 'Sichern',
      },
    ]).changes.map(c => c.path)).toEqual(['locales/de.json'])
    files.set('.x18n/reviews.yml', 'x18n: 1\n')
    await project.update([
      { type: 'create', path: '.x18n/reviews.yml' },
    ])
    // A source and a target set together: the target is recorded against the new source.
    await run(project, {
      type: 'set',
      key: 'login.title',
      locale: 'en',
      value: 'Sign in',
    }, {
      type: 'set',
      key: 'login.title',
      locale: 'de',
      value: 'Anmelden',
    })
    expect(files.get('.x18n/reviews.yml')).toContain('sources:\n  login.title:\n    de: ')
    expect(stale(project)).toEqual(['save'])
  })

  it('records a target against the source of its own layer', async () => {
    /** The source a shared target records, when a block message of the same spelling was set in the same plan. */
    async function sourceOfSharedTarget(blockSource: string | undefined): Promise<string | undefined> {
      const { project, files } = await setup({
        'package.json': JSON.stringify({
          dependencies: { 'vue-i18n': '*' },
        }),
        'src/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('login.title') }}</p>
</template>

<i18n locale="en">
{ "login.title": "Block" }
</i18n>
`,
      })
      files.set('.x18n/reviews.yml', 'x18n: 1\n')
      await project.update([
        { type: 'create', path: '.x18n/reviews.yml' },
      ])
      const ops: EditOp[] = blockSource === undefined
        ? []
        : [
            {
              type: 'set',
              key: 'login.title',
              locale: 'en',
              value: blockSource,
              file: 'src/Banner.vue',
            },
          ]
      await run(project, ...ops, {
        type: 'set',
        key: 'login.title',
        locale: 'de',
        value: 'Einloggen',
      })
      const data = parse(files.get('.x18n/reviews.yml')!) as {
        readonly sources?: Record<string, Record<string, string>>
      }
      return data.sources?.['login.title']?.de
    }

    const alone = await sourceOfSharedTarget(undefined)
    const withBlock = await sourceOfSharedTarget('Block title')
    expect(alone).toBeDefined()
    // The block's new source must not stand in for the shared message's source.
    expect(withBlock).toBe(alone)
  })
})

describe('reviewEdit hook', () => {
  const recordFormat: Format = {
    id: 'record',
    extensions: ['rec'],
    parse: (text, ctx) => ({
      tree: { [ctx.path.slice(ctx.path.lastIndexOf('/') + 1, -'.rec'.length)]: JSON.parse(text).text },
    }),
    edit: (text, ops) => {
      const record = JSON.parse(text)
      for (const op of ops) {
        if (op.type === 'set')
          record.text = op.value
      }
      return [
        {
          range: { start: 0, end: text.length },
          text: json(record),
        },
      ]
    },
  }

  function verifier(seen: ReviewEdit['type'][]): Plugin {
    return {
      name: 'verifier',
      formats: [recordFormat],
      reviewEdit(edit, ctx) {
        seen.push(edit.type)
        if (edit.type !== 'approve')
          return undefined
        const message = ctx.message(edit.key, edit.locale)
        const path = message && ctx.resource(message.resource)?.path
        const text = path && ctx.text(path)
        if (!text)
          return undefined
        const record = JSON.parse(text)
        if (record.text !== edit.comment.value)
          return undefined
        return [
          {
            path,
            content: json({
              ...record,
              review: 'verified',
              verifiedBy: edit.comment.author?.name,
              updatedAt: edit.comment.time,
            }),
          },
        ]
      },
    }
  }

  async function records(seen: ReviewEdit['type'][]): Promise<{ project: Project, files: Map<string, string> }> {
    return createTestProject({
      'records/en/save.rec': json({ text: 'Save' }),
      'records/de/save.rec': json({ text: 'Speichern', review: 'draft' }),
    }, {
      locales: ['en', 'de'],
      resources: [
        { pattern: 'records/{locale}/*.rec', format: 'record' },
      ],
      keyStyle: 'flat',
      write: { sort: false },
      plugins: [
        verifier(seen),
      ],
    })
  }

  it('lets a plugin write a resource in the plan of an approval', async () => {
    const seen: ReviewEdit['type'][] = []
    const { project, files } = await records(seen)
    const plan = project.plan([
      review('save', 'de', 'approve', { id: 'aaaaaa' }),
    ])
    expect(plan.changes.map(c => c.path)).toEqual(['records/de/save.rec', '.x18n/reviews.yml'])
    expect(files.get('records/de/save.rec')).toContain('"draft"')
    await project.apply(plan)
    expect(seen).toEqual(['approve'])
    expect(JSON.parse(files.get('records/de/save.rec')!)).toEqual({
      text: 'Speichern',
      review: 'verified',
      verifiedBy: 'Ada',
      updatedAt: time,
    })
    expect(project.message('save', 'de')?.value).toBe('Speichern')
  })

  it('passes change requests, suggestions and resolutions to the hook without a write', async () => {
    const seen: ReviewEdit['type'][] = []
    const { project, files } = await records(seen)
    await run(project, review('save', 'de', 'request-change', { text: 'Use "Sichern".', id: 'aaaaaa' }), review('save', 'de', 'suggestion', { suggestion: 'Sichern', id: 'bbbbbb' }), review('save', 'de', 'comment', { text: 'Agreed.', id: 'cccccc' }))
    await run(project, { type: 'resolve-review', id: 'aaaaaa' }, { type: 'apply-suggestion', id: 'bbbbbb' })
    expect(seen).toEqual([
      'request-change',
      'suggestion',
      'comment',
      'resolve-review',
      'apply-suggestion',
    ])
    expect(JSON.parse(files.get('records/de/save.rec')!)).toEqual({ text: 'Sichern', review: 'draft' })
  })
})

describe('shared src review freshness', () => {
  it('clears stale-translation and coverage when any host of a shared src layer is marked fresh', async () => {
    const day = 86_400_000
    const change = (at: number, value: string): MessageChange => ({ updatedAt: at * day, revision: `r${at}`, value })
    const hostHistory = new Map([
      [
        'k',
        new Map([
          [
            'en',
            change(5, 'New'),
          ],
          [
            'de',
            change(2, 'Alt'),
          ],
        ]),
      ],
    ])
    const history: HistoryProvider = {
      id: 'fake',
      async load() {
        return {
          changes: new Map(),
          files: new Map([
            ['src/A.vue', hostHistory],
            ['src/B.vue', hostHistory],
          ]),
        }
      },
    }
    const component = `<script setup lang="ts">
import { useI18n } from 'vue-i18n'
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('k') }}</p></template>
<i18n locale="en" src="./shared.en.json"></i18n>
<i18n locale="de" src="./shared.de.json"></i18n>
`
    const { project } = await setup({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      '.x18n/reviews.yml': 'x18n: 1\n',
      'src/A.vue': component,
      'src/B.vue': component,
      'src/shared.en.json': json({ k: 'New' }),
      'src/shared.de.json': json({ k: 'Alt' }),
    }, {
      plugins: [
        {
          name: 'fake-history',
          histories: [history],
        },
      ],
    })
    await project.loadHistory()
    const stale = () => project.analyze().diagnostics.filter(d => d.code === 'x18n:stale-translation').map(d => [d.key, d.locale])
    const outdated = () => project.analyze().coverage.find(c => c.locale === 'de')!.outdated
    expect(stale()).toEqual([
      ['k', 'de'],
    ])
    expect(outdated()).toEqual(['k'])
    await run(project, {
      type: 'mark-fresh',
      key: 'k',
      locales: ['de'],
      file: 'src/B.vue',
    })
    expect(stale()).toEqual([])
    expect(outdated()).toEqual([])
  })
})
