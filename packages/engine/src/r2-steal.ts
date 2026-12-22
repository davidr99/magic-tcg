// Cards exiled for somebody else to play: which of them lie face down, and which creatures attacked this turn.
import { defOf } from './core.js';
import type { GameEvent, GameState, PlayerId } from './types.js';

/** Cards in exile that lie face down, and who may look at them ('': nobody). */
export function coverExiled(state: GameState, ids: readonly string[], looker: PlayerId | '', events: GameEvent[], from: number): void {
  for (const id of ids) if (state.players.p1.exile.includes(id) || state.players.p2.exile.includes(id)) (state.downExile ??= {})[id] = looker;
  // Nobody else learns what was exiled.
  for (let i = from; i < events.length; i++) { const e = events[i]!; if (e.type === 'cardsMoved' && e.to === 'exile') events[i] = { ...e, cards: [] }; }
}

/** A card that has left exile is no longer face down there. */
export function uncoverGone(state: GameState): void {
  if (!state.downExile) return;
  for (const id of Object.keys(state.downExile)) if (!state.players.p1.exile.includes(id) && !state.players.p2.exile.includes(id)) delete state.downExile[id];
  if (!Object.keys(state.downExile).length) delete state.downExile;
}

/** Remember which kinds of creatures attacked this turn. */
export function noteAttackers(state: GameState, attackers: readonly string[]): void {
  const all = new Set(state.turnFacts?.attackedAs ?? []);
  for (const id of attackers) {
    const def = defOf(state, id);
    for (const st of def.subtypes) all.add(st);
    if (def.keywords.includes('changeling')) all.add('*');
  }
  if (all.size) (state.turnFacts ??= {}).attackedAs = [...all];
}
