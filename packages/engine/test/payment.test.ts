// Which lands automatic payment taps.
import { describe, expect, it } from 'vitest';
import { choosePayment } from '../src/payment.js';
import { canPayMana, getLegalActions, type GameState } from '../src/index.js';
import { addCustom, boardCard, freshGame, handCard, play, reachStep } from './scenario.js';

const LIBRARY = Array<string>(20).fill('Mountain');
const game = (o: Parameters<typeof freshGame>[0]): GameState => freshGame({ p1Library: LIBRARY, p2Library: LIBRARY, ...o });
const name = (s: GameState, id: string) => s.cardDefs[s.cardOf[id]!]!.name;
const tapped = (s: GameState) => s.players.p1.battlefield.filter((x) => x.tapped).map((x) => name(s, x.id)).sort();
const castable = (s: GameState, card: string) => getLegalActions(s, 'p1').some((a) => a.type === 'castSpell' && a.card === handCard(s, 'p1', card));
const cast = (s: GameState, card: string) => play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'castSpell' && a.card === handCard(s, 'p1', card))!).state;

describe('automatic payment', () => {
  it('keeps the colour that another card in hand needs', () => {
    // Diamond Mare costs {2}.
    for (const p1Board of [['Mountain', 'Island', 'Forest'], ['Island', 'Forest', 'Mountain'], ['Forest', 'Mountain', 'Island']]) {
      const s = cast(game({ p1Board, p1Hand: ['Diamond Mare', 'Shock'] }), 'Diamond Mare');
      expect(tapped(s)).toEqual(['Forest', 'Island']);
    }
    const s = cast(game({ p1Board: ['Mountain', 'Island', 'Forest'], p1Hand: ['Diamond Mare', 'Opt'] }), 'Diamond Mare');
    expect(tapped(s)).toEqual(['Forest', 'Mountain']);
  });

  it('uses lands with one colour before those with two', () => {
    expect(tapped(cast(game({ p1Board: ['Dimir Guildgate', 'Island', 'Swamp'], p1Hand: ['Opt'] }), 'Opt'))).toEqual(['Island']);
    expect(tapped(cast(game({ p1Board: ['Dimir Guildgate', 'Island', 'Swamp'], p1Hand: ['Diamond Mare'] }), 'Diamond Mare'))).toEqual(['Island', 'Swamp']);
    // Two lands stay: for Counterspell, which costs more than Shock.
    const s = cast(game({ p1Board: ['Dimir Guildgate', 'Island', 'Swamp', 'Mountain'], p1Hand: ['Diamond Mare', 'Counterspell', 'Shock'] }), 'Diamond Mare');
    expect(tapped(s)).toEqual(['Mountain', 'Swamp']);
  });

  it('a land with one colour is kept when the other lands can do without it', () => {
    // The Plains has just one colour, but nothing else gives white.
    const s = game({ p1Board: ['Plains', 'Dimir Guildgate', 'Izzet Guildgate'], p1Hand: ['Swords to Plowshares', 'Opt', 'Sol Ring'], p2Board: ['Serra Angel'] });
    const after = cast(s, 'Sol Ring');
    expect(boardCard(after, 'p1', 'Plains').tapped).toBe(false);
    expect(tapped(after)).toHaveLength(1);
  });

  it('leaves as many cards castable together as it can', () => {
    let s = game({ p1Board: ['Plains', 'Island', 'Mountain', 'Forest', 'Swamp'], p1Hand: ['Diamond Mare', 'Shock', 'Opt', 'Giant Growth'] });
    s = cast(s, 'Diamond Mare');
    expect(tapped(s)).toEqual(['Plains', 'Swamp']);
  });

  it('does not keep mana for a sorcery when it is too late to cast it', () => {
    const mine = { p1Board: ['Forest', 'Mountain', 'Island'], p1Hand: ['Volcanic Hammer', 'Opt', 'Shock'] };
    const late = reachStep(game(mine), 'end');
    const cost = (s: GameState) => choosePayment(s, 'p1', '{1}')!.sources.map((x) => name(s, x));
    expect(cost(late)).toEqual(['Forest']);
    // Three mana, of which one goes: the Hammer could still be cast in the main phase, so its red mana and another stay.
    expect(cost(game({ ...mine, p1Hand: ['Volcanic Hammer'] }))).toEqual(['Forest']);
    expect(cost(reachStep(game({ p1Board: ['Mountain', 'Island'], p1Hand: ['Lava Axe', 'Opt'] }), 'end'))).toEqual(['Mountain']);
  });

  it('keeps mana for abilities, after the cards in hand', () => {
    const board = ['Mountain', 'Island', 'Forest'];
    const s = game({ p1Board: board });
    addCustom(s, 'p1', { name: 'Test Shade', cardTypes: ['creature'], power: 1, toughness: 1, activated: [{ cost: { mana: '{R}' }, effects: [{ kind: 'pump', target: 'self', power: 1, toughness: 0 }] }] } as Parameters<typeof addCustom>[2]);
    expect(choosePayment(s, 'p1', '{2}')!.sources.map((x) => name(s, x)).sort()).toEqual(['Forest', 'Island']);
  });

  it('keeps a land whose own ability needs it untapped', () => {
    for (const p1Board of [['Homeward Path', 'Island', 'Island', 'Island'], ['Island', 'Island', 'Island', 'Homeward Path']]) {
      const s = game({ p1Board, p1Hand: ['Diamond Mare'] });
      const pays = (cost: string) => choosePayment(s, 'p1', cost)!.sources.map((x) => name(s, x)).sort();
      expect(pays('{2}')).toEqual(['Island', 'Island']);
      expect(pays('{4}')).toEqual(['Homeward Path', 'Island', 'Island', 'Island']);
    }
    // Another card in hand comes first.
    const s = game({ p1Board: ['Homeward Path', 'Island', 'Mountain'], p1Hand: ['Opt', 'Shock'] });
    expect(choosePayment(s, 'p1', '{1}')!.sources.map((x) => name(s, x))).toEqual(['Homeward Path']);
  });

  it('taps creatures last, unless that keeps another card castable', () => {
    expect(tapped(cast(game({ p1Board: ['Llanowar Elves', 'Forest', 'Forest'], p1Hand: ['Giant Growth'], p2Board: [] }), 'Giant Growth'))).toEqual(['Forest']);
    const s = cast(game({ p1Board: ['Forest', 'Llanowar Elves', 'Island'], p1Hand: ['Diamond Mare', 'Opt'] }), 'Diamond Mare');
    expect(tapped(s)).toEqual(['Forest', 'Llanowar Elves']);
  });

  it('does not use up a Treasure while anything else will do', () => {
    const s = game({ p1Board: ['Island', 'Forest'], p1Hand: ['Opt'] });
    const treasure = addCustom(s, 'p1', { name: 'Test Treasure', cardTypes: ['artifact'], mana: { colors: ['any'], sacrifice: true } });
    expect(choosePayment(s, 'p1', '{1}')!.sources).toEqual([boardCard(s, 'p1', 'Forest').id]);
    // Not even to keep the Island for Opt.
    expect(choosePayment(s, 'p1', '{2}')!.sources).not.toContain(treasure);
    expect(choosePayment(s, 'p1', '{3}')!.sources).toContain(treasure);
  });

  it('taps a source of two mana only when both are needed', () => {
    const s = game({ p1Board: ['Sol Ring', 'Forest', 'Forest', 'Forest'], p1Hand: ['Giant Growth'] });
    const pays = (cost: string) => choosePayment(s, 'p1', cost)!.sources.map((x) => name(s, x)).sort();
    expect(pays('{1}')).toEqual(['Forest']);
    expect(pays('{2}')).toEqual(['Sol Ring']);
    expect(pays('{3}')).toEqual(['Forest', 'Sol Ring']);
  });

  it('leaves no mana over when that keeps the same cards castable', () => {
    const s = game({ p1Board: ['Sol Ring', 'Mountain', 'Mind Stone', 'Swamp', 'Golgari Guildgate', 'Birds of Paradise'], p1Hand: ['Grizzly Bears', 'Hostage Taker'] });
    expect(choosePayment(s, 'p1', '{1}{R}')!).toMatchObject({ pool: [] });
    // Half a Sol Ring is fine if it keeps the only Island.
    const t = game({ p1Board: ['Sol Ring', 'Island'], p1Hand: ['Opt'] });
    expect(choosePayment(t, 'p1', '{1}')!).toMatchObject({ sources: [boardCard(t, 'p1', 'Sol Ring').id], pool: ['C'] });
  });

  it('spends unspent mana first', () => {
    const s = game({ p1Board: ['Island', 'Mountain'], p1Hand: ['Shock'] });
    s.players.p1.mana = ['G'];
    const plan = choosePayment(s, 'p1', '{2}')!;
    expect([plan.sources.map((x) => name(s, x)), plan.pool]).toEqual([['Island'], []]);
  });

  it('pays whatever can be paid', () => {
    const s = game({ p1Board: ['Island', 'Dimir Guildgate', 'Mountain', 'Llanowar Elves', 'Sol Ring'], p1Hand: ['Opt', 'Shock', 'Counterspell'] });
    for (const cost of ['{U}{U}', '{1}{U}{B}', '{R}{G}{2}', '{3}{U}{R}{G}', '{4}{U}{R}{G}', '{2/U}{2/B}', '{U/R}{U/B}', '{G/P}{1}', '{W}', '{8}', '{0}', '{C}{C}', '{C}{1}{U}']) {
      const plan = choosePayment(s, 'p1', cost);
      expect(!!plan, cost).toBe(canPayMana(s, 'p1', cost));
    }
  });
});
