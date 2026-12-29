// The shared brain: plain Markdown notes that every connected agent can read and add to.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA } from './connections.mjs';

export const BRAIN = join(DATA, 'brain');
const HISTORY = join(BRAIN, '.history');
mkdirSync(HISTORY, { recursive: true });

function fileFor(note) {
  if (typeof note !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} _',&()-]{0,79}$/u.test(note.trim())) {
    throw new Error('Name the note with letters, numbers and spaces, up to 80 characters.');
  }
  return join(BRAIN, `${note.trim()}.md`);
}
const old = (note) => join(HISTORY, `${note.trim()} ${new Date().toISOString().replaceAll(':', '.')}.md`);

export const listNotes = () => readdirSync(BRAIN)
  .filter((file) => file.endsWith('.md'))
  .map((file) => ({ note: file.slice(0, -3), text: readFileSync(join(BRAIN, file), 'utf8'), at: statSync(join(BRAIN, file)).mtimeMs }))
  .sort((a, b) => b.at - a.at);

export function readNote(note) {
  const file = fileFor(note);
  if (!existsSync(file)) throw new Error(`No note called "${note}".`);
  return readFileSync(file, 'utf8');
}

// Every change keeps the version before it in .history, so an agent cannot lose anything for good.
export function writeNote(note, text, replace) {
  const file = fileFor(note);
  if (typeof text !== 'string' || !text.trim()) throw new Error('The note is empty.');
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const next = before && !replace ? `${before.trimEnd()}\n\n${text.trim()}\n` : `${text.trim()}\n`;
  if (next.length > 100_000) throw new Error('This note would get too long. Start another one.');
  if (before) copyFileSync(file, old(note));
  writeFileSync(file, next);
}

export function removeNote(note) {
  readNote(note);
  renameSync(fileFor(note), old(note));
}

export function searchNotes(query = '') {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const hits = listNotes().flatMap(({ note, text }) => {
    const lines = text.split('\n').filter((line) => line.trim());
    const matching = lines.filter((line) => words.some((w) => line.toLowerCase().includes(w)));
    if (words.length && !matching.length && !words.some((w) => note.toLowerCase().includes(w))) return [];
    return `${note}: ${(matching.length ? matching.slice(0, 3) : lines.slice(0, 1)).join(' / ').slice(0, 300)}`;
  });
  return hits.join('\n') || 'No matching notes.';
}
