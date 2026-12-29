import { createContext, useContext, useState, useSyncExternalStore } from 'react';

const media = (condition) => {
  const query = window.matchMedia(condition);
  const listen = (changed) => {
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  };
  return () => useSyncExternalStore(listen, () => query.matches);
};
export const useDark = media('(prefers-color-scheme: dark)');
export const useWide = media('(min-width: 1280px)'); // room for the graph and the chat side by side

// Everyone who is or was connected, by id: { name, logo }.
export const People = createContext(new Map());

export function useNames() {
  const people = useContext(People);
  const label = (id) => people.get(id)?.name ?? id[0].toUpperCase() + id.slice(1);
  return { label, inTurn: (ids) => ids.map(label).join(', then ') };
}

// The company's own logo as a profile picture.
export function Avatar({ id, logo, name, state = 'idle', size = 40 }) {
  const people = useContext(People);
  const picture = logo ?? people.get(id)?.logo;
  return (
    <span className={`avatar is-${state}`} style={{ width: size, height: size, fontSize: size === '100%' ? undefined : size * 0.45 }} aria-hidden="true">
      {picture ? <img src={`/logos/${picture}.svg`} alt="" className={picture} /> : (name ?? id)[0].toUpperCase()}
    </span>
  );
}

export const Switch = ({ on, onChange, children, ...rest }) => (
  <button type="button" role="switch" aria-checked={on} className="switch" onClick={() => onChange(!on)} {...rest}>
    <span className="track" aria-hidden="true" />
    {children}
  </button>
);

export function Copy({ text }) {
  const [copied, setCopied] = useState('');
  return (
    <div className="command">
      <code>{text}</code>
      <button type="button" className="quiet" onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(text))}>{copied === text ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

export async function call(path, body) {
  let res;
  try {
    res = await fetch(path, body && { method: 'POST', body: JSON.stringify(body) });
  } catch {
    throw new Error('Agent Hub has stopped working. Quit the app and open it again.');
  }
  const result = await res.json();
  if (!res.ok) throw new Error(result.error);
  return result;
}
