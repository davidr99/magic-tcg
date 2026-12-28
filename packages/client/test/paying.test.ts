// Paying by hand: what the player picked waits for its mana, then goes ahead unchanged.
import { describe, expect, it } from 'vitest';
import { applyAction, getLegalActions, type Action, type GameState } from '@magic-tcg/engine';
import { freshGame } from '../../engine/test/scenario.js';
import { actionsFor, waysOf, type CardAction } from '../src/choices.js';
import { heldAction, holdFor, loadAutoPay, toPayOf, withoutCost } from '../src/paying.js';

const act = (s: GameState, a: Action): GameState => {
  const r = applyAction(s, 'p1', a);
  if (!r.ok) throw new Error(r.error);
  return r.state;
};
const byHand = (p1Hand: string[], p1Board: string[]) => act(freshGame({ p1Hand, p1Board, p2Board: ['Grizzly Bears', 'Serra Angel'] }), { type: 'autoPay', on: false });
const cast = (s: GameState, card: string) => actionsFor(getLegalActions(s, 'p1'), card);
const tap = (s: GameState, name: string): GameState => {
  const a = getLegalActions(s, 'p1').find((x) => x.type === 'tapForMana' && s.cardDefs[s.cardOf[x.permanent]!]!.name === name);
  if (!a) throw new Error(`cannot tap ${name}`);
  return act(s, a);
};

describe('paying by hand', () => {
  it('holds a spell with its target until its mana is there', () => {
    let s = byHand(['Murder'], ['Swamp', 'Swamp', 'Island', 'Island']);
    const card = s.players.p1.hand[0]!;
    const [first, second] = cast(s, card);
    expect(toPayOf(second!)).toEqual({ cost: '{1}{B}{B}', short: true });
    const held = holdFor(second!, '{1}{B}{B}', 'now');
    expect(held.card).toBe(card);
    for (const land of ['Island', 'Island', 'Swamp']) {
      s = tap(s, land);
      expect(toPayOf(heldAction(getLegalActions(s, 'p1'), held)!)?.short).toBe(true);
    }
    s = tap(s, 'Swamp');
    const ready = heldAction(getLegalActions(s, 'p1'), held)!;
    expect(toPayOf(ready)).toBeUndefined();
    expect(ready).toMatchObject({ targets: (second as { targets: string[] }).targets });
    expect(ready).not.toMatchObject({ targets: (first as { targets: string[] }).targets });
    s = act(s, ready);
    expect(s.players.p2.battlefield.map((p) => p.id)).toEqual((first as { targets: string[] }).targets);
  });
  it('is gone when the mana was spent on something else', () => {
    let s = byHand(['Murder', 'Shock'], ['Swamp', 'Swamp', 'Mountain']);
    const [murder, shock] = s.players.p1.hand as [string, string];
    const held = holdFor(cast(s, murder)[0]!, '{1}{B}{B}', 'now');
    s = tap(s, 'Mountain');
    s = act(s, cast(s, shock)[0]!);
    expect(heldAction(getLegalActions(s, 'p1'), held)).toBeUndefined();
  });
  it('lets creatures pay the rest of a convoke spell', () => {
    let s = byHand(['Conclave Tribunal'], ['Plains', 'Plains', 'Plains', 'Grizzly Bears']);
    const held = holdFor(cast(s, s.players.p1.hand[0]!)[0]!, '{3}{W}', 'now');
    for (let i = 0; i < 3; i++) s = tap(s, 'Plains');
    const waiting = heldAction(getLegalActions(s, 'p1'), held)!;
    expect(toPayOf(waiting)).toEqual({ cost: '{3}{W}' });
    s = act(s, withoutCost(waiting));
    expect(s.players.p1.battlefield.filter((p) => p.tapped)).toHaveLength(4);
  });
  it('shows the same menu as automatic payment', () => {
    const board = ['Mountain', 'Mountain', 'Mountain', 'Mountain'];
    const auto = freshGame({ p1Hand: ['Blaze'], p1Board: board });
    const ways = (s: GameState) => waysOf(cast(s, s.players.p1.hand[0]!) as CardAction[]).map((w) => w.key);
    expect(ways(act(auto, { type: 'autoPay', on: false }))).toEqual(ways(auto));
  });
  it('pays automatically unless it was switched off', () => {
    expect(loadAutoPay()).toBe(true);
  });
});
