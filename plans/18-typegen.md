# 18 - Typegen (1.x)

Generated TypeScript types for keys and message parameters. Typegen is opt-in, for TypeScript projects only, and ships after 1.0 (M13). The design is settled now so 1.0 does not block it.

## What it generates

- x18n builds the messages type itself from the merged source-locale global view. That works for every format and layout: YAML, PO, multi-file namespaces, Vue `<i18n>` blocks. `typeof import('./en.json')` covers none of these.
- Each preset emits that type as the library's own augmentation, through the plugin `typegen` hook:

| Preset | Augmentation |
| --- | --- |
| `i18next`, `react-i18next`, `svelte-i18next`, `angular-i18next`, `i18next-shopify` | `CustomTypeOptions['resources']` (per namespace) |
| `vue-i18n`, `nuxt-i18n` | `DefineLocaleMessage` |
| `nuxt-i18n-micro` | `@i18n-micro/types` `DefineLocaleMessage` (flat key properties) |
| `next-intl` | `AppConfig['Messages']` |
| `react-intl` | `FormatjsIntl.Message['ids']` and `MessageArguments` |
| `lingui` | `@lingui/core` `Register['messageIds']` |

- Message parameters are typed from placeholder syntax where the library accepts typed params:
  - `{name}` becomes `string | number`
  - ICU `{count, plural, ...}` and `{count, selectordinal, ...}` become `number`
  - ICU `{gender, select, male {...} female {...} other {...}}` becomes `"male" | "female" | "other"`
  - `{d, date}` and `{d, time}` become `Date`
  - `{n, number}` becomes `number`

  Placeholder syntaxes own the parameter type hint through `PlaceholderSyntax.paramType`, and core defaults to `string | number`. Libraries that cannot take typed params get keys only. When a library infers parameters from literal values (i18next), leaves are emitted as literal types; otherwise as `string`.
- Every built-in target also exports library-independent `MessageLocale`, `MessageKey`, `MessageNamespace` and `MessageParams<K>` types for custom wrappers, props and tests. `MessageKey` holds canonical keys, `MessageNamespace` is `never` without namespaces, and `MessageParams<K>` is `never` for messages without parameters.
- Other presets get typegen later through the same hook. YAML plugins can name a typegen target.

## Scope boundary

- The generated declarations are module augmentations shared by the whole TypeScript program. TypeScript has no file-level or call-level scope for them, so typegen cannot express x18n scopes, `keyPrefix`, route scopes, component scopes or file-layer messages.
- `TypegenData` contains only source-locale global-layer keys. File-layer local keys and scoped prefix overrides are not emitted.
- A global key remains TypeScript-valid inside a file or component whose x18n scope resolves keys differently, even when x18n reports that usage as out of scope or undefined. A local-only key is absent from the generated type, so strict libraries reject it in TypeScript while permissive libraries accept it without key completion.
- Parameter types also come from the global layer. A local message that shadows the same key with different placeholders is not reflected in TypeScript.
- x18n `check` and the LSP remain the authority for scope legality and scoped parameter mismatches. Typegen covers global key existence, parameter shapes and the library-native namespace ranges that TypeScript can see.
- Scoped TypeScript checking needs a different design: generated per-scope helper modules or wrappers that application code imports explicitly, since global declaration augmentation cannot vary by file or scope.

## Setup

```ts
export default defineConfig({
  typegen: true, // or { output: 'src/x18n.d.ts' }
})
```

- Output is one file, `x18n.d.ts` at the project root by default, **committed to git**, so plain `tsc` works in CI without running x18n first.
- In projects without `typescript` or a tsconfig, `typegen` is ignored with a notice.

## When it runs

| Trigger | Behaviour |
| --- | --- |
| `x18n typegen [--watch]` | Writes the file; `--watch` regenerates on resource changes. |
| LSP | Regenerates (debounced) whenever a source-locale resource changes, including edits from rename, the UI or agents, so editor types follow. |
| `x18n check` | The `typegen-stale` check (error in `recommended`) fails when the committed file is out of date. |

## Interaction with rename

Typed keys make tsserver accept rename on key literals. The VS Code coexistence strategy in [08-vscode.md](./08-vscode.md) keeps x18n's rename in charge. After a rename, the LSP regenerates `x18n.d.ts` in the same `WorkspaceEdit`, so types and files stay in sync.

## Implementation

- `definePlugin` plugins expose `typegen: TypegenTarget` (`id` plus `emit`). The first target wins, or a plugin can name another plugin's target id as a string, which is how a YAML plugin picks a preset target.
- Core builds `TypegenData` from the source-locale global layer: project locales, full key, namespace, path, leaf value and placeholder params. The target only renders the `.d.ts` source. Parameter types come from `PlaceholderSyntax.paramType`.
- Preset targets ship for `i18next`, `react-i18next`, `svelte-i18next`, `angular-i18next`, `i18next-shopify`, `vue-i18n`, `nuxt-i18n`, `nuxt-i18n-micro`, `next-intl`, `react-intl` and `lingui`. i18next leaves are literal strings grouped by namespace. next-intl also uses literal leaves so use-intl's `ICUArgs` infers params. react-intl emits `Message.ids` and `MessageArguments` for placeholder params. vue-i18n uses `string` leaves because its `DefineLocaleMessage` has no typed-param hook. `nuxt-i18n-micro` emits flat key properties in `@i18n-micro/types` `DefineLocaleMessage`, and Lingui emits `Register['messageIds']`; both are key-only targets.
- `Project.typegen()` returns the path, generated content, current file text and stale flag. `Project.writeTypegen()` writes when stale. `Project.typegenAfter(ops)` previews a rename or delete for the LSP rename edit.
- When a project has no `tsconfig*.json` and no `typescript` dependency in `package.json`, `typegen` stays off and logs a warning.
