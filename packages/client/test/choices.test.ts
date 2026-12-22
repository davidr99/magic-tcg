// The step-by-step card menu must be able to reach every legal action.
import { describe, expect, it } from 'vitest';
import { getLegalActions } from '@magic-tcg/engine';
import { ALL_CARDS } from '@magic-tcg/cards';
import { freshGame } from '../../engine/test/scenario.js';
import { actionsFor, matching, nextTargets, wayLabel, waysOf, type CardAction } from '../src/choices.js';

/** Every action reachable by picking a way and then targets. */
function reachable(actions: CardAction[]): Set<string> {
  const out = new Set<string>();
  for (const way of waysOf(actions)) {
    const walk = (picked: string[]): void => {
      const next = nextTargets(way.actions, picked);
      if (next.length === 0) { const [a] = matching(way.actions, picked); if (a) out.add(JSON.stringify(a)); return; }
      for (const t of next) {
        const left = matching(way.actions, [...picked, t]);
        if (left.length === 1) out.add(JSON.stringify(left[0])); else walk([...picked, t]);
      }
    };
    walk([]);
  }
  return out;
}

describe('card menu', () => {
  it('reaches every way and target of every card, with a label', () => {
    const lands = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].flatMap((n) => [n, n]);
    const missing: string[] = [];
    // Loading the whole pool again for every card would take minutes.
    const cards = ALL_CARDS.filter((c) => c.name === 'Mountain');
    for (const def of ALL_CARDS) {
      const s = freshGame({ cards, p1Hand: [def.id, 'Mountain'], p1Board: [...lands, 'Grizzly Bears'], p2Board: ['Grizzly Bears', 'Bonesplitter'], p1Graveyard: ['Grizzly Bears', def.id] });
      const legal = getLegalActions(s, 'p1');
      for (const id of [s.players.p1.hand[0]!, s.players.p1.graveyard[1]!]) {
        const actions = actionsFor(legal, id);
        const got = reachable(actions);
        for (const a of actions) if (!got.has(JSON.stringify(a))) missing.push(`${def.name}: ${JSON.stringify(a)}`);
        const labels = waysOf(actions).map((w) => wayLabel(w.actions[0]!, def));
        if (labels.some((l) => !l || /undefined/.test(l)) || new Set(labels).size !== labels.length) missing.push(`${def.name}: labels ${labels.join(' | ')}`);
      }
    }
    expect(missing.length, missing.slice(0, 30).join('\n')).toBe(0);
  });

  it('names each loyalty ability of every planeswalker by its printed line', () => {
    const missing: string[] = [];
    for (const def of ALL_CARDS.filter((c) => c.cardTypes.includes('planeswalker'))) {
      const s = freshGame({ p1Board: [def.id, 'Grizzly Bears', 'Forest', 'Bonesplitter'], p2Board: ['Grizzly Bears', 'Craw Wurm', 'Bonesplitter'], p1Graveyard: ['Grizzly Bears'] });
      const perm = s.players.p1.battlefield[0]!;
      perm.counters = { loyalty: 12 };
      // "Target tapped creature" (Nahiri, Storm of Stone).
      s.players.p2.battlefield[0]!.tapped = true;
      const actions = actionsFor(getLegalActions(s, 'p1'), perm.id);
      const labels = waysOf(actions).map((w) => wayLabel(w.actions[0]!, def));
      const got = reachable(actions);
      if (!labels.length || !labels.every((l) => /^(?:X = \d+ — )?[+−]?(?:\d+|X): ./.test(l)) || new Set(labels).size !== labels.length || actions.some((a) => !got.has(JSON.stringify(a)))) missing.push(`${def.name}: ${labels.join(' | ')}`);
    }
    expect(missing).toEqual([]);
  });
});
