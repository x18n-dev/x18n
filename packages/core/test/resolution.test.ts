import type { MessageTree, Plugin, UsageCandidate } from '../src'
import { describe, expect, it } from 'vitest'
import { createMemoryHost, createProject, resolveConfig } from '../src'

function json(value: object): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

const base: Plugin = {
  name: 'test-resolution',
  localeFinders: [
    {
      id: 'json-files',
      find: async ({ host }) => (await host.glob(['locales/*.json'])).map(path => ({
        path,
        locale: path.slice('locales/'.length, -'.json'.length),
        namespace: undefined,
      })),
    },
  ],
  formats: [
    {
      id: 'json',
      extensions: ['json'],
      parse: text => ({
        tree: JSON.parse(text) as MessageTree,
      }),
    },
  ],
  scanners: [
    {
      id: 'calls',
      extensions: ['ts'],
      scan: file => ({
        usages: [
          ...file.text.matchAll(/t\('([^']+)'\)/g),
        ].map((match): UsageCandidate => ({
          raw: match[1]!,
          range: { start: match.index, end: match.index + match[0].length },
          kind: 'call',
          dynamic: false,
        })),
      }),
    },
  ],
}

async function projectWith(plugin: Plugin, files: Record<string, string>) {
  const host = createMemoryHost(files)
  const setup = await resolveConfig({
    host,
    config: {
      sourceLocale: 'en',
      locales: ['en', 'de'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      plugins: [plugin],
    },
    builtins: {
      plugins: [base],
      presets: {},
    },
  })
  const project = createProject({ host, setup })
  await project.ready
  return { project, host }
}

describe('preset-ordered message resolution', () => {
  it('walks the steps the resolver returns, including another locale and key', async () => {
    const resolver: Plugin = {
      name: 'test-resolver',
      resolveMessage(query) {
        if (query.key === 'alias') {
          return [
            {
              key: 'fallback',
              locale: 'en',
              layer: 'global',
            },
          ]
        }
        if (query.key === 'both') {
          return [
            {
              locale: 'de',
              layer: 'global',
            },
            {
              locale: 'en',
              layer: 'global',
            },
          ]
        }
        return undefined
      },
    }
    const { project } = await projectWith(resolver, {
      'locales/en.json': json({
        both: 'Both EN',
        fallback: 'Fallback EN',
        unused: 'Unused EN',
      }),
      'locales/de.json': json({
        both: 'Beide DE',
      }),
      'src/a.ts': `t('alias'); t('both')`,
    })
    // The resolver puts the German step before the requested English one.
    expect(project.lookup('both', 'en')?.value).toBe('Beide DE')
    // A step can name another key, so a namespace or route fallback is one chain.
    expect(project.lookup('alias', 'en')?.value).toBe('Fallback EN')
    // Reachability follows the same steps and keeps the resolved message's key.
    expect(project.analyze().unusedMessages).toEqual([
      { key: 'unused', file: undefined },
    ])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('refreshes a step-key target after an incremental usage change', async () => {
    const resolver: Plugin = {
      name: 'test-resolver',
      resolveMessage(query) {
        return query.key === 'alias'
          ? [
              {
                key: 'fallback',
                locale: 'en',
                layer: 'global',
              },
            ]
          : undefined
      },
    }
    const { project, host } = await projectWith(resolver, {
      'locales/en.json': json({
        fallback: 'Fallback EN',
        unused: 'Unused EN',
      }),
      'locales/de.json': '{}',
      'src/a.ts': `t('alias')`,
    })
    const unusedKeys = (): string[] => project.analyze().unusedMessages.map(message => message.key).sort()
    expect(unusedKeys()).toEqual(['unused'])
    host.files.set('src/a.ts', '')
    await project.update([
      {
        type: 'change',
        path: 'src/a.ts',
      },
    ])
    expect(unusedKeys()).toEqual(['fallback', 'unused'])
    host.files.set('src/a.ts', `t('alias')`)
    await project.update([
      {
        type: 'change',
        path: 'src/a.ts',
      },
    ])
    expect(unusedKeys()).toEqual(['unused'])
  })

  it('does not read the shared layer for a file step without a host', async () => {
    const resolver: Plugin = {
      name: 'test-resolver',
      resolveMessage() {
        return [
          {
            layer: 'file',
            locale: 'en',
          },
        ]
      },
    }
    const { project } = await projectWith(resolver, {
      'locales/en.json': json({ global: 'Global EN' }),
      'locales/de.json': '{}',
      'src/a.ts': `t('global')`,
    })
    expect(project.message('global', 'en')?.value).toBe('Global EN')
    expect(project.lookup('global', 'en')).toBeUndefined()
  })
})
