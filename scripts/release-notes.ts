import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

function git(args: string[], options: { stdio?: 'ignore' | 'inherit' } = {}): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: [
      'ignore',
      'pipe',
      options.stdio === 'inherit'
        ? 'inherit'
        : 'ignore',
    ],
  }).trim()
}

function editorCommand(): string {
  try {
    return execFileSync('git', ['var', 'GIT_EDITOR'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  }
  catch {
    return process.env.VISUAL || process.env.EDITOR || 'vi'
  }
}

const input = process.argv[2]
if (!input || input === '--help' || input === '-h')
  fail('usage: pnpm release:notes <version>   (for example: pnpm release:notes 0.3.0)')

const tag = input.startsWith('v')
  ? input
  : `v${input}`
if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag))
  fail(`invalid release version: ${input}`)

if (git(['tag', '--list', tag]))
  fail(`tag ${tag} already exists`)

const stable = !tag.includes('-')
let previous: string
try {
  previous = git([
    'describe',
    '--tags',
    ...(stable
      ? ['--exclude=*-*']
      : []),
    '--abbrev=0',
    'HEAD',
  ])
}
catch {
  fail('no previous tag found')
}

const file = resolve(root, '.github/release-notes', `${tag}.md`)
if (existsSync(file))
  fail(`${relative(root, file)} already exists`)
mkdirSync(dirname(file), { recursive: true })

const pnpm = process.platform === 'win32'
  ? 'pnpm.cmd'
  : 'pnpm'
execFileSync(pnpm, [
  'dlx',
  'changelogithub',
  '--contributors',
  '--from',
  previous,
  '--to',
  'HEAD',
  '--output',
  file,
], {
  cwd: root,
  stdio: ['ignore', 'inherit', 'inherit'],
})

const generated = readFileSync(file, 'utf8')
if (!generated.trim())
  fail('changelogithub produced empty release notes')
writeFileSync(file, generated.replaceAll(`${previous}...HEAD`, `${previous}...${tag}`))

const editor = editorCommand()
console.log(`Editing ${relative(root, file)} with ${editor}. Save and close the editor to keep the changes.`)
const result = spawnSync(process.env.SHELL || 'sh', [
  '-c',
  `${editor} "$1"`,
  'x18n-release-notes',
  file,
], {
  cwd: root,
  stdio: 'inherit',
})
if (result.error)
  throw result.error
if (result.status !== 0)
  fail(`editor exited with status ${result.status ?? 'unknown'}`)
if (!readFileSync(file, 'utf8').trim())
  fail(`${relative(root, file)} is empty`)

console.log(`Saved ${relative(root, file)}. Commit it, then run pnpm release.`)
