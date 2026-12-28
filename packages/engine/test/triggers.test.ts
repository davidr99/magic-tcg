// Outcomes of the wider trigger events, combat requirements, payments, delayed effects and per-player effects.
import { describe, expect, it } from 'vitest';
import {
  applyAction, castBlockReason, effectivePower, effectiveToughness, getLegalActions, hasKeyword, type Action, type CardDef, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { CARDS_BY_ID, chooseBotAction } from '@magic-tcg/cards';
import { addPermanent, boardCard, expectRejected, freshGame, handCard, play, type ScenarioOptions } from './scenario.js';

const lands = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = lands(20, 'Mountain');
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]?.name ?? CARDS_BY_ID[s.cardOf[id]!]?.name ?? id;
const field = (s: GameState, p: PlayerId): string[] => s.players[p].battlefield.map((x) => nameOf(s, x.id));
const grave = (s: GameState, p: PlayerId): string[] => s.players[p].graveyard.map((x) => nameOf(s, x));
const hand = (s: GameState, p: PlayerId): string[] => s.players[p].hand.map((x) => nameOf(s, x));
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
const game = (o: ScenarioOptions): GameState => freshGame({ p1Library: lib, p2Library: lib, ...o });
const id = (s: GameState, p: PlayerId, name: string): string => boardCard(s, p, name).id;

/** Give both players something to respond with, so that the game stops at every step. */
function hold(s: GameState): GameState {
  for (const p of ['p1', 'p2'] as const) custom(s, p, { name: 'Idle', activated: [{ name: 'Wait', cost: { mana: '{0}' }, effects: [{ kind: 'gainLife', player: 'you', amount: 0 }] }] });
  return s;
}

type Answer = Partial<Extract<Action, { type: 'resolveChoice' }>> | null;
type Pick = (s: GameState) => Answer;
/** Resolve everything, answering choices with `pick` (default: yes / first / as many as allowed). */
function settle(s: GameState, pick: Pick = () => null): GameState {
  for (let i = 0; i < 90 && s.phase === 'play'; i++) {
    if (s.pending) {
      const c = s.pending;
      const own = pick(s) ?? (c.kind === 'cards' ? { selected: c.candidates!.slice(0, c.max).map((x) => x.instanceId) } : c.kind === 'yesNo' ? { yes: true } : { option: 0 });
      s = play(s, c.player, { type: 'resolveChoice', choiceId: c.id, ...own }).state;
    } else if (s.stack.length) s = play(s, s.priority!, { type: 'pass' }).state;
    else break;
  }
  return s;
}
const no: Pick = (s) => (s.pending!.kind === 'yesNo' ? { yes: false } : s.pending!.kind === 'cards' && s.pending!.min === 0 ? { selected: [] } : null);
type Cast = Extract<Action, { type: 'castSpell' }>;
function cast(s: GameState, name: string, how: (a: Cast) => boolean = () => true, pick?: Pick, p: PlayerId = 'p1'): GameState {
  const card = handCard(s, p, name);
  const a = getLegalActions(s, p).find((x): x is Cast => x.type === 'castSpell' && x.card === card && how(x));
  if (!a) throw new Error(`no such way to cast ${name}: ${castBlockReason(s, p, card)}`);
  return settle(play(s, p, a).state, pick);
}
function use(s: GameState, card: string, target?: string, pick?: Pick, p: PlayerId = 'p1'): GameState {
  const a = getLegalActions(s, p).find((x) => x.type === 'activateAbility' && x.permanent === card && (!target || x.targets?.[0] === target));
  if (!a) throw new Error('no such ability');
  return settle(play(s, p, a).state, pick);
}
/** Pass (declaring nothing) until `done`. */
function until(s: GameState, done: (s: GameState) => boolean, pick?: Pick): GameState {
  for (let i = 0; i < 90 && !done(s); i++) s = s.pending ? settle(s, pick) : play(s, s.priority!, { type: 'pass' }).state;
  if (!done(s)) throw new Error('never got there');
  return s;
}
const calm = (s: GameState): boolean => !s.pending && s.stack.length === 0;
function attack(s: GameState, names: string[], pick?: Pick, p: PlayerId = 'p1'): GameState {
  s = until(s, (x) => x.step === 'declareAttackers' && x.priority === p && calm(x));
  return settle(play(s, p, { type: 'declareAttackers', attackers: names.map((n) => id(s, p, n)) }).state, pick);
}
function toBlocks(s: GameState): GameState { return until(s, (x) => x.step === 'declareBlockers' && x.priority === 'p2' && calm(x)); }
function block(s: GameState, blocks: Record<string, string>, pick?: Pick): GameState {
  s = toBlocks(s);
  return settle(play(s, 'p2', { type: 'declareBlockers', blocks: Object.fromEntries(Object.entries(blocks).map(([b, a]) => [id(s, 'p2', b), id(s, 'p1', a)])) }).state, pick);
}
const afterCombat = (s: GameState, pick?: Pick): GameState => until(s, (x) => (x.step === 'main2' || x.phase !== 'play') && calm(x), pick);
/** To the first main phase of the next turn. */
function nextTurn(s: GameState, pick?: Pick): GameState { const t = s.turn; return until(s, (x) => x.turn > t && x.step === 'main1' && calm(x), pick); }

/** Put a made-up card on the battlefield. */
function custom(s: GameState, p: PlayerId, def: Partial<CardDef> & { name: string }): string {
  const card = `test:${def.name}`;
  s.cardDefs[card] = {
    id: card, manaCost: null, manaValue: 0, colors: [], typeLine: 'Enchantment', cardTypes: ['enchantment'], supertypes: [], subtypes: [], keywords: [], oracleText: '', ...def,
  } as CardDef;
  const inst = `c${s.nextInstance++}`;
  s.cardOf[inst] = card;
  s.players[p].battlefield.push({ id: inst, owner: p, controller: p, tapped: false, summoningSick: false, enteredTurn: s.turn, damage: 0, plus1Counters: 0, attachments: [] });
  return inst;
}

describe('trigger events', () => {
  it('an Aura becomes attached: to this creature, or to any creature you control', () => {
    for (const [host, made] of [['Bramble Elemental', 2], ['Siona, Captain of the Pyleas', 1], ['Brood Keeper', 1]] as const) {
      const start = game({ p1Hand: ['Rancor'], p1Board: [host, 'Forest', 'Forest'] });
      const s = cast(start, 'Rancor', (a) => a.targets?.[0] === id(start, 'p1', host));
      expect(s.players.p1.battlefield.filter((x) => x.isToken).length, host).toBe(made);
    }
    // Not when the Aura goes on another creature.
    const start = game({ p1Hand: ['Rancor'], p1Board: ['Bramble Elemental', 'Grizzly Bears', 'Forest', 'Forest'] });
    const s = cast(start, 'Rancor', (a) => a.targets?.[0] === id(start, 'p1', 'Grizzly Bears'));
    expect(s.players.p1.battlefield.some((x) => x.isToken)).toBe(false);
  });
  it('becomes tapped: by attacking, but not again when already tapped', () => {
    let s = game({ p1Board: ['Vampire Envoy'] });
    s = attack(s, ['Vampire Envoy']);
    expect(s.players.p1.life).toBe(21);
  });
  it('becomes untapped: waits for the upkeep and then resolves', () => {
    let s = game({ p2Board: ['Oreskos Sun Guide', 'Grizzly Bears'], p2Tapped: ['Oreskos Sun Guide'] });
    s = nextTurn(s);
    expect(s.players.p2.life).toBe(22);
  });
  it('becomes the target of a spell', () => {
    let s = game({ p1Hand: ['Giant Growth'], p1Board: ['Frost Walker', 'Forest'] });
    s = cast(s, 'Giant Growth', (a) => a.targets?.[0] === id(s, 'p1', 'Frost Walker'));
    expect(grave(s, 'p1').sort()).toEqual(['Frost Walker', 'Giant Growth']);
  });
  it('targeting an opponent or their things is a crime, once each turn', () => {
    let s = game({ p1Hand: ['Lightning Bolt', 'Lightning Bolt', 'Giant Growth'], p1Board: ['Raven of Fell Omens', ...lands(2, 'Mountain'), 'Forest'] });
    s = cast(s, 'Giant Growth', (a) => a.targets?.[0] === id(s, 'p1', 'Raven of Fell Omens'));
    expect(s.players.p1.life).toBe(20);
    s = cast(s, 'Lightning Bolt', (a) => a.targets?.[0] === 'p2');
    expect([s.players.p1.life, s.players.p2.life]).toEqual([21, 16]);
    s = cast(s, 'Lightning Bolt', (a) => a.targets?.[0] === 'p2');
    expect([s.players.p1.life, s.players.p2.life]).toEqual([21, 13]);
  });
  it('blocks a creature with flying, and only that', () => {
    let s = game({ p1Board: ['Wind Drake', 'Grizzly Bears'], p2Board: ['Snarespinner'] });
    let a = block(attack(s, ['Wind Drake']), { Snarespinner: 'Wind Drake' });
    expect(size(a, boardCard(a, 'p2', 'Snarespinner'))).toBe('3/3');
    a = block(attack(s, ['Grizzly Bears']), { Snarespinner: 'Grizzly Bears' });
    expect(size(a, boardCard(a, 'p2', 'Snarespinner'))).toBe('1/3');
    s = a;
  });
  it('becomes blocked by a creature refers to the blocker', () => {
    let s = game({ p1Board: ['Elven Warhounds'], p2Board: ['Grizzly Bears'] });
    s = block(attack(s, ['Elven Warhounds']), { 'Grizzly Bears': 'Elven Warhounds' });
    expect(field(s, 'p2')).toEqual([]);
    expect(nameOf(s, s.players.p2.library[0]!)).toBe('Grizzly Bears');
  });
  it('attacks and is not blocked: a card instead of damage', () => {
    const s = game({ p1Board: ['Ophidian'] });
    let a = afterCombat(attack(s, ['Ophidian']));
    expect([a.players.p1.hand.length, a.players.p2.life]).toEqual([1, 20]);
    a = afterCombat(attack(s, ['Ophidian'], no), no);
    expect([a.players.p1.hand.length, a.players.p2.life]).toEqual([0, 19]);
  });
  it('combat damage to a creature destroys that creature', () => {
    let s = game({ p1Board: ['Voracious Cobra'], p2Board: ['Colossal Dreadmaw'] });
    s = afterCombat(block(attack(s, ['Voracious Cobra']), { 'Colossal Dreadmaw': 'Voracious Cobra' }));
    expect(field(s, 'p1')).toEqual(['Voracious Cobra']);
    expect(field(s, 'p2')).toEqual([]);
  });
  it('dealing damage to several things at once is one event with the total', () => {
    let s = game({ p1Board: ['Horned Cheetah'], p2Board: ['Llanowar Elves', 'Elvish Mystic'] });
    s = attack(s, ['Horned Cheetah']);
    s = afterCombat(block(s, { 'Llanowar Elves': 'Horned Cheetah', 'Elvish Mystic': 'Horned Cheetah' }));
    expect(s.players.p1.life).toBe(22);
  });
  it('losing life counts damage, and all of it together', () => {
    let s = game({ p1Board: ['Exquisite Blood', 'Grizzly Bears', 'Wind Drake'], p1Life: 10 });
    s = afterCombat(attack(s, ['Grizzly Bears', 'Wind Drake']));
    expect([s.players.p1.life, s.players.p2.life]).toEqual([14, 16]);
  });
  it('noncombat damage only', () => {
    let s = game({ p1Hand: ['Lightning Bolt'], p1Board: ["Chandra's Spitfire", 'Grizzly Bears', 'Mountain'] });
    s = cast(s, 'Lightning Bolt', (a) => a.targets?.[0] === 'p2');
    expect(size(s, boardCard(s, 'p1', "Chandra's Spitfire"))).toBe('4/3');
    s = until(attack(s, ['Grizzly Bears']), (x) => x.step === 'endCombat' || x.step === 'main2');
    expect(size(s, boardCard(s, 'p1', "Chandra's Spitfire"))).toBe('4/3');
  });
  it('+1/+1 counters put on it, once each turn', () => {
    let s = game({ p1Hand: ['Battlegrowth', 'Battlegrowth'], p1Board: ['Dusk Legion Duelist', ...lands(2, 'Forest')] });
    const on = (a: Cast): boolean => a.targets?.[0] === id(s, 'p1', 'Dusk Legion Duelist');
    s = cast(s, 'Battlegrowth', on);
    s = cast(s, 'Battlegrowth', on);
    expect(s.players.p1.hand.length).toBe(1);
  });
  it('cycling triggers from the cycled card', () => {
    let s = game({ p1Hand: ['Renewed Faith'], p1Board: lands(2, 'Plains') });
    s = use(s, handCard(s, 'p1', 'Renewed Faith'));
    expect([s.players.p1.life, s.players.p1.hand.length]).toEqual([22, 1]);
  });
  it('cards leaving the graveyard', () => {
    let s = game({ p1Hand: ['Raise Dead'], p1Board: ['Spirit Mascot', 'Swamp'], p1Graveyard: ['Grizzly Bears'] });
    s = cast(s, 'Raise Dead');
    expect(boardCard(s, 'p1', 'Spirit Mascot').plus1Counters).toBe(1);
  });
  it('expending the fourth mana', () => {
    let s = game({ p1Hand: ['Hill Giant'], p1Board: ['Bark-Knuckle Boxer', ...lands(4, 'Mountain')] });
    s = cast(s, 'Hill Giant');
    expect(hasKeyword(s, boardCard(s, 'p1', 'Bark-Knuckle Boxer'), 'indestructible')).toBe(true);
  });
  it('the draw step of each player, unless the artifact is tapped', () => {
    let s = game({ p1Board: ['Howling Mine'] });
    s = nextTurn(s);
    expect(s.players.p2.hand.length).toBe(2);
    s = nextTurn(s);
    expect(s.players.p1.hand.length).toBe(2);
    boardCard(s, 'p1', 'Howling Mine').tapped = true;
    s = nextTurn(s);
    expect(s.players.p2.hand.length).toBe(3);
  });
  it("the upkeep of the enchanted permanent's controller", () => {
    let s = game({ p1Hand: ['Warp Artifact'], p1Board: lands(2, 'Swamp'), p2Board: ['Howling Mine'] });
    s = cast(s, 'Warp Artifact');
    s = nextTurn(s);
    expect([s.players.p1.life, s.players.p2.life]).toEqual([20, 19]);
    s = nextTurn(s);
    expect([s.players.p1.life, s.players.p2.life]).toEqual([20, 19]);
  });
  it('a card in the graveyard comes back in its upkeep', () => {
    let s = game({ p2Graveyard: ['Squee, Goblin Nabob'] });
    s = nextTurn(s);
    expect(hand(s, 'p2')).toContain('Squee, Goblin Nabob');
  });
  it('a state trigger goes off when its condition becomes true', () => {
    let s = game({ p1Hand: ['Unsummon'], p1Board: ['Emperor Crocodile', 'Grizzly Bears', 'Island'] });
    s = cast(s, 'Unsummon', (a) => a.targets?.[0] === id(s, 'p1', 'Grizzly Bears'));
    expect(field(s, 'p1')).toEqual(['Island']);
  });
  it('an enchantment that becomes a creature for good', () => {
    let s = game({ active: 'p2', p2Hand: ['Grizzly Bears', 'Grizzly Bears'], p2Board: lands(4, 'Forest'), p1Board: ['Opal Champion'] });
    s = cast(s, 'Grizzly Bears', () => true, undefined, 'p2');
    expect(size(s, boardCardByIndex(s))).toBe('3/3');
    s = nextTurn(s);
    expect(s.cardDefs[s.cardOf[boardCardByIndex(s).id]!]!.cardTypes).toEqual(['creature']);
  });
  it('one or more creatures: once for a combat, counting them', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Wind Drake'] });
    custom(s, 'p1', { name: 'Tally', triggers: [{ on: 'combatDamagePlayer', who: 'q:{"t":["creature"],"ctl":"you"}', batch: true, effects: [{ kind: 'gainLife', player: 'you', amount: 1, per: { n: 'event' } }] }] });
    s = afterCombat(attack(s, ['Grizzly Bears', 'Wind Drake']));
    expect(s.players.p1.life).toBe(22);
  });
  it('a creature it dealt damage to this turn dies', () => {
    let s = game({ p1Board: ['Sengir Vampire'], p2Board: ['Serra Angel', 'Grizzly Bears'], p1Hand: ['Lightning Bolt', 'Shock'] });
    for (const m of lands(2, 'Mountain')) addPermanent(s, 'p1', m);
    s = cast(s, 'Shock', (a) => a.targets?.[0] === id(s, 'p2', 'Grizzly Bears'));
    expect(boardCard(s, 'p1', 'Sengir Vampire').plus1Counters).toBe(0);
    s = afterCombat(block(attack(s, ['Sengir Vampire']), { 'Serra Angel': 'Sengir Vampire' }));
    expect(field(s, 'p2')).not.toContain('Serra Angel');

  });
});

function boardCardByIndex(s: GameState): Permanent { return s.players.p1.battlefield[0]!; }

describe('combat keywords and requirements', () => {
  it('flanking shrinks blockers without flanking', () => {
    let s = hold(game({ p1Board: ['Benalish Cavalry'], p2Board: ['Grizzly Bears'] }));
    s = block(attack(s, ['Benalish Cavalry']), { 'Grizzly Bears': 'Benalish Cavalry' });
    expect(size(s, boardCard(s, 'p2', 'Grizzly Bears'))).toBe('1/1');
  });
  it('rampage counts blockers beyond the first', () => {
    let s = game({ p1Board: ['Wolverine Pack'], p2Board: ['Llanowar Elves', 'Elvish Mystic', 'Grizzly Bears'] });
    s = block(attack(s, ['Wolverine Pack']), { 'Llanowar Elves': 'Wolverine Pack', 'Elvish Mystic': 'Wolverine Pack', 'Grizzly Bears': 'Wolverine Pack' });
    expect(size(s, boardCard(s, 'p1', 'Wolverine Pack'))).toBe('6/8');
  });
  it('mentor aims at an attacker with less power', () => {
    let s = game({ p1Board: ['Barging Sergeant', 'Grizzly Bears', 'Colossal Dreadmaw'] });
    s = attack(s, ['Barging Sergeant', 'Grizzly Bears', 'Colossal Dreadmaw']);
    expect(boardCard(s, 'p1', 'Grizzly Bears').plus1Counters).toBe(1);
    expect(boardCard(s, 'p1', 'Colossal Dreadmaw').plus1Counters).toBe(0);
  });
  it('training needs a stronger friend; dethrone the player with most life', () => {
    let s = attack(game({ p1Board: ['Gryff Rider', 'Colossal Dreadmaw'] }), ['Gryff Rider', 'Colossal Dreadmaw']);
    expect(boardCard(s, 'p1', 'Gryff Rider').plus1Counters).toBe(1);
    s = attack(game({ p1Board: ['Gryff Rider'] }), ['Gryff Rider']);
    expect(boardCard(s, 'p1', 'Gryff Rider').plus1Counters).toBe(0);
    s = attack(game({ p1Board: ['Enraged Revolutionary'] }), ['Enraged Revolutionary']);
    expect(boardCard(s, 'p1', 'Enraged Revolutionary').plus1Counters).toBe(1);
    s = attack(game({ p1Board: ['Enraged Revolutionary'], p2Life: 19 }), ['Enraged Revolutionary']);
    expect(boardCard(s, 'p1', 'Enraged Revolutionary').plus1Counters).toBe(0);
  });
  it('afflict drains when blocked, ingest exiles a card', () => {
    let s = game({ p1Board: ['Khenra Eternal'], p2Board: ['Grizzly Bears'] });
    s = block(attack(s, ['Khenra Eternal']), { 'Grizzly Bears': 'Khenra Eternal' });
    expect(s.players.p2.life).toBe(19);
    s = afterCombat(attack(game({ p1Board: ['Culling Drone'] }), ['Culling Drone']));
    expect(s.players.p2.exile.length).toBe(1);
  });
  it('mobilize makes attackers that are sacrificed at end of turn', () => {
    let s = attack(hold(game({ p1Board: ['Shock Brigade'] })), ['Shock Brigade']);
    expect(s.combat!.attackers.length).toBe(2);
    s = nextTurn(s);
    expect(field(s, 'p1')).toEqual(['Shock Brigade', 'Idle']);
  });
  it('exert: a choice as it attacks, paid for by staying tapped', () => {
    const start = game({ p1Board: ['Hooded Brawler'] });
    let s = attack(start, ['Hooded Brawler']);
    expect(size(s, boardCard(s, 'p1', 'Hooded Brawler'))).toBe('5/4');
    s = nextTurn(nextTurn(s));
    expect(boardCard(s, 'p1', 'Hooded Brawler').tapped).toBe(true);
    s = attack(start, ['Hooded Brawler'], () => ({ option: 1 }));
    expect(size(s, boardCard(s, 'p1', 'Hooded Brawler'))).toBe('3/2');
    s = nextTurn(nextTurn(s));
    expect(boardCard(s, 'p1', 'Hooded Brawler').tapped).toBe(false);
  });
  it('all creatures able to block it do so', () => {
    let s = hold(game({ p1Board: ['Taunting Elf', 'Colossal Dreadmaw'], p2Board: ['Grizzly Bears', 'Hill Giant'] }));
    s = toBlocks(attack(s, ['Taunting Elf', 'Colossal Dreadmaw']));
    expectRejected(s, 'p2', { type: 'pass' });
    expectRejected(s, 'p2', { type: 'declareBlockers', blocks: { [id(s, 'p2', 'Grizzly Bears')]: id(s, 'p1', 'Taunting Elf') } });
    expectRejected(s, 'p2', { type: 'declareBlockers', blocks: { [id(s, 'p2', 'Grizzly Bears')]: id(s, 'p1', 'Taunting Elf'), [id(s, 'p2', 'Hill Giant')]: id(s, 'p1', 'Colossal Dreadmaw') } });
    const bot = chooseBotAction(s, 'p2')!;
    expect(bot).toMatchObject({ type: 'declareBlockers' });
    s = play(s, 'p2', bot).state;
    expect(Object.values(s.combat!.blocks)).toEqual([id(s, 'p1', 'Taunting Elf'), id(s, 'p1', 'Taunting Elf')]);
  });
  it('blocks this turn if able; cannot block it this turn', () => {
    let s = game({ p1Board: ['Rampant Elephant', 'Forest', 'Grizzly Bears'], p2Board: ['Hill Giant'] });
    s = use(s, id(s, 'p1', 'Rampant Elephant'), id(s, 'p2', 'Hill Giant'));
    s = toBlocks(attack(s, ['Rampant Elephant', 'Grizzly Bears']));
    expectRejected(s, 'p2', { type: 'pass' });
    expectRejected(s, 'p2', { type: 'declareBlockers', blocks: { [id(s, 'p2', 'Hill Giant')]: id(s, 'p1', 'Grizzly Bears') } });
    block(s, { 'Hill Giant': 'Rampant Elephant' });
    s = hold(game({ p1Board: ['Duct Crawler', ...lands(2, 'Mountain')], p2Board: ['Hill Giant'] }));
    s = use(s, id(s, 'p1', 'Duct Crawler'), id(s, 'p2', 'Hill Giant'));
    s = toBlocks(attack(s, ['Duct Crawler']));
    expectRejected(s, 'p2', { type: 'declareBlockers', blocks: { [id(s, 'p2', 'Hill Giant')]: id(s, 'p1', 'Duct Crawler') } });
    play(s, 'p2', { type: 'pass' });
  });
  it("can't attack or block alone", () => {
    let s = game({ p1Board: ['Jackal Familiar', 'Grizzly Bears'], p2Board: ['Jackal Familiar', 'Hill Giant'] });
    s = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    expectRejected(s, 'p1', { type: 'declareAttackers', attackers: [id(s, 'p1', 'Jackal Familiar')] });
    s = toBlocks(attack(s, ['Jackal Familiar', 'Grizzly Bears']));
    expectRejected(s, 'p2', { type: 'declareBlockers', blocks: { [id(s, 'p2', 'Jackal Familiar')]: id(s, 'p1', 'Grizzly Bears') } });
    block(s, { 'Jackal Familiar': 'Grizzly Bears', 'Hill Giant': 'Grizzly Bears' });
  });
  it("can't attack unless the defending player controls an Island", () => {
    const s = game({ p1Board: ['Manta Ray', 'Island', 'Grizzly Bears'] });
    const t = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    expectRejected(t, 'p1', { type: 'declareAttackers', attackers: [id(t, 'p1', 'Manta Ray')] });
    addPermanent(s, 'p2', 'Island');
    attack(s, ['Manta Ray']);
  });
  it('limits on who can block it', () => {
    const tries = (attacker: string, blocker: string): boolean => {
      const s = toBlocks(attack(hold(game({ p1Board: [attacker], p2Board: [blocker] })), [attacker]));
      return applyAction(s, 'p2', { type: 'declareBlockers', blocks: { [id(s, 'p2', blocker)]: id(s, 'p1', attacker) } }).ok;
    };
    expect(tries('Treetop Scout', 'Grizzly Bears')).toBe(false);
    expect(tries('Treetop Scout', 'Wind Drake')).toBe(true);
    expect(tries('Wandering Wolf', 'Grizzly Bears')).toBe(true);
    expect(tries('Prehistoric Pet', 'Grizzly Bears')).toBe(false);
    expect(tries('Prehistoric Pet', 'Llanowar Elves')).toBe(true);
    expect(tries('Spire Tracer', 'Snarespinner')).toBe(true);
    expect(tries('Spire Tracer', 'Grizzly Bears')).toBe(false);
  });
  it('abilities only before attackers are declared', () => {
    const s = game({ p1Board: ['Shu Farmer', 'Grizzly Bears'] });
    expect(use(s, id(s, 'p1', 'Shu Farmer')).players.p1.life).toBe(21);
    const t = attack(s, ['Grizzly Bears']);
    expect(getLegalActions(t, 'p1').some((a) => a.type === 'activateAbility')).toBe(false);
  });
  it('removed from combat', () => {
    let s = game({ p1Board: ['Grizzly Bears'], p2Board: ['Labyrinth of Skophos', ...lands(4, 'Plains')] });
    s = attack(s, ['Grizzly Bears']);
    s = until(s, (x) => x.priority === 'p2');
    s = use(s, id(s, 'p2', 'Labyrinth of Skophos'), id(s, 'p1', 'Grizzly Bears'), undefined, 'p2');
    expect(afterCombat(s).players.p2.life).toBe(20);
  });
});

describe('payments, choices and delays', () => {
  it('sacrifice it unless you return an artifact', () => {
    const s = game({ p1Hand: ['Glint Hawk'], p1Board: ['Plains', 'Howling Mine'] });
    let a = cast(s, 'Glint Hawk');
    expect(field(a, 'p1').sort()).toEqual(['Glint Hawk', 'Plains']);
    expect(hand(a, 'p1')).toEqual(['Howling Mine']);
    a = cast(s, 'Glint Hawk', () => true, no);
    expect(field(a, 'p1').sort()).toEqual(['Howling Mine', 'Plains']);
  });
  it('each opponent sacrifices unless they pay', () => {
    const s = game({ p1Hand: ['Rishadan Footpad'], p1Board: lands(4, 'Island'), p2Board: ['Grizzly Bears', ...lands(2, 'Forest')] });
    let a = cast(s, 'Rishadan Footpad');
    expect(field(a, 'p2').length).toBe(3);
    expect(a.players.p2.battlefield.filter((x) => x.tapped).length).toBe(2);
    a = cast(s, 'Rishadan Footpad', () => true, no);
    expect(field(a, 'p2').length).toBe(2);
  });
  it('each player chooses in turn order, and pays with their own things', () => {
    let s = game({ p1Board: ['Bellowing Mauler', 'Grizzly Bears'], p2Board: ['Hill Giant'] });
    const asked: PlayerId[] = [];
    s = until(s, (x) => x.turn > 1 && x.step === 'main1' && calm(x), (x) => {
      asked.push(x.pending!.player);
      return x.pending!.player === 'p1' ? { selected: [id(x, 'p1', 'Grizzly Bears')] } : { selected: [] };
    });
    expect(asked).toEqual(['p1', 'p2']);
    expect([s.players.p1.life, s.players.p2.life]).toEqual([20, 16]);
    expect(field(s, 'p1')).toEqual(['Bellowing Mauler']);
  });
  it("a creature's controller may draw", () => {
    let s = game({ p1Hand: ['Shock'], p1Board: ['Fecundity', 'Mountain'], p2Board: ['Grizzly Bears'] });
    let who: PlayerId | null = null;
    s = cast(s, 'Shock', (a) => a.targets?.[0] === id(s, 'p2', 'Grizzly Bears'), (x) => { who = x.pending!.player; return null; });
    expect(who).toBe('p2');
    expect(s.players.p2.hand.length).toBe(1);
  });
  it('when you do: the target is chosen after paying', () => {
    const s = game({ p1Hand: ['Sparktongue Dragon'], p1Board: lands(8, 'Mountain'), p2Board: ['Grizzly Bears'] });
    let a = cast(s, 'Sparktongue Dragon', () => true, (x) => (x.pending!.kind === 'option' ? { option: x.pending!.options!.findIndex((o) => /Grizzly/.test(o)) } : null));
    expect(field(a, 'p2')).toEqual([]);
    a = cast(s, 'Sparktongue Dragon', () => true, no);
    expect(field(a, 'p2')).toEqual(['Grizzly Bears']);
  });
  it('tap or untap', () => {
    const s = game({ p1Hand: ['Twiddle'], p1Board: ['Island'], p2Board: ['Grizzly Bears'] });
    const at = (a: Cast): boolean => a.targets?.[0] === id(s, 'p2', 'Grizzly Bears');
    expect(boardCard(cast(s, 'Twiddle', at), 'p2', 'Grizzly Bears').tapped).toBe(true);
    expect(boardCard(cast(s, 'Twiddle', at, (x) => (x.pending!.kind === 'option' ? { option: 1 } : null)), 'p2', 'Grizzly Bears').tapped).toBe(false);
  });
  it('untap up to two lands', () => {
    let s = game({ p1Hand: ['Snap'], p1Board: lands(2, 'Island'), p2Board: ['Grizzly Bears'] });
    s = cast(s, 'Snap', () => true, (x) => ({ selected: x.players.p1.battlefield.map((y) => y.id) }));
    expect(s.players.p1.battlefield.every((x) => !x.tapped)).toBe(true);
  });
  it('destroyed at end of combat, after dealing damage', () => {
    let s = game({ p1Board: ['Grizzly Bears'], p2Board: ['Cinder Wall'] });
    s = afterCombat(block(attack(s, ['Grizzly Bears']), { 'Cinder Wall': 'Grizzly Bears' }));
    expect(field(s, 'p1')).toEqual([]);
    expect(field(s, 'p2')).toEqual([]);
  });
  it("target creature doesn't untap", () => {
    let s = game({ p1Board: ["Barl's Cage", ...lands(3, 'Island')], p2Board: ['Grizzly Bears'], p2Tapped: ['Grizzly Bears'] });
    s = nextTurn(use(s, id(s, 'p1', "Barl's Cage"), id(s, 'p2', 'Grizzly Bears')));
    expect(boardCard(s, 'p2', 'Grizzly Bears').tapped).toBe(true);
    s = nextTurn(nextTurn(s));
    expect(boardCard(s, 'p2', 'Grizzly Bears').tapped).toBe(false);
  });
  it('X is the cards in their hand minus four', () => {
    let s = game({ p1Board: ['Iron Maiden'], p2Hand: lands(6, 'Forest') });
    s = nextTurn(s);
    expect(s.players.p2.life).toBe(18);
  });
});

describe('conditions about the turn', () => {
  it('cast from hand', () => {
    const s = cast(game({ p1Hand: ['Coal Stoker'], p1Board: lands(4, 'Mountain') }), 'Coal Stoker');
    expect(JSON.stringify(s.players.p1.mana ?? [])).toContain('R');
  });
  it('a permanent left the battlefield under your control this turn', () => {
    let s = game({ p1Hand: ['Decommission', 'Unsummon'], p1Board: ['Grizzly Bears', 'Island', ...lands(3, 'Plains')], p2Board: ['Howling Mine'] });
    expect(cast(s, 'Decommission').players.p1.life).toBe(20);
    s = cast(s, 'Unsummon', (a) => a.targets?.[0] === id(s, 'p1', 'Grizzly Bears'));
    expect(cast(s, 'Decommission').players.p1.life).toBe(23);
  });
  it('did not attack this turn', () => {
    const s = game({ p1Board: ['Air Nomad Student'] });
    expect(boardCard(nextTurn(s), 'p1', 'Air Nomad Student').plus1Counters).toBe(1);
    expect(boardCard(nextTurn(attack(s, ['Air Nomad Student'])), 'p1', 'Air Nomad Student').plus1Counters).toBe(0);
  });
  it('an opponent controls more lands', () => {
    const s = game({ p1Board: ['Land Tax'], p1Library: ['Forest', 'Forest', 'Island', 'Plains', 'Hill Giant'], p2Board: ['Forest'] });
    s.activePlayer = 'p2'; s.priority = 'p2';
    expect(nextTurn(s).players.p1.hand.length).toBe(4);
  });
});

describe('loops', () => {
  it('a mandatory loop of triggers ends instead of hanging', () => {
    let s = game({ p1Hand: ['Renewed Faith'], p1Board: lands(3, 'Plains') });
    custom(s, 'p1', { name: 'Echo A', triggers: [{ on: 'gainLife', player: 'you', effects: [{ kind: 'gainLife', player: 'you', amount: 1 }] }] });
    s = cast(s, 'Renewed Faith');
    for (let i = 0; i < 2000 && s.stack.length; i++) s = play(s, s.priority!, { type: 'pass' }).state;
    expect(s.stack.length).toBe(0);
    expect(s.players.p1.life).toBeLessThan(300);
    expect(nextTurn(s).turn).toBe(2);
  });
});
