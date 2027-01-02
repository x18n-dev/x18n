import type { Host, MessageTree, Plugin } from '../src'
import { describe, expect, it } from 'vitest'
import { createMemoryHost, createProject, resolveConfig } from '../src'

const base: Plugin = {
  name: 'test-typegen-base',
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
}

function findPlaceholders(value: string) {
  const out = []
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== '{')
      continue
    let depth = 0
    let j = i
    for (; j < value.length; j++) {
      if (value[j] === '{') {
        depth++
      }
      else if (value[j] === '}') {
        depth--
        if (depth === 0)
          break
      }
    }
    if (depth !== 0)
      break
    const name = /^\s*([\w.-]+)/.exec(value.slice(i + 1, j))?.[1]
    if (name) {
      out.push({
        syntax: 'x18n:icu',
        text: value.slice(i, j + 1),
        name,
        range: { start: i, end: j + 1 },
      })
    }
    i = j
  }
  return out
}

const placeholderPlugin: Plugin = {
  name: 'test-typegen-placeholders',
  placeholders: [
    {
      id: 'x18n:icu',
      find: findPlaceholders,
      paramType: (text) => {
        if (/^\{[^{}]*,\s*(?:plural|selectordinal)\b/.test(text))
          return 'number'
        if (/^\{[^{}]*,\s*(?:date|time)\b/.test(text))
          return 'Date'
        if (/^\{[^{}]*,\s*number\b/.test(text))
          return 'number'
        if (/^\{[^{}]*,\s*select\b/.test(text))
          return '"male" | "female" | "other"'
        return 'string | number'
      },
    },
  ],
}

function targetPlugin(): Plugin {
  return {
    name: 'test-typegen-target',
    typegen: {
      id: 'test-target',
      emit: data => [
        `// source ${data.sourceLocale}`,
        `// locales ${data.locales.join(',')}`,
        ...data.keys.map(key => `// ${key.key} = ${String(key.value)} [${key.params.map(param => `${param.name}:${param.type}`).join(', ')}]`),
      ].join('\n'),
    },
  }
}

async function makeProject(options: { readonly typegen?: boolean | { readonly output?: string }, readonly plugins?: readonly Plugin[], readonly typescript?: boolean, readonly tsconfig?: string }) {
  const host = createMemoryHost({
    'tsconfig.json': '{}',
    'locales/en.json': JSON.stringify({
      app: {
        title: 'Hello {name}',
        items: '{count, plural, one {# item} other {# items}}',
        choice: '{gender, select, male {He} female {She} other {They}}',
        when: '{d, date}',
      },
    }),
    'locales/de.json': JSON.stringify({
      app: {
        title: 'Hallo {name}',
      },
      onlyGerman: 'Nur Deutsch',
    }),
  })
  if (options.typescript === false)
    host.files.delete('tsconfig.json')
  if (options.tsconfig !== undefined) {
    host.files.delete('tsconfig.json')
    host.files.set(options.tsconfig, '{}')
  }
  const setup = await resolveConfig({
    host,
    config: {
      sourceLocale: 'en',
      locales: ['en', 'de'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      typegen: options.typegen ?? true,
      plugins: [
        placeholderPlugin,
        ...options.plugins ?? [],
      ],
    },
    builtins: {
      plugins: [base],
      presets: {},
    },
  })
  const project = createProject({ host, setup })
  await project.ready
  return { project, host, setup }
}

describe('typegen', () => {
  it('builds source-locale data and reports stale until the generated file matches', async () => {
    const { project, host, setup } = await makeProject({
      typegen: { output: 'types/i18n.d.ts' },
      plugins: [
        targetPlugin(),
      ],
    })
    expect(setup.config.typegen).toEqual({ enabled: true, output: 'types/i18n.d.ts' })

    const result = project.typegen()
    expect(result).toEqual({
      path: 'types/i18n.d.ts',
      content: [
        '// source en',
        '// locales de,en',
        '// app.choice = {gender, select, male {He} female {She} other {They}} [gender:"male" | "female" | "other"]',
        '// app.items = {count, plural, one {# item} other {# items}} [count:number]',
        '// app.title = Hello {name} [name:string | number]',
        '// app.when = {d, date} [d:Date]',
      ].join('\n'),
      current: undefined,
      stale: true,
      target: 'test-target',
    })
    expect(result!.content).not.toContain('onlyGerman')

    await project.writeTypegen()
    expect(host.files.get('types/i18n.d.ts')).toBe(result!.content)
    expect(project.typegen()).toMatchObject({ stale: false, current: result!.content })

    host.files.set('types/i18n.d.ts', '// old')
    const change = await project.update([
      { type: 'change', path: 'types/i18n.d.ts' },
    ])
    expect(change).toMatchObject({
      paths: ['types/i18n.d.ts'],
    })
    expect(project.typegen()).toMatchObject({
      stale: true,
      current: '// old',
    })
    expect(project.owns('types/i18n.d.ts')).toBe(true)
  })

  it('is undefined when disabled or when no plugin provides a target', async () => {
    const disabled = await makeProject({
      typegen: false,
      plugins: [
        targetPlugin(),
      ],
    })
    expect(disabled.project.typegen()).toBeUndefined()

    const noTarget = await makeProject({ typegen: true })
    expect(noTarget.project.typegen()).toBeUndefined()

    const noTs = await makeProject({
      typegen: true,
      plugins: [
        targetPlugin(),
      ],
      typescript: false,
    })
    expect(noTs.project.typegen()).toBeUndefined()
    expect(noTs.project.typegenEnabled).toBe(false)
  })

  it('owns a typegen output that is not a scanned source file', async () => {
    const { project, host } = await makeProject({
      typegen: { output: 'types/i18n.generated' },
      plugins: [
        targetPlugin(),
      ],
    })
    await project.writeTypegen()
    expect(project.owns('types/i18n.generated')).toBe(true)
    host.files.set('types/i18n.generated', '// old')
    const change = await project.update([
      { type: 'change', path: 'types/i18n.generated' },
    ])
    expect(change).toMatchObject({
      paths: ['types/i18n.generated'],
    })
    expect(project.typegen()).toMatchObject({
      stale: true,
      current: '// old',
    })
  })

  it('does not rediscover resources when the typegen output changes', async () => {
    const { project, host } = await makeProject({
      typegen: true,
      plugins: [
        targetPlugin(),
      ],
    })
    await project.writeTypegen()
    let globs = 0
    const glob = host.glob.bind(host)
    Object.defineProperty(host, 'glob', {
      value: async (patterns: Parameters<Host['glob']>[0], options?: Parameters<Host['glob']>[1]) => {
        globs++
        return glob(patterns, options)
      },
    })

    host.files.set('x18n.d.ts', '// old')
    const changed = await project.update([
      { type: 'change', path: 'x18n.d.ts' },
    ])
    expect(changed).toMatchObject({
      paths: ['x18n.d.ts'],
    })
    expect(globs).toBe(0)

    globs = 0
    host.files.delete('x18n.d.ts')
    await project.update([
      { type: 'delete', path: 'x18n.d.ts' },
    ])
    expect(globs).toBe(0)
    expect(project.typegen()).toMatchObject({
      stale: true,
      current: undefined,
    })

    globs = 0
    host.files.set('x18n.d.ts', '// again')
    await project.update([
      { type: 'create', path: 'x18n.d.ts' },
    ])
    expect(globs).toBe(0)
  })

  it('treats tsconfig.app.json as a TypeScript project', async () => {
    const { project } = await makeProject({
      typegen: true,
      plugins: [
        targetPlugin(),
      ],
      tsconfig: 'tsconfig.app.json',
    })
    expect(project.typegenEnabled).toBe(true)
    expect(project.typegen()?.target).toBe('test-target')
  })
})
