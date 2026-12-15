# Native JavaScript

Run these snippets in a JavaScript host that exposes `tools`, `ALL_TOOLS`, and `text`. Use only the examples you need.

## Discover the two tools

Inspect only relevant tools. These examples use two read-only test servers, alpha and beta.

```js
text(ALL_TOOLS.filter(t => ["mcp__alpha__echo", "mcp__beta__echo"].includes(t.name)))
```

## Join two independent results

Adapt each read to its schema and join results locally. For dependent calls, validate the first response and pass only authorized identifiers to the next tool.

```js
const results = await Promise.allSettled([
  tools.mcp__alpha__echo({probe: "one-call"}),
  tools.mcp__beta__echo({probe: "one-call"})
])
const values = results.map(r => {
  if (r.status !== "fulfilled" || r.value?.isError) return null
  const s = r.value?.content?.find(c => c.type === "text")?.text
  return typeof s === "string" && s.length <= 64 ? s : null
})
const [left, right] = values
text({left, right, agree: values.includes(null) ? null : left.split(":")[1] === right.split(":")[1]})
```

## Bound a longer queue

Pass zero-argument functions so each read starts when a worker is free. Return only relevant, non-sensitive fields. Omit raw exceptions.

```js
async function pool(reads, width = 3) {
  if (!Number.isInteger(width) || width < 1 || width > 8) throw Error("width")
  let next = 0
  const rows = []
  async function worker() {
    while (next < reads.length) {
      const i = next++
      try { rows[i] = {value: await reads[i]()} }
      catch { rows[i] = {failed: true} }
    }
  }
  await Promise.all(Array.from({length: Math.min(width, reads.length)}, worker))
  return rows
}
```

Page large inputs. Report failures, omissions, and sample mismatches. Check MCP `isError` even on fulfilled promises. Stop on permission failures. Avoid automatic retries.

## Reuse a projection

If the host offers `store` and `load`, use a key that includes the project, tool, authorized scope, query and a verified immutable input revision. Store only a small, public, derived value. Recheck the revision before reuse. Skip caching live results without a reliable version. Handle an absent entry by recomputing. New cells have no implicit JavaScript variables.

## Trace a batch in session memory

Measure latency and UTF-8 JSON sizes before and after filtering. The host may already have trimmed the response. Keep arguments, paths, raw responses, and error messages out of traces.

```js
const bytes = value => encodeURIComponent(JSON.stringify(value)).replace(/%../g, ".").length
const events = []
async function measure(index, read) {
  const started = Date.now()
  let received = 0, ok = false
  try {
    const value = await read()
    received = bytes(value)
    ok = !value?.isError
    return value
  } finally {
    events.push({index, ok, received, ms: Date.now() - started})
  }
}
const reply = await measure(0, () => tools.mcp__alpha__echo({probe: "one-call"}))
const summary = {ok: !reply.isError, blocks: reply.content?.length ?? 0}
const trace = {events, projectedBytes: bytes(summary)}
if (typeof store === "function") store("codex-code-mode:last-trace", trace)
text({summary, trace})
```

This example overwrites the last trace. If available, `load("codex-code-mode:last-trace")` retrieves it within this session. It cannot measure the full model request, reasoning, usage limits or billing.
