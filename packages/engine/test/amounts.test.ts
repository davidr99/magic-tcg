// Outcomes of dynamic amounts, counters, tokens with abilities, activation costs and choosing several modes.
import { defOf } from '../src/core.js';
import { describe, expect, it } from 'vitest';
import {
  castBlockReason, effectivePower, effectiveToughness, getLegalActions, hasKeyword, keywordsOf, type Action, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { boardCard, freshGame, handCard, play } from './scenario.js';

const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = many(20, 'Mountain');
const base = { p1Library: lib, p2Library: lib };
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]?.name ?? id;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id));
const field = (s: GameState, p: PlayerId): Permanent[] => s.players[p].battlefield;
const byName = (s: GameState, p: PlayerId, name: string): Permanent[] => field(s, p).filter((x) => nameOf(s, x.id) === name);
const tokens = (s: GameState, p: PlayerId = 'p1'): Permanent[] => field(s, p).filter((x) => x.isToken);
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;

type Answer = Partial<Extract<Action, { type: 'resolveChoice' }>>;
type Pick = (s: GameState) => Answer | null;
/** Resolve everything, answering choices with `pick` (default: yes / first / as many as allowed). */
function settle(s: GameState, pick: Pick = () => null): GameState {
  for (let i = 0; i < 80 && s.phase === 'play'; i++) {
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
type Use = Extract<Action, { type: 'activateAbility' }>;
const castsOf = (s: GameState, name: string): Cast[] => { const id = handCard(s, 'p1', name); return getLegalActions(s, 'p1').filter((a): a is Cast => a.type === 'castSpell' && a.card === id); };
function cast(s: GameState, name: string, how: (a: Cast) => boolean = () => true, pick?: Pick): GameState {
  const a = castsOf(s, name).find(how);
  if (!a) throw new Error(`no such way to cast ${name}: ${castBlockReason(s, 'p1', handCard(s, 'p1', name))}`);
  return settle(play(s, 'p1', a).state, pick);
}
const usesOf = (s: GameState, id: string, p: PlayerId = 'p1'): Use[] => getLegalActions(s, p).filter((a): a is Use => a.type === 'activateAbility' && a.permanent === id);
function use(s: GameState, id: string, how: (a: Use) => boolean = () => true, pick?: Pick): GameState {
  const a = usesOf(s, id).find(how);
  if (!a) throw new Error(`cannot use ${nameOf(s, id)}`);
  return settle(play(s, 'p1', a).state, pick);
}
function until(s: GameState, done: (s: GameState) => boolean, pick?: Pick): GameState {
  for (let i = 0; i < 80 && !done(s); i++) s = s.pending ? settle(s, pick) : play(s, s.priority!, { type: 'pass' }).state;
  if (!done(s)) throw new Error('never got there');
  return s;
}
/** A copy that may be changed by hand. */
const edit = (s: GameState, fn: (s: GameState) => void): GameState => { const c = structuredClone(s); fn(c); return c; };
const targets = (...ids: string[]) => (a: { targets?: string[] }): boolean => JSON.stringify(a.targets) === JSON.stringify(ids);
const only = (...wanted: string[]): Pick => (s) => (s.pending?.kind === 'cards' ? { selected: s.pending.candidates!.filter((c) => wanted.includes(nameOf(s, c.instanceId))).map((c) => c.instanceId) } : null);

describe('amounts read from the game', () => {
  it('greatest mana value, twice a number and half a life total', () => {
    let s = freshGame({ ...base, p1Hand: ['Rush of Knowledge', 'Infernal Contract'], p1Board: ['Air Elemental', 'Grizzly Bears', ...many(5, 'Island'), ...many(3, 'Swamp')], p1Life: 15 });
    s = cast(s, 'Rush of Knowledge');
    expect(s.players.p1.hand).toHaveLength(1 + 5);
    s = cast(s, 'Infernal Contract');
    expect(s.players.p1.life).toBe(7);
  });
  it('domain counts basic land types, not lands', () => {
    let s = freshGame({ ...base, p1Hand: ['Wandering Stream'], p1Board: ['Forest', 'Forest', 'Island', 'Plains'] });
    s = cast(s, 'Wandering Stream');
    expect(s.players.p1.life).toBe(26);
  });
  it('devotion counts mana symbols of permanents', () => {
    const s = cast(freshGame({ ...base, p1Hand: ["Nylea's Disciple"], p1Board: ['Llanowar Elves', ...many(4, 'Forest')] }), "Nylea's Disciple");
    expect(s.players.p1.life).toBe(20 + 3);
  });
  it('a sacrificed creature is measured as it last was', () => {
    let s = freshGame({ ...base, p1Board: ['Altar of Dementia', 'Grizzly Bears'] });
    s = edit(s, (x) => { boardCard(x, 'p1', 'Grizzly Bears').plus1Counters = 3; });
    s = use(s, boardCard(s, 'p1', 'Altar of Dementia').id, (a) => a.targets![0] === 'p2', only('Grizzly Bears'));
    expect(s.players.p2.graveyard).toHaveLength(5);
  });
  it('"this way" counts what really happened', () => {
    const s = cast(freshGame({ ...base, p1Hand: ['Whiptongue Hydra'], p1Board: many(6, 'Forest'), p2Board: ['Air Elemental', 'Air Elemental', 'Grizzly Bears'] }), 'Whiptongue Hydra');
    expect(byName(s, 'p2', 'Air Elemental')).toHaveLength(0);
    expect(size(s, boardCard(s, 'p1', 'Whiptongue Hydra'))).toBe('6/6');
  });
  it('life gained this turn is remembered, and forgotten next turn', () => {
    let s = freshGame({ ...base, p1Hand: ["Angel's Mercy"], p1Board: ['Griffin Aerie', ...many(4, 'Plains')] });
    s = cast(s, "Angel's Mercy");
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    expect(tokens(s)).toHaveLength(1);
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'main1');
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    expect(tokens(s)).toHaveLength(1);
  });
  it('a bonus that lasts while there are enough card types in the graveyard', () => {
    const gy = ['Lightning Bolt', 'Grizzly Bears', 'Mountain'];
    const s = freshGame({ ...base, p1Board: ['Gnarlwood Dryad'], p1Graveyard: gy });
    expect(size(s, boardCard(s, 'p1', 'Gnarlwood Dryad'))).toBe('1/1');
    const t = freshGame({ ...base, p1Board: ['Gnarlwood Dryad'], p1Graveyard: [...gy, 'Day of Judgment'] });
    expect(size(t, boardCard(t, 'p1', 'Gnarlwood Dryad'))).toBe('3/3');
  });
  it('X/X tokens', () => {
    const s = cast(freshGame({ ...base, p1Hand: ['Slime Molding'], p1Board: many(5, 'Forest') }), 'Slime Molding', (a) => a.x === 4);
    expect(tokens(s).map((x) => size(s, x))).toEqual(['4/4']);
  });
  it('a card may count others with its own name', () => {
    const s = cast(freshGame({ ...base, p1Hand: ['Kindle'], p1Board: many(2, 'Mountain'), p1Graveyard: ['Kindle'], p2Graveyard: ['Kindle'] }), 'Kindle', targets('p2'));
    expect(s.players.p2.life).toBe(16);
  });
  it('gods are creatures only with enough devotion', () => {
    let s = freshGame({ ...base, p1Hand: ['Ball Lightning'], p1Board: ['Purphoros, God of the Forge', 'Ball Lightning', ...many(3, 'Mountain')] });
    s = settle(edit(s, () => undefined));
    s = cast(s, 'Ball Lightning');
    // One red symbol from the god and six from two Ball Lightnings.
    expect(defOf(s, byName(s, 'p1', 'Purphoros, God of the Forge')[0]!.id).cardTypes).toContain('creature');
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    const god = byName(s, 'p1', 'Purphoros, God of the Forge')[0]!;
    expect(byName(s, 'p1', 'Ball Lightning')).toHaveLength(0);
    expect(defOf(s, god.id).cardTypes).not.toContain('creature');
  });
});

describe('counters', () => {
  it('proliferate adds one more of each kind to what was chosen, and to poisoned players', () => {
    let s = freshGame({ ...base, p1Hand: ['Contentious Plan'], p1Board: ['Grizzly Bears', 'Llanowar Elves', 'Island', 'Island'], p2Board: ['Air Elemental'] });
    s = edit(s, (x) => {
      boardCard(x, 'p1', 'Grizzly Bears').plus1Counters = 2;
      boardCard(x, 'p1', 'Grizzly Bears').counters = { charge: 1 };
      boardCard(x, 'p2', 'Air Elemental').plus1Counters = 1;
      x.players.p2.poison = 3;
    });
    s = cast(s, 'Contentious Plan', undefined, only('Grizzly Bears'));
    expect(boardCard(s, 'p1', 'Grizzly Bears')).toMatchObject({ plus1Counters: 3, counters: { charge: 2 } });
    expect(boardCard(s, 'p1', 'Llanowar Elves').plus1Counters).toBe(0);
    expect(boardCard(s, 'p2', 'Air Elemental').plus1Counters).toBe(1);
    expect(s.players.p2.poison).toBe(4);
    expect(s.players.p1.hand).toHaveLength(1);
  });
  it('a stun counter comes off instead of untapping', () => {
    let s = freshGame({ ...base, p1Hand: ['Cryogenic Stasis'], p1Board: many(3, 'Island'), p2Board: ['Grizzly Bears'] });
    s = cast(s, 'Cryogenic Stasis');
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    expect(boardCard(s, 'p2', 'Grizzly Bears')).toMatchObject({ tapped: true, counters: { stun: 0 } });
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'main1');
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    expect(boardCard(s, 'p2', 'Grizzly Bears').tapped).toBe(false);
  });
  it('a shield counter stops destruction once', () => {
    let s = freshGame({ ...base, p1Hand: ['Boon of Safety', 'Day of Judgment', 'Day of Judgment'], p1Board: ['Grizzly Bears', ...many(9, 'Plains')] });
    s = cast(s, 'Boon of Safety');
    s = cast(s, 'Day of Judgment');
    expect(byName(s, 'p1', 'Grizzly Bears')).toHaveLength(1);
    s = cast(s, 'Day of Judgment');
    expect(byName(s, 'p1', 'Grizzly Bears')).toHaveLength(0);
  });
  it('a finality counter exiles instead of letting it die', () => {
    let s = freshGame({ ...base, p1Hand: ['Day of Judgment'], p1Board: ['Soulcoil Viper', 'Swamp', ...many(4, 'Plains')], p1Graveyard: ['Grizzly Bears'] });
    s = use(s, boardCard(s, 'p1', 'Soulcoil Viper').id);
    expect(boardCard(s, 'p1', 'Grizzly Bears').counters?.finality).toBe(1);
    s = cast(s, 'Day of Judgment');
    expect(names(s, s.players.p1.exile)).toEqual(['Grizzly Bears']);
  });
  it('a flying counter grants flying for good', () => {
    let s = freshGame({ ...base, p1Hand: ['Spontaneous Flight'], p1Board: ['Grizzly Bears', ...many(3, 'Plains')] });
    s = cast(s, 'Spontaneous Flight');
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    expect(hasKeyword(s, boardCard(s, 'p1', 'Grizzly Bears'), 'flying')).toBe(true);
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('2/2');
  });
  it('doubling counters', () => {
    let s = freshGame({ ...base, p1Hand: ['Growth Curve'], p1Board: ['Grizzly Bears', 'Forest', 'Island'] });
    s = edit(s, (x) => { boardCard(x, 'p1', 'Grizzly Bears').plus1Counters = 2; });
    s = cast(s, 'Growth Curve');
    expect(boardCard(s, 'p1', 'Grizzly Bears').plus1Counters).toBe(6);
  });
  it('a dying creature hands on its counters', () => {
    let s = freshGame({ ...base, p1Hand: ['Lightning Bolt'], p1Board: ['Grizzly Bears', 'Star Pupil', 'Mountain'] });
    s = edit(s, (x) => { Object.assign(boardCard(x, 'p1', 'Star Pupil'), { plus1Counters: 2, counters: { flying: 1 } }); });
    s = cast(s, 'Lightning Bolt', targets(boardCard(s, 'p1', 'Star Pupil').id));
    const bear = boardCard(s, 'p1', 'Grizzly Bears');
    expect(size(s, bear)).toBe('4/4');
    expect(keywordsOf(s, bear)).toContain('flying');
  });
  it('removing all counters', () => {
    let s = freshGame({ ...base, p1Board: ['Vampire Hexmage'], p2Board: ['Air Elemental'] });
    s = edit(s, (x) => { Object.assign(boardCard(x, 'p2', 'Air Elemental'), { plus1Counters: 2, counters: { charge: 4 } }); });
    s = use(s, boardCard(s, 'p1', 'Vampire Hexmage').id, targets(boardCard(s, 'p2', 'Air Elemental').id));
    expect(boardCard(s, 'p2', 'Air Elemental')).toMatchObject({ plus1Counters: 0, counters: { charge: 0 } });
  });
  it('cumulative upkeep costs more each time and otherwise sacrifices', () => {
    let s = freshGame({ ...base, p1Board: ['Morinfen'], active: 'p2', turn: 2 });
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'main1');
    expect(s.players.p1.life).toBe(19);
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'main1');
    expect(s.players.p1.life).toBe(17);
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'main1', (x) => (x.pending?.kind === 'yesNo' ? { yes: false } : null));
    expect(s.players.p1.life).toBe(17);
    expect(byName(s, 'p1', 'Morinfen')).toHaveLength(0);
  });
  it('bolster chooses the least toughness', () => {
    const s = cast(freshGame({ ...base, p1Hand: ['Cached Defenses'], p1Board: ['Air Elemental', 'Grizzly Bears', ...many(3, 'Forest')] }), 'Cached Defenses');
    expect(boardCard(s, 'p1', 'Grizzly Bears').plus1Counters).toBe(3);
    expect(boardCard(s, 'p1', 'Air Elemental').plus1Counters).toBe(0);
  });
  it('explore: a land goes to the hand, anything else gives a counter', () => {
    const go = (top: string): GameState => cast(freshGame({ ...base, p1Hand: ['Merfolk Branchwalker'], p1Board: many(2, 'Forest'), p1Library: [top, ...lib] }), 'Merfolk Branchwalker');
    const land = go('Island');
    expect(names(land, land.players.p1.hand)).toEqual(['Island']);
    expect(boardCard(land, 'p1', 'Merfolk Branchwalker').plus1Counters).toBe(0);
    const spell = go('Lightning Bolt');
    expect(boardCard(spell, 'p1', 'Merfolk Branchwalker').plus1Counters).toBe(1);
    expect(names(spell, spell.players.p1.graveyard)).toEqual(['Lightning Bolt']);
  });
  it('connive grows only for a nonland card', () => {
    const go = (drop: string): GameState => cast(freshGame({ ...base, p1Hand: ['Red Room Recruit', 'Lightning Bolt'], p1Board: many(2, 'Swamp') }), 'Red Room Recruit', undefined, only(drop));
    expect(boardCard(go('Lightning Bolt'), 'p1', 'Red Room Recruit').plus1Counters).toBe(1);
    const s = go('Mountain');
    expect(boardCard(s, 'p1', 'Red Room Recruit').plus1Counters).toBe(0);
    expect(names(s, s.players.p1.hand)).toEqual(['Lightning Bolt']);
  });
});

describe('dividing', () => {
  it('damage may be split or put on one target', () => {
    const start = freshGame({ ...base, p1Hand: ['Forked Bolt'], p1Board: ['Mountain'], p2Board: ['Llanowar Elves'] });
    const elf = boardCard(start, 'p2', 'Llanowar Elves').id;
    const split = cast(start, 'Forked Bolt', (a) => a.targets!.includes(elf) && a.targets!.includes('p2'));
    expect(split.players.p2.life).toBe(19);
    expect(field(split, 'p2')).toHaveLength(0);
    const all = cast(start, 'Forked Bolt', targets('p2', 'p2'));
    expect(all.players.p2.life).toBe(18);
  });
  it('never offers more different targets than the text allows', () => {
    const s = freshGame({ ...base, p1Hand: ['Elven Rite'], p1Board: ['Grizzly Bears', 'Llanowar Elves', 'Air Elemental', 'Forest', 'Forest'] });
    const ways = castsOf(s, 'Elven Rite').map((a) => a.targets!);
    expect(ways).toHaveLength(6);
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    expect(boardCard(cast(s, 'Elven Rite', targets(bear, bear)), 'p1', 'Grizzly Bears').plus1Counters).toBe(2);
  });
});

describe('tokens', () => {
  it('a token has the abilities written on it', () => {
    let s = cast(freshGame({ ...base, p1Hand: ["Devils' Playground", 'Day of Judgment'], p1Board: [...many(6, 'Mountain'), ...many(4, 'Plains')] }), "Devils' Playground");
    expect(tokens(s)).toHaveLength(4);
    s = cast(s, 'Day of Judgment', undefined, (x) => (x.pending?.purpose === 'triggerTarget' ? { option: x.pending.options!.findIndex((o) => /opponent|Player 2|p2/i.test(o)) } : null));
    expect(tokens(s)).toHaveLength(0);
    expect(s.players.p1.life + s.players.p2.life).toBe(36);
  });
  it('an Eldrazi Scion can be sacrificed for mana', () => {
    let s = cast(freshGame({ ...base, p1Hand: ['Catacomb Sifter', 'Sol Ring'], p1Board: ['Swamp', 'Forest', 'Forest'] }), 'Catacomb Sifter');
    s = use(s, tokens(s)[0]!.id);
    expect(tokens(s)).toHaveLength(0);
    s = cast(s, 'Sol Ring');
    expect(byName(s, 'p1', 'Sol Ring')).toHaveLength(1);
  });
  it('populate copies a creature token', () => {
    let s = freshGame({ ...base, p1Hand: ['Slime Molding', 'Wake the Reflections'], p1Board: [...many(4, 'Forest'), 'Plains'] });
    s = cast(s, 'Slime Molding', (a) => a.x === 3);
    s = cast(s, 'Wake the Reflections');
    expect(tokens(s).map((x) => size(s, x))).toEqual(['3/3', '3/3']);
  });
  it('amass makes one Army and then grows it', () => {
    let s = freshGame({ ...base, p1Hand: ['Relentless Advance', 'Relentless Advance'], p1Board: many(8, 'Island') });
    s = cast(s, 'Relentless Advance');
    expect(tokens(s).map((x) => size(s, x))).toEqual(['3/3']);
    s = cast(s, 'Relentless Advance');
    expect(tokens(s).map((x) => size(s, x))).toEqual(['6/6']);
  });
  it('an Incubator turns into a Phyrexian with its counters', () => {
    let s = cast(freshGame({ ...base, p1Hand: ['Eyes of Gitaxias'], p1Board: many(5, 'Island') }), 'Eyes of Gitaxias');
    const id = tokens(s)[0]!.id;
    expect(size(s, tokens(s)[0]!)).toBe('0/0');
    s = use(s, id);
    expect(tokens(s).map((x) => size(s, x))).toEqual(['3/3']);
  });
  it('a Map token explores with a creature', () => {
    let s = cast(freshGame({ ...base, p1Hand: ["Cartographer's Companion"], p1Board: many(4, 'Island') }), "Cartographer's Companion");
    s = edit(s, (x) => { for (const l of byName(x, 'p1', 'Island')) l.tapped = false; });
    s = use(s, tokens(s)[0]!.id);
    expect(tokens(s)).toHaveLength(0);
    expect(names(s, s.players.p1.hand)).toEqual(['Mountain']);
  });
  it('a Role gives its bonus, and a second one replaces it', () => {
    let s = freshGame({ ...base, p1Hand: ['Monstrous Rage', 'Monstrous Rage'], p1Board: ['Grizzly Bears', 'Mountain', 'Mountain'] });
    s = cast(s, 'Monstrous Rage');
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('5/3');
    expect(hasKeyword(s, boardCard(s, 'p1', 'Grizzly Bears'), 'trample')).toBe(true);
    s = cast(s, 'Monstrous Rage');
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('7/3');
    expect(tokens(s)).toHaveLength(1);
  });
});

describe('size changes', () => {
  it('base power and toughness are set below counters and bonuses', () => {
    let s = freshGame({ ...base, p1Hand: ['Diminish'], p1Board: ['Air Elemental', 'Island'] });
    s = edit(s, (x) => { boardCard(x, 'p1', 'Air Elemental').plus1Counters = 2; });
    s = cast(s, 'Diminish');
    expect(size(s, boardCard(s, 'p1', 'Air Elemental'))).toBe('3/3');
  });
  it('switching twice changes nothing', () => {
    let s = freshGame({ ...base, p1Board: ['Myr Quadropod', ...many(6, 'Island')] });
    const id = boardCard(s, 'p1', 'Myr Quadropod').id;
    s = use(s, id);
    expect(size(s, boardCard(s, 'p1', 'Myr Quadropod'))).toBe('4/1');
    s = use(s, id);
    expect(size(s, boardCard(s, 'p1', 'Myr Quadropod'))).toBe('1/4');
  });
});

describe('activation costs and limits', () => {
  it('tapping other permanents, even the source itself without a tap symbol', () => {
    let s = freshGame({ ...base, p1Board: ['Azami, Lady of Scrolls'] });
    s = use(s, boardCard(s, 'p1', 'Azami, Lady of Scrolls').id);
    expect(s.players.p1.hand).toHaveLength(1);
    expect(boardCard(s, 'p1', 'Azami, Lady of Scrolls').tapped).toBe(true);
    expect(usesOf(s, boardCard(s, 'p1', 'Azami, Lady of Scrolls').id)).toHaveLength(0);
  });
  it('three untapped Elves are needed, tapped ones do not count', () => {
    const s = freshGame({ ...base, p1Board: ['Heritage Druid', 'Llanowar Elves', 'Llanowar Elves'] });
    expect(usesOf(s, boardCard(s, 'p1', 'Heritage Druid').id).length).toBeGreaterThan(0);
    const t = edit(s, (x) => { boardCard(x, 'p1', 'Llanowar Elves').tapped = true; });
    expect(usesOf(t, boardCard(t, 'p1', 'Heritage Druid').id)).toHaveLength(0);
  });
  it('returning a land', () => {
    let s = freshGame({ ...base, p1Board: ['Soratami Cloudskater', 'Island', 'Island'] });
    s = use(s, boardCard(s, 'p1', 'Soratami Cloudskater').id, undefined, (x) => (x.pending?.purpose === 'discard' ? { selected: x.pending.candidates!.slice(0, 1).map((c) => c.instanceId) } : null));
    expect(byName(s, 'p1', 'Island')).toHaveLength(1);
    expect(s.players.p1.hand).toHaveLength(1);
    expect(s.players.p1.graveyard).toHaveLength(1);
  });
  it('exiling cards from the graveyard', () => {
    let s = freshGame({ ...base, p1Board: ['Organ Grinder'], p1Graveyard: many(3, 'Mountain') });
    s = use(s, boardCard(s, 'p1', 'Organ Grinder').id, (a) => a.targets![0] === 'p2');
    expect(s.players.p2.life).toBe(17);
    expect(s.players.p1.graveyard).toHaveLength(0);
    expect(s.players.p1.exile).toHaveLength(3);
  });
  it('removing X counters', () => {
    let s = freshGame({ ...base, p1Board: ['Mage-Ring Network'] });
    const id = boardCard(s, 'p1', 'Mage-Ring Network').id;
    expect(usesOf(s, id).some((a) => a.x !== undefined)).toBe(false);
    s = edit(s, (x) => { boardCard(x, 'p1', 'Mage-Ring Network').counters = { storage: 3 }; });
    s = use(s, id, (a) => a.x === 2);
    expect(boardCard(s, 'p1', 'Mage-Ring Network').counters!.storage).toBe(1);
    expect(s.players.p1.mana).toEqual(['C', 'C']);
  });
  it('putting a -1/-1 counter on itself', () => {
    let s = freshGame({ ...base, p1Board: ['Devoted Druid'], p1Tapped: ['Devoted Druid'] });
    s = use(s, boardCard(s, 'p1', 'Devoted Druid').id);
    expect(boardCard(s, 'p1', 'Devoted Druid').tapped).toBe(false);
    expect(size(s, boardCard(s, 'p1', 'Devoted Druid'))).toBe('0/1');
  });
  it('exhaust works once, "no more than twice" twice', () => {
    let s = freshGame({ ...base, p1Board: ['Prowcatcher Specialist', 'Pit Imp', ...many(8, 'Mountain'), ...many(3, 'Swamp')] });
    const pig = boardCard(s, 'p1', 'Prowcatcher Specialist').id, imp = boardCard(s, 'p1', 'Pit Imp').id;
    s = use(s, pig);
    expect(size(s, boardCard(s, 'p1', 'Prowcatcher Specialist'))).toBe('4/3');
    expect(usesOf(s, pig)).toHaveLength(0);
    s = use(use(s, imp), imp);
    expect(size(s, boardCard(s, 'p1', 'Pit Imp'))).toBe('2/1');
    expect(usesOf(s, imp)).toHaveLength(0);
  });
  it('an ability any player may use', () => {
    let s = freshGame({ ...base, p1Board: ['Excavation'], p2Board: ['Mountain', 'Mountain'] });
    s = play(s, 'p1', { type: 'pass' }).state;
    const a = usesOf(s, boardCard(s, 'p1', 'Excavation').id, 'p2')[0]!;
    s = settle(play(s, 'p2', a).state);
    expect(s.players.p2.hand).toHaveLength(1);
    expect(byName(s, 'p2', 'Mountain')).toHaveLength(1);
  });
  it('an ability only for the upkeep stops the game there and nowhere else', () => {
    let s = freshGame({ ...base, p1Board: ['Emberwilde Augur'], active: 'p2', turn: 2 });
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'upkeep');
    expect(usesOf(s, boardCard(s, 'p1', 'Emberwilde Augur').id).length).toBeGreaterThan(0);
    s = until(s, (x) => x.step === 'main1');
    expect(usesOf(s, boardCard(s, 'p1', 'Emberwilde Augur').id)).toHaveLength(0);
  });
  it('an ability that gets cheaper', () => {
    const board = ['Pteramander', 'Island', 'Island'];
    const s = freshGame({ ...base, p1Board: board, p1Graveyard: many(5, 'Lightning Bolt') });
    expect(usesOf(s, boardCard(s, 'p1', 'Pteramander').id)).toHaveLength(0);
    const t = freshGame({ ...base, p1Board: board, p1Graveyard: many(6, 'Lightning Bolt') });
    expect(size(use(t, boardCard(t, 'p1', 'Pteramander').id), t.players.p1.battlefield[0]!)).toBe('1/1');
    const u = use(t, boardCard(t, 'p1', 'Pteramander').id);
    expect(size(u, boardCard(u, 'p1', 'Pteramander'))).toBe('5/5');
  });
  it('an ability with a choice of modes', () => {
    let s = freshGame({ ...base, p1Board: ['Goblin Cratermaker', 'Mountain'], p2Board: ['Grizzly Bears', 'Sol Ring'] });
    s = use(s, boardCard(s, 'p1', 'Goblin Cratermaker').id, targets(boardCard(s, 'p2', 'Sol Ring').id));
    expect(field(s, 'p2').map((x) => nameOf(s, x.id))).toEqual(['Grizzly Bears']);
  });
});

describe('choosing several modes', () => {
  it('the same mode more than once', () => {
    const s = cast(freshGame({ ...base, p1Hand: ['Fiery Confluence'], p1Board: many(4, 'Mountain') }), 'Fiery Confluence', (a) => a.modes!.join() === '1,1,1');
    expect(s.players.p2.life).toBe(14);
  });
  it('a trigger with one or both', () => {
    let aimed = 0;
    const go = (stop: boolean): GameState => { aimed = 0; return cast(freshGame({ ...base, p1Hand: ['Flash Thompson, Spider-Fan'], p1Board: ['Plains', 'Plains', 'Grizzly Bears'], p1Tapped: ['Grizzly Bears'], p2Board: ['Air Elemental'] }), 'Flash Thompson, Spider-Fan', undefined, (x) => {
      const o = x.pending?.options;
      if (!o) return null;
      if (x.pending!.purpose === 'triggerMode') return { option: stop && o.includes('Nothing more') ? o.indexOf('Nothing more') : 0 };
      const want = aimed++ ? 'Grizzly Bears' : 'Air Elemental';
      const i = o.findIndex((t) => t.includes(want));
      return { option: i < 0 ? 0 : i };
    }); };
    const one = go(true);
    expect(boardCard(one, 'p2', 'Air Elemental').tapped).toBe(true);
    expect(boardCard(one, 'p1', 'Grizzly Bears').tapped).toBe(true);
    const both = go(false);
    expect(boardCard(both, 'p2', 'Air Elemental').tapped).toBe(true);
    expect(boardCard(both, 'p1', 'Grizzly Bears').tapped).toBe(false);
  });
});

describe('looking at X cards', () => {
  it('scries as many as the amount says', () => {
    let seen = 0;
    cast(freshGame({ ...base, p1Hand: ["Ugin's Insight"], p1Board: ['Air Elemental', ...many(6, 'Island')] }), "Ugin's Insight", undefined, (x) => {
      if (x.pending?.purpose === 'scry') seen = x.pending.candidates!.length;
      return null;
    });
    expect(seen).toBe(5);
  });
});

describe('casting facts', () => {
  it('"if you cast it from your hand"', () => {
    const s = cast(freshGame({ ...base, p1Hand: ['Coal Stoker'], p1Board: many(4, 'Mountain') }), 'Coal Stoker');
    expect(s.players.p1.mana).toEqual(['R', 'R', 'R']);
  });
  it('paying {X} as a trigger resolves', () => {
    let s = freshGame({ ...base, p1Hand: ["Stark's Ingenuity"], p1Board: ['Grizzly Bears', ...many(6, 'Island')] });
    s = cast(s, "Stark's Ingenuity", undefined, (x) => (x.pending?.purpose === 'payX' ? { option: 2 } : null));
    expect(s.players.p1.hand).toHaveLength(2);
    expect(boardCard(s, 'p1', 'Grizzly Bears').plus1Counters).toBe(2);
  });
});
