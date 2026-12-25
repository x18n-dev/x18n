# 21 - Local messages

A component can hold messages that belong to it alone, and fall back to the project's shared messages. vue-i18n does this with `useScope: 'local'` and a `<i18n>` block. Today x18n has no place for such a message, so it reads every block as a shared one. That produces a wrong `x18n:key-conflict` and hides a real `x18n:missing-key` (issue #190).

This document settles the model, the lookup order, the user-visible behaviour of each case, the size of the change, and what it costs in performance. Where code and this document disagree after implementation, the code and its tests win, and this document gets fixed.

Names follow [glossary.md](./glossary.md). `scope` stays reserved for a region of source code.

## What is true today

Two indexes are built from two independent inputs, and only one of them knows where a message lives.

```text
  config.resources ──▶ discover (locale finders) ──▶ ResourceCandidate[]
                              │                        namespace: from the pattern, or undefined
                              ▼
  locale files / blocks ──▶ parse ──▶ index: messages[KeyString][locale][] = Message[]
                                                        ▲
  source files ──▶ scan (scanners) ──▶ UsageCandidate[]  │  usage resolved to KeyString
                        │              namespace: from `ns:key`, a Scope, `namespace.byFile`, or the default
                        ▼                                │
                    checks / diagnostics ────────────────┘
```

The left side knows a message exists but not who may read it. The right side knows who reads it but only through a namespace. A `<i18n>` block sits in the middle with no name on the left side, so `resource.namespace ?? config.namespace.default` gives it the default namespace.

Two consequences follow, and both are visible to a user:

- A block key and a shared key with the same spelling become one key, so they are reported as duplicates.
- A usage in the component resolves to the shared namespace, so a key that only the component's block has looks present.

One more thing to know before reading the cases. The resolve step rewrites a usage's key when a fallback namespace holds it:

```ts
// packages/core/src/project/usages.ts:152
if (key !== undefined && namespaced && !explicit && dynamic === false && !has(key))
  key = fallback.map(ns => keyOf(ns, text)).find(has) ?? key
```

So `t('buy')` in Footer becomes `Footer:buy`, then gets rewritten to `global:buy` if the source locale has that. It is a rename decided once, at scan time, not a lookup at read time. That is why a fallback can hide a mistake.

### Namespaces off by default

`namespaced` is a project-wide switch, not a config field:

```ts
namespaced = config.namespace.separator !== '.' && someResourceHasANamespace
```

- `separator` defaults to `'.'`, so out of the box namespaces are off and a namespace is folded into the key path (`home.title`, not `home:title`).
- With namespaces off, `namespace.byFile` is inert, and `namespace.fallback` does nothing.
- With namespaces on, a resource without a namespace takes `namespace.default`.

This is why the reporter of #190 had to write `separator: ':'` and `fallback: ['global']` before the manual workaround did anything.

## User cases

The same project as #190 under each setup. `en.json` holds `title`. Banner's block holds `title` and `buy`. Footer's block holds `title`. Footer calls `t('buy')`. At runtime Banner renders `Sale` and Footer renders the key with a not-found warning.

| Setup | Diagnostics | Runtime truth | Verdict |
| --- | --- | --- | --- |
| Default config, inline blocks | `x18n:key-conflict`: `title` 3 times in `en` | No conflict, three separate message sets | Wrong, and the real `Footer:buy` gap is silent |
| `namespace.byFile` only | Same as default | Same | Wrong: `byFile` does nothing while namespaces are off |
| `byFile` + `separator: ':'` + `fallback: ['global']` + `resources[].namespace`, inline blocks | `x18n:key-conflict` stays. No `x18n:missing-key` for `Footer:buy`, because the `global` bucket holds Banner's `buy` and the rename at scan time finds it | Still wrong at runtime | Wrong: the fallback hides the mistake instead of fixing it |
| Same config, blocks moved to `src` files | No conflict, `Footer:buy` is `x18n:missing-key` | Matches | Right, at the cost of one pattern and one `byFile` entry per component |
| This model, no config | No conflict, `Footer:buy` is `x18n:missing-key`, Banner's `title` shadows the shared one so the shared key may be reported `x18n:unused-key` | Matches | Right, and no config |
| A component uses `global` scope and its block repeats a key from `en.json` | One key, reported as `x18n:key-conflict` | The block value wins, so it is a real duplicate | Right |

Two rules fall out of the table:

- A key that a component's own block holds is not the shared key of the same spelling, and a usage in that component reads the block first.
- When the block does not hold it, the lookup continues in the shared messages. So a component-local key can be missing while the shared one exists, and that is a real diagnostic.

## The model

Two words carry the model.

- **Layer**: where a message lives, `global` or `file`. Every message has one.
- **File layer resource**: a resource whose messages belong to one or more source host files. A single-host resource sets `file`; a multi-host shared `src` resource sets `file: undefined` and `hosts: readonly string[]`; a resource on disk has no host.

A message is identified by `(layer, host set, namespace, path)`. A `Resource.id` is stable over `(path, optional block index, locale, namespace)`. The key string stays `ns:a.b.c`, because neither the layer nor the host enters it. Code keeps writing `t('buy')`.

The layer is a property of the **resource**, not of the usage:

- A `<i18n>` block belongs to the component that holds it: file layer. vue-i18n attaches a component's blocks only to a
  composer the component creates itself (`local`): `global` merges only `<i18n global>` blocks and otherwise uses the
  global composer, and `parent` returns the nearest ancestor's composer before registering the component's own block. A
  block therefore never merges into the shared messages.
- `useScope: 'parent'` resolves a call to the nearest ancestor component's composer (an ancestor with a local scope),
  and to the global composer when no ancestor has one (`NOT_FOUND_PARENT_SCOPE` in dev). A component with `parent` scope
  creates no composer of its own, so its own block is not registered and stays an unread message set of its file. The
  vue-i18n preset builds a static component graph from SFC imports and template component usage: when that graph is
  complete, a `parent` call binds to the nearest ancestor file layer whose component registers a local composer, and
  otherwise it reads the shared layer conservatively.
- `global` and `isolated` never register the component's own block either, so its messages stay the component's own and
  a call on those scopes reads another composer instead, which leaves the block unused. That is the truth.
- A locale file on disk is always a global layer resource.
- A block that reads its messages through `src` is a file layer resource owned by every component that references it. A
  shared `src` file with several hosts stays file layer with an owner set; it never becomes global. Only an explicit
  global block (`<i18n global>`) or compiler `globalSFCScope` produces a global resource.

The rule also settles today's unstable behaviour, where the first referencing component wins and the winner depends on directory order.

The layer has to be decided at discovery, before scanning, because the two sides must agree and the index is built before usages exist. That does not need a second pass: the preset owns one judgement function, the SFC finder calls it on the text it already parsed, and the scanner calls the same function when it reads the composer call. Core carries the result and never reads library syntax.

A call spec declares where its layer comes from and what it defaults to (`CallSpec.layer`): the option that names the scope, the values that mean the file layer, and the layer when that option is absent. A library with no option at all, such as fluent-vue, declares only the default. A usage whose file holds no file layer resource is a global usage whatever its call declared, because there is nothing for it to read first.

A usage carries its own layer, because one file can call both composers. Lookup order, first match wins:

1. When the usage is on the file layer: the messages of its own file.
2. The global layer, in the order namespaces already have today: the key's own namespace, then `namespace.fallback`.

```text
  t('buy') in Footer.vue
        │
        │ which layer is this call?   preset reports, core decides
        ├── global ─────────────────────────────────▶ global layer + namespace chain
        │
        └── file ──▶ does Footer.vue's block hold `buy` ?
                       ├── yes ──▶ that message
                       └── no ───▶ global layer + namespace chain
                                     ├── yes ──▶ that message
                                     └── no ───▶ x18n:missing-key
```

Layers and namespaces are orthogonal. A project can have file layer resources with namespaces and global resources without one. The layer does not become a namespace, and no prefix is invented, which is what keeps `t()` calls and key strings unchanged.

## Index

One table becomes two. A file layer message lives in the table of its host file, never in the shared table.

```text
  global:  messages[KeyString][locale]        = Message[]
  file:    messages[hosts][KeyString][locale] = Message[]   (hosts is one or more owner files)
```

The two tables share the same `Message` objects, so this is one extra index level, not a copy. A multi-host resource has an owner set; lookup for a usage in any owner file finds the same resource. Only components with blocks get a file row. Lookup is two map reads, never a scan over resources.

## Writes

Planning picks a target per `(locale, namespace, layer, file?)`.

```text
  plan: set 'buy' in en, from a usage in Footer.vue
        │
        ├─ does the message exist already?  ── yes ──▶ edit it where it lives
        │
        └─ no
            ├─ usage is file layer, the host file has a block for `en` ──▶ add to that block
            ├─ usage is file layer, no block for that locale       ──▶ decision (see Open questions)
            ├─ usage is global, a resource has the namespace        ──▶ add there
            └─ otherwise ──▶ the first resource of the locale, or a decision
```

A rename that moves a message between layers changes its identity in every locale. It is refused when the target already holds the key, the same rule a namespace change follows today.

`x18n extract` writes into the layer of the file it edits, unless the key it reuses already lives in the shared messages.

## Identity outside the code

Two consumers need different things, and keeping them apart avoids inventing strings.

| Consumer | Needs | Form |
| --- | --- | --- |
| Resolution, hover, completion, go to definition | the caller's own file, already known | implicit, `(file, key)` |
| UI, agents, baseline, reviews, `--json` | a reference that crosses files | explicit, `{ file?, namespace, path }` or `{ key, file? }` |

So file layer messages need a serializable identity, but it never enters the key string. Resolution answers "is this key defined for this caller", reporting answers "which message is this".

## Diagnostics and surfaces

A diagnostic still names one key and one location, and the location already points at the block. What changes is which message a location resolves to, and whether a shared key is reported unused.

| File | Effect |
| --- | --- |
| `.x18n/check-baseline.json` | Identity gains the file, so two spellings in two layers no longer collide |
| `.x18n/reviews.yml` | `threads`, `sources`, `machine` are keyed by the same identity |
| `x18n.d.ts` (typegen) | Covers the global layer only. A local block is outside the library's own global type |
| `x18n check --json`, LSP `x18n/*` | Additive fields. Existing fields keep their names |

`Project` gains an optional file on the queries that address one message: `get`, `message`, `lookup`, and `keys` through `KeyQuery`. Without the file, a query sees the global layer, which is what every caller wants today. `file` always means the layer's host file, while `path` keeps meaning the source file a usage was found in.

## The size of the change

Ordered by dependency. A group cannot start before the one above it lands.

| # | Area | Work |
| --- | --- | --- |
| G1 | Domain model | `Resource` gains `layer` and `file`, `Usage` and the plugin candidate types gain `layer` |
| G2 | Index | The message index splits into two levels, `parents` and key lookup follow, `hasKey` takes a file |
| G3 | Resolve | The scan time rewrite at `usages.ts:152` gives way to a layer kept until lookup. `namespace.fallback` keeps its i18next meaning and stacks with the layer |
| G4 | Analysis and checks | Dependency versions gain the layer, `undefinedUsages`, `unused` and coverage follow, `CheckContext` can tell two messages with one spelling apart. `x18n:key-conflict`, `x18n:unused-key` and coverage must enumerate identities, not bare keys: once a block leaves the global table, a bare-key pass stops seeing it and a real duplicate or a dead key goes unreported |
| G5 | Planner | Target selection and `relativePath` gain the layer. New: inserting a `<i18n>` block for a locale the component does not have yet |
| G6 | Plugins and presets | `CallSpec` declares where the layer comes from and what it defaults to. vue-i18n reads `useScope` with `local` as the file layer and `parent` as a shared call; nuxt-i18n inherits it; fluent-vue has no option and defaults to `file`; `sfc-blocks` applies the `src` rule |
| G7 | Surfaces | `KeyQuery.file`, optional file on the four `Project` queries, baseline and review identity, LSP hover and completion, UI key tree, `--json` fields |
| G8 | Tests and bench | Fixtures for both layers and mixed scope, a bench fixture with blocks, doc updates |

The bulk sits in G2 and G4, because every key lookup passes through them.

## Performance

The budgets are those of [15-quality.md](./15-quality.md): 5000 source files, 4 locales, 3000 keys.

| Scenario | Budget | Effect |
| --- | --- | --- |
| `x18n check` cold | < 10 s | One more index level, O(messages) |
| `x18n check` warm cache | < 2 s | The cache key gains a dimension |
| LSP: re-scan of one changed file | < 50 ms | At risk, see below |
| LSP memory | < 300 MB | Only components with blocks get a file row |
| UI: first render with 3000 keys | < 500 ms | `keys()` merges two tables, still linear |

Lookup costs one extra map read, only for calls on the file layer. Memory grows with the messages a block holds, which is small next to the shared catalogue. Both are constants, not new orders.

Two things must hold:

- **Invalidation stays per file.** Analysis recomputes from dependency versions. A block change MUST invalidate the file's own table and the keys it touches, not the whole analysis. Without that, the 50 ms budget is gone.
- **Preset usage bindings are project-dependent.** A call can bind to another file's layer through `bindUsage`, and the binding records the source files it depends on through `UsageBinding.dependencies`. A change or deletion re-resolves only usages whose bound target or dependency changed or disappeared. The Vue component graph token changes on added parent edges, config changes and potential-target changes, while component import candidates, including unresolved imports, join the binding dependencies; parsed SFC entries stay cached per file. Global-only resource edits keep resolved usages except those whose resolution consulted key presence. Each component script caches `globalBlockActive` across its global blocks. The SFC fast path covers named imports, aliases and ordinary statements, with parity tests against the full parser, and the benchmark measures an edit to a bound target component.
- **The bench fixture covers the file layer.** It writes local blocks, shared `src` blocks, a duplicate same-locale block and a global block. The target-edit scenario measures an edit to a component bound by a parent-scope usage.

One implementation rule: lookup is two map reads. A loop over the resources of a locale inside a read path would break the UI and completion budgets at once.

## Decisions

| # | Decision | Reason |
| --- | --- | --- |
| D1 | The layer is a resource property, decided at discovery | vue-i18n attaches a component's block only to a composer the component creates (`local`, `isolated`), so the block is that file's messages; a `parent` call reads an ancestor's composer instead of its own block |
| D2 | One preset-owned judgement function, used by finder and scanner | Keeps the two sides consistent without a second pass, and keeps library syntax out of core |
| D3 | No prefix, no synthetic namespace | Keeps `t()` calls and key strings unchanged, and avoids stripping prefixes on every surface |
| D4 | Optional `file` on the four `Project` queries, `file` on `KeyQuery` | Additive. A query without a file sees the global layer, which is today's meaning |
| D5 | A `src` block belongs to every referencing component as a file layer resource; multiple hosts never become global (updated by D54) | Matches vue-i18n and fluent-vue compiling `src` per host. Also settles the current first-referencer-wins behaviour |
| D6 | Stage 0 (`byFile` naming a block) is rejected | It only works with a documented precondition the tool cannot check, and S1 replaces it |
| D7 | `namespace.byFile` keeps its meaning and does not become a layer source | One file can have both a layer and a namespace, and i18next projects use the second without the first |

## Stages

### Stage 1 - read path (landed)

G1 to G4, plus the parts of G7 that read. `check`, LSP diagnostics, unused and coverage become right, and writes stay on today's logic.

Exit criteria: every row of the user case table, with no config, on the source locale and on a target locale.

### Stage 2 - write path (landed)

G5 and the rest of G7. New messages land in the right layer, a rename across layers is planned or refused, and baseline and review identity follow.

### Stage 3 - read `useScope` per call

The part of G6 that reads the composer per call: literal options, defaults per library, and a readable fallback, on top
of the component-level reading that stage 1 already has.

## What landed

Stage 1 and stage 2 are in, on the vue-i18n preset, with the surfaces that read and write a message.

- The layer reaches a resource through the finder and a usage through the scanner. It is read from the composer option
  (`useScope`) declared on the call spec, and a value that cannot be read statically stays `global`.
- A template key attribute (`<i18n-t keypath>`) reads its template owner's composer: the owner's local block when the
  component registers a local composer, else the nearest ancestor local block, and the shared layer otherwise.
  `scope="global"` reads the shared layer, and an unreadable scope stays on the shared layer.
- The index holds one table for the global layer and one per source file. Lookup for a file layer usage is its own
  table, then the global one.
- `x18n:key-conflict` groups by identity, so a duplicate inside one component is still reported and a block no longer
  collides with a shared key of the same spelling.
- `x18n:missing-key` follows the layer. This closes issue #190: a local block no longer shadows a real gap and no longer
  invents a conflict.
- A Vue template now sees the composer its script declares. Before this, a factory's namespace and prefix did not reach
  template expressions at all, so `t()` in a template was always the global, unnamespaced call.
- The planner writes a file layer message into the block that owns it, and inserts `<i18n locale="...">` into the
  component when it has no block for that locale yet.
- `get`, `message`, `lookup`, `messages` and `keys` take the owning file, and the baseline, the review file, the LSP and
  the UI key tree carry the same identity.
- The edit surfaces take it too: `x18n set|delete|apply|review --file`, `review mark-fresh --file`, the UI route and
  edit ops, the MCP tools, and the LSP commands. `x18n/keyAt` and the hover links carry the file under the cursor, so the
  editor commands review and edit a block message in its own layer.
- History is per layer: `history`, `valueAt`, the UI's change groups and the hover name the file. A block that reads a
  `src` file has that file's history under the component that owns it; an inline block has none.
- `x18n extract` writes a new message into the component's own layer when the call it writes reads it, and into the
  shared messages otherwise. A new block takes the format of its `lang`.
- A discovery answers a change for the files it names (`FinderContext.changed`), so an edit to one component no longer
  reads and parses every other component. The bench fixture, which gives one in ten components a local block, is
  versioned, and the regression gate only speaks when both sides ran the same fixture version.

The budgets of this document hold with that fixture, measured in CI on both sides of the gate.

Known limits:

- Coverage counts a key once, whoever holds it: a key that a block and the shared messages both hold is one row, and its
  `missing` and `outdated` lists name the key, not the layer. Coverage treats a message as present in a locale when
  either layer has it. Diagnostics still ask each message layer separately, so `missing-translation` and
  `stale-translation` report the layer that lacks the message or went stale, and `review mark-fresh --file` clears
  that layer's stale record.
- `unused` is per message: the layer nothing reads is reported, with the file in the diagnostic and in the delete it
  offers. A dynamic, subtree, derived or referenced key still marks every layer of the spelling as used, because those
  reach a key without naming its layer.
- A block always reads as the component's own message set; the composer a call reads follows `useScope`, and a value
  that cannot be read stays `global`. A `global` block is a resource only when its component's static composer setup
  activates it (an explicit global composer, default global scope without a local block, or the legacy mixin); a
  `global`, `isolated` or `parent` block is reported unused when nothing else reads it.
- An inline block has no history (its position in old file versions is unknown), so it is absent from the change groups
  and the hover's changed marks. Coverage's `outdated` stays per key, even when only one layer is stale.
- The Options API instance is read from statically detectable entry files that call `createI18n`. Entry files come from
  common paths, external `type="module"` scripts in `index.html` and static Vite `build.rollupOptions.input` / top-level
  `input` values. Root components and SFC imports follow statically readable tsconfig/jsconfig `paths`/`baseUrl` (local
  `extends`/`references`) and Vite `resolve.alias` values, including legacy root imports through those aliases. Malformed
  or unsupported config shapes, conflicting alias definitions and inline-only HTML entries keep path aliases or entries
  opaque. Entry files also contribute static `app.component('Name', ImportedComponent)` registrations for globally
  registered tags. A project that builds its instance or root somewhere else keeps the conservative reading: a `$t`
  call in a component with a block is then a shared call.
- `useScope: 'parent'` calls resolve through the static component graph where the queried component chain is complete,
  including statically registered global components. An unrelated unknown tag in another component does not disable the
  chain. Dynamic components, dynamic or unreadable global component registration, router views, mixins, runtime composer
  options and unreadable path alias config leave the call on the shared layer conservatively, so a key that only an
  ancestor's local block holds is reported missing there. A parent-scope component's own `<i18n>` block is never read
  (vue-i18n does not register it).
- The resource index is rebuilt as a whole when one of its blocks changes, so the cost of a block edit follows the size
  of the project rather than the size of the file.

## Non-goals

- No evaluation of runtime values. A composer received from a composable, a variable, or an object built at runtime is not read.
- No runtime component resolution. The preset tracks static SFC imports and template component usage for parent scope,
  mixed block activation and legacy component options, while dynamic components, router views, mixins and runtime
  composers stay conservative divergences.
- No custom named scope that another file can address by name. Every library that offers that shape does it with a namespace, which already exists.
- No change to the `src` rule beyond D5 and the multi-host update in D54.

## Open questions

1. **A locale with no block.** Settled: the planner inserts `<i18n locale="de">` into the component, so the message stays with the component that reads it. A separate file would be dead at runtime, the global layer would change what the component resolves, and a warning would leave the work to the user. A component that reads its messages through `src` still gets an inline block, placed after its last inline one (`src` blocks keep their own files), and a project with no format to write the block stops the plan with `No format for resource <component>`.
2. **A component that mixes scopes.** Recommended: the block is file layer, the global calls resolve as shared, and a shared key missing for them is reported.
3. **A composer returned from a composable.** vue-i18n takes the local messages of the component that calls the composable, not of the composable's file. A call site outside the component file will be attributed to the wrong file. Recommended: mark it unreadable, resolve it as shared, and document the limit.
