# Codex Code Mode

Batch related reads, compare results across MCP servers, and return just the evidence you need. For example, ask for failure counts by service and one line number per log. The agent can answer without sending every matching line to the model.

The skill keeps simple tasks direct. For larger tasks, it can use Codex's JavaScript tool or a bundled Node.js file reader. The reader also works from a terminal or any agent that can run Node.js and pass JSON on stdin.

## Install

Use a local Codex client with the `codex plugin` command. The optional startup hook and file reader need Node.js 22.13 or later on `PATH`. No npm install is required.

Install directly from [skyvxl/codex-code-mode](https://github.com/skyvxl/codex-code-mode).

```sh
codex plugin marketplace add skyvxl/codex-code-mode
codex plugin add codex-code-mode@code-mode-tools
```

For a local install, extract the marketplace ZIP outside your project. From the folder containing this README, run `codex plugin marketplace add .` in place of the first command. Keep the extracted folder in place. Clients with a local plugin picker can also select **Code Mode Tools**.

Start a new session. Select the skill from the `$` menu or type `$codex-code-mode:codex-code-mode`. A standalone copy of the skill uses `$codex-code-mode`.

## Try it

> Count FAILED lines by service across the logs in logs/. Give one line number per file and list any skipped files. Omit the raw log text.

> Compare open issues and changes by ID across the two connected MCP servers. Report only unmatched IDs. Keep both services read-only.

> Find recurring build failures in these files. Limit concurrent reads to two, save a diagnostic trace, and compare the input and output sizes in bytes.

To try the reader without a model, run `node tools/measure.mjs` from the repository root. It creates sample logs in the system temp directory, checks the result, and removes the logs. Run `node --test` for the local test suite.

## Enable the optional startup hint

1. Open `/hooks` in Codex CLI. Review the [command](plugins/codex-code-mode/hooks/hooks.json) and [script](plugins/codex-code-mode/hooks/start.mjs).
2. If you trust this version, approve its `SessionStart` hook and start a new session.
3. Ask a question that spans several files or sources. The agent decides whether to batch the calls.

The hook adds a short hint when a session starts or its context is restored. It does not run before every tool call. Normal skill discovery works without it. Disable the hook in `/hooks` or set `CODEX_CODE_MODE_HINT=0` before starting Codex to suppress the hint. Review hook trust after updates.

## Use native JavaScript

Some sessions already expose JavaScript execution. If `codex features list` includes the experimental `code_mode` flag, you can try it for one interactive session.

```sh
codex --enable code_mode
```

The plugin leaves your feature settings unchanged. If the client or model lacks this tool, use direct calls or the [local reader](plugins/codex-code-mode/skills/codex-code-mode/references/runtime-api.md). The plugin uses existing MCP connections and needs no separate credentials.

## Files and privacy

Codex manages plugin installation and caching. The hook and default scans create no files in your project. The reader caches results in memory until it exits. With `"trace": true`, it writes diagnostic metadata to the system temp directory without source filenames or text. Delete traces after use. Codex and connected services may keep their own logs.

See [how it works](docs/design.md), [security boundaries](plugins/codex-code-mode/skills/codex-code-mode/references/security.md), [usage measurement](docs/measurement.md), and [publishing](docs/publishing.md).

## Uninstall

```sh
codex plugin remove codex-code-mode@code-mode-tools
codex plugin marketplace remove code-mode-tools
```

Skip the second command if you still use other plugins from this marketplace.
