// Cards with several parts: Sagas, Adventures, split cards, Rooms, double-faced cards, Classes, Cases, levels and the rest.
import { describe, expect, it } from 'vitest';
import {
  activationBlockReason, castBlockReason, effectivePower, effectiveToughness, getLegalActions, getPlayerView, hasKeyword,
  type Action, type CardDef, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { ALL_CARDS } from '@magic-tcg/cards';
import { expectRejected, freshGame, play } from './scenario.js';

const lands = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = lands(25, 'Mountain');
const full = (start: string): string => {
  const c = ALL_CARDS.find((x) => x.name === start) ?? ALL_CARDS.find((x) => x.name.startsWith(`${start} // `));
  if (!c) throw new Error(`no card ${start}`);
  return c.id;
};
const defOn = (s: GameState, id: string): CardDef => s.cardDefs[s.cardOf[id]!]!;
const nameOf = (s: GameState, id: string): string => defOn(s, id).name;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id));
const field = (s: GameState, p: PlayerId): string[] => s.players[p].battlefield.map((x) => nameOf(s, x.id));
const on = (s: GameState, p: PlayerId, name: string): Permanent => {
  const x = s.players[p].battlefield.find((b) => nameOf(s, b.id) === name);
  if (!x) throw new Error(`no ${name}; there is ${field(s, p).join(', ')}`);
  return x;
};
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
type Pick = (s: GameState) => Partial<Extract<Action, { type: 'resolveChoice' }>> | null;

function answer(s: GameState, pick: Pick = () => null): GameState {
  const c = s.pending!;
  const own = pick(s) ?? (c.kind === 'cards' ? { selected: c.candidates!.slice(0, c.max).map((x) => x.instanceId) } : c.kind === 'yesNo' ? { yes: true } : { option: 0 });
  return play(s, c.player, { type: 'resolveChoice', choiceId: c.id, ...own }).state;
}
function settle(s: GameState, pick?: Pick): GameState {
  for (let i = 0; i < 60 && s.phase === 'play'; i++) {
    if (s.pending) s = answer(s, pick);
    else if (s.stack.length) s = play(s, s.priority!, { type: 'pass' }).state;
    else break;
  }
  return s;
}
function until(s: GameState, done: (s: GameState) => boolean, pick?: Pick): GameState {
  for (let i = 0; i < 200 && !done(s); i++) s = s.pending ? answer(s, pick) : play(s, s.priority!, { type: 'pass' }).state;
  if (!done(s)) throw new Error('never got there');
  return s;
}
/** The first main phase of a player's next turn, with everything resolved. */
const nextMain = (s: GameState, p: PlayerId, pick?: Pick): GameState => {
  const turn = s.turn;
  return until(s, (x) => x.turn > turn && x.activePlayer === p && x.step === 'main1' && !x.stack.length && !x.pending, pick);
};
type Cast = Extract<Action, { type: 'castSpell' }>;
const casts = (s: GameState, id: string, face?: number, p: PlayerId = 'p1'): Cast[] =>
  getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && a.card === id && a.face === face);
const faces = (s: GameState, id: string, p: PlayerId = 'p1'): number[] =>
  [...new Set(getLegalActions(s, p).flatMap((a) => ((a.type === 'castSpell' || a.type === 'playLand') && a.card === id ? [a.face ?? 0] : [])))].sort();
function cast(s: GameState, id: string, face?: number, how: (a: Cast) => boolean = () => true, pick?: Pick): GameState {
  const a = casts(s, id, face).find(how);
  if (!a) throw new Error(`cannot cast face ${face}: ${castBlockReason(s, 'p1', id)}`);
  return settle(play(s, 'p1', a).state, pick);
}
type Use = Extract<Action, { type: 'activateAbility' }>;
const uses = (s: GameState, id: string, p: PlayerId = 'p1'): Use[] => getLegalActions(s, p).filter((a): a is Use => a.type === 'activateAbility' && a.permanent === id);
function use(s: GameState, id: string, name: RegExp, how: (a: Use) => boolean = () => true, pick?: Pick): GameState {
  const a = uses(s, id).find((x) => name.test(defOn(s, id).activated![x.ability]!.name ?? '') && how(x));
  if (!a) throw new Error(`no ability ${name}: ${defOn(s, id).activated?.map((x, i) => `${x.name}: ${activationBlockReason(s, 'p1', id, i)}`).join('; ')}`);
  return settle(play(s, 'p1', a).state, pick);
}

describe('Sagas', () => {
  it('reads a chapter on entering and one each turn, then is sacrificed after the last', () => {
    let s = freshGame({ p1Hand: ['History of Benalia'], p1Board: lands(3, 'Plains'), p1Library: lib, p2Library: lib });
    s = cast(s, s.players.p1.hand[0]!);
    const saga = on(s, 'p1', 'History of Benalia');
    expect(saga.counters?.lore).toBe(1);
    expect(field(s, 'p1').filter((n) => n === 'Knight Token')).toHaveLength(1);
    s = nextMain(s, 'p1');
    expect(on(s, 'p1', 'History of Benalia').counters?.lore).toBe(2);
    expect(field(s, 'p1').filter((n) => n === 'Knight Token')).toHaveLength(2);
    expect(size(s, on(s, 'p1', 'Knight Token'))).toBe('2/2');
    s = nextMain(s, 'p1');
    expect(size(s, on(s, 'p1', 'Knight Token'))).toBe('4/3');
    expect(field(s, 'p1')).not.toContain('History of Benalia');
    expect(names(s, s.players.p1.graveyard)).toEqual(['History of Benalia']);
  });
  it('stays until its last chapter has resolved', () => {
    // The instant gives its owner something to do, so play stops while the chapter is on the stack.
    let s = freshGame({ p1Hand: ['Lightning Bolt'], p1Board: ['History of Benalia', 'Mountain'], p1Library: lib, p2Library: lib });
    s = structuredClone(s);
    on(s, 'p1', 'History of Benalia').counters = { lore: 2 };
    const turn = s.turn;
    s = until(s, (x) => x.turn > turn && x.stack.length > 0);
    expect(on(s, 'p1', 'History of Benalia').counters?.lore).toBe(3);
    s = settle(s);
    expect(field(s, 'p1')).not.toContain('History of Benalia');
  });
  it('chapters use targets, and a Saga can come back as its other side', () => {
    let s = freshGame({ p1Hand: ['Binding the Old Gods', full('The Modern Age')], p1Board: ['Forest', 'Forest', 'Swamp', 'Swamp', 'Island', 'Island'], p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    const [gods, age] = s.players.p1.hand;
    s = cast(s, gods!);
    expect(field(s, 'p2')).toEqual([]);
    s = cast(s, age!);
    s = nextMain(s, 'p1');
    s = nextMain(s, 'p1');
    expect(field(s, 'p1')).toContain('Vector Glider');
    const glider = on(s, 'p1', 'Vector Glider');
    expect(size(s, glider)).toBe('2/3');
    expect(hasKeyword(s, glider, 'flying')).toBe(true);
    expect(glider.counters?.lore ?? 0).toBe(0);
    expect(glider.summoningSick).toBe(true);
  });
});

describe('Adventures', () => {
  it('goes on an adventure, then the creature is cast from exile', () => {
    let s = freshGame({ p1Hand: ['Murderous Rider'], p1Board: lands(6, 'Swamp'), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    const rider = s.players.p1.hand[0]!;
    expect(faces(s, rider)).toEqual([0, 1]);
    s = cast(s, rider, 1);
    expect(field(s, 'p2')).toEqual([]);
    expect(s.players.p1.life).toBe(18);
    expect(s.players.p1.exile).toEqual([rider]);
    expect(nameOf(s, rider)).toBe('Murderous Rider');
    // Only the creature may be cast from there.
    expect(faces(s, rider)).toEqual([0]);
    s = cast(s, rider);
    expect(size(s, on(s, 'p1', 'Murderous Rider'))).toBe('2/3');
    expect(s.players.p1.exile).toEqual([]);
  });
  it('a countered adventure goes to the graveyard and cannot be cast from there', () => {
    let s = freshGame({ p1Hand: ['Murderous Rider'], p1Board: lands(6, 'Swamp'), p2Hand: ['Counterspell'], p2Board: ['Grizzly Bears', 'Island', 'Island'], p1Library: lib, p2Library: lib });
    const rider = s.players.p1.hand[0]!;
    s = play(s, 'p1', casts(s, rider, 1)[0]!).state;
    expect(s.stack[0]!.controller).toBe('p1');
    s = settle(play(s, 'p2', getLegalActions(s, 'p2').find((a) => a.type === 'castSpell')!).state);
    expect(field(s, 'p2')).toContain('Grizzly Bears');
    expect(s.players.p1.graveyard).toEqual([rider]);
    expect(faces(s, rider)).toEqual([]);
  });
  it('a land with an Adventure is played from exile as the land drop', () => {
    let s = freshGame({ p1Hand: ['Midgar, City of Mako', 'Mountain'], p1Board: lands(3, 'Swamp'), p1Library: lib, p2Library: lib });
    const [id, other] = s.players.p1.hand;
    s = cast(s, id!, 1, undefined, () => ({ yes: false }));
    expect(s.players.p1.exile).toEqual([id]);
    expect(faces(s, id!)).toEqual([0]);
    s = play(s, 'p1', { type: 'playLand', card: id! }).state;
    expect(on(s, 'p1', 'Midgar, City of Mako').tapped).toBe(true);
    expectRejected(s, 'p1', { type: 'playLand', card: other! });
  });
  it('an Omen is shuffled away instead', () => {
    let s = freshGame({ p1Hand: [full('Twinmaw Stormbrood')], p1Board: lands(2, 'Mountain'), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    const id = s.players.p1.hand[0]!;
    s = cast(s, id, 1);
    expect(field(s, 'p2')).toEqual([]);
    expect(s.players.p1.library).toContain(id);
    expect(s.players.p1.library).toHaveLength(26);
  });
  it('an Adventure keeps its own timing: the instant half works on the other turn', () => {
    const s = freshGame({ p1Hand: ['Murderous Rider'], p1Board: lands(6, 'Swamp'), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib, active: 'p2' });
    const t = play(s, 'p2', { type: 'pass' }).state;
    expect(faces(t, t.players.p1.hand[0]!)).toEqual([1]);
    expectRejected(t, 'p1', { type: 'castSpell', card: t.players.p1.hand[0]! });
  });
});

describe('split cards', () => {
  it('casts one half, the other half, or both with fuse', () => {
    const start = freshGame({ p1Hand: [full('Wear')], p1Board: ['Mountain', 'Mountain', 'Plains'], p2Board: ['Glorious Anthem', 'Sol Ring'], p1Library: lib, p2Library: lib });
    const id = start.players.p1.hand[0]!;
    expect(faces(start, id)).toEqual([1, 2, 3]);
    expect(field(cast(start, id, 1), 'p2')).toEqual(['Glorious Anthem']);
    expect(field(cast(start, id, 2), 'p2')).toEqual(['Sol Ring']);
    const both = cast(start, id, 3);
    expect(field(both, 'p2')).toEqual([]);
    expect(both.players.p1.graveyard).toEqual([id]);
    expectRejected(start, 'p1', { type: 'castSpell', card: id });
  });
  it('aftermath is cast from the graveyard only and exiled afterwards', () => {
    let s = freshGame({ p1Hand: [full('Cut')], p1Board: lands(6, 'Swamp').concat(lands(4, 'Mountain')), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    const id = s.players.p1.hand[0]!;
    expect(faces(s, id)).toEqual([1]);
    s = cast(s, id, 1);
    expect(field(s, 'p2')).toEqual([]);
    expect(faces(s, id)).toEqual([2]);
    s = cast(s, id, 2, (a) => a.x === 3);
    expect(s.players.p2.life).toBe(17);
    expect(s.players.p1.exile).toEqual([id]);
  });
  it('a Room opens the door that was cast, and the other for its cost', () => {
    let s = freshGame({ p1Hand: [full('Glassworks')], p1Board: lands(8, 'Mountain'), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    const id = s.players.p1.hand[0]!;
    s = cast(s, id, 1);
    expect(field(s, 'p2')).toEqual([]);
    expect(nameOf(s, id)).toBe('Glassworks');
    expect(defOn(s, id).manaValue).toBe(3);
    s = use(s, id, /Unlock Shattered Yard/);
    expect(nameOf(s, id)).toBe('Glassworks // Shattered Yard');
    expect(defOn(s, id).manaValue).toBe(8);
    expect(uses(s, id)).toEqual([]);
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(s.players.p2.life).toBe(19);
  });
});

describe('modal double-faced cards', () => {
  it('is cast as the spell or played as the land, using the land play', () => {
    let s = freshGame({ p1Hand: [full('Kabira Takedown'), full('Kabira Takedown')], p1Board: ['Plains', 'Plains', 'Savannah Lions'], p2Board: ['Savannah Lions'], p1Library: lib, p2Library: lib });
    const [a, b] = s.players.p1.hand;
    expect(faces(s, a!)).toEqual([0, 1]);
    s = settle(play(s, 'p1', { type: 'playLand', card: a!, face: 1 }).state);
    expect(on(s, 'p1', 'Kabira Plateau').tapped).toBe(true);
    expectRejected(s, 'p1', { type: 'playLand', card: b!, face: 1 });
    s = cast(s, b!, undefined, (x) => s.players.p2.battlefield.some((p) => p.id === x.targets?.[0]));
    expect(field(s, 'p2')).toEqual([]);
    expect(names(s, s.players.p1.graveyard)).toEqual([ALL_CARDS.find((c) => c.id === full('Kabira Takedown'))!.name]);
  });
  it('asks for life to enter untapped', () => {
    const s = freshGame({ p1Hand: [full('Boggart Trawler')], p1Library: lib, p2Library: lib });
    const start = play(s, 'p1', { type: 'playLand', card: s.players.p1.hand[0]!, face: 1 }).state;
    const paid = settle(start, () => ({ yes: true }));
    expect([paid.players.p1.life, on(paid, 'p1', 'Boggart Bog').tapped]).toEqual([17, false]);
    const not = settle(start, () => ({ yes: false }));
    expect([not.players.p1.life, on(not, 'p1', 'Boggart Bog').tapped]).toEqual([20, true]);
  });
  it('a two-land card is played as either side', () => {
    const s = freshGame({ p1Hand: [full('Clearwater Pathway')], p1Library: lib, p2Library: lib });
    const id = s.players.p1.hand[0]!;
    expect(field(play(s, 'p1', { type: 'playLand', card: id }).state, 'p1')).toEqual(['Clearwater Pathway']);
    expect(field(play(s, 'p1', { type: 'playLand', card: id, face: 1 }).state, 'p1')).toEqual(['Murkwater Pathway']);
  });
});

describe('transforming', () => {
  it('turns over after a turn without spells, and back after two in one turn', () => {
    let s = freshGame({ p1Board: [full('Reckless Waif'), 'Mountain', 'Mountain'], p1Hand: ['Lightning Bolt', 'Lightning Bolt'], p1Library: lib, p2Library: lib, turn: 3 });
    const id = on(s, 'p1', 'Reckless Waif').id;
    s = nextMain(s, 'p2');
    expect(nameOf(s, id)).toBe('Merciless Predator');
    expect(size(s, on(s, 'p1', 'Merciless Predator'))).toBe('3/2');
    expect(defOn(s, id).manaValue).toBe(1);
    s = nextMain(s, 'p1');
    expect(nameOf(s, id)).toBe('Merciless Predator');
    for (const bolt of s.players.p1.hand.filter((x) => nameOf(s, x) === 'Lightning Bolt')) s = cast(s, bolt, undefined, (a) => a.targets?.[0] === 'p2');
    s = nextMain(s, 'p2');
    expect(nameOf(s, id)).toBe('Reckless Waif');
  });
  it('is its front side again in every other zone', () => {
    let s = freshGame({ p1Board: [full('Reckless Waif')], p1Library: lib, p2Library: lib, turn: 3 });
    const id = s.players.p1.battlefield[0]!.id;
    s = structuredClone(nextMain(s, 'p2'));
    s.players.p1.battlefield[0]!.markedDestroyed = true;
    s = settle(play(s, 'p2', { type: 'pass' }).state);
    expect(names(s, s.players.p1.graveyard)).toContain('Reckless Waif // Merciless Predator'.split(' // ')[0]);
    expect(s.cardOf[id]).toBe(full('Reckless Waif'));
  });
  it('day and night: daybound permanents follow, and new ones enter to match', () => {
    let s = freshGame({ p1Hand: [full('Lambholt Raconteur'), full('Lambholt Raconteur')], p1Board: lands(4, 'Mountain'), p1Library: lib, p2Library: lib, turn: 3 });
    const [a, b] = s.players.p1.hand;
    expect(s.day).toBeUndefined();
    s = cast(s, a!);
    expect(s.day).toBe('day');
    s = nextMain(s, 'p2');
    expect(s.day).toBe('day');
    // Nobody casts anything on that turn, so the next one is night.
    s = nextMain(s, 'p1');
    expect(s.day).toBe('night');
    expect(getPlayerView(s, 'p2').day).toBe('night');
    expect(nameOf(s, a!)).toBe('Lambholt Ravager');
    s = cast(s, b!);
    expect(nameOf(s, b!)).toBe('Lambholt Ravager');
  });
  it('disturb casts the other side from the graveyard and exiles it afterwards', () => {
    let s = freshGame({ p1Graveyard: [full('Mourning Patrol')], p1Board: lands(4, 'Plains'), p1Library: lib, p2Library: lib });
    const id = s.players.p1.graveyard[0]!;
    expect(faces(s, id)).toEqual([1]);
    s = cast(s, id, 1);
    expect(nameOf(s, id)).toBe('Morning Apparition');
    expect(hasKeyword(s, on(s, 'p1', 'Morning Apparition'), 'flying')).toBe(true);
    s = structuredClone(s);
    on(s, 'p1', 'Morning Apparition').markedDestroyed = true;
    s = settle(play(s, 'p1', { type: 'pass' }).state);
    expect(s.players.p1.exile).toEqual([id]);
    expect(s.players.p1.graveyard).not.toContain(id);
  });
  it('an Aura cast with disturb attaches, and is exiled when its target is gone', () => {
    const start = freshGame({ p1Graveyard: [full('Lantern Bearer')], p1Board: ['Grizzly Bears', ...lands(3, 'Island')], p2Hand: ['Lightning Bolt'], p2Board: ['Mountain'], p1Library: lib, p2Library: lib });
    const id = start.players.p1.graveyard[0]!;
    const bears = on(start, 'p1', 'Grizzly Bears').id;
    const s = cast(start, id, 1, (a) => a.targets?.[0] === bears);
    expect(size(s, on(s, 'p1', 'Grizzly Bears'))).toBe('3/3');
    let t = play(start, 'p1', casts(start, id, 1).find((a) => a.targets?.[0] === bears)!).state;
    t = settle(play(t, 'p2', getLegalActions(t, 'p2').find((a) => a.type === 'castSpell' && a.targets?.[0] === bears)!).state);
    expect(field(t, 'p1')).not.toContain('Grizzly Bears');
    expect(t.players.p1.exile).toEqual([id]);
  });
  it('craft exiles itself and the material, then returns as the other side', () => {
    let s = freshGame({ p1Board: [full('Clay-Fired Bricks'), 'Sol Ring', 'Grizzly Bears', ...lands(8, 'Plains')], p1Library: lib, p2Library: lib });
    const id = s.players.p1.battlefield[0]!.id, ring = on(s, 'p1', 'Sol Ring').id;
    s = use(s, id, /Craft/);
    expect(nameOf(s, id)).toBe('Cosmium Kiln');
    expect(s.players.p1.exile).toEqual([ring]);
    expect(field(s, 'p1').filter((n) => n === 'Gnome Token')).toHaveLength(2);
    expect(size(s, on(s, 'p1', 'Grizzly Bears'))).toBe('3/3');
  });
  it('counts its own counters before turning over', () => {
    let s = freshGame({ p1Board: [full("Ludevic's Test Subject"), ...lands(10, 'Island')], p1Library: lib, p2Library: lib });
    const id = s.players.p1.battlefield[0]!.id;
    for (let i = 1; i <= 5; i++) {
      s = use(s, id, /hatchling/);
      expect(nameOf(s, id)).toBe(i < 5 ? "Ludevic's Test Subject" : "Ludevic's Abomination");
    }
    expect(size(s, s.players.p1.battlefield[0]!)).toBe('13/13');
    expect(s.players.p1.battlefield[0]!.counters?.hatchling ?? 0).toBe(0);
  });
  it('a flip card flips and stays that way', () => {
    let s = structuredClone(freshGame({ p1Board: [full('Budoka Pupil')], p1Library: lib, p2Library: lib }));
    const id = s.players.p1.battlefield[0]!.id;
    s.players.p1.battlefield[0]!.counters = { ki: 2 };
    s = nextMain(s, 'p2');
    expect(nameOf(s, id)).toBe('Ichiga, Who Topples Oaks');
    expect(size(s, s.players.p1.battlefield[0]!)).toBe('4/3');
    s = nextMain(s, 'p1');
    s = use(s, id, /\+2\/\+2/, (a) => a.targets?.[0] === id);
    expect(size(s, s.players.p1.battlefield[0]!)).toBe('6/5');
    expect(s.players.p1.battlefield[0]!.counters?.ki).toBe(1);
  });
});

describe('attacking in numbers', () => {
  it('counts attackers as they are declared, so losing one afterwards does not matter', () => {
    const start = freshGame({ p1Board: [full("Legion's Landing"), 'Grizzly Bears', 'Grizzly Bears', 'Grizzly Bears'], p2Hand: ['Lightning Bolt'], p2Board: ['Mountain'], p1Library: lib, p2Library: lib });
    const id = start.players.p1.battlefield[0]!.id;
    const bears = start.players.p1.battlefield.slice(1).map((x) => x.id);
    const at = until(start, (x) => x.step === 'declareAttackers');
    let two = play(at, 'p1', { type: 'declareAttackers', attackers: bears.slice(0, 2) }).state;
    two = until(two, (x) => x.step === 'main2');
    expect(nameOf(two, id)).toBe("Legion's Landing");
    let s = play(at, 'p1', { type: 'declareAttackers', attackers: bears }).state;
    if (s.priority === 'p1') s = play(s, 'p1', { type: 'pass' }).state;
    expect(s.stack).toHaveLength(1);
    s = settle(play(s, 'p2', getLegalActions(s, 'p2').find((a) => a.type === 'castSpell' && a.targets?.[0] === bears[0])!).state);
    expect(field(s, 'p1').filter((n) => n === 'Grizzly Bears')).toHaveLength(2);
    expect(nameOf(s, id)).toBe('Adanto, the First Fort');
  });
});

describe('growing cards', () => {
  it('a Class gains its levels in order', () => {
    let s = freshGame({ p1Hand: ['Wizard Class'], p1Board: ['Grizzly Bears', ...lands(9, 'Island')], p1Library: lib, p2Library: lib });
    const id = s.players.p1.hand[0]!;
    s = cast(s, id);
    s = use(s, id, /Level 2/);
    expect(s.players.p1.hand).toHaveLength(2);
    expect(on(s, 'p1', 'Wizard Class').marks?.classLevel).toBe(2);
    expect(defOn(s, id).activated!.map((a) => a.name)).toEqual(['Level 3']);
    s = use(s, id, /Level 3/);
    s = nextMain(s, 'p1');
    expect(size(s, on(s, 'p1', 'Grizzly Bears'))).toBe('3/3');
    expect(uses(s, id)).toEqual([]);
  });
  it('a Case is solved at the end step and only then has its last ability', () => {
    let s = freshGame({ p1Hand: ['Case of the Crimson Pulse'], p1Board: lands(3, 'Mountain'), p1Library: lib, p2Library: lib });
    s = cast(s, s.players.p1.hand[0]!);
    expect(s.players.p1.hand).toHaveLength(2);
    s = nextMain(s, 'p2');
    expect(on(s, 'p1', 'Case of the Crimson Pulse').marks?.solved).toBeUndefined();
    s = structuredClone(s);
    s.players.p1.hand = [];
    s = nextMain(s, 'p1');
    s = structuredClone(s);
    s.players.p1.hand = [];
    s = nextMain(s, 'p2');
    expect(on(s, 'p1', 'Case of the Crimson Pulse').marks?.solved).toBe(1);
    s = nextMain(s, 'p1');
    // Discarded nothing, drew two, then the normal draw.
    expect(s.players.p1.hand).toHaveLength(3);
  });
  it('a leveler changes with its level counters', () => {
    let s = freshGame({ p1Board: ['Student of Warfare', ...lands(7, 'Plains')], p1Library: lib, p2Library: lib });
    const id = s.players.p1.battlefield[0]!.id;
    const me = (): Permanent => s.players.p1.battlefield[0]!;
    s = use(s, id, /Level up/);
    expect(size(s, me())).toBe('1/1');
    s = use(s, id, /Level up/);
    expect([size(s, me()), hasKeyword(s, me(), 'firstStrike')]).toEqual(['3/3', true]);
    for (let i = 0; i < 5; i++) s = use(s, id, /Level up/);
    expect([size(s, me()), hasKeyword(s, me(), 'doubleStrike'), me().counters?.level]).toEqual(['4/4', true, 7]);
  });
  it('a prototype is smaller, cheaper and coloured while it is on the battlefield', () => {
    let s = freshGame({ p1Hand: ['Combat Thresher'], p1Board: lands(3, 'Plains'), p1Library: lib, p2Library: lib });
    const id = s.players.p1.hand[0]!;
    expect(faces(s, id)).toEqual([1]);
    s = cast(s, id, 1);
    expect(size(s, on(s, 'p1', 'Combat Thresher'))).toBe('1/1');
    expect([defOn(s, id).colors, defOn(s, id).manaValue]).toEqual([['W'], 3]);
    expect(s.players.p1.hand).toHaveLength(1);
  });
  it('a prepared creature casts a copy of its spell once', () => {
    let s = freshGame({ p1Hand: [full('Infirmary Healer')], p1Board: lands(6, 'Forest'), p1Library: lib, p2Library: lib });
    const id = s.players.p1.hand[0]!;
    expect(faces(s, id)).toEqual([0]);
    s = cast(s, id);
    expect(on(s, 'p1', nameOf(s, id)).marks?.prepared).toBe(1);
    expect(faces(s, id)).toEqual([1]);
    s = cast(s, id, 1, (a) => a.x === 3 && a.targets?.[0] === 'p1');
    expect(s.players.p1.life).toBe(23);
    expect(on(s, 'p1', nameOf(s, id)).marks?.prepared).toBeFalsy();
    expect(faces(s, id)).toEqual([]);
    expect([s.players.p1.graveyard, s.players.p1.exile]).toEqual([[], []]);
  });
});

describe('every card with several parts', () => {
  it('has consistent, complete parts and offers at least one way to play', () => {
    const wrong: string[] = [];
    const several = ALL_CARDS.filter((c) => c.faces);
    expect(several.length).toBeGreaterThan(250);
    for (const c of several) {
      c.faces!.forEach((f, i) => {
        if (f.id !== `${c.id}#${i + 1}` || f.faceOf !== c.id) wrong.push(`${c.name}: ids`);
        if (f.faces) wrong.push(`${c.name}: nested parts`);
        if (f.cardTypes.includes('creature') && (f.power === undefined || f.toughness === undefined)) wrong.push(`${c.name}: no size`);
        // A back side that is only turned over to has the mana value of the front.
        if (c.transforms && !f.manaCost && f.manaValue !== c.manaValue) wrong.push(`${c.name}: mana value ${f.manaValue}, front ${c.manaValue}`);
        if (/planeswalker|battle/i.test(f.typeLine)) wrong.push(`${c.name}: ${f.typeLine}`);
      });
    }
    expect(wrong).toEqual([]);
    expect(ALL_CARDS.some((c) => c.id.includes('#'))).toBe(false);
  });
});
