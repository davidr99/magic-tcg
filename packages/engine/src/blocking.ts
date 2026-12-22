// Blocking rules beyond plain evasion: how many creatures must or may block, what must block, and what must be blocked.
import type { GameState, Keyword, Permanent, PlayerId } from './types.js';
import { completeBlocks, requiredBlocks } from './block-rules.js';
import { defOf, effectivePower, effectiveToughness, hasKeyword, keywordsOf, opponentOf, permMatches } from './core.js';
import { paramQuery, paramsOf, protectsFrom } from './rules.js';

/** Damage a creature assigns in combat: its power, or its toughness when an effect says so. */
export function combatPower(state: GameState, perm: Permanent): number {
  return hasKeyword(state, perm, 'assignsToughness') ? effectiveToughness(state, perm) : effectivePower(state, perm);
}

/** The fewest creatures that may block it, if any do. */
export function blockFloor(state: GameState, attacker: Permanent): number {
  const kws = keywordsOf(state, attacker);
  return Math.max(kws.has('menace') ? 2 : 1, defOf(state, attacker.id).blockLimit?.min ?? 1, ...paramsOf(kws, 'minBlockers').map(Number));
}

/** The most creatures that may block it. */
export function blockCap(state: GameState, attacker: Permanent): number | undefined {
  const caps = paramsOf(keywordsOf(state, attacker), 'maxBlockers').map(Number);
  const own = defOf(state, attacker.id).blockLimit?.max;
  if (own !== undefined) caps.push(own);
  return caps.length ? Math.min(...caps) : undefined;
}

export function paramBlockReason(state: GameState, attacker: Permanent, blocker: Permanent, a: ReadonlySet<Keyword>, b: ReadonlySet<Keyword>): string | null {
  const byBlocker = (q: string): boolean => permMatches(state, blocker, paramQuery(q), attacker.controller, attacker.id);
  if (paramsOf(a, 'notBy').some(byBlocker) || paramsOf(a, 'onlyBy').some((q) => !byBlocker(q))) return 'That creature cannot block this attacker';
  if (paramsOf(b, 'cantBlock').some((q) => permMatches(state, attacker, paramQuery(q), blocker.controller, blocker.id))) return 'That creature cannot block this attacker';
  if (paramsOf(a, 'walk').some((q) => state.players[blocker.controller].battlefield.some((x) => defOf(state, x.id).cardTypes.includes('land') && permMatches(state, x, paramQuery(q), blocker.controller, x.id)))) return 'That attacker has landwalk';
  if (protectsFrom(a, [], defOf(state, blocker.id))) return 'That attacker has protection from the blocker';
  return null;
}

/** Must the defending player declare blocks rather than pass? */
export function mustDeclareBlocks(state: GameState, player: PlayerId): boolean {
  if (state.step !== 'declareBlockers' || !state.combat || state.combat.blocksDeclared || state.activePlayer === player || state.stack.length > 0) return false;
  return requiredBlocks(state, player, {}) !== null;
}

export function requiredBlockers(state: GameState): { mustBlock?: Record<string, string> } {
  const need = completeBlocks(state, opponentOf(state.activePlayer), {});
  return Object.keys(need).length ? { mustBlock: need } : {};
}
