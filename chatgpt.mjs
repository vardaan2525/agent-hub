// ChatGPT with the user's own plan, through OpenAI's "Sign in with ChatGPT" for apps that run locally.
// https://developers.openai.com/siwc/token-sharing-open-source
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const RESOURCE = 'https://api.openai.com/v1';
const PLAN = 'chatgpt.tokens.use.direct';
const ENDED = 'Your ChatGPT sign-in has ended. On the Agents page, disconnect ChatGPT and connect it again.';

// Holds the sign-in, readable only by this Mac user. The tokens never go to the page or to an agent.
export function chatgptAccount(file, { auth, api }) {
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
  const save = (change) => {
    writeFileSync(`${file}.new`, JSON.stringify({ ...read(), ...change }, null, 2), { mode: 0o600 });
    renameSync(`${file}.new`, file);
  };
  let attempt; // the sign-in that is open in the browser
  let refreshing;

  async function tokens(form) {
    const res = await fetch(`${auth}/api/accounts/oauth/token`, { method: 'POST', body: new URLSearchParams(form), redirect: 'error', signal: AbortSignal.timeout(30_000) })
      .catch(() => { throw new Error('Could not reach ChatGPT. Check your internet connection.'); });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const code = data.error?.code ?? data.error;
    throw Object.assign(new Error(`ChatGPT did not complete the sign-in (${typeof code === 'string' ? code : res.status}). Try again.`), { code });
  }
  const keep = (data) => save({
    access: data.access_token,
    ...(data.refresh_token && { refresh: data.refresh_token }),
    expires: Date.now() + (data.expires_in ?? 3600) * 1000,
  });

  // Proves that the answer is from OpenAI and belongs to this attempt.
  async function checkIdentity(token, clientId, nonce) {
    const [head, body, signature] = String(token).split('.');
    const part = (text) => JSON.parse(Buffer.from(text, 'base64url'));
    const { alg, kid } = part(head);
    const { keys } = await (await fetch(`${auth}/.well-known/jwks.json`, { signal: AbortSignal.timeout(20_000) })).json();
    const key = keys.find((k) => k.kid === kid);
    const claims = part(body);
    const valid = alg === 'RS256' && key
      && verify('RSA-SHA256', Buffer.from(`${head}.${body}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'))
      && claims.iss === auth && [claims.aud].flat().includes(clientId) && claims.exp * 1000 > Date.now() && claims.nonce === nonce;
    if (!valid) throw new Error('The sign-in could not be verified. Try again.');
    return claims;
  }

  async function complete(query, { state, nonce, verifier, redirect }) {
    if (query.get('state') !== state) throw new Error('This sign-in is out of date. Start again from Agent Hub.');
    if (query.get('error')) throw new Error(query.get('error') === 'access_denied' ? 'You did not allow Agent Hub to use your ChatGPT plan.' : 'ChatGPT did not complete the sign-in. Try again.');
    const { clientId: known, subject } = read();
    const clientId = query.get('client_id') ?? known;
    if (!clientId || (known && clientId !== known)) throw new Error('ChatGPT did not complete the sign-in. Try again.');
    save({ clientId }); // kept even if the next step fails, so a new try does not register the app twice
    const data = await tokens({ grant_type: 'authorization_code', client_id: clientId, code: query.get('code') ?? '', code_verifier: verifier, redirect_uri: redirect, resource: RESOURCE });
    const { sub } = await checkIdentity(data.id_token, clientId, nonce);
    if (subject && subject !== sub) throw new Error('That is a different ChatGPT account from last time. Sign in with the same one.');
    if (!data.scope?.split(' ').includes(PLAN)) throw new Error('Agent Hub was not allowed to use your ChatGPT plan. Try again and allow it.');
    save({ subject: sub });
    keep(data);
  }

  async function access() {
    const { access: token, refresh, expires, clientId } = read();
    if (!token) throw new Error(ENDED);
    if (expires > Date.now() + 60_000) return token;
    // One at a time: each refresh token works only once.
    refreshing ??= tokens({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh, resource: RESOURCE })
      .then(keep, (e) => {
        if (!/invalid_grant|refresh_token|token_expired/.test(e.code)) throw e;
        save({ access: undefined, refresh: undefined });
        throw new Error(ENDED);
      })
      .finally(() => { refreshing = undefined; });
    await refreshing;
    return read().access;
  }

  const explain = (error, status) => {
    const code = error?.code ?? '';
    if (/usage_limit/.test(code)) return 'You have reached the limit of your ChatGPT plan, or the limit you set for Agent Hub. See chatgpt.com/settings/usage.';
    if (/not_eligible/.test(code)) return 'Your ChatGPT plan or workspace does not allow use in other apps.';
    return `ChatGPT answered with error ${code || status}${error?.message ? `: ${error.message.slice(0, 300)}` : '.'}`;
  };

  return {
    // The address to open in the browser. OpenAI sends the user back to `redirect`.
    begin(redirect) {
      if (!read().host) save({ host: `urn:uuid:${randomUUID()}` });
      const { host, clientId } = read();
      const random = () => randomBytes(32).toString('base64url');
      attempt = { state: random(), nonce: random(), verifier: random(), redirect, status: 'waiting' };
      return `${auth}/api/accounts/authorize?${new URLSearchParams({
        client_id: clientId ?? 'dynamic_agent_client',
        ...(!clientId && { agent_name_hint: 'Agent Hub' }),
        ext_agent_host_id: host,
        response_type: 'code',
        redirect_uri: redirect,
        scope: `openid profile email offline_access resource.invoke ${PLAN}`,
        resource: RESOURCE,
        state: attempt.state,
        nonce: attempt.nonce,
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
      })}`;
    },
    async finish(query) {
      const current = attempt;
      if (current?.status !== 'waiting' || query.get('state') !== current.state) throw new Error('This sign-in is out of date. Start again from Agent Hub.');
      current.status = 'checking';
      try {
        await complete(query, current);
        current.status = 'done';
      } catch (e) {
        Object.assign(current, { status: 'failed', error: e.message });
        throw e;
      }
    },
    status: () => ({ status: attempt?.status, error: attempt?.error }),
    async signOut() {
      const { refresh, clientId } = read();
      save({ access: undefined, refresh: undefined });
      if (refresh) await fetch(`${auth}/api/accounts/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ token: refresh, token_type_hint: 'refresh_token', client_id: clientId }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
    },
    // OpenAI lists the models of this plan with its first choice on top.
    async model() {
      const res = await fetch(`${api}/models`, { headers: { authorization: `Bearer ${await access()}` }, signal: AbortSignal.timeout(20_000) })
        .catch(() => { throw new Error('Could not reach ChatGPT. Check your internet connection.'); });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(explain(data.error, res.status));
      const model = data.models?.find((m) => m.visibility === 'list')?.slug;
      if (!model) throw new Error('Your ChatGPT plan offers no models for other apps.');
      return model;
    },
    // One request. Returns the text and everything else ChatGPT produced, such as calls to tools.
    async respond(body, signal) {
      const res = await fetch(`${api}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${await access()}`, 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ ...body, store: false, stream: true }),
        redirect: 'error',
        signal,
      }).catch((e) => { throw signal.aborted ? e : new Error('Could not reach ChatGPT. Check your internet connection.'); });
      if (!res.ok) {
        const raw = await res.text();
        let error;
        try { const data = JSON.parse(raw); error = data.error ?? { message: data.detail }; } catch { /* not JSON */ }
        throw Object.assign(new Error(explain(error, res.status)), { status: res.status });
      }
      const output = [];
      let rest = '';
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
          const event = JSON.parse(line.slice(5));
          if (event.type === 'response.output_item.done') output.push(event.item);
          if (event.type === 'response.failed' || event.type === 'error') throw new Error(explain(event.response?.error ?? event.error ?? event));
          if (event.type === 'response.incomplete') throw new Error('ChatGPT stopped before it finished.');
          if (event.type === 'response.completed') {
            const text = output.flatMap((item) => (item.type === 'message' ? item.content : [])).map((c) => c.text ?? c.refusal ?? '').join('').trim();
            return { text, output };
          }
        }
      }
      throw new Error('The connection to ChatGPT was cut off. Try again.');
    },
  };
}
