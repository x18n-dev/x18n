import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

const [file, from, to] = process.argv.slice(2)
const repo = process.env.GITHUB_REPOSITORY ?? 'x18n-dev/x18n'

if (!file || !from || !to)
  throw new Error('usage: release-thanks.mjs <notes> <from> <to>')

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function loginFor(sha) {
  return execFileSync('gh', [
    'api',
    `repos/${repo}/commits/${sha}`,
    '--jq',
    '.author.login // empty',
  ], { encoding: 'utf8' }).trim()
}

const past = new Set(git(['log', from, '--format=%aE']).split('\n').filter(Boolean))
const byEmail = new Map()
for (const line of git(['log', `${from}..${to}`, '--format=%H%x09%aE']).split('\n').filter(Boolean)) {
  const [sha, email] = line.split('\t')
  const found = byEmail.get(email)
  if (found) {
    found.count += 1
  }
  else {
    byEmail.set(email, {
      sha,
      email,
      count: 1,
    })
  }
}

const byLogin = new Map()
for (const entry of byEmail.values()) {
  const login = loginFor(entry.sha)
  if (!login)
    continue
  const found = byLogin.get(login)
  if (found) {
    found.count += entry.count
    found.emails.push(entry.email)
  }
  else {
    byLogin.set(login, {
      login,
      count: entry.count,
      emails: [entry.email],
    })
  }
}

const people = [
  ...byLogin.values(),
].sort((a, b) => {
  const byCount = b.count - a.count
  return byCount || a.login.localeCompare(b.login)
})
const thanks = people.map(person => `@${person.login}`)
const fresh = people
  .filter(person => person.emails.every(email => !past.has(email)))
  .map(person => `@${person.login}`)

function section(emoji, title, names) {
  if (names.length === 0)
    return ''
  return `\n### &nbsp;&nbsp;&nbsp;${emoji} ${title}\n\n${names.join(', ')}\n`
}

const extra = `${section('\u{1F64C}', 'Thanks', thanks)}${section('\u{1F389}', 'New contributors', fresh)}`
const notes = readFileSync(file, 'utf8')
const marker = notes.lastIndexOf('#####')
const next = marker === -1
  ? `${notes.trimEnd()}\n${extra}`
  : `${notes.slice(0, marker).trimEnd()}\n${extra}\n${notes.slice(marker)}`
writeFileSync(file, next)
