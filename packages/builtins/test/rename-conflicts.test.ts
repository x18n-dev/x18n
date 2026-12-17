import type { Plan } from '@x18n/core'
import { applyTextEdits, toErrorInfo } from '@x18n/core'
import { describe, expect, it, vi } from 'vitest'
import { i18next } from '../src/presets/i18next'
import { createTestProject, json } from './_utils'

function conflictReason(plan: () => Plan): string {
  try {
    plan()
  }
  catch (error) {
    expect(error).toMatchObject({ code: 'X18N4002' })
    return toErrorInfo(error).why
  }
  throw new Error('Expected the rename to conflict')
}

const locales = {
  resources: [
    { pattern: 'locales/{locale}.json' },
  ],
}
const crossRename = { type: 'rename', from: 'common:save', to: 'actions:undo.label' } as const

describe('rename destination conflicts', () => {
  it.each([
    ['json', '{\n  "sa\\u0076e": "Save", // note\n  "other": "Other"\n}', 'sa\\u0076e'],
    ['properties', '# note\nsa\\u0076e=Save\nother=Other\n', 'sa\\u0076e'],
    ['po', '#, fuzzy\nmsgid ""\n"sa"\n"ve"\nmsgid_plural "saves"\nmsgstr[0] "Save"\nmsgstr[1] "Saves"\n', '"\n"sa"\n"ve'],
  ])('preserves the rest of a %s entry when its key spans escapes or lines', async (ext, text, key) => {
    const path = `en.${ext}`
    const { project, files } = await createTestProject({ [path]: text }, {
      resources: [
        { pattern: `{locale}.${ext}` },
      ],
    })
    await project.apply(project.plan([
      { type: 'rename', from: 'save', to: 'staged' },
      { type: 'rename', from: 'staged', to: 'send' },
    ]))
    expect(files.get(path)).toBe(text.replace(key, 'send'))
    await project.apply(project.plan([
      { type: 'rename', from: 'send', to: 'save' },
    ]))
    expect(files.get(path)).toBe(text.replace(key, 'save'))
  })

  it.each([
    ['properties', 'save=Save\n__proto__=Keep\n'],
    ['yaml', 'save: Save\n__proto__: Keep\n'],
    ['po', 'msgid "save"\nmsgstr "Save"\n\nmsgid "__proto__"\nmsgstr "Keep"\n'],
  ])('refuses to replace an existing __proto__ message in %s', async (ext, text) => {
    const path = `en.${ext}`
    const { project } = await createTestProject({ [path]: text }, {
      resources: [
        { pattern: `{locale}.${ext}` },
      ],
    })
    expect(conflictReason(() => project.plan([
      { type: 'rename', from: 'save', to: '__proto__' },
    ]))).toContain('__proto__')
  })

  it('moves an attribute to another message without changing the first message', async () => {
    const { project } = await createTestProject({
      'en.ftl': 'button = Button\n    .title = Save\nother = Other\n',
    }, {
      resources: [
        { pattern: '{locale}.ftl' },
      ],
    })
    await project.apply(project.plan([
      { type: 'rename', from: 'button.title', to: 'other.label' },
    ]))
    expect(project.message('button', 'en')?.value).toBe('Button')
    expect(project.message('other.label', 'en')?.value).toBe('Save')
  })

  it('moves a multiline key out of its context without replacing a translation in that context', async () => {
    const existing = 'msgctxt "m"\nmsgid "send"\nmsgstr "Keep"\n\n'
    const translations = 'msgid_plural "saves"\nmsgstr[0] "Save"\nmsgstr[1] "Saves"\n'
    const { project, files } = await createTestProject({
      'en.po': `${existing}#, fuzzy\nmsgctxt "m"\nmsgid ""\n"sa"\n"ve"\n${translations}`,
    }, {
      keySeparator: false,
      resources: [
        { pattern: '{locale}.po' },
      ],
    })
    await project.apply(project.plan([
      { type: 'rename', from: 'm\u0004save', to: 'staged' },
      { type: 'rename', from: 'staged', to: 'send' },
    ]))
    expect(project.message('m\u0004send', 'en')?.value).toBe('Keep')
    expect(project.message('send', 'en')?.value).toBe('Save')
    expect(files.get('en.po')).toBe(`${existing}#, fuzzy\nmsgid "send"\n${translations}`)
  })

  it('recognizes a stored __proto__ property and preserves it through a sorted rename', async () => {
    const { project } = await createTestProject({
      'locales/en.json': '{"save":"Save","__proto__":"Keep"}',
    }, {
      ...locales,
      write: { sort: 'binary' },
    })
    expect(conflictReason(() => project.plan([
      { type: 'rename', from: 'save', to: '__proto__.label' },
    ]))).toContain('"__proto__"')
    await project.apply(project.plan([
      { type: 'rename', from: 'save', to: 'menu.__proto__' },
    ]))
    expect(project.message('__proto__', 'en')?.value).toBe('Keep')
    expect(project.message('menu.__proto__', 'en')?.value).toBe('Save')
  })

  it.each([
    ['properties', 'save=Save\nundo=Keep\n'],
    ['ftl', 'save = Save\nundo = Keep\n'],
  ])('keeps a value next to its new dotted key in a %s file', async (ext, text) => {
    const path = `en.${ext}`
    const { project } = await createTestProject({ [path]: text }, {
      resources: [
        { pattern: `{locale}.${ext}` },
      ],
    })
    await project.apply(project.plan([
      { type: 'rename', from: 'save', to: 'undo.label' },
    ]))
    expect(project.message('undo', 'en')?.value).toBe('Keep')
    expect(project.message('undo.label', 'en')?.value).toBe('Save')
    expect(project.message('save', 'en')).toBeUndefined()
  })

  it.each([false, true])('uses the configured separator for each flat write (chain: %s)', async (chain) => {
    const path = 'en.properties'
    const { project, files } = await createTestProject({
      [path]: 'save=Save\nundo.label=Keep\n',
      'src/app.ts': `t('save'); t('undo.label')`,
    }, {
      resources: [
        { pattern: '{locale}.properties' },
      ],
      keySeparator: '_',
      usage: {
        calls: [
          { callee: 't' },
        ],
      },
    })
    const ops = [
      { type: 'rename', from: 'save', to: 'undo_label' } as const,
    ]
    const to = chain ? 'archive' : 'undo_label'
    const plan = project.plan(chain
      ? [
          ...ops,
          { type: 'rename', from: 'undo_label', to },
        ]
      : ops)
    await project.apply(plan)
    expect(files.get(path)?.trim().split('\n').sort()).toEqual(['undo.label=Keep', `${to}=Save`].sort())
    expect(files.get('src/app.ts')).toBe(`t('${to}'); t('undo.label')`)
    expect(project.message(to, 'en')?.value).toBe('Save')
  })

  it('follows the remaining flat keys after moving the only nested message', async () => {
    const path = 'locales/en.json'
    const { project, files } = await createTestProject({
      [path]: json({
        'menu': { save: 'Save' },
        'undo': 'Keep',
        'other.label': 'Other',
      }),
    }, locales)
    await project.apply(project.plan([
      { type: 'rename', from: 'menu.save', to: 'undo.label' },
    ]))
    expect(JSON.parse(files.get(path)!)).toEqual({ 'undo': 'Keep', 'other.label': 'Other', 'undo.label': 'Save' })
  })

  it.each(['constructor', 'toString'])('allows %s only when the file has no such message', async (to) => {
    const { project } = await createTestProject({
      'locales/en.json': json({ save: 'Save', undo: 'Undo' }),
    }, locales)
    await project.apply(project.plan([
      { type: 'rename', from: 'save', to },
    ]))
    expect(project.message(to, 'en')?.value).toBe('Save')
    expect(conflictReason(() => project.plan([
      { type: 'rename', from: 'undo', to },
    ]))).toContain(to)
  })

  it.each(['actions:group.tip', 'actions:group.tip.label'])('reports a conflict at %s even when another locale lacks a target file', async (to) => {
    const { project } = await createTestProject({
      'a.json': json({ hint: 'Tip' }),
      'fr.json': json({ hint: 'Indice' }),
      'b.json': json({
        group: { tip: 'Keep' },
      }),
    }, {
      namespace: { separator: ':' },
      resources: [
        { pattern: 'a.json', locale: 'en', namespace: 'common' },
        { pattern: 'fr.json', locale: 'fr', namespace: 'common' },
        { pattern: 'b.json', locale: 'fr', namespace: 'actions' },
      ],
    })
    const reason = conflictReason(() => project.plan([
      { type: 'rename', from: 'common:hint', to },
    ]))
    expect(reason).toContain('actions:group.tip')
    expect(reason).toContain('b.json')
  })

  it('reports an existing destination and a blocking parent in different locales together', async () => {
    const before = {
      'locales/en.json': json({
        save: 'Save',
        undo: { label: 'Undo' },
      }),
      'locales/fr.json': json({ save: 'Enregistrer', undo: 'Annuler' }),
    }
    const { project, files } = await createTestProject(before, locales)
    const why = conflictReason(() => project.plan([
      { type: 'rename', from: 'save', to: 'undo.label' },
    ]))
    for (const name of [
      '"undo.label"',
      '"undo"',
      ...Object.keys(before),
    ])
      expect(why).toContain(name)
    expect(Object.fromEntries(files)).toEqual(before)
  })

  it('uses the finder for each message when a parent moves to a sibling', async () => {
    const before = {
      'source.json': json({
        menu: { save: 'Save' },
      }),
      'target.json': json({ actions: 'Keep' }),
    }
    const { project, files } = await createTestProject(before, {
      plugins: [
        {
          name: 'route',
          localeFinders: [
            {
              id: 'route',
              find: async () => Object.keys(before).map(path => ({ path, locale: 'en', namespace: undefined })),
              resolveKey: ({ key }) => key === 'actions.save'
                ? { path: 'target.json' }
                : undefined,
            },
          ],
        },
      ],
    })
    const why = conflictReason(() => project.plan([
      { type: 'rename-prefix', from: 'menu', to: 'actions' },
    ]))
    expect(why).toContain('"actions"')
    expect(why).toContain('target.json')
    expect(Object.fromEntries(files)).toEqual(before)
  })

  it('vacates the source subtree before moving it below one of its own messages', async () => {
    const path = 'locales/en.json'
    const { project, files } = await createTestProject({
      [path]: json({
        menu: { y: 'Y', x: 'X' },
      }),
    }, locales)
    await project.apply(project.plan([
      { type: 'rename-prefix', from: 'menu', to: 'menu.x' },
    ]))
    expect(JSON.parse(files.get(path)!)).toEqual({
      menu: {
        x: { x: 'X', y: 'Y' },
      },
    })
  })

  it('checks messages added to the source subtree earlier in a batch', async () => {
    const before = {
      'locales/en.json': json({
        menu: { old: 'Old' },
      }),
      'locales/fr.json': json({
        dest: { tip: 'Keep' },
      }),
    }
    const { project, files } = await createTestProject(before, locales)
    const why = conflictReason(() => project.plan([
      {
        type: 'set',
        key: 'menu.tip',
        locale: 'en',
        value: 'New',
      },
      { type: 'rename-prefix', from: 'menu', to: 'dest' },
    ]))
    expect(why).toContain('dest.tip')
    expect(why).toContain('locales/fr.json')
    expect(Object.fromEntries(files)).toEqual(before)
  })

  it('removes the old group when a later operation edits the same file', async () => {
    const path = 'locales/en.json'
    const { project, files } = await createTestProject({
      [path]: json({
        menu: { title: 'Title' },
        other: 'Other',
      }),
    }, locales)
    await project.apply(project.plan([
      { type: 'rename-prefix', from: 'menu', to: 'dest' },
      {
        type: 'set',
        key: 'other',
        locale: 'en',
        value: 'New',
      },
    ]))
    expect(JSON.parse(files.get(path)!)).toEqual({
      dest: { title: 'Title' },
      other: 'New',
    })
  })

  it('moves every stored copy of a subtree when a resource mixes nested and dotted properties', async () => {
    const path = 'locales/en.json'
    const { project, files } = await createTestProject({
      [path]: json({
        'menu': { a: 'A' },
        'menu.b': 'B',
      }),
    }, locales)
    await project.apply(project.plan([
      { type: 'rename', from: 'menu', to: 'actions' },
    ]))
    expect(JSON.parse(files.get(path)!)).toEqual({
      'actions': { a: 'A' },
      'actions.b': 'B',
    })
  })

  it.each([
    {
      name: 'nested first',
      tree: {
        'a': {
          b: { c: 'First' },
        },
        'a.b.c': 'Second',
        'a.b': { c: 'Third' },
      },
    },
    {
      name: 'dotted first',
      tree: {
        'a.b.c': 'First',
        'a.b': { c: 'Second' },
        'a': {
          b: { c: 'Third' },
        },
      },
    },
  ])('keeps the winning source value when its copies share a destination file ($name)', async ({ tree }) => {
    const path = 'locales/en.json'
    const { project } = await createTestProject({
      [path]: json(tree),
    }, locales)
    expect(project.message('a.b.c', 'en')?.value).toBe('First')
    const plan = project.plan([
      { type: 'rename', from: 'a.b.c', to: 'other.item' },
    ])
    expect(plan.warnings).toContainEqual(expect.stringContaining('Copies of "a.b.c"'))
    await project.apply(plan)
    expect(project.get('a.b.c')).toBeUndefined()
    expect(project.message('other.item', 'en')?.value).toBe('First')
  })

  it('reports each blocking locale before moving any translations or usages', async () => {
    const before = {
      'locales/en/common.json': json({ save: 'Save' }),
      'locales/de/common.json': json({ save: 'Speichern' }),
      'locales/fr/common.json': json({ save: 'Enregistrer' }),
      'locales/en/actions.json': json({
        undo: { other: 'Keep' },
      }),
      'locales/de/actions.json': json({ undo: 'Rückgängig' }),
      'locales/fr/actions.json': json({ undo: 'Annuler' }),
      'src/calls.ts': `t('common:save')\nt('actions:undo')\n`,
    }
    const { project, files } = await createTestProject(before, {
      presets: [
        i18next(),
      ],
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
    })
    expect(project.usages({ key: crossRename.from })).toHaveLength(1)
    expect(project.usages({ key: 'actions:undo' })).toHaveLength(1)
    const reason = conflictReason(() => project.plan([crossRename]))
    expect(reason).toContain(crossRename.to)
    expect(reason.replaceAll(crossRename.to, '')).toMatch(/\bundo\b/)
    expect(reason).toContain('locales/de/actions.json')
    expect(reason).toContain('locales/fr/actions.json')
    expect(Object.fromEntries(files)).toEqual(before)
  })

  it.each([
    {
      to: 'undo.label',
      before: { 'save': 'Save', 'undo': 'Undo', 'other.key': 'Other' },
      after: { 'undo.label': 'Save', 'undo': 'Undo', 'other.key': 'Other' },
    },
    {
      to: 'save.label',
      before: { save: 'Save', undo: 'Undo' },
      after: {
        save: { label: 'Save' },
        undo: 'Undo',
      },
    },
  ])('moves save to $to while preserving the other messages', async ({ to, before, after }) => {
    const path = 'locales/en.json'
    const { project, files } = await createTestProject({
      [path]: json(before),
    }, locales)
    await project.apply(project.plan([
      { type: 'rename', from: 'save', to },
    ]))
    expect(JSON.parse(files.get(path)!)).toEqual(after)
    expect(project.message(to, 'en')?.value).toBe('Save')
  })

  const menu = {
    save: 'Save',
    dialog: { yes: 'Yes' },
  }
  const actions = {
    undo: 'Undo',
    dialog: { no: 'No' },
  }
  it.each([
    {
      order: 'source first',
      from: 'menu',
      before: { menu, actions },
      type: 'rename',
    },
    {
      order: 'destination first',
      from: 'menu',
      before: { actions, menu },
      type: 'rename-prefix',
    },
    {
      order: 'different depths',
      from: 'form.menu',
      before: {
        form: { menu },
        actions,
      },
      type: 'rename',
    },
  ] as const)('merges disjoint subtrees into one object ($order)', async ({ from, before, type }) => {
    const path = 'locales/en.json'
    const { project, files } = await createTestProject({
      [path]: json(before),
    }, locales)
    await project.apply(project.plan([
      { type, from, to: 'actions' },
    ]))
    const text = files.get(path)!
    expect(text.match(/"actions"\s*:/g)).toHaveLength(1)
    expect(JSON.parse(text)).toEqual({
      actions: {
        save: 'Save',
        undo: 'Undo',
        dialog: { yes: 'Yes', no: 'No' },
      },
    })
  })

  it.each([
    { actions: 'Actions', blocker: 'actions' },
    {
      actions: { save: 'Existing' },
      blocker: 'actions.save',
    },
  ])('refuses the whole subtree move when $blocker is a message', async ({ actions, blocker }) => {
    const path = 'locales/en.json'
    const before = json({
      menu: { print: 'Print', save: 'Save' },
      actions,
    })
    const { project, files } = await createTestProject({ [path]: before }, locales)
    const reason = conflictReason(() => project.plan([
      { type: 'rename-prefix', from: 'menu', to: 'actions' },
    ]))
    expect(reason).toContain(blocker)
    expect(reason).toContain(path)
    expect(files.get(path)).toBe(before)
  })

  it('checks for a message added earlier in the batch', async () => {
    const path = 'locales/en.json'
    const before = json({
      save: 'Save',
      undo: { keep: 'Keep' },
    })
    const { project, files } = await createTestProject({ [path]: before }, locales)
    const reason = conflictReason(() => project.plan([
      {
        type: 'set',
        key: 'undo.temp',
        locale: 'en',
        value: 'Temporary',
      },
      { type: 'rename', from: 'save', to: 'undo.temp.label' },
    ]))
    expect(reason).toContain('undo.temp.label')
    expect(reason.replaceAll('undo.temp.label', '')).toContain('undo.temp')
    expect(reason).toContain(path)
    expect(files.get(path)).toBe(before)
  })

  it.each([
    {
      to: 'undo.temp.label',
      temp: { label: 'Save' },
    },
    { to: 'undo.temp', temp: 'Save' },
  ])('moves into $to after deleting the blocking message in the same batch', async ({ to, temp }) => {
    const path = 'locales/en.json'
    const before = json({
      save: 'Save',
      undo: { temp: 'Temporary', keep: 'Keep' },
    })
    const { project, files } = await createTestProject({ [path]: before }, locales)
    await project.apply(project.plan([
      { type: 'delete', key: 'undo.temp' },
      { type: 'rename', from: 'save', to },
    ]))
    expect(JSON.parse(files.get(path)!)).toEqual({
      undo: { temp, keep: 'Keep' },
    })
  })
})

describe('rename resource selection', () => {
  const config = {
    presets: [
      i18next(),
    ],
    resources: [
      { pattern: 'common.json', namespace: 'common' },
      { pattern: 'actions/*.json', namespace: 'actions' },
    ],
  }
  const a = 'actions/a.json'
  const b = 'actions/b.json'
  const resourceId = (path: string): string => `${path}@en:actions`
  const calls = 'src/calls.ts'

  it.each([
    { intermediate: false, moveFirst: false },
    { intermediate: true, moveFirst: false },
    { intermediate: true, moveFirst: true },
  ])('revisits a placement when a later rename needs its file ($intermediate, $moveFirst)', async ({ intermediate, moveFirst }) => {
    const { project } = await createTestProject({
      'common.json': json({ hint: 'Tip', another: 'Another' }),
      [a]: json({
        group: { a: 'A' },
      }),
      [b]: json({
        group: { b: 'B' },
        label: 'Keep',
      }),
    }, config)
    const rename = (from: string, to: string) => ({ type: 'rename', from, to } as const)
    const nested = 'actions:group.tip.extra'
    const ops = [
      rename('common:hint', 'actions:group.tip'),
      ...intermediate
        ? [
            rename('common:another', 'actions:group.mid'),
            rename('actions:group.mid', nested),
          ]
        : [
            rename('common:another', nested),
          ],
      rename(moveFirst ? 'actions:group.tip' : nested, 'actions:label.something'),
    ]
    const preview = project.plan(ops)
    const answers = Object.fromEntries(preview.decisions.map(d => [d.id, d.default]))
    expect((await project.apply(preview, { answers })).changes).toEqual(preview.changes)
    expect(project.message(moveFirst ? nested : 'actions:group.tip', 'en')?.resource).toBe(resourceId(b))
    expect(project.message('actions:label.something', 'en')?.resource).toBe(resourceId(a))
    expect(project.message('actions:label', 'en')?.value).toBe('Keep')
  })

  it.each([false, true])('keeps the first placement available when the second changes (move group: %s)', async (group) => {
    const c = 'actions/c.json'
    const { project } = await createTestProject({
      'common.json': json({ hint: 'Tip', another: 'Another' }),
      [a]: json({
        group: { a: 'A' },
        label: 'Keep',
      }),
      [b]: json({
        group: { b: 'B' },
      }),
      ...group && {
        [c]: json({
          group: { c: 'C' },
        }),
      },
    }, config)
    const plan = project.plan([
      { type: 'rename', from: 'common:hint', to: 'actions:group.tip' },
      { type: 'rename', from: 'common:another', to: 'actions:group.mid' },
      { type: 'rename', from: 'actions:group.mid', to: 'actions:group.tip.extra' },
      group
        ? { type: 'rename-prefix', from: 'actions:group.tip', to: 'actions:label.something' }
        : { type: 'rename', from: 'actions:group.tip.extra', to: 'actions:label.something' },
    ])
    const answers = Object.fromEntries(plan.decisions.map(d => [d.id, d.default]))
    expect(Object.values(answers).sort()).toEqual(group
      ? [
          resourceId(b),
          resourceId(c),
        ]
      : [
          resourceId(a),
          resourceId(b),
        ])
    expect((await project.apply(plan, { answers })).changes).toEqual(plan.changes)
    expect(project.message('actions:label', 'en')?.value).toBe('Keep')
    expect(project.message(group ? 'actions:label.something' : 'actions:group.tip', 'en')?.value).toBe('Tip')
    expect(project.message(group ? 'actions:label.something.extra' : 'actions:label.something', 'en')?.value).toBe('Another')
  })

  it('can change a previous choice when a later move would replace an array', async () => {
    const { project } = await createTestProject({
      'common.json': json({ hint: 'Tip' }),
      [a]: json({
        group: { a: 'A' },
        list: ['Keep'],
      }),
      [b]: json({
        group: { b: 'B' },
        list: { other: 'Other' },
      }),
    }, config)
    const plan = project.plan([
      { type: 'rename', from: 'common:hint', to: 'actions:group.tip' },
      { type: 'rename', from: 'actions:group.tip', to: 'actions:list.label' },
    ])
    expect(plan.decisions[0]?.default).toBe(resourceId(b))
  })

  it('can free a candidate even when the other candidate is permanently blocked', async () => {
    const { project } = await createTestProject({
      'common.json': json({ hint: 'Tip', another: 'Another' }),
      [a]: json({
        group: { a: 'A' },
        staging: { a: 'A' },
      }),
      [b]: json({
        staging: { b: 'B' },
      }),
      'actions/c.json': json({ group: 'Keep' }),
    }, config)
    const plan = project.plan([
      { type: 'rename', from: 'common:hint', to: 'actions:staging.tip' },
      { type: 'rename', from: 'actions:staging.tip', to: 'actions:group.tip' },
      { type: 'rename', from: 'common:another', to: 'actions:group.tip.extra' },
    ])
    expect(plan.decisions[0]?.default).toBe(resourceId(b))
  })

  it('offers separate choices when two messages pass through the same key', async () => {
    const before = {
      'common.json': json({ hint: 'Tip', another: 'Another' }),
      [a]: json({
        group: { a: 'A' },
        first: 'Keep A',
      }),
      [b]: json({
        group: { b: 'B' },
        second: 'Keep B',
      }),
    }
    const { project, files } = await createTestProject(before, config)
    const key = 'actions:group.tip'
    const ops = [
      { type: 'rename', from: 'common:hint', to: key },
      { type: 'rename', from: key, to: 'actions:first.label' },
      { type: 'rename', from: 'common:another', to: key },
      { type: 'rename', from: key, to: 'actions:second.label' },
    ] as const
    const plan = project.plan(ops)
    const [first, second] = plan.decisions
    expect(first!.id).not.toBe(second!.id)
    const answers = {
      [first!.id]: resourceId(b),
      [second!.id]: resourceId(a),
    }
    expect(conflictReason(() => project.plan(ops, {
      answers: {
        [first!.id]: resourceId(a),
      },
    }))).toContain('actions:first')
    const preview = project.plan(ops, { answers })
    expect(Object.fromEntries(files)).toEqual(before)
    expect((await project.apply(plan, { answers })).changes).toEqual(preview.changes)
    expect(JSON.parse(files.get(a)!)).toEqual({
      group: { a: 'A' },
      first: 'Keep A',
      second: { label: 'Another' },
    })
    expect(JSON.parse(files.get(b)!)).toEqual({
      group: { b: 'B' },
      second: 'Keep B',
      first: { label: 'Tip' },
    })
  })

  it('stops on a fixed conflict regardless of how many file choices came before it', async () => {
    const names = Array.from({ length: 10 }, (_, i) => `key${i}`)
    const hint = Object.fromEntries(names.map(name => [name, 'Tip']))
    const menu = Object.fromEntries(names.map(name => [
      name,
      { label: 'Label' },
    ]))
    let visits = 0
    const { project } = await createTestProject({
      'common.json': json({ hint }),
      [a]: json({
        group: { block: 'Keep' },
        menu: {
          ...menu,
          block: { title: 'New' },
        },
      }),
      [b]: json({
        group: { b: 'B' },
      }),
      'actions/c.json': json({
        group: { c: 'C' },
      }),
    }, {
      ...config,
      plugins: [
        {
          name: 'count-lookups',
          localeFinders: [
            {
              id: 'count-lookups',
              find: async () => [],
              resolveKey({ key }) {
                if (key === 'common:hint.key0')
                  visits++
                return undefined
              },
            },
          ],
        },
      ],
    })
    const reason = conflictReason(() => project.plan([
      { type: 'rename', from: 'common:hint', to: 'actions:group' },
      { type: 'rename', from: 'actions:menu', to: 'actions:group' },
    ]))
    expect(reason).toContain('actions:group.block')
    expect(visits).toBe(1)
  })

  it('checks each candidate before writing under an array item', async () => {
    const { project, files } = await createTestProject({
      'common.json': json({ save: 'Save' }),
      [a]: json({
        undo: ['Keep'],
      }),
      [b]: json({
        undo: [
          { title: 'Title' },
        ],
      }),
    }, config)
    const op = { ...crossRename, to: 'actions:undo.0.label' }
    const plan = project.plan([op])
    expect(plan.decisions).toEqual([])
    expect(plan.changes.map(c => c.path)).toContain(b)
    await project.apply(plan)
    expect(JSON.parse(files.get(a)!)).toEqual({
      undo: ['Keep'],
    })
    expect(JSON.parse(files.get(b)!)).toEqual({
      undo: [
        { title: 'Title', label: 'Save' },
      ],
    })
  })

  it('skips a tied array that cannot store the requested property', async () => {
    const { project, files } = await createTestProject({
      'common.json': json({ save: 'Save' }),
      [a]: json({
        undo: ['Keep'],
      }),
      [b]: json({
        undo: { title: 'Title' },
      }),
    }, config)
    const plan = project.plan([crossRename])
    expect(plan.decisions).toEqual([])
    expect(() => project.plan([crossRename], {
      answers: {
        'target:actions:undo.label:en': resourceId(a),
      },
    })).toThrow(/array/)
    await project.apply(plan)
    expect(JSON.parse(files.get(a)!)).toEqual({
      undo: ['Keep'],
    })
    expect(project.message(crossRename.to, 'en')?.resource).toBe(resourceId(b))
  })

  it('uses the writable resource when equally ranked files include a read-only one', async () => {
    const before = {
      'common.json': json({ save: 'Save' }),
      [a]: json({
        undo: { a: 'A' },
      }),
      [b]: json({
        undo: { b: 'B' },
      }),
    }
    const { project, files } = await createTestProject(before, {
      namespace: { separator: ':' },
      plugins: [
        {
          name: 'resources',
          localeFinders: [
            {
              id: 'resources',
              find: async () => Object.keys(before).map(path => ({
                path,
                locale: 'en',
                namespace: path === 'common.json'
                  ? 'common'
                  : 'actions',
                readonly: path === a,
              })),
            },
          ],
        },
      ],
    })
    const plan = project.plan([crossRename])
    expect(plan.decisions).toEqual([])
    expect(plan.changes.map(change => change.path)).toContain(b)
    await project.apply(plan)
    expect(files.get(a)).toEqual(before[a])
    expect(project.message(crossRename.to, 'en')?.value).toBe('Save')
  })

  it.each([
    { safe: a, blocked: b },
    { safe: b, blocked: a },
  ])('defaults to $safe and rejects an explicit choice of $blocked', async ({ safe, blocked }) => {
    const before = {
      'common.json': json({ save: 'Save' }),
      [safe]: json({
        undo: { other: 'Other' },
      }),
      [blocked]: json({ undo: 'Undo' }),
      [calls]: `t('common:save')\n`,
    }
    const { project, files } = await createTestProject(before, config)
    const plan = project.plan([crossRename])
    expect(plan.changes.map(change => change.path)).toContain(safe)
    expect(plan.changes.map(change => change.path)).not.toContain(blocked)
    const answers = {
      'target:actions:undo.label:en': resourceId(blocked),
    }
    await expect(project.apply(plan, { answers })).rejects.toMatchObject({
      code: 'X18N4002',
      why: expect.stringContaining(blocked),
    })
    expect(Object.fromEntries(files)).toEqual(before)

    await project.apply(plan)
    expect(JSON.parse(files.get(safe)!)).toEqual({
      undo: { other: 'Other', label: 'Save' },
    })
    expect(files.get(blocked)).toBe(before[blocked])
    expect(JSON.parse(files.get('common.json')!)).toEqual({})
    expect(files.get(calls)).toBe(`t('actions:undo.label')\n`)
  })

  it('refuses when both best matches conflict even if another file has room', async () => {
    const before = {
      'common.json': json({ save: 'Save' }),
      [a]: json({ undo: 'A' }),
      [b]: json({ undo: 'B' }),
      'actions/other.json': json({ unrelated: 'Other' }),
    }
    const { project, files } = await createTestProject(before, config)
    const reason = conflictReason(() => project.plan([crossRename]))
    expect(reason).toContain(a)
    expect(reason).toContain(b)
    expect(Object.fromEntries(files)).toEqual(before)
  })

  it('offers all the safe tied files when there is more than one', async () => {
    const { project } = await createTestProject({
      'common.json': json({ save: 'Save' }),
      [a]: json({
        undo: { first: 'First' },
      }),
      [b]: json({
        undo: { second: 'Second' },
      }),
      'actions/c.json': json({ undo: 'Blocked' }),
      'actions/other.json': json({ unrelated: 'Other' }),
    }, config)
    const [choice] = project.plan([crossRename]).decisions
    expect(choice?.options.map(option => option.id)).toEqual([
      resourceId(a),
      resourceId(b),
    ])
    expect(choice?.default).toBe(resourceId(a))
  })

  it('can change a file choice after the placed message moves again', async () => {
    const before = {
      'common.json': json({ hint: 'Tip' }),
      [a]: json({
        save: 'Save',
        group: { a: 'A' },
      }),
      [b]: json({
        group: { b: 'B' },
      }),
    }
    const { project, files } = await createTestProject(before, config)
    const ops = [
      { type: 'rename', from: 'common:hint', to: 'actions:group.tip' },
      { type: 'rename', from: 'actions:group.tip', to: 'actions:staged.note' },
      { type: 'rename', from: 'actions:save', to: 'actions:staged.note.label' },
    ] as const
    const choice = project.plan(ops).decisions[0]!
    expect(choice.default).toBe(resourceId(b))
    expect(conflictReason(() => project.plan(ops, {
      answers: {
        [choice.id]: resourceId(a),
      },
    }))).toContain(a)
    expect(Object.fromEntries(files)).toEqual(before)
    await project.apply(project.plan(ops, {
      answers: {
        [choice.id]: resourceId(b),
      },
    }))
    expect(project.message('actions:staged.note', 'en')?.value).toBe('Tip')
    expect(project.message('actions:staged.note.label', 'en')?.value).toBe('Save')
  })

  it('previews a different first file choice and applies both renames together', async () => {
    const before = {
      'common.json': json({ hint: 'Tip' }),
      [a]: json({
        save: 'Save',
        group: { helpA: 'A' },
      }),
      [b]: json({
        group: { helpB: 'B' },
      }),
      [calls]: `t('common:hint')\nt('actions:save')\n`,
    }
    const { project, files } = await createTestProject(before, config)
    const writes = vi.spyOn(files, 'set')
    const first = { type: 'rename', from: 'common:hint', to: 'actions:group.tip' } as const
    const second = { type: 'rename', from: 'actions:save', to: 'actions:group.tip.label' } as const
    const ops = [first, second]
    const [choice] = project.plan([first]).decisions
    expect(choice?.options.map(option => option.id)).toEqual([
      resourceId(a),
      resourceId(b),
    ])
    const initial = project.plan(ops)
    const offered = initial.decisions.flatMap(decision => decision.options.map(option => option.id))
    expect([
      ...offered,
      ...initial.changes.map(change => change.path),
    ]).toContain(b)

    const unsafe = {
      answers: {
        [choice!.id]: resourceId(a),
      },
    }
    const reason = conflictReason(() => project.plan(ops, unsafe))
    expect(reason).toContain(second.to)
    expect(reason).toContain(a)
    await expect(project.apply(initial, unsafe)).rejects.toMatchObject({ code: 'X18N4002' })
    expect(writes).not.toHaveBeenCalled()
    expect(Object.fromEntries(files)).toEqual(before)

    const safe = {
      answers: {
        [choice!.id]: resourceId(b),
      },
    }
    const preview = project.plan(ops, safe)
    const previewFiles = new Map(files)
    for (const change of preview.changes) {
      if (change.type !== 'edit')
        throw new Error(`Unexpected ${change.type} of ${change.path}`)
      previewFiles.set(change.path, applyTextEdits(previewFiles.get(change.path)!, change.edits))
    }
    expect(JSON.parse(previewFiles.get('common.json')!)).toEqual({})
    expect(JSON.parse(previewFiles.get(a)!)).toEqual({
      group: {
        helpA: 'A',
        tip: { label: 'Save' },
      },
    })
    expect(JSON.parse(previewFiles.get(b)!)).toEqual({
      group: { helpB: 'B', tip: 'Tip' },
    })
    expect(previewFiles.get(calls)).toBe(`t('actions:group.tip')\nt('actions:group.tip.label')\n`)
    expect(writes).not.toHaveBeenCalled()

    const applied = await project.apply(initial, safe)
    expect(applied.changes).toEqual(preview.changes)
    expect(Object.fromEntries(files)).toEqual(Object.fromEntries(previewFiles))
    expect(project.message(first.to, 'en')?.value).toBe('Tip')
    expect(project.message(second.to, 'en')?.value).toBe('Save')
  })
})

it('applies the resource and usage edits to the same original component', async () => {
  const path = 'src/Card.vue'
  const source = `<i18n locale="en">{"menu":{"save":"Save"},"actions":{"undo":"Keep"}}</i18n>
<template><b>{{ $t('menu.save') }}</b></template>
`
  const { project, files } = await createTestProject({ [path]: source }, {
    presets: ['vue-i18n'],
  })
  const plan = project.plan([
    { type: 'rename', from: 'menu', to: 'actions' },
  ])
  expect(plan.changes).toHaveLength(1)
  const change = plan.changes[0]!
  if (change.type !== 'edit')
    throw new Error('Expected a component edit')
  const preview = applyTextEdits(source, change.edits)
  await project.apply(plan)
  expect(files.get(path)).toBe(preview)
  expect(preview).toContain(`<template><b>{{ $t('actions.save') }}</b></template>`)
  expect(project.message('actions.undo', 'en', path)?.value).toBe('Keep')
  expect(project.message('actions.save', 'en', path)?.value).toBe('Save')
})

it('follows the current key of each usage when a batch reuses its original key', async () => {
  const calls = 'src/calls.ts'
  const source = 't(\'a\')\nt(\'b\')\nt(`a${suffix}`)\nt(`b${suffix}`)\n' // eslint-disable-line no-template-curly-in-string
  const { project, files } = await createTestProject({
    'locales/en.json': json({ a: 'First', b: 'Second' }),
    [calls]: source,
  }, {
    ...locales,
    usage: {
      calls: [
        { callee: 't' },
      ],
    },
  })
  const plan = project.plan([
    { type: 'rename', from: 'a', to: 'archive' },
    { type: 'rename', from: 'b', to: 'a' },
    { type: 'rename', from: 'a', to: 'final' },
  ])
  const changes = plan.changes.find(change => change.path === calls)
  if (changes?.type !== 'edit')
    throw new Error('Expected source edits for the renamed calls')
  expect(changes.edits.map(edit => [
    source.slice(edit.range.start, edit.range.end),
    edit.text,
  ])).toEqual([
    ['a', 'archive'],
    ['b', 'final'],
    ['a', 'archive'],
    ['b', 'final'],
  ])
  await project.apply(plan)
  expect(files.get(calls)).toBe('t(\'archive\')\nt(\'final\')\nt(`archive${suffix}`)\nt(`final${suffix}`)\n') // eslint-disable-line no-template-curly-in-string
  expect(JSON.parse(files.get('locales/en.json')!)).toEqual({ archive: 'First', final: 'Second' })
})
