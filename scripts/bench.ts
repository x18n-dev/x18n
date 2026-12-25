/**
 * Performance budgets of plans/15-quality.md on a generated fixture:
 * 5,000 source files, 4 locales, 3,000 keys. Writes `bench/results.json` and,
 * when `bench/baseline.json` holds the same fixture version, fails on a regression
 * of more than 20%.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { loadWorkspace } from '@x18n/node'

const repo = fileURLToPath(new URL('..', import.meta.url))
const bin = join(repo, 'packages/cli/bin.mjs')
const root = join(tmpdir(), 'x18n-bench')
const locales = ['en', 'de', 'fr', 'ja']
const keyCount = 3000
const fileCount = 5000

const budgets = {
  checkCold: 10_000,
  checkWarm: 2_000,
  rescan: 50,
  blockRescan: 100,
  targetEdit: 100,
  memory: 300,
} as const

/**
 * Bump when the generated fixture changes: numbers from another workload are not comparable, so the regression gate
 * only speaks when both sides ran this one. CI takes the baseline from the base branch, which is why a fixture change
 * has to be a version of its own rather than a difference measured against the old shape.
 */
const fixture = 5

async function generate(): Promise<void> {
  await rm(root, { recursive: true, force: true })
  await mkdir(join(root, 'src/locales'), { recursive: true })
  await mkdir(join(root, '.git'))
  // The fixture has no meaningful call params; keep the benchmark on extraction and analysis, not lint volume.
  await writeFile(
    join(root, 'x18n.config.json'),
    `${JSON.stringify({
      checks: { 'x18n:param-mismatch': 'off' },
    }, null, 2)}\n`,
  )
  await writeFile(join(root, 'package.json'), JSON.stringify({
    dependencies: { 'vue-i18n': '*' },
  }))
  const keys = Array.from({ length: keyCount }, (_, i) => `section${i % 60}.group${i % 7}.item${i}`)
  for (const [l, locale] of locales.entries()) {
    const tree: Record<string, Record<string, Record<string, string>>> = {}
    keys.forEach((key, i) => {
      if (l > 0 && i % (l + 9) === 0)
        return
      const [a, b, c] = key.split('.') as [string, string, string]
      ;((tree[a] ??= {})[b] ??= {})[c] = `${locale} message ${i} {name}`
    })
    await writeFile(join(root, `src/locales/${locale}.json`), `${JSON.stringify(tree, null, 2)}\n`)
  }
  // Shared `src` block with two hosts, a duplicate same-locale block, and a global block, so the benchmark covers multi-host,
  // duplicate and global block resources next to the local ones.
  const sharedTree = Object.fromEntries(locales.map(locale => [
    locale,
    { sharedLabel: `${locale} shared label` },
  ]))
  await mkdir(join(root, 'src/features/f0'), { recursive: true })
  await writeFile(join(root, 'src/features/f0/shared.json'), `${JSON.stringify(sharedTree, null, 2)}\n`)
  for (let i = 0; i < fileCount; i++) {
    const dir = join(root, `src/features/f${i % 100}`)
    await mkdir(dir, { recursive: true })
    const used = [0, 1, 2, 3, 4].map(j => keys[(i * 5 + j) % keyCount])
    if (i % 2 === 0) {
      // One in ten components reads its own `<i18n>` block, with a block for every locale and a call for every key, so a
      // block is neither untranslated nor dead. A template `$t` cannot be a local call, so the template keeps shared keys.
      const local = i % 10 === 0
      // One in ten components reads a parent local composer through `useScope: 'parent'`, so the benchmark builds and
      // invalidates the static Vue component graph and re-resolves project-dependent files.
      const parentScoped = i % 10 === 2
      const parent = parentScoped
        ? i - 2
        : undefined
      const parentImport = parent === undefined
        ? ''
        : `../f${parent % 100}/Component${parent}.vue`
      const localKeys = Array.from({ length: 10 }, (_, j) => `local${i}k${j}`)
      const block = local
        ? locales.map(locale => `\n<i18n locale="${locale}">\n${JSON.stringify(Object.fromEntries(localKeys.map((k, j) => [k, `${locale} local ${j}`])), null, 2)}\n</i18n>`).join('')
        : ''
      const script = local
        ? `const { t } = useI18n({ useScope: 'local' })\nconst label = [${localKeys.map(k => `t('${k}')`).join(', ')}]`
        : parent === undefined
          ? `const { t } = useI18n()\nconst label = t('${used[0]}')`
          : `import Parent from '${parentImport}'\nconst { t } = useI18n({ useScope: 'parent' })\nconst label = t('local${parent}k0')`
      const templateStart = parent === undefined
        ? '  <div>\n'
        : '  <div>\n    <Parent />\n'
      await writeFile(join(dir, `Component${i}.vue`), `<script setup lang="ts">\n${script}\n</script>\n\n<template>\n${templateStart}    <h1>{{ $t('${used[1]}') }}</h1>\n    <p :title="$t('${used[2]}')">{{ $t('${used[3]}', { name }) }}</p>\n    <span>Some hard string ${i}</span>\n  </div>\n</template>\n${block}`)
    }
    else {
      await writeFile(join(dir, `module${i}.ts`), `import { useI18n } from 'vue-i18n'\n\nexport function use${i}() {\n  const { t } = useI18n()\n  return [${used.map(k => `t('${k}')`).join(', ')}, t(\`section${i % 60}.\${'x'}\`)]\n}\n`)
    }
  }
  // Two components share one `src` block: one file-layer resource with both hosts.
  for (const i of [0, 100]) {
    const path = join(root, `src/features/f0/Component${i}.vue`)
    const text = await readFile(path, 'utf8')
    await writeFile(path, `${text.replace('  <div>\n', '  <div>\n    <p>{{ t(\'sharedLabel\') }}</p>\n')}\n<i18n src="./shared.json"></i18n>\n`)
  }
  // A second same-locale block overriding one key of its component.
  {
    const path = join(root, 'src/features/f20/Component20.vue')
    const text = await readFile(path, 'utf8')
    await writeFile(path, `${text}\n<i18n locale="en">\n{\n  "local20k0": "en local duplicate"\n}\n</i18n>\n`)
  }
  // A global block read by a shared `$t` call, activated by the component's global composer.
  {
    const path = join(root, 'src/features/f30/Component30.vue')
    const text = await readFile(path, 'utf8')
    const active = text.replace(
      'const { t } = useI18n({ useScope: \'local\' })',
      'const { t } = useI18n({ useScope: \'local\' })\nuseI18n({ useScope: \'global\' })',
    )
    const globals = locales.map(locale => `<i18n global locale="${locale}">\n{\n  "global30": "${locale} global 30"\n}\n</i18n>`).join('\n')
    await writeFile(path, `${active.replace('</template>', '  <h2>{{ $t(\'global30\') }}</h2>\n</template>')}\n${globals}\n`)
  }
}

function time(args: string[]): number {
  const start = performance.now()
  try {
    execFileSync(process.execPath, [bin, ...args], { cwd: root, stdio: 'ignore' })
  }
  catch {
    // A non-zero exit is a finding, not a crash of the bench: the wall clock is still the measurement.
  }
  return performance.now() - start
}

async function measureLsp(): Promise<{ rescan: number, blockRescan: number, targetEdit: number, memory: number }> {
  const before = process.memoryUsage().rss
  const { projects } = await loadWorkspace({ cwd: root, cache: false })
  const project = projects[0]!.project
  project.analyze()
  const memory = (process.memoryUsage().rss - before) / 1024 / 1024
  const path = 'src/features/f1/module1.ts'
  const samples: number[] = []
  // The first steps compile the code paths; then many samples, so the median of a ~30 ms step is stable enough for a 20% gate.
  const warmup = 10
  for (let i = 0; i < warmup + 40; i++) {
    await writeFile(join(root, path), `import { useI18n } from 'vue-i18n'\nconst { t } = useI18n()\nt('section1.group1.item${i}')\n`)
    const start = performance.now()
    await project.update([
      { type: 'change', path },
    ])
    project.analyze()
    if (i >= warmup)
      samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  const blockSamples: number[] = []
  const blockPath = 'src/features/f0/Component0.vue'
  const blockText = await readFile(join(root, blockPath), 'utf8')
  for (let i = 0; i < warmup + 40; i++) {
    await writeFile(join(root, blockPath), blockText.replace('"en local 0"', `"en local ${i}"`))
    const start = performance.now()
    await project.update([
      { type: 'change', path: blockPath },
    ])
    project.analyze()
    if (i >= warmup)
      blockSamples.push(performance.now() - start)
  }
  blockSamples.sort((a, b) => a - b)
  const targetSamples: number[] = []
  const targetPath = 'src/features/f0/Component0.vue'
  const targetText = await readFile(join(root, targetPath), 'utf8')
  for (let i = 0; i < warmup + 40; i++) {
    await writeFile(join(root, targetPath), targetText.replace('const label = [', `const stamp = ${i}\nconst label = [`))
    const start = performance.now()
    await project.update([
      { type: 'change', path: targetPath },
    ])
    project.analyze()
    if (i >= warmup)
      targetSamples.push(performance.now() - start)
  }
  targetSamples.sort((a, b) => a - b)
  return {
    rescan: samples[Math.floor(samples.length / 2)]!,
    blockRescan: blockSamples[Math.floor(blockSamples.length / 2)]!,
    targetEdit: targetSamples[Math.floor(targetSamples.length / 2)]!,
    memory,
  }
}

await generate()
await rm(join(root, 'node_modules/.cache'), { recursive: true, force: true })
const checkCold = time(['check', '--reporter', 'x18n:json'])
const checkWarm = time(['check', '--reporter', 'x18n:json'])
const { rescan, blockRescan, targetEdit, memory } = await measureLsp()
const results = {
  checkCold,
  checkWarm,
  rescan,
  blockRescan,
  targetEdit,
  memory,
}

const lines = Object.entries(results).map(([name, value]) => {
  const budget = budgets[name as keyof typeof budgets] // keys of `results` mirror `budgets`
  const unit = name === 'memory'
    ? 'MB'
    : 'ms'
  return `${name.padEnd(10)} ${value.toFixed(1).padStart(9)} ${unit}  (budget ${budget} ${unit})${value > budget
    ? '  OVER BUDGET'
    : ''}`
})
console.log(lines.join('\n'))

await mkdir(join(repo, 'bench'), { recursive: true })
await writeFile(join(repo, 'bench/results.json'), `${JSON.stringify({
  fixture,
  results,
}, null, 2)}\n`)
let failed = Object.entries(results).some(([name, value]) => value > budgets[name as keyof typeof budgets]) // same keys
const baselineFile = join(repo, 'bench/baseline.json')
if (existsSync(baselineFile)) {
  let baseline: { readonly fixture?: number | undefined, readonly results?: Record<string, number> | undefined } | undefined
  try {
    baseline = JSON.parse(await readFile(baselineFile, 'utf8'))
  }
  catch {
    console.log('baseline is not readable JSON: budgets only, no regression gate')
  }
  if (baseline !== undefined && baseline.fixture !== fixture) {
    console.log(`baseline fixture ${baseline.fixture ?? 'unversioned'} differs from ${fixture}: budgets only, no regression gate`)
  }
  else if (baseline !== undefined) {
    for (const [name, value] of Object.entries(results)) {
      const base = baseline.results?.[name]
      if (base !== undefined && value > base * 1.2) {
        console.log(`${name} regressed: ${value.toFixed(1)} vs baseline ${base.toFixed(1)} (> 20%)`)
        failed = true
      }
    }
  }
}
process.exitCode = failed ? 1 : 0
