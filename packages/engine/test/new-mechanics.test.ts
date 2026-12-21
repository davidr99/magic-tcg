// Outcomes of the mechanics behind the parsed cards: triggers, casting options, costs, evasion and control.
import { describe, expect, it } from 'vitest';
import {
  applyAction, castBlockReason, effectivePower, effectiveToughness, getLegalActions, getPlayerView, hasKeyword, type Action, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { CARDS_BY_ID } from '@magic-tcg/cards';
import { boardCard, expectRejected, freshGame, handCard, play } from './scenario.js';

const lands = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = lands(20, 'Mountain');
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]?.name ?? CARDS_BY_ID[s.cardOf[id]!]?.name ?? id;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id));
const field = (s: GameState, p: PlayerId): string[] => s.players[p].battlefield.map((x) => nameOf(s, x.id));

/** Resolve everything, answering choices with `pick` (default: yes / first / as many as allowed). */
function settle(s: GameState, pick: (s: GameState) => Partial<Extract<Action, { type: 'resolveChoice' }>> | null = () => null): GameState {
  for (let i = 0; i < 60 && s.phase === 'play'; i++) {
    if (s.pending) {
      const c = s.pending;
      const own = pick(s) ?? (c.kind === 'cards' ? { selected: c.candidates!.slice(0, c.max).map((x) => x.instanceId) } : c.kind === 'yesNo' ? { yes: true } : { option: 0 });
      s = play(s, c.player, { type: 'resolveChoice', choiceId: c.id, ...own }).state;
    } else if (s.stack.length) s = play(s, s.priority!, { type: 'pass' }).state;
    else break;
  }
  return s;
}
type Cast = Extract<Action, { type: 'castSpell' }>;
const castsOf = (s: GameState, p: PlayerId, id: string): Cast[] => getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && a.card === id);
function cast(s: GameState, name: string, how: (a: Cast) => boolean = () => true, pick?: Parameters<typeof settle>[1]): GameState {
  const a = castsOf(s, 'p1', handCard(s, 'p1', name)).find(how);
  if (!a) throw new Error(`no such way to cast ${name}: ${castBlockReason(s, 'p1', handCard(s, 'p1', name))}`);
  return settle(play(s, 'p1', a).state, pick);
}
const abilities = (s: GameState, id: string, p: PlayerId = 'p1') => getLegalActions(s, p).filter((a): a is Extract<Action, { type: 'activateAbility' }> => a.type === 'activateAbility' && a.permanent === id);
/** Pass (declaring nothing) until `done`. */
function until(s: GameState, done: (s: GameState) => boolean): GameState {
  for (let i = 0; i < 80 && !done(s); i++) s = s.pending ? settle(s) : play(s, s.priority!, { type: 'pass' }).state;
  if (!done(s)) throw new Error('never got there');
  return s;
}
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;

describe('triggers', () => {
  it('Soul Warden gains life for each other creature that enters', () => {
    let s = freshGame({ p1Hand: ['Dragon Fodder'], p1Board: ['Soul Warden', 'Mountain', 'Mountain'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Dragon Fodder');
    expect(s.players.p1.life).toBe(22);
  });
  it('Blood Artist sees itself and others die together', () => {
    let s = freshGame({ p1Hand: ['Day of Judgment'], p1Board: ['Blood Artist', 'Grizzly Bears', ...lands(4, 'Plains')], p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Day of Judgment', () => true, (x) => (x.pending?.kind === 'option' ? { option: x.pending.options!.findIndex((o) => /opponent/i.test(o)) } : null));
    expect(s.players.p1.life).toBe(23);
    expect(s.players.p2.life).toBe(17);
  });
  it('Young Wolf comes back once with a counter, Kitchen Finks once with a -1/-1 counter', () => {
    let s = freshGame({ p1Hand: ['Day of Judgment', 'Day of Judgment'], p1Board: ['Young Wolf', 'Kitchen Finks', ...lands(8, 'Plains')], p1Library: lib, p2Library: lib });
    s = cast(s, 'Day of Judgment');
    expect(size(s, boardCard(s, 'p1', 'Young Wolf'))).toBe('2/2');
    expect(size(s, boardCard(s, 'p1', 'Kitchen Finks'))).toBe('2/1');
    expect(s.players.p1.life).toBe(22);
    s = cast(s, 'Day of Judgment');
    expect(field(s, 'p1')).not.toContain('Young Wolf');
    expect(field(s, 'p1')).not.toContain('Kitchen Finks');
  });
  it('Banishing Light gives the card back when it leaves', () => {
    let s = freshGame({ p1Hand: ['Banishing Light'], p1Board: lands(3, 'Plains'), p2Board: ['Grizzly Bears'], p2Hand: ['Naturalize'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Banishing Light');
    expect(field(s, 'p2')).toEqual([]);
    expect(names(s, s.players.p2.exile)).toEqual(['Grizzly Bears']);
    s = structuredClone(s);
    boardCard(s, 'p1', 'Banishing Light').markedDestroyed = true;
    s = settle(play(s, 'p1', { type: 'pass' }).state);
    expect(field(s, 'p2')).toEqual(['Grizzly Bears']);
  });
  it('upkeep triggers happen before the draw', () => {
    let s = freshGame({ p1Board: ['Goblin Boom Keg'], p1Library: lib, p2Library: lib, active: 'p2', turn: 2 });
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'upkeep');
    expect(s.players.p1.hand).toHaveLength(0);
    // The Keg was sacrificed and its next trigger is asking for a target.
    expect(s.pending?.purpose).toBe('triggerTarget');
    s = until(s, (x) => x.step === 'main1');
    expect(field(s, 'p1')).toEqual([]);
    expect(s.players.p1.hand).toHaveLength(1);
  });
  it('evolve only when the newcomer is bigger', () => {
    let s = freshGame({ p1Hand: ['Grizzly Bears', 'Savannah Lions', 'Grizzly Bears'], p1Board: ['Experiment One', ...lands(6, 'Forest'), 'Plains'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Grizzly Bears');
    expect(boardCard(s, 'p1', 'Experiment One').plus1Counters).toBe(1);
    s = cast(s, 'Grizzly Bears');
    expect(boardCard(s, 'p1', 'Experiment One').plus1Counters).toBe(1);
  });
});

describe('ways to cast', () => {
  it('kicker is optional and changes the effect', () => {
    const start = freshGame({ p1Hand: ['Burst Lightning'], p1Board: lands(5, 'Mountain'), p1Library: lib, p2Library: lib });
    const at = (kicked: boolean) => cast(start, 'Burst Lightning', (a) => !!a.kicked === kicked && a.targets?.[0] === 'p2').players.p2.life;
    expect(at(false)).toBe(18);
    expect(at(true)).toBe(16);
    const poor = freshGame({ p1Hand: ['Burst Lightning'], p1Board: lands(4, 'Mountain') });
    expect(castsOf(poor, 'p1', handCard(poor, 'p1', 'Burst Lightning')).some((a) => a.kicked)).toBe(false);
  });
  it('X is limited by mana and used by the effect', () => {
    const s = freshGame({ p1Hand: ['Blaze'], p1Board: lands(5, 'Mountain'), p1Library: lib, p2Library: lib });
    const xs = new Set(castsOf(s, 'p1', handCard(s, 'p1', 'Blaze')).map((a) => a.x));
    expect([...xs]).toEqual([1, 2, 3, 4]);
    expect(cast(s, 'Blaze', (a) => a.x === 4 && a.targets?.[0] === 'p2').players.p2.life).toBe(16);
  });
  it('Hangarback Walker enters with X counters and leaves that many Thopters', () => {
    let s = freshGame({ p1Hand: ['Hangarback Walker', 'Day of Judgment'], p1Board: lands(8, 'Plains'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Hangarback Walker', (a) => a.x === 2);
    expect(size(s, boardCard(s, 'p1', 'Hangarback Walker'))).toBe('2/2');
    s = cast(s, 'Day of Judgment');
    expect(field(s, 'p1').filter((n) => /Thopter/.test(n))).toHaveLength(2);
  });
  it('modal spells offer each mode', () => {
    const s = freshGame({ p1Hand: ['Azorius Charm'], p1Board: ['Plains', 'Island'], p1Library: lib, p2Library: lib });
    const drew = cast(s, 'Azorius Charm', (a) => a.modes?.[0] === 1);
    expect(drew.players.p1.hand).toHaveLength(1);
  });
  it('flashback casts from the graveyard once, then exiles', () => {
    let s = freshGame({ p1Hand: ['Think Twice'], p1Board: lands(5, 'Island'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Think Twice');
    const id = s.players.p1.graveyard[0]!;
    s = settle(play(s, 'p1', castsOf(s, 'p1', id)[0]!).state);
    expect(s.players.p1.hand).toHaveLength(2);
    expect(s.players.p1.exile).toEqual([id]);
  });
  it('buyback returns the spell to hand, evoke sacrifices the creature', () => {
    let s = freshGame({ p1Hand: ['Capsize'], p1Board: lands(6, 'Island'), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Capsize', (a) => !!a.kicked && a.targets?.[0] === s.players.p2.battlefield[0]!.id);
    expect(names(s, s.players.p1.hand)).toEqual(['Capsize']);
    s = freshGame({ p1Hand: ['Mulldrifter'], p1Board: lands(3, 'Island'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Mulldrifter', (a) => !!a.kicked);
    expect(s.players.p1.hand).toHaveLength(2);
    expect(field(s, 'p1')).not.toContain('Mulldrifter');
  });
  it('convoke, affinity and cost reducers lower what is paid', () => {
    let s = freshGame({ p1Hand: ['Stoke the Flames'], p1Board: ['Mountain', 'Mountain', 'Grizzly Bears', 'Grizzly Bears'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Stoke the Flames', (a) => a.targets?.[0] === 'p2');
    expect(s.players.p2.life).toBe(16);
    expect(s.players.p1.battlefield.every((x) => x.tapped)).toBe(true);
    s = freshGame({ p1Hand: ['Frogmite'], p1Board: ['Bonesplitter', 'Bonesplitter', 'Bonesplitter', 'Bonesplitter'] });
    expect(castBlockReason(s, 'p1', handCard(s, 'p1', 'Frogmite'))).toBeNull();
    s = freshGame({ p1Hand: ['Divination'], p1Board: ['Goblin Electromancer', 'Island', 'Island'] });
    expect(castBlockReason(s, 'p1', handCard(s, 'p1', 'Divination'))).toBeNull();
  });
  it('sacrificing as an additional cost asks which, and can be cancelled', () => {
    const s = freshGame({ p1Hand: ['Village Rites'], p1Board: ['Swamp', 'Grizzly Bears', 'Savannah Lions'], p1Library: lib, p2Library: lib });
    const asked = play(s, 'p1', castsOf(s, 'p1', handCard(s, 'p1', 'Village Rites'))[0]!).state;
    expect(asked.pending?.purpose).toBe('payCost');
    const none = play(asked, 'p1', { type: 'resolveChoice', choiceId: asked.pending!.id, selected: [] }).state;
    expect(none.players.p1.hand).toHaveLength(1);
    expect(none.players.p1.battlefield.every((x) => !x.tapped)).toBe(true);
    const lion = boardCard(asked, 'p1', 'Savannah Lions').id;
    const done = settle(play(asked, 'p1', { type: 'resolveChoice', choiceId: asked.pending!.id, selected: [lion] }).state);
    expect(field(done, 'p1')).toEqual(['Swamp', 'Grizzly Bears']);
    expect(done.players.p1.hand).toHaveLength(2);
  });
});

describe('permanents', () => {
  it('Equipment moves and stays behind', () => {
    let s = freshGame({ p1Hand: ['Day of Judgment'], p1Board: ['Bonesplitter', 'Grizzly Bears', ...lands(5, 'Plains')], p1Library: lib, p2Library: lib });
    const eq = boardCard(s, 'p1', 'Bonesplitter').id;
    s = settle(play(s, 'p1', abilities(s, eq)[0]!).state);
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('4/2');
    s = cast(s, 'Day of Judgment');
    expect(field(s, 'p1')).toContain('Bonesplitter');
    expect(boardCard(s, 'p1', 'Bonesplitter').attachedTo).toBeUndefined();
  });
  it('Batterskull arrives on a Germ', () => {
    let s = freshGame({ p1Hand: ['Batterskull'], p1Board: lands(5, 'Plains'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Batterskull');
    const germ = s.players.p1.battlefield.find((x) => x.isToken)!;
    expect(size(s, germ)).toBe('4/4');
    expect(hasKeyword(s, germ, 'lifelink')).toBe(true);
  });
  it('Control Magic takes the creature, and it goes home when the Aura leaves', () => {
    let s = freshGame({ p1Hand: ['Control Magic'], p1Board: lands(4, 'Island'), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Control Magic');
    expect(field(s, 'p1')).toContain('Grizzly Bears');
    s = structuredClone(s);
    boardCard(s, 'p1', 'Control Magic').markedDestroyed = true;
    s = settle(play(s, 'p1', { type: 'pass' }).state);
    expect(field(s, 'p2')).toEqual(['Grizzly Bears']);
  });
  it('Act of Treason borrows until end of turn', () => {
    let s = freshGame({ p1Hand: ['Act of Treason'], p1Board: lands(3, 'Mountain'), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib, p2Tapped: ['Grizzly Bears'] });
    s = cast(s, 'Act of Treason');
    const bear = boardCard(s, 'p1', 'Grizzly Bears');
    expect(bear.tapped).toBe(false);
    expect(hasKeyword(s, bear, 'haste')).toBe(true);
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(field(s, 'p2')).toEqual(['Grizzly Bears']);
  });
  it('regeneration saves a creature once', () => {
    let s = freshGame({ p1Hand: ['Day of Judgment'], p1Board: ['Drudge Skeletons', 'Swamp', ...lands(4, 'Plains')], p1Library: lib, p2Library: lib });
    const sk = boardCard(s, 'p1', 'Drudge Skeletons').id;
    const swampOnly = abilities(s, sk)[0]!;
    s = settle(play(s, 'p1', swampOnly).state);
    expect(boardCard(s, 'p1', 'Drudge Skeletons').regen).toBe(1);
    s = structuredClone(s);
    boardCard(s, 'p1', 'Drudge Skeletons').markedDestroyed = true;
    s = settle(play(s, 'p1', { type: 'pass' }).state);
    expect(boardCard(s, 'p1', 'Drudge Skeletons').tapped).toBe(true);
  });
  it('Treetop Village becomes a creature only for the turn', () => {
    let s = freshGame({ p1Board: ['Treetop Village', 'Forest', 'Forest'], p1Library: lib, p2Library: lib });
    const id = boardCard(s, 'p1', 'Treetop Village').id;
    s = settle(play(s, 'p1', abilities(s, id)[0]!).state);
    const v = getPlayerView(s, 'p1');
    const shown = v.players.p1.battlefield.find((x) => x.id === id)!;
    expect(`${shown.power}/${shown.toughness}`).toBe('3/3');
    expect(v.defs[shown.cardId]?.cardTypes).toContain('creature');
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(s.cardDefs[s.cardOf[id]!]!.cardTypes).toEqual(['land']);
  });
  it('Vehicles need crew with enough power', () => {
    const vehicle = 'Smuggler\'s Copter';
    let s = freshGame({ p1Board: [vehicle], p1Library: lib, p2Library: lib });
    const id = boardCard(s, 'p1', vehicle).id;
    expect(abilities(s, id)).toHaveLength(0);
    s = freshGame({ p1Board: [vehicle, 'Grizzly Bears'], p1Library: lib, p2Library: lib });
    const c = boardCard(s, 'p1', vehicle).id;
    s = settle(play(s, 'p1', abilities(s, c)[0]!).state);
    expect(s.cardDefs[s.cardOf[c]!]!.cardTypes).toContain('creature');
    expect(boardCard(s, 'p1', 'Grizzly Bears').tapped).toBe(true);
  });
  it('triomes and duals with basic types make their mana', () => {
    const s = freshGame({ p1Hand: ['Savannah Lions'], p1Board: ["Savai Triome"] });
    expect(castBlockReason(s, 'p1', handCard(s, 'p1', 'Savannah Lions'))).toBeNull();
  });
});

describe('combat and protection', () => {
  const attack = (board: string[], blockers: string[]) => {
    const s = freshGame({ p1Board: board, p2Board: blockers, p1Library: lib, p2Library: lib });
    s.step = 'declareAttackers';
    return play(s, 'p1', { type: 'declareAttackers', attackers: [s.players.p1.battlefield[0]!.id] }).state;
  };
  it('protection from black stops black blockers and black removal', () => {
    let s = attack(['White Knight'], ['Black Knight', 'Grizzly Bears']);
    s = until(s, (x) => x.step === 'declareBlockers' && x.priority === 'p2');
    const [bk, bear] = s.players.p2.battlefield.map((x) => x.id);
    const wk = s.players.p1.battlefield[0]!.id;
    expectRejected(s, 'p2', { type: 'declareBlockers', blocks: { [bk!]: wk } });
    expect(applyAction(s, 'p2', { type: 'declareBlockers', blocks: { [bear!]: wk } }).ok).toBe(true);
    const t = freshGame({ p1Hand: ['Doom Blade'], p1Board: ['Swamp', 'Swamp'], p2Board: ['White Knight'] });
    expect(castBlockReason(t, 'p1', handCard(t, 'p1', 'Doom Blade'))).toBe('No legal targets');
  });
  it('infect gives poison instead of damage and ten is lethal', () => {
    let s = attack(['Glistener Elf'], []);
    s = until(s, (x) => x.step === 'main2');
    expect(s.players.p2.life).toBe(20);
    expect(s.players.p2.poison).toBe(1);
    s = structuredClone(s);
    s.players.p2.poison = 10;
    s = play(s, 'p1', { type: 'pass' }).state;
    expect(s.phase).toBe('ended');
    expect(s.winner).toBe('p1');
  });
  it('Fog prevents combat damage this turn', () => {
    let s = freshGame({ p1Board: ['Grizzly Bears', 'Forest'], p1Hand: ['Fog'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Fog');
    s = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [boardCard(s, 'p1', 'Grizzly Bears').id] }).state;
    s = until(s, (x) => x.step === 'main2');
    expect(s.players.p2.life).toBe(20);
  });
});

describe('cards and turns', () => {
  it('Reckless Impulse lets the exiled cards be played until the end of the next turn', () => {
    let s = freshGame({ p1Hand: ['Reckless Impulse'], p1Board: lands(3, 'Mountain'), p1Library: ['Mountain', 'Lightning Bolt', ...lib], p2Library: lib });
    s = cast(s, 'Reckless Impulse');
    expect(getLegalActions(s, 'p1').some((a) => a.type === 'playLand')).toBe(true);
    const bolt = s.players.p1.exile.find((id) => nameOf(s, id) === 'Lightning Bolt')!;
    const next = until(s, (x) => x.activePlayer === 'p1' && x.turn > s.turn && x.step === 'main1');
    expect(castsOf(next, 'p1', bolt).length).toBeGreaterThan(0);
    const later = until(next, (x) => x.activePlayer === 'p2');
    expect(later.players.p1.playable).toBeUndefined();
  });
  it('Duress lets you see and pick only what it may take', () => {
    let s = freshGame({ p1Hand: ['Duress'], p1Board: ['Swamp'], p2Hand: ['Grizzly Bears', 'Divination', 'Mountain'], p1Library: lib, p2Library: lib });
    s = play(s, 'p1', castsOf(s, 'p1', handCard(s, 'p1', 'Duress'))[0]!).state;
    while (!s.pending) s = play(s, s.priority!, { type: 'pass' }).state;
    expect(s.pending.player).toBe('p1');
    expect(s.pending.candidates!.map((c) => nameOf(s, c.instanceId))).toEqual(['Divination']);
    s = settle(s);
    expect(names(s, s.players.p2.graveyard)).toEqual(['Divination']);
  });
  it('Time Warp gives another turn', () => {
    let s = freshGame({ p1Hand: ['Time Warp'], p1Board: lands(5, 'Island'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Time Warp', (a) => a.targets?.[0] === 'p1');
    const next = until(s, (x) => x.turn > s.turn);
    expect(next.activePlayer).toBe('p1');
    expect(until(next, (x) => x.turn > next.turn).activePlayer).toBe('p2');
  });
  it('Vampiric Tutor puts the card on top', () => {
    let s = freshGame({ p1Hand: ['Vampiric Tutor'], p1Board: ['Swamp'], p1Library: [...lib, 'Divination'], p2Library: lib });
    s = cast(s, 'Vampiric Tutor', () => true, (x) => ({ selected: x.pending!.candidates!.filter((c) => nameOf(x, c.instanceId) === 'Divination').map((c) => c.instanceId) }));
    expect(nameOf(s, s.players.p1.library[0]!)).toBe('Divination');
    expect(s.players.p1.life).toBe(18);
  });
  it('Exploration allows a second land', () => {
    let s = freshGame({ p1Hand: ['Forest', 'Forest', 'Forest'], p1Board: ['Exploration'] });
    s = play(s, 'p1', { type: 'playLand', card: s.players.p1.hand[0]! }).state;
    s = play(s, 'p1', { type: 'playLand', card: s.players.p1.hand[0]! }).state;
    expectRejected(s, 'p1', { type: 'playLand', card: s.players.p1.hand[0]! });
  });
});
