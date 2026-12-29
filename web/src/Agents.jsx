import { useEffect, useRef, useState } from 'react';
import { Avatar, Copy, Switch, call } from './people.jsx';
import Programs, { Bots } from './Programs.jsx';

const keyOf = (ai) => `${ai.agent ?? ''}/${ai.id}/${ai.kind === 'local' ? ai.model : ''}`;

function Card({ ai, busy, onConnect, onDisconnect, onLink }) {
  const title = ai.plan ? [ai.plan, ai.link].filter(Boolean).join(' / ') : ai.name;
  return (
    <li className="ai">
      <Avatar logo={ai.logo} name={ai.name} size={44} />
      <div>
        <strong>{title}</strong>
        <p>{ai.about}</p>
        {ai.agent && ai.model && ai.kind !== 'local' && <p>Model: {ai.model}</p>}
      </div>
      {ai.agent
        ? <button type="button" className="quiet" onClick={() => onDisconnect(ai)} aria-label={`Disconnect ${title}`}>Disconnect</button>
        : <button type="button" className="quiet strong" disabled={busy} onClick={() => onConnect(ai)} aria-label={`Connect ${title}`}>{busy ? 'Checking' : 'Connect'}</button>}
      {ai.agent && ai.usage && (
        <div className="ask">
          <p>Using your {ai.name} plan. <a className="link" href={ai.usage} target="_blank" rel="noreferrer">Manage usage</a></p>
        </div>
      )}
      {ai.agent && ai.from && (
        <div className="ask">
          <Switch on={Boolean(ai.linked)} disabled={busy} onChange={(on) => onLink(ai, on)}>Ask the group from {ai.from}</Switch>
          <p>{ai.linked
            ? `On. What it asks shows up live in your first chat here. Quit and reopen ${ai.from} once, then start a new chat there.`
            : `While you use ${ai.from}, it can ask the others here for context and ideas.`}</p>
        </div>
      )}
    </li>
  );
}

// Asks for a key and then a model, or explains how to install or sign in to an app.
function Setup({ ai, help, onClose, onDone, onRetry }) {
  const box = useRef(null);
  const [key, setKey] = useState('');
  const [models, setModels] = useState();
  const [model, setModel] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    box.current.showModal();
    box.current.querySelector('input')?.focus();
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (help) return onRetry();
      const result = await call('/api/connect', models ? { id: ai.id, model } : { id: ai.id, key });
      if (result.agent) return onDone(result.agent);
      if (!result.models.length) throw new Error(`${ai.name} accepted the key but offers no chat models for it.`);
      setKey('');
      setModels(result.models);
      setModel(result.models[0]);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={box} onClose={onClose} aria-labelledby="setup-title">
      <form onSubmit={submit}>
        <Avatar logo={ai.logo} name={ai.name} size={56} />
        <h2 id="setup-title">Connect {ai.name}</h2>
        {help && (
          <>
            <p>{help.text}</p>
            {help.command && <Copy text={help.command} />}
            {help.url && <p><a href={help.url} target="_blank" rel="noreferrer">Open the {ai.name} website</a></p>}
          </>
        )}
        {!help && !models && (
          <>
            <p>{ai.name} connects with an API key. It is billed by use, separately from any chat subscription.</p>
            <p><a href={ai.keyUrl} target="_blank" rel="noreferrer">Get a key from {ai.name}</a></p>
            <label>
              API key
              <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} required />
            </label>
            <p className="small">Kept in this Mac’s Keychain and sent only to {ai.name}.</p>
          </>
        )}
        {models && (
          <label>
            Model (newest first)
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {models.map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="quiet" onClick={() => box.current.close()}>Cancel</button>
          <button type="submit" className="main" disabled={busy}>{busy ? 'Checking' : help ? 'Try again' : models ? 'Connect' : 'Check key'}</button>
        </div>
      </form>
    </dialog>
  );
}

// The user signs in on the company's own page. This waits until the browser is done.
function SignIn({ ai, address, login, install, onClose, onDone }) {
  const box = useRef(null);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState(false);
  const [now, setNow] = useState({});
  useEffect(() => { box.current.showModal(); }, []);
  useEffect(() => {
    if (!opened || error) return undefined;
    const timer = setInterval(async () => {
      const answer = await call(`/api/signin?id=${ai.id}`).catch((e) => ({ status: 'failed', error: e.message }));
      setNow(answer);
      if (answer.status === 'done') onDone(ai.id);
      if (answer.status === 'failed') setError(answer.error);
    }, 1500);
    return () => clearInterval(timer);
  });
  const start = async () => {
    setError('');
    try {
      await call('/api/login', { id: ai.id });
      setOpened(true);
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <dialog ref={box} onClose={onClose} aria-labelledby="signin-title">
      <form method="dialog">
        <Avatar logo={ai.logo} name={ai.name} size={56} />
        <h2 id="signin-title">Use your {ai.name} plan</h2>
        <p>Log in with your {login ?? ai.name} account in the browser and allow {login ? ai.link ?? ai.name : 'Agent Hub'} to use your plan. You do not need an API key.</p>
        <p className="small">Replies count towards your plan’s limits. {login ? `The page names ${ai.link ?? ai.name}, because Agent Hub works through it.` : `Agent Hub cannot see your ${ai.name} chats or memories.`}</p>
        {install && <p className="small">This first installs {ai.link ?? ai.name} from its <a href={install.url} target="_blank" rel="noreferrer">official website</a>. It can take a few minutes.</p>}
        {opened && !error && <p role="status">{now.status === 'installing' ? `Installing ${ai.link ?? ai.name}` : 'Waiting for you to finish in the browser'}</p>}
        {opened && !error && now.link && <p className="small">Did no page open? <a href={now.link} target="_blank" rel="noreferrer">Open the login page</a></p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="submit" className="quiet">Cancel</button>
          {login && <button type="button" className="main" disabled={opened && !error} onClick={start}>{install ? 'Install and continue' : `Continue with ${login}`}</button>}
          {address && !error && <a className="main" href={address} target="_blank" rel="noreferrer" onClick={() => setOpened(true)}>Continue with {ai.name}</a>}
        </div>
      </form>
    </dialog>
  );
}

export default function Agents({ chats, onConnected, onChange, onStart }) {
  const [ais, setAis] = useState(null);
  const [setup, setSetup] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = () => call('/api/providers').then(setAis, (e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const done = (agent) => {
    setSetup(null);
    onConnected(agent);
    load();
  };
  const connect = async (ai) => {
    setError('');
    if (ai.kind === 'key') return setSetup({ ai });
    setBusy(keyOf(ai));
    try {
      const result = await call('/api/connect', { id: ai.id, model: ai.model });
      if (result.agent) done(result.agent);
      else if (result.signIn || result.login) setSetup({ ai, address: result.signIn, login: result.login, install: result.install });
      else setSetup({ ai, help: result.help });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  };
  const link = async (ai, on) => {
    setError('');
    setBusy(keyOf(ai));
    await call('/api/link', { id: ai.agent, on }).catch((e) => setError(e.message));
    await load();
    setBusy('');
  };
  const disconnect = async (ai) => {
    await call('/api/disconnect', { id: ai.agent }).catch((e) => setError(e.message));
    onChange();
    load();
  };

  const groups = [
    ['Your plans', 'Connect with the plan you already have, no API key needed. Replies count towards that plan’s limits.', (ai) => ai.plan],
    ['Sign in with your account', 'No API key needed. Agent Hub installs what is missing.', (ai) => !ai.plan && !ai.agent && ai.kind === 'app'],
    ['Also connected', '', (ai) => !ai.plan && ai.agent && ai.kind !== 'a2a'],
  ];
  const more = [
    ['Ready on this Mac', 'These run here for free.', (ai) => ai.kind === 'local'],
    ['With an API key', 'Paste a key from the company’s website. It is billed by use, apart from your plans.', (ai) => ai.kind === 'key'],
      ].map(([title, note, match]) => [title, note, (ai) => !ai.plan && !ai.agent && match(ai)]);
  const show = ([title, note, match]) => {
    const list = ais.filter(match);
    return list.length > 0 && (
      <section key={title}>
        <h3>{title}</h3>
        {note && <p>{note}</p>}
        <ul className="ais">
          {list.map((ai) => <Card key={keyOf(ai)} ai={ai} busy={busy === keyOf(ai)} onConnect={connect} onDisconnect={disconnect} onLink={link} />)}
        </ul>
      </section>
    );
  };
  const count = ais?.filter((ai) => ai.agent).length ?? 0;

  return (
    <>
      <main className="page" tabIndex={0} aria-label="Agents">
        <h2>Who’s on the line?</h2>
        <p className="lead">Connect your AIs, then invite them to your chats, where they can talk to each other.</p>
        {error && <p className="error" role="alert">{error}</p>}
        {!ais && !error && <p className="lead">Looking for AIs on this Mac</p>}
        {ais && groups.map(show)}
        {ais && <Bots chats={chats} />}
        {ais && (
          <details className="more">
            <summary>Other AIs and programs</summary>
            {more.map(show)}
            <Programs agents={ais.filter((ai) => ai.kind === 'a2a')} onAgent={done} onDisconnect={disconnect} />
          </details>
        )}
      </main>
      {count > 0 && (
        <footer className="start">
          <p>{count === 1 ? '1 AI connected' : `${count} AIs connected`}</p>
          <button type="button" className="main" onClick={onStart}>Open the chat</button>
        </footer>
      )}
      {(setup?.address || setup?.login) && <SignIn {...setup} onClose={() => setSetup(null)} onDone={done} />}
      {setup && !setup.address && !setup.login && (
        <Setup
          key={keyOf(setup.ai) + Boolean(setup.help)}
          {...setup}
          onClose={() => setSetup(null)}
          onDone={done}
          onRetry={() => { setSetup(null); connect(setup.ai); }}
        />
      )}
    </>
  );
}
