# Install x18n in Zed without the extension registry

The x18n extension is not in the Zed extension registry yet. A pull request to
[`zed-industries/extensions`](https://github.com/zed-industries/extensions) is pending. Until it is merged,
install the extension from this repository as a dev extension.

This page goes away once the registry carries the extension. After that, open the extension page in Zed and
search for `x18n`.

## What you need

- Zed with extension API 0.7 (any recent stable release).
- Rust stable with the `wasm32-wasip2` target. Zed compiles the extension from source:

  ```sh
  rustup target add wasm32-wasip2
  ```

- Node.js 22 or newer (`node -v`). Zed runs the language server with its own Node when it can.
- `git`.

## Install

```sh
git clone https://github.com/x18n-dev/x18n
```

In Zed, run `zed: extensions` from the command palette, click **Install Dev Extension**, and pick the
`x18n/packages/zed` folder. Zed builds `extension.wasm` and loads the extension. You do not need to run a
build yourself. To check the build in a terminal first:

```sh
cd x18n/packages/zed
cargo build --release --target wasm32-wasip2
```

Zed keeps the build under the extension's work directory. Reinstall the dev extension after you update the
repository, otherwise Zed keeps running the old WASM.

When Zed asks for capabilities, allow:

- `npm:install`, so the extension can install `@x18n/lsp` into its work directory.
- `process:exec`, when you use the `npx` server source.

## Pick the language server

The extension runs `@x18n/lsp` and passes it the Zed settings. It picks the server in this order:

| Priority | Source | When |
| --- | --- | --- |
| 1 | `lsp.x18n.binary` | You set an explicit command |
| 2 | `node_modules/@x18n/lsp/bin.mjs` in the worktree | `useLocalServer` is true (default) and the project has the package |
| 3 | `npx -y @x18n/lsp@<serverVersion> --stdio` | `useNpx` is true and `npx` is on `PATH` |
| 4 | Extension-managed npm install | Nothing above applies |

The workspace package is the recommended source, because it pins the server per project:

```sh
npm install -D @x18n/lsp   # or: pnpm add -D @x18n/lsp
```

Use `@x18n/lsp` 0.1.5 or newer. Older versions reject the empty `workspaceFolders` list that Zed sends when it
opens a folder, and log `No workspace folder is open.` See [workspace folders](./workspace-folders.md).

## Settings

Add settings to the user settings or to the project's `.zed/settings.json`:

```json
{
  "lsp": {
    "x18n": {
      "settings": {
        "enabled": true,
        "useLocalServer": true,
        "useNpx": false,
        "displayLocale": "",
        "annotationMaxLength": 40,
        "codeLens": false,
        "showFlags": true
      }
    }
  },
  "inlay_hints": {
    "enabled": true,
    "show_other_hints": true
  }
}
```

`displayLocale` is the locale that hovers and annotations show. Empty means the source locale. `serverVersion`
pins the npm version for the `npx` and extension-managed sources, and defaults to `latest`. `enabled` applies to
one worktree, so you can keep x18n off in a project that does not need it.

Zed has no `x18n: Restart Language Server` command. Restart the language server for the worktree from the
command palette after you change settings.

## What works in Zed

The extension registers the server for JavaScript, JSX, TypeScript, TSX, Vue.js, JSON, JSONC, YAML, HTML,
Svelte and Astro. Zed exposes the server's features:

- Diagnostics, the same ones [`x18n check`](https://x18n.dev/surfaces/cli) reports.
- Hover on a key: its message per locale and a usage count.
- Go to definition, find all references, rename (F2), and completion inside translate calls.
- Code actions, including extracting a hard-coded string.
- Inlay hints, when `inlay_hints` is enabled. Zed has no in-place annotation mode, so a hint follows the key
  instead of replacing it.

## When something is off

- `zed: open log` shows the server's stderr. Look for the spawned command; the extension adds `--stdio` for
  `node` and `npx`.
- Run `x18n doctor` in the project when no locale resources are found.
- `No workspace folder is open.` points at an old `@x18n/lsp` or at a folder Zed has not finished opening.
  See [workspace folders](./workspace-folders.md).
- Code that reports problems in other editors and not in Zed usually means the server resolved from a
  different source. Check `lsp.x18n.settings` in `.zed/settings.json`, since project settings win over user
  settings.
