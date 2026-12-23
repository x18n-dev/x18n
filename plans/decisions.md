# Decisions

Each entry: what was decided, what else was considered, and why. New decisions go at the end.

## D1 - Scoped package layout

`@x18n/core`, `@x18n/builtins`, `@x18n/node`, `x18n` (CLI), `@x18n/lsp`, `@x18n/ui`, `x18n-vscode`.

- Considered: one package per plugin (`@x18n/plugin-*`), or few packages (`x18n` with everything).
- Why: layer boundaries are package boundaries, which keeps core free of Node and editor code. One `builtins` package with subpaths keeps installs simple while staying tree-shakable.

## D2 - Core takes an injected host and runs in the browser

- Considered: Node-only core.
- Why: the in-browser workspace, the LSP overlay of unsaved buffers, and memory-host tests all need the same seam.

## D3 - Config in TS, YAML or JSON, validated by valibot

- Considered: zod 4, hand-written JSON Schema.
- Why: one schema for runtime validation, JSON Schema for editors and the serializable TS types. valibot is small and tree-shakable, which matters for the browser bundle.

## D4 - AST-first scanners, regex kept

- Considered: regex only (i18n-ally parity), AST only.
- Why: AST scanning handles aliases, scopes, constants, selectors and multi-line calls. Regex stays for i18n-ally parity, languages without an AST scanner, and YAML plugins. Both are scanners; neither is special in core.

## D5 - Unified plugin object plus presets

- Considered: separate registries per capability; frameworks as their own concept.
- Why: one plugin often needs several capabilities that must agree (a library's scanner, key normalization and placeholder syntax). A preset is just a detected list of plugins, so "framework" needs no special concept.

## D6 - UI on Nuxt (SPA mode)

- Considered: plain Vue + Vite SPA.
- Why: matches node-modules-inspector and eslint-config-inspector, which already ship devframe UIs with Nuxt static output and relative base. File routing and modules (UnoCSS, VueUse) come for free.

## D7 - The LSP hosts the UI server; VS Code iframes it

- Considered: a second server in the extension host; a postMessage RPC bridge.
- Why: one `Project` per process keeps the editor and UI in sync without reloads. devframe has no postMessage transport in its public API. `asExternalUri` makes it work in remote setups.

## D8 - Deployed site: static report in 1.0, in-browser workspace in 1.x

- Considered: static report only; both in 1.0.
- Why: the static report covers CI and translators. The in-browser workspace lets people try x18n with no install, and is cheap once D2 holds, but it is not needed for 1.0 (D17).

## D9 - No machine translation engines; translate prompts instead

> Superseded by D46.

- Considered: porting i18n-ally translators.
- Why: agents and LLMs already translate well with context. x18n's value is the context (usages, glossary, placeholders, style examples) and safe write-back (`x18n apply` with checks). It also removes API keys from the tool.

## D10 - Reviews in `.x18n/reviews.yml` (1.x)

- Considered: no built-in store; comments inside locale files.
- Why: git-tracked, format-independent, and reviewable in PRs. The store is pluggable for other backends.

## D11 - Strict TypeScript

`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `isolatedDeclarations` for libraries.

- Why: the plugin API is the product for plugin authors. Strict options catch the optional and index bugs that i18n-ally's `object`-typed data allowed.

## D12 - Turborepo for tasks

- Considered: `pnpm -r`.
- Why: caching of builds and typechecks across 8 workspaces, and `dependsOn` for the UI build that the CLI and extension need. Same setup as devframe and vite-devtools.

## D13 - Docs on comark-docs

- Why: same stack as devframe docs, with `llms.txt` generation for agents.

## D14 - Node >= 22, VS Code ^1.100

- Why: ESM-only packages, `fs.glob`-era Node APIs, current LSP client features.

## D15 - Locale files are static by default; execution is an explicit opt-in

- Considered: never execute; a global switch.
- Decided: `resources: [{ pattern, execute: true }]`, Node only, executed resources read-only.
- Why: i18n-ally ran JS/TS locale files through ts-node, which runs user code with no clear consent. Static reading covers the common `export default { ... }` case. Computed locale files still exist, so they get a scoped, visible escape hatch.

## D16 - Keys behave like imported symbols

- In code the whole key is the symbol. In resource files the node under the cursor is the symbol, so renaming a parent renames its subtree; flat keys are whole keys.
- Definition goes to the source locale; implementation lists all locales; references work from both sides and include "possible" prefix usages.
- Rename covers all locales, usages, dynamic prefixes and review threads. It can re-nest and move namespaces, and refuses on conflict.
- References and rename wait for a full workspace index.
- Considered: segment-level symbols in code (rejected as surprising for the rename box), partial results while indexing.
- Why: the user asked for `t('xxx.yyy')` to be as reliable as a TS import.

## D17 - 1.0 scope

1.0 includes:
- core, CLI (check, read/write, prompts, MCP, skill), LSP and VS Code
- UI (dev, static, VS Code panel)
- extraction, i18n-ally migration, tier 1 presets and formats, performance budgets

1.x adds reviews, typegen, the in-browser workspace, tier 2 and 3, and other editors. The LSP milestone moves right after edits (M5).

- Why: the editor experience and `x18n check` are the core value. The rest builds on the same engine without changing it.

## D18 - Name-based usage detection

- Decided: a call counts when its callee name is in the callee set. That set is declared names, plus same-file aliases, declared wrappers, and params typed with configured types. There is no per-file gate; opt-outs handle false positives.
- Considered: binding-resolved detection with scope analysis (fewer false positives, misses `t` that arrives through untyped paths).
- Why: same behaviour as i18n-ally, which users rely on. It is simpler and works for injected or global translate functions.

## D19 - TypeScript coexistence without a tsserver plugin

- Decided:
  - provider ordering against TS 6 tsserver
  - TS 7 `registerLspMiddleware` asking the x18n LSP per request
  - deduplicated references in the client
- Considered: a thin tsserver plugin that yields rename, with a sync bridge to ask the LSP; a full tsserver plugin.
- Why: TS 7 never loads tsserver plugins, and a sync bridge blocks tsserver's only thread. Research is summarized in [08-vscode.md](./08-vscode.md).

## D20 - `x18n check` is the typecheck of i18n

- tsc-style output, `--watch`. Read-only unless `--fix` is passed: `--fix` applies the fixes marked `safe`, `--fix=unsafe` also the ones marked `unsafe`; fixes without a level stay editor code actions.
- Considered: no `--fix` at all, with one command per fix (`fill --from-usages`, `delete --unused`, `sync`); one flat `--fix` like ESLint's.
- Why `--fix`: fixes are already ops on the diagnostics, so one generic flag covers every check, plugin checks included, and `--only` picks which. Why levels, as in Biome: a fix that only adds is safe in hooks and CI, a fix that deletes (unused keys, translations) loses data, so it takes an explicit opt-in.
- `recommended` set: invalid keys and broken messages are errors; untranslated and unused keys are warnings. `strict` turns warnings into errors.
- Untranslated keys are reported once per key, at the source entry.
- The editor shows the same diagnostics for each file. See [D49](#d49---keep-required-locales-separate-from-discovery-filters) for project diagnostics without a file.
- Why: one mental model, the same as `tsc` and the TS errors in an editor.

## D21 - `x18n.config.ts` is primary; no editor overrides

- TS config first. YAML and JSON stay supported for non-JS projects and the browser.
- `projects` globs with inheritance for monorepos.
- VS Code settings are editor UX only.
- Considered: an `x18n.config` override object in VS Code settings (rejected: CLI and editor would disagree).

## D22 - Locale codes as found

- Codes are never normalized. Near-duplicates get a warning. Display data comes from a lenient parse or a `localeInfo` hook.
- Considered: BCP 47 normalization (i18n-ally default).
- Why: what is in the files is what the user sees and what x18n writes.

## D23 - Editor UX defaults

- In-place annotations are on by default and reveal the key on the cursor line.
- Four sidebar views.
- Extracted keys are bare slugs.
- Why: i18n-ally parity for the habits its users already have.

## D24 - Identity and access

- Extension id `antfu.x18n`, through a staged packaging copy, because Turborepo needs unique workspace names.
- Docs at `x18n.dev`.
- One lockstep version for all packages and the extension.
- `x18n ui` auth always on: magic link, issued tokens, bearer token for HTTP MCP, `--no-auth` for CI only.
- The UI SPA ships inside `@x18n/ui`.

## D25 - Typegen design (1.x)

- x18n builds the types from the merged source-locale view, and presets emit them as library augmentations.
- Params are typed where the library allows.
- One committed `x18n.d.ts`, opt-in, TS projects only.
- It runs from the CLI and the LSP, guarded by the `typegen-stale` check. See [18-typegen.md](./18-typegen.md).

## D26 - Domain names are plain string aliases

- Decided: `LocaleCode`, `KeyString` and `ResourceId` are `string` aliases, not branded types.
- Considered: branded strings as sketched in [02-core.md](./02-core.md).
- Why: brands force a cast at every boundary (CLI input, JSON, LSP). Keys are compared by string, and `project.parseKey` turns user input into the canonical form.

## D27 - Namespaces: merged prefix by default, `ns:key` with a separator

- Decided: with the default `namespace.separator` `.`, a path namespace (`locales/en/pages/home.json`) becomes a key prefix (`pages.home.title`), as i18n-ally did. A preset or config that sets another separator (i18next `:`) keeps namespaces apart (`common:save`); keys without one get `namespace.default`. A key written with an explicit namespace ignores the scope's `keyPrefix`.
- Why: vue-i18n style projects never write namespaces in code; i18next style projects always do.

## D28 - Config and plugins load through jiti

- Decided: `@x18n/node` finds the config file itself and imports TS and JS with jiti; YAML and JSON are parsed directly.
- Considered: unconfig.
- Why: the lookup is a list of six names; jiti is the loader unconfig would use anyway, and the same loader imports TS plugins.

## D29 - Every scanner that claims an extension runs

- Decided: unlike formats (first claim wins), all scanners for an extension run and their usages are merged by range.
- Why: a YAML plugin's `scanners.regex` for `.ts` files must add to the `js` scanner, not lose to it.

## D30 - No worker threads in 1.0

- Decided: scanning stays in-process; the persistent cache, an incremental usage index and memoized analysis meet the budgets.
- Measured on the benchmark fixture (`pnpm bench`): `x18n check` cold 3.1 s, warm 1.4 s, LSP re-scan and diagnostics 16 ms, memory 252 MB.
- Why: the budgets of [15-quality.md](./15-quality.md) pass without them, and the scan seam would be code nobody uses.
- Re-checked for TASK-59 with a working pool: an optional `ScanExecutor` in
  `createProject`, a `module` specifier on scanner entries so a thread can import the scanner, and `node:worker_threads` in
  `@x18n/node`, with threads for one batch only. Results matched in-process scanning exactly. Workers still lose:
  - A CPU profile of a cold `x18n check` puts scanning (Vue SFC and oxc parse and walk) at under a fifth of the run.
    Module loading costs about as much (`yaml` loaded eagerly, `@vue/compiler-sfc` with postcss), then file I/O and GC.
  - Scan phase alone, 5,000 files, median of 8 runs (wall / CPU over all threads): in-process 2.6 s / 2.8 s,
    2 threads 3.5 s / 5.5 s, 4 threads 3.6 s / 8.8 s, 6 threads 3.0 s / 10.6 s. Each thread loads the parsers and
    warms its JIT again, so CPU grows with every thread.
  - Cold `loadWorkspace` without cache, median of 6: in-process 9.1 s, 2 threads 15.8 s, 4 threads 11.7 s.
  - Best case, threads that already loaded the parsers: 1.0 s against 1.4 s in-process. That saves about 0.4 s on the
    first run only. Warm runs read the cache, and an LSP re-scan is one file, so neither gains anything.
  - The runs were on a shared 10-core machine (load average 13 to 23), so treat the wall times as relative. CPU time is less
    affected by load, and it alone rules out a large gain.
- Revisit when a fixture's in-process scan phase is several seconds after caching, or when threads can load the parsers
  while discovery runs. Cheaper first: load `yaml` and other heavy modules only when used.

## D31 - MCP through devframe agent tools; MCP prompts later

- Decided: tools are registered with devframe's agent API under the names of [10-agents.md](./10-agents.md). The `translate`, `review` and `extract` MCP prompts wait for devframe prompt support; agents use the `x18n_translate_prompt` tool meanwhile.
- `x18n/openUi` returns devframe's one-time code as the token; clients open `url#devframe_otp=<token>` (plus `&route=/keys/<key>` for the key editor).

## D32 - `execute: true` ships with the JS/TS format

- Decided: in 1.0, `execute: true` marks matching resources read-only. Running JS/TS locale files arrives with the tier 2 `js`/`ts` format (M15), which also reads static `export default { ... }` files.
- Why: there is no tier 1 format for JS/TS locale files to execute through.
- Update (#136): matching files now run through `Host.executeModule`, which the Node host implements with the config loader (jiti). Core calls it, unwraps a loader export (`(locale) => messages`, sync or async), and reports a throw as `X18N2005`. A host without `executeModule` reads the files statically.

## D33 - Renames edit key text in place

- Decided: formats get only `set` and `delete` ops. When a rename changes only the last segment of a key in the same file, the planner replaces the key text in place, which keeps the entry's position, comments and layout; other renames become delete plus set.
- Why: in-place key edits are format independent for plain segments, so formats stay small.

## D34 - Every i18n-ally framework is a built-in preset

- Decided: the presets cover every framework i18n-ally supports, detected the same way (`package.json`, `composer.json`, `pubspec.yaml`, `Gemfile`; `manifest.json` with `default_locale` for Chrome extensions). `php-gettext` applies only when listed, as in i18n-ally. JS libraries use call specs for the AST scanners; other languages (PHP, Ruby, Dart, Handlebars, Liquid, XML) use i18n-ally's regexes. The po, properties, ftl, ini, php and static JS/TS formats ship with them.
- Resource defaults of detected presets add up; a user `resources` replaces them; when they match no file, x18n guesses locale directories as without a config.
- `react-i18next` is no longer exclusive: shared plugins apply once by name. `laravel` stays exclusive (i18n-ally `monopoly`).
- Why: users moving from i18n-ally expect their stack to work without a config. This pulls part of M15 into 1.0; tier 2 items i18n-ally never had (paraglide, typesafe-i18n, ARB, XLIFF and the other XML formats) stay in M15.

## D35 - Without a config, i18n-ally settings are the defaults

- Decided: when a project has no x18n config, x18n reads its i18n-ally settings (`.vscode/settings.json`, `*.code-workspace`, the custom framework file), with the same mapping as `x18n migrate i18n-ally`, and applies them as a plugin. They work like preset defaults: detection fills what they leave out, and stale locale paths fall back to the locale guess. Patterns that the user did not write only match locale-like names.
- Considered: requiring `x18n migrate i18n-ally` first.
- Why: an i18n-ally project should work in the CLI, CI and editor the moment x18n is installed. The real-world tests (furifont, pulls.review, elk) are all i18n-ally projects; one has stale paths.

## D36 - Namespaces from folders follow the library

- Decided: `namespace.fromPath` names a namespace taken from `{namespaces}` folders. `dot` (default) gives `pages.home`, `slash` keeps `pages/home` (i18next, so `useTranslation('pages/home')` matches), `camel` gives `todosPage` for `todos-page` (Transloco scopes). Presets set it; usages are not rewritten.
- A `camel` namespace cannot give back its folder, so a new locale file copies the path of a sibling resource. A Transloco alias is a resource with a fixed `namespace`.
- Why: i18n-ally-next fixed these cases by rewriting keys in each framework; naming the resource once keeps one canonical key for usages, edits and renames.

## D37 - Stale translations compare per target message

- Decided: a target message is stale when it last changed before its source message, per key and locale. History providers report the times (D38). Review records of the source hash at each x18n write mark a target fresh while the source keeps that value, whatever the providers say (D41). Messages without history are never stale.
- Why: i18n-ally-next keeps one source snapshot per key, so one source edit marks all locales stale until someone refreshes it. Per-target times stay right when locales are updated at different times.

## D38 - History providers report times, core decides staleness

- Decided: the `histories` capability returns when each message last changed (`updatedAt`, revision, author, value). Core applies one stale rule for every provider; the first provider with an entry for a message wins. The git provider lives in `@x18n/node`, is on inside a git repo, compares parsed messages per commit (not line blame), and treats a shallow clone as no history.
- Considered: line blame of the message range; providers that return stale or fresh verdicts; only hash records written by x18n.
- Why: hash records report nothing until values are written through x18n, while git history exists on day one. Parsed messages ignore reformatting, sorting and moves that break blame. Times from any source (meta file, translation service) fit one rule.

## D39 - The editor's agent translates, not an editor LLM engine

> Amended by D46: "Translate with Agent" stays, and the editor's model can also serve as a client translator.

- Decided: "Translate with Agent" in VS Code opens the editor's chat in agent mode with the translate prompt. The agent writes results with `x18n apply` and runs `x18n check`, as the prompt says. Without a chat command, the prompt goes to the clipboard.
- Considered: an editor LLM engine like [i18n-ally-next](https://github.com/Lydanne/i18n-ally-next)'s `editor-llm`: call `vscode.lm`, parse a JSON reply, write it through a new LSP command, with a model setting and picker.
- Why: it keeps D9, as x18n calls no model, and it adds no wire contract or reply parsing. The agent already gets placeholder checks from `x18n apply` and can fix what `x18n check` reports, which a single model reply cannot.

## D40 - One devtools package, with a subpath per host

- Decided: `@x18n/devtools` ships `/vite` (a Vite plugin through `createPluginFromDevframe`, for Vite DevTools and Nuxt DevTools 4) and `/devframe` (a definition for any hub). Both load the workspace from the host's root when the host sets the devframe up, through a loader that `createX18nDevframe` in `@x18n/ui` accepts.
- Considered: a `@x18n/vite` package with only the plugin; a Nuxt module that adds the plugin.
- Why: Nuxt DevTools 4 runs on Vite DevTools, so one plugin covers both, and `vite.plugins` is one line. Hubs need only the definition. Loading in `setup` uses the host's root, so the user passes no path.

## D41 - Reviews: one file, plans write it, staleness is derived

- Decided: the review store only parses and serializes the review file (`review.file`); core reads it, keeps the threads and records, and puts every review write into the edit plan as a file change, so a suggestion applied and resolved is one plan. An approval stores the value it approved, and is stale when the message has another value; nothing writes `stale: true`. Source records are written only once the project has a review file, and only make targets fresh: a record is not a history provider, because it has no time. The last registered store is the active one.
- Considered: an async store API (`list`, `plan`) for remote backends; a `review.store` option to pick among stores; marking approvals stale in the plan that changes the value; writing records on every write.
- Why: the planner is synchronous, and one file keeps the stale-plan check of every other write. A derived stale flag also sees hand edits and pulls. Writing records unasked would add `.x18n/reviews.yml` to projects that never use reviews.

## D42 - Prompt context: descriptions as data, related locales by language

- Decided: formats return message descriptions from `parse` (`descriptions`, keyed by stored path), transforms from `describe`, and call specs name the property beside the key (`description`); core puts them on `Message` and `Usage` and the prompt shows one per item. Related locales are the fallback chain, then the same-language locales by shared subtags; at most two values per item, cut at 300 characters. `related` in prompt options (and `--related`, `--no-related`) overrides the choice.
- Considered: a format-specific description reader in core; a `prompt.relatedLocales` config key; showing every locale's value.
- Why: core stays format-neutral, and descriptions follow the same stored-path keys as ranges. Fallbacks already encode which locales are close; same-language siblings cover the rest without config. A per-run option is enough for now, and two values keep the prompt small when a project has many regional variants.

## D43 - Locale finders can give a key a file of its own

- Decided: `LocaleFinder.resolveKey({ key, locale })` returns the file of one key. Placement asks it before any other rule, so a store with one file per message gets a new file for a new message rather than a second key in another message's file. A rename moves each message to the file of the new key. A delete that empties the file of its key deletes the file; other files stay when their last key goes. `keepFilled` goes through the same placement, so its empty values get files too. `resolveNew` keeps its shape: it places files that hold many keys.
- Considered: passing the key to `resolveNew`, which runs only when no resource fits the key, and in such a store every resource fits a flat key; a placement hook on the format, which knows the file shape but not the layout of the store.
- Why: the finder already owns where files go and has to find the new file again. One optional hook leaves every other layout as it is.

## D44 - `usage.gitignore` turns off gitignore for usage scanning

- Decided: a boolean `usage.gitignore`, default `true`. With `false`, the usage file set is `usage.include` minus `usage.exclude`, whose defaults already skip `node_modules`, `.git` and build output.
- Considered: honouring `.gitignore` except under the static base of each `usage.include` glob.
- Why: a translations repository often scans a git-ignored clone of the sources it translates. One switch is visible in the config and in `x18n doctor`; a rule that depends on how a glob is written would change what existing configs scan, and is hard to predict.

## D46 - Translators as a capability; core owns the pipeline

- Decided: plugins contribute `translators`, which turn a batch into target values and nothing more. Core selects items (the translate prompt's selection), masks placeholders, batches requests, checks each result and returns a `Plan`. If a result fails validation, core sends the problems back to the same translator only if it supports `feedback` and has retries left (one by default). Otherwise core tries the next translator. Missing messages get values marked `needs-review` with provenance in the review file; existing values get review suggestions unless `overwrite`. Config refers to secrets, the host resolves them. An editor can serve its model as a client translator over the LSP ([20-translation.md](./20-translation.md)).
- Considered: keeping D9 and translating only through agents; porting i18n-ally's engines with one settings block each; one LLM-only `@x18n/mt` package outside the plugin system; a client-side `vscode.lm` engine that writes through a new command (D39).
- Also decided: provenance of machine values lives in the review file, which a run creates when missing. The LLM translator is its own package, `@x18n/translator-ai`, so `@x18n/builtins` carries no AI SDK dependency. No translation memory and no pseudo translator ship: reusing other keys' translations is wrong for short ambiguous strings, so they go to the translator as hints, and tests use fake translators.
- Why: agents need a running agent, and CI, the UI and bulk runs of DeepL-class services do not have one. The value D9 protected (context, placeholder safety, checked write-back) now sits in core, where every translator gets it, instead of in the prompt alone. A capability keeps services out of core and lets third parties add them. Id-matched replies and core-side checks remove the reply parsing and the unchecked writes that D39 rejected.

## D47 - Machine values land as `needs-review`; reviewers approve in batches

- Decided: a translation run writes missing values with `state: 'needs-review'` and provenance (D46). `project.planApprovals(query)` approves many messages in one plan: every approval stores its value, which clears the machine flag; once formats write states, it also sets `reviewed` where the format records state. A batch MUST be narrowed by a filter, a glob or the exact values the reviewer saw; it skips values that changed, fail blocking checks, are stale, or have an open change request, and says why. Batch approval is not an agent tool.
- Considered: review suggestions for every machine value; an `approve-all` without filters; letting agents approve through MCP.
- Why: suggestions leave missing messages empty until someone clicks each one, so the app ships the source text meanwhile; a marked value is useful at once and stays visibly unreviewed. Bulk approval is only safe when it approves what a person saw, so surfaces pass the values on screen. An agent approving machine output would turn review into a rubber stamp.

## D48 - The cache merges on flush and prunes per namespace

- Decided: the node host's flush merges this session's entries into the file as it is on disk, so an entry no command read survives. `CacheStore.prune(prefix)` drops a namespace a run rebuilt from scratch: a full scan prunes `scan:`, a full git walk prunes `git-history:`, and translation answers are never pruned.
- Considered: one file per namespace, as the issue suggested. That keeps `check` off the translation entries but still drops the ones a `translate --keys` or single-locale run never reads, since that run rewrites its own bucket from what it touched.
- Why: flush used to write back only the entries the command read, so any source edit made the next `x18n check` delete every cached translation and the next translate paid the provider again. Merging fixes the scoped runs too; pruning only where a run rebuilds a whole namespace keeps the file bounded.

## D49 - Keep required locales separate from discovery filters

When the last resource for a locale disappears, that locale can disappear from coverage too. Use an opt-in `x18n:required-locales` check to declare which locales a project must provide. For example, `checks: { 'x18n:required-locales': ['error', { locales: ['en', 'fr'] }] }` requires both codes and allows extra locales.

The source locale is required only when listed. One resource with the exact code in any namespace of the same project is enough. For example, if the project requires `fr-CA`, a fallback to `fr` can supply text but cannot satisfy that requirement.

The top-level `locales` option filters discovery. A shared filter can include `fr` even in a project that only ships `en`. Treating the filter as a requirement breaks that project. We also considered a top-level `requiredLocales` list. Keeping the list under `checks` lets projects choose the severity in the same place.

A discovered resource counts even if it is empty or fails to parse. Other diagnostics cover missing messages and parse errors. If `locales` or `ignoreLocales` excludes a required code, report the filter conflict. The check cannot tell whether the excluded resource exists.

The enabled check requires a nonempty `locales` array of nonempty strings. It accepts custom codes and counts each code once. Validate the entire list when the check runs so a mistake cannot block unrelated commands such as `x18n keys`. If the list is invalid, report one error and stop this check for the project.

Report one diagnostic per affected locale so readers can see and filter each result directly. A missing resource uses the configured severity. A filter conflict always produces an error because the check cannot evaluate that locale. The message names the root config or the plugin that added the code to the filter when the project did not, since `ignoreLocales` merges additively and a project cannot clear an entry. Origins are recorded per code: the last writer of the list does not speak for every entry. Continue with the rest of the list.

Declaring a required locale leaves the project's locale list and coverage unchanged. For example, if the last French resource disappears, report `fr` without adding a row with 0% coverage.

These diagnostics have no key or file location. A missing resource or filter conflict identifies the affected locale. An invalid list applies to the whole project. The CLI, UI and MCP keep their existing filters, and the CLI keeps its baseline behavior. The language server publishes only diagnostics with a file location.

## D50 - Search can match a complete message with substituted params

A developer can copy `你好世界!` from the app when the stored message is `你好{name}!`. For [#162](https://github.com/x18n-dev/x18n/issues/162), template matching is opt-in. It matches the whole query against decoded fixed text and one or more ordinary placeholders identified by the project's syntax plugins. Each placeholder consumes at least one Unicode code point and may consume spaces and line breaks. A template needs at least one non-whitespace character of fixed text, so `第{page}页` qualifies and `{count} {name}` does not. Messages that require plural branch selection, expansion of another key or an explicit formatter are outside the initial scope.

With the option enabled, search ranks whole stored values first, followed by stored-value substrings, whole template matches and fuzzy matches. A substring appears in the stored message. A template can explain the same text only if the app supplied the right parameters. Search keeps both results when they belong to different keys. Among templates, more non-whitespace code points of decoded fixed text rank higher. Search keeps the best locale per key, preferring the source locale on a tie. The `exact` option still disables fuzzy matching and can be combined with template matching.

Plugins decide whether a message uses only supported placeholders. Search skips unsupported templates but can still match their stored text. Each occurrence matches independently, including repeated names and positional placeholders. Fixed text follows the existing case-insensitive search and preserves whitespace and punctuation.

The CLI option is `--match-templates`. Core, LSP and MCP accept `matchTemplates: true`. Each result contains the stored value in its existing `value` field, so a caller can inspect the original template. The result format stays the same.

## D51 - Keep the global and file layers, and choose a block's layer from preset data

- Decided: keep `MessageLayer` as `global` and `file`. `file` is the layer of a message read by its owning source file or files, and `global` is the shared layer. A block's layer is decided per block at discovery, not per component: a normal component block (`<i18n>` or `<fluent>`) is `file`, while a global block (`<i18n global>` or all blocks under `globalSFCScope`) is `global`. The preset constructs the block judgement hook from its resolved project config and runtime project inputs (`globalSFCScope`, Nuxt `customBlocks`, Fluent root bundle locales, loader/config data); the finder passes the component scripts and block metadata (tag, attributes, locale/lang/src, index), and core carries the result. `Resource.file` stays the host source file for a single-host `file` resource and is undefined for a `global` one.
- Same-locale blocks: vue-i18n compiles multiple same-locale blocks into an ordered `__i18n` array and deep-copies them in block order, so a later block overrides a duplicate key and keeps non-overlapping keys. x18n keeps each block as its own resource identity, reports overlapping keys in the same locale as a conflict, and never silently merges them for edits; non-overlapping keys remain separate resources.
- Mixed local/global blocks: a global block is a global-layer resource, but its runtime activation can depend on the composer setup. vue-i18n's `adjustI18nResources` does not run for a component with both blocks and default local `useI18n()`, so the global block is not merged; an explicit global composer or the legacy Options API mixin runs it. The activation condition is preset data or a documented divergence, not an unconditional global merge.
- Considered: renaming the layers to `container` or `component`; keeping one layer per component; a hook that receives only scripts and block metadata without project config or root-bundle inputs.
- Why: vue-i18n and fluent-vue bind component-local messages to their host file, while a global block is merged into the shared layer and has no single host. The same-locale merge and mixed-block activation differ by runtime and scope option, so the preset must supply both the data and the conditions.

## D52 - Block insertion is a locale finder hook

- Decided: core chooses the edit target (locale, namespace, layer, resource identity and host file or block) and asks the locale finder to insert a new block or a new locale in an existing block when no resource can hold the edit. The finder or preset, constructed with its resolved project config, supplies the block tag, attributes, insertion range and format. Core MUST NOT know `<i18n>`, `</i18n>` or a fallback format id. The hook returns text edits in the same plan, so stale-plan and round-trip rules still apply.
- Considered: a format hook; a separate block-writer capability; keeping the block writer in the planner.
- Why: the finder already owns block discovery, block ranges and the host file layout. Formats own the content inside a block. Core only needs to choose the target and request the edit.

## D53 - Global resources have explicit identity, conflict and addressing rules

- Decided: a global block is a `Resource` with `layer: 'global'`, `file: undefined`, and its `path`, `block` index and `block` range pointing at the source file where it is written. A global locale file is another global resource with its own `Resource.id` and path. Message and edit identity includes the resource identity, not only `(key, layer)`: `Resource.id` is a stable id over all four identity dimensions `(path, optional block index, locale, namespace)` with unambiguous encoding, so two resources for the same `src` file with different `locale` or `namespace` attributes never collide even when their block index matches. `MessageRef`, diagnostics and edit operations carry the key, layer, the host set when file-local, and the resource id/path+block for the exact target. If the same key and locale exist in two global resources (global file vs global block, or two blocks), `x18n:key-conflict` reports the duplicate instead of silently choosing one; runtime merge order (for example vue-i18n later-block deep copy) is preset data/divergence. Writes and deletes to a duplicated key require an explicit resource id or decision; creating a new global key uses the normal placement rules, and editing an existing block edits its block range. `Resource.id`, `path`, `block`, `layer` and the message/diagnostic/edit identity stay consistent.
- Considered: keeping a bare `(key, layer)` identity; synthesizing a global resource file; silently letting last-writer-win for edits.
- Why: a global locale file and a global block can hold the same spelling and locale, and without resource identity an edit or delete has no deterministic target. Runtime merge order is not a safe edit identity.

## D54 - Shared `src` blocks attach to each referencing host, not to global

- Decided: verified behavior with source and compile/runtime checks:
  - vue-i18n read `<i18n src>` at compile time per referencing component and attached the content to that component's own block: two components referencing the same `src` file each rendered a local copy and a component without the block missed (observed Vite SSR build). nuxt-i18n uses the same unplugin source path. The same attachment applies to `<i18n global>` / `globalSFCScope`, which explicitly target global.
  - fluent-vue `<fluent src>` compiles into each referencing component's `fluent[locale]` option (verified in unplugin/fluent-vue source, not executed here). It is a component-local override, there is no global block, and the block only applies when a root bundle contains the locale.
- Therefore a `file`-layer resource may have multiple owner host files. The core API uses `Resource.file` for a single-host file resource and `Resource.hosts` (a sorted, unique `readonly string[]` of at least two paths) for a multi-host file resource. Single host: `file: host`, `hosts: undefined`. Multi-host: `file: undefined`, `hosts: [host1, host2, ...]`. Global resource: both `file` and `hosts` are undefined. Core reads the complete host set through `hosts ?? (file ? [file] : [])` for every file-layer query and edit check; `file` alone is not an ownership test for a multi-host resource. All referencing hosts read the resource as `file` layer; non-referencing files never read it; multiple hosts NEVER promote a resource to `global`. Only an explicit global block or compiler `globalSFCScope` produces a global resource. `Resource.id` includes path, block index (when present), locale and namespace (D53), so two host components compiling the same `src` file for different locales keep distinct resources. The multi-host case supersedes the old D5 rule that treated several hosts as global. A source-level/conformance fixture for shared `src` and a missing root bundle locale is a follow-up.
- Considered: keeping old D5 (multi-host becomes global); first-referencer wins; one resource per host with duplicate edits; documenting shared `src` only as a divergence.
- Why: treating shared `src` as global would let unrelated files read the key and would misreport unused messages. One file-layer resource with multiple hosts keeps one edit identity and matches each runtime's per-component attachment.

## D55 - Resolution order is preset-supplied and locale-aware

- Decided: a usage keeps its declared layer and host, and message resolution is evaluated for each project locale through an ordered resolution chain supplied by the preset. Core MUST NOT assume one universal layer-then-locale order: vue-i18n's local composer walks its local messages through the full `fallbackLocale` chain before falling back to the global composer; i18next resolves requested namespace/`fallbackNS` namespaces outer and the language fallback hierarchy inner; nuxt-i18n-micro resolves active locale route chunk, active locale index chunk, fallback locale route chunk, fallback locale index chunk; next-intl resolves a strict namespace subtree without falling back to the root namespace. Locale fallback configuration and the ordered steps are preset data. Reachability is computed per project locale; a shared message reached by a file-layer usage in any project locale is used; a file-layer usage reports missing only when no step supplies the key in that locale. `unused`/`unusedMessages` aggregate across project locales while diagnostics and edits keep resource identity `(key, file/resource, layer)`. Coverage reports per locale using the same resolution.
- Considered: one fixed layer-then-locale order in core; resolving only the source locale; duplicating usages per layer.
- Why: the survey shows different orders across runtimes; the old local-then-global-per-locale wording was wrong for vue-i18n and would misfire for namespace/route chains.

## D56 - Call binding carries layer, namespace, prefix and resource location

- Decided: the scanner or preset resolves the translate-function binding into a structured binding on the usage: layer, host file(s), namespace, key prefix and resource/block location. It resolves literal `useScope`/options, factory or hook defaults, component block presence, legacy composer mode and returned composer access. Extraction uses the full binding of the replaced call to choose the target resource/block, namespace and key prefix. `CallSpec.layer` remains the declared fallback for calls without a statically known binding. For dynamic values, only static literals contribute: an unreadable layer resolves conservatively to `global`; an unreadable namespace or key prefix contributes no invented value (preset/default namespace and no prefix); an unreadable block/resource never guesses a target. Dynamic cases are recorded as divergences where testable.
- Considered: choosing extraction target from `CallSpec.layer` alone; resolving only layer/file and dropping namespace/keyPrefix/block; guessing dynamic prefixes.
- Why: a call can target a multi-block resource or a namespaced/prefixed key, so layer alone cannot align extraction, checks and edits. Conservative dynamic rules avoid inventing targets.

## D57 - Presets own library syntax, config, derived keys and message-id rules

- Decided: core carries only runtime-neutral concepts: layers, resource identity, ordered lookup, analysis and edit target selection, plugin capabilities and diagnostics. Each preset supplies its own block syntax and insertion shape, compiler/runtime config (`globalSFCScope`, Nuxt `customBlocks`, Fluent root bundle locales, i18next backend `loadPath`, Rails locale/fallback config, i18nice `fallback`/`use_locale_dirs`/`plural_few`, nuxt-i18n-micro `translationDir`), namespace and key separator rules, namespace path semantics, flat-key rules, locale-root and path transforms, generated module layouts, project-level provider/route/scope data, and derived-key/plural/message-id rules. The survey cases include i18next context/ordinal/plural suffixes, next-international `#zero/#one/#other`, i18nice sub-keys `zero/one/few/many`, Fluent attributes/terms, gravity-ui keyset/zero/plural forms, and angular-localize custom/computed/legacy message ids. Core MUST NOT learn a library's block tag, namespace syntax, option name, derived-key convention, message-id algorithm or file format.
- Considered: core types for namespaces, SFC blocks, scope options and compiler config; one generic config parser in core; generic derived-key rules.
- Why: the same word means different things across the surveyed runtimes (namespace vs prefix vs path vs flat id vs keyset vs tree context), and derived keys and message ids are library-specific. Presets already own syntax, config and resource discovery.

## D58 - Resolve static component scope in presets and keep unprovable tree/runtime scope as divergences

- Decided: component-tree, provider/context, runtime and non-Node scope stays a documented divergence unless a preset's static project scan can prove a value. The vue-i18n preset builds a preset-level Vue component graph from SFC imports and template component usage, then resolves `useScope: 'parent'` to the nearest ancestor that statically registers a local composer, resolves mixed `__i18n`/`__i18nGlobal` activation by skipping a global block when the component's static composer setup never activates it (except in legacy mode, where the mixin merges it), and indexes legacy Options API component `i18n` option messages as local resources or global resources for a statically detected root component. Core stays library-neutral: it carries the raw layer option value on usage candidates, lets a plugin bind a usage to another file-layer host through `bindUsage`, and lets a block layer hook skip a block whose static activation is false. The graph follows SFC imports (relative paths and statically readable tsconfig/jsconfig/Vite path aliases), template component usage and statically detected global component registrations; it resolves a parent chain only where the queried chain is complete, so an unrelated unknown tag does not force a global fallback; unreadable path aliases, dynamic or unreadable global component registration, render-function/JSX component creation, dynamic components, router views/layouts, runtime composer options or composers returned from helpers, mixins, duplicate same-locale block merge order and legacy projects whose entry or root cannot be read statically stay conservative divergences for vue-i18n; fluent-vue blocks when the root bundle configuration cannot be read statically and bundle-order-dependent `getBundle` (no fluent-vue locale negotiation); next-international scoped plural `#other` fallback losing the scope prefix and fixed `#zero`; i18nice fixed plural thresholds with no CLDR/other; gravity-ui `zero` priority and missing-`other` fallback to many/few; React provider/context for react-intl, react-i18next and next-intl; runtime Angular child-service/provider changes; and nuxt-i18n-micro active route selection.
- Evidence levels remain distinct: observed facts become Node-loadable conformance cases with package versions; aliases such as `nuxt-i18n` (vue-i18n engine) and `ember-intl` (@formatjs/intl engine) currently exercise their base engine only and must state that coverage; non-Node runtimes and framework boundaries (Angular compiler/XLIFF extraction, Ember addon runtime, Nuxt routing/pages runtime, Vite/Mix plugin pipelines, Ruby, Python, Rust, PHP) stay source-level evidence or fixture tests and MUST NOT claim runtime conformance. Every known divergence links its tracking issue and MUST be removed when x18n and the runtime agree. The detailed namespace/keyset/scope/route/block case and adapter work is tracked in [#230](https://github.com/x18n-dev/x18n/issues/230) and listed in `plans/05-builtins.md`.
- Considered: modeling component trees inside core; resolving every static parent case at the cost of guessing across dynamic components, router layouts, mixins or runtime options; keeping parent scope, mixed block activation and legacy component options as permanent divergences; treating base-engine aliases as full binding coverage; leaving divergences untracked.
- Why: a preset can prove a static component tree from imports and template usage without leaking Vue concepts into core, and static claims must stay honest when the graph is incomplete. A tracked divergence turns a future runtime change or fix into a visible test result.
## D59 - Built-in capability ids use the `x18n:` prefix

Built-in capability ids of every kind carry the `x18n:` prefix (`x18n:missing-key`, `x18n:json`, `x18n:js`, `x18n:pretty`, `x18n:icu`, `x18n:yaml`). Plugin capabilities use their plugin name as the prefix, so one plugin never collides with a built-in of another kind.

- Considered: aliases for the bare ids. Rejected as capability aliases: registering them would reserve the bare ids again and defeat the prefix. For a 1.x compatibility window, config and CLI inputs map legacy bare ids to `x18n:` ids when no exact plugin id claims them, with a deprecation warning. `x18n migrate builtin-ids` rewrites JSON/YAML configs and reports TS/JS configs. The mapping is removed in 2.0.
- Why: plugin and built-in capabilities share one id space per kind. The prefix makes every built-in id reserved without a load-time rule, while the boundary mapping keeps existing configs working without re-creating the collision.
