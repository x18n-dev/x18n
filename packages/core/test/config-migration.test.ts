import type { Builtins, Check, Format, Logger, Plugin, Translator } from '../src'
import { describe, expect, it } from 'vitest'
import { createMemoryHost, createProject, resolveConfig } from '../src'

function check(id: string): Check {
  return {
    id,
    defaultSeverity: 'off',
    * run() {},
  }
}

function format(id: string): Format {
  return {
    id,
    extensions: [
      id.slice(id.lastIndexOf(':') + 1),
    ],
    parse: () => ({ tree: {} }),
  }
}

function translator(id: string): Translator {
  return {
    id,
    features: {
      placeholders: 'raw',
      context: false,
      feedback: false,
      update: false,
      glossary: 'none',
      batch: { maxItems: 1 },
      paid: false,
    },
    translate: async () => ({ items: [] }),
  }
}

function builtins(extra: readonly Plugin[] = []): Builtins {
  return {
    plugins: [
      {
        name: 'x18n:test',
        checks: [
          check('x18n:missing-key'),
        ],
        formats: [
          format('x18n:json'),
        ],
        translators: [
          translator('x18n:ai'),
        ],
      },
      ...extra,
    ],
    presets: {},
  }
}

function logger(warnings: string[]): Logger {
  return {
    info: () => {},
    warn: message => warnings.push(message),
    error: () => {},
  }
}

describe('legacy built-in ids in config', () => {
  it('maps legacy ids to x18n ids and reports each migration', async () => {
    const warnings: string[] = []
    const setup = await resolveConfig({
      host: {
        ...createMemoryHost(),
        logger: logger(warnings),
      },
      config: {
        resources: [
          { pattern: 'locales/{locale}.json', format: 'json' },
        ],
        formats: { json: 'json' },
        checks: { 'missing-key': 'off' },
        translate: {
          translators: ['ai'],
          locales: {
            de: ['ai'],
          },
        },
      },
      builtins: builtins(),
    })
    expect(setup.config.checks).toEqual({ 'x18n:missing-key': 'off' })
    expect(setup.config.formats).toEqual({ json: 'x18n:json' })
    expect(setup.config.resources[0]?.format).toBe('x18n:json')
    expect(setup.config.translate.translators).toEqual(['x18n:ai'])
    expect(setup.config.translate.locales).toEqual({
      de: ['x18n:ai'],
    })
    expect(setup.configMigrations).toEqual([
      {
        path: 'checks.missing-key',
        from: 'missing-key',
        to: 'x18n:missing-key',
        origin: 'user',
      },
      {
        path: 'formats.json',
        from: 'json',
        to: 'x18n:json',
        origin: 'user',
      },
      {
        path: 'resources[0].format',
        from: 'json',
        to: 'x18n:json',
        origin: 'user',
      },
      {
        path: 'translate.translators[0]',
        from: 'ai',
        to: 'x18n:ai',
        origin: 'user',
      },
      {
        path: 'translate.locales.de[0]',
        from: 'ai',
        to: 'x18n:ai',
        origin: 'user',
      },
    ])
    expect(warnings).toHaveLength(5)
    expect(warnings[0]).toContain('legacy built-in id "missing-key"')
    expect(warnings[0]).toContain('using "x18n:missing-key"')
    expect(warnings[0]).toContain('x18n migrate builtin-ids')
  })

  it('maps ids from the parent layer and records their origin', async () => {
    const warnings: string[] = []
    const setup = await resolveConfig({
      host: {
        ...createMemoryHost(),
        logger: logger(warnings),
      },
      config: {},
      parent: {
        checks: { 'missing-key': 'warning' },
      },
      builtins: builtins(),
    })
    expect(setup.config.checks).toEqual({ 'x18n:missing-key': 'warning' })
    expect(setup.configMigrations).toEqual([
      {
        path: 'checks.missing-key',
        from: 'missing-key',
        to: 'x18n:missing-key',
        origin: 'parent',
      },
    ])
    expect(warnings[0]).toContain('parent config checks.missing-key')
  })

  it('keeps an exact plugin id and its config setting', async () => {
    const warnings: string[] = []
    const plugin: Plugin = {
      name: 'acme',
      checks: [
        check('missing-key'),
      ],
      formats: [
        format('json'),
      ],
      translators: [
        translator('ai'),
      ],
    }
    const setup = await resolveConfig({
      host: {
        ...createMemoryHost(),
        logger: logger(warnings),
      },
      config: {
        checks: { 'missing-key': 'error' },
        formats: { json: 'json' },
        translate: {
          translators: ['ai'],
        },
      },
      builtins: builtins([plugin]),
    })
    expect(setup.config.checks).toEqual({ 'missing-key': 'error' })
    expect(setup.config.formats).toEqual({ json: 'json' })
    expect(setup.config.translate.translators).toEqual(['ai'])
    expect(setup.configMigrations).toEqual([])
    expect(warnings).toEqual([])
  })

  it('prefers the explicit new check key when both keys are present', async () => {
    const setup = await resolveConfig({
      host: createMemoryHost(),
      config: {
        checks: {
          'missing-key': 'warning',
          'x18n:missing-key': 'error',
        },
      },
      builtins: builtins(),
    })
    expect(setup.config.checks).toEqual({ 'x18n:missing-key': 'error' })
    expect(setup.configMigrations).toHaveLength(1)
  })

  it('exposes migrations and capability ids on the project', async () => {
    const host = createMemoryHost()
    const setup = await resolveConfig({
      host,
      config: {
        checks: { 'missing-key': 'off' },
      },
      builtins: builtins(),
    })
    const project = createProject({ host, setup })
    expect(project.explain().configMigrations).toEqual(setup.configMigrations)
    expect(project.checkIds).toEqual(['x18n:missing-key'])
    expect(project.formatIds).toEqual(['x18n:json'])
  })
})
