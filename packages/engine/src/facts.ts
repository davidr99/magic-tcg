// Running counts of what each player did this turn, for "as long as you've drawn two or more cards this turn" and the like.
import type { GameEvent, GameState, PlayerId, TurnFact } from './types.js';
import { defOf } from './core.js';

export function factOf(state: GameState, f: TurnFact, player: PlayerId): number {
  return state.turnFacts?.counts?.[`${f}:${player}`] ?? 0;
}

function add(state: GameState, f: TurnFact, player: PlayerId, n = 1): void {
  const counts = ((state.turnFacts ??= {}).counts ??= {});
  const key = `${f}:${player}`;
  counts[key] = (counts[key] ?? 0) + n;
}

/** Called once for every event, as triggers are collected. */
export function recordFact(state: GameState, e: GameEvent): void {
  switch (e.type) {
    case 'spellCast': {
      const types = state.cardDefs[e.card]?.cardTypes ?? [];
      add(state, 'cast', e.player);
      add(state, types.includes('creature') ? 'castCreature' : 'castNoncreature', e.player);
      if (types.includes('instant') || types.includes('sorcery')) add(state, 'castInstantSorcery', e.player);
      break;
    }
    case 'cardsDrawn': add(state, 'drawn', e.player, e.count); break;
    case 'lifeGained': add(state, 'gained', e.player, e.amount); break;
    case 'lifeLost': add(state, 'lost', e.player, e.amount); break;
    case 'damageDealt': if (e.target === 'p1' || e.target === 'p2') add(state, 'lost', e.target, e.amount); break;
    case 'cardDiscarded': add(state, 'discarded', e.player); break;
    case 'attacked': add(state, 'attackers', e.player, e.attackers.length); break;
    case 'permanentEntered': add(state, 'entered', e.player); break;
    case 'permanentLeft':
      add(state, 'left', e.controller);
      if (e.reason === 'sacrifice') add(state, 'sacrificed', e.controller);
      if (e.to === 'graveyard' && (state.left?.[e.permanentId]?.creature ?? defOf(state, e.permanentId).cardTypes.includes('creature'))) add(state, 'died', e.controller);
      break;
    default: break;
  }
}
