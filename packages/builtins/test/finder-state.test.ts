import type { Project } from '@x18n/core'
import { createMemoryHost, createProject, resolveConfig } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { createBuiltins } from '../src'
import { json } from './_utils'

function pkg(...deps: string[]): string {
  return json({
    dependencies: Object.fromEntries(deps.map(dep => [dep, '*'])),
  })
}

/** Two projects of one workspace share the plugins, by loading them once as the workspace does. */
async function load(builtins: Awaited<ReturnType<typeof createBuiltins>>, files: Record<string, string>): Promise<{ project: Project, files: Map<string, string> }> {
  const host = createMemoryHost(files)
  const setup = await resolveConfig({ host, config: {}, builtins })
  const project = createProject({ host, setup })
  await project.ready
  return { project, files: host.files }
}

function component(key: string, value: string, before = ''): string {
  return `<script setup lang="ts">\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template>\n  <p>{{ t('${key}') }}</p>\n${before}</template>\n<i18n locale="en">\n{\n  "${key}": "${value}"\n}\n</i18n>\n`
}

describe('finder state', () => {
  it('keeps the blocks of two projects with the same paths apart', async () => {
    const builtins = await createBuiltins()
    const a = await load(builtins, {
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ shared: 'x' }),
      'src/One.vue': component('a1', 'a one'),
      'src/Two.vue': component('a2', 'a two'),
    })
    // The same paths, a different shape: the block of One.vue sits further down.
    const b = await load(builtins, {
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ shared: 'x' }),
      'src/One.vue': component('b1', 'b one', '  <p>a longer template</p>\n'),
      'src/Two.vue': component('b2', 'b two'),
    })
    expect(b.project.message('b1', 'en', 'src/One.vue')?.value).toBe('b one')
    // A change in one project answers for that file: the other project's parsed blocks must not stand in for it.
    a.files.set('src/Two.vue', component('a2', 'a two, edited'))
    await a.project.update([
      {
        type: 'change',
        path: 'src/Two.vue',
      },
    ])
    expect(a.project.message('a2', 'en', 'src/Two.vue')?.value).toBe('a two, edited')
    expect(a.project.message('a1', 'en', 'src/One.vue')?.value).toBe('a one')
  })

  it('keeps another component intact when a block is removed or added', async () => {
    const builtins = await createBuiltins()
    const { project, files } = await load(builtins, {
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ shared: 'x' }),
      'src/One.vue': component('a1', 'a one'),
      'src/Two.vue': component('a2', 'a two'),
    })
    files.set('src/One.vue', `<script setup lang="ts">\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template>\n  <p>{{ t('a1') }}</p>\n</template>\n`)
    await project.update([
      {
        type: 'change',
        path: 'src/One.vue',
      },
    ])
    expect(project.message('a1', 'en', 'src/One.vue')).toBeUndefined()
    expect(project.message('a2', 'en', 'src/Two.vue')?.value).toBe('a two')
    expect(project.analyze().undefinedUsages.map(match => `${match.path}:${match.key}`)).toEqual(['src/One.vue:a1'])

    files.set('src/One.vue', component('a1', 'a one again'))
    await project.update([
      {
        type: 'change',
        path: 'src/One.vue',
      },
    ])
    expect(project.message('a1', 'en', 'src/One.vue')?.value).toBe('a one again')
    expect(project.message('a2', 'en', 'src/Two.vue')?.value).toBe('a two')
    expect(project.analyze().undefinedUsages).toEqual([])

    files.delete('src/One.vue')
    await project.update([
      {
        type: 'delete',
        path: 'src/One.vue',
      },
    ])
    expect(project.message('a1', 'en', 'src/One.vue')).toBeUndefined()
    expect(project.message('a2', 'en', 'src/Two.vue')?.value).toBe('a two')
  })
})
