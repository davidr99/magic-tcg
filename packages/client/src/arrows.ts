// The arrows of the wide board: who attacks what, who blocks whom and what is targeted, and the shape of an arrow.
import type { PlayerId, PlayerView } from '@magic-tcg/engine';

export type ArrowKind = 'attack' | 'block' | 'target';

/** From one end to another: a permanent, a card in hand, a player, or a place such as "stack:s4" and "graveyard:p1". */
export interface Arrow {
  kind: ArrowKind;
  from: string;
  to: string;
  /** Picked but not confirmed yet; the opponent does not see it. */
  draft?: boolean;
  /** Matters less right now, such as the attack of a creature that is blocked. */
  faint?: boolean;
}

/** What the player has picked on the board and not confirmed yet. */
export interface ArrowPicks {
  attackers?: readonly string[];
  /** Attackers sent at something else than the player. */
  attackTargets?: Readonly<Record<string, string>>;
  blocks?: Readonly<Record<string, string>>;
  /** The card being used, and its targets so far. */
  using?: { id: string; picked: readonly string[] };
}

/** Where something is shown: cards that are not on the board by the pile they are in, unless a permanent holds them. */
function placeOf(v: PlayerView, id: string): string {
  if (v.stack.some((x) => x.id === id)) return `stack:${id}`;
  if ([...v.players.p1.battlefield, ...v.players.p2.battlefield].some((p) => p.holds?.some((c) => c.instanceId === id))) return id;
  for (const p of ['p1', 'p2'] as const) {
    if (v.players[p].graveyard.some((c) => c.instanceId === id)) return `graveyard:${p}`;
    if (v.players[p].exile.some((c) => c.instanceId === id) && !v.players[p].aside?.[id]) return `exile:${p}`;
  }
  return id;
}

/** Where something that needs a target is shown; a spell can also be named by its card. */
export function startOf(v: PlayerView, id: string): string {
  const spell = v.stack.find((x) => x.kind === 'spell' && x.instanceId === id);
  return spell ? `stack:${spell.id}` : placeOf(v, id);
}

export function arrowsFor(v: PlayerView, picks: ArrowPicks = {}): Arrow[] {
  if (v.phase !== 'play') return [];
  const out = new Map<string, Arrow>();
  const add = (a: Arrow) => {
    const key = `${a.kind} ${a.from} ${a.to}`;
    // The same thing twice is one arrow, as strong as the stronger of the two.
    if (a.to && a.from !== a.to && (!out.has(key) || out.get(key)!.faint)) out.set(key, a);
  };
  const defender: PlayerId = v.activePlayer === 'p1' ? 'p2' : 'p1';
  for (const id of picks.attackers ?? []) add({ kind: 'attack', from: id, to: picks.attackTargets?.[id] ?? defender, draft: true });

  const { combat } = v;
  if (combat && !combat.damageDone) {
    const set = Object.entries(combat.blocks);
    const picked = combat.blocksDeclared ? [] : Object.entries(picks.blocks ?? {});
    const stopped = new Set(set.map(([, a]) => a));
    const maybeStopped = new Set(picked.map(([, a]) => a));
    const tramples = (id: string) => v.players[v.activePlayer].battlefield.some((p) => p.id === id && p.keywords.includes('trample'));
    for (const id of combat.attackers) {
      // A blocked creature does not reach what it attacks, unless it tramples over its blockers.
      if (stopped.has(id) && !tramples(id)) continue;
      add({ kind: 'attack', from: id, to: combat.targets?.[id] ?? defender, ...(stopped.has(id) || maybeStopped.has(id) ? { faint: true } : {}) });
    }
    // A creature that blocks several attackers has a key for each: "c5", "c5+2"...
    for (const [key, a] of set) add({ kind: 'block', from: key.split('+')[0]!, to: a });
    for (const [key, a] of picked) add({ kind: 'block', from: key.split('+')[0]!, to: a, draft: true });
  }

  const onBoard = (id: string) => v.players.p1.battlefield.some((p) => p.id === id) || v.players.p2.battlefield.some((p) => p.id === id);
  v.stack.forEach((x, i) => {
    const from = x.kind === 'ability' && onBoard(x.instanceId) ? x.instanceId : `stack:${x.id}`;
    // Only the top of the stack is about to happen.
    for (const t of x.targets) if (t) add({ kind: 'target', from, to: placeOf(v, t), ...(i < v.stack.length - 1 ? { faint: true } : {}) });
  });
  for (const t of picks.using?.picked ?? []) if (t) add({ kind: 'target', from: picks.using!.id, to: placeOf(v, t), draft: true });
  return [...out.values()];
}

/** Arrows between the same two places on the screen become one. `split` tells how many there are when a pile sends its cards to several places. */
export function bundle<T>(ends: readonly { arrow: Arrow; from: T; to: T }[]): { arrow: Arrow; from: T; to: T; split?: number }[] {
  const out: { arrow: Arrow; from: T; to: T; count: number }[] = [];
  for (const x of ends) {
    const same = out.find((o) => o.from === x.from && o.to === x.to && o.arrow.kind === x.arrow.kind && !o.arrow.draft === !x.arrow.draft && !o.arrow.faint === !x.arrow.faint);
    if (same) same.count++;
    else out.push({ ...x, count: 1 });
  }
  return out.map(({ count, ...x }) => {
    const siblings = out.filter((o) => o.from === x.from && o.arrow.kind === x.arrow.kind);
    return siblings.length > 1 && siblings.some((o) => o.count > 1) ? { ...x, split: count } : x;
  });
}

export interface Box { left: number; top: number; width: number; height: number }
export interface Shape {
  line: string;
  head: string;
  /** A spot on the line near its start, for a number. */
  spot: { x: number; y: number };
}

const HEAD = 17;
const SPREAD = 9;

/** An arrow that leaves one box and ends just inside the other, bowed upwards the more it goes sideways. `null` when they are in the same spot. */
export function arrowShape(from: Box, to: Box): Shape | null {
  const middle = (b: Box) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
  const a = middle(from);
  const b = middle(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.hypot(dx, dy);
  if (distance < HEAD) return null;
  /** How much of the way between the middles lies inside a box. */
  const inside = (box: Box) => Math.min(dx ? box.width / 2 / Math.abs(dx) : Infinity, dy ? box.height / 2 / Math.abs(dy) : Infinity);
  let leave = inside(from) * 0.85;
  let arrive = inside(to) * 0.7;
  // Neighbours that cover each other: from middle to middle.
  if ((1 - leave - arrive) * distance < HEAD * 1.5) leave = arrive = 0;
  const start = { x: a.x + dx * leave, y: a.y + dy * leave };
  const end = { x: b.x - dx * arrive, y: b.y - dy * arrive };
  const bow = Math.min(60, Math.abs(end.x - start.x) * 0.16);
  const side = dx > 0 ? 1 : -1;
  const control = { x: (start.x + end.x) / 2 + (side * dy * bow) / distance, y: (start.y + end.y) / 2 - (side * dx * bow) / distance };
  const angle = Math.atan2(end.y - control.y, end.x - control.x);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const neck = { x: end.x - cos * HEAD, y: end.y - sin * HEAD };
  const n = (x: number) => x.toFixed(1);
  const at = (p: { x: number; y: number }) => `${n(p.x)} ${n(p.y)}`;
  const t = Math.min(0.45, 52 / distance);
  const mix = (s: number, c: number, e: number) => (1 - t) ** 2 * s + 2 * t * (1 - t) * c + t ** 2 * e;
  return {
    line: `M${at(start)}Q${at(control)} ${at({ x: neck.x + cos * 2, y: neck.y + sin * 2 })}`,
    head: `M${at({ x: neck.x - sin * SPREAD, y: neck.y + cos * SPREAD })}L${at(end)}L${at({ x: neck.x + sin * SPREAD, y: neck.y - cos * SPREAD })}Z`,
    spot: { x: mix(start.x, control.x, neck.x), y: mix(start.y, control.y, neck.y) },
  };
}
