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

  it('resolves parent scope through tsconfig path aliases', async () => {
    for (const script of ['import Child from \'@/Child.vue\'\nuseI18n()', 'import Child from \'@/Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()']) {
      const { project } = await createTestProject({
        'package.json': pkg('vue-i18n'),
        'tsconfig.json': json({
          compilerOptions: {
            baseUrl: '.',
            paths: {
              '@/*': ['./src/*'],
            },
          },
        }),
        'src/locales/en.json': json({}),
        'src/Parent.vue': vue({
          script,
          template: '<Child />',
          blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
        }),
        'src/Child.vue': vue({
          script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
          template: '<p>{{ t(\'local\') }}</p>',
        }),
      })
      expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Parent.vue')
    }
  })

  it('resolves parent scope through Vite aliases', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'vite.config.ts': [
        'import { fileURLToPath, URL } from \'node:url\'',
        'import { defineConfig } from \'vite\'',
        'export default defineConfig({',
        '  resolve: {',
        '    alias: {',
        '      \'@\': fileURLToPath(new URL(\'./src\', import.meta.url)),',
        '      \'~\': \'./src\',',
        '    },',
        '  },',
        '})',
        '',
      ].join('\n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'~/Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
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

  it('detects a legacy root component imported through a path alias', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'tsconfig.json': json({
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
          },
        },
      }),
      'src/main.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'@/App.vue\'',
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
  })

  it('detects a legacy root component from a custom Vite entry', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'vite.config.ts': [
        'import path from \'node:path\'',
        'import { defineConfig } from \'vite\'',
        'export default defineConfig({',
        '  build: {',
        '    rollupOptions: {',
        '      input: [path.resolve(__dirname, \'src/boot/client.ts\')],',
        '    },',
        '  },',
        '  resolve: {',
        '    alias: [{ find: \'@\', replacement: path.resolve(__dirname, \'src\') }],',
        '  },',
        '})',
        '',
      ].join('\n'),
      'src/boot/client.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'@/App.vue\'',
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
  })

  it('detects a legacy root component from an index.html script entry', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'index.html': '<script type="module" src="/src/boot/client.ts"></script>\n',
      'src/boot/client.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'../App.vue\'',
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

  it('keeps path aliases conservative when tsconfig cannot be read', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'tsconfig.json': '{ invalid json',
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'@/Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
  })

  it('keeps aliases conservative when tsconfig extends cannot be resolved', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'tsconfig.json': json({
        extends: './missing.json',
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
          },
        },
      }),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'@/Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
  })

  it('keeps Vite aliases conservative when the alias shape is unsupported', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'vite.config.ts': [
        'import path from \'node:path\'',
        'const aliases = { \'@\': path.resolve(__dirname, \'src\') }',
        'export default { resolve: { alias: { ...aliases, \'~\': path.resolve(__dirname, \'wrong\') } } }',
        '',
      ].join('\n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'@/Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
      'wrong/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
    expect(usageOf(project, 'wrong/Child.vue', 'local').layer).toBe('global')
  })

  it('ignores scripts inside HTML comments and raw text elements', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'index.html': [
        '<style>.x::before { content: "<script src=\'/src/fake.ts\'></script>"; }</style>',
        '<!-- <script type="module" src="/src/fake.ts"></script> -->',
        '<script type="module" src="/src/boot/client.ts"></script>',
        '',
      ].join('\n'),
      'src/fake.ts': [
        'import { createI18n } from \'vue-i18n\'',
        'createI18n({ locale: \'en\' })',
      ].join('\n'),
      'src/boot/client.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'../App.vue\'',
        'const i18n = createI18n({ legacy: false, locale: \'en\' })',
        'createApp(App).use(i18n)',
      ].join('\n'),
      'src/App.vue': vue({
        template: '<p>App</p>',
        blocks: '<i18n locale="en">{ "rootOnly": "Root only" }</i18n>',
      }),
    })
    expect(project.message('rootOnly', 'en')).toBeUndefined()
  })

  it('prefers native tags over same-named component imports', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'tsconfig.json': json({
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
          },
        },
      }),
      'src/locales/en.json': json({}),
      'src/Header.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
      'src/Root.vue': vue({
        script: 'import Header from \'./Header.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Header />',
        blocks: '<i18n locale="en">{ "local": "Root local" }</i18n>',
      }),
      'src/Survey.vue': vue({
        script: 'import Header from \'@/Header.vue\'',
        template: '<header>survey</header>',
      }),
    })
    const usage = usageOf(project, 'src/Header.vue', 'local')
    expect(usage.layer).toBe('file')
    expect(usage.file).toBe('src/Root.vue')
  })

  it('reads a static Vite top-level input', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'vite.config.ts': 'export default { input: \'src/boot/client.ts\' }\n',
      'index.html': '<script type="module" src="/src/other.ts"></script>\n',
      'src/other.ts': [
        'import { createI18n } from \'vue-i18n\'',
        'createI18n({ legacy: false, locale: \'en\' })',
      ].join('\n'),
      'src/boot/client.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'../App.vue\'',
        'const i18n = createI18n({ locale: \'en\' })',
        'createApp(App).use(i18n)',
      ].join('\n'),
      'src/App.vue': vue({
        template: '<p>App</p>',
        blocks: '<i18n locale="en">{ "rootBlock": "Root block" }</i18n>',
      }),
    })
    expect(project.message('rootBlock', 'en')?.value).toBe('Root block')
  })

  it('keeps entries conservative when an HTML entry has an inline module script', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'index.html': [
        '<script type="module">',
        'import { createI18n } from \'vue-i18n\'',
        'createI18n({ legacy: false, locale: \'en\' })',
        '</script>',
        '<script type="module" src="/src/setup.ts"></script>',
        '',
      ].join('\n'),
      'src/setup.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App.vue\'',
        'const i18n = createI18n({ locale: \'en\' })',
        'createApp(App).use(i18n)',
      ].join('\n'),
      'src/App.vue': vue({
        template: '<p>App</p>',
        blocks: '<i18n locale="en">{ "rootBlock": "Root block" }</i18n>',
      }),
    })
    expect(project.message('rootBlock', 'en')).toBeUndefined()
  })

  it('uses the most specific tsconfig paths pattern', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'tsconfig.json': json({
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
            '@/ui/*': ['./packages/ui/*'],
          },
        },
      }),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'@/ui/Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/ui/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
      'packages/ui/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'packages/ui/Child.vue', 'local').file).toBe('src/Parent.vue')
    expect(usageOf(project, 'src/ui/Child.vue', 'local').layer).toBe('global')
  })

  it('marks malformed compilerOptions as opaque', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'tsconfig.json': json({
        extends: './tsconfig.base.json',
        compilerOptions: 'bad',
      }),
      'tsconfig.base.json': json({
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
          },
        },
      }),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'@/Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
  })

  it('skips HTML raw text tags and only reads real tag attributes', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'index.html': [
        '<iframe><script type="module" src="/src/fake.ts"></script></iframe>',
        '<script type="module" data-note=" src=\'/src/fake.ts\'" src="/src/main.ts"></script>',
        '',
      ].join('\n'),
      'src/fake.ts': [
        'import { createI18n } from \'vue-i18n\'',
        'createI18n({ locale: \'en\' })',
      ].join('\n'),
      'src/main.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App.vue\'',
        'const i18n = createI18n({ legacy: false, locale: \'en\' })',
        'createApp(App).use(i18n)',
      ].join('\n'),
      'src/App.vue': vue({
        template: '<p>App</p>',
        blocks: '<i18n locale="en">{ "rootBlock": "Root block" }</i18n>',
      }),
    })
    expect(project.message('rootBlock', 'en')).toBeUndefined()
  })

  it('does not treat arbitrary member calls as path helpers', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'vite.config.ts': [
        'const helper = { resolve: () => \'src\' }',
        'export default { resolve: { alias: { \'@\': helper.resolve() } } }',
        '',
      ].join('\n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'@/Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
  })
})

describe('vue-i18n global component graph', () => {
  it('resolves parent scope through a statically registered global component', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'tsconfig.json': json({
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
          },
        },
      }),
      'src/locales/en.json': json({}),
      'src/main.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App.vue\'',
        'import GlobalChild from \'@/Child.vue\'',
        'const i18n = createI18n({ legacy: false, locale: \'en\' })',
        'createApp(App).component(\'GlobalChild\', GlobalChild).use(i18n)',
      ].join('\n'),
      'src/App.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<global-child />',
        blocks: '<i18n locale="en">{ "local": "App local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    const usage = usageOf(project, 'src/Child.vue', 'local')
    expect(usage.layer).toBe('file')
    expect(usage.file).toBe('src/App.vue')
  })

  it('ignores unrelated unknown tags when resolving a parent scope', async () => {
    for (const full of [false, true]) {
      const { project } = await createTestProject({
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
        'src/Other.vue': vue({
          ...(full
            ? { script: 'export default {}' }
            : {}),
          template: '<UnknownWidget />',
        }),
      })
      expect(usageOf(project, 'src/Child.vue', 'local').file).toBe('src/Parent.vue')
    }
  })

  it('stays conservative when global registration is dynamic', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/main.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App.vue\'',
        'import Child from \'./Child.vue\'',
        'const name = \'DynamicChild\'',
        'const i18n = createI18n({ legacy: false, locale: \'en\' })',
        'createApp(App).component(name, Child).use(i18n)',
      ].join('\n'),
      'src/App.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "App local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
  })
})

describe('vue-i18n template key attributes', () => {
  it('reads a keypath through the component own local composer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/components/Banner.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'local\' })',
        template: '<i18n-t keypath="sale" tag="p" />',
        blocks: '<i18n locale="en">{ "sale": "Today" }</i18n>',
      }),
    })
    const usage = usageOf(project, 'src/components/Banner.vue', 'sale')
    expect([usage.layer, usage.file]).toEqual(['file', 'src/components/Banner.vue'])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-key' || d.code === 'x18n:unused-key')).toEqual([])
  })

  it('reads a bound keypath expression through the component own local composer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/components/Banner.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'local\' })',
        template: '<i18n-t :keypath="ok ? \'sale\' : \'other\'" />',
        blocks: '<i18n locale="en">{ "sale": "Today", "other": "Other" }</i18n>',
      }),
    })
    expect(project.usages().filter(m => m.usage.path === 'src/components/Banner.vue' && m.usage.layer === 'file').map(m => m.usage.key)).toEqual(['sale', 'other'])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-key' || d.code === 'x18n:unused-key')).toEqual([])
  })

  it('keeps a scope="global" keypath on the shared layer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/components/Banner.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'local\' })',
        template: '<i18n-t keypath="sale" scope="global" />',
        blocks: '<i18n locale="en">{ "sale": "Today" }</i18n>',
      }),
    })
    const usage = usageOf(project, 'src/components/Banner.vue', 'sale')
    expect([usage.layer, usage.file]).toEqual(['global', undefined])
    expect(project.analyze().diagnostics.some(d => d.code === 'x18n:missing-key' && d.key === 'sale')).toBe(true)
  })

  it('reads a keypath through the nearest parent local composer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        template: '<i18n-t keypath="local" />',
      }),
    })
    const usage = usageOf(project, 'src/Child.vue', 'local')
    expect([usage.layer, usage.file]).toEqual(['file', 'src/Parent.vue'])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-key' || d.code === 'x18n:unused-key')).toEqual([])
  })

  it('re-resolves a keypath when its parent gains a local composer', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/Parent.vue': vue({
        template: '<Child />',
      }),
      'src/Child.vue': vue({
        template: '<i18n-t keypath="local" />',
      }),
    })
    expect(usageOf(project, 'src/Child.vue', 'local').layer).toBe('global')
    files.set('src/Parent.vue', vue({
      script: 'import Child from \'./Child.vue\'\nimport { useI18n } from \'vue-i18n\'\nuseI18n()',
      template: '<Child />',
      blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
    }))
    await project.update([
      { type: 'change', path: 'src/Parent.vue' },
    ])
    expect([usageOf(project, 'src/Child.vue', 'local').layer, usageOf(project, 'src/Child.vue', 'local').file]).toEqual(['file', 'src/Parent.vue'])
  })

  it('reads a keypath through the component own local composer when the graph is incomplete', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/components/Banner.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst icon = () => h(\'i\')\nuseI18n({ useScope: \'local\' })',
        template: '<i18n-t keypath="sale" tag="p" />',
        blocks: '<i18n locale="en">{ "sale": "Today" }</i18n>',
      }),
    })
    const usage = usageOf(project, 'src/components/Banner.vue', 'sale')
    expect([usage.layer, usage.file]).toEqual(['file', 'src/components/Banner.vue'])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-key' || d.code === 'x18n:unused-key')).toEqual([])
  })

  it('keeps a v-bind object keypath on the shared layer conservatively', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({}),
      'src/components/Banner.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'local\' })',
        template: '<i18n-t keypath="sale" v-bind="{ scope: \'global\' }" />',
        blocks: '<i18n locale="en">{ "sale": "Today" }</i18n>',
      }),
    })
    expect(usageOf(project, 'src/components/Banner.vue', 'sale').layer).toBe('global')
  })
})
