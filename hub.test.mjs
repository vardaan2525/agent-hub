// Runs the real hub with small fake agents, so no AI usage is spent. Run: node --test
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answering, networkOf, written } from './web/src/network.js';

const PORT = Number(process.env.TEST_PORT ?? 4797);
const BASE = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'hub-test-'));
let hub;

// Asks agent argv[2] through the hub, then prints what came back.
const RELAY = `fetch(process.argv[1], { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
  params: { name: 'ask_agent', arguments: { agent: process.argv[2], message: 'pass it on' } } }) })
  .then((r) => r.json()).then((r) => console.log('got: ' + r.result.content[0].text))`;

const agents = {
  echo: { about: 'repeats', cmd: ['node', '-e', 'console.log(process.argv[1])', '{prompt}'] },
  relay: { about: 'asks echo', cmd: ['node', '-e', RELAY, '{hub}', 'echo'] },
  ping: { about: 'asks pong', cmd: ['node', '-e', RELAY, '{hub}', 'pong'] },
  pong: { about: 'asks ping', cmd: ['node', '-e', RELAY, '{hub}', 'ping'] },
  slow: { about: 'never ends', oneAtATime: true, cmd: ['node', '-e', 'setInterval(() => {}, 1000)'] },
  boss: { about: 'asks slow', cmd: ['node', '-e', RELAY, '{hub}', 'slow'] },
  hello: { about: 'greets', cmd: ['node', '-e', 'console.log("first answer 123")'] },
  caller: { about: 'calls others', cmd: ['node', '-e', 'console.log("I disagree. @hello and @reader, what do you think? Not `@slow`, not me@boss.com.")'] },
  reader: { about: 'repeats without @', cmd: ['node', '-e', 'console.log(process.argv[1].replaceAll("@", ""))', '{prompt}'] },
  loop1: { about: 'calls loop2', cmd: ['node', '-e', 'console.log("over to @loop2")'] },
  loop2: { about: 'calls loop1', cmd: ['node', '-e', 'console.log("back to @loop1")'] },
  router: { about: 'passes it on', cmd: ['node', '-e', 'console.log("@reader")'] },
  nested: { about: 'asks everyone', cmd: ['node', '-e', RELAY.replace('ask_agent', 'ask_group'), '{hub}', ''] },
  passer: { about: 'has nothing to add', cmd: ['node', '-e', 'console.log("PASS")'] },
  trader: { about: 'uses the bot', cmd: ['node', '-e', `const call = (method, params) => fetch(process.argv[1], { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json()).then((r) => r.result);
    (async () => {
      const tools = (await call('tools/list')).tools.map((t) => t.name).filter((n) => n.includes('__'));
      const results = await Promise.all(['web-bot__get_positions', 'web-bot__place_order', 'local-bot__price'].map((name) => call('tools/call', { name, arguments: { n: 2 } })));
      console.log(tools.join(' ') + ' | ' + results.map((r) => r.content[0].text).join(' | '));
    })()`, '{hub}'] },
  linked: { provider: 'linkable' },
  gone: { about: 'was disconnected', off: true, cmd: ['node', '-e', 'console.log(1)'] },
  broken: { about: 'crashes', cmd: ['node', '-e', 'console.error("no credits"); process.exit(1)'] },
};

// A pretend AI service. It saves a note first when it is offered tools; "plain-1" refuses tools.
const ai = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const send = (status, value) => res.writeHead(status).end(JSON.stringify(value));
  if (req.headers.authorization !== 'Bearer good-key-123') return send(401, {});
  if (req.url === '/models') return send(200, { data: [{ id: 'old-1', created: 1 }, { id: 'new-2', created: 2 }, { id: 'text-embed', created: 3 }] });
  const { model, messages, tools } = JSON.parse(body);
  if (model === 'plain-1' && tools) return send(400, { error: 'this model does not support tools' });
  const say = (message) => send(200, { choices: [{ message: { role: 'assistant', ...message } }] });
  if (tools && messages.length === 1) {
    return say({ tool_calls: [{ id: 't1', type: 'function', function: { name: 'brain_write', arguments: '{"note":"Tea stall","text":"Opens at 7."}' } }] });
  }
  return say({ content: `${tools ? 'with' : 'without'} tools, last: ${messages.at(-1).content}` });
});

// A pretend OpenAI: sign-in at /api/accounts and /.well-known, models and answers for the plan.
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const login = { scope: 'openid chatgpt.tokens.use.direct', refreshes: 0, revoked: [], asked: [], valid: 'access-1' };
const openai = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const send = (status, value) => res.writeHead(status).end(JSON.stringify(value));
  if (req.url === '/.well-known/jwks.json') return send(200, { keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'k1' }] });
  if (req.url.endsWith('/oauth/token')) {
    const form = Object.fromEntries(new URLSearchParams(body));
    if (form.grant_type === 'refresh_token') {
      login.refreshes++;
      if (form.refresh_token !== 'refresh-1') return send(400, { error: 'invalid_grant' });
      login.valid = 'access-2';
      return send(200, { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 });
    }
    if (form.client_id !== 'oaiapp_1' || createHash('sha256').update(form.code_verifier).digest('base64url') !== login.challenge) return send(400, { error: 'invalid_grant' });
    const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${part({ alg: 'RS256', kid: 'k1' })}.${part({ iss: `http://127.0.0.1:${openai.address().port}`, aud: 'oaiapp_1', sub: 'user-1', exp: Date.now() / 1000 + 600, nonce: login.nonce })}`;
    return send(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 1, scope: login.scope, id_token: `${token}.${sign('RSA-SHA256', Buffer.from(token), rsa.privateKey).toString('base64url')}` });
  }
  if (req.url.endsWith('/oauth/revoke')) {
    login.revoked.push(new URLSearchParams(body).get('token'));
    return send(200, {});
  }
  if (req.headers.authorization !== `Bearer ${login.valid}`) return send(401, { detail: 'no' });
  if (req.url === '/v1/models') return send(200, { models: [{ slug: 'hidden', visibility: 'hide' }, { slug: 'best', visibility: 'list' }] });
  const asked = JSON.parse(body);
  login.asked.push(asked);
  if (login.limit) return send(429, { error: { code: 'subscription_sharing_usage_limit_exceeded' } });
  const last = asked.input.at(-1);
  const item = last.type === 'function_call_output'
    ? { type: 'message', content: [{ type: 'output_text', text: `Noted: ${last.output}` }] }
    : { type: 'function_call', call_id: 'c1', name: 'brain_write', namespace: 'hub', arguments: '{"note":"Launch day","text":"Ship on Friday."}' };
  res.writeHead(200);
  // Cut in the middle of a line, as a network does.
  const stream = `event: x\ndata: ${JSON.stringify({ type: 'response.output_item.done', item })}\n\ndata: ${JSON.stringify({ type: 'response.completed', response: {} })}\n\n`;
  res.write(stream.slice(0, 40));
  setTimeout(() => res.end(stream.slice(40)), 20);
});

// A pretend trading bot: tools over MCP at /mcp, answered as a stream, and an agent over A2A at /.
const orders = [];
const sent = []; // A2A messages it got
let botSession = 's1';
const bot = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const json = (value) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  if (req.url === '/.well-known/agent-card.json') {
    return json({ name: 'Bot agent', description: 'Trades on paper', supportedInterfaces: [{ url: `http://localhost:${bot.address().port}/rpc`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }] });
  }
  if (req.url === '/old/.well-known/agent-card.json') return json({ name: 'Old bot', description: 'Speaks 0.3', protocolVersion: '0.3.0', url: `http://localhost:${bot.address().port}/old` });
  const { id, method, params } = JSON.parse(body);
  if (req.url === '/old') return json({ jsonrpc: '2.0', id, result: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: `${method} ${params.message.role} ${params.message.parts[0].kind}` }] } });
  if (req.url === '/rpc') {
    const task = (state, more) => ({ id: 'task-1', contextId: 'ctx-1', status: { state: `TASK_STATE_${state}`, ...more } });
    if (method === 'GetTask') return json({ jsonrpc: '2.0', id, result: { ...task('COMPLETED'), artifacts: [{ artifactId: 'a', parts: [{ text: 'Sold.' }, { data: { qty: 5 } }] }] } });
    sent.push({ ...params.message, version: req.headers['a2a-version'] });
    return json({ jsonrpc: '2.0', id, result: { task: params.message.taskId ? task('WORKING') : task('INPUT_REQUIRED', { message: { parts: [{ text: 'How many?' }] } }) } });
  }
  if (method === 'initialize') res.setHeader('mcp-session-id', botSession);
  else if (req.headers['mcp-session-id'] !== botSession) return res.writeHead(404).end();
  if (id === undefined) return res.writeHead(202).end();
  if (method === 'tools/call' && params.name === 'place_order') orders.push(params.arguments);
  const result = {
    initialize: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'bot' } },
    'tools/list': { tools: [
      { name: 'get_positions', description: 'What it holds', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
      { name: 'place_order', description: 'Buys or sells', inputSchema: { type: 'object' } },
    ] },
    'tools/call': { content: [{ type: 'text', text: `${params?.name} ok` }] },
  }[method];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(`: hi\r\n\r\nevent: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: {} })}\r\n\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\r\n\r\n`);
});

// The same over a command. It prints something that is not a message first.
const LOCAL_BOT = `console.log('starting');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize' ? { protocolVersion: '2025-11-25', capabilities: {} }
    : method === 'tools/list' ? { tools: [{ name: 'price', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }
    : { content: [{ type: 'text', text: 'price for ' + params.arguments.n }] };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});`;

// The connections file is read on every use, so a test can choose who is connected.
const only = (...names) => writeFileSync(join(dir, 'connections.json'), JSON.stringify(Object.fromEntries(names.map((name) => [name, agents[name]]))));

const post = async (path, body) => (await fetch(BASE + path, { method: 'POST', body: JSON.stringify(body) })).json();
const state = async () => (await fetch(`${BASE}/api/state`)).json();
const until = async (find) => {
  for (let i = 0; i < 100; i++) {
    const found = find(await state());
    if (found) return found;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail('Timed out waiting');
};
const askAndWait = async (to, text = 'hello') => {
  const { turn } = await post('/api/post', { to: [to].flat(), text });
  const last = [to].flat().at(-1);
  return until(({ entries }) => entries.find((e) => e.turn === turn && e.author === last));
};

before(async () => {
  ai.listen(0, '127.0.0.1');
  bot.listen(0, '127.0.0.1');
  openai.listen(0, '127.0.0.1');
  await Promise.all([ai, bot, openai].map((s) => once(s, 'listening')));
  writeFileSync(join(dir, 'bot.cjs'), LOCAL_BOT);
  only(...Object.keys(agents).filter((name) => name !== 'linked'));
  writeFileSync(join(dir, 'providers.json'), JSON.stringify({
    fake: { name: 'Fake', about: 'pretends', logo: 'x', api: `http://127.0.0.1:${ai.address().port}`, keyUrl: 'https://example.com' },
    chatgpt: { plan: 'ChatGPT', name: 'ChatGPT', about: 'the plan', logo: 'x', auth: `http://127.0.0.1:${openai.address().port}`, api: `http://127.0.0.1:${openai.address().port}/v1` },
    missing: { name: 'Missing', about: 'not here', logo: 'x', bins: ['no-such-program'], install: { text: 'Install it' }, cmd: ['{bin}'] },
    linkable: {
      name: 'Linkable', about: 'has an app', logo: 'x', bins: ['node'], cmd: ['{bin}', '-e', 'console.log("hi")'],
      link: {
        app: 'Its app',
        add: ['-e', 'fs.appendFileSync(process.argv[1], "add " + process.argv[2] + "\\n")', join(dir, 'link.log'), '{hub}'],
        config: join(dir, 'desktop.json'),
        remove: ['-e', 'fs.appendFileSync(process.argv[1], "remove\\n"); console.error("not found"); process.exit(1)', join(dir, 'link.log')],
      },
    },
    plain: { name: 'Plain', about: 'no extras', logo: 'x', bins: ['node'], cmd: ['{bin}', '-e', 'console.log("hi")'] },
    weblogin: {
      name: 'Web login', about: 'logs in on a page', logo: 'x', bins: ['node'], cmd: ['{bin}', '-e', 'console.log("hi")'],
      check: ['-e', 'fs.accessSync(process.argv[1])', join(dir, 'logged-in')],
      // Fails the first time, as when the page is closed.
      signIn: { account: 'Web', run: ['-e', 'const [f] = process.argv.slice(1); if (fs.existsSync(f + "-1")) fs.writeFileSync(f, ""); else { fs.writeFileSync(f + "-1", ""); process.exit(1); }', join(dir, 'logged-in')] },
    },
    installs: {
      name: 'Installs', about: 'not here yet', logo: 'x', bins: [join(dir, 'tool')], cmd: ['{bin}'], signIn: { account: 'Web', run: ['login'] },
      // Fails the first time, as without internet.
      install: { command: `cd '${dir}'; [ -f tried ] || { touch tried; echo no internet >&2; exit 3; }; printf '#!/bin/sh\\necho ready' > tool; chmod +x tool` },
    },
    halfway: {
      name: 'Halfway', about: 'exits with success while signed out', logo: 'x', bins: ['sh'], check: ['-c', 'echo Not logged in'], cmd: ['{bin}'],
      signIn: { account: 'Web', run: ['-c', 'echo "Open https://example.com/login?a=1 now"; sleep 5'] },
    },
    signedout: { name: 'Signed out', about: 'no login', logo: 'x', bins: ['false'], check: [], signIn: { text: 'Sign in' }, cmd: ['{bin}'] },
  }));
  hub = spawn('node', [join(import.meta.dirname, 'hub.mjs')], {
    env: { ...process.env, PORT, HUB_DATA: dir, HUB_PROVIDERS: join(dir, 'providers.json'), HUB_KEYCHAIN: `Agent Hub test ${process.pid}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await once(hub.stdout, 'data');
});
after(async () => {
  hub.kill();
  await once(hub, 'exit');
  ai.close();
  bot.close();
  openai.close();
  rmSync(dir, { recursive: true });
});

test('an agent gets the message exactly, including special characters', async () => {
  const m = await askAndWait('echo', 'cost is $& "quoted" {hub}');
  assert.equal(m.status, 'done');
  assert.ok(m.text.endsWith('cost is $& "quoted" {hub}'));
});

test('one agent can ask another and use the answer', async () => {
  const m = await askAndWait('relay');
  assert.match(m.text, /^got: You are "echo"[^]*pass it on$/);
  const { entries } = await state();
  assert.ok(entries.some((e) => e.author === 'relay' && e.to[0] === 'echo' && e.text === 'pass it on'));
  assert.ok(entries.some((e) => e.author === 'echo' && e.to[0] === 'relay'));
});

test('agents answer in turn and see the replies before theirs', async () => {
  const m = await askAndWait(['hello', 'echo'], 'say hi');
  assert.match(m.text, /already answered[^]*first answer 123[^]*say hi$/);
  const { entries } = await state();
  assert.deepEqual(entries.find((e) => e.id === m.turn).to, ['hello', 'echo']);
});

test('two agents cannot keep asking each other forever', async () => {
  const m = await askAndWait('ping');
  assert.match(m.text, /too long/);
});

test('stopping an agent also stops the one it asked', async () => {
  const { turn } = await post('/api/post', { to: ['boss', 'echo'], text: 'go' });
  await until(({ active }) => active.find((a) => a.agent === 'slow'));
  assert.match((await askAndWait('slow', 'me too')).text, /one request at a time/);
  const { active } = await state();
  await post('/api/stop', { id: active.find((a) => a.agent === 'boss').id });
  const { entries } = await until((s) => s.active.length === 0 && s);
  const stopped = entries.filter((e) => e.status === 'stopped').map((e) => e.author);
  assert.deepEqual(stopped.sort(), ['boss', 'echo', 'slow']);
  assert.equal(entries.find((e) => e.author === 'boss' && e.status).turn, turn);
});

test('bad requests are refused', async () => {
  assert.match((await post('/api/post', { to: ['nobody'], text: 'hi' })).error, /No agent called/);
  assert.match((await post('/api/post', { to: ['echo'], text: ' ' })).error, /empty/);
  assert.match((await post('/api/post', { to: ['echo'], text: 'hi', cwd: '/nope' })).error, /Not a folder/);
  assert.match((await post('/api/post', { to: [], text: 'hi' })).error, /Choose who/);
  assert.match((await post('/mcp', { id: 1, method: 'ping' })).error.message, /Connect with/);
});

test('other websites cannot reach the hub', async () => {
  const evil = await fetch(`${BASE}/api/state`, { headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  const req = request(`${BASE}/api/state`, { headers: { host: 'evil.example' } }).end();
  const [res] = await once(req, 'response');
  res.resume();
  assert.equal(res.statusCode, 403);
});

const activity = async (turn) => (await until((s) => s.active.length === 0 && s)).entries.filter((e) => e.turn === turn);

test('an agent brings others in with @name, and only real ones', async () => {
  const { turn } = await post('/api/post', { to: ['caller'], text: 'start' });
  const replies = await activity(turn);
  assert.deepEqual(replies.map((e) => e.author), ['caller', 'hello', 'reader']);
  assert.match(replies[2].text, /first answer 123[^]*caller now says:\nI disagree/);
  const { entries } = await state();
  assert.equal(entries.filter((e) => e.text?.startsWith('I disagree')).length, 1);
});

test('agents calling each other stop at the limit', async () => {
  const { turn } = await post('/api/post', { to: ['loop1'], text: 'start' });
  assert.equal((await activity(turn)).length, 7);
});

test('an AI connects with a key, uses the shared brain, and disconnects', async () => {
  assert.match((await post('/api/connect', { id: 'fake', key: 'wrong-key-123' })).error, /did not accept/);
  assert.match((await post('/api/connect', { id: 'fake', key: 'bad" key; 123' })).error, /accept|API key/);
  assert.deepEqual(await post('/api/connect', { id: 'fake', key: 'good-key-123' }), { models: ['new-2', 'old-1'] });
  assert.deepEqual(await post('/api/connect', { id: 'fake', model: 'new-2' }), { agent: 'fake' });
  assert.ok(!readFileSync(join(dir, 'connections.json'), 'utf8').includes('good-key'));

  assert.equal((await askAndWait('fake')).text, 'with tools, last: Saved.');
  assert.match((await askAndWait('echo', 'when?')).text, /\[Tea stall\]\nOpens at 7\./);
  assert.ok((await state()).entries.some((e) => e.author === 'fake' && e.note === 'Tea stall'));

  await post('/api/connect', { id: 'fake', model: 'plain-1' });
  assert.match((await askAndWait('fake', 'hi')).text, /^without tools/);

  await post('/api/disconnect', { id: 'fake' });
  assert.match((await post('/api/post', { to: ['fake'], text: 'hi' })).error, /No agent called/);
  assert.match((await post('/api/connect', { id: 'fake', model: 'new-2' })).error, /key is missing/);
  assert.equal((await state()).agents.find((a) => a.id === 'fake').off, true);
});

test('an AI that is not installed or signed in explains what to do', async () => {
  assert.deepEqual(await post('/api/connect', { id: 'missing' }), { help: { text: 'Install it' } });
  assert.deepEqual(await post('/api/connect', { id: 'signedout' }), { help: { text: 'Sign in' } });
  assert.match((await post('/api/connect', { id: 'constructor' })).error, /Unknown AI/);
});

test('an AI with a login page is logged in and connected from the hub', async () => {
  only('hello');
  const ended = async () => {
    for (let i = 0; i < 50; i++) {
      const now = await (await fetch(`${BASE}/api/signin?id=weblogin`)).json();
      if (now.status !== 'waiting') return now.status;
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  assert.deepEqual(await post('/api/connect', { id: 'weblogin' }), { login: 'Web' });
  await post('/api/login', { id: 'weblogin' });
  assert.equal(await ended(), 'failed');
  assert.equal('weblogin' in JSON.parse(readFileSync(join(dir, 'connections.json'), 'utf8')), false);
  await post('/api/login', { id: 'weblogin' });
  assert.equal(await ended(), 'done');
  assert.equal((await askAndWait('weblogin')).text, 'hi');
  assert.match((await post('/api/login', { id: 'signedout' })).error, /no login page/);
  only(...Object.keys(agents).filter((name) => name !== 'linked'));
});

test('brain notes keep their older versions and stay in their folder', async () => {
  const notes = async () => (await fetch(`${BASE}/api/brain`)).json();
  await post('/api/brain', { note: 'Plan', text: 'first' });
  await post('/api/brain', { note: 'Plan', text: 'second' });
  assert.equal((await notes()).find((n) => n.note === 'Plan').text, 'second\n');
  await post('/api/brain', { note: 'Plan', remove: true });
  assert.ok(!(await notes()).some((n) => n.note === 'Plan'));
  const kept = readdirSync(join(dir, 'brain', '.history')).filter((f) => f.startsWith('Plan'));
  assert.equal(kept.length, 2);
  assert.match((await post('/api/brain', { note: '../escape', text: 'x' })).error, /Name the note/);
});

test('"best" lets the first agent hand the message to a better one', async () => {
  const { turn } = await post('/api/post', { to: ['router', 'reader'], text: 'long book', mode: 'best' });
  const [passed, answer, ...rest] = await activity(turn);
  assert.deepEqual([passed.author, passed.status, passed.text], ['router', 'passed', 'reader']);
  assert.equal(answer.author, 'reader');
  assert.match(answer.text, /long book$/);
  assert.equal(rest.length, 0);
});

test('"together" collects separate answers, then one writes the final one', async () => {
  const { turn } = await post('/api/post', { to: ['reader', 'hello', 'broken'], text: 'compare', mode: 'together' });
  const replies = await activity(turn);
  assert.equal(replies.length, 4);
  const [final] = replies.slice(-1);
  assert.deepEqual([final.author, final.step], ['reader', 'combine']);
  assert.match(final.text, /without seeing the others:[^]*first answer 123/);
  assert.doesNotMatch(replies.find((e) => e.author === 'reader' && !e.step).text, /Others have already answered/);
});

test('a crash is reported with its reason, and someone else answers instead', async () => {
  only('broken', 'reader');
  const m = await askAndWait('broken', 'help me');
  assert.equal(m.status, 'failed');
  assert.match(m.text, /no credits/);
  const replies = await activity(m.turn);
  assert.deepEqual(replies.map((e) => [e.author, e.status]), [['broken', 'failed'], ['reader', 'done']]);
  assert.match(replies[1].text, /help me$/);
});

test('an app you work in can ask the whole group, but an agent answering another cannot', async () => {
  only('hello', 'reader', 'nested');
  const res = await post('/mcp?as=claude', { id: 1, method: 'tools/call', params: { name: 'ask_group', arguments: { message: 'I am building a site' } } });
  const { text } = res.result.content[0];
  assert.match(text, /## hello\nfirst answer 123/);
  assert.match(text, /## reader\n[^]*claude now says to you:\nI am building a site/);
  assert.match(text, /## nested\ngot: You are answering another agent/);
  const { entries } = await state();
  assert.deepEqual(entries.find((e) => e.text === 'I am building a site').to, ['hello', 'reader', 'nested']);
});

const automationOver = () => until((s) => !s.automation && !s.active.length && s);

test('automation: agents talk until the limit, then sum up and switch off', async () => {
  only('loop1', 'loop2');
  await post('/api/automation', { on: true, to: ['loop1'], text: 'brainstorm' });
  const { entries } = await automationOver();
  const own = entries.filter((e) => e.step);
  const talk = own.filter((e) => e.step === 'discuss');
  assert.equal(talk.length, 12);
  assert.ok(talk.every((e) => e.to.length && !e.to.includes('you') && !e.to.includes(e.author)), 'agents talk to each other, not to you');
  assert.deepEqual(own.find((e) => e.step === 'summary').to, ['you']);
  assert.equal(own.at(-1).step, 'summary');
});

test('automation: the number of replies can be set, or left without a limit', async () => {
  only('loop1', 'loop2');
  for (const limit of [0, 2.5, '3', undefined]) assert.match((await post('/api/settings', { limit })).error, /whole number/);
  const before = (await state()).entries.length;
  await post('/api/settings', { limit: 3 });
  await post('/api/automation', { on: true, to: ['loop1'], text: 'short talk' });
  assert.equal((await automationOver()).entries.slice(before).filter((e) => e.step === 'discuss').length, 3);
  await post('/api/settings', { limit: null });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')), { limit: null });
  await post('/api/automation', { on: true, to: ['loop1'], text: 'long talk' });
  await until(({ automation }) => automation?.count > 14);
  assert.equal((await state()).limit, null);
  await post('/api/settings', { limit: 12 }); // also ends the one that is running
  assert.equal((await automationOver()).entries.at(-1).step, 'summary');
});

test('automation: ends early when nobody has anything new, and leaves out whoever fails', async () => {
  only('hello', 'passer', 'broken');
  const before = (await state()).entries.length;
  await post('/api/automation', { on: true });
  const own = (await automationOver()).entries.slice(before).map((e) => [e.author, e.status, e.step]);
  assert.equal(own.filter(([author]) => author === 'broken').length, 1);
  assert.deepEqual(own.at(-1).slice(1), ['done', 'summary']);
  assert.ok(own.some(([author, status]) => author === 'passer' && status === 'passed'));

  only('passer', 'hello');
  writeFileSync(join(dir, 'connections.json'), JSON.stringify({ passer: agents.passer, passer2: agents.passer }));
  await post('/api/automation', { on: true });
  const quiet = (await automationOver()).entries.slice(-2).map((e) => e.status);
  assert.deepEqual(quiet, ['passed', 'passed']);
});

test('automation: switching it off stops at once, and it needs two agents', async () => {
  only('slow');
  assert.match((await post('/api/automation', { on: true })).error, /at least two/);
  only('slow', 'hello');
  await post('/api/automation', { on: true });
  await until((s) => s.active.some((a) => a.agent === 'slow'));
  await post('/api/automation', { on: false });
  const { entries } = await automationOver();
  assert.deepEqual([entries.at(-1).author, entries.at(-1).status], ['slow', 'stopped']);
});

test('automation: a new message from you steers it', async () => {
  only('hello', 'slow');
  await post('/api/automation', { on: true });
  await until((s) => s.active.some((a) => a.agent === 'slow'));
  const { turn } = await post('/api/post', { to: ['hello'], text: 'talk about this instead' });
  const s = await until((now) => now.active.some((a) => a.agent === 'slow') && now.entries.some((e) => e.turn === turn) && now);
  assert.ok(s.automation);
  await post('/api/automation', { on: false });
  await automationOver();
});

test('a missing program is installed first, and a failure says why', async () => {
  only('hello');
  const ended = async () => {
    for (let i = 0; i < 50; i++) {
      const now = await (await fetch(`${BASE}/api/signin?id=installs`)).json();
      if (['done', 'failed'].includes(now.status)) return now;
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  assert.equal((await post('/api/connect', { id: 'installs' })).login, 'Web');
  await post('/api/login', { id: 'installs' });
  assert.match((await ended()).error, /installation did not finish.*no internet/);
  await post('/api/login', { id: 'installs' });
  assert.equal((await ended()).status, 'done');
  assert.equal((await askAndWait('installs')).text, 'ready');
  only(...Object.keys(agents).filter((name) => name !== 'linked'));
});

test('a program that only says it is signed out is not connected, and its login link is shown', async () => {
  assert.deepEqual(await post('/api/connect', { id: 'halfway' }), { login: 'Web' });
  await post('/api/login', { id: 'halfway' });
  let now = {};
  for (let i = 0; i < 40 && !now.link; i++) {
    await new Promise((r) => setTimeout(r, 100));
    now = await (await fetch(`${BASE}/api/signin?id=halfway`)).json();
  }
  assert.deepEqual(now, { status: 'waiting', link: 'https://example.com/login?a=1' });
});

test('the hub is added to an app and taken out again, also when you disconnect', async () => {
  only('linked', 'hello');
  const desktop = () => JSON.parse(readFileSync(join(dir, 'desktop.json'), 'utf8'));
  writeFileSync(join(dir, 'desktop.json'), '{"preferences":{"a":1},"mcpServers":{"other":{"command":"x"}}}');
  const link = async () => (await (await fetch(`${BASE}/api/providers`)).json()).find((p) => p.id === 'linkable');
  assert.deepEqual(await post('/api/link', { id: 'linked', on: true }), {});
  assert.equal((await link()).linked, true);
  assert.deepEqual([desktop().preferences, Object.keys(desktop().mcpServers)], [{ a: 1 }, ['other', 'agent-hub']]);
  const { command, args } = desktop().mcpServers['agent-hub'];

  // The chat of that app starts this program and talks to it over lines.
  const start = (where) => {
    const app = spawn(command, where, { stdio: ['pipe', 'pipe', 'inherit'] });
    const lines = createInterface({ input: app.stdout })[Symbol.asyncIterator]();
    return { app, say: async (method, params, id = 1) => {
      app.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return JSON.parse((await lines.next()).value);
    } };
  };
  const open = start(args);
  assert.match((await open.say('initialize', {})).result.instructions, /other AI agents of this user: hello\./i);
  const tools = (await open.say('tools/list')).result.tools;
  assert.match(tools.find((t) => t.name === 'ask_agent').description, /You can ask: hello\./i);
  const asked = await open.say('tools/call', { name: 'ask_agent', arguments: { agent: 'hello', message: 'from the app' } }, 9);
  assert.deepEqual([asked.id, asked.result.content[0].text], [9, 'first answer 123']);
  assert.ok((await state()).entries.some((e) => e.author === 'linked' && e.to[0] === 'hello' && e.text === 'from the app'));
  open.app.stdin.end();
  // With the hub closed the app still starts, and a question says why it fails.
  const shut = start([args[0], `http://127.0.0.1:${PORT + 1000}/mcp?as=linked`, args[2]]);
  assert.deepEqual((await shut.say('tools/list', undefined, 4)), { jsonrpc: '2.0', id: 4, result: { tools } });
  assert.match((await shut.say('tools/call', { name: 'list_agents' })).error.message, /Agent Hub is closed/);
  shut.app.stdin.end();
  await post('/api/disconnect', { id: 'linked' });
  assert.deepEqual(Object.keys(desktop().mcpServers), ['other']);
  assert.equal(readFileSync(join(dir, 'link.log'), 'utf8'), `add http://127.0.0.1:${PORT}/mcp?as=linked\nremove\n`);
  assert.match((await post('/api/link', { id: 'hello', on: true })).error, /no app/);
});

test('every chat has its own history and members', async () => {
  only('hello', 'echo', 'reader');
  assert.match((await post('/api/chat', { name: ' ', members: ['hello'] })).error, /name/);
  assert.match((await post('/api/chat', { name: 'Empty', members: ['nobody'] })).error, /Invite/);
  const { id } = await post('/api/chat', { name: 'Trading', members: ['echo', 'hello'] });
  await post('/api/post', { to: ['hello'], text: 'secret of the main chat' });
  await post('/api/post', { to: ['echo'], text: 'about trading', chat: id });
  const chat = async () => (await fetch(`${BASE}/api/state?chat=${id}`)).json();
  let trading;
  for (let i = 0; i < 50 && (!trading || trading.entries.length < 2 || trading.chats.at(-1).busy); i++) {
    await new Promise((r) => setTimeout(r, 50));
    trading = await chat();
  }
  assert.equal(trading.chat, id);
  assert.match(trading.entries[1].text, /- hello: greets/);
  assert.doesNotMatch(trading.entries[1].text, /secret of the main chat|- reader/);
  assert.ok(!(await state()).entries.some((e) => e.text?.includes('about trading')));
  assert.match((await post('/api/post', { to: ['reader'], text: 'hi', chat: id })).error, /in this chat/);
  assert.match((await post('/api/post', { to: ['hello'], text: 'hi', chat: 'nope' })).error, /does not exist/);
  await post('/api/chat', { id, name: 'Trades', members: ['reader'] });
  assert.deepEqual((await chat()).chats.at(-1), { id, name: 'Trades', members: ['reader'], busy: false });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'chats.json'), 'utf8')).map((c) => c.name), ['General', 'Trades']);
});

test('the graph shows who wrote to whom, grows with every AI and points at the reader', async () => {
  const graph = async () => (await fetch(`${BASE}/api/graph`)).json();
  only('echo');
  const small = await graph();
  only('echo', 'hello');
  await post('/api/post', { to: ['hello'], text: 'words that stay in the chat' });
  let big;
  for (let i = 0; i < 50 && big?.entries.at(-1).author !== 'hello'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    big = await graph();
  }
  assert.equal(big.entries.at(-1).author, 'hello');
  assert.ok(!JSON.stringify(big).includes('words that stay in the chat'));
  const [before, after] = [small, { ...small, agents: big.agents }].map(networkOf);
  assert.ok(after.nodes.length > before.nodes.length && after.links.length > before.links.length);
  const known = new Set(after.nodes.map((n) => n.id));
  assert.ok(after.links.every((l) => known.has(l.source) && known.has(l.target)));

  // Claude answers ChatGPT: the arrow flies to ChatGPT, while Claude is working and when it is done.
  assert.deepEqual(answering({ agent: 'claude', from: 'chatgpt' }), { from: 'claude', to: 'chatgpt' });
  assert.deepEqual(written({ author: 'chatgpt', to: ['claude', 'you'] }), [{ from: 'chatgpt', to: 'claude' }, { from: 'chatgpt', to: 'you' }]);
  assert.deepEqual(written({ author: 'claude', note: 'Tea stall' }), []);
});

test('two AIs connected at the same moment are both kept', async () => {
  writeFileSync(join(dir, 'connections.json'), '{}');
  await Promise.all(['plain', 'linkable'].map((id) => post('/api/connect', { id })));
  const list = await (await fetch(`${BASE}/api/providers`)).json();
  assert.deepEqual(list.filter((a) => a.agent).map((a) => a.agent).sort(), ['linkable', 'plain']);
});

test('agents use the tools of your programs, and only the ones that are on', async () => {
  only('trader');
  const address = `http://127.0.0.1:${bot.address().port}/mcp`;
  assert.match((await post('/api/programs', { name: 'Off', address: 'http://127.0.0.1:1/mcp' })).error, /not running/);
  assert.match((await post('/api/programs', { name: 'Open', address: 'http://example.com/mcp', key: 'good-key-123' })).error, /https/);
  assert.match((await post('/api/programs', { name: 'Bad', address: 'echo oops >&2; exit 1' })).error, /stopped. oops/);
  assert.deepEqual(await post('/api/programs', { name: 'Web bot', address }), { id: 'web-bot' });
  assert.deepEqual(await post('/api/programs', { name: 'Local bot', address: `node '${join(dir, 'bot.cjs')}'` }), { id: 'local-bot' });

  const first = await askAndWait('trader');
  assert.equal(first.text, 'web-bot__get_positions local-bot__price | get_positions ok | Unknown tool: web-bot__place_order | price for 2');
  assert.equal(orders.length, 0);
  assert.ok((await state()).entries.some((e) => e.author === 'trader' && e.used === 'Web bot: get_positions'));

  await post('/api/programs/tool', { id: 'web-bot', tool: 'place_order', on: true });
  botSession = 's2'; // the bot was restarted
  assert.match((await askAndWait('trader')).text, /place_order ok/);
  assert.equal(orders.length, 1);

  // An app that asks from outside does not get them.
  const { result } = await post('/mcp?as=someone', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.ok(!result.tools.some((t) => t.name.includes('__')));
  await post('/api/programs', { id: 'web-bot' });
  assert.ok((await (await fetch(`${BASE}/api/programs`)).json())[0].tools[1].on);
  await post('/api/programs/remove', { id: 'web-bot' });
  await post('/api/programs/remove', { id: 'local-bot' });
  assert.match((await askAndWait('trader')).text, /^\| Unknown tool: web-bot__get_positions/);
});

test('your own agent joins over A2A, asks back, and continues the same task', async () => {
  only('hello');
  const base = `http://127.0.0.1:${bot.address().port}`;
  assert.match((await post('/api/a2a', { address: `http://127.0.0.1:${ai.address().port}` })).error, /key/);
  assert.deepEqual(await post('/api/a2a', { address: base }), { agent: 'bot-agent' });
  assert.equal((await askAndWait('bot-agent', 'sell it')).text, 'How many?');
  assert.equal((await askAndWait('bot-agent', 'five')).text, 'Sold.\n\n```json\n{\n  "qty": 5\n}\n```');
  assert.equal(sent[0].taskId, undefined);
  assert.deepEqual([sent[1].taskId, sent[1].contextId, sent[1].version, sent[1].metadata.text], ['task-1', 'ctx-1', '1.0', 'five']);
  assert.deepEqual(await post('/api/a2a', { address: `${base}/old` }), { agent: 'old-bot' });
  assert.equal((await askAndWait('old-bot')).text, 'message/send user text');
  await post('/api/disconnect', { id: 'bot-agent' });
  assert.deepEqual(await post('/api/a2a', { address: base }), { agent: 'bot-agent' });
});

test('an outside agent finds and asks the group over A2A', async () => {
  only('hello', 'echo', 'slow');
  const { id: chat } = await post('/api/chat', { name: 'For the bot', members: ['hello', 'echo'] });
  const card = await (await fetch(`${BASE}/.well-known/agent-card.json?as=my-bot&chat=${chat}`)).json();
  assert.deepEqual(card.skills.map((s) => s.id), ['hello', 'echo']);
  const rpc = async (url, method, params, version = '1.0') => (await fetch(url, { method: 'POST', headers: { 'a2a-version': version }, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) })).json();
  const { url } = card.supportedInterfaces[0];
  const message = { messageId: 'm', role: 'ROLE_USER', parts: [{ text: 'buy now?' }] };

  const { task } = (await rpc(url, 'SendMessage', { message })).result;
  assert.deepEqual([task.status.state, task.contextId, task.artifacts.map((a) => a.name)], ['TASK_STATE_COMPLETED', chat, ['hello', 'echo']]);
  assert.match(task.artifacts[1].parts[0].text, /my-bot is working on something[^]*buy now\?$/);
  assert.equal((await rpc(url, 'GetTask', { id: task.id })).result.id, task.id);
  assert.equal((await rpc(url.replace('my-bot', 'other'), 'GetTask', { id: task.id })).error.code, -32001);
  assert.equal((await rpc(url, 'SendMessage', { message: { ...message, taskId: task.id } })).error.code, -32004);
  assert.equal((await rpc(url, 'SendMessage', { message: { ...message, contextId: 'nope' } })).error.code, -32602);
  assert.equal((await rpc(url, 'SendMessage', { message }, '0.3')).error.code, -32009);
  assert.equal((await rpc(url, 'SendStreamingMessage', { message })).error.code, -32004);

  const alone = `${BASE}/a2a/slow?as=my-bot`;
  const started = (await rpc(alone, 'SendMessage', { message, configuration: { returnImmediately: true } })).result.task;
  assert.equal(started.status.state, 'TASK_STATE_WORKING');
  assert.equal((await rpc(alone, 'CancelTask', { id: started.id })).result.status.state, 'TASK_STATE_CANCELED');
  assert.equal((await rpc(alone, 'CancelTask', { id: started.id })).error.code, -32002);
});

test('ChatGPT joins with its own sign-in, uses the hub tools and signs out', async () => {
  only('hello');
  const file = () => JSON.parse(readFileSync(join(dir, 'chatgpt.json'), 'utf8'));
  // What the browser does: OpenAI's page, then back to the hub.
  const signIn = async (change = {}) => {
    const address = new URL((await post('/api/connect', { id: 'chatgpt' })).signIn);
    const asked = Object.fromEntries(address.searchParams);
    Object.assign(login, { challenge: asked.code_challenge, nonce: asked.nonce });
    const page = await fetch(`${asked.redirect_uri}?${new URLSearchParams({ code: 'code', state: asked.state, client_id: 'oaiapp_1', ...change })}`);
    return { asked, text: await page.text() };
  };
  const connected = () => 'chatgpt' in JSON.parse(readFileSync(join(dir, 'connections.json'), 'utf8'));

  const forged = await signIn({ state: 'other' });
  assert.match(forged.text, /out of date/);
  assert.equal(forged.asked.redirect_uri, `${BASE}/auth/callback`);
  assert.equal(forged.asked.client_id, 'dynamic_agent_client');
  assert.match((await signIn({ error: 'access_denied' })).text, /did not allow/);
  login.scope = 'openid';
  assert.match((await signIn()).text, /not allowed to use your ChatGPT plan/);
  assert.equal(connected(), false);
  login.scope = 'openid chatgpt.tokens.use.direct';
  const again = await signIn();
  assert.match(again.text, /connected/);
  assert.deepEqual([again.asked.client_id, again.asked.agent_name_hint, again.asked.ext_agent_host_id], ['oaiapp_1', undefined, forged.asked.ext_agent_host_id]);
  assert.deepEqual(await (await fetch(`${BASE}/api/signin?id=chatgpt`)).json(), { status: 'done' });
  assert.equal(statSync(join(dir, 'chatgpt.json')).mode & 0o777, 0o600);

  // The first token has run out, so it is renewed once and then kept.
  const m = await askAndWait('chatgpt', 'remember the plan');
  assert.equal(m.status, 'done', m.error);
  assert.match(m.text, /^Noted: /);
  assert.equal(readFileSync(join(dir, 'brain', 'Launch day.md'), 'utf8').includes('Ship on Friday.'), true);
  assert.deepEqual([login.refreshes, file().refresh], [1, 'refresh-2']);
  const [first] = login.asked;
  assert.deepEqual([first.model, first.store, first.stream, first.tools.map((t) => t.type)], ['best', false, true, ['web_search', 'namespace']]);
  assert.ok(!JSON.stringify(await (await fetch(`${BASE}/api/providers`)).json()).includes('access-2'));

  login.limit = true;
  assert.match(JSON.stringify(await askAndWait('chatgpt', 'more')), /limit of your ChatGPT plan/);
  await post('/api/disconnect', { id: 'chatgpt' });
  assert.deepEqual([login.revoked, file().access, file().refresh, file().clientId], [['refresh-2'], undefined, undefined, 'oaiapp_1']);
});
