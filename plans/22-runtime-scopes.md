# 22 - Runtime scopes and blocks

**Status**: settled. All four survey phases are complete, decisions D51-D58 are decided in [decisions.md](./decisions.md), and the core and preset API changes landed through the PRs listed under [implementation history](#implementation-history). The survey was tracked in [#203](https://github.com/x18n-dev/x18n/issues/203) (closed). Remaining follow-ups are listed under [follow-ups](#follow-ups).

## Context

[21-local-messages.md](./21-local-messages.md) introduced two message layers, `global` and `file`, and the lookup order of a file layer call: its own file first, then the global layer. PR #196 landed that model using `vue-i18n` as the first runtime with component-local messages.

That first implementation was provisional and showed Vue-shaped assumptions where the API should be runtime-neutral:

- `packages/core/src/project/planner.ts` wrote `<i18n locale="...">...</i18n>` itself, hardcoded the `</i18n>` closing length, and fell back to the `'json'` format id. `core` must not know a library's block tag or a format id.
- `packages/builtins/src/finders/sfc-blocks.ts` computed one layer per component. It could not represent a component that holds both a local block and a global block, and it ignored `<i18n global>` and `globalSFCScope`.
- `packages/builtins/src/presets/vue-i18n/index.ts` always returned `'file'` from its block layer callback, including cases where vue-i18n's real composer selection decided otherwise.
- The `src` block ownership rule in the plan and the code differed. A `src` file was meant to be a file layer only for one component that uses a local composer. The code only saw the component layer, which was always `file`.
- Usage and unused attribution assumed the layer of a call is enough to know which message it reads. A component-local call could read its block in one locale and fall back to the global message in another locale, so reachability could depend on locale.
- Extraction chose the target layer from a call spec's declared default, not from the layer of the actual call binding. Composition API local `t` could therefore be extracted into the global layer.

These were signs that the core API had grown from one runtime's cases. The survey separated concepts that belong in core, values a preset supplies, and behavior that belongs in a built-in plugin.

## Goal

Survey mainstream i18n runtimes and record their message scope and message container behavior. Use the survey to decide what API `@x18n/core` should expose, what presets supply as data or hooks, and what stays inside a built-in finder, scanner, format or check.

The survey is an input to the API design. It does not promise support for every runtime feature.

## Non-goals

- No implementation of runtime support in this document.
- No assumption that every library has SFC blocks, a global attribute, namespaces or component scopes.
- No core type for a single library's syntax. A feature moves into core only when it is a general concept or an invariant several independent runtime families need.
- No evaluation of runtime values. A scope that depends on runtime control flow or on a component tree may stay a documented conservative approximation.

## Survey method

For each runtime, read its documentation and source, record the exact version, and run a small fixture where possible. A runtime fact is recorded with one of these evidence levels:

1. Stated in documentation or source.
2. Observed by executing the runtime, and a candidate for the runtime conformance suite.
3. Inferred from a preset or issue but not yet verified. Mark it as unverified and do not design an API on it alone.

Each finding should become one of:

- **Core rule**: an invariant that does not depend on a library, for example message identity, layer lookup order or edit target selection.
- **Core capability with preset data**: an interface plus values a preset provides, for example `MessageLayer`, `Resource.file`, `CallSpec.layer`, placeholder syntax and message syntax.
- **Built-in plugin behavior**: parsing or editing one syntax, for example the Vue SFC finder, a scanner or a block writer.
- **Documented divergence**: static analysis cannot determine the runtime behavior, or intentionally gives a different answer with a reason.

## What to survey

### 1. Message containers

Where can a runtime hold messages?

- Standalone locale files, namespaces and folders.
- SFC custom blocks, for example `<i18n>` and `<fluent>`.
- Inline objects passed to a runtime constructor or composable.
- Module exports, generated registers, bundles and compiled artifacts.
- Multiple containers in one file or component.

### 2. Scope types

What kinds of scope exist?

- Shared or global messages.
- Namespaces and namespace fallback.
- Component-local messages.
- Page or route scope.
- Parent or ancestor composer messages.
- Isolated composer instances.
- Default context, plural and formatter scopes that are orthogonal to message ownership.

### 3. Scope selection and defaults

What decides which scope or layer a call reads?

- The default when no scope option is passed.
- A literal option or argument on a factory or call.
- A component option, script convention or compiler plugin option.
- Directory or file layout.
- A runtime value, control flow or component tree that static analysis cannot read.

Record whether one file can contain calls that read different layers, and whether one call can resolve to different layers per locale.

### 4. Block and container syntax

For every non-file container record:

- Tag or export name. It is the preset's syntax, never a core constant.
- Attributes that select locale, format, language, target layer or source path, for example `locale`, `lang`, `src`, `global`.
- Whether one component can have several blocks, mixed layers, mixed formats or duplicate locales.
- Which composer or layer receives each block, and what happens to a block that no composer registers.
- How a new locale or new block gets inserted into the existing file.

### 5. Lookup and fallback

Record the runtime order for:

- File or component messages against shared messages.
- Per-locale partial coverage in a block, where the block holds a key in one locale and the shared layer holds it in another.
- Locale fallback and namespace fallback.
- Missing messages, empty messages and duplicate keys across containers.

### 6. Identity, conflicts and ownership

- When the same spelling in two containers is one message or two separate messages.
- Which container owns a shared `src` file referenced by more than one component.
- How duplicate keys inside one component or one block are handled.
- Which key, file or block identity a diagnostic, query, review and edit should use.

### 7. Read and write surfaces

For each runtime, what should x18n do when:

- A key is queried or diagnosed in a layer.
- A new key or locale is written, including block insertion.
- A key is renamed or deleted across layers.
- An extracted key is written into the layer of the call that replaces it.
- A call uses a dynamic scope or a scope that cannot be read statically.

### 8. Static readability

For each behavior, decide whether x18n can know it statically:

- Readable from literal code and file syntax.
- Readable only with project config or a compiler plugin option.
- Requires the component tree or runtime state.
- Unknowable, so x18n must stay conservative or record a divergence.

## Runtimes to cover

Start with the runtimes that have component or container scopes and the ones already in the runtime conformance suite. Then cover other built-in presets by scope mechanism rather than one preset at a time.

| Group | Runtimes |
| --- | --- |
| SFC and component-local blocks | `vue-i18n` (including `nuxt-i18n`), `fluent-vue`, `fluent-react` |
| Namespace and factory scope | `i18next`, `react-i18next`, `next-intl`, `next-international`, `nuxt-i18n-micro`, `react-intl` |
| Framework or namespace containers | `laravel-vue-i18n`, `transloco`, `ngx-translate`, `angular-i18next`, `angular-localize`, `typesafe-i18n` |
| File or module registries | `i18next` `src`/module loading, `rust`/`cargo-i18n`, `i18nice`, `ruby-rails`, `polyglot`, `svelte-i18n` |

The list can grow. A runtime without any scoped message ownership only needs the carrier and fallback rows that differ from the common case.

## Output format

One table per runtime or runtime family, with evidence and the API consequence.

| Field | What to record |
| --- | --- |
| Runtime and version | Package and tested version |
| Containers | Files, SFC blocks, inline objects, modules, generated resources |
| Scope types | Global, namespace, component, page, parent, isolated |
| Default scope | Behavior when the option or call omits scope |
| Selection | Literal option, factory, component option, layout, runtime |
| Block syntax | Tag, attributes, multiple blocks, mixed layers |
| Lookup order | Local/global, partial locale fallback, locale/namespace fallback |
| Ownership | Single host, multiple hosts, `src`, duplicates |
| Static readability | Static, config-dependent, tree-dependent, unknown |
| Write behavior | New key, new locale, block insertion, rename, delete |
| API consequence | Core rule, preset data, built-in plugin hook or divergence |
| Evidence | Docs, source link, fixture or conformance case |

## Settled questions

All eight decisions are settled in [decisions.md](./decisions.md):

- Layer naming and block selection: D51.
- Block insertion hook: D52.
- Global layer blocks and their addressing: D53.
- `src` ownership: D54.
- Locale-dependent reachability: D55.
- Extraction and call binding: D56.
- Core versus preset responsibilities: D57.
- Documented divergences and conformance gates: D58.

## Relation to conformance and follow-ups

- [decisions.md](./decisions.md) records the settled rules D51-D58.
- [21-local-messages.md](./21-local-messages.md) keeps the layer model and the current stages.
- The runtime conformance suite ([#201](https://github.com/x18n-dev/x18n/issues/201)) compares x18n's static claims with real runtime behavior. Observed runtime facts become Node conformance cases with the resolved package version where the runtime can be loaded; remaining framework bindings, missing cases and runtime version differences are tracked in [#230](https://github.com/x18n-dev/x18n/issues/230).
- Known divergences are listed in `test/conformance/support/divergences.ts`, each with its expected-matching side and tracking issue.

## Phase 1 results: component-local runtimes

Surveyed on 2026-12-16. `vue-i18n` behavior marked "observed" was executed with Vue 3.5.44 and vue-i18n 11.5.2 and `@intlify/unplugin-vue-i18n` 11.2.9; the other rows are from package source and documentation (evidence level 1). vue-i18n conformance cases live in `test/conformance/scope.test.ts`, `test/conformance/cases/vue-i18n.test.ts`, `test/conformance/cases/vue-i18n-component-scope.test.ts`, `test/conformance/cases/vue-i18n-fallback.test.ts`, `test/conformance/cases/multi-file.test.ts` and `test/conformance/cases/multi-file-ownership.test.ts`. Remaining gaps are tracked in [#230](https://github.com/x18n-dev/x18n/issues/230).

### vue-i18n 11.5.2

Compiler: `@intlify/unplugin-vue-i18n` 11.2.9.

| Field | Finding |
| --- | --- |
| Containers | Locale files; SFC `<i18n locale="...">` or a locale map block; inline `useI18n({ messages })` or component `i18n` option; `<i18n global>` / `__i18nGlobal`. |
| Scope types | Global composer, local component composer, parent ancestor composer, isolated composer. |
| Default scope | `useI18n()` with an `__i18n` block is `local`; without a block it is `global`. A non-empty options object without `useScope` is `local`; an empty options object behaves like no arguments. `createI18n()` without options defaults to legacy mode; current conformance scope cases all pass `legacy: false`. |
| Selection | Literal `useScope` (`local`, `global`, `parent`, `isolated`); presence of the component block (`__i18n`); `__i18nGlobal` merges global resources only when a global composer setup runs (`adjustI18nResources`). With both blocks and default local `useI18n()`, `adjustI18nResources` does not run and the global block is not merged (observed SSR reader sees missing); an explicit global composer or legacy Options API mixin does run it. `parent` reads the component tree. |
| Block syntax | `<i18n locale="...">`, `<i18n lang="...">`, `<i18n src="...">`, a top-level locale map, and `<i18n global>`. The compiler option `globalSFCScope: true` turns every SFC block into global scope. A component can hold several blocks and mix local and global blocks. Same-locale blocks compile into an `__i18n` array and are deep-copied in block order at runtime: a later block overrides a duplicate key and keeps non-overlapping keys (observed `A1+B1` then `A2+C2` yields `A2,B1,C2`). `<i18n src>` content is read at compile time by each referencing component and attached to that component's own block; two components sharing a `src` file each get a local copy, and an unreferencing component does not see it (observed Vite SSR build). |
| Lookup order | A local composer walks its local messages through the full `fallbackLocale` chain before falling back to the root global composer. Observed: a local block with only `de`, `fallbackLocale: ['de']`, and global messages in `en` returns `Local DE` for locale `en`. A global composer never sees a local block. A `parent` call reads the nearest ancestor composer, or the global composer when no ancestor has one. An `isolated` composer ignores the component block and falls back to the global root for missing keys. |
| Ownership | An inline block belongs to its component unless it is `<i18n global>` / `globalSFCScope`, which belong to the global layer. A `<i18n src>` file is attached to each referencing component's local block (each host is an owner); it is not promoted to global by multiple hosts. |
| Static readability | Block attributes, literal `useScope`, `globalSFCScope` config, SFC imports (including statically readable tsconfig/jsconfig/Vite path aliases), template component usage and statically detected `app.component` registrations are readable, so the preset resolves static `parent` chains per queried chain, mixed global-block activation and legacy component `i18n` options when that chain is complete and the legacy entry and root are readable from static entry files. Unrelated unknown tags do not force a global fallback. Dynamic components, dynamic or unreadable global component registration, router views, mixins, composers returned from helpers or selected dynamically, unreadable path aliases and duplicate same-locale merge order stay conservative divergences. |
| Write behavior | Add a locale to the owning block, insert a new `<i18n locale="...">` block, or write the global composer/global block. A global block writes in the global layer; a local block edits stay in the component. Core must ask the finder or preset for block insertion. |
| API consequence | Core needs a per-block layer, a global-layer block resource, a multi-host file resource for shared `src`, locale-aware reachability, a block insertion hook, a preset config input for `globalSFCScope`, a raw layer-option value on usage candidates, a generic usage binding hook to target another file layer, and a block layer hook result that can skip an inactive block. The preset owns the SFC component graph and legacy option finder; unprovable tree cases stay divergences. |
| Evidence | `vue-i18n` 11.5.2 `dist/vue-i18n.mjs` (`getScope`, `useI18n`, `createComposer`, `getLocaleMessages`, `adjustI18nResources`); `@intlify/unplugin-vue-i18n` 11.2.9 `lib/index.mjs` (`block.src` read at line 636, `globalSFCScope`); observed SSR cases in `test/conformance/scope.test.ts` and `test/conformance/cases/vue-i18n-component-scope.test.ts` plus local SSR probes for fallback, mixed blocks, duplicate blocks, legacy and `src`. |

Observed vue-i18n 11.5.2 behavior and its conformance coverage:

- A local block with only `de` and `fallbackLocale: ['de']` resolves `en` through the local fallback chain to `Local DE`. Covered by `scope-locale-fallback-order`; per-locale reachability of the shared layer is covered by `scope-partial-locale-global-reachable`.
- A component with both `__i18n` and `__i18nGlobal` and default local `useI18n()` does not merge the global block; another component reads missing. Global scope or the legacy mixin does merge it. Covered by `scope-vue-i18n-mixed-global-block-default` and `scope-vue-i18n-mixed-global-block-global`.
- Same-locale blocks deep-copy in order with later-key override and non-overlap preservation. Covered as the known divergence `scope-same-locale-block-merge`.
- `createI18n()` defaults to legacy mode; Options API `$t` reads component `i18n` option and `__i18n` blocks. Covered by `scope-vue-i18n-legacy-options-block`, `scope-vue-i18n-legacy-component-option` and `scope-vue-i18n-legacy-root-option`; legacy root block merge is covered by the builtins fixture test.
- Static `parent` scope reads the nearest ancestor local composer when SFC imports, template usage and static global component registrations form a complete chain. Covered by `scope-parent-reads-ancestor`, `scope-vue-i18n-parent-nearest-local`, `scope-vue-i18n-parent-alias-import`, `scope-vue-i18n-parent-skips-global-ancestor`, `scope-vue-i18n-parent-local-composer-without-block`, `scope-vue-i18n-parent-global-component`, `scope-vue-i18n-parent-unrelated-unknown-tag` and `scope-vue-i18n-parent-no-ancestor-global`. Dynamic components, router views, runtime composer options and mixins stay known divergences.
- `<i18n src>` compiles into each referencing component's local block; multiple hosts each get a local copy and unreferencing components do not see it. Covered by `scope-vue-i18n-shared-src-first-host`, `scope-vue-i18n-shared-src-second-host`, `scope-vue-i18n-shared-src-non-host` and the global `src` case `scope-vue-i18n-shared-global-src-other-file`.
- Remaining vue-i18n divergences are listed in `test/conformance/support/divergences.ts`; a global block is now a global resource only when its component's static composer setup activates it or the legacy mixin runs.

### nuxt-i18n (@nuxtjs/i18n 10.8.0)

| Field | Finding |
| --- | --- |
| Containers | Nuxt i18n locale files (`langDir` / layers) plus the same SFC `<i18n>` blocks through the bundled `@intlify/unplugin-vue-i18n`; `customBlocks.defaultSFCLang` defaults to `json` and `customBlocks.globalSFCScope` defaults to `false`. |
| Scope types | Same message scopes as vue-i18n. Locale routing and page locale are separate from message ownership. |
| Default scope | Its `useI18n()` wrapper calls vue-i18n `_useI18n(options)` unchanged, so the block/options defaults are the same as vue-i18n. |
| Selection | vue-i18n `useScope`; `i18n.customBlocks.globalSFCScope` in `nuxt.config` applies to all SFC blocks at build time. Routing and `strategy` select the request locale, not a message layer. |
| Block syntax | Same `<i18n>` / `<i18n global>` forms and the same compiler options as vue-i18n, including same-locale block merge order and compile-time `src` attachment per referencing component. |
| Lookup order | vue-i18n composer lookup with Nuxt locale detection and fallback configuration, including the local-composer locale fallback chain before the global composer. |
| Ownership | Same as vue-i18n; Nuxt layers contribute global locale files. A shared `<i18n src>` file is attached to each referencing component's local block, not promoted to global by multiple hosts. |
| Static readability | `globalSFCScope`, `useScope`, block attributes, Nuxt config, SFC imports and template component usage are readable through the shared vue-i18n preset; static parent chains and mixed block activation resolve when the graph is complete, while runtime routing or request locale does not decide the message layer. |
| Write behavior | Same as vue-i18n, with Nuxt locale files and layers as additional global targets. |
| API consequence | The preset reads `globalSFCScope`, `langDir` and `customBlocks.defaultSFCLang` from Nuxt config. Nuxt routing and page locale stay preset or framework concerns, not core message-layer concepts; remaining Nuxt runtime coverage is tracked in [#230](https://github.com/x18n-dev/x18n/issues/230). |
| Evidence | `@nuxtjs/i18n` 10.8.0 `dist/module.mjs` (custom block defaults and unplugin options), `dist/runtime/composables/index.js` (`useI18n` delegates to vue-i18n), bundled unplugin source; fixture coverage in `packages/builtins/test/presets.test.ts`. |

### fluent-vue 3.8.3

Compiler: `unplugin-fluent-vue` 1.4.1.

| Field | Finding |
| --- | --- |
| Containers | External `.ftl` bundles passed to `createFluentVue({ bundles })`; Vue SFC `<fluent locale="...">` blocks; component option `fluent` keyed by locale. The external plugin emits `<fluent locale="..." src="...">` for per-component `.ftl` files. |
| Scope types | Global root bundles and component-local overrides. No `parent` or `isolated` selection on calls. |
| Default scope | A component without its own block reads the root bundles. A component with a block or `fluent` option merges its own locale resources only into root bundles whose `locales` include the block locale; if no root bundle has that locale, the component block has no effect. |
| Selection | Component option / `<fluent>` block. There is no per-call scope option; `useFluent()`, `$t`, `$ta` and `format` use the component context from `getContext`. |
| Block syntax | `<fluent locale="en">...ftl...</fluent>`; the block type is configurable in unplugin. The transformer requires a `locale` attribute and assigns `target.fluent[locale] = source`, so one component's same-locale block is overwritten by the last one. No `global` attribute. A `<fluent src>` block is transformed per referencing component into that component's `fluent[locale]` option. |
| Lookup order | `TranslationContext.getBundle(key)` calls `@fluent/sequence` `mapBundleSync(this.bundles.value, key)` and returns the first bundle in the caller-provided ordered iterable that contains the id; fluent-vue does no locale negotiation itself. A component context inherits matching root bundles and adds component resources with `allowOverrides: true`, preserving inherited terms/messages; missing keys fall through the bundle list. |
| Ownership | The block belongs to its component. A shared `<fluent src>` file is attached per referencing host as a component-local override; there is no global block or automatic global ownership. |
| Static readability | Block syntax, locale attributes, component options and root bundle config are readable. Block activation depends on the root bundle locales; call scope is always the component context. |
| Write behavior | Add or edit keys in the component's `<fluent locale>` block or external `.ftl`; adding a locale inserts another `<fluent locale>` block. Core must not hardcode the tag or block shape. |
| API consequence | Supports the same per-block/file layer concept as vue-i18n without a scope option. The `<fluent>` finder and block insertion hook live in `sfc-blocks.ts`; [#260](https://github.com/x18n-dev/x18n/pull/260) reads `createFluentVue({ bundles })` root bundle locales statically, and the real `createFluentVue` runtime covers root messages, component block merging, shared `src` blocks and root-bundle locale matching; no parent/isolated/global block. |
| Evidence | `fluent-vue` 3.8.3 `dist/composition-Bs3KqBtF.mjs` (`useFluent`, `getContext`, `getMergedContext`, `getBundle` via `mapBundleSync`); `@fluent/sequence` `mapBundleSync`; `unplugin-fluent-vue` 1.4.1 `dist/chunk-AKSUMOCZ.js` (block and external transform); package README. Conformance cases compare x18n with the real fluent-vue 3.8.3 runtime through `createFluentVue` and `mergedWith` in `test/conformance/cases/fluent-vue.test.ts` and `test/conformance/fluent-scope.test.ts`. |

### fluent-react (@fluent/react 0.15.2)

The preset detects `@fluent/react`, not the old `fluent-react` 0.9.0 package.

| Field | Finding |
| --- | --- |
| Containers | External `.ftl` files loaded into `FluentBundle` instances wrapped in a `ReactLocalization` instance and passed to `LocalizationProvider` through its `l10n` prop; no SFC blocks or inline component message containers. |
| Scope types | Provider/context subtree scope and a fallback bundle chain; no component-local, parent or isolated message scope. |
| Default scope | The nearest ancestor `LocalizationProvider` context. `Localized`, `withLocalization`, `getString`, `getElement` read the provider's `ReactLocalization`; `useLocalization()` returns `{ l10n }`. Missing provider throws. |
| Selection | React context tree and the runtime `l10n` prop (`ReactLocalization`); nested providers can override a subtree. There is no literal call option to select a layer. |
| Block syntax | None. Messages live in external bundle resources. |
| Lookup order | `ReactLocalization.getBundle(id)` calls `@fluent/sequence` `mapBundleSync(bundles, id)`, selecting the first bundle in the iterable that has the message id. `getString` returns the fallback or id and reports an error when missing; `getElement` uses message attributes for the wrapped element. |
| Ownership | The provider owns the context. The same key in two provider subtrees is runtime context state, not a static per-file resource. |
| Static readability | Provider subtree scope is tree-dependent and not readable from the call site. x18n can read the `.ftl` resources but not which provider or bundle order a call reads. |
| Write behavior | Writes go to `.ftl` files; there is no block insertion or component resource target. |
| API consequence | Do not infer a component-local message layer from fluent-react. Provider/context scope is a documented divergence unless a future preset exposes a static scope hook; the conformance adapter exercises the real `ReactLocalization`, `LocalizationProvider`, `useLocalization` and `Localized` rendering. |
| Evidence | `@fluent/react` 0.15.2 `esm/provider.js`, `esm/use_localization.js`, `esm/localization.js`, `esm/localized.js`, `esm/with_localization.js`, `esm/index.js`; package README. Conformance cases compare x18n with the real runtime in `test/conformance/additional-runtimes.test.ts`. |

## Phase 2 results: namespace and factory scope

Surveyed on 2026-12-16 from package source and documentation (evidence level 1). The conformance suite runs these families for lookup, plurals and message syntax where an adapter exists; namespace, keyset and route cases are in `test/conformance/namespaces.test.ts`, `test/conformance/cases/i18next.test.ts`, `test/conformance/cases/next-intl.test.ts`, `test/conformance/cases/gravity-ui.test.ts`, `test/conformance/keysets.test.ts`, `test/conformance/routes.test.ts` and `test/conformance/additional-runtimes.test.ts`. Remaining coverage is tracked in [#230](https://github.com/x18n-dev/x18n/issues/230).

### i18next 27.2.13

| Field | Finding |
| --- | --- |
| Containers | Resource store keyed by language and namespace; JSON/YAML/JSON5 files or async backends; no SFC blocks. |
| Scope types | Namespaces, default namespace, fallback namespace, instance scope (independent `createInstance()` stores), and `getFixedT(lng, ns, keyPrefix)` bindings. |
| Default scope | A key without a namespace uses `defaultNS` (`translation` by default). `ns` option or an `ns:key` prefix selects another namespace; `fallbackNS` appends namespaces. |
| Selection | Literal `ns` option or `ns:key` key prefix; `getFixedT` binds language, namespace and `keyPrefix`; init config supplies `defaultNS`, `fallbackNS`, `keySeparator` and `nsSeparator`. |
| Block syntax | None. |
| Lookup order | Requested namespaces in order, then `fallbackNS`; within each namespace, the language fallback hierarchy, then plural/context suffixes on the key. `keySeparator` splits nested keys and `nsSeparator` splits a leading namespace. |
| Ownership | A message belongs to one language and namespace in the resource store. Multiple instances are isolated stores. |
| Static readability | Literal options, key prefixes and init config are readable. A namespace chosen at runtime, an async backend loading a namespace, or a composer from an arbitrary instance is dynamic. |
| Write behavior | Writes go to a locale and namespace resource; no block insertion. |
| API consequence | Namespaces and their separator/default/fallback belong to core capabilities with preset data. Instance isolation and async loading are runtime concerns, not message layers. |
| Evidence | `i18next` 27.2.13 `dist/esm/i18next.js` (`extractFromKey`, `resolve`, `getFixedT`, `ResourceStore`); existing i18next conformance adapter. |

### react-i18next 18.0.4

| Field | Finding |
| --- | --- |
| Containers | The same i18next resource store, plus React context from `I18nextProvider` that supplies an instance and `defaultNS` to a subtree; `Trans`, `Translation` and `withTranslation` HOCs. |
| Scope types | i18next namespaces and `keyPrefix`, plus provider context (instance and `defaultNS` chosen by the nearest provider). No component-local message block. |
| Default scope | Call `ns` option or `ns:key` prefix wins; otherwise the provider `defaultNS`, then the instance `defaultNS` (`translation`). `useTranslation(ns, options)` binds `ns` and `keyPrefix`; `nsMode: 'fallback'` keeps all namespaces as fallbacks. |
| Selection | Literal `ns` and `keyPrefix` arguments or props; `I18nextProvider` context tree; `withTranslation` HOC scope; runtime options. |
| Block syntax | None. |
| Lookup order | i18next lookup for the bound namespaces, `fallbackNS` and language hierarchy; `keyPrefix` is prepended to the key. |
| Ownership | Messages belong to the i18next instance's language/namespace resources; a provider can switch the instance or `defaultNS` for its subtree. |
| Static readability | Literal hook/props/HOC options are readable. Provider instance/defaultNS and dynamically computed options require the component tree or runtime state. |
| Write behavior | Writes to namespace resources; no block insertion. |
| API consequence | Namespace selection is preset/call data and `keyPrefix` is a prefix binding. Provider instance/defaultNS changes are a tree-dependent divergence, not a new message layer. Conformance covers the real `I18nextProvider`, `useTranslation`, `Trans` and nested `defaultNS`. |
| Evidence | `react-i18next` 18.0.4 `dist/es/useTranslation.js`, `Trans.js`, `I18nextProvider.js`, `withTranslation.js`; current react-i18next preset and `test/conformance/cases/react-i18next.test.ts`. |

### next-intl 4.17.5 (use-intl 4.16.2 core)

| Field | Finding |
| --- | --- |
| Containers | Locale message JSON files loaded into an `use-intl` provider / Nuxt-style `NextIntlClientProvider` context; no SFC blocks. |
| Scope types | Nested namespace path (for example `UserProfile`) plus provider context. A namespace is a subtree of the message tree, not a separate store. |
| Default scope | Without a namespace the whole message tree is the scope. A namespace argument selects a dot-separated subtree; a key missing in that subtree does not fall back to the root subtree. |
| Selection | Literal namespace argument/property on `useTranslations` / `getTranslations`; locale and messages come from the provider or server request. Nested providers inherit parent messages when `messages` is omitted and replace them when given. |
| Block syntax | None. |
| Lookup order | Resolve the namespace path, then resolve the key path inside it. ICU syntax applies to values; locale fallback is an application/server configuration concern in the core library. |
| Ownership | Messages live in the provider's message tree; a nested provider can replace the tree for a subtree. The same key in two providers is context-dependent. |
| Static readability | Literal namespace and key paths are readable. Provider messages and request locale selection are tree- or request-dependent; a dynamic namespace is unknown. |
| Write behavior | Writes go to locale message files under the namespace's nested path; no block insertion. |
| API consequence | Namespace is a path prefix inside a message tree with strict subtree boundary semantics, not a separate namespace key space. The preset's `keyPrefix` reading must preserve the boundary and missing behavior. Conformance covers `NextIntlClientProvider`, nested provider locale overrides, localized pathname generation and middleware locale negotiation. |
| Evidence | `use-intl` 4.16.2 `dist/esm/production/core-Cxn36Mfw.js` and `react-2PCyGrJC.js` (nested path resolution, strict namespace error, provider message inheritance); `next-intl` 4.17.5 `NextIntlClientProvider`, navigation and middleware; `test/conformance/cases/next-intl.test.ts`. |

### next-international 1.3.1

| Field | Finding |
| --- | --- |
| Containers | Locale modules (TS or JSON) flattened by `flattenLocale` to dot-separated flat keys; client React context from `createI18n(locales)` (`useI18n`/`useScopedI18n`) and server `createI18nServer(locales, config)` (`getI18n`/`getScopedI18n`, async). |
| Scope types | Flat client `useScopedI18n(scope)` and server `getScopedI18n(scope)` scope prefixes; unscoped `useI18n()`/`getI18n()`. 1.3.1 has no `createScopedI18n` export. No nested message-tree namespace lookup. |
| Default scope | Unscoped calls read the flat key directly. A scoped call reads `${scope}.${key}`; it does not try the unscoped key when the scoped one is missing. Locale fallback is a flat spread of fallback locale content with the active locale overriding it; provider props and Next config supply the locale. |
| Selection | Literal scope argument to the client hook or server factory; locale content and fallback come from `I18nProvider`/server config. Server `getI18n`/`getScopedI18n` return promises. No per-call scope option. |
| Block syntax | None. |
| Lookup order | Flat lookup in active locale content, then fallback locale content. Plural selection uses `#zero` whenever `count === 0` regardless of `Intl.PluralRules`; other counts use `Intl.PluralRules` to choose `#one/#few/#many/#other`. When a scoped plural form is missing, the fallback computes `baseKey = key.split('#', 1)[0]` and reads `content[\`${baseKey}#other\`]` without the scope prefix, so it can read an unscoped `#other` key. Missing keys return the key. |
| Ownership | Messages belong to a locale module's flat map; the provider/server config supplies the active content and fallback map. |
| Static readability | Literal scoped key and scope argument are readable. Provider locale/loading, server request locale and dynamic scope arguments are runtime state. |
| Write behavior | Writes update flat locale modules; plural forms are keys with `#` suffixes, not nested plural objects; no block insertion. |
| API consequence | Scope is a string prefix on flat keys, not a namespace tree. `#` plural suffixes, the fixed `#zero` rule and the scoped `#other` fallback bug need preset-derived-key handling and divergence tracking. Conformance covers `I18nProviderClient` rendering and middleware locale selection from path, cookie and `Accept-Language`. |
| Evidence | `next-international` 1.3.1 `dist/index.js` (`flattenLocale`, `createT`, `createScopedUsei18n`, `createI18nProvider`), `dist/app/client/index.js` (`createI18nClient`, `I18nProviderClient`), `dist/app/middleware/index.js` (`createI18nMiddleware`) and `dist/app/server/index.js` (`createI18nServer`, `getI18n`, `getScopedI18n`); current next-international preset and `test/conformance/additional-runtimes.test.ts`. |

### nuxt-i18n-micro 4.1.5 (@i18n-micro/core 2.1.0)

| Field | Finding |
| --- | --- |
| Containers | `TranslationStorage` chunks keyed `locale:route` (for example `en:index`, `de:about`) with nested trees; locale JSON/YAML files and route/namespace folders under `translationDir`. |
| Scope types | Locale content per route chunk and per locale root `index` chunk, with fallback locale; active Nuxt route selects a chunk. No component-local or isolated composer. `pages.{route}` is an x18n preset scanner convention, not a runtime key prefix. |
| Default scope | `t(key, params, default, route?)` reads the active locale, then the fallback locale; the active route or explicit `route` argument selects a route chunk. `has` checks only the active locale. |
| Selection | Active Nuxt route or an explicit `route` argument; `translationDir` and page file layout determine resource folders; no `useScope` option. Preset scanner adds an optional `pages.{route}` prefix from the page file path. |
| Block syntax | None. |
| Lookup order | `BaseI18n.resolveLookup` order is active locale route chunk, then active locale root `index` chunk, then fallback locale route chunk, then fallback locale root `index` chunk; active locale equals fallback stops. Missing returns `default \|\| key`. |
| Ownership | Chunks are keyed by locale and route; an `index` chunk is shared by all routes, while a route chunk can own or shadow messages for that route. The route name is not a runtime key prefix. |
| Static readability | Page file path and Nuxt config are readable; the preset's `pages.{route}` prefix is a static approximation, not runtime identity. The active runtime route and dynamic route arguments are not readable statically. |
| Write behavior | Writes go to locale/namespace files or the route chunk; no block insertion. |
| API consequence | Route/page scope is a chunk selection and layout, not a message layer or key prefix. Keep the preset's optional page prefix as an approximation and record active-route selection as a divergence; `keySeparator`/fallback are preset data. |
| Evidence | `@i18n-micro/core` 2.1.0 `dist/index.mjs` (`resolveLookup`, `lookupLocale`, `resolveTranslations`, storage keys `locale:route`); `README.md` storage model and `BaseI18n.t`; current nuxt-i18n-micro preset page scanner and resources. |

### gravity-ui-i18n 1.8.0

| Field | Finding |
| --- | --- |
| Containers | Per-language keyset maps (`registerKeyset(lang, keysetName, data)` / `registerKeysets(lang, data)`) loaded from keyset JSON resources; a keyset is a named message container; x18n preset models keyset names as key prefixes. |
| Scope types | Keyset namespace container inside one `I18N` instance, plus `fallbackLang`; no component, parent or isolated composer scope. Multiple `I18N` instances are isolated. |
| Default scope | `i18n.i18n(keyset, key, params)` uses the active `lang`, then `fallbackLang` when different; `keyset(name)` returns a bound translate function; `.bind` binds the method and keyset; `has` checks the active language only. Missing returns the key. |
| Selection | `registerKeyset`/`registerKeysets`, `setLang`/`setFallbackLang`/`getLanguageData`; literal keyset and key arguments; bound keyset function; runtime language state. |
| Block syntax | None. |
| Lookup order | Active language keyset key, then `fallbackLang` keyset key when different. Plurals: a `zero` field wins when `count === 0` even if the language has no zero plural form; otherwise `Intl.PluralRules` selects a form, and a missing `other` falls back to `many` then `few`. Messages can reference another keyset with `$t{keyset::key}` nesting. Missing keys fall back to the key with a warning. |
| Ownership | Language to keyset map; the same key in different keysets is distinct; fallback looks in the same keyset under `fallbackLang`. |
| Static readability | Keysets, keys, keyset arguments and literal nesting references are readable. Active/fallback language and runtime `registerKeyset(s)` calls are runtime state. |
| Write behavior | Writes edit locale keyset JSON files; no block insertion; keyset name is a container/key prefix. |
| API consequence | Keyset is a namespace-like container mapped by the preset to key prefix data. Zero-priority plural, `fallbackLang` and `$t{keyset::key}` nesting are preset rules/divergences. Keyset lookup, nesting and zero-priority cases are covered by `test/conformance/keysets.test.ts` and `test/conformance/cases/gravity-ui.test.ts`; the missing-`other` fallback to `many`/`few` remains in [#230](https://github.com/x18n-dev/x18n/issues/230). |
| Evidence | `@gravity-ui/i18n` 1.8.0 `build/esm/index.js` (`I18N`, `registerKeyset(s)`, `i18n`, `keyset`, `has`, `fallbackLang`, `I18NTranslation`, `replaceTranslationsInheritance`), `build/esm/plural/general.js` (`getPluralViaIntl`), `README.md`; current preset and conformance adapter. |

### react-intl 13.0.0 (@formatjs/intl 6.2.3)

| Field | Finding |
| --- | --- |
| Containers | Flat message maps supplied to `IntlProvider`; locale data from props; no SFC blocks or namespace folders in the runtime. |
| Scope types | Provider/context scope; nested `IntlProvider` replaces locale/messages for a subtree. Message ids are flat keys, including dots in the id string. |
| Default scope | The nearest ancestor `IntlProvider` context. `FormattedMessage` / `intl.formatMessage` reads a flat id; `defaultMessage` on the call is a fallback when the id is missing. |
| Selection | React context tree and provider props; no namespace selection option. `defineMessages` groups ids only for declaration. |
| Block syntax | None. |
| Lookup order | Exact flat id lookup in the provider's messages map; missing uses `defaultMessage` or the id. No nested key path, namespace fallback or locale fallback in the core runtime. |
| Ownership | The provider owns the messages map; the same id can differ in two provider subtrees. There is no `src` block ownership. |
| Static readability | Literal `id`/`defaultMessage` are readable. Provider messages/locale and dynamic ids are tree- or runtime-dependent. Dot-separated ids are literal characters, not nested paths. |
| Write behavior | Writes go to flat locale message files or JS maps; no block insertion. |
| API consequence | The preset must treat keys as flat (key separator off or literal) and provider context as a tree-dependent divergence. No namespace or component-layer concept is needed. Conformance covers the real `IntlProvider`, `useIntl`, `FormattedMessage` and nested provider context. |
| Evidence | `react-intl` 13.0.0 `index.js` (`IntlProviderImpl`, `FormattedMessage`, `formatMessage`); `@formatjs/intl` 6.2.3; current react-intl preset and `test/conformance/cases/react-intl.test.ts`. |

## Phase 3 results: framework and namespace containers

Surveyed on 2026-12-16 from package source, types and documentation (evidence level 1). Current presets were compared against the runtime behavior.

### laravel-vue-i18n 2.9.0

| Field | Finding |
| --- | --- |
| Containers | Laravel translation files: nested PHP files `lang/{locale}/{namespace}.php` / `resources/lang/...` compiled by the Vite or Mix plugin into `php_{locale}.json`, and flat JSON files `lang/{locale}.json` keyed by whole sentences. |
| Scope types | No namespaces at runtime. PHP file names become leading key segments (`auth.failed`); JSON keys are whole sentences. One active locale plus an optional fallback locale. |
| Default scope | A call reads the shared `I18n` instance for the current locale; PHP keys may use `/` and are also tried with dots. With `fallbackMissingTranslations: true`, the fallback language map fills missing keys. |
| Selection | Plugin options `lang`, `fallbackLang` (default `en`), `fallbackMissingTranslations`, `resolve` and `shared`; locale is reactive through `loadLanguage`/`loadLanguageAsync`. |
| Block syntax | None. |
| Lookup order | Active messages first; `trans` falls back to the fallback-missing map when enabled; missing returns the key. A PHP path is tried as written, then with `/` replaced by `.`. |
| Ownership | PHP file paths and JSON sentence keys in one locale map; `php_{locale}.json` generated copies are ignored locales in x18n. |
| Static readability | Literal keys and `lang`/`fallbackLang` config are readable. Async language loading, reactive `wTrans` updates and a dynamically chosen locale are runtime state. |
| Write behavior | Writes go to `lang/{locale}.json` for extraction or to the matching PHP file for PHP keys; no block insertion. |
| API consequence | Namespace-like prefixes come from PHP file layout, while JSON keys are flat sentences. The existing Laravel resource/key rules already match this; no new layer. Conformance covers the Vite plugin's PHP-to-`php_{locale}.json` generation and reactive `wTrans`/`wTransChoice` updates through `loadLanguageAsync`; Mix plugin integration remains unexecuted. |
| Evidence | `laravel-vue-i18n` 2.9.0 `dist/index.mjs` (`DEFAULT_OPTIONS`, `I18n.trans`, `wTrans`, `loadLanguageAsync`, `findTranslation`, fallback loading), `dist/vite.mjs` (`i18n`, `generate`, `configResolved`, `buildStart`, `closeBundle`); package README; current laravel-vue-i18n preset and `test/conformance/cases/laravel-vue-i18n-bindings.test.ts`. |

### @jsverse/transloco 8.4.1

| Field | Finding |
| --- | --- |
| Containers | Locale JSON files or loader responses, optionally one folder per scope (`{namespaces}/{locale}.json`); loaded into `TranslocoService.translations` per scope and language. |
| Scope types | Named scopes (lazy-loaded folders, loader scopes or aliases) and inline structural-directive scopes with `prefix`/`read`; provider scope via `provideTranslocoScope`/`TRANSLOCO_SCOPE` (multi provider). No component message layer. |
| Default scope | `TranslocoService.translate(key)` uses the active language and the global key; a scope adds a prefix when `scopes.autoPrefixKeys` is on. Structural directives add `prefix.` to `t(...)` in their element; a provider scope and inline scope resolve through `ScopeResolver`. |
| Selection | Literal structural-directive `prefix`/`read` or provider scope; literal/array key path (`scope.key`); `provideTransloco` config for default/fallback languages; loader scope objects with alias. Scope selection is static from the template/provider, language selection is reactive. |
| Block syntax | None. Scope loaders are folders or loader definitions, not SFC blocks. |
| Lookup order | Active language, then configured fallback language(s); scope prefix is applied to the key, then the key is looked up in the loaded translation map; missing handler/fallback strategy handles the rest. |
| Ownership | Translations live in the service map per language and scope; a scope folder's keys are namespaced by its camelCase alias (or an explicit alias). |
| Static readability | Inline `prefix`/`read` and provider scopes are readable from templates/providers; scope loaders/config are project config. Dynamic keys and runtime scope objects are not static. |
| Write behavior | Writes go to the scope's locale file or the global locale file; no block insertion. |
| API consequence | Scope is a key prefix plus a loader folder, not a message layer. Preset config needs scope aliases/default language/fallback; provider scopes are project config data. |
| Evidence | `@jsverse/transloco` 8.4.1 `fesm2022/jsverse-transloco.mjs` (`TranslocoService.translate`, `resolveLangAndScope`, `ScopeResolver`, `TranslocoDirective`, `provideTranslocoScope`); `lib/transloco.config.d.ts`; current transloco preset and scope scanner. |

### @ngx-translate/core 18.1.0

| Field | Finding |
| --- | --- |
| Containers | Per-language translation objects loaded by a `TranslateLoader` into `TranslateStore`; JSON/JS files or custom loaders. No namespace or SFC block. |
| Scope types | Root `TranslateService` and child services created by `provideChildTranslateService()` in an Angular injector subtree; a child has its own store/loader and a parent pointer. Nested services form a hierarchy; an isolated subtree root has no parent. |
| Default scope | The nearest `TranslateService` in the Angular injector. A child looks up its own store in the active language then fallback chain, then walks the parent chain; current language and fallback selection delegate to the root. |
| Selection | Angular DI/injector hierarchy (`provideTranslateService` / `provideChildTranslateService`); literal or dynamic key argument to `translate`/`instant`/pipe; `fallbackLang` or `fallbackLangs` on the root. |
| Block syntax | None. |
| Lookup order | Child own store for the requested language (active then fallback chain), then parent chain; root resolves active language then fallback languages; missing handler or key fallback at the end. |
| Ownership | Each service owns its `TranslateStore` and loader; a child can override a key for its injector subtree while the root keeps the shared message. |
| Static readability | Loader/config and literal keys are readable. Angular injector hierarchy and `provideChildTranslateService` placement require project analysis; dynamic keys and runtime service overrides are unknown. |
| Write behavior | Writes go to the language files loaded by the service/loader; no block insertion. |
| API consequence | Child service hierarchy is an injector/subtree message scope, not an SFC block or namespace. It needs preset project data or a documented divergence; `keySeparator` and fallback language are preset config. |
| Evidence | `@ngx-translate/core` 18.1.0 `fesm2022/ngx-translate-core.mjs` (`provideChildTranslateService`, `TranslateService.parent`, `getTextToInterpolate`, `getParsedResultForKey`, `use` delegation); `types/ngx-translate-core.d.ts`; package README. |

### angular-i18next 22.0.0

| Field | Finding |
| --- | --- |
| Containers | The i18next resource store loaded by angular-i18next; same namespace files and async namespace loading as i18next. |
| Scope types | i18next namespaces plus Angular provider scopes: `I18NEXT_NAMESPACE` prefixes a namespace (`nsSeparator`), `I18NEXT_SCOPE` prefixes a key scope (`keySeparator`); both can be string or array and are resolved through the Angular injector hierarchy. `I18NEXT_INSTANCE` can supply a custom i18next instance. |
| Default scope | `I18NextPipe` injects `ns` and `scope` from the nearest providers and prepends scope then namespace by default; `prependScope`/`prependNamespace` options can turn either off. `I18NextService` direct calls do not use these provider prefixes. |
| Selection | Provider tokens in a module/component subtree; literal pipe options `ns`, `prependScope`, `prependNamespace`; route `I18NEXT_NAMESPACE_RESOLVER` for lazy namespaces; `I18NEXT_INSTANCE` for a separate instance. |
| Block syntax | None. |
| Lookup order | i18next namespace and `fallbackNS` lookup, then the language fallback hierarchy; scope is prepended to the key before namespace resolution. Arrays fall back through their entries. |
| Ownership | Language/namespace resources in the i18next store; provider scopes select the prefixed key, not a separate message store, unless a custom `I18NEXT_INSTANCE` is supplied. |
| Static readability | Provider values and literal pipe options are readable; the preset scans project provider scopes and pipe spans. Runtime provider changes, route-loaded namespaces and dynamic keys are not static. |
| Write behavior | Writes go to namespace locale files; no block insertion. |
| API consequence | Namespace and scope prefixes are preset/Angular data. The provider/injector hierarchy is a project-scope input, not a core layer; `I18NEXT_INSTANCE` is instance isolation. Conformance exercises the real `I18NextService` and `I18NextPipe`, including namespace/scope prefixes and language changes. |
| Evidence | `angular-i18next` 22.0.0 `fesm2022/angular-i18next.mjs` (`I18NextPipe.transform`, `prependScope`, `prependNamespace`, `I18NEXT_SCOPE`, `I18NEXT_NAMESPACE`); `types/angular-i18next.d.ts`; package README; current preset scanner and test `test/conformance/cases/angular-i18next.test.ts`. |

### @angular/localize 22.3.3

| Field | Finding |
| --- | --- |
| Containers | Per-locale translation files listed in `angular.json` (`i18n.locales`), in XLIFF 1.2/2.0, XMB/XTB, JSON or ARB; source messages extracted by `ng extract-i18n`; template `i18n` markers and `$localize` tagged strings. |
| Scope types | None. One catalog per locale/build; message identity is a message id (custom `@@id` or computed from message text, meaning and legacy ids). |
| Default scope | The active build/runtime locale catalog; `$localize.locale` or the compile-time locale determines the message table. No namespace, fallback locale or component scope. |
| Selection | `angular.json` `i18n.sourceLocale` and `i18n.locales` file mapping; template `i18n` attributes and `$localize` metadata; locale chosen at build or `$localize` runtime loading. |
| Block syntax | None; `i18n` template attributes and `$localize` are markers, not custom blocks. |
| Lookup order | Exact message id lookup in the active locale catalog; computed ids can match legacy ids. Missing `$localize` translations throw a missing-translation error; no nested key path or fallback namespace. |
| Ownership | Each locale file owns its translation targets keyed by message id; the source message and its id identify the entry; dots in ids are literal. |
| Static readability | `i18n` markup, `$localize` metadata and custom ids are readable; computed ids depend on Angular's message-id algorithm; the locale and translation file set come from `angular.json`. |
| Write behavior | Writes update locale translation files and source extraction files; placeholder markup is preserved; no block insertion. |
| API consequence | Flat message ids (key separator off), `angular.json` as preset config, and compiler-owned message-id generation. No namespace or scope layer in core. |
| Evidence | `@angular/localize` 22.3.3 `types/localize.d.ts` (`parseMetadata`, `parseMessage`, `translate`, custom and legacy ids, locale); current angular-localize preset and docs. |

### typesafe-i18n 5.27.1

| Field | Finding |
| --- | --- |
| Containers | Generated TypeScript/JS modules per locale: `src/i18n/{locale}/index.ts` and namespace folders `src/i18n/{locale}/{namespace}/index.ts`; runtime dictionaries expose message functions on `LL`. In Svelte, `$LL` is the store subscription syntax for the generated `LL` store, not a separate proxy export. |
| Scope types | Locale plus namespace folder; the namespace name is a key-path segment (`dashboard.title`). No component-local, provider or isolated message scope in the runtime. |
| Default scope | The active locale's generated dictionary; namespace selection is the generated key path. There is no automatic runtime fallback to the base locale; prefill/copy the base translation or manage a fallback in the app. |
| Selection | Locale from the app/framework adapter and async load functions; namespace from the generated folder/key path; literal `LL.path()` calls. No per-call scope option. |
| Block syntax | None. |
| Lookup order | Resolve the function path in the loaded locale dictionary (`LL.dashboard.title()`); the function is absent or returns an empty string when that locale is not loaded; no locale fallback in the runtime. |
| Ownership | One generated dictionary per locale/namespace; the `LL` object/store or framework adapter holds the active dictionary. |
| Static readability | Generated objects, keys and literal `LL.*` calls are readable; async locale loading and dynamically selected locale are runtime state. |
| Write behavior | Writes edit generated locale objects/modules or namespace files; no block insertion; generated types and `satisfies` wrappers must be preserved. |
| API consequence | Namespace is a folder/key path and locale is a dictionary module. Flat generated files are preset resources; no message layer or namespace separator rule beyond nested object paths. |
| Evidence | `typesafe-i18n` 5.27.1 `types/runtime/src/core.d.mts` (translation functions, namespaces), generator types (`namespaces`), package README (async locale loading, base fallback advice); current typesafe-i18n preset and docs. |

## Phase 4 results: file and module registries

Surveyed on 2026-12-16 from package source, types, runtime docs and current presets. `i18next`, `node-polyglot`, `svelte-i18n`, `@lingui/core` and `@vscode/l10n` have Node-loadable runtime adapters in the conformance suite; `cargo-i18n`, `i18nice` and the Ruby runtimes are source/preset evidence only (non-Node runtimes cannot enter the current conformance suite).

### i18next `src` and module loading (i18next 27.2.13)

| Field | Finding |
| --- | --- |
| Containers | The same language/namespace resource store, filled either by inline `resources` or by a backend module and `use(backend)`; resources can arrive from HTTP, bundled modules or custom loaders. |
| Scope types | Same namespaces and instance scope as the base i18next survey. Module loading adds lazy-loaded namespaces and languages, not a new message layer. |
| Default scope | Namespace defaults, `fallbackNS` and language fallback are unchanged. A namespace can be unavailable until `loadNamespaces`/backend loading completes; `hasLoadedNamespace` reports readiness. |
| Selection | Backend `loadPath`/options and `ns`/`lng` arguments; runtime lazy loading; literal namespace and language options where configured. |
| Block syntax | None. |
| Lookup order | Same namespace then language chain as i18next: requested namespace chain (including `fallbackNS`) is outer, language fallback hierarchy is inner. A namespace still loading may miss until its resources arrive. |
| Ownership | Each backend load stores language/namespace resources in the instance store; a custom backend can map the same key to separate files per namespace. |
| Static readability | Literal resources and init options are readable. Backend `loadPath`, dynamic module imports and namespaces loaded on demand are runtime config; the current preset does not read backend paths, so users provide resource patterns. |
| Write behavior | Writes go to the configured namespace resource files; no block insertion. |
| API consequence | No new layer. Backend loading is a carrier/runtime concern; preset config or resource patterns can expose `loadPath` without changing core. |
| Evidence | `i18next` 27.2.13 `index.d.ts` (`BackendModule`, `use`, `loadNamespaces`, `hasLoadedNamespace`) and `dist/esm/i18next.js` (`Connector`, `loadNamespaces`, `extractFromKey` namespace/language order); current i18next preset and conformance adapter. |

### cargo-i18n CLI 0.2.13 (i18n-embed 0.16.0 / i18n-embed-fl 0.10.1)

| Field | Finding |
| --- | --- |
| Runtime and version | CLI crate `cargo-i18n` 0.2.13; runtime crates `i18n-embed` 0.16.0 and `i18n-embed-fl` 0.10.1. |
| Containers | Fluent files at `{assets_dir}/{locale}/*.ftl`, configured by `i18n.toml` (`fluent.assets_dir`, default `i18n`); `i18n-embed/src/fluent.rs` loads the Fluent assets and `i18n-embed-fl/src/lib.rs` provides the `fl!` macro; `cargo-i18n/src/` contains the CLI manifest handling. |
| Scope types | None beyond the Fluent message id and locale; `fl!` can take a loader plus an id, or an id and an attribute. Attributes are derived keys (`{key}.*`). |
| Default scope | The selected locale's Fluent assets; `fallback_language` in `i18n.toml` is the source and fallback language read by the Fluent loader (`i18n-embed/src/fluent.rs`). |
| Selection | `i18n.toml` `fluent.assets_dir` and `fallback_language`; Rust `fl!` macro calls; no runtime scope option. |
| Block syntax | None; `.ftl` files are separate locale resources. |
| Lookup order | Fluent message id lookup in the selected locale language chain, then the loader's `fallback_language`, with attributes as derived keys; missing returns the key. |
| Ownership | Each crate/locale `.ftl` file owns message ids; one `i18n.toml` per project root is read by x18n, while a workspace with per-crate manifests needs explicit resources. |
| Static readability | `.ftl` files, `i18n.toml` and literal `fl!` ids are readable. The Fluent runtime loader and dynamic message ids are runtime state; gettext (`tr!`, `.po`) is outside this preset. |
| Write behavior | Writes edit the crate's `.ftl` files; no block insertion. |
| API consequence | Fluent asset layout and fallback language are preset config. No namespace or message layer; a workspace with per-crate manifests requires explicit `resources` patterns. |
| Evidence | `cargo-i18n` 0.2.13 `src/main.rs` and `README.md`; `i18n-embed` 0.16.0 `src/fluent.rs`; `i18n-embed-fl` 0.10.1 `src/lib.rs` and `README.md`; current cargo-i18n preset and docs. |

### i18nice 0.16.0 (and python-i18n)

| Field | Finding |
| --- | --- |
| Containers | YAML/JSON locale files named by the default `{namespace}.{locale}.{format}`, under `translations/` or `locales/`; file folders add namespace segments; each file starts with the locale root key. `use_locale_dirs` selects the layout `locales/{locale}/{namespace}.{format}` with `skip_locale_root_data`; the current preset does not read that layout. |
| Scope types | Namespace from the filename/folder path (key prefix such as `admin.foo.hi`) plus nested message paths; no component or parent scope. |
| Default scope | The `t` call's locale and default namespace; plural keys are sub-keys (`zero`, `one`, `few`, `many`). `pluralize` does not use locale CLDR rules: `count == 0` selects `zero`, `count == 1` selects `one`, `count <= plural_few` (default 5) selects `few`, and otherwise `many`; there is no `other` branch. Config `fallback` defaults to `None`; when set, `t` searches the fallback locale and retranslates on a miss. |
| Selection | `load_path`, `filename_format`, `use_locale_dirs`, `skip_locale_root_data`, `plural_few` and `fallback` config determine resources and lookup; literal `i18n.t('key')` / `t('key')` calls. |
| Block syntax | None. |
| Lookup order | Namespace then nested path in the active locale dictionary; fixed plural thresholds; on a miss, the configured fallback locale is tried; `on_missing_translation`/`on_missing_plural` handle the final miss. |
| Ownership | The locale file and namespace path own the message; the locale root wraps all keys in the file. |
| Static readability | Locale files, namespace paths and literal Python calls are readable; runtime locale/fallback/plural settings are project runtime state. |
| Write behavior | Writes edit the locale YAML/JSON inside the locale root; no block insertion. |
| API consequence | Namespace is a file/folder prefix and keys are nested objects. Fixed plural thresholds, fallback config and `use_locale_dirs` are preset data or divergences; `localeRoot` transform and percent-brace placeholders are preset data. |
| Evidence | `i18nice` 0.16.0 `i18n/translator.py` (`t`, `pluralize`), `i18n/config.py` (defaults `fallback: None`, `plural_few: 5`, `use_locale_dirs: False`), `i18n/resource_loader.py` (locale dirs), `README.md`; current i18nice preset and docs. |

### ruby-rails (Rails 8.1.4 / i18n 1.15.2)

| Field | Finding |
| --- | --- |
| Containers | `config/locales/{locale}.yml`, nested `**/*.{locale}.yml` and `{locale}/**/*.yml`; each file starts with the locale root key and nested YAML keys. |
| Scope types | Nested key paths plus view-derived lazy lookups: `t('.title')` in `app/views/users/index.html.erb` resolves to `users.index.title`, with partial `_` names and view extensions normalized. No namespace or component layer. |
| Default scope | The active Rails locale plus `I18n` default/fallback configuration; `t('key')`, `t(:key)` and `I18n.t('key')` read the YAML tree under the locale root. Runtime fallback configuration is not parsed by x18n. |
| Selection | Literal keys or view-relative lazy keys; Rails locale/fallback config in Ruby code; no `useScope` option. |
| Block syntax | None. |
| Lookup order | Nested YAML key path in the active locale, with Rails locale fallback when configured; missing behavior belongs to Rails I18n. |
| Ownership | The locale YAML file owns the tree under its locale root; lazy view lookups derive a key prefix from the view file path. |
| Static readability | YAML keys, literal `t` calls and view-relative lazy paths are readable; Rails config for default/fallback locales and dynamic keys are runtime state. |
| Write behavior | Writes edit the YAML tree under the file's locale root; no block insertion. |
| API consequence | Nested keys plus a view-path-derived prefix (like a scope/prefix), with locale-root transform and percent-brace placeholders as preset data. Runtime fallback config is not read by the preset. |
| Evidence | `rails` 8.1.4 and `i18n` 1.15.2 releases; current ruby-rails preset and docs (resource patterns, `localeRoot`, `railsLazyKey`, view suffix rules). Source/preset evidence, not executed. |

### polyglot 2.6.0 (node-polyglot)

| Field | Finding |
| --- | --- |
| Containers | A phrase map per `Polyglot` instance; nested phrase objects passed to `extend`/`replace` are flattened to dot keys. No locale files or SFC blocks are owned by the runtime. |
| Scope types | Instance scope only; no namespaces, component scope or parent chain. `locale()` stores the locale used for plural rules. |
| Default scope | The instance's phrase map; `t(key, options)` looks up the exact flat key, falling back to `options._` when present, then `onMissingKey`/warning and the key itself. |
| Selection | Instance creation and `extend`/`replace`/`unset` calls; `locale()` for plural selection; no per-call scope option. |
| Block syntax | None. |
| Lookup order | Exact flat key only; nested objects are flattened at `extend` time. No locale fallback; plural forms are selected from the phrase's polyglot plural delimiter using the current locale. |
| Ownership | One phrase map per instance; instances are independent and can hold different locales or message sets. |
| Static readability | Literal keys and phrase maps are readable; runtime `extend`/`replace`, locale changes and dynamic keys are runtime state. |
| Write behavior | Writes edit the configured locale JSON/JS resources; no block insertion; nested writes follow the flattened key convention. |
| API consequence | Flat phrase map with percent-brace placeholders and polyglot plural rules; no namespace or layer. Instance isolation is runtime state. |
| Evidence | `node-polyglot` 2.6.0 `index.js` (`Polyglot`, `t`, `extend`, `has`, `locale`, plural delimiter, missing handling); package README; conformance adapter. |

### svelte-i18n 4.0.1

| Field | Finding |
| --- | --- |
| Containers | Module-level Svelte stores: `$dictionary` per locale filled by `addMessages` or async `register` loaders; JSON/JS message dictionaries with nested paths. |
| Scope types | No namespaces or component-local messages. The store is global per module instance; `$locale` selects the active locale and `$t`/`$_` format from the shared dictionary. |
| Default scope | The active locale dictionary; `lookup` tries the locale and its sub-locales (`en-US` before `en`), then `fallbackLocale` and its sub-locales; missing uses `handleMissingMessage`, `default`, or the key. |
| Selection | `init({ initialLocale, fallbackLocale, ... })`, `$locale`, `register` loader queue and `waitLocale`; literal message keys; no per-call scope. |
| Block syntax | None. |
| Lookup order | Nested dictionary path via the locale chain and fallback locale; missing message handler or default. ICU MessageFormat is used for messages. |
| Ownership | One dictionary per locale in the module-level store; loaders merge partial dictionaries per locale; component files share it. |
| Static readability | Literal keys, dictionaries and init fallback config are readable; async loaders, runtime locale changes and loader queues are runtime state. |
| Write behavior | Writes edit locale JSON/dictionaries; no block insertion; async loader registration is runtime code. |
| API consequence | Flat/nested dictionaries with locale fallback and global stores; no namespace or message layer. The conformance suite exercises fallback, plurals and fresh-module isolation already. |
| Evidence | `svelte-i18n` 4.0.1 `dist/runtime.js` (`lookup`, `getPossibleLocales`, `getSubLocales`, `addMessages`, `init`, `registerLocaleLoader`); package README; conformance adapters and isolation test. |

### @lingui/core 6.13.0

| Field | Finding |
| --- | --- |
| Containers | Compiled catalogs per locale loaded with `i18n.load(locale, messages)` or `loadAndActivate`; catalogs come from `.po` extraction and compilation, with flat message ids or descriptors; no SFC blocks. |
| Scope types | Locale catalog per `i18n` instance (`i18n` singleton or `setupI18n()`); no namespaces, component scope or parent chain. Macros are compiled at build time. |
| Default scope | The active locale catalog; `i18n._` and its `i18n.t` alias read the active catalog by id or descriptor; missing handler handles a miss. |
| Selection | `i18n.load`, `loadAndActivate`, `activate`; literal message ids/descriptors from macros or calls; no per-call scope option. |
| Block syntax | None. |
| Lookup order | Exact flat id/descriptor in the active locale catalog; ICU MessageFormat formatting; no namespace or locale fallback chain in the core runtime. |
| Ownership | One catalog per locale per instance; the same id is separate for each locale; no file-local resource. |
| Static readability | Catalog ids, compiled messages and literal calls/macros are readable; runtime locale changes and catalog loading are runtime state. |
| Write behavior | Writes update compiled catalogs or source `.po` extraction files; flat ids, no block insertion. |
| API consequence | Flat message ids and ICU messages; instance locale only; no message layer. |
| Evidence | `@lingui/core` 6.13.0 `dist/shared/core.Ct0EJVMB.d.mts` (`I18n.load`, `loadAndActivate`, `activate`, `_`, `t`, `setupI18n`), `README.md`; current lingui preset and conformance adapter. |

### @vscode/l10n 0.0.18

| Field | Finding |
| --- | --- |
| Containers | One configured translation bundle for the current locale through `l10n.config({ contents, fsPath or uri })`; the key is the source message string or message descriptor (`message` plus args/comment). |
| Scope types | Process/module-global instance bundle; no namespaces, component scope, parent chain or locale fallback. |
| Default scope | `l10n.t(message, ...args)` returns the translated string from the configured bundle or the original message; no lookup path beyond the flat source string/id. |
| Selection | Runtime `l10n.config` loaded by the extension process/host; no scope option. |
| Block syntax | None. |
| Lookup order | Exact flat source message lookup in the configured bundle; no nested paths, locale fallback or namespace chain. |
| Ownership | One bundle for the process; the extension host/loader owns it. |
| Static readability | Literal message strings/descriptors are readable; the configured bundle and extension-host locale are runtime state. |
| Write behavior | Writes update extension l10n bundle files; no block insertion. |
| API consequence | Flat source-string keys, no layer or namespace; the conformance adapter covers message formatting only. |
| Evidence | `@vscode/l10n` 0.0.18 `README.md` and `dist/main.d.ts`; current vscode-extension preset and conformance adapter. |

## Capability comparison and core API surface

The survey separates invariants shared across runtimes from syntax, config and tree-dependent behavior that belongs in a preset or a documented divergence. The API consequence column in each phase is collected here and was used to settle D51 to D58.

| Concern | Common rule across runtimes | Differences seen in the survey | Core exposes / preset supplies |
| --- | --- | --- | --- |
| Message identity and layer | A message is identified by layer, host file set when it is file-local, namespace/path and locale. Shared messages read every file; a file-layer message is read only by its host files first. | vue-i18n and fluent-vue have component-local resources; a shared `src` block attaches to each referencing host, not to global; react-intl, ngx-translate and Angular providers use context or service scopes; fluent-react has only provider context; gravity-ui has keyset containers. | Core: `MessageLayer`, `Resource.layer`, `file`/`hosts` and `block`, `Resource.id` over path/block/locale/namespace, message identity by resource. Preset/finder: classify blocks/resources and host sets. Divergences: provider/context, service-tree and keyset/runtime scope where not static. |
| Containers and block location | Messages live in resources that may be files, SFC blocks, generated modules or inline objects; edits still address a source range or file location. | `<i18n locale>`, `<i18n global>` and `globalSFCScope`; fluent-vue `<fluent locale>` (no global attribute); generated modules in typesafe-i18n; gravity-ui keyset JSON; no blocks in fluent-react, ngx-translate, angular-localize, lingui, vscode-l10n or polyglot. | Core: `Resource.path`, `Resource.block`, source ranges, edit targets. Preset/finder: block tag, attributes, parsing and block layer hook (closed over preset config/root bundle data). Divergence: inline/runtime providers and conditional block activation. |
| Lookup and fallback | Resolution is evaluated per locale through a preset-ordered chain; core does not assume local-layer-per-locale before global for every runtime. | vue-i18n local composer completes its locale fallback chain in the file layer before the global composer; i18next resolves requested namespaces/`fallbackNS` outer and language hierarchy inner; next-intl has strict namespace subtrees; nuxt-i18n-micro resolves active route/index then fallback route/index chunks; svelte-i18n has sub-locale and `fallbackLocale`; Rails/i18next fallback is config-driven. | Core: lookup order, message resolution and locale-aware reachability over preset-supplied ordered steps. Preset data: locale fallback chain, namespace default/fallback/separators, route/chunk order and namespace path rules. |
| Namespace and key semantics | A key is an opaque spelling in a namespace or keyset; the runtime decides how separators and nested paths split it. | i18next uses namespace and key separators; next-intl resolves dot paths inside a namespace; next-international uses a flat dot prefix and `#` plural keys; react-intl and angular-localize treat dots as literal id characters; gravity-ui uses keyset names; laravel, ruby-rails and i18nice use root/path transforms; lingui/vscode-l10n use flat source ids. | Core: namespace/key separator data, prefix bindings and flat/nested key handling. Preset data: the exact separator, path/root transform and derived-key rules. There is no universal namespace runtime type in core. |
| Scope selection and call binding | A call reads the layer, namespace, prefix and block/resource its static binding selects; dynamic binding is conservative. | Literal `useScope` and block presence in vue-i18n; component block overrides in fluent-vue with root bundle matching; provider tokens in angular-i18next; Angular injector child services in ngx-translate; prefix/folder scopes in transloco; provider/context scope in React libraries; keysets in gravity-ui; view-path lazy lookups in Rails; view/route prefixes in nuxt-i18n-micro. | Core: `CallSpec.layer`, resolved usage binding with layer/file/namespace/keyPrefix/resource/block and fallback declaration for unknown bindings. Preset/scanner: parse bindings, options and project provider/route/root-bundle data. Divergence: tree or runtime-selected scope. |
| Write and block insertion | Core chooses the target by locale, namespace, layer, resource identity and host; the surface only applies the resulting plan. | New locales in vue-i18n may need `<i18n locale>`; fluent-vue needs `<fluent locale>`; global blocks and `src` blocks have distinct resource identities and owners; react-intl, angular-localize, lingui, vscode-l10n and polyglot write flat files; Rails and i18nice rewrite under a locale root; gravity-ui writes keyset JSON. | Core: target selection, identity, plan/stale checks. Finder/preset: block insertion, tag, attributes and format; format plugins: content edits; stock placement hooks: `resolveNew`/`resolveKey`. Ambiguous duplicates in global layer require resource identity. |
| Project config and discovery | Runtime facts come from literal project config, source syntax and runtime docs, not from a library hardcoded in core. | `i18n.toml` in cargo-i18n; `angular.json` in angular-localize; `globalSFCScope` and root Fluent bundle locales; i18next backend `loadPath`; Rails locale/fallback and i18nice `fallback`/`use_locale_dirs`; nuxt-i18n-micro `translationDir`; generated locale layouts. | Core: config hooks, resource patterns and `explain()` origins. Preset: read its own config fields and expose literal values as resource/scope data. Unverified runtime config stays documented. |
| Static readability and divergences | Static analysis claims only what literal source, layout or project config supports. | Component-tree `parent`, mixed-block `__i18nGlobal` activation, fluent-vue blocks when the root bundle configuration cannot be read statically, next-international scoped `#other` fallback bug, i18nice fixed plural thresholds, gravity-ui zero priority, React provider/context, Angular child-service/provider changes, nuxt-i18n-micro active route, dynamic options and composers returned from helpers are not static. | Core: conservative answers and no runtime evaluation. Preset/finder: project scans where syntax makes it readable. Conformance: named divergence entries with an issue, removed when the runtime agreement is fixed. |
| Runtime verification | Every observed runtime fact should become a Node conformance case with its package version; non-Node runtimes stay source-level evidence or fixture tests. | Existing cases cover lookup, syntax, placeholders, plurals, locale fallback, namespaces, keysets, routes, async loaders and fresh runtime state; Phase 1 added vue-i18n component scopes with tracked divergences in `test/conformance/support/divergences.ts`. Adapters cover base engines; remaining binding-specific cases, runtime version differences and non-Node runtimes are tracked in [#230](https://github.com/x18n-dev/x18n/issues/230). | Core: public API used by adapters. Test suite: adapters, fixtures, `.vue` scope cases and known divergences; `plans/05-builtins.md` lists aliases versus real bindings and missing Node-loadable adapters. |

Core exposes types and rules; presets supply data and hooks; built-in plugins parse, scan and edit one library's syntax; anything else is a documented divergence. This is the chain from the survey tables through D51 to D58.

## Implementation history

PR #212 recorded the survey, PR #213 recorded the decisions, and the follow-up API and preset work has landed:

- [#214](https://github.com/x18n-dev/x18n/pull/214) keyed resources by path, block, locale and namespace.
- [#215](https://github.com/x18n-dev/x18n/pull/215) added multi-host `file` layer resources for shared `src` blocks.
- [#216](https://github.com/x18n-dev/x18n/pull/216) selected each block's layer from preset data.
- [#217](https://github.com/x18n-dev/x18n/pull/217) addressed global resources by resource identity.
- [#218](https://github.com/x18n-dev/x18n/pull/218) inserted blocks through a finder hook.
- [#219](https://github.com/x18n-dev/x18n/pull/219) resolved messages through preset-ordered, locale-aware chains.
- [#220](https://github.com/x18n-dev/x18n/pull/220) carried the full call binding into extraction.
- [#221](https://github.com/x18n-dev/x18n/pull/221) invalidated block resources per changed file.
- [#240](https://github.com/x18n-dev/x18n/pull/240), [#244](https://github.com/x18n-dev/x18n/pull/244), [#245](https://github.com/x18n-dev/x18n/pull/245) and [#246](https://github.com/x18n-dev/x18n/pull/246) separated conformance layers, expanded and completed conformance coverage and added async fixture support.
- [#241](https://github.com/x18n-dev/x18n/pull/241), [#242](https://github.com/x18n-dev/x18n/pull/242) and [#243](https://github.com/x18n-dev/x18n/pull/243) fixed fluent-vue `src` blocks, same-locale fluent-vue blocks and svelte-i18n sub-locale fallback.
- [#248](https://github.com/x18n-dev/x18n/pull/248) added the static Vue component graph in the vue-i18n preset for parent scope, mixed block activation and legacy component options.
- [#252](https://github.com/x18n-dev/x18n/pull/252), [#253](https://github.com/x18n-dev/x18n/pull/253) and [#254](https://github.com/x18n-dev/x18n/pull/254) cached the Vue graph structure, resolved path aliases and legacy entries, and resolved static global components per query.
- [#255](https://github.com/x18n-dev/x18n/pull/255) resolved usage hosts from bindings only, and [#256](https://github.com/x18n-dev/x18n/pull/256) grouped keys, usages and reviews by message layer in the UI.
- [#258](https://github.com/x18n-dev/x18n/pull/258) narrowed Vue usage invalidation on source deletions and resource changes, and [#260](https://github.com/x18n-dev/x18n/pull/260) read fluent-vue root bundle locales statically and removed the `scope-fluent-vue-root-bundle-locale` divergence.

Core exposes only runtime-neutral layers, resource identity, resolution steps, call bindings and hooks. Presets own syntax, config, component graphs and derived-key rules. Unprovable tree or runtime scope stays a documented divergence.

## Follow-ups

- [#230](https://github.com/x18n-dev/x18n/issues/230): remaining conformance coverage (real framework bindings, missing cases and runtime version differences) and non-Node source-level evidence.
- [#259](https://github.com/x18n-dev/x18n/issues/259): later Vue component scope optimizations (cache `globalBlockActive` per component or script, widen the Vue SFC fast path with parity tests and add a focused target-file edit benchmark).
