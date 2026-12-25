import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Git hooks set GIT_DIR and friends; they would point every git call here at the repo running the hook.
for (const name of Object.keys(process.env).filter(name => name.startsWith('GIT_')))
  delete process.env[name]

const bin = fileURLToPath(new URL('../bin.mjs', import.meta.url))
let work: string

interface Result { stdout: string, stderr: string, code: number }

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

const json = (result: Result): any => JSON.parse(result.stdout)

async function project(script: string, messages: object = {
  list: ['A', 'B'],
  menu: { open: 'Open' },
  n: 'N',
}): Promise<string> {
  const dir = await mkdtemp(join(work, 'p-'))
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      dependencies: { 'vue-i18n': '*', 'vue': '*' },
    }),
    '.gitignore': '',
    'src/locales/en.json': `${JSON.stringify(messages, null, 2)}\n`,
    'src/A.vue': `<script setup>\nconst { t, tm } = useI18n()\n${script}\n</script>\n`,
  }
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), content)
  }
  return dir
}

const en = async (dir: string): Promise<any> => JSON.parse(await readFile(join(dir, 'src/locales/en.json'), 'utf8'))
const codes = (result: Result): string[] => json(result).diagnostics.map((d: { code: string }) => d.code)

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'x18n-cli-arrays-'))
})

afterAll(async () => {
  await rm(work, { recursive: true, force: true, maxRetries: 5 })
})

describe('x18n binary with arrays', { timeout: 30_000 }, () => {
  const used = 'tm(\'menu\')\nt(\'n\')'

  it('check finds no missing key and no unused item for tm() and a bracket path', async () => {
    const dir = await project(`tm('list')\nt('list[0]')\n${used}`)
    const result = await x18n(dir, ['check', '--json'])
    expect(codes(result)).toEqual([])
    expect(result.code).toBe(0)
  })

  it('check reports the items nothing reads', async () => {
    const dir = await project(`t('list[0]')\n${used}`)
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual(['x18n:unused-key'])
  })

  it('check keeps the items of an array that tm() reads when keys are literal', async () => {
    const dir = await project(`tm('list')\nt('n')`, {
      list: ['A', 'B'],
      n: 'N',
    })
    await writeFile(join(dir, 'x18n.config.ts'), [
      'import { defineConfig } from \'@x18n/core\'',
      '',
      'export default defineConfig({ keySeparator: false })',
      '',
    ].join('\n'))
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual([])
  })

  it('check keeps the items of an array that tm() reads with a custom key separator', async () => {
    const dir = await project(`tm('list')\nt('n')`, {
      list: ['A', 'B'],
      n: 'N',
    })
    await writeFile(join(dir, 'x18n.config.ts'), [
      'import { defineConfig } from \'@x18n/core\'',
      '',
      'export default defineConfig({ keySeparator: \'/\' })',
      '',
    ].join('\n'))
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual([])
  })

  it('check keeps an array that a bracket path reads with a custom key separator', async () => {
    const dir = await project(`t('list[0]')\nt('list[1]')\nt('n')`, {
      list: ['A', 'B'],
      n: 'N',
    })
    await writeFile(join(dir, 'x18n.config.ts'), [
      'import { defineConfig } from \'@x18n/core\'',
      '',
      'export default defineConfig({ keySeparator: \'/\' })',
      '',
    ].join('\n'))
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual([])
  })

  it('set refuses a gap and a name in a locale that has no array yet', async () => {
    const dir = await project(`tm('list')\nt('n')`, {
      list: ['A', 'B'],
      n: 'N',
    })
    await writeFile(join(dir, 'src/locales/fr.json'), '{}\n')
    const gap = await x18n(dir, [
      'set',
      'list.9',
      '--locale',
      'fr',
      '--value',
      'X',
    ])
    const name = await x18n(dir, [
      'set',
      'list.foo',
      '--locale',
      'fr',
      '--value',
      'Y',
    ])
    expect(await readFile(join(dir, 'src/locales/fr.json'), 'utf8')).toBe('{}\n')
    expect(`${gap.stdout}${gap.stderr}`).toContain('leave a gap')
    expect(`${name.stdout}${name.stderr}`).toContain('replace an array')
  })

  it('fill adds a whole array in one run, in index order', async () => {
    const messages = Array.from({ length: 12 }, (_, i) => `i${i}`)
    const dir = await project(`t('list[11]')\nt('n')`, {
      list: messages,
      n: 'N',
    })
    await writeFile(join(dir, 'src/locales/fr.json'), '{}\n')
    await x18n(dir, ['fill', '--yes'])
    const fr = JSON.parse(await readFile(join(dir, 'src/locales/fr.json'), 'utf8'))
    expect(fr.list).toHaveLength(12)
  })

  it('delete --unused keeps an empty item a call reads in its place', async () => {
    const dir = await project(`t('list[0]')\nt('n')`, {
      list: ['', 'B'],
      n: 'N',
    })
    await x18n(dir, ['delete', '--unused'])
    expect(await en(dir)).toEqual({
      list: ['', ''],
      n: 'N',
    })
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual(['x18n:empty-translation'])
    // Nothing left to delete: the emptied item keeps its place and stops being planned.
    expect((await x18n(dir, ['delete', '--unused'])).stdout).toContain('No unused keys')
  })

  it('check reports an empty item that a computed key reaches', async () => {
    const dir = await project('t(`list.${i}`)\nt(\'n\')', { // eslint-disable-line no-template-curly-in-string -- the fixture is a computed key
      list: ['A', '', 'C'],
      n: 'N',
    })
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual(['x18n:empty-translation'])
  })

  it('check reports an empty item a subtree call reads', async () => {
    const dir = await project(`tm('list')\nt('n')`, {
      list: ['A', '', 'C'],
      n: 'N',
    })
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual(['x18n:empty-translation'])
  })

  it('check reports an empty item that a call still reads', async () => {
    const dir = await project(`t('list[0]')\nt('list[1]')\nt('n')`, {
      list: ['A', '', 'C'],
      n: 'N',
    })
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual(['x18n:empty-translation', 'x18n:unused-key'])
  })

  it('keeps the messages a subtree call reads when keys are literal', async () => {
    const dir = await project('tm(`home`)\nt(\'n\')', {
      home: {
        title: 'T',
        list: ['A', 'B'],
      },
      n: 'N',
    })
    await writeFile(join(dir, 'x18n.config.ts'), [
      'import { defineConfig } from \'@x18n/core\'',
      '',
      'export default defineConfig({ keySeparator: false })',
      '',
    ].join('\n'))
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual([])
  })

  it('check is clean after delete --unused emptied an item in the middle', async () => {
    const dir = await project(`t('list[0]')\nt('list[2]')\nt('n')`, {
      list: ['A', 'B', 'C'],
      n: 'N',
    })
    await x18n(dir, ['delete', '--unused'])
    expect(await en(dir)).toEqual({
      list: ['A', '', 'C'],
      n: 'N',
    })
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual([])
  })

  describe('check --fix', () => {
    it('adds the item right after the last one', async () => {
      const dir = await project(`tm('list')\nt('list[2]')\n${used}`)
      const result = await x18n(dir, ['check', '--fix', '--json'])
      expect(json(result).data.projects[0].fix).toMatchObject({
        applied: true,
        fixed: 1,
        files: ['src/locales/en.json'],
        warnings: [],
      })
      expect((await en(dir)).list).toEqual(['A', 'B', ''])
    })

    it.each(['list[3]', 'list[9]', 'list[99999999]'])('skips %s with a warning and leaves the file as it is', async (key) => {
      const dir = await project(`tm('list')\nt('${key}')\n${used}`)
      const result = await x18n(dir, ['check', '--fix', '--json'])
      expect(json(result).data.projects[0].fix.warnings).toEqual([
        expect.stringContaining('is not added'),
      ])
      expect((await en(dir)).list).toEqual(['A', 'B'])
    })
  })

  describe('delete --unused', () => {
    it('empties the item in the middle and keeps the others where they are', async () => {
      const dir = await project(`t('list[0]')\nt('list[2]')\n${used}`, {
        list: ['A', 'B', 'C'],
        menu: { open: 'Open' },
        n: 'N',
      })
      const result = await x18n(dir, ['delete', '--unused', '--json'])
      expect(json(result).data).toMatchObject({
        applied: true,
        keys: ['list.1'],
      })
      expect((await en(dir)).list).toEqual(['A', '', 'C'])
    })

    it('cuts the items off the end, and removes the array when nothing reads it', async () => {
      const dir = await project(`t('list[0]')\n${used}`, {
        list: ['A', 'B', 'C'],
        menu: { open: 'Open' },
        n: 'N',
      })
      await x18n(dir, ['delete', '--unused', '--json'])
      expect((await en(dir)).list).toEqual(['A'])
      const gone = await project(used, {
        list: ['A', 'B', 'C'],
        menu: { open: 'Open' },
        n: 'N',
      })
      await x18n(gone, ['delete', '--unused', '--json'])
      expect(await en(gone)).not.toHaveProperty('list')
    })

    it('deletes nothing from an array that tm() reads', async () => {
      const dir = await project(`tm('list')\n${used}`)
      expect(json(await x18n(dir, [
        'delete',
        '--unused',
        '--dry-run',
        '--json',
      ])).data.keys).toEqual([])
    })
  })

  describe('set', () => {
    it('adds an item right after the last one', async () => {
      const dir = await project(`tm('list')\n${used}`)
      await x18n(dir, [
        'set',
        'list.2',
        '--value',
        'C',
        '--json',
      ])
      expect((await en(dir)).list).toEqual(['A', 'B', 'C'])
    })

    it('does not leave a gap', async () => {
      const dir = await project(`tm('list')\n${used}`)
      const result = await x18n(dir, [
        'set',
        'list.99999999',
        '--value',
        'X',
        '--json',
      ])
      expect((await en(dir)).list).toEqual(['A', 'B'])
      expect(result.stdout + result.stderr).toContain('is not added')
    })
  })
})

describe('x18n binary with an i18next project that reads an array with returnObjects', { timeout: 30_000 }, () => {
  async function i18next(code: string): Promise<string> {
    const dir = await mkdtemp(join(work, 'i-'))
    const files: Record<string, string> = {
      'package.json': JSON.stringify({
        dependencies: { 'i18next': '*', 'react-i18next': '*' },
      }),
      '.gitignore': '',
      'locales/en/translation.json': `${JSON.stringify({
        list: ['A', 'B'],
        title: 'T',
      }, null, 2)}\n`,
      'src/App.tsx': `const { t } = useTranslation()\nt('title')\n${code}\n`,
    }
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true })
      await writeFile(join(dir, path), content)
    }
    return dir
  }

  it('does not report the items as unused or plan them for deletion', async () => {
    const dir = await i18next('t(\'list\', { returnObjects: true })')
    expect(codes(await x18n(dir, ['check', '--json']))).toEqual([])
    expect(json(await x18n(dir, [
      'delete',
      '--unused',
      '--dry-run',
      '--json',
    ])).data.keys).toEqual([])
  })

  it('counts the array as used however the call is written, as the key names the array', async () => {
    for (const code of ['t(\'list\')', 't(\'list\', { returnObjects: flag })', 't(\'list\', options)']) {
      const dir = await i18next(code)
      expect(json(await x18n(dir, [
        'delete',
        '--unused',
        '--dry-run',
        '--json',
      ])).data.keys).toEqual([])
    }
  })

  it('reports the items when nothing names the array', async () => {
    const dir = await i18next('t(\'list.0\')')
    expect(json(await x18n(dir, [
      'delete',
      '--unused',
      '--dry-run',
      '--json',
    ])).data.keys).toEqual(['translation:list.1'])
  })

  it('leaves the file alone when check --fix=unsafe runs', async () => {
    const dir = await i18next('t(\'list\', { returnObjects: true })')
    await x18n(dir, ['check', '--fix=unsafe', '--json'])
    expect(JSON.parse(await readFile(join(dir, 'locales/en/translation.json'), 'utf8')).list).toEqual(['A', 'B'])
  })
})
