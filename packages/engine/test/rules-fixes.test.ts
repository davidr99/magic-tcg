// Regression tests for rules fixes: optional ETB targets, target re-checks on resolution,
// {T}-cost mana sources, dies triggers on sacrifice and 0-power fights.
import { describe, expect, it } from 'vitest';
import {
  activationBlockReason, castBlockReason, getLegalActions, type CardDef, type GameState, type PlayerId,
} from '../src/index.js';
import { CARDS_BY_ID } from '@magic-tcg/cards';
import { boardCard, freshGame, handCard, play, resolveStack } from './scenario.js';

const nameOf = (s: GameState, id: string) => CARDS_BY_ID[s.cardOf[id]!]?.name ?? s.cardDefs[s.cardOf[id]!]?.name ?? id;
const library = (n = 12) => Array<string>(n).fill('Mountain');

/** Put a custom (test-only) card definition onto a player's battlefield. */
function addCustomPermanent(s: GameState, player: PlayerId, def: CardDef, opts: { sick?: boolean } = {}): string {
  s.cardDefs[def.id] = def;
  const id = `c${s.nextInstance++}`;
  s.cardOf[id] = def.id;
  s.players[player].battlefield.push({
    id, owner: player, controller: player, tapped: false, summoningSick: !!opts.sick, enteredTurn: s.turn,
    damage: 0, plus1Counters: 0, attachments: [],
  });
  return id;
}

const creature = (id: string, extra: Partial<CardDef>): CardDef => ({
  id, name: id, manaCost: '{G}', manaValue: 1, colors: ['G'], typeLine: 'Creature — Test', cardTypes: ['creature'],
  supertypes: [], subtypes: ['Test'], keywords: [], oracleText: '', power: 1, toughness: 1, ...extra,
});

describe('optional ETB targets', () => {
  it('Gravedigger can be cast with no creature card in the graveyard and simply enters', () => {
    let s = freshGame({ p1Hand: ['Gravedigger'], p1Board: Array(4).fill('Swamp'), p1Graveyard: ['Lightning Bolt'] });
    const gd = handCard(s, 'p1', 'Gravedigger');
    expect(castBlockReason(s, 'p1', gd)).toBeNull();
    const casts = getLegalActions(s, 'p1').filter((a) => a.type === 'castSpell' && a.card === gd);
    expect(casts).toEqual([{ type: 'castSpell', card: gd }]);
    s = resolveStack(play(s, 'p1', { type: 'castSpell', card: gd }).state);
    expect(s.players.p1.battlefield.map((p) => nameOf(s, p.id))).toContain('Gravedigger');
    expect(s.players.p1.hand).toEqual([]);
  });

  it("Man-o'-War can be cast onto an empty board", () => {
    let s = freshGame({ p1Hand: ["Man-o'-War"], p1Board: ['Island', 'Island', 'Island'] });
    const mow = handCard(s, 'p1', "Man-o'-War");
    s = resolveStack(play(s, 'p1', { type: 'castSpell', card: mow }).state);
    expect(boardCard(s, 'p1', "Man-o'-War")).toBeTruthy();
  });

  it('still requires a target when one exists', () => {
    const s = freshGame({ p1Hand: ["Man-o'-War"], p1Board: ['Island', 'Island', 'Island'], p2Board: ['Grizzly Bears'] });
    const mow = handCard(s, 'p1', "Man-o'-War");
    const casts = getLegalActions(s, 'p1').filter((a) => a.type === 'castSpell' && a.card === mow);
    expect(casts.every((a) => a.type === 'castSpell' && a.targets?.length === 1)).toBe(true);
  });
});

describe('targets are re-checked on resolution', () => {
  it('a spell whose only target is gone fizzles and none of its effects happen (Zap does not draw)', () => {
    let s = freshGame({
      p1Hand: ['Zap'], p1Board: ['Mountain', 'Mountain', 'Mountain'], p1Library: library(),
      p2Hand: ['Unsummon'], p2Board: ['Island', 'Grizzly Bears'], turn: 2,
    });
    const bears = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Zap'), targets: [bears] }).state;
    expect(s.priority).toBe('p2');
    const r = play(s, 'p2', { type: 'castSpell', card: handCard(s, 'p2', 'Unsummon'), targets: [bears] });
    s = resolveStack(r.state);
    const allEvents = r.events;
    expect(s.players.p2.hand.map((id) => nameOf(s, id))).toEqual(['Grizzly Bears']);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(['Zap']);
    expect(s.players.p1.hand).toEqual([]); // no card drawn
    expect(allEvents.some((e) => e.type === 'spellFizzled')).toBe(true);
  });

  it('a multi-target spell still resolves for its remaining legal target (Agony Warp)', () => {
    let s = freshGame({
      p1Hand: ['Agony Warp'], p1Board: ['Island', 'Swamp'],
      p2Hand: ['Unsummon'], p2Board: ['Island', 'Grizzly Bears', 'Grizzly Bears'], turn: 2,
    });
    const [b1, b2] = s.players.p2.battlefield.filter((p) => nameOf(s, p.id) === 'Grizzly Bears').map((p) => p.id);
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Agony Warp'), targets: [b1!, b2!] }).state;
    s = resolveStack(play(s, 'p2', { type: 'castSpell', card: handCard(s, 'p2', 'Unsummon'), targets: [b1!] }).state);
    // b1 went back to hand; b2 still got its part of the spell.
    expect(s.players.p2.hand.map((id) => nameOf(s, id))).toEqual(['Grizzly Bears']);
    const stillThere = s.players.p2.battlefield.find((p) => p.id === b2);
    const b2Died = s.players.p2.graveyard.includes(b2!);
    expect(!!stillThere || b2Died).toBe(true);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(['Agony Warp']);
  });

  it('an Aura whose target left the battlefield goes to the graveyard', () => {
    let s = freshGame({
      p1Hand: ['Pacifism'], p1Board: ['Plains', 'Plains'],
      p2Hand: ['Unsummon'], p2Board: ['Island', 'Grizzly Bears'], turn: 2,
    });
    const bears = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Pacifism'), targets: [bears] }).state;
    s = resolveStack(play(s, 'p2', { type: 'castSpell', card: handCard(s, 'p2', 'Unsummon'), targets: [bears] }).state);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(['Pacifism']);
    expect(s.players.p1.battlefield.some((p) => nameOf(s, p.id) === 'Pacifism')).toBe(false);
  });
});

describe('activated abilities', () => {
  it('a creature cannot tap itself for mana to pay an ability that also has {T} in its cost', () => {
    const elf = creature('test:elf-sage', {
      mana: { colors: ['G'] },
      activated: [{ name: 'Study', cost: { mana: '{G}', tap: true }, effects: [{ kind: 'draw', player: 'you', count: 1 }] }],
    });
    let s = freshGame({ p1Library: library() });
    const id = addCustomPermanent(s, 'p1', elf);
    expect(activationBlockReason(s, 'p1', id, 0)).toMatch(/Not enough mana/);
    s.players.p1.battlefield.push({
      id: 'cForest', owner: 'p1', controller: 'p1', tapped: false, summoningSick: false, enteredTurn: 1, damage: 0, plus1Counters: 0, attachments: [],
    });
    s.cardOf.cForest = Object.values(CARDS_BY_ID).find((c) => c.name === 'Forest')!.id;
    s.cardDefs[s.cardOf.cForest] = CARDS_BY_ID[s.cardOf.cForest]!;
    expect(activationBlockReason(s, 'p1', id, 0)).toBeNull();
    s = resolveStack(play(s, 'p1', { type: 'activateAbility', permanent: id, ability: 0 }).state);
    expect(s.players.p1.hand).toHaveLength(1);
    expect(s.players.p1.battlefield.find((p) => p.id === 'cForest')!.tapped).toBe(true);
  });

  it('a creature sacrificed as a cost triggers its dies ability', () => {
    const martyr = creature('test:martyr', {
      dies: [{ kind: 'draw', player: 'you', count: 1 }],
      activated: [{ name: 'Sacrifice', cost: { sacrifice: true }, effects: [{ kind: 'gainLife', player: 'you', amount: 2 }] }],
    });
    let s = freshGame({ p1Library: library() });
    const id = addCustomPermanent(s, 'p1', martyr);
    s = resolveStack(play(s, 'p1', { type: 'activateAbility', permanent: id, ability: 0 }).state);
    expect(s.players.p1.hand).toHaveLength(1);
    expect(s.players.p1.life).toBe(22);
  });
});

describe('fight', () => {
  it('a 0-power deathtouch creature deals no damage when it fights', () => {
    const viper = creature('test:viper', { power: 0, toughness: 4, keywords: ['deathtouch'] });
    let s = freshGame({ p1Hand: ['Prey Upon'], p1Board: ['Forest'], p2Board: ['Grizzly Bears'] });
    const v = addCustomPermanent(s, 'p1', viper);
    const bears = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = resolveStack(play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Prey Upon'), targets: [v, bears] }).state);
    expect(boardCard(s, 'p2', 'Grizzly Bears').damage).toBe(0);
    expect(s.players.p1.battlefield.find((p) => p.id === v)!.damage).toBe(2);
  });
});
