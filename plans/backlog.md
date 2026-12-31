# Backlog

The single queue of unfinished work. Plan documents own design and decisions, GitHub issues own intake and discussion, and a tracking or release-gate issue only links back to rows here.

Status values: `doing`, `ready`, `blocked`, `parked`. Ready rows are ordered by priority. IDs are stable references for tracking and release-gate issues. Remove a row in the PR or change that completes it; do not reuse its ID.

| ID | Status | Priority | Task | Next step | Design / links |
| --- | --- | --- | --- | --- | --- |
| B1 | doing | P0 | Async concurrency, caching and lifecycle hardening | Review and split #247 by package, rebase on main, land it, and decide whether to keep reproducible TLA-ts models | [#247](https://github.com/x18n-dev/x18n/pull/247) |
| B3 | ready | P0 | Release v0.4.0 | After B1 and B2, open the release-gate issue with blockers, check release notes, tag and publish | [CONTRIBUTING.md](../CONTRIBUTING.md) |
| B4 | ready | P1 | Typegen (M13) | Split into plugin typegen hook, preset augmentations, CLI `typegen`, `typegen-stale` check and LSP regeneration | [18-typegen.md](./18-typegen.md), [06-cli.md](./06-cli.md) |
| B5 | ready | P2 | Translation states in formats | Add `state` to `set` and `MessageOp`, write `needs-review` in XLIFF/PO, and write `reviewed` on approval | [20-translation.md](./20-translation.md), [12-reviews.md](./12-reviews.md) |
| B8 | ready | P2 | Audit M15, M16 and M18 status | Compare current presets, formats, editor docs and DevTools with plans/05 and plans/09, record only residual gaps, and decide official Zed support in #52 | [05-builtins.md](./05-builtins.md), [09-ui.md](./09-ui.md), [#52](https://github.com/x18n-dev/x18n/issues/52) |
| B9 | blocked | P2 | MCP prompts `translate`, `review` and `extract` | Unblock when devframe supports MCP prompts (D31) | [10-agents.md](./10-agents.md), [decisions.md](./decisions.md) |
| B10 | blocked | P2 | Test the TS 7 `registerLspMiddleware` path | Wait for the TS 7 API to ship, then add the VS Code test | [08-vscode.md](./08-vscode.md) |
| B11 | parked | P2 | DeepL and Google translators | Add as plugin translators with recorded-response tests when there is demand | [20-translation.md](./20-translation.md) |
| B12 | parked | P2 | Translation surfaces in LSP, VS Code, UI and MCP | Add `x18n/translatePlan`, `x18n/translate`, the VS Code client translator, UI panel and `x18n_translate` | [20-translation.md](./20-translation.md) |
| B13 | parked | P2 | More machine translation checks and glossary matching | Consider `leaked-instructions`, `placeholder-like`, `number-mismatch`, `length-ratio`, `glossary-term`, `max-length`, and glossary `match`/`accept` | [20-translation.md](./20-translation.md) |
| B14 | parked | P2 | Plural expansion for derived plural keys | Emit one item per CLDR category the target needs from the nearest source form | [20-translation.md](./20-translation.md) |
| B15 | parked | P2 | Translation matches hints | Show existing translations of the same source under other keys as hints | [20-translation.md](./20-translation.md) |
| B16 | parked | P2 | Docs localization | Land staged locale routing and generation first, then add translations per locale | [#210](https://github.com/x18n-dev/x18n/issues/210), [#85](https://github.com/x18n-dev/x18n/issues/85), [16-docs.md](./16-docs.md) |
| B17 | parked | P2 | In-browser workspace and docs playground (M14) | Browser host, worker, WASM scanners, `local` backend, docs `/play` and `/demo` | [09-ui.md](./09-ui.md), [16-docs.md](./16-docs.md) |
| B18 | parked | P2 | i18n-ally upstream example parity tests | Run parity fixtures against the upstream example projects beyond existing tier 1 fixtures | [13-migration.md](./13-migration.md), [15-quality.md](./15-quality.md) |
| B19 | parked | P2 | Cold-start lazy loading | Profile cold `check` startup, then lazy-load `yaml`, `@vue/compiler-sfc` and other heavy modules only when needed | [15-quality.md](./15-quality.md), [decisions.md](./decisions.md) |
| B20 | parked | P2 | Reproducible TLA-ts models for remaining state machines | If #247's method is kept, commit models and a pinned run command for high-risk state machines, outside the required CI gate | [#247](https://github.com/x18n-dev/x18n/pull/247) |
| B21 | parked | P2 | W3C Message Resources support | Revisit when the specification matures | [#173](https://github.com/x18n-dev/x18n/issues/173) |
| B22 | blocked | P2 | Switch LSP UI server back to `createDevServer` | After devframe releases `getStorageDir`/`register` support, bump devframe, remove the temporary `initDevframe` helper in `packages/lsp/src/ui.ts`, and keep the #286 tests | [#281](https://github.com/x18n-dev/x18n/issues/281), [#286](https://github.com/x18n-dev/x18n/pull/286), [devframes/devframe#546](https://github.com/devframes/devframe/pull/546) |
| B23 | ready | P2 | JS scanner recovery after syntax errors | Keep usages from a file with an unclosed call or string (`t('greet', {`, `t('app.`) so completion and signature help survive while editing; consider parser error recovery or reparse of the enclosing call | [07-lsp.md](./07-lsp.md) |
| B24 | ready | P2 | Signature help anywhere inside JSX translate elements | Record the call range of JSX usages such as `FormattedMessage` so signature help also triggers on `id="..."` and other element positions, matching translate calls | [07-lsp.md](./07-lsp.md) |
| B25 | ready | P2 | Move placeholder type hints onto placeholder syntaxes | Expose a type hint on `PlaceholderSyntax` so `paramsOf` no longer special-cases the `x18n:icu` syntax id in core | [03-plugins.md](./03-plugins.md), [07-lsp.md](./07-lsp.md) |
