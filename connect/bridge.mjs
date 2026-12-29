// For apps that can only start a program, such as the chat in the Claude app: passes each message on to the hub and back.
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const [hub, file] = process.argv.slice(2);
const APP = resolve(import.meta.dirname, '../../../..');
// What the hub said about itself last time, so the app can start while the hub is closed.
let seen = {};
try { seen = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first time */ }

async function pass(message) {
  const res = await fetch(hub, { method: 'POST', body: JSON.stringify(message) });
  if (res.status === 202) return undefined;
  const reply = await res.json();
  if (message.method !== 'tools/call' && JSON.stringify(seen[message.method]) !== JSON.stringify(reply)) {
    seen[message.method] = reply;
    writeFileSync(file, JSON.stringify(seen), { mode: 0o600 });
  }
  return reply;
}

async function answer(message) {
  const { id, method } = message;
  // Only a hub that is closed is tried again, so a question is never asked twice.
  const closed = (e) => { if (e.cause?.code !== 'ECONNREFUSED') throw e; };
  try {
    return await pass(message);
  } catch (e) {
    closed(e);
  }
  if (id === undefined) return undefined;
  if (seen[method]) return { ...seen[method], id };
  if (APP.endsWith('.app')) {
    execFile('/usr/bin/open', [APP], () => {});
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try { return await pass(message); } catch (e) { closed(e); }
    }
  }
  throw new Error('Agent Hub is closed. Open it and try again.');
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  const reply = await answer(message).catch((e) => ({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: e.message } }));
  if (reply && message.id !== undefined) process.stdout.write(`${JSON.stringify(reply)}\n`);
}).on('close', () => process.exit());
