// A2A, the open protocol for agents that talk to each other: https://a2a-protocol.org
// The hub speaks it both ways: your own agent can join the chat, and it can ask the agents here.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { addRemote, checkSafe, isLocal, keyFor } from './connections.mjs';

const POLL_MS = 1500;

async function request(url, { key, version, body, signal = AbortSignal.timeout(20_000) } = {}) {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { accept: 'application/json', ...(body && { 'content-type': 'application/json' }), ...(version && { 'a2a-version': version }), ...(key && { authorization: `Bearer ${key}` }) },
    body: body && JSON.stringify(body),
    signal,
  }).catch((e) => { throw signal.aborted && signal.reason === e ? e : new Error('It is not running, or the address is wrong.'); });
  if ([401, 403].includes(res.status)) throw new Error(key ? 'It did not accept the key.' : 'It needs a key.');
  const answer = await res.json().catch(() => undefined);
  if (!answer || (!res.ok && !answer.error)) throw Object.assign(new Error(`It answered with error ${res.status}.`), { status: res.status });
  return answer;
}

// Reads the agent's card, which says who it is and where it listens, and adds it to the chat.
export async function connectRemote({ address, key }) {
  key = String(key ?? '').trim();
  const base = URL.parse(String(address ?? '').trim());
  if (!base || !/^https?:$/.test(base.protocol)) throw new Error('Enter a web address that starts with http.');
  checkSafe(base.href, key);
  if (!base.pathname.endsWith('.json')) base.pathname = `${base.pathname.replace(/\/$/, '')}/.well-known/agent-card.json`;
  let card;
  try {
    card = await request(base, { key });
  } catch (e) {
    throw new Error(e.status ? 'No agent card was found at this address, so it does not speak A2A.' : e.message);
  }
  // Version 1.0 lists its interfaces. Older cards have one address, and maybe others.
  const ways = card.supportedInterfaces ?? [
    { url: card.url, protocolBinding: card.preferredTransport ?? 'JSONRPC', protocolVersion: card.protocolVersion ?? '0.3' },
    ...(card.additionalInterfaces ?? []).map((i) => ({ url: i.url, protocolBinding: i.transport, protocolVersion: card.protocolVersion ?? '0.3' })),
  ];
  const way = ways.find((i) => i.protocolBinding === 'JSONRPC' && /^(1\.0|0\.3)/.test(i.protocolVersion) && URL.canParse(i.url));
  if (!card.name || !way) throw new Error('This agent has no connection the hub can use. It needs A2A 1.0 or 0.3 with JSON-RPC.');
  checkSafe(way.url, key);
  if (key && new URL(way.url).host !== base.host && !(isLocal(way.url) && isLocal(base.href))) throw new Error('Its card points to a different website, so the key was not sent there.');
  return addRemote({
    name: String(card.name).trim().slice(0, 40),
    about: String(card.description ?? '').trim().slice(0, 300),
    a2a: { url: way.url, version: way.protocolVersion.slice(0, 3), tenant: way.tenant },
  }, key);
}

const textOf = (parts = []) => parts.map((p) => p.text ?? (p.data === undefined ? `(${p.filename ?? p.file?.name ?? 'a file'})` : `\`\`\`json\n${JSON.stringify(p.data, null, 2)}\n\`\`\``)).join('\n\n').trim();
// "TASK_STATE_INPUT_REQUIRED" in 1.0, "input-required" in 0.3
const stateOf = (task) => (task.status?.state ?? '').replace('TASK_STATE_', '').replaceAll('-', '_').toUpperCase();

// Sends the message as a task and follows it to the end. When the agent asks something back, the
// answer has "waiting", which goes along with the next message so that it continues the same task.
export async function askRemote({ id, agent, prompt, about, waiting, signal }) {
  const { url, version, tenant } = agent.a2a;
  const old = version === '0.3';
  const key = agent.hasKey ? await keyFor(`agent-${id}`) : undefined;
  const call = async (method, params, until = signal) => {
    const body = { jsonrpc: '2.0', id: randomUUID(), method, params: { ...params, ...(tenant && { tenant }) } };
    const { error, result } = await request(url, { key, version, body, signal: until });
    if (error) throw new Error(error.message);
    return result;
  };
  const message = {
    messageId: randomUUID(),
    role: old ? 'user' : 'ROLE_USER',
    parts: [{ ...(old && { kind: 'text' }), text: prompt }],
    metadata: about, // the bare message, for a program that does not want the whole conversation
    ...(old && { kind: 'message' }),
    ...waiting,
  };
  const sent = await call(old ? 'message/send' : 'SendMessage', { message, configuration: old ? { blocking: false } : { returnImmediately: true } });
  let task = old ? sent.kind === 'task' && sent : sent.task;
  if (!task) return { text: textOf((old ? sent : sent.message)?.parts) };
  try {
    while (['SUBMITTED', 'WORKING'].includes(stateOf(task))) {
      await sleep(POLL_MS, undefined, { signal });
      task = await call(old ? 'tasks/get' : 'GetTask', { id: task.id });
    }
  } catch (e) {
    if (!signal.aborted) throw e;
    call(old ? 'tasks/cancel' : 'CancelTask', { id: task.id }, AbortSignal.timeout(5000)).catch(() => {});
    throw signal.reason;
  }
  const said = textOf(task.status.message?.parts);
  const state = stateOf(task);
  if (state === 'INPUT_REQUIRED') return { text: said || 'I need more information.', waiting: { taskId: task.id, contextId: task.contextId } };
  if (state !== 'COMPLETED') throw new Error(said || `It ended the task as "${state.toLowerCase().replaceAll('_', ' ')}".`);
  return { text: (task.artifacts ?? []).map((a) => textOf(a.parts)).filter(Boolean).join('\n\n') || said };
}

// The other way round: the card and the tasks of the agents in the hub.
export const cardFor = ({ url, name, about, skills }) => ({
  name,
  description: about,
  version: '1.0.0',
  supportedInterfaces: [{ url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  capabilities: { streaming: false, pushNotifications: false },
  defaultInputModes: ['text/plain', 'application/json'],
  defaultOutputModes: ['text/plain'],
  skills: skills.map((s) => ({ id: s.id, name: s.name, description: s.about || s.name, tags: ['chat'] })),
});

const fail = (code, reason, message) => Object.assign(new Error(message), {
  code, data: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'a2a-protocol.org' }],
});
const invalid = (message) => Object.assign(new Error(message), { code: -32602 });

// The requests that belong to one question, as one task with an answer from each agent.
function taskOf(id, asked) {
  const has = (...states) => asked.some((m) => states.includes(m.status));
  const state = has('queued', 'running') ? 'WORKING' : has('done') ? 'COMPLETED' : has('stopped') ? 'CANCELED' : 'FAILED';
  const problem = state === 'FAILED' && asked.map((m) => `${m.to}: ${m.reply}`).join('\n');
  return {
    id,
    contextId: asked[0].chat,
    status: {
      state: `TASK_STATE_${state}`,
      timestamp: new Date(Math.max(...asked.map((m) => m.endedAt ?? m.startedAt ?? m.at))).toISOString(),
      ...(problem && { message: { messageId: `${id}-status`, contextId: asked[0].chat, taskId: id, role: 'ROLE_AGENT', parts: [{ text: problem }] } }),
    },
    artifacts: asked.filter((m) => m.status === 'done').map((m) => ({ artifactId: m.id, name: m.to, parts: [{ text: m.reply, mediaType: 'text/plain' }] })),
  };
}

// shortcut: no ListTasks, streaming or push notifications. Add them when a client needs more than asking and polling.
export async function answerA2a({ method, params = {} }, version, { ask, find, wait, stop }) {
  if (version !== '1.0') throw fail(-32009, 'VERSION_NOT_SUPPORTED', 'This hub speaks A2A 1.0. Send the header A2A-Version: 1.0.');
  if (method === 'SendMessage') {
    const { message, configuration } = params;
    if (!Array.isArray(message?.parts) || !message.parts.length) throw invalid('The message has no parts.');
    if (message.taskId) {
      if (!find(message.taskId)) throw fail(-32001, 'TASK_NOT_FOUND', 'Task not found');
      throw fail(-32004, 'UNSUPPORTED_OPERATION', 'This task takes no more messages. Start a new one with the same contextId.');
    }
    if (message.parts.some((p) => p.text === undefined && p.data === undefined)) throw fail(-32005, 'CONTENT_TYPE_NOT_SUPPORTED', 'Only text and data are supported.');
    let id;
    try {
      id = ask(textOf(message.parts), message.contextId);
    } catch (e) {
      throw invalid(e.message);
    }
    if (!configuration?.returnImmediately) await wait(id);
    return { task: taskOf(id, find(id)) };
  }
  if (method === 'GetTask' || method === 'CancelTask') {
    const asked = find(params.id);
    if (!asked) throw fail(-32001, 'TASK_NOT_FOUND', 'Task not found');
    if (method === 'CancelTask') {
      if (!asked.some((m) => ['queued', 'running'].includes(m.status))) throw fail(-32002, 'TASK_NOT_CANCELABLE', 'This task has already ended.');
      stop(params.id);
      await wait(params.id);
    }
    return taskOf(params.id, asked);
  }
  if (/PushNotificationConfig/.test(method)) throw fail(-32003, 'PUSH_NOTIFICATION_NOT_SUPPORTED', 'Push notifications are not supported.');
  if (['SendStreamingMessage', 'SubscribeToTask', 'ListTasks', 'GetExtendedAgentCard'].includes(method)) throw fail(-32004, 'UNSUPPORTED_OPERATION', `${method} is not supported.`);
  throw Object.assign(new Error('Method not found'), { code: -32601 });
}
