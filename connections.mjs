// Which AIs are connected, how each one starts, and where their API keys are kept.
import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { chatgptAccount } from './chatgpt.mjs';

const DIR = import.meta.dirname;
const HOME = homedir();
const KEYCHAIN = process.env.HUB_KEYCHAIN ?? 'Agent Hub';
const providers = JSON.parse(readFileSync(process.env.HUB_PROVIDERS ?? join(DIR, 'providers.json'), 'utf8'));

export const DATA = process.env.HUB_DATA ?? join(HOME, 'Library', 'Application Support', 'Agent Hub');
const FILE = join(DATA, 'connections.json');
mkdirSync(DATA, { recursive: true, mode: 0o700 });
export const chatgpt = providers.chatgpt && chatgptAccount(join(DATA, 'chatgpt.json'), providers.chatgpt);

export const fill = (value, values) => (typeof value === 'string' ? value : JSON.stringify(value))
  .replace(/\{(prompt|hub|id|dir|data|home|bin)\}/g, (whole, key) => values[key] ?? whole);
export const paths = { dir: DIR, data: DATA, home: HOME };

// Codex and OpenClaw get their own settings here. They keep the user's sign-in but not their personal instructions.
writeFileSync(join(DATA, 'openclaw.json'), fill(readFileSync(join(DIR, 'connect', 'openclaw.json'), 'utf8'), paths));
mkdirSync(join(DATA, 'codex'), { recursive: true });
const codexSignIn = join(DATA, 'codex', 'auth.json');
const theirSignIn = join(HOME, '.codex', 'auth.json');
// A link to nothing would make a new login fail.
if (lstatSync(codexSignIn, { throwIfNoEntry: false }) && !existsSync(codexSignIn)) unlinkSync(codexSignIn);
if (!existsSync(codexSignIn) && existsSync(theirSignIn)) symlinkSync(theirSignIn, codexSignIn);

const read = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {});
function write(connections) {
  writeFileSync(`${FILE}.new`, JSON.stringify(connections, null, 2), { mode: 0o600 });
  renameSync(`${FILE}.new`, FILE);
}

// Reads the file again right before writing, so two changes at the same time do not undo each other.
const save = (id, connection) => write({ ...read(), [id]: connection });

// Everyone who is or was connected. Read on every use, so editing the file needs no restart.
export const everyAgent = () => Object.fromEntries(Object.entries(read()).map(([id, c]) => [id, { name: id, about: '', ...providers[c.provider], ...c }]));
export const loadAgents = () => Object.fromEntries(Object.entries(everyAgent()).filter(([, a]) => !a.off));

export function findBin(agent) {
  for (const option of agent.bins ?? []) {
    const bin = fill(option, paths);
    const found = isAbsolute(bin) ? [bin] : process.env.PATH.split(delimiter).map((folder) => join(folder, bin));
    const hit = found.find((file) => existsSync(file));
    if (hit) return hit;
  }
}

export function envFor(agent, values = paths) {
  const env = { ...process.env };
  for (const [key, value] of Object.entries(agent.env ?? {})) env[key] = fill(value, values);
  return env;
}

// Keys go to the macOS Keychain over stdin, so they never show up in a file or in the process list.
function keychain(command) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => (code || err ? reject(new Error('The Mac Keychain did not save the key.')) : resolve()));
    child.stdin.end(`${command}\n`);
  });
}
export const saveKey = (id, key) => {
  if (!/^[\w.:\-+/=]{8,400}$/.test(key)) throw new Error('That does not look like an API key.');
  return keychain(`add-generic-password -U -s "${KEYCHAIN}" -a "${id}" -w "${key}"`);
};
export const removeKey = (id) => new Promise((done) => { execFile('/usr/bin/security', ['delete-generic-password', '-s', KEYCHAIN, '-a', id], () => done()); });
export const keyFor = (id) => new Promise((resolve, reject) => {
  execFile('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN, '-a', id, '-w'], (e, out) =>
    (e ? reject(new Error('Its API key is missing. Connect it again.')) : resolve(out.trim())));
});

const NOT_CHAT = /embed|whisper|tts|audio|realtime|transcri|image|imagine|video|moderation|rerank|ocr|dall-e|sora|speech|^sam-/i;

async function getModels(provider, key) {
  const get = async (url) => {
    const res = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) })
      .catch(() => { throw new Error(`Could not reach ${provider.name}. Check your internet connection.`); });
    if ([400, 401, 403].includes(res.status)) throw new Error(`${provider.name} did not accept this key.`);
    if (!res.ok) throw new Error(`${provider.name} answered with error ${res.status}. Try again later.`);
    return res.json();
  };
  if (provider.verify) await get(provider.verify);
  const { data = [] } = await get(provider.models ?? `${provider.api}/models`);
  return data.sort((a, b) => (b.created ?? 0) - (a.created ?? 0)).map((m) => m.id).filter((id) => !NOT_CHAT.test(id));
}

const LOCAL_LOGOS = [[/qwen|qwq/, 'qwen'], [/deepseek/, 'deepseek'], [/gemma/, 'gemma'], [/kimi/, 'kimi'], [/llama/, 'meta'], [/stral/, 'mistral'], [/gpt/, 'openai'], [/^phi/, 'microsoft'], [/glm/, 'zai'], [/minimax/, 'minimax'], [/command|aya/, 'cohere'], [/nemotron/, 'nvidia']];

async function localModels() {
  const { ollama } = providers;
  if (!ollama) return [];
  const res = await fetch(new URL('/api/tags', ollama.api), { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
  if (!res?.ok) return [];
  return (await res.json()).models.map((m) => m.name).filter((model) => !NOT_CHAT.test(model)).map((model) => {
    const [family, tag] = model.split(':');
    return {
      model,
      name: family[0].toUpperCase() + family.slice(1),
      about: /cloud$/.test(tag) ? `${model}, on Ollama's servers with your Ollama account.` : `${model}, free and running on this Mac.`,
      logo: LOCAL_LOGOS.find(([pattern]) => pattern.test(family))?.[1] ?? ollama.logo,
    };
  });
}

export async function listProviders() {
  const agents = Object.entries(loadAgents());
  const connected = (provider, model) => agents.find(([, a]) => a.provider === provider && (!model || a.model === model));
  const list = Object.entries(providers).filter(([, p]) => !p.local).map(([id, p]) => ({
    id, name: p.name, about: p.about, logo: p.logo, keyUrl: p.keyUrl, install: p.install,
    kind: p.auth ? 'signin' : p.api ? 'key' : 'app',
    found: Boolean(p.api || findBin(p)),
    agent: connected(id)?.[0],
    model: connected(id)?.[1].model,
    link: p.link?.app,
    from: p.link?.from ?? p.link?.app,
    linked: connected(id)?.[1].linked,
    plan: p.plan,
    usage: p.usage,
  }));
  const local = (await localModels()).map((m) => ({ ...m, id: 'ollama', kind: 'local', found: true, agent: connected('ollama', m.model)?.[0] }));
  const remote = agents.filter(([, a]) => a.a2a).map(([id, a]) => ({ id, agent: id, name: a.name, about: a.about, kind: 'a2a', found: true, address: a.a2a.url }));
  return [...remote, ...list, ...local];
}

// Connects one AI. For one that needs a key, the first call checks the key and returns the models to choose from.
export async function connect({ id, key, model, redirect }) {
  const provider = Object.hasOwn(providers, id) ? providers[id] : undefined;
  if (!provider) throw new Error('Unknown AI.');

  if (provider.auth) return { signIn: chatgpt.begin(redirect) };
  if (provider.local) {
    const all = await localModels();
    const found = all.find((m) => m.model === model);
    if (!found) throw new Error('Ollama does not have that model. Is Ollama open?');
    const [family, tag = ''] = model.split(':').map((part) => part.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    const taken = Object.hasOwn(read(), family) && read()[family].model !== model;
    const agent = taken ? `${family}-${tag}` : family;
    save(agent, { provider: id, model, about: found.about, logo: found.logo, name: taken ? `${found.name} ${tag}` : found.name });
    return { agent };
  }
  if (provider.api) {
    if (key) {
      const models = await getModels(provider, key.trim());
      await saveKey(id, key.trim());
      if (!model) return { models };
    }
    if (typeof model !== 'string' || !model) throw new Error('Choose a model.');
    await keyFor(id);
    save(id, { provider: id, model });
    return { agent: id };
  }

  const bin = findBin(provider);
  if (!bin) return provider.install.command && provider.signIn?.run ? { login: provider.signIn.account, install: provider.install } : { help: provider.install };
  if (provider.check) {
    const signedIn = await new Promise((done) => {
      // Cursor reports success even when it says that nobody is signed in.
      execFile(bin, provider.check, { cwd: HOME, env: envFor(provider), timeout: 60_000 }, (e, out, err) => done(!e && !/not (logged|signed) in/i.test(out + err))).stdin.end();
    });
    if (!signedIn) return provider.signIn.run ? { login: provider.signIn.account } : { help: provider.signIn };
  }
  save(id, { ...read()[id], provider: id, off: undefined });
  return { agent: id };
}

// Runs the AI's own login command, after its official installer if the program is missing.
// The login opens a page in the browser and ends when the user is done there.
let login;
const plain = (text) => text.replace(/\x1b\[[\d;?]*[a-z]/gi, ''); // without colours
const endLogin = () => { try { process.kill(-login.child.pid, 'SIGTERM'); } catch { /* none, or already gone */ } };
process.on('exit', endLogin);
export function logIn(id) {
  const provider = Object.hasOwn(providers, id) ? providers[id] : undefined;
  if (!provider?.signIn?.run || !(findBin(provider) || provider.install?.command)) throw new Error('This AI has no login page.');
  endLogin();
  const current = { id, status: 'waiting' };
  login = current;
  const run = (status, what, cmd, args) => new Promise((resolve, reject) => {
    if (login !== current) return reject(new Error('Stopped.'));
    let said = '';
    const child = spawn(cmd, args, { cwd: HOME, env: envFor(provider), detached: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10 * 60_000 });
    Object.assign(current, { status, child });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { said = (said + d).slice(-8000);
      // For when the browser does not open by itself. A page that ends with a code to paste is no use here.
      if (status !== 'waiting') return;
      const known = current.link;
      current.link = /paste code/i.test(said) ? undefined : plain(said).match(/https:\/\/\S+(?=\s)/)?.[0];
      if (/open this url/i.test(said) && current.link && !known) spawn('open', [current.link], { stdio: 'ignore' }).on('error', () => {});
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) return resolve();
      // What the program said, without links and anything that could be a code or token.
      const why = plain(said).replace(/https?:\S+|[\w-]{25,}/g, '').trim().split('\n').slice(-3).join(' ').slice(-300);
      reject(new Error(`${what} did not finish. Try again.${why ? ` ${provider.name} said: ${why}` : ''}`));
    });
  });
  (async () => {
    if (!findBin(provider)) await run('installing', 'The installation', '/bin/bash', ['-o', 'pipefail', '-c', provider.install.command]);
    const bin = findBin(provider);
    if (!bin) throw new Error(`${provider.name} was installed, but Agent Hub cannot find it. Quit and reopen Agent Hub, then try again.`);
    await run('waiting', 'The login', bin, provider.signIn.run);
    if (!(await connect({ id })).agent) throw new Error('The login did not finish. Try again.');
    current.status = 'done';
  })().catch((e) => Object.assign(current, { status: 'failed', error: e.message }));
}
export function signInStatus(id) {
  if (providers[id]?.auth) return chatgpt.status();
  return login?.id === id ? { status: login.status, error: login.error, link: login.link } : {};
}

// The browser comes back here after the user signed in to ChatGPT.
export async function finishSignIn(query) {
  await chatgpt.finish(query);
  save('chatgpt', { provider: 'chatgpt' });
}

// Kept in the file as "off", so old messages still show who wrote them.
export async function disconnect(agent) {
  if (!Object.hasOwn(read(), agent)) return;
  if (read()[agent].linked) await setLink({ id: agent, on: false });
  const connections = read();
  const { provider } = connections[agent];
  save(agent, { ...connections[agent], off: true });
  if (providers[provider]?.keyUrl) await removeKey(provider);
  if (providers[provider]?.auth) await chatgpt.signOut();
  if (connections[agent].hasKey) await removeKey(`agent-${agent}`);
}

// An agent of your own, reached over A2A.
export async function addRemote({ name, about, a2a }, key) {
  const id = idFrom(name);
  const old = read()[id];
  if (old && !(old.a2a && old.off)) throw new Error(`There is already an AI called ${name}.`);
  if (key) await saveKey(`agent-${id}`, key);
  save(id, { name, about, a2a, hasKey: Boolean(key) });
  return { agent: id };
}

export function idFrom(name) {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20).replace(/^-|-$/g, '');
  if (!id || id === 'you' || id === 'everyone') throw new Error('Give it another name, with letters or numbers.');
  return id;
}

const LOCAL = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'];
export const isLocal = (address) => LOCAL.includes(new URL(address).hostname);
export function checkSafe(address, key) {
  if (key && !address.startsWith('https:') && !isLocal(address)) throw new Error('Use an https address, so the key is not sent in the open.');
}

// The chat in the Claude app has no command for this, only a settings file. Everything else in it stays as it is.
function setInFile(file, on, args) {
  if (!existsSync(file)) return;
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.mcpServers ??= {};
  if (on) config.mcpServers['agent-hub'] = { command: process.execPath, args: [join(import.meta.dirname, 'connect', 'bridge.mjs'), ...args] };
  else delete config.mcpServers['agent-hub'];
  writeFileSync(`${file}.new`, JSON.stringify(config, null, 2), { mode: statSync(file).mode });
  renameSync(`${file}.new`, file);
}

// Adds the hub to the app you use every day (Claude Code, Codex, Antigravity) with that app's own command, or takes it out.
export async function setLink({ id, on, hub }) {
  const agent = Object.hasOwn(read(), id) ? read()[id] : undefined;
  const provider = providers[agent?.provider];
  const bin = provider?.link && findBin(provider);
  if (!bin) throw new Error('This AI has no app to add the hub to.');
  const run = (args) => new Promise((resolve, reject) => {
    execFile(bin, args.map((arg) => fill(arg, { hub })), { timeout: 20_000 }, (e, out, err) =>
      (e ? reject(new Error(`${provider.link.from ?? provider.link.app} did not accept the change: ${(err || out || e.message).trim().slice(-300)}`)) : resolve()));
  });
  // Added or taken out by hand already is fine.
  const already = on ? /already exists/i : /not found|no mcp server/i;
  await run(on ? provider.link.add : provider.link.remove).catch((e) => { if (!already.test(e.message)) throw e; });
  if (provider.link.config) setInFile(fill(provider.link.config, paths), on, [hub, join(DATA, `${id}-app.json`)]);
  save(id, { ...read()[id], linked: on });
}
