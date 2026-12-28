// The arrows of the wide board: which ones there are, and their shape.
import { describe, expect, it } from 'vitest';
import type { PlayerView } from '@magic-tcg/engine';
import { arrowShape, arrowsFor, bundle, startOf, type Arrow, type ArrowPicks, type Box } from '../src/arrows.js';

const side = (...ids: string[]) => ({ battlefield: ids.map((id) => ({ id, keywords: id.startsWith('big') ? ['trample'] : [] })), graveyard: [] as { instanceId: string }[], exile: [] as { instanceId: string }[] });
const view = (more: Record<string, unknown> = {}) => ({
  phase: 'play', activePlayer: 'p1', stack: [], combat: null, players: { p1: side('a', 'b', 'big'), p2: { ...side('x', 'y', 'walker'), graveyard: [{ instanceId: 'dead' }], exile: [{ instanceId: 'gone' }, { instanceId: 'later' }], aside: { later: { how: 'suspended' } } } }, ...more,
}) as unknown as PlayerView;
/** Such as "attack a>p2", with "?" for a pick and "~" for a faint one. */
const show = (more: Record<string, unknown>, picks: ArrowPicks = {}) => arrowsFor(view(more), picks).map((x) => `${x.kind} ${x.from}>${x.to}${x.draft ? '?' : ''}${x.faint ? '~' : ''}`);
const combat = (more: Record<string, unknown> = {}) => ({ attackers: ['a', 'b'], blocks: {}, blocksDeclared: false, damageDone: false, ...more });
const item = (id: string, more: Record<string, unknown> = {}) => ({ id, kind: 'spell', instanceId: `c${id}`, targets: [], ...more });

describe('where something is that needs a target', () => {
  it('is the permanent, its place on the stack, or the pile it lies in', () => {
    const v = view({ stack: [item('s1'), item('s2', { kind: 'ability', instanceId: 'a' })] });
    expect(['a', 'cs1', 's1', 's2', 'dead', 'gone'].map((id) => startOf(v, id))).toEqual(['a', 'stack:s1', 'stack:s1', 'stack:s2', 'graveyard:p2', 'exile:p2']);
  });
});

describe('which arrows there are', () => {
  it('shows attackers while they are picked, each at the player or at what it was sent to', () => {
    expect(show({}, { attackers: ['a', 'b'], attackTargets: { b: 'walker', y: 'walker' } })).toEqual(['attack a>p2?', 'attack b>walker?']);
    expect(show({})).toEqual([]);
  });

  it('shows declared attackers until damage was dealt', () => {
    expect(show({ combat: combat({ targets: { b: 'walker' } }) })).toEqual(['attack a>p2', 'attack b>walker']);
    expect(show({ activePlayer: 'p2', combat: combat({ attackers: ['x'] }) })).toEqual(['attack x>p1']);
    expect(show({ combat: combat({ damageDone: true, blocks: { x: 'a' } }) })).toEqual([]);
  });

  it('shows blocks as they are picked, and the blocked attack faintly', () => {
    expect(show({ combat: combat() }, { blocks: { x: 'a', 'x+2': 'b', y: 'a' } })).toEqual(['attack a>p2~', 'attack b>p2~', 'block x>a?', 'block x>b?', 'block y>a?']);
  });

  it('stops blocked attackers once blocks are declared, except those that trample', () => {
    const declared = combat({ attackers: ['a', 'b', 'big'], blocks: { x: 'a', y: 'big' }, blocksDeclared: true });
    expect(show({ combat: declared }, { blocks: { y: 'b' } })).toEqual(['attack b>p2', 'attack big>p2~', 'block x>a', 'block y>big']);
  });

  it('shows what is targeted: from the permanent for its ability, otherwise from the stack', () => {
    expect(show({ stack: [item('s1', { targets: ['x'] })] })).toEqual(['target stack:s1>x']);
    expect(show({ stack: [item('s1', { kind: 'ability', instanceId: 'a', targets: ['x', 'p2'] })] })).toEqual(['target a>x', 'target a>p2']);
    // The permanent is gone already.
    expect(show({ stack: [item('s1', { kind: 'ability', instanceId: 'left', targets: ['x'] })] })).toEqual(['target stack:s1>x']);
  });

  it('points at spells, and at the pile a card is in', () => {
    expect(show({ stack: [item('s1', { targets: ['dead', 'gone', 'later'] }), item('s2', { targets: ['s1'] })] }))
      .toEqual(['target stack:s1>graveyard:p2~', 'target stack:s1>exile:p2~', 'target stack:s1>later~', 'target stack:s2>stack:s1']);
  });

  it('points at a card in exile under the permanent that holds it', () => {
    const p1 = { ...side('a'), battlefield: [{ id: 'a', keywords: [], holds: [{ instanceId: 'gone', cardId: 'x' }] }] };
    const players = { p1, p2: { ...side('x'), exile: [{ instanceId: 'gone' }, { instanceId: 'loose' }] } };
    expect(show({ players, stack: [item('s1', { targets: ['gone', 'loose'] })] })).toEqual(['target stack:s1>gone', 'target stack:s1>exile:p2']);
  });

  it('leaves out missing targets, itself and repetitions', () => {
    expect(show({ stack: [item('s1', { kind: 'ability', instanceId: 'a', targets: ['', 'a', 'x', 'x'] })] })).toEqual(['target a>x']);
    // The same ability twice: as strong as the one on top.
    const twice = item('s1', { kind: 'ability', instanceId: 'a', targets: ['x'] });
    expect(show({ stack: [twice, { ...twice, id: 's2' }] })).toEqual(['target a>x']);
  });

  it('shows the targets picked so far for the card being used', () => {
    expect(show({}, { using: { id: 'hand', picked: ['x', '', 'p2'] } })).toEqual(['target hand>x?', 'target hand>p2?']);
  });

  it('shows nothing before and after the game', () => {
    for (const phase of ['setup', 'ended']) expect(show({ phase, combat: combat(), stack: [item('s1', { targets: ['x'] })] })).toEqual([]);
  });
});

describe('arrows between the same places', () => {
  const a = (more: Partial<Arrow> = {}): Arrow => ({ kind: 'attack', from: '', to: '', ...more });
  const ends = (...list: [string, string][]) => list.map(([from, to]) => ({ arrow: a(), from, to }));
  const counts = (list: ReturnType<typeof ends>) => bundle(list).map((x) => `${x.from}>${x.to} ${x.split ?? '-'}`);

  it('become one, with a number only when a pile is split up', () => {
    expect(counts(ends(['pile', 'p2'], ['pile', 'p2']))).toEqual(['pile>p2 -']);
    expect(counts(ends(['pile', 'p2'], ['pile', 'walker'], ['pile', 'p2']))).toEqual(['pile>p2 2', 'pile>walker 1']);
    // One creature that blocks two attackers is not split up.
    expect(counts(ends(['x', 'a'], ['x', 'b']))).toEqual(['x>a -', 'x>b -']);
  });

  it('stay apart when they mean different things', () => {
    expect(bundle([{ arrow: a(), from: 1, to: 2 }, { arrow: a({ faint: true }), from: 1, to: 2 }, { arrow: a({ kind: 'target' }), from: 1, to: 2 }])).toHaveLength(3);
  });
});

describe('the shape of an arrow', () => {
  const card = (left: number, top: number): Box => ({ left, top, width: 90, height: 126 });
  const numbers = (path: string) => path.match(/-?\d+(\.\d+)?/g)!.map(Number);
  const tip = (head: string) => { const n = numbers(head); return { x: n[2]!, y: n[3]! }; };

  it('starts at one card and ends on the other, from any direction', () => {
    for (let x = -900; x <= 900; x += 60) for (let y = -500; y <= 500; y += 50) {
      const from = card(1000, 600);
      const to = card(1000 + x, 600 + y);
      const s = arrowShape(from, to);
      if (Math.hypot(x, y) < 17) { expect(s).toBeNull(); continue; }
      const where = `${x},${y}`;
      const all = [...numbers(s!.line), ...numbers(s!.head)];
      expect(all.every(Number.isFinite), where).toBe(true);
      const within = (p: { x: number; y: number }, b: Box) => p.x >= b.left - 0.1 && p.x <= b.left + b.width + 0.1 && p.y >= b.top - 0.1 && p.y <= b.top + b.height + 0.1;
      const [sx, sy] = numbers(s!.line);
      expect(within({ x: sx!, y: sy! }, from), where).toBe(true);
      expect(within(tip(s!.head), to), where).toBe(true);
    }
  });

  it('bows upwards between neighbours, and is straight going straight up', () => {
    const [, y0, , cy] = numbers(arrowShape(card(0, 300), card(400, 300))!.line);
    expect(cy!).toBeLessThan(y0!);
    const [, y1, , back] = numbers(arrowShape(card(400, 300), card(0, 300))!.line);
    expect(back!).toBeLessThan(y1!);
    const [x0, , cx] = numbers(arrowShape(card(0, 600), card(0, 100))!.line);
    expect(cx).toBe(x0);
  });

  it('can end at the pointer', () => {
    const s = arrowShape(card(0, 300), { left: 300, top: 40, width: 0, height: 0 })!;
    expect(tip(s.head)).toEqual({ x: 300, y: 40 });
  });
});
