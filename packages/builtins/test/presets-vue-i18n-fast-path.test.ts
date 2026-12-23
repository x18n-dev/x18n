import type { VueComponentGraph } from '../src/presets/vue-i18n/graph'
import { describe, expect, it } from 'vitest'
import { buildVueComponentGraph, resolveParentScopeWithDependencies } from '../src/presets/vue-i18n/graph'
import { loadParser } from '../src/scanners/shared/js'
import { loadVueParser } from '../src/scanners/shared/vue-compiler'

function vue(options: {
  readonly script?: string
  readonly template?: string
  readonly blocks?: string
}): string {
  const parts: string[] = []
  if (options.script !== undefined)
    parts.push(`<script setup lang="ts">\n${options.script}\n</script>`)
  if (options.template !== undefined)
    parts.push(`<template>\n${options.template}\n</template>`)
  if (options.blocks !== undefined)
    parts.push(options.blocks)
  return `${parts.join('\n')}\n`
}

function fullParserVariant(text: string): string {
  return text.replace(/<script\b([^>]*)>/g, (_, attrs: string) => {
    const withoutLang = attrs.replace(/\blang\s*=\s*['"][^'"]*['"]/, '')
    return `<script${withoutLang} lang="tsx">`
  })
}

function build(files: Readonly<Record<string, string>>, full: boolean): VueComponentGraph | undefined {
  const texts = full
    ? Object.fromEntries(Object.entries(files).map(([path, text]) => [
        path,
        fullParserVariant(text),
      ]))
    : files
  const paths = Object.keys(texts).filter(path => path.endsWith('.vue'))
  return buildVueComponentGraph({
    paths,
    text: path => texts[path],
    allBlocksGlobal: false,
  })
}

function graphView(graph: VueComponentGraph | undefined) {
  if (!graph)
    return undefined
  return {
    components: [
      ...graph.components.entries(),
    ]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, node]) => [
        path,
        {
          registersLocal: node.registersLocal,
          composerUnknown: node.composerUnknown,
          complete: node.complete,
        },
      ]),
    parents: [
      ...graph.parents.entries(),
    ]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, parents]) => [
        path,
        [...parents].sort(),
      ]),
    potentialTargets: [...graph.potentialTargets].sort(),
    resolutions: Object.fromEntries(
      [
        ...graph.components.keys(),
      ]
        .sort()
        .map(path => [
          path,
          resolveParentScopeWithDependencies(graph, path),
        ]),
    ),
  }
}

function expectParity(files: Readonly<Record<string, string>>): void {
  const fast = graphView(build(files, false))
  const full = graphView(build(files, true))
  expect(fast).toBeDefined()
  expect(fast).toEqual(full)
}

describe('vue-i18n component graph fast path parity', () => {
  it('matches the full parser for named imports, aliases and ordinary statements', async () => {
    await Promise.all([
      loadParser(),
      loadVueParser(),
    ])
    expectParity({
      'src/Parent.vue': vue({
        script: [
          'import Child from \'./Child.vue\'',
          'import Header, { helper } from \'./Header.vue\'',
          'import { computed, ref } from \'vue\'',
          'import { useI18n } from \'vue-i18n\'',
          'import \'./side-effect.css\'',
          'const label = computed(() => helper(\'label\'))',
          'const count = ref(0)',
          'if (count.value > 0)',
          '  useI18n({ useScope: \'global\' })',
          'const { t } = useI18n()',
        ].join('\n'),
        template: '<Child /><Header /><span>{{ t(\'local\') }}</span>',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
      'src/Header.vue': vue({
        script: 'const label = \'Header\'',
        template: '<header>Header</header>',
      }),
    })
  })

  it('matches the full parser for aliased and namespace calls with comments and strings', async () => {
    await Promise.all([
      loadParser(),
      loadVueParser(),
    ])
    expectParity({
      'src/Parent.vue': vue({
        script: [
          'import Child from \'./Child.vue\'',
          '// import { useI18n } from \'vue-i18n\'',
          '/* const ignored = useI18n({ useScope: \'global\' }) */',
          'import { useI18n as use } from \'vue-i18n\'',
          'import * as i18n from \'vue-i18n\'',
          'const text = "useI18n({ useScope: \'global\' })"',
          'const alias = use({ useScope: \'parent\' })',
          'i18n.useI18n({ useScope: \'local\' })',
        ].join('\n'),
        template: '<Child />',
        blocks: '<i18n locale="en">{ "local": "Parent local" }</i18n>',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
    })
  })

  it('matches the full parser for nested options and dynamic object keys', async () => {
    await Promise.all([
      loadParser(),
      loadVueParser(),
    ])
    expectParity({
      'src/Parent.vue': vue({
        script: [
          'import Child from \'./Child.vue\'',
          'import { useI18n } from \'vue-i18n\'',
          'const options = { useScope: \'global\' }',
          'useI18n({ ...options })',
        ].join('\n'),
        template: '<Child />',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
      'src/Nested.vue': vue({
        script: [
          'import { useI18n } from \'vue-i18n\'',
          'useI18n({ messages: { en: { list: [\'a\', \'b\'] } }, useScope: \'local\' })',
        ].join('\n'),
        template: '<p>Nested</p>',
      }),
    })
  })

  it('matches the full parser for fallback option shapes', async () => {
    await Promise.all([
      loadParser(),
      loadVueParser(),
    ])
    expectParity({
      'src/Parent.vue': vue({
        script: [
          'import Child from \'./Child.vue\'',
          'import { useI18n } from \'vue-i18n\'',
          'const key = \'label\'',
          'useI18n({ [key]: \'value\' })',
          'useI18n({ ...{}, useScope: \'local\' })',
        ].join('\n'),
        template: '<Child />',
      }),
      'src/Child.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nconst { t } = useI18n({ useScope: \'parent\' })',
        template: '<p>{{ t(\'local\') }}</p>',
      }),
      'src/Fallback.vue': vue({
        script: 'import { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: (\'global\') })',
        template: '<p>Fallback</p>',
      }),
    })
  })
})
