# 15 - Quality

## TypeScript

`tsconfig.base.json` sets, for every package:

```jsonc
{
  "strict": true,
  "noUncheckedIndexedAccess": true,
  "exactOptionalPropertyTypes": true,
  "noImplicitOverride": true,
  "noFallthroughCasesInSwitch": true,
  "verbatimModuleSyntax": true,
  "isolatedModules": true,
  "moduleDetection": "force",
  "module": "preserve",
  "moduleResolution": "bundler"
}
```

- Library packages (`core`, `builtins`, `node`, `cli`, `lsp`, ui node side) add `isolatedDeclarations: true`, so every export has an explicit type and tsdown can emit declarations fast.
- Cross-package imports resolve to source through `paths` in `tsconfig.base.json`, so typecheck needs no build.
- The Nuxt app typechecks with `nuxt typecheck` (vue-tsc) on top of the same base options.
- Rules from the workbench apply: no `any`, `unknown` or `object` in public signatures; parse at boundaries with valibot; `as` only with a reason comment; `satisfies` over widening annotations.
- Type tests (`expectTypeOf` in `*.test-d.ts`) cover `defineConfig`, `definePlugin`, `definePreset`, config id autocompletion through declaration merging, and RPC function types.

## Tests

| Layer | How |
| --- | --- |
| core | Memory host. Unit tests for key model, locale info, config resolution, plugin order, edit planner. |
| builtins | Per plugin. Formats: parse, edit round-trip tests that assert unchanged bytes outside the edited range. Scanners: inline fixtures with expected usages. |
| presets | **Fixture projects** under `test/fixtures/<preset>/`, ported from i18n-ally examples. Each has an expected snapshot of `explain()`, keys, usages and diagnostics. |
| node | Temp dirs; config loading for every file type; watch events. |
| cli | Run the built binary on fixtures; snapshot `--json` output, `x18n check` pretty output and exit codes. |
| lsp | In-process connection over streams; one stdio smoke test. |
| ui | Component tests where logic lives in the UI; Playwright e2e for the dev server (including auth refusal) and the static build on one fixture; local mode in 1.x. |
| vscode | `@vscode/test-electron` e2e: activation, in-place decorations, rename on a typed key literal reaches x18n while tsserver is active, references without duplicates, UI panel. |
| API | tsnapi snapshots per published package. |
| conformance | Private test workspace under `test/conformance/`. Every case carries a normative expected result; the suite asserts two layers independently: x18n equals the expected result (correctness) and x18n equals the real runtime observation (fidelity). Failures name the layer (`x18n bug`, runtime drift or stale expectation) and print both observations. Baseline runtime versions are pinned exactly in the `runtime` catalog. The suite does not run a cross-runtime feature matrix; runtime version differences are tracked in [#230](https://github.com/x18n-dev/x18n/issues/230). `pnpm test:conformance` runs only this project. Intentional differences are listed with a reason, the expected-matching side and an issue in `test/conformance/support/divergences.ts` and are asserted to still differ. |

Test behaviour, not implementation: assert outputs and file contents, avoid module mocks; the host interface is the seam.

Runtime conformance packages live in the `runtime` pnpm catalog and the private `@x18n/conformance` workspace package, never in published packages. Tested baselines are listed in [05-builtins.md](./05-builtins.md#runtime-conformance). Adapters use the runtime's own parser and Node entry; a mismatch or a passing known divergence names the case, runtime version and both observations. Fixture resources may be static data or async loaders. `createRuntime` settles fixture loaders, async adapter creation and an instance's `ready` promise before steady-state comparison, and `render`/`has` may return promises, so adapters such as `svelte-i18n` can load locales through the runtime's own async loader. Where a runtime exposes no presence query (`@vscode/l10n`), the adapter reads the bundle configured for the runtime and records the approximation beside it. Baseline versions are pinned exactly so upgrades are deliberate; runtime version differences are tracked in [#230](https://github.com/x18n-dev/x18n/issues/230).

## Performance budgets

These are the 1.0 bar. They are measured in CI on a generated fixture (5,000 source files, 4 locales, 3,000 keys) with a benchmark script, tracked from M3 and gated from M11. CI fails on a regression of more than 20% against the main branch, compared only when both sides ran the same fixture version: a change to the fixture is a new version, and numbers from another workload say nothing.

| Scenario | Budget |
| --- | --- |
| `x18n check` cold | < 10 s |
| `x18n check` warm cache | < 2 s |
| LSP: re-scan of one changed file and diagnostics publish | < 50 ms |
| LSP: re-scan of one changed block and diagnostics publish | < 100 ms |
| LSP: edit to a bound target component and diagnostics publish | < 100 ms |
| LSP: memory for the fixture | < 300 MB |
| UI: first render of `/keys` with 3,000 keys | < 500 ms after data arrives |

## Gates

Before every PR: `pnpm lint && pnpm knip && pnpm test && pnpm typecheck && pnpm build`. Commits and PR titles follow Conventional Commits.
