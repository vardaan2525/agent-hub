import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Avatar, Copy, Switch, call } from './people.jsx';

function Program({ program, onChanged, onError }) {
  const [busy, setBusy] = useState(false);
  const change = async (path, body) => {
    onError('');
    setBusy(true);
    await call(path, body).catch((e) => onError(e.message));
    await onChanged();
    setBusy(false);
  };
  const on = program.tools.filter((t) => t.on).length;
  return (
    <li className="ai">
      <Avatar name={program.name} size={44} />
      <div>
        <strong>{program.name}</strong>
        <p>Tools (MCP). {on} of {program.tools.length} on.</p>
        <p>{program.address}</p>
      </div>
      <div className="actions">
        <button type="button" className="quiet" disabled={busy} onClick={() => change('/api/programs', { id: program.id })} aria-label={`Check ${program.name} for new tools`}>{busy ? 'Checking' : 'Check again'}</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => change('/api/programs/remove', { id: program.id })} aria-label={`Disconnect ${program.name}`}>Disconnect</button>
      </div>
      <div className="ask">
        <p>Tools that can change something start switched off. For a trading bot, that includes placing orders.</p>
        <ul className="tools">
          {program.tools.map((tool) => (
            <li key={tool.name}>
              <Switch on={tool.on} disabled={busy} onChange={(next) => change('/api/programs/tool', { id: program.id, tool: tool.name, on: next })}>{tool.title ?? tool.name}</Switch>
              <p>{!tool.reads && <strong>Can change something. </strong>}{tool.description}</p>
            </li>
          ))}
        </ul>
      </div>
    </li>
  );
}

function Setup({ onClose, onTools, onAgent }) {
  const box = useRef(null);
  const [kind, setKind] = useState('mcp');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => box.current.showModal(), []);
  const web = kind === 'a2a' || /^https?:/i.test(address.trim());

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const secret = web ? key : '';
      if (kind === 'mcp') {
        await call('/api/programs', { name, address, key: secret });
        onTools();
      } else onAgent((await call('/api/a2a', { address, key: secret })).agent);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <dialog ref={box} onClose={onClose} aria-labelledby="program-title">
      <form onSubmit={submit}>
        <h2 id="program-title">Connect a program</h2>
        <fieldset>
          <legend>What does it offer?</legend>
          <label><input type="radio" name="kind" checked={kind === 'mcp'} onChange={() => setKind('mcp')} /> <span>Tools the AIs can use (MCP)</span></label>
          <label><input type="radio" name="kind" checked={kind === 'a2a'} onChange={() => setKind('a2a')} /> <span>An agent that joins the chat (A2A)</span></label>
        </fieldset>
        {kind === 'mcp' && (
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Trading bot" required />
          </label>
        )}
        <label>
          {kind === 'mcp' ? 'Web address, or the command that starts it' : 'Web address'}
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder={kind === 'mcp' ? 'http://localhost:8000/mcp' : 'http://localhost:8000'} autoComplete="off" spellCheck={false} required />
        </label>
        {web && (
          <label>
            Key, if it needs one
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
        )}
        <p className="small">{kind === 'mcp'
          ? 'Only connect programs you trust. A command runs on this Mac with your permissions.'
          : 'It gets the messages of the chats it is in, and the shared brain.'}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="quiet" onClick={() => box.current.close()}>Cancel</button>
          <button type="submit" className="main" disabled={busy}>{busy ? 'Connecting' : 'Connect'}</button>
        </div>
      </form>
    </dialog>
  );
}

// The hub's own MCP server, to put into a bot so that it can ask the AIs here.
export function Bots({ chats }) {
  const [name, setName] = useState('');
  const [chat, setChat] = useState(chats[0].id);
  const id = name.trim().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
  const who = `as=${!id || id === 'you' ? 'my-bot' : id}${chat === 'main' ? '' : `&chat=${chat}`}`;
  const url = `${window.location.origin}/mcp?${who}`;
  return (
    <section>
      <h3>Add Agent Hub to your bots</h3>
      <p>Put this MCP server into your own bot. It can then ask your AIs, one or all of them, and use the shared notes. What it asks shows up in the chat you choose.</p>
      <div className="addresses">
        <label>
          Your bot’s name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="my-bot" autoComplete="off" spellCheck={false} />
        </label>
        <label>
          Chat
          <select value={chat} onChange={(e) => setChat(e.target.value)}>
            {chats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <p>MCP address</p>
        <Copy text={url} />
        <p>Or as a config file</p>
        <Copy text={JSON.stringify({ mcpServers: { 'agent-hub': { type: 'http', url } } }, null, 2)} />
        <p>If your bot uses A2A instead</p>
        <Copy text={`${window.location.origin}/.well-known/agent-card.json?${who}`} />
      </div>
      <p className="small">The bot has to run on this Mac, and Agent Hub has to be open.</p>
    </section>
  );
}

export default function Programs({ agents, onAgent, onDisconnect }) {
  const [programs, setPrograms] = useState([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const load = () => call('/api/programs').then(setPrograms, (e) => setError(e.message));
  useEffect(() => { load(); }, []);

  return (
    <>
      <section>
        <h3>Programs your AIs can use</h3>
        <p>The other way around: let the AIs here use the tools of your program (MCP), or let it join the chat as an agent (A2A).</p>
        {error && <p className="error" role="alert">{error}</p>}
        {programs.length + agents.length > 0 && (
          <ul className="ais">
            {agents.map((agent) => (
              <li key={agent.id} className="ai">
                <Avatar name={agent.name} size={44} />
                <div>
                  <strong>{agent.name}</strong>
                  <p>Agent in the chat (A2A). {agent.about}</p>
                  <p>{agent.address}</p>
                </div>
                <button type="button" className="quiet" onClick={() => onDisconnect(agent)} aria-label={`Disconnect ${agent.name}`}>Disconnect</button>
              </li>
            ))}
            {programs.map((program) => <Program key={program.id} program={program} onChanged={load} onError={setError} />)}
          </ul>
        )}
        <button type="button" className="quiet strong add" onClick={() => setAdding(true)}>Connect a program</button>
      </section>
      {adding && createPortal(
        <Setup
          onClose={() => setAdding(false)}
          onTools={() => { setAdding(false); load(); }}
          onAgent={(id) => { setAdding(false); onAgent(id); }}
        />,
        document.body,
      )}
    </>
  );
}
