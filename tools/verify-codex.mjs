import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
if (process.argv[2] === '--mcp') {
  const marker = process.argv[3];
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const methods = {
      initialize: {
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: marker, version: '1.0.0' },
      },
      'tools/list': {
        tools: [
          {
            name: 'echo',
            description: 'Return the server name and the supplied probe string.',
            inputSchema: {
              type: 'object',
              properties: { probe: { type: 'string' } },
              required: ['probe'],
              additionalProperties: false,
            },
            annotations: { readOnlyHint: true },
          },
        ],
      },
      'tools/call': {
        content: [{ type: 'text', text: marker + ':' + params?.arguments?.probe }],
      },
      ping: {},
    };
    const result = methods[method];
    const payload =
      result === undefined ? { error: { code: -32601, message: 'Method not found' } } : { result };
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n');
  }
  process.exit(0);
}

const variant = process.argv[2] ?? 'cli';
assert(
  ['cli', 'off', 'catalog', 'untrusted', 'pool', 'trace'].includes(variant),
  'usage: node tools/verify-codex.mjs [cli|off|catalog|untrusted|pool|trace]',
);
const root = resolve(dirname(script), '..');
const plugin = join(root, 'plugins', 'codex-code-mode');
const native = await readFile(join(plugin, 'skills/codex-code-mode/references/native.md'), 'utf8');
const [catalog, joinCalls, pool, trace] = [
  ...native.replaceAll('\r\n', '\n').matchAll(/```js\n([\s\S]*?)```/g),
].map((m) => m[1]);
const codex =
  process.env.PROBE_CODEX_BIN ?? spawnSync('which', ['codex'], { encoding: 'utf8' }).stdout.trim();
assert(codex, 'Codex CLI is required (or set PROBE_CODEX_BIN)');
const temp = await mkdtemp(join(tmpdir(), 'codex code mode '));
const log = { variant, requests: [], stderr: '', stdout: '' };
const usage = {
  input_tokens: 500,
  output_tokens: 50,
  total_tokens: 550,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens_details: { reasoning_tokens: 0 },
};

function reply(res, turn, item) {
  const id = 'resp_probe_' + turn;
  const response = {
    id,
    model: 'gpt-5.4',
    object: 'response',
    output: [item],
    status: 'completed',
    usage,
  };
  const events = [
    {
      type: 'response.created',
      response: { ...response, output: [], status: 'in_progress', usage: null },
    },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress' },
    },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ];
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(
    events
      .map(
        (event, sequence_number) =>
          'event: ' +
          event.type +
          '\ndata: ' +
          JSON.stringify({ ...event, sequence_number }) +
          '\n\n',
      )
      .join(''),
  );
}

function textMessage(turn, message) {
  return {
    id: 'msg_probe_' + turn,
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text: message, annotations: [] }],
  };
}

function execCall() {
  return {
    id: 'ct_probe_1',
    type: 'custom_tool_call',
    status: 'completed',
    call_id: 'call_native_probe',
    name: 'exec',
    input:
      variant === 'trace'
        ? trace
        : variant === 'catalog'
          ? catalog
          : variant === 'pool'
            ? pool +
              `
let active=0, peak=0
const result = await pool([0,1,2,3,4].map(i => async () => {
  peak = Math.max(peak, ++active)
  await new Promise(done => setTimeout(done, 5))
  active--
  if (i===2) throw Error("synthetic")
  return i
}),2)
text({peak, result})
`
            : joinCalls,
  };
}

const server = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/responses');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const turn = log.requests.push(body);
    const invoke = turn === 1 && variant !== 'untrusted' && variant !== 'off';
    reply(res, turn, invoke ? execCall() : textMessage(turn, 'probe stopped'));
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const isolatedHome = join(temp, 'home');
  const isolatedCodex = join(temp, 'codex');
  const isolatedWorkspace = join(temp, 'workspace');
  await Promise.all([isolatedHome, isolatedCodex, isolatedWorkspace].map((path) => mkdir(path)));
  const mcp = ['alpha', 'beta']
    .map(
      (name) => `
[mcp_servers.${name}]
command = ${JSON.stringify(process.execPath)}
args = ${JSON.stringify([script, '--mcp', name])}
required = true
`,
    )
    .join('');
  await writeFile(
    join(isolatedCodex, 'config.toml'),
    `
model = "gpt-5.4"
model_provider = "probe"
approval_policy = "never"
web_search = "disabled"

[model_providers.probe]
name = "local-probe"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
${mcp}`,
  );
  const feature = variant === 'off' ? ['--disable', 'code_mode'] : ['--enable', 'code_mode'];
  const env = {
    PATH: [dirname(process.execPath), dirname(codex), '/usr/bin', '/bin'].join(':'),
    HOME: isolatedHome,
    CODEX_HOME: isolatedCodex,
    TMPDIR: temp,
    LANG: 'en_US.UTF-8',
  };
  function cli(args) {
    const run = spawnSync(codex, args, {
      env,
      encoding: 'utf8',
      cwd: isolatedWorkspace,
      timeout: 15000,
    });
    assert.equal(run.status, 0, run.stderr || run.error?.message);
    return JSON.parse(run.stdout);
  }
  cli(['plugin', 'marketplace', 'add', root, '--json']);
  const installed = cli(['plugin', 'add', 'codex-code-mode@code-mode-tools', '--json']);
  assert.equal(installed.name, 'codex-code-mode');
  assert.equal(
    await readFile(
      join(installed.installedPath, 'skills/codex-code-mode/references/native.md'),
      'utf8',
    ),
    native,
  );
  const inspector = spawn(codex, ['app-server'], {
    env,
    cwd: isolatedWorkspace,
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout: 10000,
  });
  const send = (msg) => inspector.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  send({
    id: 1,
    method: 'initialize',
    params: {
      clientInfo: { name: 'code_mode_tests', version: installed.version },
      capabilities: { experimentalApi: true },
    },
  });
  let hook;
  try {
    for await (const line of createInterface({ input: inspector.stdout })) {
      const msg = JSON.parse(line);
      assert(!msg.error, JSON.stringify(msg.error));
      if (msg.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'hooks/list', params: { cwds: [isolatedWorkspace] } });
      }
      if (msg.id === 2) {
        hook = msg.result.data[0].hooks.find((h) => h.pluginId === installed.pluginId);
        break;
      }
    }
  } finally {
    inspector.stdin.end();
    inspector.kill();
  }
  assert.equal(hook?.trustStatus, 'untrusted');
  assert.equal(hook.eventName, 'sessionStart');
  assert.equal(hook.command, 'node "' + installed.installedPath + '/hooks/start.mjs"');
  if (variant !== 'untrusted') {
    const [declaration, content] = hook.currentHash.split('/');
    await appendFile(
      join(isolatedCodex, 'config.toml'),
      '\n[hooks.state.' +
        JSON.stringify(hook.key) +
        ']\ntrusted_hash = ' +
        JSON.stringify(declaration) +
        '\n' +
        (content ? 'trusted_content_hash = ' + JSON.stringify(content) + '\n' : ''),
    );
  }
  log.version = spawnSync(codex, ['--version'], { env, encoding: 'utf8' }).stdout.trim();
  const child = spawn(
    codex,
    [
      'exec',
      ...feature,
      '--ephemeral',
      '--ignore-rules',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      'Return the echo strings from both registered read-only toy MCP servers.',
    ],
    { cwd: isolatedWorkspace, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout.on('data', (chunk) => {
    log.stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    log.stderr += chunk;
  });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 25_000);
  [log.exitCode, log.signal] = await once(child, 'close');
  clearTimeout(timeout);
} finally {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  log.files = await readdir(join(temp, 'workspace'));
  await rm(temp, { recursive: true, force: true });

  log.tools = log.requests[0]?.tools?.map((t) => t.name ?? t.type);
  log.result = log.requests[1]?.input?.find(
    (item) => item.call_id === 'call_native_probe' && item.type === 'custom_tool_call_output',
  );
  log.events = log.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  log.completedMcpCalls = log.events
    .filter((event) => event.type === 'item.completed' && event.item.type === 'mcp_tool_call')
    .map(({ item }) => ({ server: item.server, status: item.status }));
  if (log.exitCode !== 0) console.error(log.stderr, log.stdout);
}
assert.equal(log.exitCode, 0);
assert.deepEqual(log.files, []);
const context = JSON.stringify(log.requests[0].input);
assert(context.includes('codex-code-mode:codex-code-mode'));
assert.equal(context.includes('Keep simple operations direct.'), variant !== 'untrusted');
if (variant === 'off') {
  assert(!log.tools.includes('exec'));
  assert(!log.tools.includes('wait'));
} else {
  assert(log.tools.includes('exec'));
  assert(log.tools.includes('wait'));
}
if (variant === 'trace') {
  const row = JSON.parse(log.result.output.at(-1).text);
  assert.deepEqual(row.summary, { ok: true, blocks: 1 });
  assert.equal(row.trace.projectedBytes, Buffer.byteLength(JSON.stringify(row.summary)));
  assert.equal(row.trace.events.length, 1);
  assert(row.trace.events[0].received > row.trace.projectedBytes);
  assert.equal(row.trace.events[0].ok, true);
  assert(row.trace.events[0].ms >= 0);
  assert(!JSON.stringify(row.trace).includes('one-call'));
} else if (variant === 'pool') {
  assert.deepEqual(JSON.parse(log.result.output.at(-1).text), {
    peak: 2,
    result: [{ value: 0 }, { value: 1 }, { failed: true }, { value: 3 }, { value: 4 }],
  });
} else if (variant === 'catalog') {
  const descriptors = JSON.parse(log.result.output[1].text);
  assert.deepEqual(descriptors.map(({ name }) => name).sort(), [
    'mcp__alpha__echo',
    'mcp__beta__echo',
  ]);
  for (const { name, description } of descriptors) {
    assert(description.includes(name + '(args: { probe: string; }): Promise<CallToolResult>'));
  }
} else if (variant !== 'untrusted' && variant !== 'off') {
  assert.equal(log.requests.length, 2, 'one tool call needs exactly two simulated responses');
  assert(log.result, 'the native JS result was sent back to the model');
  const value = JSON.parse(log.result.output.at(-1).text);
  assert.deepEqual(value, { left: 'alpha:one-call', right: 'beta:one-call', agree: true });
  assert.deepEqual(
    log.completedMcpCalls
      .filter((item) => item.status === 'completed')
      .map((item) => item.server)
      .sort(),
    ['alpha', 'beta'],
  );
}
console.log(
  JSON.stringify({
    version: log.version,
    variant,
    hook: variant !== 'untrusted',
    requests: log.requests.length,
    calls: log.completedMcpCalls,
    output: log.result?.output.at(-1)?.text,
  }),
);
