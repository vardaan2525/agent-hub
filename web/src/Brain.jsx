import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { call } from './people.jsx';
import { markdownParts } from './markdown.jsx';

export default function Brain({ open, setOpen, version }) {
  const [notes, setNotes] = useState(null);
  const [draft, setDraft] = useState(null); // { note, text, isNew }
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  const load = () => call('/api/brain').then(setNotes, (e) => setError(e.message));
  useEffect(() => { load(); }, [version]);
  useEffect(() => { setDeleting(false); }, [open]);

  const shown = notes?.find((n) => n.note === open) ?? notes?.[0];
  const change = async (body) => {
    setError('');
    try {
      await call('/api/brain', body);
      setDraft(null);
      setDeleting(false);
      setOpen(body.remove ? null : body.note.trim());
      load();
    } catch (e) {
      setError(e.message);
    }
  };
  const save = (event) => {
    event.preventDefault();
    if (draft.isNew && notes.some((n) => n.note.toLowerCase() === draft.note.trim().toLowerCase())) return setError('There is already a note with that name.');
    change({ note: draft.note, text: draft.text });
  };

  return (
    <main className="page" tabIndex={0} aria-label="Shared brain">
      <h2>Shared brain</h2>
      <p className="lead">Notes that you and every connected agent can read and add to. They stay on this Mac, separate from your own notes.</p>
      <div className="actions">
        <button type="button" className="quiet" onClick={() => setDraft({ note: '', text: '', isNew: true })}>New note</button>
        <button type="button" className="quiet" onClick={() => call('/api/brain/open', {}).catch((e) => setError(e.message))}>Show in Finder</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      {draft ? (
        <form className="note" onSubmit={save}>
          {draft.isNew
            ? <label>Name<input value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} maxLength={80} autoFocus required /></label>
            : <h3>{draft.note}</h3>}
          <label>
            Text
            <textarea rows={12} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} required />
          </label>
          <div className="actions">
            <button type="button" className="quiet" onClick={() => { setDraft(null); setError(''); }}>Cancel</button>
            <button type="submit" className="main">Save note</button>
          </div>
        </form>
      ) : notes && (shown ? (
        <div className="notes">
          <ul>
            {notes.map(({ note, at }) => (
              <li key={note}>
                <button type="button" aria-current={note === shown.note} onClick={() => setOpen(note)}>
                  <strong>{note}</strong>
                  <span>{new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                </button>
              </li>
            ))}
          </ul>
          <article className="note">
            <h3>{shown.note}</h3>
            <div className="text"><Markdown remarkPlugins={[remarkGfm]} components={markdownParts}>{shown.text}</Markdown></div>
            <div className="actions">
              <button type="button" className="quiet" onClick={() => setDraft({ note: shown.note, text: shown.text })}>Edit</button>
              {deleting
                ? <button type="button" className="quiet danger" onClick={() => change({ note: shown.note, remove: true })}>Yes, delete this note</button>
                : <button type="button" className="quiet" onClick={() => setDeleting(true)}>Delete</button>}
            </div>
          </article>
        </div>
      ) : (
        <div className="empty">
          <h3>Nothing here yet</h3>
          <p>Agents save what the others will need, such as decisions and facts you tell them. Try “Remember that our shop opens at 9” in the chat.</p>
        </div>
      ))}
    </main>
  );
}
