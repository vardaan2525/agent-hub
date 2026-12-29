import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Agents from './Agents.jsx';
import Brain from './Brain.jsx';
import Graph from './Graph.jsx';
import { markdownParts } from './markdown.jsx';
import { Avatar, People, Switch, call, useDark, useNames, useWide } from './people.jsx';
import BlurText from './reactbits/BlurText/BlurText.jsx';
import ShinyText from './reactbits/ShinyText.jsx';
import SplitFlapText from './reactbits/SplitFlapText.jsx';

// One place in the sidebar. The mark slides to the one that is open.
function Place({ open, children, ...rest }) {
  const button = useRef(null);
  useEffect(() => { if (open) button.current.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [open]);
  return (
    <button ref={button} type="button" className="place" aria-current={open ? 'page' : undefined} {...rest}>
      {open && <motion.span className="mark" layoutId="place" transition={{ type: 'spring', visualDuration: 0.25, bounce: 0.1 }} />}
      {children}
    </button>
  );
}

function useStored(key, initial) {
  const [value, setValue] = useState(() => JSON.parse(localStorage.getItem(key)) ?? initial);
  useEffect(() => localStorage.setItem(key, JSON.stringify(value)), [key, value]);
  return [value, setValue];
}

function useHub(chat) {
  const [hub, setHub] = useState(null);
  const [problem, setProblem] = useState('');
  const last = useRef('');
  const wanted = useRef(chat);

  const refresh = async () => {
    const id = wanted.current;
    try {
      const res = await fetch(`/api/state?chat=${encodeURIComponent(id)}`);
      const raw = await res.text();
      if (id !== wanted.current) return;
      if (!res.ok) throw new Error(JSON.parse(raw).error);
      if (raw !== last.current) setHub(JSON.parse(raw));
      last.current = raw;
      setProblem('');
    } catch (e) {
      setProblem(e instanceof TypeError
        ? 'Agent Hub has stopped working. Quit the app and open it again.'
        : `Something is wrong with the hub: ${e.message}`);
    }
  };

  useEffect(() => {
    wanted.current = chat;
    refresh();
    const timer = setInterval(refresh, 1000);
    return () => clearInterval(timer);
  }, [chat]);
  return { hub, problem, refresh };
}

const Icon = ({ children }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

const STEPS = { combine: 'wrote the combined answer', summary: 'summed it up' };

function Message({ entry, first, agentCount, onNote }) {
  const { label } = useNames();
  const { author, to, text, at, status, note, used, step } = entry;
  const mine = author === 'you';
  const failed = status === 'failed';
  const time = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  if (note) {
    return <motion.li layout="position" className="notice">{label(author)} saved a note: <button type="button" className="link" onClick={() => onNote(note)}>{note}</button></motion.li>;
  }
  if (used) return <motion.li layout="position" className="notice">{label(author)} used {used}</motion.li>;
  if (status === 'stopped') {
    return <motion.li layout="position" className="notice">{label(author)} was stopped</motion.li>;
  }
  if (status === 'passed') {
    return <motion.li layout="position" className="notice">{label(author)} {text ? `passed this to ${label(text)}` : 'had nothing to add'}</motion.li>;
  }
  return (
    <motion.li
      className={`message${mine ? ' mine' : ''}${first ? ' first' : ''}${failed ? ' failed' : ''}${STEPS[step] ? ' result' : ''}`}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
    >
      {!mine && first && <Avatar id={author} state={failed ? 'failed' : 'idle'} />}
      {first && (
        <p className="who">
          <strong>{mine ? 'You' : label(author)}</strong>
          {STEPS[step] && <> {STEPS[step]}</>}
          {to[0] !== 'you' && <><svg className="to" viewBox="0 0 22 12" role="img" aria-label="to"><path d="M1 6h19M15 1l5 5-5 5" /></svg>{to.length > 1 && to.length === agentCount ? 'everyone' : to.map(label).join(', ')}</>}
          <time dateTime={new Date(at).toISOString()}>{time}</time>
        </p>
      )}
      <div className="bubble">
        {failed && <p><strong>I couldn’t answer.</strong></p>}
        {failed ? <pre>{text}</pre> : <Markdown remarkPlugins={[remarkGfm]} components={markdownParts}>{text}</Markdown>}
      </div>
    </motion.li>
  );
}

function Working({ job, onStop }) {
  const { label } = useNames();
  const [now, setNow] = useState(Date.now());
  const dark = useDark();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const doing = job.from === 'you' ? 'is working on a reply' : `is answering ${label(job.from)}`;
  return (
    <motion.li className="working" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <Avatar id={job.agent} state="working" />
      <ShinyText text={`${label(job.agent)} ${doing}`} speed={1.8} color={dark ? '#a3b4c2' : '#4f6170'} shineColor={dark ? '#ffffff' : '#b5324b'} />
      <span className="seconds">{Math.max(0, Math.round((now - job.startedAt) / 1000))}s</span>
      <button type="button" className="quiet" onClick={() => onStop(job.id)} aria-label={`Stop ${label(job.agent)}`}>Stop</button>
    </motion.li>
  );
}

// A new chat, or a change to the name or members of one.
function ChatSetup({ chat, agents, onClose, onSaved }) {
  const box = useRef(null);
  const [name, setName] = useState(chat?.name ?? '');
  const [members, setMembers] = useState(chat?.members ?? agents.map((a) => a.id));
  const [error, setError] = useState('');
  useEffect(() => box.current.showModal(), []);

  const save = async (event) => {
    event.preventDefault();
    try {
      onSaved((await call('/api/chat', { id: chat?.id, name, members })).id);
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <dialog ref={box} onClose={onClose} aria-labelledby="chat-title">
      <form onSubmit={save}>
        <h2 id="chat-title">{chat ? 'Edit chat' : 'New chat'}</h2>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Trading bot" required />
        </label>
        <fieldset>
          <legend>Who is in it?</legend>
          {agents.map(({ id, name: title }) => (
            <label key={id}>
              <input type="checkbox" checked={members.includes(id)} onChange={(e) => setMembers(e.target.checked ? [...members, id] : members.filter((m) => m !== id))} />
              <Avatar id={id} size={32} />
              <span>{title}</span>
            </label>
          ))}
        </fieldset>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="quiet" onClick={() => box.current.close()}>Cancel</button>
          <button type="submit" className="main">{chat ? 'Save' : 'Create'}</button>
        </div>
      </form>
    </dialog>
  );
}

// How long the AIs may talk on their own.
function LimitSetup({ limit, onClose, onSaved }) {
  const box = useRef(null);
  const [endless, setEndless] = useState(!limit);
  const [count, setCount] = useState(limit ?? 12);
  const [error, setError] = useState('');
  useEffect(() => box.current.showModal(), []);

  const save = async (event) => {
    event.preventDefault();
    try {
      await call('/api/settings', { limit: endless ? null : Number(count) });
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <dialog ref={box} onClose={onClose} aria-labelledby="limit-title">
      <form onSubmit={save}>
        <h2 id="limit-title">Automation settings</h2>
        <label>
          Replies the AIs can send on their own
          <input type="number" min="1" step="1" value={endless ? '' : count} placeholder="No limit" onChange={(e) => setCount(e.target.value)} disabled={endless} required={!endless} />
        </label>
        <Switch on={endless} onChange={setEndless}>No limit</Switch>
        <p className="small">For every chat, each time you turn Automation on. They still end early when nobody has anything new. Every reply counts towards your plans, so watch a chat without a limit.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="quiet" onClick={() => box.current.close()}>Cancel</button>
          <button type="submit" className="main">Save</button>
        </div>
      </form>
    </dialog>
  );
}

function Welcome({ agents, onExample }) {
  const { label } = useNames();
  const names = agents.map((a) => a.id);
  const examples = [
    { text: 'Introduce yourself in one sentence, and say what you are best at.', to: names },
    ...(names.length > 1 ? [
      { text: 'What is one habit that makes a small business look professional? Bring each other in if you disagree.', to: names.slice(0, 2) },
      { text: `Ask ${label(names[1])} for a name idea for a tea stall, then improve on it.`, to: names.slice(0, 1) },
    ] : []),
  ];
  return (
    <section className="welcome">
      <h2><BlurText text="Who should answer?" delay={70} stepDuration={0.25} /></h2>
      <p>Click an AI below to add it or leave it out, then write your message. Or start with one of these.</p>
      <ul className="examples">
        {examples.map((example) => (
          <li key={example.text}><button type="button" onClick={() => onExample(example)}>{example.text}</button></li>
        ))}
      </ul>
    </section>
  );
}

// Who will hear you. One click adds an AI or leaves it out.
function Picker({ agents, to, maybe, active, onPick }) {
  const { label } = useNames();
  const doing = (id) => {
    const job = active.find((a) => a.agent === id);
    if (job?.status === 'running') return job.from === 'you' ? 'Writing' : `Answering ${label(job.from)}`;
    if (job) return 'Next';
    if (!to.includes(id)) return 'Not asked';
    return maybe ? 'May reply' : 'Will reply';
  };
  return (
    <ul className="picker" aria-label="Who replies">
      {agents.map(({ id, name }) => (
        <li key={id}>
          <button type="button" aria-pressed={to.includes(id)} onClick={() => onPick(id)}>
            <Avatar id={id} size={28} state={active.some((a) => a.agent === id && a.status === 'running') ? 'working' : 'idle'} />
            <strong>{name}</strong>
            <span>{doing(id)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Composer({ chat, agents, active, automation, limit, onLimit, picked, setPicked, onPick, text, setText, onSent }) {
  const { label, inTurn } = useNames();
  const names = agents.map((a) => a.id);
  const box = useRef(null);
  const [folder, setFolder] = useStored('hub-folder', '');
  const [storedMode, setMode] = useStored('hub-mode', 'turn');
  const [folderOpen, setFolderOpen] = useState(false);
  const [error, setError] = useState('');
  const [caret, setCaret] = useState(0);
  const [option, setOption] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);

  const mentioned = [...text.matchAll(/(?:^|\s)@([\w-]+)/g)].map((m) => m[1].toLowerCase());
  const called = mentioned.includes('everyone') ? names : names.filter((n) => mentioned.includes(n));
  const to = called.length ? called : picked;
  // With "best" only one agent answers, so calling @everyone overrules it.
  const mode = storedMode === 'best' && mentioned.includes('everyone') ? 'turn' : storedMode;

  const typed = text.slice(0, caret).match(/(?:^|\s)@([\w-]*)$/)?.[1].toLowerCase();
  const options = typed === undefined || menuClosed ? [] : [...names, 'everyone'].filter((n) => n.startsWith(typed));
  const chosen = Math.min(option, options.length - 1);

  const complete = (name) => {
    const start = caret - typed.length;
    const next = `${text.slice(0, start)}${name} `;
    setText(next + text.slice(caret));
    setCaret(next.length);
    requestAnimationFrame(() => {
      box.current.focus();
      box.current.setSelectionRange(next.length, next.length);
    });
  };

  const submit = async (path, extra) => {
    setError('');
    try {
      await call(path, { chat, to, text, mode, cwd: folder.trim(), ...extra });
      setText('');
      onSent();
    } catch (e) {
      setError(e.message);
    }
  };

  const send = (event) => {
    event?.preventDefault();
    if (text.trim()) submit('/api/post');
  };
  // What you have typed becomes the topic. With nothing typed, they carry on from the chat.
  const automate = (on) => (on ? submit('/api/automation', { on }) : call('/api/automation', { chat, on }).then(onSent, (e) => setError(e.message)));

  const onKeyDown = (event) => {
    if (event.nativeEvent.isComposing) return;
    if (options.length) {
      const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (move) setOption((chosen + move + options.length) % options.length);
      else if (event.key === 'Enter' || event.key === 'Tab') complete(options[chosen]);
      else if (event.key === 'Escape') setMenuClosed(true);
      else return;
      event.preventDefault();
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  const everyone = picked.length === names.length && mode !== 'best';
  const toggleEveryone = () => {
    setPicked(everyone ? names.slice(0, 1) : names);
    if (!everyone && mode === 'best') setMode('turn');
  };
  const who = to.length === names.length ? 'Everyone' : `${to.slice(0, -1).map(label).join(', ')} and ${label(to.at(-1))}`;
  const replies = automation ? <>Talking on their own: reply <SplitFlapText text={String(Math.max(1, automation.count))} padTo={0} fontSize={22} tileRadius={4} gap={2} tileColor="#2c070f" textColor="#f8e9ea" charset="0123456789" flipsPerChar={4} depth={0} loop={false} />{limit ? ` of up to ${limit}` : ', no limit'}. Write to steer them.</>
    : to.length === 1 ? `${label(to[0])} will reply`
      : mode === 'best' ? 'Whoever suits it best will reply'
        : mode === 'together' ? `${who} will answer, then one combines it`
          : to.length === names.length ? 'Everyone will reply, in turn' : `${inTurn(to)} will reply`;

  // The Mac app has a real folder picker; in a browser you type the path.
  const picker = window.webkit?.messageHandlers?.pickFolder;
  const shareFolder = async () => {
    if (!picker) return setFolderOpen(!folderOpen);
    const chosen = await picker.postMessage(null);
    if (chosen) setFolder(chosen);
  };

  return (
    <form className="composer" onSubmit={send}>
      <Picker agents={agents} to={to} maybe={mode === 'best' && to.length > 1} active={active} onPick={onPick} />
      <div className="field">
        {options.length > 0 && (
          <ul className="mentions" id="mentions" role="listbox" aria-label="Mention an agent">
            {options.map((name, i) => (
              <li key={name} id={`mention-${name}`} role="option" aria-selected={i === chosen} onPointerDown={(e) => { e.preventDefault(); complete(name); }}>
                {name === 'everyone' ? <span className="all">All</span> : <Avatar id={name} size={28} />}
                {label(name)}
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={box}
          rows={1}
          value={text}
          aria-label="Message"
          aria-describedby="replies"
          aria-controls={options.length ? 'mentions' : undefined}
          aria-activedescendant={options.length ? `mention-${options[chosen]}` : undefined}
          placeholder="Message, or @ someone"
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); setOption(0); setMenuClosed(false); }}
          onSelect={(e) => setCaret(e.target.selectionStart)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="send" disabled={!text.trim()}>
          <Icon><path d="M12 19V5M6 11l6-6 6 6" /></Icon>
          <span>Send</span>
        </button>
      </div>
      <div className="under">
        <div className="replies">
          <p id="replies">{replies}</p>
          {names.length > 1 && <button type="button" className="quiet" onClick={toggleEveryone}>{everyone ? `Only ${label(names[0])}` : 'Everyone'}</button>}
        </div>
        {names.length > 1 && <Switch on={Boolean(automation)} onChange={automate}>Automation</Switch>}
        {names.length > 1 && <button type="button" className="quiet" onClick={onLimit} aria-label="Set how many replies Automation can send">{limit ? `Up to ${limit} ${limit === 1 ? 'reply' : 'replies'}` : 'No limit'}</button>}
        {to.length > 1 && (
          <select className="quiet" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="How they answer">
            <option value="turn">In turn</option>
            <option value="best">Best one for it</option>
            <option value="together">One combined answer</option>
          </select>
        )}
        {folder.trim() && <button type="button" className="quiet" onClick={() => { setFolder(''); setFolderOpen(false); }}>Stop sharing</button>}
        <button type="button" className="quiet" aria-expanded={picker ? undefined : folderOpen} onClick={shareFolder}>
          <Icon><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></Icon>
          {folder.trim() ? folder.trim().split('/').filter(Boolean).at(-1) : 'Share a folder'}
        </button>
      </div>
      {folderOpen && (
        <label className="folder">
          Folder the agents can read, as a full path
          <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/Users/you/Desktop/project" spellCheck={false} />
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

export default function App() {
  const [wanted, setWanted] = useStored('hub-chat', 'main');
  const { hub, problem, refresh } = useHub(wanted);
  const [pickedIn, setPickedIn] = useStored('hub-picked-by-chat', {});
  const [setup, setSetup] = useState(null); // the chat being edited, or 'new'
  const [view, setView] = useState('chat');
  const [openNote, setOpenNote] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [behind, setBehind] = useState(false);
  const [limitOpen, setLimitOpen] = useState(false);
  const scroller = useRef(null);
  const stick = useRef(true);

  const { chat, chats = [], agents: everyone = [], active = [], entries = [], automation, limit } = hub ?? {};
  const people = useMemo(() => new Map(everyone.map((a) => [a.id, a])), [everyone]);
  const connected = everyone.filter((a) => !a.off);
  const current = chats.find((c) => c.id === chat);
  const agents = connected.filter((a) => current.members?.includes(a.id) ?? true);
  const setPicked = (ids) => setPickedIn({ ...pickedIn, [chat]: ids });
  const text = drafts[chat] ?? '';
  const setText = (value) => setDrafts({ ...drafts, [chat]: value });
  const known = (pickedIn[chat] ?? []).filter((id) => agents.some((a) => a.id === id));
  const picked = known.length ? known : agents.map((a) => a.id);
  const page = hub && !connected.length && !entries.length && view === 'chat' ? 'agents' : view;
  const split = useWide() && page === 'graph' && connected.length > 0;
  const chatOpen = page === 'chat' || split;
  const working = active.filter((a) => a.status === 'running');
  const queued = active.filter((a) => a.status === 'queued');

  const toBottom = (behavior) => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior });
  useLayoutEffect(() => {
    stick.current = true;
    setBehind(false);
  }, [chat, chatOpen]);
  useLayoutEffect(() => {
    if (stick.current) toBottom();
    else setBehind(true);
  }, [chat, entries.length, active.length, page, chatOpen]);

  const onScroll = ({ currentTarget: s }) => {
    stick.current = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
    if (stick.current) setBehind(false);
  };

  // Someone always replies, so the last one picked cannot be unpicked.
  const onPick = (name) => {
    const next = picked.includes(name) ? picked.filter((n) => n !== name) : [...picked, name];
    if (next.length) setPicked(next);
  };

  const nameOf = (id) => people.get(id)?.name ?? id;
  const status = working.length ? `${working.map((a) => nameOf(a.agent)).join(' and ')} working` : '';

  return (
    <People.Provider value={people}>
    <MotionConfig reducedMotion="user">
      <div className="room">
        <aside>
          <h1>Agent Hub</h1>
          {hub && (connected.length > 0 || entries.length > 0) && (
            <nav className="chats" aria-label="Chats">
              {chats.map((c) => (
                <Place key={c.id} open={chatOpen && c.id === chat} onClick={() => { setWanted(c.id); if (!split) setView('chat'); }}>
                  <span className="name">{c.name}</span>
                  {c.busy ? <span className="busy">Talking</span> : (
                    <span className="faces">{connected.filter((a) => c.members?.includes(a.id) ?? true).slice(0, 4).map((a) => <Avatar key={a.id} id={a.id} size={20} />)}</span>
                  )}
                </Place>
              ))}
              {connected.length > 0 && <button type="button" className="place new" onClick={() => setSetup('new')}><Icon><path d="M12 5v14M5 12h14" /></Icon>New chat</button>}
            </nav>
          )}
          {hub && (
            <nav className="pages" aria-label="Pages">
              <Place open={page === 'graph'} onClick={() => setView('graph')}><span className="name">Graph</span></Place>
              <Place open={page === 'brain'} onClick={() => setView('brain')}><span className="name">Brain</span></Place>
              <Place open={page === 'agents'} onClick={() => setView('agents')}><span className="name">Agents</span></Place>
            </nav>
          )}
        </aside>
        <div className={split ? 'floor split' : 'floor'}>
        {problem && <p className="problem" role="alert">{problem}</p>}
        {page === 'agents' && hub && (
          <Agents
            chats={chats}
            onConnected={(id) => { setView('agents'); setPicked([...new Set([...picked, id])]); refresh(); }}
            onChange={() => { setView('agents'); refresh(); }}
            onStart={() => setView('chat')}
          />
        )}
        {page === 'graph' && (
          <Graph
            onClose={split ? () => setView('chat') : undefined}
            onOpen={({ chat: id, note }) => {
              if (id) setWanted(id);
              else setOpenNote(note);
              if (!id || !split) setView(id ? 'chat' : 'brain');
            }}
          />
        )}
        {page === 'brain' && <Brain open={openNote} setOpen={setOpenNote} version={entries.length} />}
        {limitOpen && <LimitSetup limit={limit} onClose={() => setLimitOpen(false)} onSaved={() => { setLimitOpen(false); refresh(); }} />}
        {setup && (
          <ChatSetup
            chat={setup === 'new' ? undefined : setup}
            agents={connected}
            onClose={() => setSetup(null)}
            onSaved={(id) => { setSetup(null); setWanted(id); refresh(); }}
          />
        )}
        {chatOpen && <div className="talk">
        {hub && connected.length > 0 && (
          <header>
            <h2>{current.name}</h2>
            <p role="status">{status || (current.members ? agents.map((a) => a.name).join(', ') : 'Everyone is here')}</p>
            <button type="button" className="quiet" onClick={() => setSetup(current)} aria-label={`Edit ${current.name}`}>Edit</button>
          </header>
        )}
        <div className="stage"><main ref={scroller} onScroll={onScroll} tabIndex={0} aria-label="Chat">
          {hub && agents.length > 0 && !entries.length && !active.length && (
            <Welcome agents={agents} onExample={(example) => { setText(example.text); setPicked(example.to); }} />
          )}
          {hub && (
            <ol key={chat} className="chat" aria-live="polite">
              <AnimatePresence initial={false}>
                {entries.flatMap((entry, i) => {
                  const before = entries[i - 1];
                  if (entry.used && before?.used === entry.used && before.author === entry.author) return [];
                  const day = new Date(entry.at).toDateString();
                  const newDay = !before || new Date(before.at).toDateString() !== day;
                  const first = newDay || before.author !== entry.author || before.to?.join() !== entry.to?.join() || before.status !== entry.status || before.step !== entry.step;
                  const message = <Message key={entry.id} entry={entry} first={first} agentCount={agents.length} onNote={(note) => { setOpenNote(note); setView('brain'); }} />;
                  if (!newDay) return message;
                  const date = new Date(entry.at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
                  return [<li key={day} className="notice">{date}</li>, message];
                })}
              </AnimatePresence>
              {working.map((job) => <Working key={job.id} job={job} onStop={async (id) => { await call('/api/stop', { id }); refresh(); }} />)}
              {queued.length > 0 && <li className="notice">Next: {queued.map((a) => nameOf(a.agent)).join(', then ')}</li>}
            </ol>
          )}
        </main>
        </div>
        {hub && !agents.length && (
          <footer className="start">
            <p>{connected.length ? 'No one in this chat is connected.' : 'No one is connected.'}</p>
            <button type="button" className="main" onClick={() => (connected.length ? setSetup(current) : setView('agents'))}>{connected.length ? 'Invite an AI' : 'Connect an AI'}</button>
          </footer>
        )}
        {hub && agents.length > 0 && (
          <footer className="desk">
            {behind && <button type="button" className="latest" onClick={() => toBottom('smooth')}>New messages below</button>}
            <Composer
              key={chat}
              onLimit={() => setLimitOpen(true)}
              {...{ chat, agents, active, automation, limit, picked, setPicked, onPick, text, setText }}
              onSent={() => { stick.current = true; refresh(); }}
            />
          </footer>
        )}
        </div>}
        </div>
      </div>
    </MotionConfig>
    </People.Provider>
  );
}
