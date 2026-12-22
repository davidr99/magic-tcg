// Amounts and conditions added for cost and mana texts, on top of core.ts and amounts.ts.
import type { Amt, Cond, EffectCtx, GameState, PlayerId } from './types.js';
import { checkCond, defOf, hasSubtype, permsMatching } from './core.js';

type Ctx = Partial<EffectCtx> & { controller: PlayerId };

/** The greatest number of matching creatures that share a creature type. */
export function commonType(state: GameState, a: Extract<Amt, { n: 'commonType' }>, ctx: Ctx): number {
  const defs = permsMatching(state, a.q, ctx.controller, ctx.sourceId).map((x) => defOf(state, x.id)).filter((d) => d.cardTypes.includes('creature'));
  const all = defs.filter((d) => d.keywords.includes('changeling')).length;
  const types = new Set(defs.flatMap((d) => d.subtypes));
  return Math.max(all, ...[...types].map((t) => defs.filter((d) => hasSubtype(d, t)).length));
}

export const whenAmount = (state: GameState, a: Extract<Amt, { n: 'when' }>, ctx: Ctx): number => (checkCond(state, a.if as Cond, ctx) ? 1 : 0);

/** "If you weren't the starting player." */
export const wentSecond = (state: GameState, player: PlayerId): boolean => state.firstPlayer !== player;
