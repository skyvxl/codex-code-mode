if (process.env.CODEX_CODE_MODE_HINT !== '0') {
  const additionalContext =
    'Keep simple operations direct. For bulk reads or MCP joins, consider $codex-code-mode:codex-code-mode. Limit concurrency and output. Preserve approvals.';
  console.log(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }),
  );
}
