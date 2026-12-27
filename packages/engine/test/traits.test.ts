// What the view says about permanents that look alike but are not: `traits`.
import { describe, expect, it } from 'vitest';
import { getLegalActions, getPlayerView, type GameState } from '../src/index.js';
import { freshGame, play, resolveStack } from './scenario.js';

const LIBRARY = Array<string>(20).fill('Forest');
const game = (o: Parameters<typeof freshGame>[0]): GameState => freshGame({ p1Library: LIBRARY, p2Library: LIBRARY, ...o });
const traits = (s: GameState, p: 'p1' | 'p2' = 'p1') => getPlayerView(s, 'p2').players[p].battlefield.map((x) => x.traits);
const cast = (s: GameState, name: string, target: string): GameState => {
  const hand = getPlayerView(s, 'p1').players.p1.hand!;
  const a = getLegalActions(s, 'p1').find((x) => x.type === 'castSpell' && x.targets?.[0] === target && getPlayerView(s, 'p1').defs[hand.find((c) => c.instanceId === x.card)!.cardId]?.name === name);
  if (!a) throw new Error(`cannot cast ${name}`);
  return resolveStack(play(s, 'p1', a).state);
};

describe('traits of a permanent', () => {
  it('says nothing about ordinary permanents, whatever they did before', () => {
    const s = game({ p1Board: ['Grizzly Bears', 'Grizzly Bears', 'Forest', 'Sol Ring'] });
    Object.assign(s.players.p1.battlefield[0]!, { dealt: true, fought: 'attacked', attackedTurn: 1, lastAttack: 1, wasCast: 'hand', spent: 'GG', stamp: 7 });
    expect(traits(s)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('tells permanents apart that will play differently', () => {
    const s = game({ p1Board: Array<string>(5).fill('Grizzly Bears') });
    const [, shield, stunned, used, doomed] = s.players.p1.battlefield;
    shield!.regen = 1;
    stunned!.stunned = true;
    used!.abilityUses = { a0: 1 };
    s.delayed = [{ controller: 'p1', source: 'x', effects: [], targets: [], subject: doomed!.id, at: 'endStep' as never }];
    const t = traits(s);
    expect(t[0]).toBeUndefined();
    expect(new Set(t).size).toBe(5);
  });

  it('gives the same traits to equal changes from different spells', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Grizzly Bears', 'Grizzly Bears', ...Array<string>(4).fill('Forest')], p1Hand: ['Giant Growth', 'Giant Growth'] });
    const [a, b] = s.players.p1.battlefield.map((x) => x.id);
    s = cast(cast(s, 'Giant Growth', a!), 'Giant Growth', b!);
    const t = traits(s);
    expect(t[0]).toBeTruthy();
    expect(t[1]).toBe(t[0]);
    expect(t[2]).toBeUndefined();
  });

  it('makes a permanent that holds an exiled card one of a kind', () => {
    const s = game({ p1Board: ['Banisher Priest', 'Banisher Priest', 'Banisher Priest'], p2Exile: ['Forest', 'Island'] });
    const [a, b] = s.players.p1.battlefield;
    a!.exiledUntilLeaves = [s.players.p2.exile[0]!];
    b!.exiledUntilLeaves = [s.players.p2.exile[1]!];
    const t = traits(s);
    expect(t[0]).toBeTruthy();
    expect(t[1]).toBeTruthy();
    expect(t[0]).not.toBe(t[1]);
    expect(t[2]).toBeUndefined();
  });

  it('gives nothing away about face-down permanents', () => {
    const s = game({ p1Board: ['Grizzly Bears'] });
    Object.assign(s.players.p1.battlefield[0]!, { faceDown: 'morph', trueCard: 'x', animatedFrom: 'x' });
    expect(traits(s)).toEqual([undefined]);
  });
});
