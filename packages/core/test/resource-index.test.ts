import type { Plugin, UsageCandidate } from '../src'
import { describe, expect, it } from 'vitest'
import { createMemoryHost, createProject, resolveConfig } from '../src'

function json(value: object): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

const plugin: Plugin = {
  name: 'test-resource-index',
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
      parse: (text) => {
        const tree = JSON.parse(text) as Record<string, string>
        const ranges = new Map<string, { key: { start: number, end: number }, value: { start: number, end: number } }>()
        for (const [key, value] of Object.entries(tree)) {
          const keyStart = text.indexOf(`"${key}"`)
          const valueStart = text.indexOf(`"${value}"`, keyStart)
          ranges.set(key, {
            key: { start: keyStart, end: keyStart + key.length + 2 },
            value: { start: valueStart, end: valueStart + value.length + 2 },
          })
        }
        return { tree, ranges }
      },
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

async function projectWith(files: Record<string, string>) {
  const memory = createMemoryHost(files)
  const ignored: string[] = []
  const host = {
    ...memory,
    isIgnored: async (path: string) => {
      ignored.push(path)
      return false
    },
  }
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
      plugins: [],
      presets: {},
    },
  })
  const project = createProject({ host, setup })
  await project.ready
  return { project, host, ignored }
}

describe('resource node index', () => {
  it('patches locations after a global value and range update', async () => {
    const { project, host } = await projectWith({
      'locales/en.json': json({ greet: 'Hello', other: 'Other' }),
      'locales/de.json': json({ greet: 'Hallo', other: 'Andere' }),
      'src/a.ts': `t('greet'); t('other')\n`,
    })
    const before = project.locations('other').find(node => node.locale === 'en')!
    const nextText = JSON.stringify({ greet: 'Hello there', other: 'Other' }, null, 4)
    await host.writeFile('locales/en.json', nextText)
    await project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    const after = project.locations('other').find(node => node.locale === 'en')!
    expect(project.message('greet', 'en')?.value).toBe('Hello there')
    expect(after.range.key.start).toBe(nextText.indexOf('"other"'))
    expect(after.range.key.start).not.toBe(before.range.key.start)
    expect(project.locations('other')).toHaveLength(2)
  })

  it('does not ask the host for ignore status on a pure change to a loaded source', async () => {
    const { project, host, ignored } = await projectWith({
      'locales/en.json': json({ greet: 'Hello', other: 'Other' }),
      'locales/de.json': json({ greet: 'Hallo', other: 'Andere' }),
      'src/a.ts': `t('greet')\n`,
    })
    await host.writeFile('src/a.ts', `t('greet'); t('other')\n`)
    await project.update([
      { type: 'change', path: 'src/a.ts' },
    ])
    expect(ignored).toEqual([])
  })

  it('checks ignore status when a source file is created', async () => {
    const { project, host, ignored } = await projectWith({
      'locales/en.json': json({ greet: 'Hello', other: 'Other' }),
      'locales/de.json': json({ greet: 'Hallo', other: 'Andere' }),
      'src/a.ts': `t('greet')\n`,
    })
    await host.writeFile('src/b.ts', `t('other')\n`)
    await project.update([
      { type: 'create', path: 'src/b.ts' },
    ])
    expect(ignored).toEqual(['src/b.ts'])
  })
})
