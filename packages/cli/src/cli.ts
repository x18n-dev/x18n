import type { CAC } from 'cac'
import type { UiCommandOptions } from './commands/ui'
import type { GlobalOptions } from './context'
import process from 'node:process'
import { styleText } from 'node:util'
import { isX18nError, toErrorInfo } from '@x18n/core'
import cac from 'cac'
import { formatDiagnostic } from 'nostics'
import { ansiFormatter } from 'nostics/formatters/ansi'
import { version } from '../package.json' with { type: 'json' }
import { exitCodeOf, printJson, stdinArg, useColor } from './context'

// Load command modules on demand so each invocation parses only the command it runs.
const changeCommands = (): Promise<typeof import('./commands/change')> => import('./commands/change')
const checkCommands = (): Promise<typeof import('./commands/check')> => import('./commands/check')
const daemonCommands = (): Promise<typeof import('./daemon/command')> => import('./daemon/command')
const extractCommands = (): Promise<typeof import('./commands/extract')> => import('./commands/extract')
const lookCommands = (): Promise<typeof import('./commands/look')> => import('./commands/look')
const migrateCommands = (): Promise<typeof import('./commands/migrate')> => import('./commands/migrate')
const promptCommands = (): Promise<typeof import('./commands/prompt')> => import('./commands/prompt')
const reviewCommands = (): Promise<typeof import('./commands/review')> => import('./commands/review')
const setupCommands = (): Promise<typeof import('./commands/setup')> => import('./commands/setup')
const translateCommands = (): Promise<typeof import('./commands/translate')> => import('./commands/translate')
const uiCommands = (): Promise<typeof import('./commands/ui')> => import('./commands/ui')

type Action = (...args: never[]) => Promise<number | void>

const paint = (format: Parameters<typeof styleText>[0]) => (text: string): string => styleText(format, text, { validateStream: false })
const formatColored = ansiFormatter({
  red: paint('red'),
  yellow: paint('yellow'),
  cyan: paint('cyan'),
  gray: paint('gray'),
  bold: paint('bold'),
  dim: paint('dim'),
})

/** Runs a command and turns errors into the JSON envelope or a printed diagnostic, with the matching exit code. */
function run(command: string, action: Action): (...args: unknown[]) => Promise<void> {
  return async (...args) => {
    const options = args.at(-1) as GlobalOptions // cac always passes the parsed options last
    try {
      const code = await (action as (...a: unknown[]) => Promise<number | void>)(...args)
      process.exitCode = code ?? 0
    }
    catch (error) {
      if (options.json) {
        printJson(command, null, [], [
          toErrorInfo(error),
        ])
      }
      else if (isX18nError(error)) {
        process.stderr.write(`${(useColor(options)
          ? formatColored
          : formatDiagnostic)(error)}\n`)
      }
      else {
        process.stderr.write(`${error instanceof Error && process.env.DEBUG
          ? error.stack
          : `error: ${toErrorInfo(error).why}`}\n`)
      }
      process.exitCode = exitCodeOf(error)
    }
  }
}

export function createCli(): CAC {
  const cli = cac('x18n')
  cli
    .option('--root <dir>', 'Project root (default: nearest config upward from the cwd)')
    .option('--config <file>', 'Explicit config file')
    .option('--project <name>', 'Pick one project in a monorepo')
    .option('--json', 'Print the JSON contract instead of human output')
    .option('--no-cache', 'Ignore the persistent cache')
    .option('--yes', 'Accept default answers for decisions')
    .option('--daemon', 'Use the background daemon for read-only commands')

  cli.command('', 'Show the status and the main commands').action(run('status', async (options: GlobalOptions) => {
    await (await lookCommands()).status(options)
    if (!options.json)
      process.stdout.write('\nCommands: check, keys, search, get, usages, set, apply, rename, delete, fill, prompt translate, prompt setup, prompt check, ui. Run `x18n --help` for all.\n')
  }))
  cli.command('status', 'Locales with coverage, resources, keys and diagnostics').action(run('status', async (options: GlobalOptions) => (await lookCommands()).status(options)))
  cli.command('keys [glob]', 'List keys')
    .option('--missing <locale>', 'Only keys missing or empty in a locale')
    .option('--unused', 'Only keys without usages')
    .option('--namespace <ns>', 'Only keys of a namespace')
    .option('--values', 'Include the value per locale')
    .option('--limit <n>', 'Page size')
    .option('--cursor <cursor>', 'Start of the page (from `nextCursor`)')
    .action(run('keys', async (glob: string | undefined, options: never) => (await lookCommands()).keys(glob, options)))
  cli.command('search <query>', 'Find keys by their value in any locale, with their usages')
    .option('--exact', 'Turn off fuzzy matching')
    .option('--match-templates', 'Also match the full query against messages with filled-in placeholders')
    .option('--limit <n>', 'Page size')
    .option('--cursor <cursor>', 'Start of the page')
    .action(run('search', async (query: string, options: never) => (await lookCommands()).search(query, options)))
  cli.command('get <key>', 'Values, resources, usages and diagnostics of one key').action(run('get', async (key: string, options: never) => (await lookCommands()).get(key, options)))
  cli.command('usages [key]', 'Usages of a key, or all usages')
    .option('--file <path>', 'Only usages in a file')
    .option('--limit <n>', 'Page size')
    .option('--cursor <cursor>', 'Start of the page')
    .action(run('usages', async (key: string | undefined, options: never) => (await lookCommands()).usages(key, options)))
  cli.command('locales', 'Locale codes as found, with display names and resources').action(run('locales', async (options: GlobalOptions) => (await lookCommands()).locales(options)))
  cli.command('doctor', 'How the project was understood: presets, finders, formats, scanners, config origins').action(run('doctor', async (options: GlobalOptions) => (await lookCommands()).doctor(options)))

  cli.command('check [...files]', 'Report invalid, untranslated and unused keys, like `tsc --noEmit`')
    .option('--watch', 'Re-check on change')
    .option('--strict', 'Turn every warning into an error')
    .option('--locale <locale>', 'Only report for these locales (repeatable)')
    .option('--only <checks>', 'Only these check ids (comma separated)')
    .option('--skip <checks>', 'Skip these check ids (comma separated)')
    .option('--max-warnings <n>', 'Fail when there are more warnings')
    .option('--reporter <id>', 'pretty, json, markdown, github or sarif (repeatable)')
    .option('--output <file>', 'Write the matching reporter output to a file (repeatable)')
    .option('--baseline <file>', 'Report only diagnostics that are not in this baseline (default: .x18n/check-baseline.json, when it exists)')
    .option('--update-baseline', 'Write the current diagnostics into the baseline')
    .option('--fix [level]', 'Apply the safe fixes of the reported diagnostics; --fix=unsafe also applies fixes that delete')
    .option('--dry-run', 'With --fix: print the fixes instead of writing them')
    .action(run('check', async (files: readonly string[], options: never) => (await checkCommands()).check(files, options)))

  cli.command('set <key>', 'Set one value')
    .option('--locale <locale>', 'Locale (default: source locale)')
    .option('--value <value>', 'The value; `-` reads stdin')
    .option('--file <file>', 'The source file that owns the message, for a component block')
    .option('--dry-run', 'Print the plan instead of writing')
    .action(run('set', async (key: string, options: never) => (await changeCommands()).set(key, options)))
  cli.command('apply <file>', 'Batch set from JSON `{ "<locale>": { "<key>": "<value>" } }`; `-` reads stdin')
    .option('--file <file>', 'The source file that owns the messages, for a component block')
    .option('--force', 'Write values with placeholder problems')
    .option('--dry-run', 'Print the plan instead of writing')
    .action(run('apply', async (file: string, options: never) => (await changeCommands()).apply(file, options)))
  cli.command('rename <from> <to>', 'Rename a key (or every key under a parent) in all locales and usages')
    .option('--no-usages', 'Keep code unchanged')
    .option('--dry-run', 'Print the plan instead of writing')
    .action(run('rename', async (from: string, to: string, options: never) => (await changeCommands()).rename(from, to, options)))
  cli.command('delete [key]', 'Delete a key (or every key under a parent) in all locales; `delete --unused [glob]` deletes every unused key')
    .option('--locale <locale>', 'Only in these locales (repeatable)')
    .option('--file <file>', 'Only the message of this component file, for a component block')
    .option('--unused', 'Delete every unused key (matching the glob), except keys dynamic usages may reach')
    .option('--namespace <ns>', 'With --unused: only keys of a namespace')
    .option('--dry-run', 'Print the plan instead of writing')
    .action(run('delete', async (key: string | undefined, options: never) => (await changeCommands()).remove(key, options)))
  cli.command('fill', 'Add missing keys with empty values')
    .option('--locale <locale>', 'Only these locales (repeatable)')
    .option('--copy-source', 'Use the source value instead of an empty string')
    .option('--dry-run', 'Print the plan instead of writing')
    .action(run('fill', async (options: never) => (await changeCommands()).fill(options)))
  cli.command('format', 'Re-write resources with the configured sort and indent')
    .option('--dry-run', 'Print the plan instead of writing')
    .action(run('format', async (options: never) => (await changeCommands()).format(options)))

  cli.command('extract [...files]', 'Find hard-coded strings and turn them into keys')
    .option('--list', 'Print candidates and proposed keys')
    .option('--plan <file>', 'Write the extraction plan to a file to edit')
    .option('--apply <file>', 'Apply an (edited) extraction plan')
    .option('--dry-run', 'Print the plan instead of writing')
    .action(run('extract', async (files: readonly string[], options: never) => (await extractCommands()).extract(files, options)))

  cli.command('prompt <kind>', 'Print a prompt for an agent or LLM: `prompt translate --to <locale>`, `prompt review --locale <locale>`, or the skills `prompt setup` and `prompt check`')
    .option('--to <locale>', 'Target locale (translate)')
    .option('--locale <locale>', 'Locale to review')
    .option('--keys <glob>', 'Only keys matching a glob')
    .option('--namespace <ns>', 'Only keys of a namespace')
    .option('--limit <n>', 'Messages per prompt (default 50)')
    .option('--cursor <cursor>', 'Continue from `nextCursor`')
    .option('--format <format>', 'markdown (default) or json')
    .option('--no-context', 'Leave out code around usages')
    .option('--related [locales]', 'Show the values of related locales next to each message, such as `pt` for `pt-BR` (default); optionally of these locales instead (comma separated)')
    .option('--no-related', 'Leave out the values of related locales')
    .option('--stale', 'Also translate stale translations (needs git history)')
    .option('--check [ids]', 'Also translate values that checks report in the target locale, such as copies of the source (`identical-to-source`); optionally only these check ids (comma separated)')
    .action(run('prompt', async (kind: string, options: never) => (await promptCommands()).prompt(kind, options)))

  cli.command('translate', 'Translate missing messages with the configured translators; values are marked as machine-translated')
    .option('--to <locales>', 'Target locales (comma separated, or `all`)')
    .option('--keys <glob>', 'Only keys matching a glob')
    .option('--namespace <ns>', 'Only keys of a namespace')
    .option('--stale', 'Also translate stale translations, updating them from what changed (needs git history)')
    .option('--check [ids]', 'Also translate values that checks report in the target locale; optionally only these check ids (comma separated)')
    .option('--translator <ids>', 'Translator ids to try, in order (default: translate.translators, then every translator)')
    .option('--limit <n>', 'Messages per run, over all locales (default: translate.limit, 200)')
    .option('--budget-usd <usd>', 'Stop before a request once the run has cost this much')
    .option('--write <mode>', 'value (default): write values; suggestion: leave review suggestions; none: plan nothing')
    .option('--overwrite', 'Write values for messages that have one, instead of suggestions')
    .option('--retry-rejected', 'Translate messages again that an earlier run rejected')
    .option('--estimate', 'Print what the run would translate, and with what, then exit')
    .option('--dry-run', 'Translate, then print the plan instead of writing')
    .action(run('translate', async (options: never) => (await translateCommands()).translate(options)))
  cli.command('translators', 'The translators of the plugins and the chain per locale').action(run('translators', async (options: GlobalOptions) => (await translateCommands()).translators(options)))

  cli.command('review <action> [target]', 'Reviews: `list [key]`, `comment|approve|request-change|suggest <key>`, `approve <glob>` with filters, `resolve|apply-suggestion <id>`, `mark-fresh <key>`')
    .option('--locale <locale>', 'Locale of the message (repeatable for mark-fresh and batch approve; comma separated)')
    .option('--text <text>', 'Comment text')
    .option('--value <value>', 'Suggested value (suggest)')
    .option('--author <author>', 'Author as `Name <email>` (default: review.author, then git user)')
    .option('--file <file>', 'The source file that owns the message, for a component block (review, mark-fresh)')
    .option('--open', 'Only unresolved reviews (list)')
    .option('--namespace <ns>', 'Batch approve: only keys of a namespace')
    .option('--machine [translator]', 'Batch approve: only machine-translated messages, optionally of one translator')
    .option('--state <state>', 'Batch approve: only messages whose resource records this state (needs-review, translated)')
    .option('--thread <state>', 'Batch approve: only messages whose review thread is suggested, commented or stale-approval')
    .option('--from <file>', 'Batch approve: only these values, as `{ "<locale>": { "<key>": "<value>" } }`; others are skipped as changed')
    .option('--stale <mode>', 'Batch approve: skip (default), approve or mark-fresh stale translations')
    .option('--override-change-requests', 'Batch approve: also approve messages with an open change request')
    .option('--limit <n>', 'Batch approve: at most this many')
    .option('--dry-run', 'Print the plan instead of writing')
    .action(run('review', async (action: string, target: string | undefined, options: never) => (await reviewCommands()).review(action, target, options)))

  cli.command('ui', 'Start the UI: browse and edit messages in the browser, with HTTP MCP at /__mcp')
    .option('--port <port>', 'Port (default: a free one from 9999)')
    .option('--host <host>', 'Bind host (default: localhost)')
    .option('--no-open', 'Do not open the browser')
    .option('--no-auth', 'Skip authentication (CI and e2e only)')
    .action(run('ui', async (options: UiCommandOptions) => (await uiCommands()).ui(options)))
  cli.command('build', 'Write a static, read-only report of the UI')
    .option('--out-dir <dir>', 'Output directory (default: .x18n/report)')
    .action(run('build', async (options: GlobalOptions & { outDir?: string }) => (await uiCommands()).build(options)))
  cli.command('mcp', 'Serve the MCP tools over stdio').action(run('mcp', async (options: GlobalOptions) => (await uiCommands()).mcp(options)))

  cli.command('init', 'Detect the setup and write x18n.config.ts')
    .option('--format <format>', 'ts (default), yml or json')
    .option('--force', 'Replace an existing config')
    .action(run('init', async (options: never) => (await setupCommands()).init(options)))
  cli.command('migrate <source>', 'Convert i18n-ally settings: `migrate i18n-ally`')
    .option('--format <format>', 'ts (default), yml or json')
    .option('--dry-run', 'Print the files instead of writing')
    .option('--force', 'Replace an existing config')
    .action(run('migrate', async (source: string, options: never) => (await migrateCommands()).migrate(source, options)))
  cli.command('schema [name]', 'Print a JSON Schema: config (default), plugin or reviews').action(run('schema', async (name: string | undefined, options: GlobalOptions) => (await setupCommands()).schema(name, options)))
  cli.command('plugin <action> <file>', 'Plugin tools: `plugin eject <file.yml>` prints the TS equivalent')
    .action(run('plugin eject', async (action: string, file: string, options: GlobalOptions) => {
      if (action !== 'eject')
        throw new Error(`unknown plugin action "${action}"`)
      await (await setupCommands()).eject(file, options)
    }))
  cli.command('daemon <action>', 'Manage the background daemon: `start`, `stop` or `status`')
    .action(run('daemon', async (action: string, options: GlobalOptions) => (await daemonCommands()).daemon(action, options, executeCli)))

  cli.help()
  cli.version(version)
  return cli
}

// CAC can throw while expanding dotted option names, before it saves the command or options.
function recoverParserContext(cli: CAC, argv: string[]): void {
  // Only command matching and JSON mode matter on this pass. Flatten dotted option paths
  // and protect CAC's positional key (_) without interpreting malformed option names.
  const safeArgv = argv.map(arg => arg.startsWith('-')
    ? arg.replaceAll(/[._]/g, '~')
    : arg)
  cli.showHelpOnExit = false
  cli.showVersionOnExit = false
  cli.parse(safeArgv, { run: false })
}

async function executeCli(rawArgv: readonly string[]): Promise<number> {
  // mri drops a lone `-`; keep it as a sentinel that `readInput` maps to stdin.
  const argv = rawArgv.map(arg => arg === '-'
    ? stdinArg
    : arg)
  const cli = createCli()
  process.exitCode = 0
  try {
    cli.parse(argv, { run: false })
    await cli.runMatchedCommand()
    return Number(process.exitCode ?? 0)
  }
  catch (error) {
    if (!cli.matchedCommand)
      recoverParserContext(cli, argv)
    if (cli.options.json) {
      printJson(cli.matchedCommandName || 'status', null, [], [
        toErrorInfo(error),
      ])
    }
    else {
      process.stderr.write(`error: ${error instanceof Error
        ? error.message
        : String(error)}\n`)
    }
    return 2
  }
}

// `x18n doctor | head` closes stdout early; that is not an error.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE')
    process.exit(0)
  throw error
})

void executeCli(process.argv).then((code) => {
  process.exitCode = code
})
