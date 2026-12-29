// Turns what the hub knows into the dots and lines of the Graph page. Nothing here is made up:
// every dot is an AI, a skill from its description, a chat, a message, a note or a program.

const SKILLS = {
  coding: /\bcod(e|ing)\b/i, debugging: /debugging/i, reviews: /reviews/i, 'second opinions': /second opinions/i,
  writing: /writing/i, planning: /planning/i, ideas: /ideas/i, questions: /questions/i, explaining: /explaining/i,
  'long documents': /long documents/i, 'long tasks': /long tasks/i, research: /research/i, knowledge: /knowledge/i,
  maths: /maths/i, reasoning: /reasoning/i, 'current events': /current events/i, 'web search': /searches the web/i,
  languages: /languages/i, stories: /stories/i, speed: /\bfast\b/i, 'agent work': /agent work/i, memory: /memory/i,
};

export function networkOf({ agents, chats, notes, programs, entries }) {
  const nodes = new Map();
  const links = new Map();
  const add = (id, kind, name, more) => nodes.has(id) || nodes.set(id, { id, kind, name, ...more });
  const link = (source, target, kind) => {
    if (source === target || !nodes.has(source) || !nodes.has(target)) return;
    links.set([source, target].sort().join('|'), { source, target, kind });
  };

  add('brain', 'brain', 'Shared brain');
  add('you', 'you', 'You');
  for (const { id, name, logo, about } of agents) add(id, 'ai', name, { logo, about });
  for (const { id, about } of agents) {
    link(id, 'brain', 'trunk');
    for (const other of ['you', ...agents.map((a) => a.id)]) link(id, other, 'lane');
    for (const [skill, words] of Object.entries(SKILLS)) {
      if (!words.test(about)) continue;
      add(`skill:${skill}`, 'skill', skill);
      link(id, `skill:${skill}`, 'skill');
    }
  }
  for (const { id, name, members } of chats) {
    add(`chat:${id}`, 'chat', name, { chat: id });
    link(`chat:${id}`, 'you', 'chat');
    for (const agent of agents) if (members?.includes(agent.id) ?? true) link(`chat:${id}`, agent.id, 'chat');
  }
  for (const name of programs) {
    add(`program:${name}`, 'program', name);
    link(`program:${name}`, 'brain', 'trunk');
  }
  for (const note of notes) {
    add(`note:${note}`, 'note', note);
    link(`note:${note}`, 'brain', 'note');
  }
  const last = new Map(); // chat -> its newest message so far
  for (const { id, author, to, chat, at, note, used } of entries) {
    if (note) link(`note:${note}`, author, 'note');
    if (used) link(`program:${used.split(': ')[0]}`, author, 'note');
    if (!to || !nodes.has(author)) continue;
    add(id, 'message', '', { author, to, at, chat });
    link(id, author, 'message');
    link(id, to[0], 'message');
    link(id, `chat:${chat}`, 'thread');
    link(id, last.get(chat), 'next');
    last.set(chat, id);
  }
  return { nodes: [...nodes.values()], links: [...links.values()] };
}

// An arrow always flies from whoever is speaking to whoever will read it.
export const written = ({ author, to = [] }) => to.filter((id) => id !== author).map((id) => ({ from: author, to: id }));
export const answering = ({ agent, from }) => ({ from: agent, to: from });
