// Your own programs that speak MCP, such as a trading bot. The agents in the chat can use the tools you switch on.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DATA, checkSafe, idFrom, keyFor, removeKey, saveKey } from './connections.mjs';

const FILE = join(DATA, 'programs.json');
const TIMEOUT_MS = 45_000; // some agents drop a tool call after 60s
const MAX_RESULT = 20_000; // characters

const read = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {});
function write(programs) {
  writeFileSync(`${FILE}.new`, JSON.stringify(programs, null, 2), { mode: 0o600 });
  renameSync(`${FILE}.new`, FILE);
}
const find = (id) => {
  const programs = read();
  if (!Object.hasOwn(programs, id)) throw new Error('That program is not connected.');
  return programs[id];
};
const isUrl = (address) => /^https?:\/\//i.test(address);
const keyName = (id) => `program-${id}`;

async function answerFrom(res, id) {
  if (!res.headers.get('content-type')?.includes('text/event-stream')) {
    return res.json().catch(() => { throw new Error('This address does not speak MCP. It often ends in /mcp.'); });
  }
  let text = '';
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    text = (text + chunk).replaceAll('\r\n', '\n');
    for (let end; (end = text.indexOf('\n\n')) >= 0; text = text.slice(end + 2)) {
      const data = text.slice(0, end).split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n');
      const message = data.trim() && JSON.parse(data);
      if (message && message.id === id && !message.method) return message;
    }
  }
  throw new Error('It closed the connection without an answer.');
}

function overHttp(address, key) {
  let session;
  const link = {
    async send(message) {
      const res = await fetch(address, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(key && { authorization: `Bearer ${key}` }),
          ...(session && { 'mcp-session-id': session }),
          ...(link.version && { 'mcp-protocol-version': link.version }),
        },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).catch((e) => { throw new Error(e.name === 'TimeoutError' ? 'It did not answer in time.' : 'It is not running, or the address is wrong.'); });
      if ([401, 403].includes(res.status)) throw new Error(key ? 'It did not accept the key.' : 'It needs a key.');
      if (session && res.status === 404) throw Object.assign(new Error('It was restarted. Try again.'), { expired: true });
      if (!res.ok) throw new Error(`It answered with error ${res.status}. Check the address: it often ends in /mcp.`);
      session = res.headers.get('mcp-session-id') ?? session;
      if (message.id !== undefined) return answerFrom(res, message.id);
      await res.body?.cancel();
    },
    close() {},
  };
  return link;
}

function overCommand(command) {
  // Its own process group, so closing it also stops whatever it started.
  const child = spawn('/bin/zsh', ['-c', command], { cwd: homedir(), detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let rest = '';
  let err = '';
  let gone;
  const tell = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  child.stdin.on('error', () => { /* reported by close */ });
  child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-300); });
  child.stdout.setEncoding('utf8').on('data', (d) => {
    const lines = (rest + d).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      let message;
      try { message = JSON.parse(line); } catch { continue; } // a stray print, not a message
      if (!message.method) waiting.get(message.id)?.(message);
      else if (message.id !== undefined) {
        tell({ jsonrpc: '2.0', id: message.id, ...(message.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Not supported' } }) });
      }
    }
  });
  const link = {
    send: (message) => new Promise((resolve, reject) => {
      if (gone) return reject(gone);
      tell(message);
      if (message.id === undefined) return resolve();
      const done = (reply) => {
        clearTimeout(timer);
        waiting.delete(message.id);
        if (reply instanceof Error) reject(reply);
        else resolve(reply);
      };
      const timer = setTimeout(done, TIMEOUT_MS, new Error('It did not answer in time.'));
      waiting.set(message.id, done);
    }),
    close() { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } },
  };
  const end = (e) => {
    gone = e;
    for (const done of [...waiting.values()]) done(e);
    link.onGone?.();
  };
  child.on('error', end);
  child.on('close', () => end(new Error(`It stopped. ${err.trim()}`.trim())));
  return link;
}

async function open(address, key) {
  const link = isUrl(address) ? overHttp(address, key) : overCommand(address);
  let count = 0;
  const request = async (method, params) => {
    const { error, result } = await link.send({ jsonrpc: '2.0', id: ++count, method, params });
    if (error) throw new Error(error.message);
    return result;
  };
  try {
    const hello = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'agent-hub', version: '1.0.0' } });
    link.version = hello.protocolVersion;
    await link.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  } catch (e) {
    link.close();
    throw e;
  }
  return { link, request };
}

const sessions = new Map(); // id -> promise of an open connection
function sessionFor(id, { address, hasKey }) {
  if (!sessions.has(id)) {
    const session = (async () => open(address, hasKey ? await keyFor(keyName(id)) : undefined))();
    const forget = () => { if (sessions.get(id) === session) sessions.delete(id); };
    sessions.set(id, session);
    session.then(({ link }) => { link.onGone = forget; }, forget);
  }
  return sessions.get(id);
}
function close(id) {
  sessions.get(id)?.then(({ link }) => link.close(), () => {});
  sessions.delete(id);
}
export const closePrograms = () => Promise.allSettled([...sessions.values()].map(async (session) => (await session).link.close()));

async function toolsOf({ request }) {
  const tools = [];
  let cursor;
  do {
    const page = await request('tools/list', cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor && tools.length < 500);
  return tools;
}

// Connects a program, or with only an id, asks a connected one for its tools again.
// A tool is on from the start only if the program says that it just reads.
export async function connectProgram({ id, name, address, key }) {
  const adding = !id;
  let program;
  if (adding) {
    name = String(name ?? '').trim().slice(0, 40);
    address = String(address ?? '').trim();
    key = String(key ?? '').trim();
    id = idFrom(name);
    if (!address) throw new Error('Enter its address, or the command that starts it.');
    if (Object.hasOwn(read(), id)) throw new Error('A program with this name is already connected.');
    if (key && !isUrl(address)) throw new Error('A key only works with a web address. Let the command read its own settings instead.');
    checkSafe(address, key);
    if (key) await saveKey(keyName(id), key);
    program = { name, address, hasKey: Boolean(key), tools: [] };
  } else {
    program = find(id);
    close(id);
  }
  try {
    const tools = await toolsOf(await sessionFor(id, program));
    const before = new Map((read()[id] ?? program).tools.map((t) => [t.name, t]));
    program.tools = tools.map(({ name: tool, title, description = '', inputSchema, annotations }) => {
      const reads = annotations?.readOnlyHint === true;
      const old = before.get(tool);
      // One that only read before and can now change things has to be switched on again.
      return { name: tool, title: title ?? annotations?.title, description, inputSchema, reads, on: old && (reads || !old.reads) ? old.on : reads };
    });
  } catch (e) {
    if (adding) {
      close(id);
      if (key) await removeKey(keyName(id));
    }
    throw new Error(`Could not connect to ${program.name}. ${e.message}`);
  }
  write({ ...read(), [id]: program });
  return { id };
}

export const listPrograms = () => Object.entries(read()).map(([id, p]) => ({
  id, name: p.name, address: p.address, tools: p.tools.map(({ name, title, description, reads, on }) => ({ name, title, description, reads, on })),
}));

export function setProgramTool({ id, tool, on }) {
  const program = find(id);
  const found = program.tools.find((t) => t.name === tool);
  if (!found) throw new Error('That program has no such tool.');
  found.on = on === true;
  write({ ...read(), [id]: program });
}

export async function removeProgram(id) {
  const { hasKey } = find(id);
  close(id);
  const { [id]: removed, ...others } = read();
  write(others);
  if (hasKey) await removeKey(keyName(id));
}

// "tradeos__get_positions". Agents see it behind a prefix of their own, and the whole may be 64 characters.
const fullName = (id, tool) => `${id}__${tool.replace(/[^\w-]/g, '_')}`.slice(0, 54);
const usable = () => Object.entries(read()).flatMap(([id, program]) => program.tools.filter((t) => t.on).map((tool) => ({ id, program, tool, name: fullName(id, tool.name) })));

export const programNames = () => [...new Set(usable().map((u) => u.program.name))];
export const programTools = () => usable().map(({ name, program, tool }) => ({
  name,
  description: `${program.name}: ${tool.description || tool.title || tool.name}${tool.reads ? '' : ' (This can change something.)'}`,
  inputSchema: tool.inputSchema,
}));
export const programTool = (name) => usable().find((u) => u.name === name);

export async function useProgram({ id, program, tool }, args) {
  const call = async () => (await sessionFor(id, program)).request('tools/call', { name: tool.name, arguments: args });
  let result;
  try {
    // Only a refused session is tried again. Repeating anything else could place an order twice.
    result = await call().catch((e) => {
      if (!e.expired) throw e;
      close(id);
      return call();
    });
  } catch (e) {
    throw new Error(`${program.name}: ${e.message}`);
  }
  const text = (result.content ?? []).map((part) => part.text ?? part.resource?.text ?? `(${part.type})`).join('\n') || JSON.stringify(result.structuredContent ?? 'Done.');
  if (result.isError) throw new Error(`${program.name}: ${text.slice(0, 2000)}`);
  return text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n(Cut short.)` : text;
}
