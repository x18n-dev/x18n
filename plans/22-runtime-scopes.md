# 22 - Runtime scopes and blocks (RFC)

**Status**: draft, request for discussion. Tracked in [#203](https://github.com/x18n-dev/x18n/issues/203). This document records the survey to run before changing the core scope and block APIs. The conclusions belong in this document and in [decisions.md](./decisions.md) once settled. Implementation bugs and immediate follow-ups stay in [21-local-messages.md](./21-local-messages.md).

## Context

[21-local-messages.md](./21-local-messages.md) introduced two message layers, `global` and `file`, and the lookup order of a file layer call: its own file first, then the global layer. PR #196 landed that model using `vue-i18n` as the first runtime with component-local messages.

That first implementation is provisional. It already shows Vue-shaped assumptions in places where the API should be runtime-neutral:

- `packages/core/src/project/planner.ts` writes `<i18n locale="...">...</i18n>` itself, hardcodes the `</i18n>` closing length, and falls back to the `'json'` format id. `core` must not know a library's block tag or a format id.
- `packages/builtins/src/finders/sfc-blocks.ts` computes one layer per component. It cannot represent a component that holds both a local block and a global block, and it ignores `<i18n global>` and `globalSFCScope`.
- `packages/builtins/src/presets/vue-i18n/index.ts` always returns `'file'` from its block layer callback, including cases where vue-i18n's real composer selection decides otherwise.
- The `src` block ownership rule in the plan and the code differ. A `src` file is meant to be a file layer only for one component that uses a local composer. The code only sees the component layer, which today is always `file`.
- Usage and unused attribution assumes the layer of a call is enough to know which message it reads. A component-local call can read its block in one locale and fall back to the global message in another locale, so reachability can depend on locale.
- Extraction chooses the target layer from a call spec's declared default, not from the layer of the actual call binding. Composition API local `t` can therefore be extracted into the global layer.

These are signs that the core API grew from one runtime's cases. Some of these will be fixed as bugs. The wider question is which concepts should be core, which values a preset supplies, and which behavior belongs in a built-in plugin.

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

## Questions to settle

- Does `file` remain the right layer name, or is a component or container layer a better neutral term once non-Vue runtimes are included?
- Should block layer selection be per block instead of per component? What is the smallest hook a locale finder or preset needs?
- Should core represent a block that belongs to the global layer, and if so how do queries, conflicts, writes and deletes address it?
- Should `Resource.file` remain the owner field, and how should a shared `src` container be represented?
- How should a call whose reachable layer changes by locale be modeled? A declared layer plus fallback reachability, a per-locale resolution, or a conservative answer?
- Should block insertion be a finder hook, a format hook or a separate capability? Core must only choose the target and ask for the edit.
- Which runtime quirks become documented divergences instead of core fields, for example component tree scope, composables returning composers or dynamic scope options?

## Relation to follow-ups and conformance

- [21-local-messages.md](./21-local-messages.md) keeps the layer model and the current stages.
- The runtime conformance suite ([#201](https://github.com/x18n-dev/x18n/issues/201)) compares x18n's static claims with real runtime behavior. Every runtime fact in this survey marked "observed" should be a conformance case with the resolved package version.
- Bug fixes that do not change the API can land before this survey, for example layer-aware delete fixes and cache keys.
- New core APIs for blocks, per-block layers or locale-dependent reachability should wait for this survey to finish or record an explicit reason to design ahead of it.
