// Blocking rules beyond plain evasion: how many creatures must or may block, what must block, and what must be blocked.
import type { GameState, Keyword, Permanent, PlayerId } from './types.js';
import { canBlockNow, defOf, effectivePower, effectiveToughness, findPermanent, hasKeyword, keywordsOf, opponentOf, permMatches } from './core.js';
import { blockerBlockReason } from './legal.js';
import { paramQuery, paramsOf, protectsFrom } from './rules.js';

/** Damage a creature assigns in combat: its power, or its toughness when an effect says so. */
export function combatPower(state: GameState, perm: Permanent): number {
  return hasKeyword(state, perm, 'assignsToughness') ? effectiveToughness(state, perm) : effectivePower(state, perm);
}

/** The fewest creatures that may block it, if any do. */
export function blockFloor(state: GameState, attacker: Permanent): number {
  const kws = keywordsOf(state, attacker);
  return Math.max(kws.has('menace') ? 2 : 1, ...paramsOf(kws, 'minBlockers').map(Number));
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
  if (protectsFrom(a, [], defOf(state, blocker.id))) return 'That attacker has protection from the blocker';
  return null;
}

/**
 * The blocks with everything added that "must be blocked if able", "able to block it do so" and "blocks each combat if able" ask for.
 * Blocks that already do all they can come back unchanged.
 */
export function completeBlocks(state: GameState, blocks: Record<string, string>): Record<string, string> {
  let now = blocks;
  for (let i = 0; i < 6; i++) {
    const next = extendBlocks(state, now);
    if (next === now || JSON.stringify(next) === JSON.stringify(now)) break;
    now = next;
  }
  return now;
}

function extendBlocks(state: GameState, blocks: Record<string, string>): Record<string, string> {
  const { combat } = state;
  if (!combat) return blocks;
  const attackers = combat.attackers.map((id) => findPermanent(state, id)?.perm).filter((x): x is Permanent => !!x);
  const lures = attackers.filter((x) => hasKeyword(state, x, 'lure'));
  const wanted = attackers.filter((x) => hasKeyword(state, x, 'mustBeBlocked'));
  const mine = state.players[opponentOf(state.activePlayer)].battlefield.filter((x) => canBlockNow(state, x));
  const eager = mine.filter((x) => hasKeyword(state, x, 'mustBlock'));
  if (!lures.length && !wanted.length && !eager.length) return blocks;
  const out = { ...blocks };
  const on = (a: Permanent): string[] => Object.keys(out).filter((b) => out[b] === a.id);
  const able = (b: Permanent, a: Permanent): boolean => blockerBlockReason(state, b.id, a.id) === null && !hasKeyword(state, b, 'cantBlockAlone');
  /** Have these creatures block the attacker, with others if it takes more than one. */
  const assign = (a: Permanent, first: Permanent[]): void => {
    const cap = blockCap(state, a) ?? Infinity;
    const free = mine.filter((b) => !out[b.id] && !first.includes(b) && able(b, a));
    const now = on(a).length;
    const need = Math.max(0, blockFloor(state, a) - now - first.length);
    if (need > free.length) return;
    for (const b of [...first, ...free.slice(0, need)].slice(0, Math.max(0, cap - now))) out[b.id] = a.id;
  };
  for (const a of lures) {
    const all = mine.filter((b) => able(b, a) && !lures.some((l) => l.id === out[b.id]));
    // Creatures blocking something else are moved, unless too few would be left there.
    const movable = all.filter((b) => !out[b.id] || canLeave(state, out, out[b.id]!, wanted));
    if (movable.length) assign(a, movable);
  }
  for (const a of wanted) {
    if (on(a).length > 0) continue;
    const b = mine.find((x) => !out[x.id] && able(x, a)) ?? mine.find((x) => out[x.id] && !lures.some((l) => l.id === out[x.id]) && able(x, a) && canLeave(state, out, out[x.id]!, wanted));
    if (b) assign(a, [b]);
  }
  for (const b of eager) {
    if (out[b.id]) continue;
    for (const a of attackers) if (!out[b.id] && able(b, a) && on(a).length < (blockCap(state, a) ?? Infinity)) assign(a, [b]);
  }
  return out;
}

function canLeave(state: GameState, blocks: Record<string, string>, from: string, wanted: Permanent[]): boolean {
  const n = Object.values(blocks).filter((x) => x === from).length;
  const a = findPermanent(state, from)?.perm;
  if (!a) return true;
  if (n === 1) return !wanted.includes(a);
  return n - 1 >= blockFloor(state, a);
}

/** Must the defending player declare blocks rather than pass? */
export function mustDeclareBlocks(state: GameState, player: PlayerId): boolean {
  if (state.step !== 'declareBlockers' || !state.combat || state.combat.blocksDeclared || state.activePlayer === player || state.stack.length > 0) return false;
  return Object.keys(completeBlocks(state, {})).length > 0;
}

export function requiredBlockers(state: GameState): { mustBlock?: Record<string, string> } {
  const need = completeBlocks(state, {});
  return Object.keys(need).length ? { mustBlock: need } : {};
}
