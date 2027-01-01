import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

for (const name of Object.keys(process.env).filter(name => name.startsWith('GIT_')))
  delete process.env[name]

const bin = fileURLToPath(new URL('../bin.mjs', import.meta.url))
let work: string

interface Result {
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

function x18n(cwd: string, args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    execFile(process.execPath, [bin, ...args, '--no-cache'], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
    }, (error, stdout, stderr) => {
      resolve({
        stdout,
        stderr,
        code: error
          ? Number(error.code ?? 1)
          : 0,
      })
    })
  })
}

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(work, 'project-'))
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), content)
  }
  return dir
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'x18n-cli-typegen-'))
})

afterAll(async () => {
  await rm(work, { recursive: true, force: true, maxRetries: 5 })
})

describe('x18n typegen', { timeout: 30_000 }, () => {
  it('writes the generated file and reports up to date on the next run', async () => {
    const dir = await project({
      'tsconfig.json': '{}',
      'locales/en.json': JSON.stringify({
        app: {
          title: 'Hello',
        },
      }),
      'x18n.config.json': JSON.stringify({
        sourceLocale: 'en',
        locales: ['en'],
        presets: ['vue-i18n'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        typegen: { output: 'types/i18n.d.ts' },
      }),
    })
    const first = await x18n(dir, ['typegen', '--json'])
    expect(first.code).toBe(0)
    expect(JSON.parse(first.stdout)).toMatchObject({
      x18n: 2,
      command: 'typegen',
      data: {
        projects: [
          {
            path: 'types/i18n.d.ts',
            written: true,
          },
        ],
      },
    })
    expect(await readFile(join(dir, 'types/i18n.d.ts'), 'utf8')).toContain('interface DefineLocaleMessage')

    const second = await x18n(dir, ['typegen', '--json'])
    expect(second.code).toBe(0)
    expect(JSON.parse(second.stdout).data.projects[0]).toMatchObject({
      path: 'types/i18n.d.ts',
      written: false,
    })
  })

  it('requires typegen to be enabled', async () => {
    const dir = await project({
      'locales/en.json': '{}',
      'x18n.config.json': JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
      }),
    })
    const result = await x18n(dir, ['typegen'])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('typegen is not enabled')
  })

  it('skips a non-TypeScript project with a notice', async () => {
    const dir = await project({
      'locales/en.json': JSON.stringify({
        app: {
          title: 'Hello',
        },
      }),
      'x18n.config.json': JSON.stringify({
        sourceLocale: 'en',
        locales: ['en'],
        presets: ['vue-i18n'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        typegen: true,
      }),
    })
    const result = await x18n(dir, ['typegen'])
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('ignored because the project has no TypeScript config or dependency')
    await expect(readFile(join(dir, 'x18n.d.ts'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })

    const json = await x18n(dir, ['typegen', '--json'])
    expect(json.code).toBe(0)
    expect(JSON.parse(json.stdout)).toMatchObject({
      x18n: 2,
      command: 'typegen',
      data: { projects: [] },
    })
  })

  it('fails when a TypeScript project enables typegen without a target', async () => {
    const dir = await project({
      'tsconfig.json': '{}',
      'locales/en.json': '{}',
      'x18n.config.json': JSON.stringify({
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        typegen: true,
      }),
    })
    const result = await x18n(dir, ['typegen'])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('no plugin provides a typegen target')
  })

  it('detects tsconfig.app.json as a TypeScript project', async () => {
    const dir = await project({
      'tsconfig.app.json': '{}',
      'locales/en.json': JSON.stringify({
        app: {
          title: 'Hello',
        },
      }),
      'x18n.config.json': JSON.stringify({
        sourceLocale: 'en',
        locales: ['en'],
        presets: ['vue-i18n'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        typegen: true,
      }),
    })
    const result = await x18n(dir, ['typegen'])
    expect(result.code).toBe(0)
    expect(await readFile(join(dir, 'x18n.d.ts'), 'utf8')).toContain('interface DefineLocaleMessage')
  })

  it('regenerates while watching resource changes', async () => {
    const dir = await project({
      'tsconfig.json': '{}',
      'locales/en.json': JSON.stringify({
        app: {
          title: 'Hello',
        },
      }),
      'x18n.config.json': JSON.stringify({
        sourceLocale: 'en',
        locales: ['en'],
        presets: ['vue-i18n'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        typegen: true,
      }),
    })
    const child = spawn(process.execPath, [
      bin,
      'typegen',
      '--watch',
      '--no-cache',
    ], {
      cwd: dir,
      env: { ...process.env, NO_COLOR: '1' },
    })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    try {
      await expect.poll(() => stdout, { timeout: 10_000 }).toContain('Watching for typegen changes.')
      const updated = JSON.stringify({
        app: {
          title: 'Hello',
          subtitle: 'Welcome',
        },
      })
      // host.watch loads chokidar asynchronously, so rewrite until the watcher is live.
      await expect.poll(async () => {
        await writeFile(join(dir, 'locales/en.json'), updated)
        try {
          return await readFile(join(dir, 'x18n.d.ts'), 'utf8')
        }
        catch {
          return ''
        }
      }, { timeout: 15_000 }).toContain('subtitle: string')
    }
    finally {
      child.kill()
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve())
        setTimeout(resolve, 1000)
      })
    }
  })
})
