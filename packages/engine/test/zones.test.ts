// Outcomes of the mechanics that move cards between zones, copy things or use chance.
import { describe, expect, it } from 'vitest';
import {
  effectivePower, effectiveToughness, getLegalActions, getPlayerView, hasKeyword, redactEvents, type Action, type GameEvent, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { evaluate, setBudget, tryAction } from '../../cards/src/bot-sim.js';
import { boardCard, freshGame, handCard, play } from './scenario.js';

const lands = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = lands(20, 'Mountain');
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]!.name;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id));
const field = (s: GameState, p: PlayerId): string[] => names(s, s.players[p].battlefield.map((x) => x.id));
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
type Pick = (s: GameState) => string[] | number | boolean | null;

/** What has happened since the last `start`. */
let log: GameEvent[] = [];
function go(s: GameState, p: PlayerId, a: Action): GameState {
  const r = play(s, p, a);
  log.push(...r.events);
  // States must stay plain data.
  expect(JSON.parse(JSON.stringify(r.state))).toEqual(r.state);
  return r.state;
}
function answer(s: GameState, pick: Pick): GameState {
  const c = s.pending!;
  const own = pick(s);
  const base = { type: 'resolveChoice', choiceId: c.id } as const;
  if (c.kind === 'yesNo') return go(s, c.player, { ...base, yes: own === null ? true : !!own });
  if (c.kind === 'option') return go(s, c.player, { ...base, option: typeof own === 'number' ? own : 0 });
  const wanted = Array.isArray(own) ? own : null;
  const free = [...c.candidates!];
  const selected = wanted
    ? wanted.map((n) => { const i = free.findIndex((x) => nameOf(s, x.instanceId) === n); if (i < 0) throw new Error(`${n} is not on offer: ${names(s, free.map((x) => x.instanceId)).join(', ')}`); return free.splice(i, 1)[0]!.instanceId; })
    : free.slice(0, c.max).map((x) => x.instanceId);
  return go(s, c.player, { ...base, selected });
}
/** Resolve everything, answering choices with `pick` (null: yes / first / as many as allowed). */
function settle(s: GameState, pick: Pick = () => null): GameState {
  for (let i = 0; i < 80 && s.phase === 'play'; i++) {
    if (s.pending) s = answer(s, pick);
    else if (s.stack.length) s = go(s, s.priority!, { type: 'pass' });
    else return s;
  }
  return s;
}
/** Go on until there is a decision or nothing left to resolve. */
function toChoice(s: GameState): GameState {
  for (let i = 0; i < 40 && !s.pending && s.stack.length; i++) s = go(s, s.priority!, { type: 'pass' });
  expect(s.pending).toBeTruthy();
  return s;
}
type Cast = Extract<Action, { type: 'castSpell' }>;
const casts = (s: GameState, id: string, p: PlayerId = 'p1'): Cast[] => getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && a.card === id);
/** Announce a spell (aimed at `at`, if given) without resolving it. */
function announce(s: GameState, name: string, at?: string, p: PlayerId = 'p1'): GameState {
  const a = casts(s, handCard(s, p, name), p).find((x) => at === undefined || x.targets?.includes(at));
  if (!a) throw new Error(`cannot cast ${name}`);
  return go(s, p, a);
}
const cast = (s: GameState, name: string, pick?: Pick, at?: string): GameState => settle(announce(s, name, at), pick);
function activate(s: GameState, id: string, pick?: Pick, how: (a: Extract<Action, { type: 'activateAbility' }>) => boolean = () => true): GameState {
  const a = getLegalActions(s, 'p1').filter((x): x is Extract<Action, { type: 'activateAbility' }> => x.type === 'activateAbility' && x.permanent === id).find(how);
  if (!a) throw new Error(`cannot activate ${nameOf(s, id)}`);
  return settle(go(s, 'p1', a), pick);
}
function until(s: GameState, done: (s: GameState) => boolean, pick?: Pick): GameState {
  for (let i = 0; i < 120 && !done(s); i++) s = s.pending ? answer(s, pick ?? (() => null)) : go(s, s.priority!, { type: 'pass' });
  if (!done(s)) throw new Error('never got there');
  return s;
}
function start(opts: Parameters<typeof freshGame>[0], seed?: number): GameState {
  log = [];
  return freshGame({ p1Library: lib, p2Library: lib, ...opts }, seed);
}
const seen = (type: GameEvent['type']): GameEvent[] => log.filter((e) => e.type === type);
/** The first seed for which `ok` holds: chance comes only from the game's own seed. */
function seedWhere<T>(run: (seed: number) => T, ok: (r: T) => boolean): T {
  for (let seed = 1; seed < 200; seed++) {
    const r = run(seed);
    if (ok(r)) return r;
  }
  throw new Error('no such seed');
}

describe('looking at and revealing the top cards', () => {
  const top = ['Grizzly Bears', 'Forest', 'Shock', 'Island'];
  it('Impulse: one to hand, the rest to the bottom', () => {
    let s = start({ p1Hand: ['Impulse'], p1Board: lands(2, 'Island'), p1Library: [...top, 'Plains'] });
    s = cast(s, 'Impulse', (x) => (x.pending!.max === 1 ? ['Shock'] : null));
    expect(names(s, s.players.p1.hand)).toEqual(['Shock']);
    expect(nameOf(s, s.players.p1.library[0]!)).toBe('Plains');
    expect(names(s, s.players.p1.library).slice(1).sort()).toEqual(['Forest', 'Grizzly Bears', 'Island']);
  });
  it('Telling Time: hand, top and bottom', () => {
    let s = start({ p1Hand: ['Telling Time'], p1Board: lands(2, 'Island'), p1Library: top });
    let n = 0;
    s = cast(s, 'Telling Time', () => [['Shock'], ['Forest']][n++] ?? null);
    expect(names(s, s.players.p1.hand)).toEqual(['Shock']);
    expect(names(s, s.players.p1.library)).toEqual(['Forest', 'Island', 'Grizzly Bears']);
  });
  it('Mulch puts lands in hand and the rest in the graveyard, face up', () => {
    let s = start({ p1Hand: ['Mulch'], p1Board: lands(2, 'Forest'), p1Library: top });
    s = cast(s, 'Mulch');
    expect(names(s, s.players.p1.hand)).toEqual(['Forest', 'Island']);
    expect(names(s, s.players.p1.graveyard).sort()).toEqual(['Grizzly Bears', 'Mulch', 'Shock']);
    expect(seen('revealed')).toHaveLength(1);
  });
  it('Hermit Druid stops at the first basic land', () => {
    let s = start({ p1Board: ['Hermit Druid', 'Forest'], p1Library: ['Shock', 'Grizzly Bears', 'Plains', 'Shock'] });
    s = activate(s, boardCard(s, 'p1', 'Hermit Druid').id);
    expect(names(s, s.players.p1.hand)).toEqual(['Plains']);
    expect(names(s, s.players.p1.graveyard).sort()).toEqual(['Grizzly Bears', 'Shock']);
    expect(s.players.p1.library).toHaveLength(1);
  });
  it('Collected Company only offers creatures of mana value 3 or less', () => {
    let s = start({ p1Hand: ['Collected Company'], p1Board: lands(4, 'Forest'), p1Library: ['Grizzly Bears', 'Shivan Dragon', 'Shock', 'Llanowar Elves', 'Forest', 'Forest', 'Grizzly Bears'] });
    s = toChoice(announce(s, 'Collected Company'));
    const c = s.pending!;
    expect(c.max).toBe(2);
    const shivan = s.players.p1.library.concat(c.candidates!.map((x) => x.instanceId)).find((x) => nameOf(s, x) === 'Shivan Dragon');
    if (shivan && c.candidates!.some((x) => x.instanceId === shivan)) {
      const r = getLegalActions(s, 'p1');
      expect(r.some((a) => a.type === 'resolveChoice' && a.selected?.includes(shivan))).toBe(false);
    }
    s = settle(s, (x) => (x.pending!.max === 2 ? ['Grizzly Bears', 'Llanowar Elves'] : null));
    expect(field(s, 'p1')).toEqual(expect.arrayContaining(['Grizzly Bears', 'Llanowar Elves']));
    expect(field(s, 'p1')).not.toContain('Shivan Dragon');
    expect(s.players.p1.library).toHaveLength(5);
  });
  it('Dark Confidant charges the mana value of the revealed card', () => {
    let s = start({ p1Board: ['Dark Confidant'], p1Library: ['Shivan Dragon', 'Shock'], active: 'p2', turn: 2 });
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'main1');
    expect(s.players.p1.life).toBe(14);
    expect(names(s, s.players.p1.hand)).toContain('Shivan Dragon');
  });
});

describe('hidden zones stay hidden', () => {
  it('only the player who looks sees the cards', () => {
    const s = toChoice(announce(start({ p1Hand: ['Impulse'], p1Board: lands(2, 'Island'), p1Library: ['Shivan Dragon', 'Forest', 'Shock', 'Island'] }), 'Impulse'));
    expect(JSON.stringify(getPlayerView(s, 'p1'))).toContain('Shivan Dragon');
    expect(JSON.stringify(getPlayerView(s, 'p2'))).not.toContain('Shivan Dragon');
    expect(JSON.stringify(redactEvents(log, 'p2'))).not.toContain(s.cardOf[s.pending!.candidates![0]!.instanceId]);
  });
  it('a reveal is shown to both, an open hand and an open library top are public', () => {
    let s = start({ p1Hand: ['Mulch'], p1Board: lands(2, 'Forest'), p1Library: ['Shivan Dragon', 'Forest', 'Shock', 'Island'] });
    s = cast(s, 'Mulch');
    expect(redactEvents(log, 'p2').some((e) => e.type === 'revealed' && e.cards.length === 4)).toBe(true);
    s = start({ p1Board: ['Telepathy', 'Future Sight'], p2Hand: ['Shivan Dragon'], p1Library: ['Serra Angel', 'Shock'] });
    expect(JSON.stringify(getPlayerView(s, 'p1'))).toContain('Shivan Dragon');
    expect(JSON.stringify(getPlayerView(s, 'p2'))).toContain('Serra Angel');
    s = start({ p2Hand: ['Shivan Dragon'], p1Board: ['Mystic Forge'], p1Library: ['Serra Angel', 'Shock'] });
    expect(JSON.stringify(getPlayerView(s, 'p1'))).toContain('Serra Angel');
    expect(JSON.stringify(getPlayerView(s, 'p1'))).not.toContain('Shivan Dragon');
    expect(JSON.stringify(getPlayerView(s, 'p2'))).not.toContain('Serra Angel');
  });
  it('a private search does not name the card to the opponent', () => {
    let s = start({ p1Hand: ['Diabolic Tutor'], p1Board: lands(4, 'Swamp'), p1Library: ['Shock', 'Shivan Dragon', 'Forest'] });
    s = cast(s, 'Diabolic Tutor', () => ['Shivan Dragon']);
    expect(names(s, s.players.p1.hand)).toEqual(['Shivan Dragon']);
    expect(JSON.stringify(redactEvents(log, 'p2'))).not.toContain(s.cardOf[s.players.p1.hand[0]!]);
    expect(JSON.stringify(getPlayerView(s, 'p2'))).not.toContain('Shivan Dragon');
  });
});

describe('searching', () => {
  it('Cultivate splits two basics between battlefield and hand', () => {
    let s = start({ p1Hand: ['Cultivate'], p1Board: lands(3, 'Forest'), p1Library: ['Shock', 'Plains', 'Island', 'Ghost Quarter'] });
    let n = 0;
    s = cast(s, 'Cultivate', () => [['Plains', 'Island'], ['Island']][n++] ?? null);
    expect(boardCard(s, 'p1', 'Island').tapped).toBe(true);
    expect(names(s, s.players.p1.hand)).toEqual(['Plains']);
    expect(names(s, s.players.p1.library).sort()).toEqual(['Ghost Quarter', 'Shock']);
  });
  it('Buried Alive, Mana Severance and Vampiric Tutor', () => {
    const library = ['Shock', 'Grizzly Bears', 'Shivan Dragon', 'Llanowar Elves', 'Forest', 'Forest'];
    let s = start({ p1Hand: ['Buried Alive', 'Mana Severance', 'Vampiric Tutor'], p1Board: [...lands(6, 'Swamp'), ...lands(3, 'Island')], p1Library: library });
    s = cast(s, 'Buried Alive');
    expect(names(s, s.players.p1.graveyard).sort()).toEqual(['Buried Alive', 'Grizzly Bears', 'Llanowar Elves', 'Shivan Dragon']);
    s = cast(s, 'Mana Severance');
    expect(names(s, s.players.p1.exile)).toEqual(['Forest', 'Forest']);
    s = cast(s, 'Vampiric Tutor', () => ['Shock']);
    expect(names(s, s.players.p1.library)).toEqual(['Shock']);
    expect(s.players.p1.life).toBe(18);
  });
  it('Field of Ruin makes both players search, Path to Exile asks its victim', () => {
    let s = start({ p1Board: ['Field of Ruin', 'Mountain', 'Mountain'], p2Board: ['Ghost Quarter'], p1Library: ['Plains'], p2Library: ['Island'] });
    s = activate(s, boardCard(s, 'p1', 'Field of Ruin').id);
    expect(field(s, 'p1')).toContain('Plains');
    expect(field(s, 'p2')).toEqual(['Island']);
    s = start({ p1Hand: ['Path to Exile'], p1Board: ['Plains'], p2Board: ['Grizzly Bears'], p2Library: ['Island'] });
    s = toChoice(announce(s, 'Path to Exile'));
    expect(s.pending!.player).toBe('p2');
    s = settle(s, (x) => (x.pending!.kind === 'yesNo' ? false : null));
    expect(field(s, 'p2')).toEqual([]);
    expect(names(s, s.players.p2.exile)).toEqual(['Grizzly Bears']);
  });
  it("Riveteers Overlook's search is a separate ability after the sacrifice", () => {
    let s = start({ p1Hand: ['Riveteers Overlook'], p1Library: ['Island', 'Swamp'] });
    s = settle(go(s, 'p1', { type: 'playLand', card: s.players.p1.hand[0]! }));
    expect(field(s, 'p1')).toEqual(['Swamp']);
    expect(boardCard(s, 'p1', 'Swamp').tapped).toBe(true);
    expect(s.players.p1.life).toBe(21);
  });
});

describe('explore, clash, connive', () => {
  it('explore: a land goes to hand, anything else gives a counter', () => {
    let s = start({ p1Hand: ['Merfolk Branchwalker'], p1Board: lands(2, 'Forest'), p1Library: ['Plains'] });
    s = cast(s, 'Merfolk Branchwalker');
    expect(names(s, s.players.p1.hand)).toEqual(['Plains']);
    expect(size(s, boardCard(s, 'p1', 'Merfolk Branchwalker'))).toBe('2/1');
    s = start({ p1Hand: ['Merfolk Branchwalker'], p1Board: lands(2, 'Forest'), p1Library: ['Shock', 'Plains'] });
    s = cast(s, 'Merfolk Branchwalker', () => true);
    expect(size(s, boardCard(s, 'p1', 'Merfolk Branchwalker'))).toBe('3/2');
    expect(s.players.p1.graveyard.length + s.players.p1.library.length).toBe(2);
  });
  it('Lash Out hits the controller only when the clash is won', () => {
    for (const [mine, theirs, life] of [['Shivan Dragon', 'Shock', 17], ['Shock', 'Shock', 20], ['Shock', 'Shivan Dragon', 20]] as const) {
      let s = start({ p1Hand: ['Lash Out'], p1Board: lands(2, 'Mountain'), p2Board: ['Grizzly Bears'], p1Library: [mine], p2Library: [theirs] });
      s = cast(s, 'Lash Out');
      expect(s.players.p2.life).toBe(life);
      expect(field(s, 'p2')).toEqual([]);
    }
  });
  it('connive gives a counter for a nonland card only', () => {
    for (const [card, want] of [['Shock', 1], ['Mountain', 0]] as const) {
      let s = start({ p1Hand: ["Raffine's Informant", card], p1Board: lands(2, 'Plains') });
      s = cast(s, "Raffine's Informant", () => [card]);
      expect(boardCard(s, 'p1', "Raffine's Informant").plus1Counters).toBe(want);
      expect(names(s, s.players.p1.graveyard)).toEqual([card]);
    }
  });
});

describe('chance', () => {
  const bottle = (seed: number): GameState => {
    const s = start({ p1Board: ['Bottle of Suleiman', 'Mountain'] }, seed);
    return activate(s, boardCard(s, 'p1', 'Bottle of Suleiman').id);
  };
  it('a coin: win and loss do different things, and the seed alone decides', () => {
    const won = seedWhere(bottle, (s) => s.players.p1.battlefield.some((x) => x.isToken));
    const lost = seedWhere(bottle, (s) => !s.players.p1.battlefield.some((x) => x.isToken));
    expect(won.players.p1.life).toBe(20);
    expect(lost.players.p1.life).toBe(15);
    for (const seed of [3, 4, 5]) expect(bottle(seed)).toEqual(bottle(seed));
  });
  it('a d20 table draws 2 or 3 cards by the result', () => {
    const run = (seed: number) => {
      const s = cast(start({ p1Hand: ['Contact Other Plane'], p1Board: lands(4, 'Island') }, seed), 'Contact Other Plane');
      const e = seen('dieRolled')[0] as Extract<GameEvent, { type: 'dieRolled' }>;
      return { n: s.players.p1.hand.length, roll: e };
    };
    const results = Array.from({ length: 120 }, (_, i) => run(i + 1));
    const value = (r: (typeof results)[0]): number => Number(JSON.stringify(r.roll).match(/"results?":\[?(\d+)/)![1]);
    for (const r of results) {
      expect(value(r)).toBeGreaterThanOrEqual(1);
      expect(value(r)).toBeLessThanOrEqual(20);
      expect(r.n).toBe(value(r) === 20 ? 3 : 2);
    }
    expect(results.some((r) => value(r) === 20)).toBe(true);
  });
});

describe('votes and villainous choices', () => {
  it("Tyrant's Choice counts both votes; a tie goes to the second option", () => {
    let s = start({ p1Hand: ["Tyrant's Choice"], p1Board: lands(2, 'Swamp'), p2Board: ['Grizzly Bears'] });
    s = cast(s, "Tyrant's Choice", (x) => { return x.pending!.kind === 'option' ? 0 : null; });
    expect(field(s, 'p2')).toEqual([]);
    expect(s.players.p2.life).toBe(20);
    s = start({ p1Hand: ["Tyrant's Choice"], p1Board: lands(2, 'Swamp'), p2Board: ['Grizzly Bears'] });
    s = cast(s, "Tyrant's Choice", (x) => (x.pending!.kind === 'option' ? (x.pending!.player === 'p1' ? 0 : 1) : null));
    expect(field(s, 'p2')).toEqual(['Grizzly Bears']);
    expect(s.players.p2.life).toBe(16);
  });
  it('The Dalek Emperor lets the opponent choose', () => {
    const run = (option: number): GameState => {
      const s = start({ p1Board: ['The Dalek Emperor'], p2Board: ['Grizzly Bears'] });
      return until(s, (x) => x.step === 'declareAttackers' || x.step === 'main2' || field(x, 'p2').length === 0 || field(x, 'p1').length > 1, (x) => { expect(x.pending!.player).toBe('p2'); return x.pending!.kind === 'option' ? option : null; });
    };
    expect(field(run(0), 'p2')).toEqual([]);
    const s = run(1);
    expect(field(s, 'p2')).toEqual(['Grizzly Bears']);
    expect(size(s, s.players.p1.battlefield[1]!)).toBe('3/3');
  });
});

describe('copies', () => {
  it('Twincast copies a spell for a new target; the copy is not a card afterwards', () => {
    let s = start({ p1Hand: ['Lightning Bolt', 'Twincast'], p1Board: ['Mountain', 'Island', 'Island'], p2Board: ['Serra Angel'] });
    s = announce(s, 'Lightning Bolt', 'p2');
    s = announce(s, 'Twincast');
    s = settle(s, (x) => x.pending!.options!.findIndex((o) => o.includes('Serra Angel')));
    expect(s.players.p2.life).toBe(17);
    expect(boardCard(s, 'p2', 'Serra Angel').damage).toBe(3);
    expect(names(s, s.players.p1.graveyard).sort()).toEqual(['Lightning Bolt', 'Twincast']);
  });
  it('Clone enters as a copy, uses the copied entry ability and is Clone again in the graveyard', () => {
    let s = start({ p1Hand: ['Clone', 'Murder'], p1Board: [...lands(4, 'Island'), ...lands(3, 'Swamp')], p2Board: ['Mulldrifter'] });
    s = cast(s, 'Clone', () => null);
    expect(field(s, 'p1')).toContain('Mulldrifter');
    expect(s.players.p1.hand).toHaveLength(3);
    s = cast(s, 'Murder', undefined, boardCard(s, 'p1', 'Mulldrifter').id);
    expect(names(s, s.players.p1.graveyard).sort()).toEqual(['Clone', 'Murder']);
  });
  it('Clone may copy nothing, and dies as a 0/0', () => {
    const s = cast(start({ p1Hand: ['Clone'], p1Board: lands(4, 'Island'), p2Board: ['Mulldrifter'] }), 'Clone', () => []);
    expect(names(s, s.players.p1.graveyard)).toEqual(['Clone']);
  });
  it('Mirage Mirror is a copy only until end of turn', () => {
    let s = start({ p1Board: ['Mirage Mirror', 'Mountain', 'Mountain'], p2Board: ['Serra Angel'] });
    const id = boardCard(s, 'p1', 'Mirage Mirror').id;
    s = activate(s, id, undefined, (a) => !!a.targets?.includes(boardCard(s, 'p2', 'Serra Angel').id));
    expect(size(s, boardCard(s, 'p1', 'Serra Angel'))).toBe('4/4');
    s = until(s, (x) => x.turn === 2 && x.step === 'main1');
    expect(field(s, 'p1')).toContain('Mirage Mirror');
  });
  it('Kiki-Jiki makes a hasty token that is sacrificed at the end step', () => {
    let s = start({ p1Board: ['Kiki-Jiki, Mirror Breaker', 'Serra Angel'] });
    s = activate(s, boardCard(s, 'p1', 'Kiki-Jiki, Mirror Breaker').id);
    const token = s.players.p1.battlefield.find((x) => x.isToken)!;
    expect(nameOf(s, token.id)).toBe('Serra Angel');
    expect(hasKeyword(s, token, 'haste')).toBe(true);
    s = until(s, (x) => x.turn === 2);
    expect(field(s, 'p1')).toEqual(['Kiki-Jiki, Mirror Breaker', 'Serra Angel']);
  });
});

describe('leaving and coming back', () => {
  it('Cloudshift makes a new object of a stolen or damaged creature', () => {
    let s = start({ p1Hand: ['Cloudshift'], p1Board: ['Plains', 'Mulldrifter'] });
    boardCard(s, 'p1', 'Mulldrifter').plus1Counters = 3;
    s = cast(s, 'Cloudshift');
    expect(boardCard(s, 'p1', 'Mulldrifter').plus1Counters).toBe(0);
    expect(s.players.p1.hand).toHaveLength(2);
  });
  it('Otherworldly Journey returns the card at the next end step with a counter', () => {
    let s = start({ p1Hand: ['Otherworldly Journey'], p1Board: lands(2, 'Plains'), p2Board: ['Grizzly Bears'] });
    s = cast(s, 'Otherworldly Journey');
    expect(field(s, 'p2')).toEqual([]);
    s = until(s, (x) => x.step === 'end' && !x.stack.length && field(x, 'p2').length > 0);
    expect(size(s, boardCard(s, 'p2', 'Grizzly Bears'))).toBe('3/3');
  });
  it('Oblivion Ring gives the card back when it leaves', () => {
    let s = start({ p1Hand: ['Oblivion Ring', 'Naturalize'], p1Board: [...lands(3, 'Plains'), ...lands(2, 'Forest')], p2Board: ['Serra Angel'] });
    s = cast(s, 'Oblivion Ring', undefined);
    expect(names(s, s.players.p2.exile)).toEqual(['Serra Angel']);
    s = cast(s, 'Naturalize', undefined, boardCard(s, 'p1', 'Oblivion Ring').id);
    expect(field(s, 'p2')).toEqual(['Serra Angel']);
  });
  it('Lava Coil and Anger of the Gods exile what would die', () => {
    let s = start({ p1Hand: ['Lava Coil'], p1Board: lands(2, 'Mountain'), p2Board: ['Serra Angel'] });
    s = cast(s, 'Lava Coil');
    expect(names(s, s.players.p2.exile)).toEqual(['Serra Angel']);
    s = start({ p1Hand: ['Anger of the Gods'], p1Board: lands(3, 'Mountain'), p2Board: ['Serra Angel', 'Grizzly Bears'] });
    s = cast(s, 'Anger of the Gods');
    expect(names(s, s.players.p2.exile)).toEqual(['Grizzly Bears']);
    expect(field(s, 'p2')).toEqual(['Serra Angel']);
  });
});

describe('playing cards from elsewhere', () => {
  it('Act on Impulse: this turn only, still paid for', () => {
    let s = start({ p1Hand: ['Act on Impulse'], p1Board: lands(4, 'Mountain'), p1Library: ['Shock', 'Mountain', 'Shivan Dragon', ...lib] });
    s = cast(s, 'Act on Impulse');
    const [shock, land, dragon] = s.players.p1.exile as [string, string, string];
    expect(casts(s, shock).length).toBeGreaterThan(0);
    expect(casts(s, dragon)).toEqual([]);
    s = go(s, 'p1', { type: 'playLand', card: land });
    expect(field(s, 'p1')).toHaveLength(5);
    s = until(s, (x) => x.turn === 2);
    s = until(s, (x) => x.turn === 3 && x.step === 'main1');
    expect(casts(s, shock)).toEqual([]);
  });
  it('Reckless Impulse lasts until the end of the next turn', () => {
    let s = cast(start({ p1Hand: ['Reckless Impulse'], p1Board: lands(3, 'Mountain'), p1Library: ['Shock', 'Shock', ...lib] }), 'Reckless Impulse');
    const shock = s.players.p1.exile[0]!;
    s = until(s, (x) => x.turn === 3 && x.step === 'main1');
    expect(casts(s, shock).length).toBeGreaterThan(0);
    s = until(s, (x) => x.turn === 5 && x.step === 'main1');
    expect(casts(s, shock)).toEqual([]);
  });
  it('Oracle of Mul Daya plays lands off the library, Crucible of Worlds from the graveyard', () => {
    let s = start({ p1Board: ['Oracle of Mul Daya', 'Crucible of Worlds'], p1Library: ['Forest', 'Shock'], p1Graveyard: ['Island'] });
    s = go(s, 'p1', { type: 'playLand', card: s.players.p1.library[0]! });
    s = go(s, 'p1', { type: 'playLand', card: s.players.p1.graveyard[0]! });
    expect(field(s, 'p1')).toEqual(['Oracle of Mul Daya', 'Crucible of Worlds', 'Forest', 'Island']);
    expect(getLegalActions(s, 'p1').some((a) => a.type === 'playLand')).toBe(false);
  });
  it('Mystic Forge casts artifacts and colourless spells from the top, nothing else', () => {
    let s = start({ p1Board: ['Mystic Forge', ...lands(4, 'Mountain')], p1Library: ['Sculpting Steel', 'Shock'] });
    const steel = s.players.p1.library[0]!;
    s = settle(go(s, 'p1', casts(s, steel)[0]!), () => []);
    expect(field(s, 'p1')).toContain('Sculpting Steel');
    expect(casts(s, s.players.p1.library[0]!)).toEqual([]);
  });
  it('Gravecrawler needs a Zombie; Skaab Ruinator pays its extra cost from the graveyard too', () => {
    let s = start({ p1Board: ['Swamp'], p1Graveyard: ['Gravecrawler'] });
    expect(casts(s, s.players.p1.graveyard[0]!)).toEqual([]);
    s = start({ p1Board: ['Swamp', 'Walking Corpse'], p1Graveyard: ['Gravecrawler'] });
    s = settle(go(s, 'p1', casts(s, s.players.p1.graveyard[0]!)[0]!));
    expect(field(s, 'p1')).toContain('Gravecrawler');
    s = start({ p1Board: lands(3, 'Island'), p1Graveyard: ['Skaab Ruinator', ...lands(3, 'Grizzly Bears')] });
    s = settle(go(s, 'p1', casts(s, s.players.p1.graveyard[0]!)[0]!));
    expect(field(s, 'p1')).toContain('Skaab Ruinator');
    expect(s.players.p1.exile).toHaveLength(3);
    s = start({ p1Board: lands(3, 'Island'), p1Graveyard: ['Skaab Ruinator', ...lands(2, 'Grizzly Bears')] });
    expect(casts(s, s.players.p1.graveyard[0]!)).toEqual([]);
  });
  it('Karador allows a creature on your own turn only, even one with flash', () => {
    const board = { p1Board: ['Karador, Ghost Chieftain', ...lands(6, 'Forest')], p1Graveyard: ['Briarpack Alpha'] };
    const mine = start(board);
    expect(casts(mine, mine.players.p1.graveyard[0]!).length).toBeGreaterThan(0);
    const theirs = start({ ...board, active: 'p2' });
    theirs.priority = 'p1';
    expect(casts(theirs, theirs.players.p1.graveyard[0]!)).toEqual([]);
  });
  it('Gisa and Geralf allow one Zombie each turn', () => {
    let s = start({ p1Board: ['Gisa and Geralf', ...lands(6, 'Swamp')], p1Graveyard: ['Walking Corpse', 'Walking Corpse', 'Grizzly Bears'] });
    const [a, b, bears] = s.players.p1.graveyard as [string, string, string];
    expect(casts(s, bears)).toEqual([]);
    s = settle(go(s, 'p1', casts(s, a)[0]!));
    expect(casts(s, b)).toEqual([]);
  });
});

describe('graveyards and hands', () => {
  it('Squee and Bloodghast come back from the graveyard', () => {
    let s = start({ p1Graveyard: ['Squee, Goblin Nabob', 'Bloodghast'], p1Hand: ['Forest'] });
    s = settle(go(s, 'p1', { type: 'playLand', card: s.players.p1.hand[0]! }));
    expect(field(s, 'p1')).toEqual(['Forest', 'Bloodghast']);
    s = until(s, (x) => x.turn === 3 && x.step === 'main1');
    expect(names(s, s.players.p1.hand)).toContain('Squee, Goblin Nabob');
  });
  it('Exhume: each player their own; Rise of the Dark Realms: everything is yours', () => {
    const yards = { p1Graveyard: ['Serra Angel', 'Shock'], p2Graveyard: ['Shivan Dragon', 'Grizzly Bears'] };
    let s = start({ p1Hand: ['Exhume'], p1Board: lands(2, 'Swamp'), ...yards });
    s = cast(s, 'Exhume', (x) => (x.pending!.player === 'p2' ? ['Shivan Dragon'] : null));
    expect(field(s, 'p1')).toContain('Serra Angel');
    expect(field(s, 'p2')).toEqual(['Shivan Dragon']);
    s = start({ p1Hand: ['Rise of the Dark Realms'], p1Board: lands(9, 'Swamp'), ...yards });
    s = cast(s, 'Rise of the Dark Realms');
    expect(field(s, 'p1').slice(9).sort()).toEqual(['Grizzly Bears', 'Serra Angel', 'Shivan Dragon']);
    expect(boardCard(s, 'p1', 'Shivan Dragon').owner).toBe('p2');
  });
  it('Wheel of Fortune, Show and Tell and Thought-Knot Seer', () => {
    let s = cast(start({ p1Hand: ['Wheel of Fortune', 'Shock'], p2Hand: ['Forest'], p1Board: lands(3, 'Mountain') }), 'Wheel of Fortune');
    expect([s.players.p1.hand.length, s.players.p2.hand.length]).toEqual([7, 7]);
    expect(names(s, s.players.p2.graveyard)).toEqual(['Forest']);
    s = start({ p1Hand: ['Show and Tell', 'Shivan Dragon'], p2Hand: ['Serra Angel', 'Shock'], p1Board: lands(3, 'Island') });
    s = cast(s, 'Show and Tell');
    expect(field(s, 'p1')).toContain('Shivan Dragon');
    expect(field(s, 'p2')).toEqual(['Serra Angel']);
    s = start({ p1Hand: ['Thought-Knot Seer'], p2Hand: ['Forest', 'Shock'], p1Board: ['Wastes', ...lands(3, 'Mountain')] });
    s = cast(s, 'Thought-Knot Seer', () => ['Shock']);
    expect(names(s, s.players.p2.exile)).toEqual(['Shock']);
    expect(names(s, s.players.p2.hand)).toEqual(['Forest']);
  });
  it('Relic of Progenitus: the targeted player chooses, then everything goes', () => {
    let s = start({ p1Board: ['Relic of Progenitus', 'Mountain'], p2Graveyard: ['Forest', 'Shock'] });
    const id = boardCard(s, 'p1', 'Relic of Progenitus').id;
    s = activate(s, id, (x) => { expect(x.pending!.player).toBe('p2'); return ['Forest']; }, (a) => !!a.targets?.includes('p2'));
    expect(names(s, s.players.p2.graveyard)).toEqual(['Shock']);
    s = activate(s, id);
    expect(s.players.p2.graveyard).toEqual([]);
    expect(s.players.p1.hand).toHaveLength(1);
  });
  it('Kishla Trawlers: the return is aimed only once a card was exiled', () => {
    const yard = { p1Hand: ['Kishla Trawlers'], p1Board: lands(3, 'Island'), p1Graveyard: ['Grizzly Bears', 'Shock'] };
    let s = cast(start(yard), 'Kishla Trawlers');
    expect(names(s, s.players.p1.hand)).toEqual(['Shock']);
    expect(names(s, s.players.p1.exile)).toEqual(['Grizzly Bears']);
    s = cast(start(yard), 'Kishla Trawlers', (x) => (x.pending!.kind === 'yesNo' ? false : []));
    expect(s.players.p1.hand).toEqual([]);
    expect(s.players.p1.graveyard).toHaveLength(2);
  });
  it('Port Town enters tapped unless a Plains or Island is shown', () => {
    for (const [other, pick, tapped] of [['Island', null, false], ['Island', [], true], ['Swamp', null, true]] as const) {
      let s = start({ p1Hand: ['Port Town', other] });
      s = settle(go(s, 'p1', { type: 'playLand', card: handCard(s, 'p1', 'Port Town') }), () => pick as string[] | null);
      expect(boardCard(s, 'p1', 'Port Town').tapped).toBe(tapped);
      expect(names(s, s.players.p1.hand)).toEqual([other]);
    }
  });
  it("An Offer You Can't Refuse gives the treasures to the other player", () => {
    let s = start({ p1Hand: ["An Offer You Can't Refuse"], p2Hand: ['Lightning Bolt'], p1Board: ['Island'], p2Board: ['Mountain'], active: 'p2' });
    s = announce(s, 'Lightning Bolt', 'p1', 'p2');
    if (s.priority === 'p2') s = go(s, 'p2', { type: 'pass' });
    s = cast(s, "An Offer You Can't Refuse");
    expect(s.players.p1.life).toBe(20);
    expect(field(s, 'p2')).toEqual(['Mountain', 'Treasure Token', 'Treasure Token']);
  });
});

describe('dungeons', () => {
  it('Veteran Dungeoneer enters a dungeon and a second one moves on', () => {
    let s = start({ p1Hand: ['Veteran Dungeoneer', 'Veteran Dungeoneer'], p1Board: lands(8, 'Plains') });
    const mine: Pick = (x) => (x.pending!.kind === 'option' ? 0 : null);
    s = cast(s, 'Veteran Dungeoneer', mine);
    expect(s.players.p1.dungeon).toEqual({ id: 'Lost Mine of Phandelver', room: 0 });
    s = cast(s, 'Veteran Dungeoneer', mine);
    expect(s.players.p1.dungeon!.room).toBe(1);
    expect(s.players.p1.battlefield.filter((x) => x.isToken)).toHaveLength(1);
  });
  it('the initiative enters the Undercity, advances each upkeep and is taken by combat damage', () => {
    let s = start({ p1Hand: ['Aarakocra Sneak'], p1Board: lands(4, 'Island'), p1Library: ['Shock', 'Forest', ...lib], p2Board: ['Serra Angel'] });
    s = cast(s, 'Aarakocra Sneak');
    expect(s.initiative).toBe('p1');
    expect(s.players.p1.dungeon).toEqual({ id: 'Undercity', room: 0 });
    expect(s.players.p1.hand).toHaveLength(1);
    s = until(s, (x) => x.turn === 2 && x.step === 'declareAttackers');
    s = go(s, 'p2', { type: 'declareAttackers', attackers: [boardCard(s, 'p2', 'Serra Angel').id] });
    s = until(s, (x) => x.step === 'main2');
    expect(s.initiative).toBe('p2');
    expect(s.players.p2.dungeon?.id).toBe('Undercity');
    s = until(s, (x) => x.turn === 4 && x.step === 'main1', (x) => (x.pending!.kind === 'option' ? 0 : null));
    expect(s.players.p2.dungeon?.room).toBe(1);
  });
});

describe('counting, conditions and links', () => {
  it('Madcap Experiment counts every card revealed', () => {
    let s = start({ p1Hand: ['Madcap Experiment'], p1Board: lands(4, 'Mountain'), p1Library: ['Shock', 'Forest', 'Sculpting Steel', 'Shock'] });
    s = cast(s, 'Madcap Experiment', () => []);
    expect(field(s, 'p1')).toContain('Sculpting Steel');
    expect(s.players.p1.life).toBe(17);
    expect(names(s, s.players.p1.library)).toHaveLength(3);
  });
  it('Lead the Stampede: any number to hand, the rest to the bottom in order', () => {
    let s = start({ p1Hand: ['Lead the Stampede'], p1Board: lands(3, 'Forest'), p1Library: ['Grizzly Bears', 'Shock', 'Llanowar Elves', 'Forest', 'Island', 'Plains'] });
    s = cast(s, 'Lead the Stampede', (x) => (x.pending!.max === 2 ? ['Llanowar Elves', 'Grizzly Bears'] : null));
    expect(names(s, s.players.p1.hand).sort()).toEqual(['Grizzly Bears', 'Llanowar Elves']);
    expect(names(s, s.players.p1.library)[0]).toBe('Plains');
    expect(s.players.p1.library).toHaveLength(4);
  });
  it('a mana value limit that depends on X is enforced', () => {
    const seen: string[][] = [];
    let s = start({ p1Hand: ["Green Sun's Zenith"], p1Board: lands(3, 'Forest'), p1Library: ['Grizzly Bears', 'Craw Wurm', 'Llanowar Elves', 'Shock'] });
    const id = s.players.p1.hand[0]!;
    const act = getLegalActions(s, 'p1').find((x) => x.type === 'castSpell' && x.card === id && x.x === 2)!;
    s = go(s, 'p1', act);
    while (!s.pending && s.stack.length) s = go(s, s.priority!, { type: 'pass' });
    seen.push(names(s, s.pending!.candidates!.map((c) => c.instanceId)).sort());
    expect(seen[0]).toEqual(['Grizzly Bears', 'Llanowar Elves']);
  });
  it('Young Necromancer exiles two cards or none', () => {
    const run = (yard: string[], yes: boolean): GameState => cast(start({ p1Hand: ['Young Necromancer'], p1Board: lands(5, 'Swamp'), p1Graveyard: yard }), 'Young Necromancer', (x) => (x.pending!.kind === 'yesNo' ? yes : x.pending!.max === 2 ? (yes ? ['Shock', 'Forest'] : []) : null));
    let s = run(['Shock', 'Forest', 'Serra Angel'], true);
    expect(field(s, 'p1')).toContain('Serra Angel');
    expect(s.players.p1.exile).toHaveLength(2);
    s = run(['Shock', 'Forest', 'Serra Angel'], false);
    expect(s.players.p1.graveyard).toHaveLength(3);
    s = run(['Serra Angel'], true);
    expect(names(s, s.players.p1.graveyard)).toEqual(['Serra Angel']);
  });
  it('Kitesail Freebooter gives the card back to the hand when it leaves', () => {
    let s = start({ p1Hand: ['Kitesail Freebooter', 'Murder'], p1Board: lands(5, 'Swamp'), p2Hand: ['Shock', 'Forest', 'Grizzly Bears'] });
    s = cast(s, 'Kitesail Freebooter', () => ['Shock']);
    expect(names(s, s.players.p2.exile)).toEqual(['Shock']);
    s = cast(s, 'Murder', undefined, boardCard(s, 'p1', 'Kitesail Freebooter').id);
    expect(names(s, s.players.p2.hand).sort()).toEqual(['Forest', 'Grizzly Bears', 'Shock']);
    expect(s.players.p2.exile).toEqual([]);
  });
  it("Yahenni's Expertise casts a cheap spell for nothing, with its own targets", () => {
    let s = start({ p1Hand: ["Yahenni's Expertise", 'Lightning Bolt', 'Shivan Dragon'], p1Board: lands(4, 'Swamp'), p2Board: ['Grizzly Bears'] });
    s = cast(s, "Yahenni's Expertise", (x) => {
      const c = x.pending!.candidates;
      if (c?.some((y) => nameOf(x, y.instanceId) === 'Shivan Dragon')) throw new Error('too expensive');
      return c?.some((y) => nameOf(x, y.instanceId) === 'Lightning Bolt') ? ['Lightning Bolt'] : x.pending!.kind === 'option' ? x.pending!.options!.indexOf('Your opponent') : null;
    });
    expect(field(s, 'p2')).toEqual([]);
    expect(names(s, s.players.p1.graveyard).sort()).toEqual(['Lightning Bolt', "Yahenni's Expertise"]);
    expect(s.players.p1.life + s.players.p2.life).toBe(37);
  });
  it('Lorehold-style costs: Kessig Wolfrider exiles three cards from the graveyard', () => {
    const board = { p1Board: ['Kessig Wolfrider', ...lands(3, 'Mountain')] };
    let s = start({ ...board, p1Graveyard: ['Shock', 'Shock', 'Forest', 'Forest'] });
    s = activate(s, boardCard(s, 'p1', 'Kessig Wolfrider').id);
    expect(s.players.p1.exile).toHaveLength(3);
    expect(s.players.p1.graveyard).toHaveLength(1);
    expect(s.players.p1.battlefield.filter((x) => x.isToken)).toHaveLength(1);
    s = start({ ...board, p1Graveyard: ['Shock', 'Forest'] });
    expect(() => activate(s, boardCard(s, 'p1', 'Kessig Wolfrider').id)).toThrow(/cannot activate/);
  });
  it('Moldgraf Scavenger grows with four card types in the graveyard', () => {
    const s = start({ p1Board: ['Moldgraf Scavenger'], p1Graveyard: ['Shock', 'Forest', 'Grizzly Bears'] });
    expect(size(s, s.players.p1.battlefield[0]!)).toBe('0/4');
    const t = start({ p1Board: ['Moldgraf Scavenger'], p1Graveyard: ['Shock', 'Forest', 'Grizzly Bears', 'Mulch'] });
    expect(size(t, t.players.p1.battlefield[0]!)).toBe('3/4');
  });
});

describe('the Computer looks ahead without knowing the future', () => {
  const pass: Parameters<typeof tryAction>[3] = (s, _p, c) => ({ type: 'resolveChoice', choiceId: c.id, ...(c.kind === 'cards' ? { selected: [] } : c.kind === 'yesNo' ? { yes: true } : { option: 0 }) });
  it('its idea of a coin flip is not the real one', () => {
    let wrong = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const s = start({ p1Board: ['Bottle of Suleiman', 'Mountain'] }, seed);
      const a = getLegalActions(s, 'p1').find((x) => x.type === 'activateAbility')!;
      setBudget(100);
      const real = settle(go(s, 'p1', a)).players.p1.life === 20;
      const thought = tryAction(s, 'p1', a, pass, 0)! > evaluate(s, 'p1', true);
      if (real !== thought) wrong++;
    }
    expect(wrong).toBeGreaterThan(8);
    expect(wrong).toBeLessThan(32);
  });
});
