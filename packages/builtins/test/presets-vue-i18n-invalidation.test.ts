import type { Plugin } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { createTestProject, json } from './_utils'

function pkg(...deps: string[]): string {
  return json({
    dependencies: Object.fromEntries(deps.map(dep => [dep, '*'])),
  })
}

function vue(script: string, template = '<p>{{ t(\'local\') }}</p>', blocks = ''): string {
  return `<script setup lang="ts">\n${script}\n</script>\n<template>\n${template}\n</template>\n${blocks}\n`
}

function baseFiles(): Record<string, string> {
  return {
    'package.json': pkg('vue-i18n'),
    'src/locales/en.json': json({ shared: 'Shared' }),
    'src/ParentA.vue': vue(
      'import ChildA from \'./ChildA.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
      '<ChildA />',
      '<i18n locale="en">{ "local": "A local" }</i18n>',
    ),
    'src/ChildA.vue': vue('import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })'),
    'src/ParentB.vue': vue(
      'import ChildB from \'./ChildB.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
      '<ChildB />',
      '<i18n locale="en">{ "local": "B local" }</i18n>',
    ),
    'src/ChildB.vue': vue('import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })'),
    'src/Unrelated.vue': vue('const x = 1', '<p>unrelated</p>'),
  }
}

function tracked(): { plugin: Plugin, calls: () => number } {
  let calls = 0
  return {
    plugin: {
      name: 'test-binding-counter',
      bindUsage() {
        calls++
        return undefined
      },
      usageRevision: () => 'constant',
    },
    calls: () => calls,
  }
}

async function projectWithCounter(files: Record<string, string> = baseFiles()) {
  const counter = tracked()
  const { project, files: hostFiles } = await createTestProject(files, {
    plugins: [counter.plugin],
  })
  project.usages()
  let count = 0
  return {
    project,
    files: hostFiles,
    calls: () => count,
    reset: () => {
      count = counter.calls()
    },
    taken: () => counter.calls() - count,
  }
}

describe('vue-i18n component scope invalidation', () => {
  it('does not re-resolve parent-scope usages when an unrelated component is deleted', async () => {
    const p = await projectWithCounter()
    p.reset()
    p.files.delete('src/Unrelated.vue')
    await p.project.update([
      { type: 'delete', path: 'src/Unrelated.vue' },
    ])
    p.project.usages()
    expect(p.taken()).toBe(0)
  })

  it('re-resolves only the child of a deleted parent component', async () => {
    const p = await projectWithCounter()
    p.reset()
    p.files.delete('src/ParentA.vue')
    await p.project.update([
      { type: 'delete', path: 'src/ParentA.vue' },
    ])
    p.project.usages()
    expect(p.taken()).toBe(1)
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildA.vue')?.usage.layer).toBe('global')
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildB.vue')?.usage.file).toBe('src/ParentB.vue')
  })

  it('re-resolves only the child of a changed parent component', async () => {
    const p = await projectWithCounter()
    p.reset()
    p.files.set('src/ParentA.vue', vue(
      'import ChildA from \'./ChildA.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'global\' })',
      '<ChildA />',
    ))
    await p.project.update([
      { type: 'change', path: 'src/ParentA.vue' },
    ])
    p.project.usages()
    expect(p.taken()).toBe(1)
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildA.vue')?.usage.layer).toBe('global')
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildB.vue')?.usage.file).toBe('src/ParentB.vue')
  })

  it('re-resolves a child whose parent chain loses an intermediate component', async () => {
    const p = await projectWithCounter({
      ...baseFiles(),
      'src/Grand.vue': vue(
        'import ParentC from \'./ParentC.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        '<ParentC />',
        '<i18n locale="en">{ "local": "Grand local" }</i18n>',
      ),
      'src/ParentC.vue': vue(
        'import ChildC from \'./ChildC.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'global\' })',
        '<ChildC />',
      ),
      'src/ChildC.vue': vue('import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })'),
    })
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildC.vue')?.usage.file).toBe('src/Grand.vue')
    p.reset()
    p.files.delete('src/ParentC.vue')
    await p.project.update([
      { type: 'delete', path: 'src/ParentC.vue' },
    ])
    p.project.usages()
    expect(p.taken()).toBe(1)
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildC.vue')?.usage.layer).toBe('global')
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildB.vue')?.usage.file).toBe('src/ParentB.vue')
  })

  it('re-resolves only the dependent child when a local block changes', async () => {
    const p = await projectWithCounter()
    p.reset()
    p.files.set('src/ParentA.vue', vue(
      'import ChildA from \'./ChildA.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
      '<ChildA />',
      '<i18n locale="en">{ "local": "A local 2" }</i18n>',
    ))
    await p.project.update([
      { type: 'change', path: 'src/ParentA.vue' },
    ])
    p.project.usages()
    expect(p.taken()).toBe(1)
  })

  it('does not re-resolve parent-scope usages when a global resource adds a key', async () => {
    const p = await projectWithCounter()
    p.reset()
    p.files.set('src/locales/en.json', json({ shared: 'Shared', added: 'Added' }))
    await p.project.update([
      { type: 'change', path: 'src/locales/en.json' },
    ])
    p.project.usages()
    expect(p.taken()).toBe(0)
  })

  it('re-resolves parent-scope usages when an imported component file appears or disappears', async () => {
    const p = await projectWithCounter({
      ...baseFiles(),
      'src/ParentD.vue': vue(
        'import ChildD from \'./ChildD.vue\'\nimport Missing from \'./Missing.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        '<ChildD />',
        '<i18n locale="en">{ "local": "D local" }</i18n>',
      ),
      'src/ChildD.vue': vue('import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })'),
    })
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildD.vue')?.usage.layer).toBe('global')

    p.files.set('src/Missing.vue', vue('const x = 1', '<p>missing</p>'))
    await p.project.update([
      { type: 'create', path: 'src/Missing.vue' },
    ])
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildD.vue')?.usage.file).toBe('src/ParentD.vue')

    p.files.delete('src/Missing.vue')
    await p.project.update([
      { type: 'delete', path: 'src/Missing.vue' },
    ])
    expect(p.project.usages().find(match => match.usage.path === 'src/ChildD.vue')?.usage.layer).toBe('global')
  })
})
