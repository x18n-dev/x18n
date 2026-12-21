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

  it('follows an aliased useI18n import in component scope analysis', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n as useI18nLocal } from \'vue-i18n\'\nuseI18nLocal()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Parent.vue')
  })

  it('follows a namespace useI18n import in component scope analysis', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport * as vueI18n from \'vue-i18n\'\nvueI18n.useI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Parent.vue')
  })

  it('treats another attribute name containing global as a local block in the fast path', async () => {
    for (const script of ['import Child from \'./Child.vue\'\nuseI18n()', 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()']) {
      const { project } = await createTestProject({
        'package.json': pkg('vue-i18n'),
        'src/locales/en.json': json({}),
        'src/Parent.vue': vue({
          script,
          template: '<Child />',
          blocks: '<i18n data-global="true" locale="en">{ "local": "Parent local" }</i18n>',
        }),
        'src/Child.vue': vue({
          script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
          template: '<p>{{ t(\'local\') }}</p>',
        }),
      })
      expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Parent.vue')
    }
  })

  it('treats a src path containing global as a local block in the fast path', async () => {
    for (const script of ['import Child from \'./Child.vue\'\nuseI18n()', 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()']) {
      const { project } = await createTestProject({
        'package.json': pkg('vue-i18n'),
        'src/locales/en.json': json({}),
        'src/locales/global.json': json({ local: 'Parent local' }),
        'src/Parent.vue': vue({
          script,
          template: '<Child />',
          blocks: '<i18n src="./locales/global.json"></i18n>',
        }),
        'src/Child.vue': vue({
          script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
          template: '<p>{{ t(\'local\') }}</p>',
        }),
      })
      expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Parent.vue')
    }
  })

  it('clears a parent binding when the parent component is deleted', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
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
    files.delete('src/Parent.vue')
    await project.update([
      { type: 'delete', path: 'src/Parent.vue' },
    ])
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
    expect(usageOf(project, 'src/Child.vue', 'local').file).toBeUndefined()
  })

  it('keeps parent scope conservative when another parent renders children with h()', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/RenderParent.vue': [
        '<script setup lang="ts">',
        'import Child from \'./Child.vue\'',
        'import { h } from \'vue\'',
        'useI18n({ useScope: \'local\' })',
        'const render = () => h(Child)',
        '</script>',
        '<i18n locale="en">{ "local": "Render parent local" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
  })

  it('keeps parent scope conservative when another parent renders children as JSX', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/JsxParent.vue': [
        '<script setup lang="jsx">',
        'import Child from \'./Child.vue\'',
        'useI18n({ useScope: \'local\' })',
        'const view = <Child />',
        '</script>',
        '<template><p>empty</p></template>',
        '<i18n locale="en">{ "local": "JSX parent local" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
  })

  it('records nested layout parents as the child edge owner', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Layout from \'./Layout.vue\'\nimport Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Layout><Child /></Layout>',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Layout.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<slot />',
        blocks: '<i18n locale="en">{ "local": "Layout local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Layout.vue')
    expect(project.lookup('local', 'en', 'src/Layout.vue')?.value).toBe('Layout local')
  })

  it('records edges for lowercase registered component tags', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Parent.vue')
  })

  it('keeps the graph incomplete for unsupported template languages', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/TemplateParent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Template parent local" }</i18n>',
      }),
      'src/PugParent.vue': [
        '<script setup lang="ts">',
        'import Child from \'./Child.vue\'',
        'useI18n({ useScope: \'local\' })',
        '</script>',
        '<template lang="pug">',
        '  Child',
        '</template>',
        '<i18n locale="en">{ "local": "Pug parent local" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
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

  it('treats inline messages as local scope and keeps the global block inactive', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/App.vue': vue({
        script: 'import Reader from \'./Reader.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n({ messages: { en: { inline: \'Inline\' } } })',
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
    expect(project.message('globalBlockOnly', 'en')).toBeUndefined()
    expect(project.lookup('globalBlockOnly', 'en', 'src/Reader.vue')).toBeUndefined()
  })

  it('recognizes an aliased useI18n global composer for block activation', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/App.vue': vue({
        script: 'import Reader from \'./Reader.vue\'\nimport { useI18n as use } from \'vue-i18n\'\nuse({ useScope: \'global\' })',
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
  })

  it('recognizes a namespace useI18n global composer for block activation', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/App.vue': vue({
        script: 'import Reader from \'./Reader.vue\'\nimport * as vueI18n from \'vue-i18n\'\nvueI18n.useI18n({ useScope: \'global\' })',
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
  })

  it('parses JSX scripts with their declared lang for block activation', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/App.vue': [
        '<script setup lang="jsx">',
        'import Reader from \'./Reader.vue\'',
        'const tree = <div />',
        'useI18n({ useScope: \'local\' })',
        '</script>',
        '<template><Reader /></template>',
        '<i18n locale="en">{ "localOnly": "Local" }</i18n>',
        '<i18n global locale="en">{ "globalBlockOnly": "Global block" }</i18n>',
        '',
      ].join('\n'),
      'src/Reader.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n()',
        template: '<p>{{ t(\'globalBlockOnly\') }}</p>',
      }),
    })
    expect(project.message('globalBlockOnly', 'en')).toBeUndefined()
  })

  it('keeps a global block active when its script cannot be parsed', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/App.vue': [
        '<script setup lang="ts">',
        'const broken = (',
        '</script>',
        '<template><Reader /></template>',
        '<i18n global locale="en">{ "globalBlockOnly": "Global block" }</i18n>',
        '',
      ].join('\n'),
      'src/Reader.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n()',
        template: '<p>{{ t(\'globalBlockOnly\') }}</p>',
      }),
    })
    expect(project.message('globalBlockOnly', 'en')?.value).toBe('Global block')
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

  it('finds a newly added first i18n option on update', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': 'import { createI18n } from \'vue-i18n\'\ncreateI18n({ locale: \'en\' })\n',
      'src/Child.vue': vue({
        template: '<p>{{ $t(\'optionKey\') }}</p>',
      }),
    })
    expect(project.message('optionKey', 'en', 'src/Child.vue')).toBeUndefined()

    files.set('src/Child.vue', vue({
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
    }))
    await project.update([
      { type: 'change', path: 'src/Child.vue' },
    ])

    expect(project.message('optionKey', 'en', 'src/Child.vue')?.value).toBe('From option')
    expect(usageOf(project, 'src/Child.vue', 'optionKey').file).toBe('src/Child.vue')
  })

  it('maps legacy component APIs to the file layer without changing global composer calls', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': 'import { createI18n } from \'vue-i18n\'\ncreateI18n({ locale: \'en\' })\n',
      'src/Child.vue': vue({
        template: '<p>{{ $t(\'tKey\') }} {{ $te(\'teKey\') }} {{ $tm(\'tmKey\') }} {{ $i18n.t(\'i18nKey\') }} {{ i18n.global.t(\'globalKey\') }}</p>',
        blocks: '<i18n locale="en">{ "tKey": "T", "teKey": "TE", "tmKey": "TM", "i18nKey": "I18N", "globalKey": "GLOBAL" }</i18n>',
      }),
    })

    expect(usageOf(project, 'src/Child.vue', 'tKey').file).toBe('src/Child.vue')
    expect(usageOf(project, 'src/Child.vue', 'teKey').file).toBe('src/Child.vue')
    expect(usageOf(project, 'src/Child.vue', 'tmKey').file).toBe('src/Child.vue')
    expect(usageOf(project, 'src/Child.vue', 'i18nKey').file).toBe('src/Child.vue')
    expect(usageOf(project, 'src/Child.vue', 'globalKey').layer).toBe('global')
    expect(usageOf(project, 'src/Child.vue', 'globalKey').file).toBeUndefined()
  })

  it('does not remap other plugin dollar callees to the component file layer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': 'import { createI18n } from \'vue-i18n\'\ncreateI18n({ locale: \'en\' })\n',
      'src/Child.vue': vue({
        template: '<p>{{ $translate(\'foreign\') }}</p>',
        blocks: '<i18n locale="en">{ "foreign": "Local" }</i18n>',
      }),
    }, {
      usage: {
        calls: [
          { callee: '$translate' },
        ],
      },
    })
    expect(usageOf(project, 'src/Child.vue', 'foreign').layer).toBe('global')
  })

  it('merges a root component block imported without an extension through createApp(h(App))', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': [
        'import { createApp, h } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App\'',
        'const i18n = createI18n({ locale: \'en\' })',
        'createApp(h(App)).use(i18n)',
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
