import type { Workspace } from '@x18n/node'
import type { DevframeNodeContext } from 'devframe'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadWorkspace } from '@x18n/node'
import { createX18nDevframe } from '@x18n/ui'
import { createHostContext } from 'devframe/node'
import { afterEach, beforeEach, expect, it } from 'vitest'

const files = {
  'a.json': '{"save":"Save","group":{"helpA":"A"},"undo":"Undo"}',
  'b.json': '{"group":{"helpB":"B"},"undo":{"other":"Keep"}}',
  'common.json': '{"hint":"Tip"}',
}
const resourceId = (path: string): string => `${path}@en:actions`
const first = { type: 'rename', from: 'common:hint', to: 'actions:group.tip' } as const
let root: string
let workspace: Workspace
let ctx: DevframeNodeContext

async function readResources(): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  for (const path of Object.keys(files))
    result[path] = await readFile(join(root, path), 'utf8')
  return result
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'x18n-rename-rpc-'))
  for (const [path, text] of Object.entries(files))
    await writeFile(join(root, path), text)
  await writeFile(join(root, 'x18n.config.json'), JSON.stringify({
    namespace: { separator: ':' },
    resources: [
      { pattern: 'a.json', namespace: 'actions' },
      { pattern: 'b.json', namespace: 'actions' },
      { pattern: 'common.json', namespace: 'common' },
    ],
  }))
  workspace = await loadWorkspace({ cwd: root, cache: false })
  ctx = await createHostContext({
    cwd: root,
    mode: 'dev',
    host: {
      mountStatic: () => {},
      resolveOrigin: () => 'http://localhost',
      getStorageDir: () => join(root, '.devframe'),
    },
  })
  await createX18nDevframe(workspace.projects).setup(ctx)
})

afterEach(async () => {
  workspace.projects.forEach(p => p.project.dispose())
  await rm(root, { recursive: true, force: true })
})

it('previews and applies two dependent renames after changing the first file choice', async () => {
  const ops = [
    first,
    { type: 'rename', from: 'actions:save', to: 'actions:group.tip.label' } as const,
  ]
  const { decisions } = await ctx.rpc.invokeLocal('x18n:plan', { ops })
  expect(decisions).toHaveLength(1)
  const choice = decisions[0]!
  const unsafe = {
    ops,
    answers: {
      [choice.id]: resourceId('a.json'),
    },
  }
  await expect(ctx.rpc.invokeLocal('x18n:plan', unsafe)).rejects.toMatchObject({ code: 'X18N4002' })
  await expect(ctx.rpc.invokeLocal('x18n:apply', unsafe)).rejects.toMatchObject({ code: 'X18N4002' })
  expect(await readResources()).toEqual(files)

  const safe = {
    ops,
    answers: {
      [choice.id]: resourceId('b.json'),
    },
  }
  const preview = await ctx.rpc.invokeLocal('x18n:plan', safe)
  expect(preview.decisions).toEqual([])
  expect(preview.changes.map(c => c.path).sort()).toEqual(Object.keys(files).sort())
  expect(await readResources()).toEqual(files)
  expect(await ctx.rpc.invokeLocal('x18n:apply', safe)).toMatchObject({ ...preview, applied: true })
  const written = await readResources()
  expect(JSON.parse(written['a.json']!)).toEqual({
    group: {
      helpA: 'A',
      tip: { label: 'Save' },
    },
    undo: 'Undo',
  })
  expect(JSON.parse(written['b.json']!)).toEqual({
    group: { helpB: 'B', tip: 'Tip' },
    undo: { other: 'Keep' },
  })
  expect(JSON.parse(written['common.json']!)).toEqual({})
})

it('returns the selected file from the MCP preview and confirm calls', async () => {
  const ops = [first]
  const { decisions } = await ctx.rpc.invokeLocal('x18n:plan', { ops })
  const choice = decisions[0]!
  expect(choice.default).toBe(resourceId('a.json'))
  const answers = {
    [choice.id]: resourceId('b.json'),
  }
  const rename = { from: first.from, to: first.to, answers }
  const selected = {
    decisions: [],
    changes: expect.arrayContaining([
      { type: 'edit', path: 'b.json' },
      { type: 'edit', path: 'common.json' },
    ]),
  }
  const preview = await ctx.agent.invoke('x18n:rename_key', rename)
  expect(preview).toMatchObject({ ...selected, applied: false })
  expect(preview).toHaveProperty('changes.length', 2)
  expect(await readResources()).toEqual(files)
  const applied = await ctx.agent.invoke('x18n:rename_key', { ...rename, confirm: true })
  expect(applied).toMatchObject({ ...selected, applied: true })
  expect(applied).toHaveProperty('changes.length', 2)
  const written = await readResources()
  expect(written['a.json']).toBe(files['a.json'])
  expect(JSON.parse(written['b.json']!).group.tip).toBe('Tip')
  expect(JSON.parse(written['common.json']!)).toEqual({})
})

it('asks for a new preview if the selected file no longer qualifies', async () => {
  const project = workspace.projects[0]!.project
  async function refresh(path: string, data: object) {
    await writeFile(join(root, path), JSON.stringify(data))
    await project.update([
      { type: 'change', path },
    ])
  }
  await refresh('a.json', {
    group: {
      tip: { a: 'A' },
    },
  })
  await refresh('b.json', {
    group: {
      tip: { b: 'B' },
    },
  })
  const ops = [
    { ...first, to: 'actions:group.tip.label' },
  ]
  const { decisions } = await ctx.rpc.invokeLocal('x18n:plan', { ops })
  const answers = {
    [decisions[0]!.id]: resourceId('b.json'),
  }
  const rename = { from: first.from, to: ops[0]!.to, answers }
  const preview = await ctx.rpc.invokeLocal('x18n:plan', { ops, answers })
  expect(preview.changes.map(c => c.path)).toContain('b.json')
  await refresh('b.json', { group: 'Keep' })
  const before = await readResources()
  await expect(ctx.rpc.invokeLocal('x18n:apply', { ops, answers })).rejects.toMatchObject({ code: 'X18N4004' })
  await expect(ctx.agent.invoke('x18n:rename_key', { ...rename, confirm: true })).rejects.toMatchObject({ code: 'X18N4004' })
  expect(await readResources()).toEqual(before)
})

it('keeps the selected file when apply defaults a second decision', async () => {
  const ops = [
    first,
    {
      type: 'set',
      key: 'actions:group.note',
      locale: 'en',
      value: 'Note',
    } as const,
  ]
  const { decisions } = await ctx.rpc.invokeLocal('x18n:plan', { ops })
  expect(decisions).toHaveLength(2)
  const answers = {
    [decisions[0]!.id]: resourceId('b.json'),
  }
  const preview = await ctx.rpc.invokeLocal('x18n:plan', { ops, answers })
  expect(preview.decisions).toEqual([decisions[1]])
  expect(preview.decisions[0]!.default).toBe(resourceId('a.json'))
  expect(await ctx.rpc.invokeLocal('x18n:apply', { ops, answers })).toMatchObject({ ...preview, applied: true })
  const written = await readResources()
  expect(JSON.parse(written['a.json']!).group).toEqual({ helpA: 'A', note: 'Note' })
  expect(JSON.parse(written['b.json']!).group).toEqual({ helpB: 'B', tip: 'Tip' })
})

it('rejects an explicit unsafe target even when the preview has no pending decision', async () => {
  const rename = { from: first.from, to: 'actions:undo.label' }
  const ops = [
    { type: 'rename', ...rename } as const,
  ]
  const preview = await ctx.rpc.invokeLocal('x18n:plan', { ops })
  expect(preview.decisions).toEqual([])
  expect(preview.changes.map(c => c.path).sort()).toEqual(['b.json', 'common.json'])
  const answers = {
    'target:actions:undo.label:en': resourceId('a.json'),
  }
  await expect(ctx.rpc.invokeLocal('x18n:apply', { ops, answers })).rejects.toMatchObject({ code: 'X18N4002' })
  await expect(ctx.agent.invoke('x18n:rename_key', { ...rename, answers })).rejects.toMatchObject({ code: 'X18N4002' })
  await expect(ctx.agent.invoke('x18n:rename_key', { ...rename, answers, confirm: true })).rejects.toMatchObject({ code: 'X18N4002' })
  expect(await readResources()).toEqual(files)
})
