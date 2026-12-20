import type { Project } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { createTestProject, json } from './_utils'

function pkg(...deps: string[]): string {
  return json({
    dependencies: Object.fromEntries(deps.map(dep => [dep, '*'])),
  })
}

function vue(options: {
  readonly script?: string
  readonly template?: string
  readonly blocks?: string
  readonly setup?: boolean
}): string {
  const parts: string[] = []
  if (options.script !== undefined) {
    parts.push(options.setup === false
      ? `<script>\n${options.script}\n</script>`
      : `<script setup lang="ts">\n${options.script}\n</script>`)
  }
  if (options.template !== undefined)
    parts.push(`<template>\n${options.template}\n</template>`)
  if (options.blocks !== undefined)
    parts.push(options.blocks)
  return `${parts.join('\n')}\n`
}

function usageOf(project: Project, path: string, key: string) {
  const usage = project.usages().find(match => match.usage.path === path && match.usage.key === key)?.usage
  if (!usage)
    throw new Error(`No usage of "${key}" in ${path}`)
  return usage
}

describe('vue-i18n component scope graph', () => {
  it('resolves a parent scope call through a statically rendered parent block', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ shared: 'Shared' }),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })

    const usage = usageOf(project, 'src/Child.vue', 'local')
    expect(usage.layer).toBe('file')
    expect(usage.file).toBe('src/Parent.vue')
    expect(project.lookup('local', 'en', 'src/Parent.vue')?.value).toBe('Parent local')
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('re-resolves a parent binding when the parent component changes', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Grand.vue': vue({
        script: 'import Parent from \'./Parent.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Parent />',
        blocks: '<i18n locale="en">{ "local": "Grand local" }</i18n>',
      }),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })

    expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Parent.vue')

    files.set('src/Parent.vue', vue({
      script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'global\' })',
      template: '<Child />',
    }))
    await project.update([
      { type: 'change', path: 'src/Parent.vue' },
    ])

    expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Grand.vue')
    expect(project.lookup('local', 'en', 'src/Grand.vue')?.value).toBe('Grand local')
  })

  it('skips a parent that only reads the global composer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ shared: 'Shared' }),
      'src/Grand.vue': vue({
        script: 'import Parent from \'./Parent.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Parent />',
        blocks: '<i18n locale="en">{ "local": "Grand local" }</i18n>',
      }),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'global\' })',
        template: '<Child />',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })

    const usage = usageOf(project, 'src/Child.vue', 'local')
    expect(usage.layer).toBe('file')
    expect(usage.file).toBe('src/Grand.vue')
  })

  it('keeps a parent call conservative under a dynamic component', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<component :is="Child" />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })

    const usage = usageOf(project, 'src/Child.vue', 'local')
    expect(usage.layer).toBe('global')
    expect(project.analyze().undefinedUsages.map(match => match.key)).toEqual(['local'])
  })
})

describe('vue-i18n mixed block activation', () => {
  it('does not expose a global block of a component that only builds a local composer', async () => {
    const files = {
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/App.vue': vue({
        script: 'import Reader from \'./Reader.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Reader />',
        blocks: [
          '<i18n locale="en">{ "localOnly": "Local" }</i18n>',
          '<i18n global locale="en">{ "globalBlockOnly": "Global block" }</i18n>',
        ].join('\n'),
      }),
      'src/Reader.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n()',
        template: '<p>{{ t(\'globalBlockOnly\') }}</p>',
      }),
    }
    const { project } = await createTestProject(files)
    expect(project.message('globalBlockOnly', 'en')).toBeUndefined()
    expect(project.lookup('globalBlockOnly', 'en', 'src/Reader.vue')).toBeUndefined()
  })

  it('exposes a global block of a component that builds a global composer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/App.vue': vue({
        script: 'import Reader from \'./Reader.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'global\' })',
        template: '<Reader />',
        blocks: [
          '<i18n locale="en">{ "localOnly": "Local" }</i18n>',
          '<i18n global locale="en">{ "globalBlockOnly": "Global block" }</i18n>',
        ].join('\n'),
      }),
      'src/Reader.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n()',
        template: '<p>{{ t(\'globalBlockOnly\') }}</p>',
      }),
    })
    expect(project.message('globalBlockOnly', 'en')?.value).toBe('Global block')
    expect(project.lookup('globalBlockOnly', 'en', 'src/Reader.vue')?.value).toBe('Global block')
  })
})

describe('vue-i18n legacy component i18n options', () => {
  it('reads a component i18n option through $t in a legacy project', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': 'import { createI18n } from \'vue-i18n\'\ncreateI18n({ locale: \'en\' })\n',
      'src/Child.vue': vue({
        script: [
          'export default {',
          '  i18n: {',
          '    messages: {',
          '      en: { optionKey: \'From option\' },',
          '    },',
          '  },',
          '}',
        ].join('\n'),
        template: '<p>{{ $t(\'optionKey\') }}</p>',
        setup: false,
      }),
    })
    expect(project.message('optionKey', 'en', 'src/Child.vue')?.value).toBe('From option')
    const usage = usageOf(project, 'src/Child.vue', 'optionKey')
    expect(usage.file).toBe('src/Child.vue')
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('merges a root component i18n option into the shared layer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App.vue\'',
        'const i18n = createI18n({ locale: \'en\' })',
        'createApp(App).use(i18n)',
      ].join('\n'),
      'src/App.vue': vue({
        script: [
          'export default {',
          '  i18n: {',
          '    messages: {',
          '      en: { rootKey: \'Root option\' },',
          '    },',
          '  },',
          '}',
        ].join('\n'),
        template: '<Child />',
        setup: false,
        blocks: '',
      }),
      'src/Child.vue': vue({
        template: '<p>{{ $t(\'rootKey\') }}</p>',
      }),
    })
    expect(project.message('rootKey', 'en')?.value).toBe('Root option')
    expect(project.lookup('rootKey', 'en', 'src/Child.vue')?.value).toBe('Root option')
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('merges a root component block into the shared layer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App.vue\'',
        'const i18n = createI18n({ locale: \'en\' })',
        'createApp(App).use(i18n)',
      ].join('\n'),
      'src/App.vue': vue({
        template: '<Child />',
        blocks: '<i18n locale="en">{ "rootBlock": "Root block" }</i18n>',
      }),
      'src/Child.vue': vue({
        template: '<p>{{ $t(\'rootBlock\') }}</p>',
      }),
    })
    expect(project.message('rootBlock', 'en')?.value).toBe('Root block')
    expect(project.lookup('rootBlock', 'en', 'src/Child.vue')?.value).toBe('Root block')
  })
})
