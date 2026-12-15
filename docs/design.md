# How Code Mode works

[Claude Code](https://code.claude.com/docs/en/code-mode) has an experimental mode that lets the model write JavaScript to call tools within a session. One script can perform independent reads, use one result in a subsequent call, and return a filtered response to the model. This can reduce intermediate model calls when the model would otherwise inspect each result separately. Anthropic enables it with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`. Its documentation describes separate limits on session resumption, approvals and background tasks. These settings apply to Claude Code.

In Codex, batch reads when a clear rule determines the next action. If each step needs a user decision or fresh interpretation, keep the steps separate.

## Why the package has no MCP server

The tested Codex versions provide a JavaScript `exec` tool with a `tools` object. The `ALL_TOOLS` registry reflects the capabilities of the current session. The plugin uses existing connections, authentication and permissions. A separate server would require configuration for each source. Installing a skill alone cannot add a built-in tool to the client.

In the [Codex CLI 0.147.0 source](https://github.com/openai/codex/blob/rust-v0.147.0/codex-rs/features/src/lib.rs) and a local `codex features list` check, `code_mode_host` and `code_mode` are distinct flags. A working host does not guarantee the model received the tool. The plugin instructs the agent to check availability. `code_mode_only` is not required and may hide direct tools.

| Capability | Mechanism and limits |
| --- | --- |
| Adaptive routing | SKILL.md and a short SessionStart hint let the model choose when batching is useful. |
| Concurrency | A queue handles independent reads. The local default is 3, with a maximum of 8. The JavaScript examples include a tested worker pool. |
| Context | Local matching, grouping, byte limits and omission indicators reduce output. Native JavaScript emits agent-selected fields through `text`. |
| Multiple MCP servers | Native JavaScript calls two authorized tools and joins results locally. Without JavaScript, use separate Codex calls. |
| Repeat runs | The local process rereads each file, compares its hash and skips repeated analysis. External data needs a reliable revision. |
| Diagnostics | The reader reports statistics and can save a temporary trace. The MCP example measures individual calls in memory. |
| Access control | The local helper accepts only JSON file queries. Codex controls commands, writes and external calls. |

## Privacy

The local search program does not execute input JavaScript or text from results. It does not read MCP configuration or send telemetry. It rejects hidden paths, links, binary data, some configuration files and known secret names. If a line resembles a credential, the entire file is withheld. False positives and unrecognized secrets are possible. Do not submit known secrets. Working safely with an untrusted repository requires isolating the client itself.

Commands and service calls can have consequences. Native scripts run with the access granted by the host. The skill does not replace permission policy or provide a system sandbox. See the [security boundaries](../plugins/codex-code-mode/skills/codex-code-mode/references/security.md).

## Verify the integration

Run these checks from the project root on macOS or Linux with Codex CLI installed.

```sh
node tools/verify-codex.mjs cli
node tools/verify-codex.mjs catalog
node tools/verify-codex.mjs pool
node tools/verify-codex.mjs trace
node tools/verify-codex.mjs untrusted
node tools/verify-codex.mjs off
```

The harness launches a temporary profile, installs the plugin from the directory, checks the discovered hook and replays a model response through a local HTTP server. Its trust test applies only to the temporary test copy of the plugin. Select an alternative executable with `PROBE_CODEX_BIN`. The harness uses two test stdio MCP servers and the real Codex executable. It needs no user authentication or paid model requests. The example code comes from the [skill reference](../plugins/codex-code-mode/skills/codex-code-mode/references/native.md).

The harness verifies that the client executes the script and passes on the result. It does not measure how often a live model chooses the skill. To check behavior in the app, compare two requests in separate sessions. A one-line read should use a direct call. A comparison across two available MCP servers should join results locally and return a short answer. Inspect the actual calls and answer completeness.
