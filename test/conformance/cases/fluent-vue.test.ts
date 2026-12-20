import type { Project } from '@x18n/core'
import { FluentBundle, FluentResource } from '@fluent/bundle'
import { describe, it } from 'vitest'
import { fluentAdapter } from '../adapters/fluent'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'

function fluentReader(locale: string, roots: readonly string[], blocks: readonly string[] = []): (key: string) => string | undefined {
  const bundle = new FluentBundle(locale)
  for (const root of roots)
    bundle.addResource(new FluentResource(root))
  for (const block of blocks)
    bundle.addResource(new FluentResource(block), { allowOverrides: true })
  return (key) => {
    const message = bundle.getMessage(key)
    if (!message?.value)
      return undefined
    return bundle.formatPattern(message.value)
  }
}

function fluentAttribute(locale: string, root: string, key: string, attribute: string): string | undefined {
  const bundle = new FluentBundle(locale)
  bundle.addResource(new FluentResource(root))
  const pattern = bundle.getMessage(key)?.attributes?.[attribute]
  return pattern
    ? bundle.formatPattern(pattern)
    : undefined
}

function x18nValue(project: Project, path: string, key: string, locale: string): string | undefined {
  const usage = project.usages().find(match => match.usage.path === path && match.usage.raw === key)?.usage
  if (!usage)
    throw new Error(`No usage of "${key}" in ${path}`)
  const usageKey = usage.key
  if (usageKey === undefined)
    throw new Error(`Usage of "${key}" in ${path} has no resolved key`)
  const message = usage.layer === 'file'
    ? project.lookup(usageKey, locale, usage.file)
    : project.message(usageKey, locale)
  const value = message?.value
  return value === undefined || value === null
    ? undefined
    : String(value)
}

describe('fluent-vue component block cases', () => {
  it('attaches a shared src block to each referencing component and not to others', async () => {
    const shared = 'shared = Shared EN\n'
    const files = {
      'locales/en.ftl': '',
      'shared/en.ftl': shared,
      'src/A.vue': `<template><p>{{ $t('shared') }}</p></template>\n<fluent locale="en" src="../shared/en.ftl"></fluent>\n`,
      'src/B.vue': `<template><p>{{ $t('shared') }}</p></template>\n<fluent locale="en" src="../shared/en.ftl"></fluent>\n`,
      'src/C.vue': '<template><p>{{ $t(\'shared\') }}</p></template>\n',
    }
    const project = await fixtureProject(fluentAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: { en: {} },
      config: {
        resources: [
          { pattern: 'locales/{locale}.ftl' },
        ],
      },
      files,
    })
    const componentRuntime = fluentReader('en', [], [shared])
    const rootRuntime = fluentReader('en', [])

    for (const path of ['src/A.vue', 'src/B.vue'] as const) {
      expectConformance({
        capability: 'scope',
        runtime: fluentAdapter.id,
        version: fluentAdapter.version,
        caseId: `scope-fluent-vue-shared-src-${path === 'src/A.vue'
          ? 'a'
          : 'b'}`,
        detail: `${path} shared src block`,
        expected: 'Shared EN',
        x18n: x18nValue(project, path, 'shared', 'en'),
        runtimeValue: componentRuntime('shared'),
      })
    }
    expectConformance({
      capability: 'scope',
      runtime: fluentAdapter.id,
      version: fluentAdapter.version,
      caseId: 'scope-fluent-vue-shared-src-non-host',
      detail: 'src/C.vue has no block and does not read the shared src file',
      expected: undefined,
      x18n: x18nValue(project, 'src/C.vue', 'shared', 'en'),
      runtimeValue: rootRuntime('shared'),
    })
  })

  it('keeps the last same-locale block when two blocks share a locale', async () => {
    const files = {
      'locales/en.ftl': '',
      'src/App.vue': [
        '<template><p>{{ $t(\'shared\') }}</p></template>',
        '<fluent locale="en">shared = First EN</fluent>',
        '<fluent locale="en">shared = Second EN</fluent>',
        '',
      ].join('\n'),
    }
    const project = await fixtureProject(fluentAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: { en: {} },
      config: {
        resources: [
          { pattern: 'locales/{locale}.ftl' },
        ],
      },
      files,
    })
    const runtime = fluentReader('en', [], ['shared = First EN\n', 'shared = Second EN\n'])
    expectConformance({
      capability: 'scope',
      runtime: fluentAdapter.id,
      version: fluentAdapter.version,
      caseId: 'scope-fluent-vue-same-locale-blocks-last-wins',
      detail: 'two same-locale fluent blocks keep the last block',
      expected: 'Second EN',
      x18n: x18nValue(project, 'src/App.vue', 'shared', 'en'),
      runtimeValue: runtime('shared'),
    })
  })

  it('reads Fluent attribute keys under the message id', async () => {
    const root = 'msg = Hello\n    .title = Title\n'
    const project = await fixtureProject(fluentAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: { en: {} },
      config: {
        resources: [
          { pattern: 'locales/{locale}.ftl' },
        ],
      },
      files: {
        'locales/en.ftl': root,
        'src/App.vue': '<template><p>{{ $t(\'msg\') }}</p></template>\n',
      },
    })
    expectConformance({
      capability: 'lookup',
      runtime: fluentAdapter.id,
      version: fluentAdapter.version,
      caseId: 'lookup-fluent-vue-message-attribute',
      detail: 'msg.title attribute key',
      expected: 'Title',
      x18n: project.message('msg.title', 'en')?.value,
      runtimeValue: fluentAttribute('en', root, 'msg', 'title'),
    })
  })

  it('resolves a Fluent term reference at format time', async () => {
    const root = '-brand = Firefox\nterm = { -brand }\n'
    const project = await fixtureProject(fluentAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: { en: {} },
      config: {
        resources: [
          { pattern: 'locales/{locale}.ftl' },
        ],
      },
      files: {
        'locales/en.ftl': root,
        'src/App.vue': '<template><p>{{ $t(\'term\') }}</p></template>\n',
      },
    })
    expectConformance({
      capability: 'static',
      runtime: fluentAdapter.id,
      version: fluentAdapter.version,
      caseId: 'static-fluent-vue-term-reference',
      detail: 'term = { -brand }',
      expected: 'Firefox',
      x18n: project.message('term', 'en')?.value,
      runtimeValue: fluentReader('en', [root])('term'),
    })
  })
})
