// "Blocks if able", "must be blocked if able" and "all creatures able to block it do so".
import type { GameState, PlayerId, Query } from './types.js';
import { blockCap, blockFloor } from './blocking.js';
import { canBlockNow, findPermanent, keywordsOf, permMatches } from './core.js';
import { paramsOf } from './rules.js';
import { blockerBlockReason } from './legal.js';
import { blockTaxOf, maxBlockers } from './r2-rules.js';

type Blocks = Record<string, string>;

/**
 * Blocks that still have to be added to `blocks` (blocker, attacker) because some creature must block
 * or be blocked; null when every requirement that can be met is met.
 */
export function requiredBlocks(state: GameState, player: PlayerId, blocks: Blocks): [string, string][] | null {
  const attackers = (state.combat?.attackers ?? []).flatMap((id) => {
    const perm = findPermanent(state, id)?.perm;
    return perm ? [{ id, kws: keywordsOf(state, perm), least: blockFloor(state, perm), most: blockCap(state, perm) }] : [];
  });
  const mine = state.players[player].battlefield.filter((x) => canBlockNow(state, x)).map((perm) => ({ id: perm.id, kws: keywordsOf(state, perm), provokedBy: perm.provokedBy }));
  // "All Walls able to block it do so" asks only some creatures.
  const lures = (a: (typeof attackers)[number], b: string): boolean => a.kws.has('lure') || (paramsOf(a.kws, 'lureBy').length > 0 && paramsOf(a.kws, 'lureBy').some((p) => permMatches(state, findPermanent(state, b)!.perm, JSON.parse(p) as Query, player)));
  const demands = attackers.some((a) => a.kws.has('lure') || paramsOf(a.kws, 'lureBy').length > 0 || a.kws.has('mustBeBlocked'))
    || mine.some((b) => b.kws.has('mustBlock') || (b.provokedBy && attackers.some((a) => a.id === b.provokedBy)));
  if (!demands || Object.keys(blocks).length >= maxBlockers(state, player)) return null;
  const byId = new Map(attackers.map((a) => [a.id, a]));
  const count = (a: string): number => Object.values(blocks).filter((x) => x === a).length;
  const least = (a: (typeof attackers)[number]): number => a.least;
  const can = (b: string, a: string): boolean => blockerBlockReason(state, b, a) === null;
  // Is this creature already doing something it was asked to do?
  const busy = (b: (typeof mine)[number]): boolean => {
    const a = blocks[b.id] ? byId.get(blocks[b.id]!) : undefined;
    if (!a) return false;
    return lures(a, b.id) || b.provokedBy === a.id || b.kws.has('mustBlock') || (a.kws.has('mustBeBlocked') && count(a.id) <= least(a));
  };
  /** The extra blockers needed for `b` to block `a`, or null when that is impossible. */
  const join = (b: string, a: (typeof attackers)[number]): [string, string][] | null => {
    if (!can(b, a.id) || (a.most !== undefined && count(a.id) >= a.most)) return null;
    const out: [string, string][] = [[b, a.id]];
    const alone = Object.keys(blocks).filter((x) => x !== b).length === 0 && !!mine.find((x) => x.id === b)?.kws.has('cantBlockAlone');
    const need = Math.max(least(a) - count(a.id), alone ? 2 : 1);
    if (need > 1) {
      const helpers = mine.filter((x) => x.id !== b && !blocks[x.id] && can(x.id, a.id)).slice(0, need - 1);
      if (helpers.length < need - 1) return null;
      out.push(...helpers.map((x): [string, string] => [x.id, a.id]));
    }
    return out;
  };
  for (const b of mine) {
    if (busy(b) || blockTaxOf(state, player, { [b.id]: attackers[0]?.id ?? '' }, false) > 0 || blockTaxOf(state, player, { [b.id]: attackers[0]?.id ?? '' }, true) > 0) continue;
    const wanted = [
      ...attackers.filter((a) => a.id === b.provokedBy), ...attackers.filter((a) => lures(a, b.id)),
      ...(b.kws.has('mustBlock') && !blocks[b.id] ? attackers : []),
      ...attackers.filter((a) => a.kws.has('mustBeBlocked') && count(a.id) === 0),
    ];
    for (const a of wanted) {
      if (blocks[b.id] === a.id) continue;
      // Pulling a creature out of a gang block must not leave an illegal block behind.
      const from = blocks[b.id] ? byId.get(blocks[b.id]!) : undefined;
      if (from && count(from.id) - 1 > 0 && count(from.id) - 1 < least(from)) continue;
      const add = join(b.id, a);
      if (add) return add;
    }
  }
  return null;
}

/** Add blocks until every requirement is met. */
export function completeBlocks(state: GameState, player: PlayerId, blocks: Blocks): Blocks {
  let out = { ...blocks };
  for (let i = 0; i < 100; i++) {
    const more = requiredBlocks(state, player, out);
    if (!more) break;
    out = { ...out, ...Object.fromEntries(more) };
  }
  return out;
}
