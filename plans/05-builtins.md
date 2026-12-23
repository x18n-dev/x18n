# 05 - Built-in plugins

`@x18n/builtins` holds every built-in plugin and preset, with tree-shakable subpath exports:

```
@x18n/builtins/formats    the `formats` loader map; one module per format: formats/json, formats/yaml, ...
@x18n/builtins/finders    pattern(), sfcBlocks()
@x18n/builtins/scanners   the `scanners` loader map; scanners/js, scanners/vue, scanners/regex, scanners/regex-scopes, ...
@x18n/builtins/extractors ...
@x18n/builtins/checks     recommended() and each check
@x18n/builtins/reporters  the `reporters` loader map; reporters/pretty, reporters/json, ...
@x18n/builtins/presets    the `presets` loader map; one module per preset: presets/vue-i18n, presets/i18next, ...
```

Formats, scanners, reporters and presets are maps, so a consumer loads only what it uses. A preset is a folder: `entry.ts` (detection plus a `load`) is always loaded and `index.ts` (the preset) is imported only after detection passes. Formats and scanners are folders too: `entry.ts` holds `{ extensions, load }` and the module loads when a file of that format is first read, or a file it scans is first scanned. `regex` is always loaded. Each module exports its factory by name and as `default`. `createBuiltins()` is async because it loads the reporters, which are always on. Files in a `shared/` folder are not entries. The entry modules are bundled apart, so `index.ts` imports the maps through the package name and tsdown leaves those imports external.

`@x18n/cli` re-exports the preset factories as `@x18n/cli/presets`. Docs show preset names (`presets: ['vue-i18n']`) first, and `@x18n/builtins/presets/<name>` for the factories: `@x18n/node` aliases each of those subpaths and `@x18n/core` to its own copies, so a config needs no project install.

Tiers decide the release: tier 1 ships in 1.0 with full parity tests, tier 2 in 1.x (M15), tier 3 when someone asks.

## Formats

| Id | Extensions | Read | Write | Library | Tier |
| --- | --- | --- | --- | --- | --- |
| `x18n:json` | json | yes | in place | `jsonc-parser` to read, shared literal editor to write. An array stays an array in the tree and the file. Its items have the keys `list.0`, `list.1`. | 1 |
| `x18n:jsonc` | jsonc | yes | in place | `jsonc-parser` | 1 |
| `x18n:json5` | json5 | yes | in place | `json5` to read, shared literal editor to write | 1 |
| `x18n:yaml` | yml, yaml | yes | in place, keeps comments | `yaml` v2 Document API | 1 |
| `x18n:po` | po, pot | yes | in place | `pofile` or a small own parser | 2 |
| `x18n:properties` | properties | yes | in place | own line-based parser | 2 |
| `x18n:ftl` | ftl | yes | in place | `@fluent/syntax` | 2 |
| `x18n:arb` | arb | yes | in place (json) | json + `@@locale` and `@key` metadata | 2 |
| `js` / `ts` | js, mjs, cjs, ts, mts | static by default: `export default { ... }`, object literals, `defineX({ ... })` and loaders that only return one, bare or wrapped (`export default () => ({ ... })`, `defineI18nLocale(() => ({ ... }))`); executed with `execute: true` | in place when static; read-only when executed | `oxc-parser` to read, shared literal editor to write | 2 |
| `x18n:php` | php | static `return [ ... ]` arrays | in place | own parser, shared literal editor | 2 |
| `x18n:xliff` | xlf, xliff | yes | in place | small XML parser | 3 |
| `x18n:ini` | ini | yes | in place | own parser | 3 |
| `x18n:strings` | strings (Apple) | yes | in place | own parser | 3 |
| `x18n:android-xml` | xml (`res/values*/strings.xml`) | yes | in place | small XML parser | 3 |
| `x18n:resx` | resx | yes | in place | own parser | 2 |

`json`, `jsonc`, `json5`, `js` and `php` share one editor for nested key-value literals (`formats/shared/literal.ts`). It sets a value in its own quotes, adds a key after the last key of its parent in the file's indent and comma style, and deletes a key with its own lines, so every comment that is not on those lines stays.

By default the `js` / `ts` format never runs user code. A file that is not a static literal is reported as `X18N2004`, with a hint to use JSON or YAML or to opt in to execution.

Execution is opt-in per resource pattern (`resources: [{ pattern: 'src/locales/{locale}.ts', execute: true }]`):
- It runs in Node only, through the same loader as `x18n.config.ts` (`Host.executeModule`), and re-runs on change. A default export that is a function is a loader and is called with the locale; a file that throws is `X18N2005`.
- Executed resources are read-only, because computed values cannot be written back. A write fails with a coded error naming the resource.
- A host without `executeModule` (the browser) reads executed resources statically.

## Locale finders

| Id | What it finds |
| --- | --- |
| `x18n:pattern` | Files that match `resources[].pattern` (tokens in [03-plugins.md](./03-plugins.md)). |
| `x18n:sfc-blocks` | Vue `<i18n>` blocks (with `lang`, `locale` and `src` attributes; a `src` file is the resource, relative to the `.vue` file; a `src` outside the project or not in JSON, JSON5 or YAML is skipped) and fluent-vue `<fluent>` blocks. |
| `x18n:nls` | VS Code extension `package.nls.json` / `package.nls.{locale}.json`. |

## Scanners

| Id | Extensions | Engine |
| --- | --- | --- |
| `x18n:js` | js, jsx, mjs, cjs, ts, tsx, mts, cts | `oxc-parser` (native in Node, `@oxc-parser/wasm` in the browser), driven by call specs |
| `x18n:vue` | vue | `@vue/compiler-sfc` + `js` |
| `x18n:svelte` | svelte | `svelte/compiler` + `js` (Node only at first) |
| `x18n:astro` | astro | small template tokenizer + `js` for the frontmatter, `<script>` and `{...}` expressions |
| `x18n:html` | html, and attributes inside other templates | small HTML tokenizer |
| `x18n:regex` | any configured | RegExp, i18n-ally compatible |

Other languages (PHP, Ruby, Dart, Python, C#, Blade, ERB, Razor, Django and Jinja templates) start with `regex` scanners in their presets, with the i18n-ally patterns. AST scanners for them are tier 3.

## Presets

Detection uses the dependencies listed. "Parity" means the i18n-ally framework with the same name works with this preset, checked by the fixture tests in [15-quality.md](./15-quality.md).

| Preset | Detect | Adds | Tier |
| --- | --- | --- | --- |
| `vue-i18n` | vue-i18n, vuex-i18n, @intlify/*, petite-vue-i18n | `$t`, `t`, `tc`, `te`, `d`, `n`, `v-t`, `<i18n-t>`, `useI18n` factory, linked messages `@:key`, literal interpolation `{'@'}` and `\@`, `sfc-blocks`, static SFC component graph for parent scopes (relative and statically readable tsconfig/jsconfig/Vite path aliases, static global component registrations, per-query completeness), mixed block activation and legacy component `i18n` options | 1 |
| `nuxt-i18n` | @nuxtjs/i18n | `vue-i18n` + Nuxt `langDir` and `customBlocks.defaultSFCLang` from `nuxt.config` when static, `i18n/locales` default | 1 |
| `nuxt-i18n-micro` | nuxt-i18n-micro | `$t`, `$ts`, `$tc`, `$has`, `useI18n` / `useNuxtApp` factories, `translationDir` from `nuxt.config` (`locales` default), page files as `pages.{route}` keys that a page component's usages prefer over global keys | 2 |
| `i18next` | i18next | `t`, the selector form `t($ => $.a.b)`, namespaces `ns:key` (folder namespaces keep `/`), plural and context suffixes, `{{x}}` placeholders; reads an i18next-cli `i18next.config.*` statically (locales, output pattern, namespaces, extra calls, ignore) | 1 |
| `react-i18next` | react-i18next, next-i18next | `i18next` + `useTranslation(ns)` factory, `<Trans i18nKey>`, `<Translation>` render prop, `withTranslation(ns)` for the whole file, `keyPrefix` on all three factories | 1 |
| `next-intl` | next-intl | `useTranslations(ns)` / `getTranslations` factories, `t.rich`, `t.markup`, `t.raw`, ICU placeholders | 1 |
| `react-intl` | react-intl, @formatjs/* | `formatMessage({ id })`, `<FormattedMessage id>`, `defineMessages`, ICU | 1 |
| `svelte-i18n` | svelte-i18n, sveltekit-i18n | `$_`, `$t`, `$format`, `_`, `t`, `format` read params from `options.values`; `$t` reads a plain object when only sveltekit-i18n is installed; `$json`, `json` take a locale; the stores `_`, `t`, `format`, `json` are read with `get`; a module named `*i18n*`, `i18n/index` or `translate`/`locale` adds the names it re-exports from the library as callees | 1 |
| `vscode-extension` | vscode, @types/vscode | `nls` finder, `%key%` in `package.json`, `l10n.t` | 1 |
| `general` | always last | x18n:hard-string extraction for JS/TS/HTML, no scanners | 1 |
| `svelte-i18next` | svelte-i18next | `i18next` + `$i18n.t` store calls, Svelte templates | 2 |
| `next-international` | next-international | `useI18n`, `useScopedI18n(scope)` | 2 |
| `next-translate` | next-translate | `{locale}/{namespace}.json`, `ns:key` | 2 |
| `ngx-translate` | @ngx-translate/core | `translate` pipe, `instant`, `get`, `[translate]` | 2 |
| `transloco` | @jsverse/transloco, @ngneat/transloco | pipe, directive, `*transloco="let t; read: 'scope'"` scopes, camelCase scope folders as key prefixes | 2 |
| `lingui` | @lingui/core | `po` format, `{locale}/messages.po`, `t` macro, `<Trans>` | 2 |
| `fluent-vue` | fluent-vue | `ftl` format, `$t`, `<fluent>` blocks | 2 |
| `fluent-react` | @fluent/react | `ftl` format, `<Localized id>`, `l10n.getString`, `props.getString` from `withLocalization`, attributes through `attrs` | 2 |
| `paraglide` | @inlang/paraglide-js | `messages/{locale}.json`, `m.key()` accessor calls | 2 |
| `gravity-ui-i18n` | @gravity-ui/i18n | `i18n.i18n(keyset, key)`, `i18n.keyset(keyset)` and `i18n.bind(null, keyset)` with the keyset as key prefix, `{namespaces}/{locale}.json` keyset folders, CLDR plural objects, `{{x}}` placeholders | 2 |
| `typesafe-i18n` | typesafe-i18n | `src/i18n/{locale}/index.ts` and `{locale}/{namespace}/index.ts` through the `js` format, `LL.a.b()` and `$LL.a.b()` accessor calls (regex), `{name:type\|formatter}` placeholders | 2 |
| `laravel` | composer: laravel/framework | `php` format, `lang/{locale}/{namespace}.php`, `__()`, `trans()`, `@lang` | 2 |
| `laravel-vue-i18n` | laravel-vue-i18n | `laravel` resources and keys, `trans()`, `wTrans()`, `transChoice()`, `$t()`, `$tChoice()`; `keygen: 'source'`, ignores the `php_{locale}` files of the Vite plugin; listed before the exclusive `laravel` so both apply | 2 |
| `ruby-rails` | Gemfile: rails | `yaml` with top-level locale transform, `t('.lazy')` from view path | 2 |
| `flutter` | pubspec: flutter_localizations, intl, flutter_i18n | `arb` format, `AppLocalizations.of(context).key` | 2 |
| `easy-localization` | pubspec: easy_localization | `assets/translations/{locale}`, `'key'.tr()`, `tr`, `plural`, `context.tr`, nested plural and gender keys, `{}` placeholders | 2 |
| `flutter-translate` | pubspec: flutter_translate | `assets/i18n/{locale}`, `translate`, `translatePlural`, nested plural keys | 2 |
| `python-gettext` | pyproject / requirements: django, flask-babel | `po` format, `locale/{locale}/LC_MESSAGES/*.po`, `_()`, `gettext()`, `ngettext()`, Django `{% translate %}`, source-message keys | 2 |
| `i18nice` | pyproject / requirements: i18nice, python-i18n | `{namespaces}.{locale}.yml` with top-level locale transform, `i18n.t()`, `%{name}` | 2 |
| `cargo-i18n` | Cargo.toml: i18n-embed-fl, i18n-embed | `ftl`, `fallback_language` and `assets_dir` from `i18n.toml`, `{assets_dir}/{locale}/*.ftl`, `fl!` macro | 2 |
| `dotnet-resx` | a `*.csproj`, `*.vbproj` or `*.fsproj` and a `*.resx` | `resx` format, `Name.resx` (source) and `Name.{locale}.resx`, `Localizer["key"]`, `GetString("key")`, `Resources.Key` | 2 |
| `chrome-extension` | manifest.json with `default_locale` | `_locales/{locale}/messages.json`, `.message` transform, `chrome.i18n.getMessage` | 2 |
| `angular` | @angular/localize | `xliff`, `$localize` | 3 |
| `ember-intl` | ember-intl | `t` helper | 3 |
| `polyglot`, `globalize`, `i18n-tag`, `ui5`, `php-gettext`, `php-joomla`, `jekyll`, `ruby-i18n-js` | as in i18n-ally | port of the i18n-ally definition | 3 |

### Runtime conformance

The conformance suite in `test/conformance/` checks a preset's message and lookup behavior against the real runtime package. The adapters are the manifest of covered runtimes and tested baseline majors. Each case stores a normative expected result, and the suite asserts both layers independently: x18n equals the expected result and x18n equals the runtime observation. Fixture resources may be async loaders, and adapters may load locales through the runtime's async API; the suite waits for loaders, async creation and runtime `ready` before comparing steady-state results. Baseline versions are pinned exactly in the `runtime` catalog. The suite does not run a cross-runtime feature matrix; runtime version differences are covered separately for behavior that changes between versions in `test/conformance/cases/versions.test.ts` (i18next 27 vs 26 and vue-i18n 11 vs 10), tracked in [#230](https://github.com/x18n-dev/x18n/issues/230). Failures print the layer classification and resolved runtime version.

| Preset | Runtime package | Baseline major | Coverage |
| --- | --- | --- | --- |
| `vue-i18n` | `vue-i18n` (parser from `@intlify/message-compiler`) | 11 | Real vue-i18n runtime, including component scope cases, static parent scopes, mixed block activation and legacy component options |
| `nuxt-i18n` | `vue-i18n` | 11 | Alias: vue-i18n engine only; Nuxt config including `customBlocks.defaultSFCLang` and SFC block behavior are fixture coverage; routing and pages runtime are not executed |
| `i18next` | `i18next` | 27 | Real i18next engine; namespace, fallbackNS and keyPrefix cases |
| `react-i18next` | `react-i18next` (engine from `i18next`) | 18 | Real `I18nextProvider`, `useTranslation`, `Trans` and nested `defaultNS` |
| `svelte-i18next` | `svelte-i18next` (engine from `i18next`) | 2 | Real `createI18nStore` Svelte store updates on language change |
| `angular-i18next` | `angular-i18next` (engine from `i18next`) | 22 | Real `I18NextService` and `I18NextPipe`; namespace/scope prefixes and language changes |
| `next-intl` | `next-intl` (core from `use-intl`) | 4 | Real use-intl core; namespace strictness cases; `NextIntlClientProvider`, nested provider locale and routing middleware |
| `react-intl` | `react-intl` (engine from `@formatjs/intl`) | 13 | Real ICU engine; `IntlProvider`, `useIntl`, `FormattedMessage` and nested provider context |
| `ember-intl` | `@formatjs/intl` | 6 | Alias: shared ICU engine only; Ember bindings and providers are not covered |
| `adonisjs` | `@adonisjs/i18n` | 3 | Real `I18nManager`/`I18n`; ICU formatter, fallback locales and locale negotiation |
| `svelte-i18n` | `svelte-i18n` (parser from `intl-messageformat` 10) | 4 | Real runtime, async locale loaders, fallback and fresh-module isolation |
| `lingui` | `@lingui/core` (parser from `@messageformat/parser`) | 6 | Real runtime message engine; no namespace/scope layer |
| `fluent-vue` | `fluent-vue` (bundles from `@fluent/bundle`) | 3 | Real `createFluentVue` runtime; root messages, component block merging, shared `src` blocks, root-bundle locale matching and message attributes |
| `fluent-react` | `@fluent/react` (bundles from `@fluent/bundle`) | 0 | Real `ReactLocalization` runtime; `LocalizationProvider`, `useLocalization`, `Localized` and message attributes |
| `polyglot` | `node-polyglot` | 2 | Real runtime engine |
| `gravity-ui-i18n` | `@gravity-ui/i18n` | 1 | Real engine message syntax; keyset nesting, zero and missing-other fallback cases |
| `vscode-extension` | `@vscode/l10n` | 0 | Real bundle formatting; configured-bundle/process scope only |
| `nuxt-i18n-micro` | `@i18n-micro/core` | 2 | Real storage engine with locale fallback and route/index chunks |
| `next-international` | `next-international` | 1 | Real flat locale runtime; scope, plural and fallback cases; React provider and middleware request locale |
| `typesafe-i18n` | `typesafe-i18n` | 5 | Real runtime; namespace paths, typed placeholders, plural forms, generated module layout, missing locale fallback and async loading |
| `laravel-vue-i18n` | `laravel-vue-i18n` | 2 | Real runtime engine; slash/dot keys, colon placeholders, fallback maps, `transChoice`, reactive `wTrans`/`wTransChoice` and Vite plugin PHP compilation; Mix plugin uses the same loader/generate path and is not executed |
| `angular-localize` | `@angular/localize` | 22 | Real `$localize` message table, computed ids, custom/legacy message metadata and legacy id fallback; Angular template compiler and XLIFF extraction are not covered |

Alias rows share their base engine's adapter. They cover message syntax, lookup, fallback and plural rules only, not the framework binding (provider, context, template, routing or file layer) that the preset detects. Real-binding coverage requires dedicated cases and is listed in the Coverage column.

Presets without an adapter rely on hand-written fixture tests. The remaining presets need a runtime this Node package cannot load (Angular template compiler, browser or extension host, PHP, Ruby, Python, Flutter/Dart, .NET/Android, Rust) or compile messages ahead of time (`paraglide`, `lit-localize`). They stay source-level or fixture evidence until a suitable runtime adapter exists and MUST NOT be described as runtime conformance. The `angular-localize` adapter covers the `$localize` message table only; template compilation and XLIFF extraction stay fixture tests. The `ember-intl` Ember addon binding, Nuxt routing/pages runtime and `laravel-vue-i18n` Mix build plugin are not executed by Node conformance; they stay source/fixture evidence boundaries. A difference from the runtime is either an x18n bug or an intentional approximation listed with a reason, expected-matching side and issue in `test/conformance/support/divergences.ts`, which the suite asserts still differs. See [`plans/22-runtime-scopes.md`](./22-runtime-scopes.md) for the survey, [#230](https://github.com/x18n-dev/x18n/issues/230) for remaining conformance coverage and runtime version differences, and [15-quality.md](./15-quality.md#tests) and issue #201.

## Checks

The [CLI](./06-cli.md) and [language server](./07-lsp.md) use the same checks. The language server publishes only diagnostics with a file location.

| Id | `recommended` | Reports |
| --- | --- | --- |
| `x18n:missing-key` | error | Invalid key: a usage whose key is not defined in the source locale. |
| `x18n:invalid-syntax` | error | Message syntax errors (ICU, vue-i18n linked messages, i18next nesting). |
| `x18n:placeholder-mismatch` | error | Target value placeholders differ from the source value. |
| `x18n:param-mismatch` | warning | A translate call whose params (`t('greet', { name })`) differ from the placeholders of the source message. Skips calls whose params are not a plain object literal. |
| `x18n:key-conflict` | error | A key is both a leaf and a parent (`a` and `a.b`), or is duplicated across files of the same locale and namespace. |
| `x18n:stale-translation` | warning | A target message that last changed before its source message, by the history providers ([19-history.md](./19-history.md)). |
| `x18n:missing-translation` | warning | Untranslated: a source-locale key that target locales lack. One diagnostic per key, at the source entry, listing the missing locales. |
| `x18n:empty-translation` | warning | Untranslated: an empty string value. |
| `x18n:redundant-translation` | warning | A message in a locale with a fallback (`localeFallbacks`) that equals the message it falls back to. The fix deletes it. |
| `x18n:unused-key` | warning | A key with no usage, after `keysInUse`, derived keys and dynamic prefixes. Skipped when the project has no scanners. |
| `x18n:locale-code-conflict` | warning | Two locale codes that differ only in spelling (`zh_CN` and `zh-CN`). |
| `x18n:required-locales` | off | A required locale has no resource in the project, or a discovery filter excludes it. See [D49](./decisions.md#d49---keep-required-locales-separate-from-discovery-filters). |
| `x18n:dynamic-key` | off | A fully dynamic key (`t(key)`) that no check can follow. Off: a dynamic key is a legitimate pattern, and nothing in the message files fixes it. |
| `x18n:identical-to-source` | info | Target equals source (often untranslated copy). Skips locales of the source language, values without letters once placeholders and tags are removed, URLs, e-mail addresses, short all-caps words and `doNotTranslate` glossary terms. Info, not warning: cognates ("Plugins" in German) still match, and `strict` must not fail on them. |
| `x18n:key-style` | off | Key does not match a naming rule (options: `case`, `pattern`). Off: without options it has no rule, and the array form that sets them also sets the severity. |
| `x18n:hard-string` | off | Detected hard-coded string; on with `extract.autoDetect` ([11-extraction.md](./11-extraction.md)). |
| `x18n:glossary` | warning | A glossary term is translated differently from the glossary. Reports nothing without `translations` or `doNotTranslate` entries. |
| `x18n:typegen-stale` | error (1.x) | The generated `x18n.d.ts` is out of date ([18-typegen.md](./18-typegen.md)). |
| `x18n:review-changes-requested` | info | An open "request change" review ([12-reviews.md](./12-reviews.md)). |

`strict` (config `strict: true` or `x18n check --strict`) turns every warning into an error.

## Reporters

| Id | Output | Use |
| --- | --- | --- |
| `x18n:pretty` | `path:line:col`, then a severity badge with the message and check id, and a code frame with one line of context each side, then a `✖ N errors  ⚠ N warnings  N files` summary ("Found no errors." when clean) | Humans |
| `x18n:json` | The versioned JSON contract of [06-cli.md](./06-cli.md) | Tools, agents |
| `x18n:markdown` | Summary and tables | PR comments, agent context |
| `x18n:github` | `::error file=...` workflow commands | GitHub Actions annotations |
| `x18n:sarif` | SARIF 2.1.0 | Code scanning |
