import { useEffect, useMemo, useRef, useState } from 'react';
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force';
import { useReducedMotion } from 'motion/react';
import { answering, networkOf, written } from './network.js';
import { Avatar, call, useNames } from './people.jsx';

const COLORS = { claude: '#f29b6d', openai: '#7fd6b6', gemini: '#93b9ff' };
const SPARE = ['#ecd07a', '#e3a6d8', '#b5d977', '#8fd9e8', '#c9b3ff', '#ff9d9d'];
const INK = '#e9f0f5';
const POWDER = '#cfe3f0';
const ROOM = '#101a23';

const SIZE = { ai: 24, brain: 22, you: 20, chat: 9, program: 9, note: 6, skill: 5, message: 2.8 };
const PUSH = { ai: 2600, brain: 1500, you: 1500, chat: 420, program: 420, note: 380, skill: 260, message: 46 };
const REACH = { lane: 250, trunk: 170, chat: 150, note: 75, skill: 70, message: 80, thread: 110, next: 34 };
const PULL = { lane: 0.1, trunk: 0.12, chat: 0.05, note: 0.35, skill: 0.4, message: 0.06, thread: 0.02, next: 0.22 };
const FLIGHT = 1300; // how long an arrow takes

const colorOf = (agents, id) => {
  if (id === 'you') return POWDER;
  const at = agents.findIndex((a) => a.id === id);
  return COLORS[agents[at]?.logo] ?? SPARE[at % SPARE.length] ?? POWDER;
};

// The lane from one speaker to another. The way back bends to the other side, so the two never overlap.
function lane(a, b) {
  const [dx, dy] = [b.sx - a.sx, b.sy - a.sy];
  const cx = (a.sx + b.sx) / 2 - dy * 0.16;
  const cy = (a.sy + b.sy) / 2 + dx * 0.16;
  const edge = (n) => {
    const far = Math.hypot(cx - n.sx, cy - n.sy) || 1;
    const gap = SIZE[n.kind] + 9;
    return [n.sx + ((cx - n.sx) / far) * gap, n.sy + ((cy - n.sy) / far) * gap];
  };
  return [...edge(a), cx, cy, ...edge(b)];
}
const along = ([x1, y1, cx, cy, x2, y2], t) => {
  const u = 1 - t;
  return [u * u * x1 + 2 * u * t * cx + t * t * x2, u * u * y1 + 2 * u * t * cy + t * t * y2];
};

function startGraph(canvas, onPick) {
  const ctx = canvas.getContext('2d');
  const pictures = new Map();
  const byId = new Map();
  const seen = new Set();
  const sent = new Map(); // running job -> when its last arrow left
  let [nodes, links, near, data] = [[], [], new Map(), null];
  let [signals, ripples] = [[], []];
  let [width, height] = [0, 0];
  let view = { x: 0, y: 0, k: 0.7 };
  let [fitted, quiet, hovered, selected, held] = [true, false, null, null, null];
  let frame = 0;

  const sim = forceSimulation([])
    .force('push', forceManyBody().strength((n) => -PUSH[n.kind] * (n.kind === 'ai' ? 1 + data.agents.length * 0.12 : 1)).distanceMax(900))
    .force('link', forceLink([]).id((n) => n.id).distance((l) => REACH[l.kind] + (l.kind === 'lane' ? data.agents.length * 14 : 0)).strength((l) => PULL[l.kind]))
    .force('x', forceX().strength(0.05))
    .force('y', forceY().strength(0.075))
    .force('apart', forceCollide((n) => SIZE[n.kind] + (n.kind === 'message' ? 2.5 : SIZE[n.kind] > 15 ? 32 : 12)))
    .stop();

  const color = (id) => colorOf(data.agents, id);
  const fly = (from, to, message) => {
    if (!byId.has(from) || !byId.has(to)) return;
    signals.push({ from, to, start: performance.now() });
    if (message) byId.get(message).flash = performance.now();
  };

  function update(next) {
    const first = !data;
    data = next;
    const net = networkOf(next);
    const before = `${nodes.length}/${links.length}/${nodes.at(-1)?.id}`;
    const ids = new Set(net.nodes.map((n) => n.id));
    for (const id of byId.keys()) if (!ids.has(id)) byId.delete(id);
    nodes = net.nodes.map((n) => {
      const old = byId.get(n.id);
      const beside = byId.get(n.author) ?? byId.get('brain');
      const node = old ? Object.assign(old, n) : { ...n, phase: Math.random() * 7, born: first ? 0 : performance.now(), ...(beside && !first && { x: beside.x + Math.random() * 40 - 20, y: beside.y + Math.random() * 40 - 20 }) };
      byId.set(n.id, node);
      return node;
    });
    links = net.links;
    near = new Map(nodes.map((n) => [n.id, new Set()]));
    for (const { source, target } of links) {
      near.get(source).add(target);
      near.get(target).add(source);
    }
    sim.nodes(nodes).force('link').links(links);
    if (first) sim.alpha(1).tick(220);
    else if (before !== `${nodes.length}/${links.length}/${nodes.at(-1)?.id}`) {
      sim.alpha(0.4);
      if (quiet) sim.tick(120);
    }

    for (const entry of next.entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      if (first || !byId.has(entry.author) || !entry.to) continue;
      if (!quiet) for (const { from, to } of written(entry)) fly(from, to, entry.id);
    }
    for (const { id, name, logo } of next.agents) {
      if (pictures.has(id) || !logo) continue;
      const picture = new Image();
      picture.src = `/logos/${logo}.svg`;
      picture.alt = name;
      pictures.set(id, picture);
    }
  }

  function fit() {
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const n of nodes) {
      left = Math.min(left, n.x - 30); right = Math.max(right, n.x + 30);
      top = Math.min(top, n.y - 30); bottom = Math.max(bottom, n.y + 40);
    }
    // Room for the names above and the signal log below.
    const cast = canvas.parentElement.querySelector('.cast');
    const above = cast ? cast.offsetTop + cast.offsetHeight + 12 : 100;
    const below = (canvas.parentElement.querySelector('.log')?.offsetHeight ?? 0) + 30;
    const k = Math.min((width - 60) / (right - left), (height - above - below) / (bottom - top), 1.6);
    return { k, x: (left + right) / 2, y: (top + bottom) / 2 + (below - above) / 2 / k };
  }

  function arrow(path, t, size, tint, alpha) {
    const [x, y] = along(path, t);
    const [bx, by] = along(path, Math.max(0, t - 0.02));
    const [fx, fy] = along(path, Math.min(1, t + 0.02));
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(fy - by, fx - bx));
    ctx.globalAlpha = alpha;
    ctx.fillStyle = tint;
    ctx.beginPath();
    ctx.moveTo(size, 0); ctx.lineTo(-size * 0.8, size * 0.72); ctx.lineTo(-size * 0.35, 0); ctx.lineTo(-size * 0.8, -size * 0.72);
    ctx.fill();
    ctx.restore();
  }

  function draw(now) {
    frame = requestAnimationFrame(draw);
    const ratio = window.devicePixelRatio || 1;
    if (canvas.clientWidth !== width || canvas.clientHeight !== height || canvas.width !== Math.round(width * ratio)) {
      [width, height] = [canvas.clientWidth, canvas.clientHeight];
      [canvas.width, canvas.height] = [Math.round(width * ratio), Math.round(height * ratio)];
    }
    if (!data || !width) return;
    if (held || (!quiet && sim.alpha() > 0.004)) sim.tick();
    if (fitted) {
      const goal = fit();
      const step = view.ready && !quiet ? 0.08 : 1;
      view = { ready: true, x: view.x + (goal.x - view.x) * step, y: view.y + (goal.y - view.y) * step, k: view.k + (goal.k - view.k) * step };
    }
    const { k } = view;
    const px = 1 / k; // one point on screen
    for (const n of nodes) {
      const sway = quiet || n === held ? 0 : n.kind === 'message' ? 3.5 : 2;
      n.sx = n.x + Math.sin(now * 0.0007 + n.phase) * sway;
      n.sy = n.y + Math.cos(now * 0.0009 + n.phase * 2) * sway;
    }
    const jobs = data.active.filter((j) => j.status === 'running' && byId.has(j.agent) && byId.has(j.from)).map((j) => ({ ...answering(j), id: j.id }));
    if (!quiet) {
      for (const { id, from, to } of jobs) {
        if (now - (sent.get(id) ?? 0) < 600) continue;
        sent.set(id, now);
        fly(from, to);
      }
    }

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = ROOM;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(k, k);
    ctx.translate(-view.x, -view.y);

    // Measuring marks, so moving around has something to move against.
    const mark = k > 0.55 ? 100 : 200;
    ctx.strokeStyle = 'rgb(207 227 240 / 0.13)';
    ctx.lineWidth = px;
    ctx.beginPath();
    for (let x = Math.ceil((view.x - width / 2 / k) / mark) * mark; x < view.x + width / 2 / k; x += mark) {
      for (let y = Math.ceil((view.y - height / 2 / k) / mark) * mark; y < view.y + height / 2 / k; y += mark) {
        ctx.moveTo(x - 3 * px, y); ctx.lineTo(x + 3 * px, y);
        ctx.moveTo(x, y - 3 * px); ctx.lineTo(x, y + 3 * px);
      }
    }
    ctx.stroke();

    const focus = hovered ?? (byId.has(selected) ? selected : null);
    const isLit = (id) => !focus || id === focus || near.get(focus).has(id);
    const curve = (path) => { ctx.moveTo(path[0], path[1]); ctx.quadraticCurveTo(path[2], path[3], path[4], path[5]); };

    for (const lit of [false, true]) {
      ctx.beginPath();
      for (const { source: a, target: b, kind } of links) {
        if (kind === 'lane' || lit !== (a.id === focus || b.id === focus)) continue;
        ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy);
      }
      ctx.strokeStyle = lit ? 'rgb(207 227 240 / 0.55)' : `rgb(163 190 210 / ${focus ? 0.06 : 0.2})`;
      ctx.stroke();
    }
    for (const { source, target, kind } of links) {
      if (kind !== 'lane') continue;
      for (const [a, b] of [[source, target], [target, source]]) {
        const busy = jobs.some((j) => j.from === a.id && j.to === b.id);
        ctx.beginPath();
        curve(lane(a, b));
        ctx.strokeStyle = color(a.id);
        ctx.globalAlpha = busy ? 0.95 : focus ? (a.id === focus || b.id === focus ? 0.8 : 0.08) : 0.5;
        ctx.lineWidth = (busy ? 3 : 1.5) * px;
        ctx.stroke();
        if (busy && quiet) arrow(lane(a, b), 0.5, 14 * px, color(a.id), 1);
      }
    }
    ctx.globalAlpha = 1;

    signals = signals.filter((s) => {
      const [a, b] = [byId.get(s.from), byId.get(s.to)];
      const t = (now - s.start) / FLIGHT;
      if (!a || !b || quiet) return false;
      if (t >= 1) { ripples.push({ to: s.to, tint: color(s.from), start: now }); return false; }
      const path = lane(a, b);
      const tint = color(s.from);
      ctx.lineCap = 'round';
      ctx.strokeStyle = tint;
      ctx.lineWidth = 4 * px;
      for (let i = 0; i < 12; i++) {
        const [from, to] = [t - (i + 1) * 0.016, t - i * 0.016];
        if (from < 0) break;
        ctx.globalAlpha = (1 - i / 12) * 0.8;
        ctx.beginPath();
        ctx.moveTo(...along(path, from)); ctx.lineTo(...along(path, to));
        ctx.stroke();
      }
      arrow(path, Math.max(t, 0), 14 * px, tint, 1);
      return true;
    });
    ripples = ripples.filter(({ to, tint, start }) => {
      const t = (now - start) / 700;
      const n = byId.get(to);
      if (t >= 1 || !n || quiet) return false;
      ctx.globalAlpha = (1 - t) * 0.9;
      ctx.strokeStyle = tint;
      ctx.lineWidth = 2 * px;
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, SIZE[n.kind] + 7 + t * 16, 0, 7);
      ctx.stroke();
      return true;
    });

    for (const n of nodes) {
      const { sx: x, sy: y, kind } = n;
      const grown = quiet ? 1 : Math.min(1, (now - n.born) / 500);
      const r = Math.max(SIZE[kind] * grown, 0.1);
      const disc = (radius, fill) => { ctx.beginPath(); ctx.arc(x, y, radius, 0, 7); ctx.fillStyle = fill; ctx.fill(); };
      ctx.globalAlpha = isLit(n.id) ? 1 : 0.15;
      ctx.lineWidth = 1.5 * px;
      if (kind === 'message') {
        const glow = quiet ? 0 : Math.max(0, 1 - (now - (n.flash ?? -9999)) / 900);
        disc(r + glow * 4, color(n.author));
      } else if (kind === 'note') disc(r, POWDER);
      else if (kind === 'skill') {
        disc(r, ROOM);
        ctx.strokeStyle = '#a3b4c2';
        ctx.stroke();
      } else if (kind === 'chat' || kind === 'program') {
        ctx.beginPath();
        if (kind === 'chat') ctx.roundRect(x - r, y - r * 0.8, r * 2, r * 1.6, 3);
        else { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); }
        ctx.fillStyle = '#741f33';
        ctx.fill();
        ctx.strokeStyle = '#dfb6bd';
        ctx.stroke();
      } else {
        const tint = kind === 'brain' ? '#dfb6bd' : color(n.id);
        const busy = jobs.some((j) => j.from === n.id);
        disc(r, kind === 'ai' ? '#fff' : kind === 'you' ? POWDER : '#741f33');
        // A dial around the big ones. It turns faster while that AI is writing.
        n.turn = (n.turn ?? n.phase) + (quiet ? 0 : busy ? 0.05 : 0.004);
        ctx.strokeStyle = tint;
        ctx.lineWidth = 2;
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.arc(x, y, r + 5, n.turn + (i * Math.PI * 2) / 3, n.turn + (i * Math.PI * 2) / 3 + 1.5);
          ctx.stroke();
        }
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < 24; i++) {
          const angle = (i / 24) * Math.PI * 2 - n.turn * 0.5;
          ctx.moveTo(x + Math.cos(angle) * (r + 9), y + Math.sin(angle) * (r + 9));
          ctx.lineTo(x + Math.cos(angle) * (r + 12), y + Math.sin(angle) * (r + 12));
        }
        ctx.stroke();
        const picture = pictures.get(n.id);
        if (picture?.complete && picture.naturalWidth) ctx.drawImage(picture, x - r * 0.6, y - r * 0.6, r * 1.2, r * 1.2);
        else if (kind === 'ai') { ctx.fillStyle = '#17222d'; ctx.font = `700 ${r}px "Anek Latin Variable"`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(n.name[0], x, y + 1); }
        else if (kind === 'you') {
          ctx.fillStyle = '#56101f';
          ctx.beginPath(); ctx.arc(x, y - 5, 5, 0, 7); ctx.fill();
          ctx.beginPath(); ctx.arc(x, y + 11, 9.5, Math.PI, 0); ctx.fill();
        } else {
          ctx.fillStyle = '#dfb6bd';
          for (const [a, b] of [[-7, -5], [6, -7], [0, 1], [-8, 7], [8, 6]]) { ctx.beginPath(); ctx.arc(x + a, y + b, 2.6, 0, 7); ctx.fill(); }
          ctx.strokeStyle = '#dfb6bd';
          ctx.beginPath();
          for (const [a, b] of [[-7, -5], [6, -7], [-8, 7], [8, 6]]) { ctx.moveTo(x, y + 1); ctx.lineTo(x + a, y + b); }
          ctx.stroke();
        }
      }
    }

    // Names. The small ones appear when you come closer or point at something next to them.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    const taken = [];
    for (const n of [...nodes].sort((a, b) => SIZE[b.kind] - SIZE[a.kind])) {
      if (!n.name) continue;
      const big = ['ai', 'you', 'brain'].includes(n.kind);
      const lit = isLit(n.id);
      const alpha = focus ? (lit ? 1 : 0.12) : big || n.kind === 'chat' || n.kind === 'program' ? 1 : Math.min(1, Math.max(0, (k - 0.5) * 4));
      if (!alpha) continue;
      ctx.globalAlpha = alpha;
      ctx.font = `${big ? 700 : 500} ${(big ? 14 : 12) * px}px "Anek Latin Variable"`;
      const y = n.sy + SIZE[n.kind] + (big ? 14 : 4);
      const name = n.name.length > 26 ? `${n.name.slice(0, 25)}…` : n.name;
      const half = ctx.measureText(name).width / 2;
      const box = [n.sx - half, y, n.sx + half, y + 14 * px];
      if (!big && taken.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1])) continue;
      if (lit) taken.push(box);
      ctx.lineWidth = 4 * px;
      ctx.strokeStyle = ROOM;
      ctx.strokeText(name, n.sx, y);
      ctx.fillStyle = big ? INK : '#b9c8d4';
      ctx.fillText(name, n.sx, y);
    }
  }

  const place = (event) => {
    const box = canvas.getBoundingClientRect();
    return [(event.clientX - box.left - width / 2) / view.k + view.x, (event.clientY - box.top - height / 2) / view.k + view.y];
  };
  const under = (event) => {
    const [x, y] = place(event);
    let [best, closest] = [null, 7 / view.k];
    for (const n of nodes) {
      const gap = Math.hypot(n.sx - x, n.sy - y) - SIZE[n.kind];
      if (gap < closest) [best, closest] = [n, gap];
    }
    return best;
  };
  let press = null;
  const events = {
    pointerdown(event) {
      canvas.setPointerCapture(event.pointerId);
      held = under(event);
      press = { x: event.clientX, y: event.clientY, view: { ...view }, moved: false };
    },
    pointermove(event) {
      if (!press) {
        hovered = under(event)?.id ?? null;
        canvas.style.cursor = hovered ? 'pointer' : 'grab';
        return;
      }
      const [dx, dy] = [event.clientX - press.x, event.clientY - press.y];
      if (!press.moved && Math.hypot(dx, dy) < 4) return;
      press.moved = true;
      if (held) {
        [held.fx, held.fy] = place(event);
        sim.alpha(Math.max(sim.alpha(), 0.25));
      } else {
        fitted = false;
        view = { ...view, x: press.view.x - dx / view.k, y: press.view.y - dy / view.k };
      }
    },
    pointerup() {
      if (press && !press.moved) onPick(held?.id ?? null);
      if (held) held.fx = held.fy = null;
      held = press = null;
    },
    pointercancel() { events.pointerup(); },
    pointerleave() { if (!press) hovered = null; },
    wheel(event) {
      event.preventDefault();
      const [x, y] = place(event);
      const k = Math.min(4, Math.max(0.2, view.k * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002))));
      view = { ...view, k, x: x - ((x - view.x) * view.k) / k, y: y - ((y - view.y) * view.k) / k };
      fitted = false;
    },
  };
  for (const [name, run] of Object.entries(events)) canvas.addEventListener(name, run, { passive: false });
  frame = requestAnimationFrame(draw);

  return {
    update,
    select: (id) => { selected = id; },
    quiet: (on) => { quiet = on; },
    fit: () => { fitted = true; },
    stop: () => {
      cancelAnimationFrame(frame);
      for (const [name, run] of Object.entries(events)) canvas.removeEventListener(name, run);
    },
  };
}

const clock = (at) => {
  const time = new Date(at);
  return `${time.toLocaleTimeString([], { hour12: false })}.${String(time.getMilliseconds()).padStart(3, '0')}`;
};

// What is known about the dot you clicked.
function Details({ node, data, onOpen, onClose }) {
  const { label } = useNames();
  const { kind, id } = node;
  const sent = data.entries.filter((e) => e.to && e.author === id);
  const received = data.entries.filter((e) => e.to?.includes(id));
  const partners = new Map();
  for (const other of [...sent.flatMap((e) => e.to), ...received.map((e) => e.author)]) if (other !== id) partners.set(other, (partners.get(other) ?? 0) + 1);
  const closest = [...partners].sort((a, b) => b[1] - a[1])[0];
  const chat = data.chats.find((c) => c.id === node.chat);
  const has = data.agents.filter((a) => networkOf({ ...data, agents: [a], entries: [] }).nodes.some((n) => n.id === id));
  const facts = {
    ai: [['Messages sent', sent.length], ['Messages received', received.length], ['Talks most with', closest && label(closest[0])], ['Notes saved', data.entries.filter((e) => e.note && e.author === id).length]],
    you: [['Messages sent', sent.length], ['Messages received', received.length], ['Talks most with', closest && label(closest[0])]],
    brain: [['Notes', data.notes.length], ['AIs that can read it', data.agents.length]],
    chat: [['Messages', data.entries.filter((e) => e.to && e.chat === node.chat).length]],
    message: [['From', label(node.author ?? 'you')], ['To', node.to?.map(label).join(', ')], ['Written', new Date(node.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' })], ['Chat', chat?.name]],
    note: [['Saved by', [...new Set(data.entries.filter((e) => e.note === node.name).map((e) => label(e.author)))].join(', ') || 'You']],
    skill: [['Who has it', has.map((a) => a.name).join(', ')]],
    program: [['Times used', data.entries.filter((e) => e.used?.startsWith(`${node.name}: `)).length]],
  }[kind];
  return (
    <section className="details" aria-label="Details">
      <h3>{kind === 'message' ? 'Message' : node.name}</h3>
      {node.about && <p>{node.about}</p>}
      <dl>{facts.filter(([, value]) => value !== undefined).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      <div className="actions">
        {chat && <button type="button" className="main" onClick={() => onOpen({ chat: chat.id })}>Open chat</button>}
        {kind === 'note' && <button type="button" className="main" onClick={() => onOpen({ note: node.name })}>Open note</button>}
        {kind === 'brain' && <button type="button" className="main" onClick={() => onOpen({ note: null })}>Open Brain</button>}
        <button type="button" className="quiet" onClick={onClose}>Close</button>
      </div>
    </section>
  );
}

export default function Graph({ onOpen, onClose }) {
  const { label } = useNames();
  const still = useReducedMotion();
  const canvas = useRef(null);
  const graph = useRef(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    graph.current = startGraph(canvas.current, setPicked);
    let gone = false;
    const load = () => call('/api/graph').then((next) => { if (!gone) { setData(next); setError(''); } }, (e) => gone || setError(e.message));
    load();
    const timer = setInterval(load, 1000);
    return () => { gone = true; clearInterval(timer); graph.current.stop(); };
  }, []);
  useEffect(() => { if (data) graph.current.update(data); }, [data]);
  useEffect(() => graph.current.select(picked), [picked]);
  useEffect(() => graph.current.quiet(still || paused), [still, paused]);

  const net = useMemo(() => data && networkOf(data), [data]);
  const node = net?.nodes.find((n) => n.id === picked);
  const working = data?.active.filter((j) => j.status === 'running') ?? [];
  const latest = data?.entries.filter((e) => e.to).slice(working.length ? -4 : -6);
  const chatName = (id) => data.chats.find((c) => c.id === id)?.name;
  const row = (from, to) => <><b style={{ color: colorOf(data.agents, from) }}>{label(from)}</b> <span role="img" aria-label="to">▶</span> <b style={{ color: colorOf(data.agents, to[0]) }}>{to.map(label).join(', ')}</b></>;

  return (
    <div className="graph">
      <canvas ref={canvas} role="img" aria-label={net ? `Network of ${data.agents.length} AIs with ${net.nodes.length} dots and ${net.links.length} links` : 'Network'} />
      <header>
        <h2>Graph</h2>
        {net && <p>{net.nodes.length} dots, {net.links.length} links, {data.agents.length} {data.agents.length === 1 ? 'AI' : 'AIs'}</p>}
        <button type="button" className="quiet" onClick={() => graph.current.fit()}>Fit</button>
        {!still && <button type="button" className="quiet" onClick={() => setPaused(!paused)}>{paused ? 'Play' : 'Pause'}</button>}
        {onClose && <button type="button" className="quiet" onClick={onClose} aria-label="Close graph">Close</button>}
      </header>
      {error && <p className="problem" role="alert">{error}</p>}
      {data && (
        <ul className="cast" aria-label="AIs">
          {data.agents.map(({ id, name }) => (
            <li key={id}><button type="button" aria-pressed={picked === id} style={{ '--tint': colorOf(data.agents, id) }} onClick={() => setPicked(picked === id ? null : id)}><Avatar id={id} size={24} />{name}</button></li>
          ))}
        </ul>
      )}
      {node && <Details node={node} data={data} onOpen={onOpen} onClose={() => setPicked(null)} />}
      {data && (
        <section className="log" aria-label="Signals">
          <h3>{working.length ? 'Live now' : 'Latest messages'}</h3>
          <ol>
            {latest.map(({ id, at, author, to, chat }) => <li key={id}><time>{clock(at)}</time> <span>{row(author, to)}</span> <i>{chatName(chat)}</i></li>)}
            {working.map((job) => <li key={job.id} className="live"><time>{Math.max(0, (Date.now() - job.startedAt) / 1000).toFixed(1)} s</time> <span>{row(job.agent, [job.from])}</span> <i>answering in {chatName(job.chat)}</i></li>)}
          </ol>
        </section>
      )}
    </div>
  );
}
