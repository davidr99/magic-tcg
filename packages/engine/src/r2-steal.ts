// Cards exiled for somebody else to play: which of them lie face down, and which creatures attacked this turn.
import { defOf } from './core.js';
import type { GameEvent, GameState, PlayerId } from './types.js';

/** Cards in exile that lie face down, and who may look at them ('': nobody). */
export function coverExiled(state: GameState, ids: readonly string[], looker: PlayerId | '', events: GameEvent[], from: number): void {
  for (const id of ids) if (state.players.p1.exile.includes(id) || state.players.p2.exile.includes(id)) (state.downExile ??= {})[id] = looker;
  // Nobody else learns what was exiled.
  for (let i = from; i < events.length; i++) { const e = events[i]!; if (e.type === 'cardsMoved' && e.to === 'exile') events[i] = { ...e, cards: [] }; }
}

const inExile = (state: GameState, id: string): boolean => state.players.p1.exile.includes(id) || state.players.p2.exile.includes(id);

/** A card that has left exile is no longer face down there, and no permanent holds it any more, even if it is exiled again later. */
export function uncoverGone(state: GameState): void {
  for (const p of ['p1', 'p2'] as const) for (const perm of [...state.players[p].battlefield, ...(state.players[p].phased ?? [])]) {
    for (const held of ['exiledUntilLeaves', 'handUntilLeaves'] as const) {
      const ids = perm[held];
      if (!ids?.some((id) => !inExile(state, id))) continue;
      const left = ids.filter((id) => inExile(state, id));
      if (left.length) perm[held] = left; else delete perm[held];
    }
  }
  for (const [by, ids] of Object.entries(state.linked ?? {})) {
    if (ids.every((id) => inExile(state, id))) continue;
    const left = ids.filter((id) => inExile(state, id));
    if (left.length) state.linked![by] = left; else delete state.linked![by];
  }
  if (!state.downExile) return;
  for (const id of Object.keys(state.downExile)) if (!inExile(state, id)) delete state.downExile[id];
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
