// Tapping permanents for mana by hand: what each offers, how the pool is spent, and taking a tap back.
import { describe, expect, it } from 'vitest';
import { getLegalActions, getPlayerView, applyAction, type Action, type GameState, type PlayerId } from '../src/index.js';
import { ALL_CARDS } from '@magic-tcg/cards';
import { boardCard, freshGame, handCard, play } from './scenario.js';

const LIBRARY = Array<string>(20).fill('Mountain');
const game = (o: Parameters<typeof freshGame>[0]): GameState => freshGame({ p1Library: LIBRARY, p2Library: LIBRARY, ...o });
const id = (s: GameState, name: string, p: PlayerId = 'p1'): string => boardCard(s, p, name).id;
const offers = (s: GameState, name: string, p: PlayerId = 'p1'): string[] =>
  getLegalActions(s, p).flatMap((a) => (a.type === 'tapForMana' && a.permanent === id(s, name, p) ? [a.mana] : []));
const tap = (s: GameState, name: string, mana: string, p: PlayerId = 'p1'): GameState => play(s, p, { type: 'tapForMana', permanent: id(s, name, p), mana }).state;
const pool = (s: GameState, p: PlayerId = 'p1'): string => [...(s.players[p].mana ?? []), ...(s.players[p].tiedMana ?? []).map((m) => m.c)].sort().join('');
const castable = (s: GameState, name: string, p: PlayerId = 'p1'): boolean => getLegalActions(s, p).some((a) => a.type === 'castSpell' && a.card === handCard(s, p, name));
const cast = (s: GameState, name: string): GameState => play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'castSpell' && a.card === handCard(s, 'p1', name))!).state;
const undo = (s: GameState, name: string): Action => ({ type: 'untapMana', permanent: id(s, name) });

describe('tapping for mana by hand', () => {
  it('lands and creatures give their mana, which the player can see', () => {
    let s = game({ p1Board: ['Forest', 'Llanowar Elves'] });
    s = tap(tap(s, 'Forest', 'G'), 'Llanowar Elves', 'G');
    expect(pool(s)).toBe('GG');
    expect([boardCard(s, 'p1', 'Forest').tapped, boardCard(s, 'p1', 'Llanowar Elves').tapped]).toEqual([true, true]);
    expect(getPlayerView(s, 'p2').players.p1.mana).toEqual(['G', 'G']);
    expect(offers(s, 'Forest')).toEqual([]);
  });

  it('a creature with summoning sickness cannot be tapped', () => {
    const s = cast(game({ p1Board: ['Forest'], p1Hand: ['Llanowar Elves'] }), 'Llanowar Elves');
    expect(boardCard(s, 'p1', 'Llanowar Elves').summoningSick).toBe(true);
    expect(offers(s, 'Llanowar Elves')).toEqual([]);
  });

  it('the player chooses between the mana a permanent can give', () => {
    const s = game({ p1Board: ['Dimir Guildgate', 'Birds of Paradise', 'Selesnya Sanctuary'] });
    expect(offers(s, 'Dimir Guildgate')).toEqual(['U', 'B']);
    expect(offers(s, 'Birds of Paradise')).toEqual(['W', 'U', 'B', 'R', 'G']);
    expect(offers(s, 'Selesnya Sanctuary')).toEqual(['WG']);
    expect(applyAction(s, 'p1', { type: 'tapForMana', permanent: id(s, 'Dimir Guildgate'), mana: 'R' }).ok).toBe(false);
  });

  it('only with priority, and only your own', () => {
    const s = game({ p1Board: ['Forest'], p2Board: ['Island'] });
    expect(applyAction(s, 'p2', { type: 'tapForMana', permanent: id(s, 'Island', 'p2'), mana: 'U' }).ok).toBe(false);
    expect(applyAction(s, 'p1', { type: 'tapForMana', permanent: id(s, 'Island', 'p2'), mana: 'U' }).ok).toBe(false);
  });

  it('tapping lands first keeps the others for later', () => {
    // Left alone, the payment keeps two lands for Counterspell.
    const start = game({ p1Board: ['Mountain', 'Island', 'Dimir Guildgate', 'Dimir Guildgate'], p1Hand: ['Diamond Mare', 'Shock', 'Counterspell'] });
    expect(boardCard(cast(start, 'Diamond Mare'), 'p1', 'Mountain').tapped).toBe(true);
    let s = cast(tap(tap(start, 'Island', 'U'), 'Dimir Guildgate', 'B'), 'Diamond Mare');
    expect(pool(s)).toBe('');
    expect(boardCard(s, 'p1', 'Mountain').tapped).toBe(false);
    expect(castable(s, 'Shock')).toBe(true);
  });

  it('automatic payment covers what the pool does not', () => {
    const s = cast(tap(game({ p1Board: ['Island', 'Mountain'], p1Hand: ['Diamond Mare'] }), 'Mountain', 'R'), 'Diamond Mare');
    expect([boardCard(s, 'p1', 'Island').tapped, pool(s)]).toEqual([true, '']);
  });

  it('generic costs take colourless mana first, then the colour the hand needs least', () => {
    let s = game({ p1Board: ['Mountain', 'Forest', 'Sol Ring'], p1Hand: ['Diamond Mare', 'Shock'] });
    s = tap(tap(tap(s, 'Mountain', 'R'), 'Forest', 'G'), 'Sol Ring', 'CC');
    expect(pool(cast(s, 'Diamond Mare'))).toBe('GR');
    s = game({ p1Board: ['Mountain', 'Forest', 'Island'], p1Hand: ['Diamond Mare', 'Shock'] });
    s = tap(tap(tap(s, 'Mountain', 'R'), 'Forest', 'G'), 'Island', 'U');
    expect(pool(cast(s, 'Diamond Mare'))).toBe('R');
  });

  it('unspent mana is lost when the step ends', () => {
    let s = tap(game({ p1Board: ['Forest'] }), 'Forest', 'G');
    s = play(s, 'p1', { type: 'pass' }).state;
    expect([s.step, pool(s)]).toEqual(['main2', '']);
  });

  it('restricted mana can be made, and is spent only on what it allows', () => {
    const s = tap(game({ p1Board: ['Oakhollow Village'], p1Hand: ['Giant Growth', 'Llanowar Elves'], p2Board: ['Grizzly Bears'] }), 'Oakhollow Village', 'G');
    expect(s.players.p1.tiedMana?.length).toBe(1);
    expect(getPlayerView(s, 'p1').players.p1.tiedMana).toEqual(['G']);
    expect([castable(s, 'Llanowar Elves'), castable(s, 'Giant Growth')]).toEqual([true, false]);
  });
});

describe('taking a tap back', () => {
  it('untaps the permanent and removes just its mana', () => {
    const s = tap(tap(game({ p1Board: ['Forest', 'Dimir Guildgate'] }), 'Forest', 'G'), 'Dimir Guildgate', 'B');
    const back = play(s, 'p1', undo(s, 'Forest')).state;
    expect([boardCard(back, 'p1', 'Forest').tapped, boardCard(back, 'p1', 'Dimir Guildgate').tapped, pool(back)]).toEqual([false, true, 'B']);
  });

  it('not once something else was done', () => {
    let s = tap(tap(game({ p1Board: ['Forest', 'Mountain'], p1Hand: ['Llanowar Elves'] }), 'Forest', 'G'), 'Mountain', 'R');
    s = cast(s, 'Llanowar Elves');
    expect(getLegalActions(s, 'p1').some((a) => a.type === 'untapMana')).toBe(false);
    expect(applyAction(s, 'p1', undo(s, 'Mountain')).ok).toBe(false);
  });

  it('not when tapping it did something else', () => {
    const s = tap(game({ p1Board: ['City of Brass'] }), 'City of Brass', 'R');
    expect(applyAction(s, 'p1', undo(s, 'City of Brass')).ok).toBe(false);
  });

  it('the game waits for a player with mana they just made, though nothing can be cast with it', () => {
    let s = game({ p1Board: ['Mountain'], p2Board: ['Rakdos Guildgate'], p2Hand: ['Shock'] });
    s = play(s, 'p1', { type: 'pass' }).state;
    expect(s.priority).toBe('p2');
    s = tap(s, 'Rakdos Guildgate', 'B', 'p2');
    expect([s.priority, pool(s, 'p2'), castable(s, 'Shock', 'p2')]).toEqual(['p2', 'B', false]);
    s = play(s, 'p2', { type: 'untapMana', permanent: id(s, 'Rakdos Guildgate', 'p2') }).state;
    expect([pool(s, 'p2'), castable(s, 'Shock', 'p2')]).toEqual(['', true]);
  });
});

it('every playable mana source gives what it offers, and gives it back', () => {
  const wrong: string[] = [];
  let tried = 0;
  for (const def of ALL_CARDS.filter((c) => c.mana)) {
    const s = game({ p1Board: [def.name, 'Forest', 'Island'] });
    const perm = s.players.p1.battlefield.find((x) => s.cardOf[x.id] === def.id);
    if (!perm) continue;
    for (const a of getLegalActions(s, 'p1')) {
      if (a.type !== 'tapForMana' || a.permanent !== perm.id) continue;
      tried++;
      const r = applyAction(s, 'p1', a);
      if (!r.ok) { wrong.push(`${def.name} ${a.mana}: ${r.error}`); continue; }
      if (pool(r.state) !== [...a.mana].sort().join('')) wrong.push(`${def.name}: offered ${a.mana}, gave ${pool(r.state)}`);
      const back = getLegalActions(r.state, 'p1').find((x) => x.type === 'untapMana');
      if (!back) continue;
      const u = applyAction(r.state, 'p1', back);
      if (!u.ok || pool(u.state) !== '' || u.state.players.p1.battlefield.some((x) => x.tapped)) wrong.push(`${def.name} ${a.mana}: not taken back`);
    }
  }
  expect(wrong).toEqual([]);
  expect(tried).toBeGreaterThan(1500);
});
