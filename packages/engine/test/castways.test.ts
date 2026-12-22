// Outcomes of the named ways of casting: alternative and additional costs, casting from other zones,
// face-down cards and copies of spells. Also checks that hidden cards stay hidden.
import { describe, expect, it } from 'vitest';
import {
  FACE_DOWN_WAY, applyAction, castBlockReason, effectivePower, effectiveToughness, getLegalActions, getPlayerView, hasKeyword, redactEvents,
  type Action, type GameEvent, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { CARDS_BY_ID, chooseBotAction } from '@magic-tcg/cards';
import { addPermanent, boardCard, cardId, expectRejected, freshGame, handCard, play } from './scenario.js';

const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = many(20, 'Mountain');
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]?.name ?? CARDS_BY_ID[s.cardOf[id]!]?.name ?? id;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id)).sort();
const field = (s: GameState, p: PlayerId): string[] => s.players[p].battlefield.map((x) => nameOf(s, x.id));
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;

type Choice = Partial<Extract<Action, { type: 'resolveChoice' }>>;
type Pick = (s: GameState) => Choice | null | undefined;
type Cast = Extract<Action, { type: 'castSpell' }>;

/** Resolve everything, answering choices with `pick` (default: yes / first / as many as needed or allowed). */
function settle(s: GameState, pick: Pick = () => null): GameState {
  for (let i = 0; i < 80 && s.phase === 'play'; i++) {
    if (s.pending) {
      const c = s.pending;
      const own = pick(s) ?? (c.kind === 'cards' ? { selected: c.candidates!.slice(0, c.resume.effect.kind === 'payCost' && c.resume.effect.count && !c.resume.effect.power ? c.resume.effect.count : c.max).map((x) => x.instanceId) } : c.kind === 'yesNo' ? { yes: true } : { option: 0 });
      s = play(s, c.player, { type: 'resolveChoice', choiceId: c.id, ...own }).state;
    } else if (s.stack.length) s = play(s, s.priority!, { type: 'pass' }).state;
    else break;
  }
  return s;
}
const castsOf = (s: GameState, id: string, p: PlayerId = 'p1'): Cast[] => getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && a.card === id);
function castId(s: GameState, id: string, how: (a: Cast) => boolean, pick?: Pick): GameState {
  const a = castsOf(s, id).find(how);
  if (!a) throw new Error(`no such way to cast ${nameOf(s, id)}: ${castBlockReason(s, 'p1', id)}`);
  return settle(play(s, 'p1', a).state, pick);
}
const cast = (s: GameState, name: string, how: (a: Cast) => boolean = () => true, pick?: Pick): GameState => castId(s, handCard(s, 'p1', name), how, pick);
const plain = (a: Cast): boolean => !a.way && !a.extra;
const inPile = (s: GameState, zone: 'graveyard' | 'exile', name: string): string => s.players.p1[zone].find((id) => nameOf(s, id) === name)!;
function special(s: GameState, how: 'suspend' | 'foretell' | 'plot' | 'faceUp', card?: string): Extract<Action, { type: 'special' }> {
  const a = getLegalActions(s, 'p1').find((x) => x.type === 'special' && x.how === how && (!card || x.card === card));
  if (!a) throw new Error(`${how} is not offered`);
  return a as Extract<Action, { type: 'special' }>;
}
function until(s: GameState, done: (s: GameState) => boolean, pick?: Pick): GameState {
  for (let i = 0; i < 120 && !done(s); i++) s = s.pending || s.stack.length ? settle(s, pick) : play(s, s.priority!, { type: 'pass' }).state;
  if (!done(s)) throw new Error('never got there');
  return s;
}
const myTurn = (turn: number) => (s: GameState): boolean => s.turn >= turn && s.activePlayer === 'p1' && s.step === 'main1' && s.priority === 'p1' && !s.stack.length && !s.pending;
/** Everything the opponent gets to see. */
const seenBy = (s: GameState, p: PlayerId, events: GameEvent[] = []): string => JSON.stringify([getPlayerView(s, p), redactEvents(events, p), getLegalActions(s, p)]);

describe('face-down creatures', () => {
  const start = () => freshGame({ p1Hand: ['Grim Haruspex'], p1Board: many(4, 'Swamp'), p2Board: many(2, 'Island'), p2Hand: ['Unsummon'], p1Library: lib, p2Library: lib });
  it('morph casts a 2/2 for {3} and turns it face up for its morph cost', () => {
    let s = cast(start(), 'Grim Haruspex', (a) => a.way === FACE_DOWN_WAY);
    const perm = s.players.p1.battlefield.at(-1)!;
    expect(size(s, perm)).toBe('2/2');
    expect(nameOf(s, perm.id)).not.toBe('Grim Haruspex');
    s = play(s, 'p1', special(s, 'faceUp')).state;
    expect(size(s, boardCard(s, 'p1', 'Grim Haruspex'))).toBe('3/2');
  });
  it('hides the card from the opponent everywhere until it leaves play', () => {
    let s = start();
    const real = cardId('Grim Haruspex');
    const inst = handCard(s, 'p1', 'Grim Haruspex');
    const events: GameEvent[] = [];
    const step = (p: PlayerId, a: Action): void => { const r = play(s, p, a); s = r.state; events.push(...r.events); expect(seenBy(s, 'p2', events)).not.toContain(real); expect(seenBy(s, 'p2', events)).not.toContain('Haruspex'); expect(JSON.stringify([getPlayerView(s, null), redactEvents(events, null)])).not.toContain(real); };
    step('p1', castsOf(s, inst).find((a) => a.way === FACE_DOWN_WAY)!);
    while (s.stack.length) step(s.priority!, { type: 'pass' });
    const perm = s.players.p1.battlefield.at(-1)!;
    // Its instance id is new, so the card cannot be followed from the hand either.
    expect(perm.id).not.toBe(inst);
    // Its owner still knows what it is.
    expect(getPlayerView(s, 'p1').players.p1.battlefield.at(-1)!.trueCard).toBe(real);
    // Returned to hand it is shown to everyone.
    s.activePlayer = 'p2';
    s.priority = 'p2';
    const bounce = getLegalActions(s, 'p2').find((a) => a.type === 'castSpell' && a.targets?.includes(perm.id))!;
    const cast = play(s, 'p2', bounce);
    s = cast.state;
    const more: GameEvent[] = [...cast.events];
    while (s.stack.length) { const r = play(s, s.priority!, { type: 'pass' }); s = r.state; more.push(...r.events); }
    expect(redactEvents(more, 'p2').some((e) => e.type === 'revealed' && e.cards.includes(real))).toBe(true);
    expect(names(s, s.players.p1.hand)).toEqual(['Grim Haruspex']);
  });
  it('its own abilities do not work face down', () => {
    let s = freshGame({ p1Hand: ['Grim Haruspex', 'Doom Blade'], p1Board: [...many(6, 'Swamp'), 'Grizzly Bears'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Grim Haruspex', (a) => a.way === FACE_DOWN_WAY);
    s = cast(s, 'Doom Blade', (a) => nameOf(s, a.targets![0]!) === 'Grizzly Bears');
    expect(s.players.p1.hand).toHaveLength(0);
  });
  it('megamorph adds a counter, and "turned face up" triggers', () => {
    let s = freshGame({ p1Hand: ['Monastery Loremaster'], p1Graveyard: ['Doom Blade'], p1Board: many(9, 'Island'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Monastery Loremaster', (a) => a.way === FACE_DOWN_WAY);
    s = settle(play(s, 'p1', special(s, 'faceUp')).state);
    expect(size(s, boardCard(s, 'p1', 'Monastery Loremaster'))).toBe('4/3');
    expect(names(s, s.players.p1.hand)).toEqual(['Doom Blade']);
  });
  it('disguise gives ward {2} while face down', () => {
    let s = freshGame({ p1Hand: ['Nightdrinker Moroii'], p1Board: many(3, 'Swamp'), p2Hand: ['Doom Blade'], p2Board: many(2, 'Swamp'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Nightdrinker Moroii', (a) => a.way === FACE_DOWN_WAY);
    expect(s.players.p1.life).toBe(20);
    s.activePlayer = 'p2';
    s.priority = 'p2';
    s = play(s, 'p2', getLegalActions(s, 'p2').find((a) => a.type === 'castSpell')!).state;
    s = settle(s, () => ({ yes: false }));
    expect(s.players.p1.battlefield.some((p) => p.faceDown)).toBe(true);
  });
  it('manifest dread puts one of two cards face down and the other in the graveyard', () => {
    let s = freshGame({ p1Hand: ['Manifest Dread'], p1Board: many(6, 'Forest'), p1Library: ['Grizzly Bears', 'Doom Blade', ...lib], p2Library: lib });
    s = cast(s, 'Manifest Dread');
    expect(names(s, s.players.p1.graveyard)).toEqual(['Doom Blade', 'Manifest Dread']);
    expect(seenBy(s, 'p2')).not.toContain(cardId('Grizzly Bears'));
    // A manifested creature card can be turned up for its mana cost.
    s = play(s, 'p1', special(s, 'faceUp')).state;
    expect(field(s, 'p1')).toContain('Grizzly Bears');
  });
  it('a manifested card that is not a creature stays face down', () => {
    let s = freshGame({ p1Hand: ['Manifest Dread'], p1Board: many(6, 'Forest'), p1Library: ['Doom Blade', 'Grizzly Bears', ...lib], p2Library: lib });
    s = cast(s, 'Manifest Dread');
    expect(getLegalActions(s, 'p1').some((a) => a.type === 'special')).toBe(false);
  });
});

describe('cards set aside in exile', () => {
  it('foretell hides the card and casts it cheaper on a later turn', () => {
    let s = freshGame({ p1Hand: ['Behold the Multiverse'], p1Board: many(2, 'Island'), p1Library: lib, p2Library: lib });
    const real = cardId('Behold the Multiverse');
    const id = handCard(s, 'p1', 'Behold the Multiverse');
    const r = play(s, 'p1', special(s, 'foretell'));
    s = r.state;
    expect(seenBy(s, 'p2', r.events)).not.toContain(real);
    expect(seenBy(s, 'p2', r.events)).not.toContain('Multiverse');
    expect(getPlayerView(s, 'p2').players.p1.exile).toHaveLength(1);
    expect(JSON.stringify(getPlayerView(s, 'p1'))).toContain(real);
    const now = s.players.p1.exile[0]!;
    expect(now).not.toBe(id);
    expect(castsOf(s, now)).toHaveLength(0);
    s = until(s, myTurn(3));
    const before = s.players.p1.hand.length;
    s = castId(s, now, (a) => a.way === 'Foretold');
    expect(s.players.p1.hand.length).toBe(before + 2);
  });
  it('a plotted card is cast for free on a later turn, only as a sorcery', () => {
    let s = freshGame({ p1Hand: ['Slickshot Show-Off'], p1Board: many(2, 'Mountain'), p1Library: lib, p2Library: lib });
    s = play(s, 'p1', special(s, 'plot')).state;
    const id = s.players.p1.exile[0]!;
    expect(castsOf(s, id)).toHaveLength(0);
    s = until(s, myTurn(3));
    for (const p of s.players.p1.battlefield) p.tapped = true;
    s = castId(s, id, (a) => a.way === 'Plotted');
    expect(field(s, 'p1')).toContain('Slickshot Show-Off');
  });
  it('a suspended spell is cast for free when its last counter goes', () => {
    let s = freshGame({ p1Hand: ['Rift Bolt'], p1Board: ['Mountain'], p1Library: lib, p2Library: lib });
    s = play(s, 'p1', special(s, 'suspend')).state;
    expect(getPlayerView(s, 'p2').players.p1.aside).toEqual({ [s.players.p1.exile[0]!]: { how: 'suspended', time: 1 } });
    s = until(s, myTurn(3), (x) => (x.pending?.kind === 'option' ? { option: x.pending.options!.findIndex((o) => /opponent/i.test(o)) } : null));
    expect(s.players.p2.life).toBe(17);
    expect(names(s, s.players.p1.graveyard)).toEqual(['Rift Bolt']);
  });
  it('a suspended creature has haste; a card without a mana cost can only be suspended', () => {
    let s = freshGame({ p1Hand: ['Giant Dustwasp', 'Ancestral Vision'], p1Board: many(4, 'Forest'), p1Library: lib, p2Library: lib });
    expect(castsOf(s, handCard(s, 'p1', 'Ancestral Vision'))).toHaveLength(0);
    s = play(s, 'p1', special(s, 'suspend', handCard(s, 'p1', 'Giant Dustwasp'))).state;
    s = until(s, myTurn(9));
    const wasp = boardCard(s, 'p1', 'Giant Dustwasp');
    expect(hasKeyword(s, wasp, 'haste')).toBe(true);
  });
  it('warp exiles the creature at end of turn and allows casting it again', () => {
    let s = freshGame({ p1Hand: ['Susurian Voidborn'], p1Board: many(3, 'Swamp'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Susurian Voidborn', (a) => a.way === 'Warp');
    expect(field(s, 'p1')).toContain('Susurian Voidborn');
    s = until(s, (x) => x.turn === 2);
    expect(names(s, s.players.p1.exile)).toEqual(['Susurian Voidborn']);
    s = until(s, myTurn(3));
    s = castId(s, s.players.p1.exile[0]!, plain);
    s = until(s, (x) => x.turn === 4);
    expect(field(s, 'p1')).toContain('Susurian Voidborn');
  });
  it('rebound casts the spell once more at the next upkeep', () => {
    let s = freshGame({ p1Hand: ['Staggershock'], p1Board: many(3, 'Mountain'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Staggershock', (a) => a.targets![0] === 'p2');
    expect(s.players.p2.life).toBe(18);
    expect(s.players.p1.exile).toHaveLength(1);
    s = until(s, myTurn(3), (x) => (x.pending?.kind === 'option' ? { option: x.pending.options!.findIndex((o) => /opponent/i.test(o)) } : null));
    expect(s.players.p2.life).toBe(16);
    expect(s.players.p1.graveyard).toHaveLength(1);
  });
  it('madness offers the discarded card for its madness cost, else it goes to the graveyard', () => {
    const at = () => freshGame({ p1Hand: ['Faithless Looting', 'Fiery Temper', 'Mountain'], p1Board: many(2, 'Mountain'), p1Library: lib, p2Library: lib });
    const pick = (yes: boolean): Pick => (x) => {
      const c = x.pending!;
      if (c.kind === 'cards') return { selected: [...c.candidates!].sort((a, b) => Number(nameOf(x, b.instanceId) === 'Fiery Temper') - Number(nameOf(x, a.instanceId) === 'Fiery Temper')).slice(0, c.min).map((k) => k.instanceId) };
      return c.kind === 'yesNo' ? { yes } : { option: c.options!.findIndex((o) => /opponent/i.test(o)) };
    };
    const a = cast(at(), 'Faithless Looting', plain, pick(true));
    expect(a.players.p2.life).toBe(17);
    const b = cast(at(), 'Faithless Looting', plain, pick(false));
    expect(b.players.p2.life).toBe(20);
    expect(names(b, b.players.p1.graveyard)).toContain('Fiery Temper');
  });
});

describe('casting from the graveyard', () => {
  it('retrace discards a land and may be used again', () => {
    let s = freshGame({ p1Graveyard: ["Raven's Crime"], p1Hand: ['Swamp'], p1Board: ['Swamp'], p2Hand: ['Mountain'], p1Library: lib, p2Library: lib });
    s = castId(s, inPile(s, 'graveyard', "Raven's Crime"), (a) => a.way === 'Retrace' && a.targets![0] === 'p2');
    expect(s.players.p2.hand).toHaveLength(0);
    expect(names(s, s.players.p1.graveyard)).toEqual(["Raven's Crime", 'Swamp']);
  });
  it('jump-start discards a card and exiles the spell', () => {
    let s = freshGame({ p1Graveyard: ['Radical Idea'], p1Hand: ['Mountain'], p1Board: many(2, 'Island'), p1Library: lib, p2Library: lib });
    s = castId(s, inPile(s, 'graveyard', 'Radical Idea'), (a) => a.way === 'Jump-start');
    expect(names(s, s.players.p1.exile)).toEqual(['Radical Idea']);
    expect(s.players.p1.hand).toHaveLength(1);
  });
  it('escape exiles other cards', () => {
    const at = (n: number) => freshGame({ p1Graveyard: ["Sentinel's Eyes", ...many(n, 'Mountain')], p1Board: ['Plains', 'Grizzly Bears'], p1Library: lib, p2Library: lib });
    const no = at(1);
    expect(castsOf(no, inPile(no, 'graveyard', "Sentinel's Eyes"))).toHaveLength(0);
    let s = at(2);
    s = castId(s, inPile(s, 'graveyard', "Sentinel's Eyes"), (a) => a.way === 'Escape');
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('3/3');
    expect(s.players.p1.exile).toHaveLength(2);
  });
  it('mayhem needs the card to have been discarded this turn', () => {
    const at = freshGame({ p1Graveyard: ["Sandman's Quicksand"], p1Board: many(4, 'Swamp'), p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    const id = inPile(at, 'graveyard', "Sandman's Quicksand");
    expect(castsOf(at, id)).toHaveLength(0);
    addPermanent(at, 'p1', 'Grizzly Bears');
    at.turnFacts = { ...at.turnFacts, discarded: [id] };
    const s = castId(at, id, (a) => a.way === 'Mayhem');
    expect(field(s, 'p2')).toEqual([]);
    expect(field(s, 'p1')).toContain('Grizzly Bears');
  });
  it('harmonize may tap a creature to pay less, then exiles the card', () => {
    let s = freshGame({ p1Graveyard: ["Ureni's Rebuff"], p1Board: [...many(4, 'Island'), 'Hill Giant'], p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    const id = inPile(s, 'graveyard', "Ureni's Rebuff");
    s = castId(s, id, (a) => a.way === 'Harmonize, tapping a creature' && nameOf(s, a.targets![0]!) === 'Grizzly Bears');
    expect(field(s, 'p2')).toEqual([]);
    expect(boardCard(s, 'p1', 'Hill Giant').tapped).toBe(true);
    expect(names(s, s.players.p1.exile)).toEqual(["Ureni's Rebuff"]);
  });
});

describe('copies of spells', () => {
  const face: Pick = (x) => (x.pending?.kind === 'option' ? { option: 0 } : null);
  it('storm copies the spell for each spell cast before it', () => {
    let s = freshGame({ p1Hand: ['Lightning Bolt', 'Lightning Bolt', 'Grapeshot'], p1Board: many(4, 'Mountain'), p1Library: lib, p2Library: lib });
    for (let i = 0; i < 2; i++) s = cast(s, 'Lightning Bolt', (a) => a.targets![0] === 'p2');
    s = cast(s, 'Grapeshot', (a) => a.targets![0] === 'p2', face);
    expect(s.players.p2.life).toBe(20 - 6 - 3);
  });
  it('a copy may be given a new target', () => {
    let s = freshGame({ p1Hand: ['Lightning Bolt', 'Grapeshot'], p1Board: many(3, 'Mountain'), p2Board: ['Llanowar Elves'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Lightning Bolt', (a) => a.targets![0] === 'p2');
    s = cast(s, 'Grapeshot', (a) => a.targets![0] === 'p2', (x) => (x.pending?.kind === 'option' ? { option: x.pending.options!.findIndex((o) => /Llanowar/.test(o)) } : null));
    expect(s.players.p2.life).toBe(16);
    expect(field(s, 'p2')).toEqual([]);
  });
  it('casualty and replicate copy only when paid', () => {
    let s = freshGame({ p1Hand: ["Light 'Em Up"], p1Board: [...many(2, 'Mountain'), 'Grizzly Bears'], p2Board: ['Craw Wurm'], p1Library: lib, p2Library: lib });
    const wurm = s.players.p2.battlefield[0]!.id;
    const unpaid = cast(s, "Light 'Em Up", (a) => !a.extra && a.targets![0] === wurm);
    expect(boardCard(unpaid, 'p2', 'Craw Wurm').damage).toBe(2);
    // Twice 2 damage kills the 6/4.
    s = cast(s, "Light 'Em Up", (a) => !!a.extra?.includes('Casualty') && a.targets![0] === wurm, face);
    expect(field(s, 'p2')).toEqual([]);
    expect(field(s, 'p1')).not.toContain('Grizzly Bears');
    let t = freshGame({ p1Hand: ['Train of Thought'], p1Board: many(6, 'Island'), p1Library: lib, p2Library: lib });
    t = cast(t, 'Train of Thought', (a) => a.extra?.length === 2);
    expect(t.players.p1.hand).toHaveLength(3);
  });
  it('a cost paid several times is one choice, and is worked out quickly', () => {
    let s = freshGame({ p1Hand: ['Exterminate!'], p1Board: [...many(3, 'Swamp'), ...many(8, 'Dalek Squadron')], p2Board: many(4, 'Craw Wurm'), p1Library: lib, p2Library: lib });
    const t0 = performance.now();
    const all = castsOf(s, handCard(s, 'p1', 'Exterminate!'));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(Math.max(...all.map((a) => a.extra?.length ?? 0))).toBe(8);
    const wurms = s.players.p2.battlefield.map((p) => p.id);
    s = play(s, 'p1', all.find((a) => a.extra?.length === 3 && a.targets![0] === wurms[0])!).state;
    expect(s.pending!.max).toBe(3);
    s = settle(s, (x) => (x.pending?.kind === 'option' ? { option: Math.max(0, x.pending.options!.findIndex((o) => /Craw Wurm/.test(o))) } : null));
    expect(s.players.p1.battlefield.filter((p) => p.tapped)).toHaveLength(6);
    expect(s.players.p2.life).toBeLessThan(20);
  });
  it('conspire taps two creatures that share a colour', () => {
    let s = freshGame({ p1Hand: ['Rally the Galadhrim'], p1Board: [...many(3, 'Forest'), 'Island', 'Grizzly Bears', 'Grizzly Bears'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Rally the Galadhrim', (a) => !!a.extra, face);
    expect(field(s, 'p1').filter((n) => n === 'Grizzly Bears')).toHaveLength(4);
  });
  it('cascade casts a cheaper card for free and puts the rest on the bottom', () => {
    let s = freshGame({ p1Hand: ['Bloodbraid Elf'], p1Board: [...many(3, 'Mountain'), 'Forest'], p1Library: ['Mountain', 'Craw Wurm', 'Grizzly Bears', 'Hill Giant'], p2Library: lib });
    s = cast(s, 'Bloodbraid Elf');
    expect(field(s, 'p1')).toEqual(expect.arrayContaining(['Bloodbraid Elf', 'Grizzly Bears']));
    expect(nameOf(s, s.players.p1.library[0]!)).toBe('Hill Giant');
    expect(names(s, s.players.p1.library)).toEqual(['Craw Wurm', 'Hill Giant', 'Mountain']);
  });
  it('discover may put the card into hand instead', () => {
    let s = freshGame({ p1Board: ['Hidden Volcano', ...many(5, 'Mountain')], p1Library: ['Craw Wurm', 'Grizzly Bears', 'Mountain'], p2Library: lib });
    const land = boardCard(s, 'p1', 'Hidden Volcano').id;
    s = settle(play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility' && a.permanent === land)!).state, (x) => (x.pending?.kind === 'yesNo' ? { yes: false } : null));
    expect(names(s, s.players.p1.hand)).toEqual(['Grizzly Bears']);
  });
});

describe('other costs', () => {
  it('a card may be exiled from hand instead of paying mana', () => {
    let s = freshGame({ p1Hand: ['Force of Will', 'Opt'], p2Hand: ['Grizzly Bears'], p2Board: many(2, 'Forest'), active: 'p2', p1Library: lib, p2Library: lib });
    s = play(s, 'p2', getLegalActions(s, 'p2').find((a) => a.type === 'castSpell')!).state;
    s = cast(s, 'Force of Will', (a) => !!a.way);
    expect(field(s, 'p2')).not.toContain('Grizzly Bears');
    expect(s.players.p1.life).toBe(19);
    expect(names(s, s.players.p1.exile)).toEqual(['Opt']);
  });
  it('one of two additional costs has to be paid', () => {
    const s = freshGame({ p1Hand: ['Spark Harvest'], p1Board: [...many(1, 'Swamp'), 'Grizzly Bears'], p2Board: ['Craw Wurm'], p1Library: lib, p2Library: lib });
    const all = castsOf(s, handCard(s, 'p1', 'Spark Harvest'));
    expect(new Set(all.map((a) => a.way))).toEqual(new Set(['Sacrifice a creature']));
    const done = cast(s, 'Spark Harvest', (a) => nameOf(s, a.targets![0]!) === 'Craw Wurm');
    expect(field(done, 'p2')).toEqual([]);
    expect(field(done, 'p1')).toEqual(['Swamp']);
  });
  it('the payer chooses what to pay with, and may call it off', () => {
    const s = freshGame({ p1Hand: ['Spark Harvest'], p1Board: ['Swamp', 'Grizzly Bears', 'Hill Giant'], p2Board: ['Craw Wurm'], p1Library: lib, p2Library: lib });
    const a = castsOf(s, handCard(s, 'p1', 'Spark Harvest')).find((x) => nameOf(s, x.targets![0]!) === 'Craw Wurm')!;
    const asked = play(s, 'p1', a).state;
    expect(asked.pending!.candidates).toHaveLength(2);
    const off = play(asked, 'p1', { type: 'resolveChoice', choiceId: asked.pending!.id, selected: [] }).state;
    expect(off.players.p1.hand).toHaveLength(1);
    const giant = boardCard(asked, 'p1', 'Hill Giant').id;
    const done = settle(play(asked, 'p1', { type: 'resolveChoice', choiceId: asked.pending!.id, selected: [giant] }).state);
    expect(field(done, 'p1')).toEqual(['Swamp', 'Grizzly Bears']);
  });
  it('delve pays generic mana with graveyard cards', () => {
    const at = (n: number) => freshGame({ p1Hand: ['Gurmag Angler'], p1Graveyard: many(n, 'Mountain'), p1Board: many(2, 'Swamp'), p1Library: lib, p2Library: lib });
    const no = at(4);
    expect(castsOf(no, handCard(no, 'p1', 'Gurmag Angler'))).toHaveLength(0);
    const s = cast(at(6), 'Gurmag Angler');
    expect(field(s, 'p1')).toContain('Gurmag Angler');
    expect(s.players.p1.graveyard).toHaveLength(1);
  });
  it('emerge takes the sacrificed creature\'s mana value off the cost', () => {
    const s = freshGame({ p1Hand: ['Wretched Gryff'], p1Board: [...many(2, 'Island'), 'Hill Giant'], p1Library: lib, p2Library: lib });
    const done = cast(s, 'Wretched Gryff', (a) => a.way === 'Emerge');
    expect(field(done, 'p1')).toEqual(['Island', 'Island', 'Wretched Gryff']);
    expect(done.players.p1.hand).toHaveLength(1);
  });
  it('bargain, gift, offspring and squad do something only when chosen', () => {
    const at = () => freshGame({ p1Hand: ['Troublemaker Ouphe'], p1Board: [...many(2, 'Forest'), 'Ornithopter'], p2Board: ['Ornithopter'], p1Library: lib, p2Library: lib });
    expect(field(cast(at(), 'Troublemaker Ouphe', plain), 'p2')).toEqual(['Ornithopter']);
    expect(field(cast(at(), 'Troublemaker Ouphe', (a) => !!a.extra), 'p2')).toEqual([]);
    let s = freshGame({ p1Hand: ['Peerless Recycling'], p1Graveyard: ['Grizzly Bears', 'Hill Giant'], p1Board: many(2, 'Forest'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Peerless Recycling', (a) => !!a.extra?.includes('Gift'));
    expect(names(s, s.players.p1.hand)).toEqual(['Grizzly Bears', 'Hill Giant']);
    expect(s.players.p2.hand).toHaveLength(1);
    let o = freshGame({ p1Hand: ['Intrepid Rabbit'], p1Board: many(4, 'Plains'), p1Library: lib, p2Library: lib });
    o = cast(o, 'Intrepid Rabbit', (a) => !!a.extra);
    const baby = o.players.p1.battlefield.find((p) => p.isToken)!;
    expect(nameOf(o, baby.id)).toBe('Intrepid Rabbit');
    let q = freshGame({ p1Hand: ['Powder Ganger'], p1Board: many(7, 'Mountain'), p1Library: lib, p2Library: lib });
    q = cast(q, 'Powder Ganger', (a) => a.extra?.length === 2);
    expect(q.players.p1.battlefield.filter((p) => p.isToken)).toHaveLength(2);
  });
  it('teamwork taps creatures of enough total power', () => {
    const at = (bears: number) => freshGame({ p1Hand: ["Murdock's Crusade"], p1Board: [...many(2, 'Plains'), ...many(bears, 'Grizzly Bears')], p2Board: ['Craw Wurm', 'Orcish Oriflamme'], p1Library: lib, p2Library: lib });
    expect(castsOf(at(1), handCard(at(1), 'p1', "Murdock's Crusade")).some((a) => a.extra)).toBe(false);
    expect(field(cast(at(2), "Murdock's Crusade", plain), 'p2')).toHaveLength(1);
    const s = cast(at(2), "Murdock's Crusade", (a) => !!a.extra);
    expect(field(s, 'p2')).toEqual([]);
    expect(s.players.p1.battlefield.filter((p) => p.tapped)).toHaveLength(4);
  });
  it('multikicker counts, and entwine uses every mode', () => {
    let s = freshGame({ p1Hand: ['Wolfbriar Elemental'], p1Board: many(7, 'Forest'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Wolfbriar Elemental', (a) => a.extra?.length === 3);
    expect(s.players.p1.battlefield.filter((p) => p.isToken)).toHaveLength(3);
    let t = freshGame({ p1Hand: ['One Dozen Eyes'], p1Board: many(9, 'Forest'), p1Library: lib, p2Library: lib });
    t = cast(t, 'One Dozen Eyes', (a) => !!a.extra);
    expect(t.players.p1.battlefield.filter((p) => p.isToken)).toHaveLength(6);
  });
  it('spree and escalate charge for each mode', () => {
    const s = freshGame({ p1Hand: ['Insatiable Avarice'], p1Board: many(3, 'Swamp'), p1Library: lib, p2Library: lib });
    const sets = new Set(castsOf(s, handCard(s, 'p1', 'Insatiable Avarice')).map((a) => a.modes!.join()));
    expect([...sets].every((m) => m.length === 1)).toBe(true);
    expect(sets.size).toBeGreaterThan(0);
    const t = freshGame({ p1Hand: ['Borrowed Grace'], p1Board: [...many(3, 'Plains'), 'Grizzly Bears'], p1Library: lib, p2Library: lib });
    expect(castsOf(t, handCard(t, 'p1', 'Borrowed Grace')).every((a) => a.modes!.length === 1)).toBe(true);
  });
  it('overload, cleave and awaken change what the spell does', () => {
    let s = freshGame({ p1Hand: ['Cyclonic Rift'], p1Board: many(7, 'Island'), p2Board: ['Grizzly Bears', 'Hill Giant', 'Forest'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Cyclonic Rift', (a) => a.way === 'Overload');
    expect(field(s, 'p2')).toEqual(['Forest']);
    let c = freshGame({ p1Hand: ["Alchemist's Retrieval"], p1Board: many(2, 'Island'), p2Board: ['Hill Giant'], p1Library: lib, p2Library: lib });
    expect(castsOf(c, handCard(c, 'p1', "Alchemist's Retrieval")).every((a) => a.way === 'Cleave')).toBe(true);
    c = cast(c, "Alchemist's Retrieval");
    expect(field(c, 'p2')).toEqual([]);
    let w = freshGame({ p1Hand: ['Coastal Discovery'], p1Board: many(6, 'Island'), p1Library: lib, p2Library: lib });
    w = cast(w, 'Coastal Discovery', (a) => a.way === 'Awaken');
    w = until(w, (x) => x.turn === 2);
    const land = w.players.p1.battlefield.find((p) => p.plus1Counters === 4)!;
    expect(size(w, land)).toBe('4/4');
  });
  it('mana spent matters: converge, sunburst and adamant', () => {
    let s = freshGame({ p1Hand: ['Suntouched Myr'], p1Board: ['Plains', 'Plains', 'Island', 'Swamp'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Suntouched Myr');
    expect(size(s, boardCard(s, 'p1', 'Suntouched Myr'))).toBe('3/3');
    let a = freshGame({ p1Hand: ['Slaying Fire'], p1Board: many(3, 'Mountain'), p1Library: lib, p2Library: lib });
    a = cast(a, 'Slaying Fire', (x) => x.targets![0] === 'p2');
    expect(a.players.p2.life).toBe(16);
    let b = freshGame({ p1Hand: ['Slaying Fire'], p1Board: [...many(2, 'Mountain'), 'Forest'], p1Library: lib, p2Library: lib });
    b = cast(b, 'Slaying Fire', (x) => x.targets![0] === 'p2');
    expect(b.players.p2.life).toBe(17);
  });
  it('surge and prowl need something to have happened first', () => {
    const s = freshGame({ p1Hand: ['Boulder Salvo', 'Thieves\' Fortune'], p1Board: [...many(2, 'Mountain'), 'Island'], p2Board: ['Craw Wurm'], p1Library: lib, p2Library: lib });
    expect(castsOf(s, handCard(s, 'p1', 'Boulder Salvo'))).toHaveLength(0);
    s.turnFacts = { ...s.turnFacts, cast: { p1: 1 } };
    expect(castsOf(s, handCard(s, 'p1', 'Boulder Salvo')).some((a) => a.way === 'Surge')).toBe(true);
    expect(castsOf(s, handCard(s, 'p1', 'Thieves\' Fortune')).some((a) => a.way === 'Prowl')).toBe(false);
    s.turnFacts = { ...s.turnFacts, hit: { p1: ['Rogue'] } };
    expect(castsOf(s, handCard(s, 'p1', 'Thieves\' Fortune')).some((a) => a.way === 'Prowl')).toBe(true);
  });
  it('a lower price applies only to the right targets', () => {
    const s = freshGame({ p1Hand: ['Run Over'], p1Board: ['Forest', 'Forest', 'Grizzly Bears'], p2Board: ['Craw Wurm'], p1Library: lib, p2Library: lib });
    expect(castsOf(s, handCard(s, 'p1', 'Run Over')).length).toBeGreaterThan(0);
    s.players.p1.battlefield[0]!.tapped = true;
    expect(castsOf(s, handCard(s, 'p1', 'Run Over'))).toHaveLength(0);
  });
  it('a spell with a casting restriction is refused at other times', () => {
    const s = freshGame({ p1Hand: ['Illusory Angel', 'Opt'], p1Board: many(4, 'Island'), p1Library: lib, p2Library: lib });
    const angel = handCard(s, 'p1', 'Illusory Angel');
    expectRejected(s, 'p1', { type: 'castSpell', card: angel });
    const after = cast(s, 'Opt');
    expect(castsOf(after, angel)).toHaveLength(1);
  });
});

describe('attaching and attacking', () => {
  it('a bestowed creature is an Aura until the creature leaves', () => {
    let s = freshGame({ p1Hand: ['Nyxborn Rollicker', 'Doom Blade'], p1Board: [...many(2, 'Mountain'), ...many(2, 'Swamp'), 'Grizzly Bears'], p1Library: lib, p2Library: lib });
    s = cast(s, 'Nyxborn Rollicker', (a) => a.way === 'Bestow');
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('3/3');
    const aura = s.players.p1.battlefield.at(-1)!;
    expect(s.cardDefs[s.cardOf[aura.id]!]!.cardTypes).toEqual(['enchantment']);
    s = cast(s, 'Doom Blade');
    expect(size(s, boardCard(s, 'p1', 'Nyxborn Rollicker'))).toBe('1/1');
  });
  it('reconfigure attaches a creature and takes it off again', () => {
    let s = freshGame({ p1Board: [...many(2, 'Mountain'), 'Rabbit Battery', 'Grizzly Bears'], p1Library: lib, p2Library: lib });
    const id = boardCard(s, 'p1', 'Rabbit Battery').id;
    const use = (n: string): void => { const def = s.cardDefs[s.cardOf[id]!]!; s = settle(play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility' && a.permanent === id && def.activated![a.ability]!.name === n)!).state); };
    use('Reconfigure: attach');
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('3/3');
    expect(s.cardDefs[s.cardOf[id]!]!.cardTypes).not.toContain('creature');
    use('Reconfigure: unattach');
    expect(s.cardDefs[s.cardOf[id]!]!.cardTypes).toContain('creature');
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('2/2');
  });
  const attacking = (hand: string, lands: string[]): GameState => {
    const s = freshGame({ p1Hand: [hand], p1Board: [...lands, 'Grizzly Bears'], p1Library: lib, p2Library: lib, step: 'declareAttackers' });
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    return until(play(s, 'p1', { type: 'declareAttackers', attackers: [bear] }).state, (x) => x.step === 'declareBlockers' && x.priority === 'p1');
  };
  it('ninjutsu swaps an unblocked attacker for an attacking Ninja', () => {
    let s = attacking('Ninja of the Deep Hours', many(2, 'Island'));
    const ninja = handCard(s, 'p1', 'Ninja of the Deep Hours');
    s = settle(play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility' && a.permanent === ninja)!).state);
    s = until(s, (x) => x.step === 'main2' || x.turn === 2);
    expect(field(s, 'p1')).toEqual(['Island', 'Island', 'Ninja of the Deep Hours']);
    expect(s.players.p2.life).toBe(18);
    // The attacker came back and the Ninja's hit drew a card.
    expect(names(s, s.players.p1.hand)).toEqual(['Grizzly Bears', 'Mountain']);
  });
  it('sneak casts the card attacking', () => {
    let s = attacking('Foot Ninjas', many(4, 'Swamp'));
    s = cast(s, 'Foot Ninjas', (a) => a.way === 'Sneak');
    expect(s.players.p1.life).toBe(23);
    s = until(s, (x) => x.step === 'main2' || x.turn === 2);
    expect(s.players.p2.life).toBe(15);
  });
});

describe('the Computer', () => {
  const act = (s: GameState): GameState => {
    for (let i = 0; i < 60 && s.turn === 1 && s.phase === 'play'; i++) {
      const p = s.pending?.player ?? s.priority!;
      const a = p === 'p1' ? chooseBotAction(s, 'p1', 'hard')! : s.pending ? null : ({ type: 'pass' } as const);
      if (!a) return settle(s);
      const r = applyAction(s, p, a);
      if (!r.ok) throw new Error(`${JSON.stringify(a)}: ${r.error}`);
      s = r.state;
    }
    return s;
  };
  it('uses morph, foretell, suspend and alternative costs', () => {
    const run = (hand: string, board: string[], more: Partial<Parameters<typeof freshGame>[0]> = {}): GameState => act(freshGame({ p1Hand: [hand], p1Board: board, p1Library: lib, p2Library: lib, ...more }));
    expect(run('Krosan Colossus', many(3, 'Forest')).players.p1.battlefield.some((p) => p.faceDown)).toBe(true);
    expect(Object.values(run('Behold the Multiverse', many(2, 'Island')).players.p1.aside ?? {})[0]?.how).toBe('foretold');
    expect(Object.values(run('Durkwood Baloth', ['Forest']).players.p1.aside ?? {})[0]?.how).toBe('suspended');
    expect(field(run('Gurmag Angler', many(2, 'Swamp'), { p1Graveyard: many(6, 'Mountain') }), 'p1')).toContain('Gurmag Angler');
    expect(field(run('Spark Harvest', ['Swamp', 'Llanowar Elves'], { p2Board: ['Craw Wurm'] }), 'p2')).toEqual([]);
  });
});
