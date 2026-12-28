// Core rules helpers shared by the action handlers, effect interpreter and views.
import { mayHelp, onlyPool } from './by-hand.js';
import { blocksDone, wayAmount, wayCond } from './castways.js';
import type {
  StaticEffect,
  Amt, CardDef, CardType, Color, Color2, Cond, EffectCtx, EffectTarget, GameState, Keyword, KnownInfo, ManaColor, ManaProduction, ManaRider, Permanent, PlayerId, Query, StackItem, TargetKind, TiedMana,
} from './types.js';
import { wentSecond } from './r2-facts.js';
import { mechanicMatches } from './r2-mechanics.js';
import { atLeast, costApplies, mergeGeneric, reducePips } from './r2-costs.js';
import { maySpend, spendOrder, settleColor, sourceWays, tapBonuses, wildMana, type ManaUnit } from './r2-mana.js';
import { abilityHolders, namedCounters } from './walkers.js';
import { multipartCond } from './multipart.js';
import { factOf } from './turn-facts.js';
import { checkMore, counterKeywords, evalMore, extraPermMatch, objectId } from './amounts.js';
import { abilityFits, manaSwaps, r2PermMatch, swapMana } from './r2-amounts.js';
import { keepsKeyword, lastDef } from './layers.js';
import { hasRule, targetAllowed } from './rules.js';
import { barredFromAttack, bindRefs, blockerOf, hostPlayer, playerProtected, rulesPermMatch } from './r2-rules.js';
import { abilityTargetable, manaBarred } from './r2-tokens.js';

export const ENGINE_VERSION = '1.0.0';
export const DECK_SIZE = 60;
export const MAX_COPIES = 4;
export const STARTING_LIFE = 20;
export const MAX_HAND_SIZE = 7;
export const OPENING_HAND = 7;
export const DEFAULT_TURN_LIMIT = 200;

export const ALL_COLORS: Color[] = ['W', 'U', 'B', 'R', 'G'];
export const COLOR_NAMES: Record<Color, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

export function opponentOf(p: PlayerId): PlayerId {
  return p === 'p1' ? 'p2' : 'p1';
}

export function defOf(state: GameState, instanceId: string): CardDef {
  const changed = state.derived?.[instanceId];
  if (changed) return changed;
  const cardId = state.cardOf[instanceId];
  const def = cardId ? state.cardDefs[cardId] : undefined;
  if (!def) throw new Error(`Unknown card instance ${instanceId}`);
  return def;
}

export function defOfCard(state: GameState, cardId: string): CardDef | undefined {
  return state.cardDefs[cardId];
}

export function cardNameOf(state: GameState, instanceId: string): string {
  const cardId = state.cardOf[instanceId];
  return (cardId && state.cardDefs[cardId]?.name) || 'Unknown card';
}

export function isCreatureCard(def: CardDef): boolean {
  return def.cardTypes.includes('creature');
}

export function isPermanentCard(def: CardDef): boolean {
  return def.cardTypes.includes('creature') || def.cardTypes.includes('artifact')
    || def.cardTypes.includes('enchantment') || def.cardTypes.includes('land') || def.cardTypes.includes('planeswalker');
}

export function isBasicLand(def: CardDef): boolean {
  return def.cardTypes.includes('land') && def.supertypes.includes('basic');
}

export function isBasicLandType(def: CardDef): boolean {
  return isBasicLand(def) || def.cardTypes.includes('land');
}

export function isInstantSpeed(def: CardDef): boolean {
  return def.cardTypes.includes('instant') || def.keywords.includes('flash');
}

export function findPermanent(state: GameState, permanentId: string): { perm: Permanent; player: PlayerId } | null {
  for (const p of ['p1', 'p2'] as const) {
    const perm = state.players[p].battlefield.find((x) => x.id === permanentId);
    if (perm) return { perm, player: p };
  }
  return null;
}

export function findPermanentAnywhere(state: GameState, id: string): Permanent | undefined {
  return findPermanent(state, id)?.perm;
}

export function findStackItem(state: GameState, id: string) {
  return state.stack.find((x) => x.id === id);
}

// ---------------------------------------------------------------------------
// Mana costs
// ---------------------------------------------------------------------------

/** A coloured pip, {C}, {S}, a hybrid such as "W/U" or "C/W", or "2/W" (one white or two of anything). */
export type Pip = Color2 | 'S' | `${Color2}/${Color}` | `2/${Color}`;

export interface ParsedCost {
  /** Coloured pips in order of restrictiveness-independent listing; includes C for colorless. */
  pips: Pip[];
  generic: number;
  valid: boolean;
}

export function parseManaCost(cost: string | null | undefined): ParsedCost {
  if (!cost) return { pips: [], generic: 0, valid: true };
  const pips: Pip[] = [];
  let generic = 0;
  const re = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(cost))) {
    consumed += m[0].length;
    const sym = m[1]!.toUpperCase();
    if (sym === 'W' || sym === 'U' || sym === 'B' || sym === 'R' || sym === 'G' || sym === 'C') {
      pips.push(sym);
    } else if (/^[WUBRGC2]\/[WUBRG]$/.test(sym) || sym === 'S') {
      pips.push(sym as Pip);
    } else if (/^[WUBRGC](?:\/[WUBRG])?\/P$/.test(sym)) {
      // Paying life for it instead is a separate way of casting or activating.
      pips.push(sym.slice(0, -2) as Pip);
    } else if (/^\d+$/.test(sym)) {
      generic += Number(sym);
    } else if (sym === 'X') {
      return { pips, generic: 0, valid: false };
    } else {
      return { pips, generic, valid: false };
    }
  }
  if (consumed === 0 || consumed !== cost.replace(/\s+/g, '').length) {
    // allow plain strings like "" or "0"
    if (cost.trim() === '') return { pips: [], generic: 0, valid: true };
    return { pips, generic, valid: false };
  }
  return { pips, generic, valid: true };
}

export function manaValueOfCost(cost: string | null | undefined): number {
  const parsed = parseManaCost(cost);
  return parsed.pips.length + parsed.generic + parsed.pips.filter((p) => p[0] === '2').length;
}

/** Colour identity of a card, from its colour field. */
export function cardColors(def: CardDef): Color[] {
  return def.colors;
}

// ---------------------------------------------------------------------------
// Effective characteristics
// ---------------------------------------------------------------------------

export interface StaticBonus {
  power: number;
  toughness: number;
  keywords: Keyword[];
  cantAttackOrBlock: boolean;
}

// ---------------------------------------------------------------------------
// Queries, counts and conditions
// ---------------------------------------------------------------------------

const queryCache = new Map<string, Query>();
export function parseQuery(kind: string): Query {
  let q = queryCache.get(kind);
  if (!q) {
    q = JSON.parse(kind.slice(2)) as Query;
    queryCache.set(kind, q);
  }
  return q;
}
export const isQuery = (kind: string): boolean => kind.startsWith('q:');

export function hasSubtype(def: CardDef, subtype: string): boolean {
  const want = subtype.toLowerCase();
  if (def.subtypes.some((x) => x.toLowerCase() === want)) return true;
  return def.keywords.includes('changeling') && !NON_CREATURE_SUBTYPES.has(want);
}
const NON_CREATURE_SUBTYPES = new Set([
  'plains', 'island', 'swamp', 'mountain', 'forest', 'desert', 'gate', 'cave', 'locus', 'aura', 'equipment', 'vehicle',
  'food', 'treasure', 'clue', 'blood', 'saga', 'shrine', 'arcane', 'curse', 'lesson', 'trap', 'cartouche',
]);

/** The parts of a query that only depend on the printed card. */
export function cardMatches(def: CardDef, q: Query): boolean {
  if (q.nm && def.name !== q.nm) return false;
  if (q.xcost && !def.manaCost?.includes('{X}')) return false;
  const types = def.cardTypes as string[];
  if (q.t && !q.t.some((t) => types.includes(t)) && !(q.veh && hasSubtype(def, 'Vehicle'))) return false;
  if (q.all && !q.all.every((t) => types.includes(t)) && !(q.veh && hasSubtype(def, 'Vehicle'))) return false;
  if (q.nt && q.nt.some((t) => types.includes(t))) return false;
  if (q.st && !q.st.some((t) => hasSubtype(def, t))) return false;
  if (q.nst && q.nst.some((t) => hasSubtype(def, t))) return false;
  if (q.sup && !q.sup.some((t) => def.supertypes.includes(t))) return false;
  if (q.nsup && q.nsup.some((t) => def.supertypes.includes(t))) return false;
  if (q.c && !q.c.some((c) => def.colors.includes(c))) return false;
  if (q.nc && q.nc.some((c) => def.colors.includes(c))) return false;
  if (q.cl && def.colors.length > 0) return false;
  if (q.mc && def.colors.length < 2) return false;
  if (q.mono && def.colors.length !== 1) return false;
  if (q.hist && !(types.includes('artifact') || def.supertypes.includes('legendary') || hasSubtype(def, 'Saga'))) return false;
  if (q.notName && q.notName.toLowerCase() === def.name.replace(/ Token$/, '').toLowerCase()) return false;
  if (q.name && !q.name.some((n) => n.toLowerCase() === def.name.replace(/ Token$/, '').toLowerCase())) return false;
  if (q.any && !q.any.some((x) => cardMatches(def, x))) return false;
  if (q.sym && !(def.manaCost ?? '').includes('/P}')) return false;
  if (q.mvmin !== undefined && def.manaValue < q.mvmin) return false;
  if (q.mvmax !== undefined && def.manaValue > q.mvmax) return false;
  return true;
}

const within = (n: number, min = -Infinity, max = Infinity): boolean => n >= min && n <= max;

/** "Artifact or creature with flying": an artifact qualifies whether or not it flies. */
const limitsOff = (def: CardDef, q: Query): boolean => !!q.lc && !!q.t?.some((t) => t !== 'creature' && (def.cardTypes as string[]).includes(t));

/** Does a card outside the battlefield match (uses printed characteristics)? */
/** `gyNow`: was this card in a graveyard put there this turn? */
export function gyNowOk(state: GameState, id: string, q: Query, sourceId?: string): boolean {
  // "With lesser power" (than the source).
  if (q.pcmp) {
    const source = sourceId ? findPermanent(state, sourceId)?.perm ?? state.left?.[sourceId]?.perm : undefined;
    const its = defOf(state, id).power;
    if (!source || its === undefined) return false;
    const mine = effectivePower(state, source);
    if (q.pcmp === 'gt' ? its <= mine : its >= mine) return false;
  }
  if (!q.gyNow) return true;
  const facts = state.turnFacts;
  if (facts?.log?.some((x) => x.ev === 'toGy' && x.id === id)) return true;
  return q.gyNow === 'any' && (!facts?.gyStart?.includes(id) || !!facts?.discarded?.includes(id));
}

export function cardInZoneMatches(def: CardDef, q: Query): boolean {
  if (!cardMatches(def, q)) return false;
  if (q.any && !q.any.some((x) => cardInZoneMatches(def, x))) return false;
  if (q.kin) return false;
  if ((q.sizemin !== undefined || q.sizemax !== undefined) && !within((def.power ?? 0) + (def.toughness ?? 0), q.sizemin, q.sizemax)) return false;
  if ((q.or && !q.or.some((x) => cardInZoneMatches(def, x))) || (q.not && cardInZoneMatches(def, q.not))) return false;
  if (limitsOff(def, q)) return true;
  if (q.k && !def.keywords.includes(q.k)) return false;
  if (q.nk && def.keywords.includes(q.nk)) return false;
  const pw = def.power ?? 0, tg = def.toughness ?? 0;
  if (q.pmin !== undefined && pw < q.pmin) return false;
  if (q.pmax !== undefined && pw > q.pmax) return false;
  if (q.tmin !== undefined && tg < q.tmin) return false;
  if (q.tmax !== undefined && tg > q.tmax) return false;
  return true;
}

/**
 * Does a permanent match, from `player`'s point of view? With `printed`, keywords, power and
 * toughness are the printed ones (used by static abilities, which must not depend on themselves).
 */
export function permMatches(state: GameState, perm: Permanent, q: Query, player: PlayerId, sourceId?: string, printed = false): boolean {
  const def = lastDef(state, perm.id);
  // "Other" on an Aura or Equipment means other than the creature it is on.
  if (q.oth && (perm.id === sourceId || (perm.attachments.length > 0 && perm.attachments.includes(sourceId ?? '')))) return false;
  if (q.unlike) {
    const name = def.name;
    if (permsMatching(state, q.unlike, player, sourceId, printed).some((x) => x.id !== perm.id && lastDef(state, x.id).name === name)) return false;
  }
  if (q.sameName && (!sourceId || def.name !== lastDef(state, sourceId).name)) return false;
  if (q.ctl === 'you' && perm.controller !== player) return false;
  if (q.ctl === 'opp' && perm.controller === player) return false;
  if (q.def && (!state.combat || perm.controller === state.activePlayer)) return false;
  if (q.own && (perm.owner === player) !== (q.own === 'you')) return false;
  if (q.tap !== undefined && perm.tapped !== q.tap) return false;
  if (q.tok !== undefined && !!perm.isToken !== q.tok) return false;
  if (q.ctr && perm.plus1Counters <= 0) return false;
  if (q.cnt && perm.plus1Counters === 0 && !perm.stunned && !Object.values(perm.counters ?? {}).some((n) => n > 0)) return false;
  if (q.hurt && !state.turnFacts?.hurtBy?.[perm.id]) return false;
  if (q.ent && perm.enteredTurn !== state.turn) return false;
  if (q.opposing && (!sourceId || !state.combat || !Object.entries(state.combat.blocks).some(([b, a]) => (a === sourceId && blockerOf(b) === perm.id) || (a === perm.id && blockerOf(b) === sourceId)))) return false;
  if (!extraPermMatch(state, perm, q) || !r2PermMatch(state, perm, q, player, sourceId, printed)) return false;
  if ((q.or || q.not || q.rel || q.auraBy || q.ptEq || q.tall || q.cmpA || q.extreme || q.atPl || q.lastAtk !== undefined || q.commonCol || q.sameHost || q.blkd !== undefined || q.solo !== undefined || q.goad || q.foughtNow || q.ctlHost !== undefined) && !rulesPermMatch(state, perm, q, player, sourceId, printed)) return false;
  if ((q.saddled !== undefined || q.bearer !== undefined || q.helped) && !mechanicMatches(state, perm, q, sourceId)) return false;
  if (q.att && perm.attachedTo !== sourceId) return false;
  if ((q.ench !== undefined || q.eqp !== undefined || q.anyctr !== undefined || q.mod !== undefined || q.dressed !== undefined) && !stateMatches(state, perm, q)) return false;
  if (q.fd !== undefined && !!perm.faceDown !== q.fd) return false;
  if (q.unb && !(blocksDone(state, player) && state.combat!.attackers.includes(perm.id) && !Object.values(state.combat!.blocks).includes(perm.id) && !state.combat!.forced?.includes(perm.id))) return false;
  const atk = !!state.combat?.attackers.includes(perm.id);
  if (q.atkP && (!atk || state.combat!.targets?.[perm.id])) return false;
  const blk = !!state.combat && Object.prototype.hasOwnProperty.call(state.combat.blocks, perm.id);
  if ((q.atk === false && atk) || (q.blk === false && blk)) return false;
  if (q.atk && q.blk) { if (!atk && !blk) return false; } else if (q.atk && !atk) return false; else if (q.blk && !blk) return false;
  if (!cardMatches(def, q)) return false;
  if (q.any && !q.any.some((x) => permMatches(state, perm, x, player, sourceId, printed))) return false;
  if (limitsOff(def, q)) return true;
  if (!q.k && !q.nk && !q.pcmp && q.pmin === undefined && q.pmax === undefined && q.tmin === undefined && q.tmax === undefined) return true;
  if (!printed) return sizeMatches(state, perm, q, sourceId);
  // Static abilities that look at power or keywords may depend on each other: two levels deep, the printed values decide.
  if (nested >= 2) return cardInZoneMatches(def, { ...q, pcmp: undefined }) && !q.pcmp;
  nested++;
  try { return sizeMatches(state, perm, q, sourceId); } finally { nested--; }
}

let nested = 0;

/** Enchanted, equipped, countered, modified. */
function stateMatches(state: GameState, perm: Permanent, q: Query): boolean {
  const on = perm.attachments.map((id) => ({ def: defOf(state, id), by: findPermanent(state, id)?.perm.controller }));
  const aura = on.some((x) => hasSubtype(x.def, 'Aura')), equipped = on.some((x) => hasSubtype(x.def, 'Equipment'));
  const counters = perm.plus1Counters !== 0 || Object.values(perm.counters ?? {}).some((n) => n > 0);
  if (q.ench !== undefined && aura !== q.ench) return false;
  if (q.eqp !== undefined && equipped !== q.eqp) return false;
  if (q.anyctr !== undefined && counters !== q.anyctr) return false;
  if (q.dressed !== undefined && (aura || equipped) !== q.dressed) return false;
  return q.mod === undefined || q.mod === (counters || equipped || on.some((x) => hasSubtype(x.def, 'Aura') && x.by === perm.controller));
}

function sizeMatches(state: GameState, perm: Permanent, q: Query, sourceId: string | undefined): boolean {
  if (q.pcmp) {
    const source = sourceId ? findPermanent(state, sourceId)?.perm ?? state.left?.[sourceId]?.perm : undefined;
    if (!source) return false;
    const mine = effectivePower(state, source), its = effectivePower(state, perm);
    if (q.pcmp === 'gt' ? its <= mine : its >= mine) return false;
  }
  if (q.k && !hasKeyword(state, perm, q.k)) return false;
  if (q.nk && hasKeyword(state, perm, q.nk)) return false;
  if (q.pmin !== undefined && effectivePower(state, perm) < q.pmin) return false;
  if (q.pmax !== undefined && effectivePower(state, perm) > q.pmax) return false;
  if (q.tmin !== undefined && effectiveToughness(state, perm) < q.tmin) return false;
  if (q.tmax !== undefined && effectiveToughness(state, perm) > q.tmax) return false;
  return true;
}

export function permsMatching(state: GameState, kind: string, player: PlayerId, sourceId?: string, printed = false): Permanent[] {
  const q = parseQuery(kind);
  return [...state.players.p1.battlefield, ...state.players.p2.battlefield].filter((x) => permMatches(state, x, q, player, sourceId, printed));
}

/** Permanents or graveyard cards matching the query. */
export function countMatching(state: GameState, kind: string, player: PlayerId, sourceId?: string, printed = false, skip?: string): number {
  const q = parseQuery(kind);
  if (q.z === 'gy') {
    const owners: PlayerId[] = q.ctl === 'you' ? [player] : q.ctl === 'opp' ? [opponentOf(player)] : ['p1', 'p2'];
    return owners.reduce((n, o) => n + state.players[o].graveyard.filter((id) => id !== skip && cardInZoneMatches(defOf(state, id), q)).length, 0);
  }
  return permsMatching(state, kind, player, sourceId, printed).length;
}

export function knownInfo(state: GameState, perm: Permanent): KnownInfo {
  return {
    controller: perm.controller, power: effectivePower(state, perm), toughness: effectiveToughness(state, perm),
    mv: defOf(state, perm.id).manaValue, counters: perm.plus1Counters,
  };
}

/** The same for a spell on the stack; its {X} counts for what was chosen. */
export function knownSpell(state: GameState, item: StackItem): KnownInfo {
  const def = defOf(state, item.card);
  return { controller: item.controller, power: def.power ?? 0, toughness: def.toughness ?? 0, mv: def.manaValue + (item.x ?? 0) * ((def.manaCost ?? '').split('{X}').length - 1), counters: 0, spell: item.card };
}

/** Current information about a permanent, or how it last existed. */
export function infoAbout(state: GameState, ctx: Partial<EffectCtx>, id: string | undefined): KnownInfo | undefined {
  if (!id) return undefined;
  const perm = findPermanent(state, id)?.perm;
  return perm ? knownInfo(state, perm) : ctx.known?.[id] ?? state.left?.[id];
}

/** A value of a permanent. With `printed` it is read by a static ability, which may depend on others: two levels deep, the printed values decide. */
export function valueOf(state: GameState, x: Permanent, what: 'power' | 'toughness' | 'mv' | 'counters', printed: boolean): number {
  if (what === 'counters') return Math.max(0, x.plus1Counters);
  const def = defOf(state, x.id);
  if (what === 'mv') return def.manaValue;
  if (printed && nested >= 2) return Math.max(0, def[what] ?? 0);
  if (printed) nested++;
  try { return Math.max(0, what === 'power' ? effectivePower(state, x) : effectiveToughness(state, x)); } finally { if (printed) nested--; }
}

/** The source permanent, as it is or last was. */
function sourcePerm(state: GameState, ctx: Partial<EffectCtx>): Permanent | undefined {
  return ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm ?? state.left?.[ctx.sourceId]?.perm : undefined;
}

export function evalAmt(state: GameState, a: Amt | undefined, ctx: Partial<EffectCtx> & { controller: PlayerId }, printed = false): number {
  if (!a) return 1;
  switch (a.n) {
    case 'count': return countMatching(state, bindRefs(a.q, ctx), a.whose ? ctx.subjectPlayer ?? ctx.controller : ctx.controller, ctx.sourceId, printed, ctx.card);
    case 'named': { const src = sourcePerm(state, ctx); return src ? namedCounters(state, src, a.name) : 0; }
    case 'x': return ctx.x ?? sourcePerm(state, ctx)?.x ?? 0;
    case 'castX': return (state.stack.find((x) => x.kind === 'spell' && x.card === ctx.subject) ?? state.goneSpells?.[ctx.subject ?? ''])?.x ?? 0;
    case 'event': return ctx.amount ?? 0;
    case 'hand': return state.players[a.who === 'you' ? ctx.controller : opponentOf(ctx.controller)].hand.length;
    case 'used': case 'spent': return wayAmount(state, a, ctx, sourcePerm(state, ctx));
    case 'turn': return factOf(state, a.f, a.who, ctx.controller);
    case 'blockers': return Math.max(0, Object.values(state.combat?.blocks ?? {}).filter((x) => x === ctx.sourceId).length - (a.over ?? 0));
    case 'theirHand': return state.players[ctx.subjectPlayer ?? ctx.controller].hand.length;
    case 'theirLife': return Math.max(0, state.players[ctx.subjectPlayer ?? ctx.controller].life);
    case 'minus': { const v = (x: Amt | number): number => (typeof x === 'number' ? x : evalAmt(state, x, ctx, printed)); return Math.max(0, v(a.a) - v(a.b)); }
    case 'theirHalfLife': return Math.ceil(Math.max(0, state.players[ctx.subjectPlayer ?? ctx.controller].life) / 2);
    case 'attachments': {
      const me = sourcePerm(state, ctx);
      const host = a.on === 'self' ? me : me?.attachedTo ? findPermanent(state, me.attachedTo)?.perm : undefined;
      return host?.attachments.filter((id) => a.st.some((t) => hasSubtype(defOf(state, id), t))).length ?? 0;
    }
    case 'mem': {
      const q = a.q ? parseQuery(a.q) : null;
      const defs = [...((a.seen ? ctx.seen : ctx.mem) ?? []), ...(a.all ? ctx.pool ?? [] : [])].filter((id) => state.cardOf[id]).map((id) => defOf(state, id)).filter((d) => !q || cardInZoneMatches(d, q));
      return a.sum ? defs.reduce((n, d) => n + (a.sum === 'mv' ? d.manaValue : a.sum === 'power' ? d.power ?? 0 : d.toughness ?? 0), 0) : defs.length;
    }
    case 'wins': return ctx.wins ?? 0;
    case 'losses': return ctx.losses ?? 0;
    case 'rolled': return ctx.rolled ?? 0;
    case 'votes': return ctx.votes?.[a.i] ?? 0;
    case 'cardsIn': {
      const p = playerOf(state, ctx, a.of);
      if (!p) return 0;
      const q = a.q ? parseQuery(a.q) : null;
      return state.players[p][a.zone].filter((id) => id !== ctx.card && (!q || cardInZoneMatches(defOf(state, id), q))).length;
    }
    case 'controls': {
      const p = playerOf(state, ctx, a.of);
      return p ? permsMatching(state, a.q, p).filter((x) => x.controller === p).length : 0;
    }
    case 'plus': return Math.max(0, evalAmt(state, a.a, ctx, printed) * (a.times ?? 1) + a.plus);
    case 'power': case 'toughness': case 'mv': case 'counters': {
      const id = objectId(state, ctx, a.of);
      if (printed) {
        // Read inside a static ability: guarded against depending on itself.
        const x = id ? findPermanent(state, id)?.perm : undefined;
        if (x) return valueOf(state, x, a.n, true);
      }
      if (a.n === 'mv' && id && ctx.known?.[id]?.spell) return ctx.known[id].mv;
      if (a.n === 'mv' && id && !findPermanent(state, id) && !state.left?.[id] && state.cardOf[id]) return defOf(state, id).manaValue;
      const info = infoAbout(state, ctx, id);
      // A spell the event is about has a mana value too.
      if (!info && a.n === 'mv' && id && state.cardOf[id]) return defOf(state, id).manaValue + (state.stack.find((x) => x.card === id && x.kind === 'spell')?.x ?? 0);
      return info ? Math.max(0, info[a.n]) : 0;
    }
    default: return evalMore(state, a, ctx, printed);
  }
}

/** A single player named by an effect. */
function playerOf(state: GameState, ctx: Partial<EffectCtx> & { controller: PlayerId }, t: EffectTarget): PlayerId | undefined {
  switch (t) {
    case 'you': return ctx.controller;
    case 'opponent': case 'eachOpponent': return opponentOf(ctx.controller);
    case 'each': return ctx.each;
    case 'triggerPlayer': return ctx.subjectPlayer;
    case 'chosen0': case 'chosen1': case 'chosen2': { const id = ctx.targets?.[Number(t.slice(6))]; return id === 'p1' || id === 'p2' ? id : undefined; }
    case 'controllerOf0': return infoAbout(state, ctx, ctx.targets?.[0])?.controller;
    case 'controllerOf1': return infoAbout(state, ctx, ctx.targets?.[1])?.controller;
    case 'controllerOfSubject': return infoAbout(state, ctx, ctx.subject)?.controller;
    case 'hostPlayer': return hostPlayer(state, ctx.sourceId);
    default: return undefined;
  }
}

export function checkCond(state: GameState, c: Cond | undefined, ctx: Partial<EffectCtx> & { controller: PlayerId }, printed = false): boolean {
  if (!c) return true;
  const me = state.players[ctx.controller];
  switch (c.k) {
    case 'kicked': return !!(ctx.kicked ?? sourcePerm(state, ctx)?.kicked);
    case 'yourTurn': return state.activePlayer === ctx.controller;
    case 'died': return !!state.turnFacts?.died;
    case 'wentSecond': return wentSecond(state, ctx.controller);
    case 'hasInitiative': return state.initiative === ctx.controller;
    case 'doneDungeon': return (me.dungeonsDone ?? 0) > 0;
    case 'attacked': return state.turnFacts?.attacked === ctx.controller;
    case 'attackedAs': return state.turnFacts?.attacked === ctx.controller && !!state.turnFacts.attackedAs?.some((x) => x === '*' || c.st.includes(x));
    case 'count': {
      const n = countMatching(state, c.q, ctx.controller, ctx.sourceId, printed, ctx.card);
      return n >= (c.min ?? 0) && n <= (c.max ?? Infinity);
    }
    case 'life': return me.life >= (c.min ?? -Infinity) && me.life <= (c.max ?? Infinity);
    case 'hand': return me.hand.length <= c.max;
    case 'noPlus': return (infoAbout(state, ctx, ctx.sourceId)?.counters ?? 0) <= 0;
    case 'noMinus': return (infoAbout(state, ctx, ctx.sourceId)?.counters ?? 0) >= 0;
    case 'recent': return state.turn - (sourcePerm(state, ctx)?.enteredTurn ?? 0) <= 2;
    case 'evolve': {
      const mine = infoAbout(state, ctx, ctx.sourceId);
      const other = infoAbout(state, ctx, ctx.subject);
      return !!mine && !!other && (other.power > mine.power || other.toughness > mine.toughness);
    }
    case 'attacking': return !!ctx.sourceId && !!state.combat?.attackers.includes(ctx.sourceId);
    case 'oppLife': return state.players[opponentOf(ctx.controller)].life <= c.max;
    case 'oppDamaged': return !!state.turnFacts?.damaged?.includes(opponentOf(ctx.controller));
    case 'monarch': return state.monarch === ctx.controller;
    case 'counters': {
      const src = sourcePerm(state, ctx);
      const n = src ? namedCounters(state, src, c.name) : 0;
      return n >= (c.min ?? 0) && n <= (c.max ?? Infinity);
    }
    case 'entered': return sourcePerm(state, ctx)?.enteredTurn === state.turn;
    case 'energy': return (me.energy ?? 0) >= c.min;
    case 'mark': return !!sourcePerm(state, ctx)?.marks?.[c.name];
    case 'lastTurnSpells':
    case 'day': return multipartCond(state, c);
    case 'turn': { const n = factOf(state, c.f, c.who, ctx.controller); return n >= (c.min ?? 0) && n <= (c.max ?? Infinity); }
    case 'wasCast': { const how = sourcePerm(state, ctx)?.wasCast; return c.hand ? how === 'hand' : !!how; }
    case 'totalPower': {
      const q = { t: ['creature'], ctl: 'you' as const, ...(c.atk ? { atk: true } : {}) };
      return me.battlefield.filter((x) => permMatches(state, x, q, ctx.controller, undefined, printed)).reduce((n, x) => n + valueOf(state, x, 'power', printed), 0) >= c.min;
    }
    case 'powers': return new Set(me.battlefield.filter((x) => isCreaturePerm(state, x)).map((x) => valueOf(state, x, 'power', printed))).size >= c.min;
    case 'delirium': return new Set(me.graveyard.filter((id) => id !== ctx.card).flatMap((id) => defOf(state, id).cardTypes)).size >= c.min;
    case 'beforeAttack': return state.activePlayer === ctx.controller && (['upkeep', 'draw', 'main1', 'beginCombat'].includes(state.step) || (state.step === 'declareAttackers' && !state.combat));
    case 'iAttacked': { const how = sourcePerm(state, ctx)?.fought; return c.orBlocked ? !!how : how === 'attacked'; }
    case 'theirHand': { const n = state.players[ctx.subjectPlayer ?? ctx.controller].hand.length; return n >= (c.min ?? 0) && n <= (c.max ?? Infinity); }
    case 'here': return !!ctx.sourceId && me.battlefield.some((x) => x.id === ctx.sourceId);
    case 'hurtByMe': return !!ctx.subject && !!ctx.sourceId && !!state.turnFacts?.hurtBy?.[ctx.subject]?.includes(ctx.sourceId);
    case 'used': case 'spent': case 'castFrom': case 'castCount': case 'hitBy': case 'during': case 'attached': case 'blocksDone': case 'discardedNow': return wayCond(state, c, ctx, sourcePerm(state, ctx));
    case 'and': return c.all.every((x) => checkCond(state, x, ctx, printed));
    case 'or': return c.any.some((x) => checkCond(state, x, ctx, printed));
    case 'not': return !checkCond(state, c.c, ctx, printed);
    case 'self':
    case 'host': {
      const me = sourcePerm(state, ctx);
      const x = c.k === 'self' ? me : me?.attachedTo ? findPermanent(state, me.attachedTo)?.perm : undefined;
      return !!x && permMatches(state, x, parseQuery(c.q), ctx.controller, ctx.sourceId, printed);
    }
    case 'memIn': {
      // "If you didn't put a card there": also true when there was no card.
      if (!ctx.mem?.length) return true;
      const zones = c.zone === 'aside' ? ['library', 'exile', 'graveyard'] as const : [c.zone];
      return ctx.mem.some((id) => zones.some((z) => state.players.p1[z].includes(id) || state.players.p2[z].includes(id)));
    }
    case 'sharesType': {
      const src = ctx.sourceId && state.cardOf[ctx.sourceId] ? defOf(state, ctx.sourceId) : null;
      if (!src) return false;
      const types = (d: CardDef): string[] => (d.cardTypes.includes('creature') || d.typeLine.toLowerCase().startsWith('kindred') ? d.subtypes : []);
      return (ctx.mem ?? []).map((id) => defOf(state, id)).some((d) => types(src).some((t) => types(d).length + Number(d.keywords.includes('changeling')) > 0 && hasSubtype(d, t)) || (src.keywords.includes('changeling') && (types(d).length > 0 || d.keywords.includes('changeling'))));
    }
    case 'objIs': {
      const id = c.of === 'self' ? ctx.sourceId : c.of === 'paid' ? ctx.paid?.[0] : c.of === 'subject' ? ctx.subject : c.of === 'mem' ? ctx.mem?.[0] : ctx.targets?.[Number(c.of.slice(6))];
      const spell = id && state.stack.find((x) => x.id === id && x.kind === 'spell');
      if (spell) return cardInZoneMatches(defOf(state, spell.card), parseQuery(c.q));
      if (!id || !state.cardOf[id]) return false;
      return cardInZoneMatches(c.of === 'mem' ? defOf(state, id) : lastDef(state, id), parseQuery(c.q));
    }
    case 'inGraveyard': return !!ctx.sourceId && (state.players.p1.graveyard.includes(ctx.sourceId) || state.players.p2.graveyard.includes(ctx.sourceId));
    default: return checkMore(state, c, ctx, printed);
  }
}

const counting = new WeakMap<object, boolean>();
/** "For each other creature" in an effect on many creatures means other than each of them, not than the source. */
export function perContext<T extends { sourceId?: string }>(to: string, per: Amt | undefined, ctx: T, perm: Permanent): T {
  if (!per || !to.startsWith('q:')) return ctx;
  let other = counting.get(per);
  if (other === undefined) counting.set(per, other = JSON.stringify(per).includes('\\"oth\\":true') || JSON.stringify(per).includes('"n":"own"'));
  return other ? { ...ctx, sourceId: perm.id } : ctx;
}

// While something only reads the state, what each permanent gets from the others is worked out once.
// Kept apart by how deep the reading is, as the printed values decide from the second level on.
let read: { state: GameState; bonus: Map<Permanent, StaticBonus>[]; keywords: Map<Permanent, Set<Keyword>>[]; sources: { source: Permanent; list: StaticEffect[] }[] | null } | null = null;
/** Runs `fn`, which must not change `state` in any way. */
export function reading<T>(state: GameState, fn: () => T): T {
  if (read?.state === state) return fn();
  const outer = read;
  read = { state, bonus: [], keywords: [], sources: null };
  try { return fn(); } finally { read = outer; }
}
/** Everything on the battlefield (or in a command zone) with static abilities. */
function staticSources(state: GameState): { source: Permanent; list: StaticEffect[] }[] {
  const here = read?.state === state ? read : null;
  if (here?.sources) return here.sources;
  const out: { source: Permanent; list: StaticEffect[] }[] = [];
  for (const p of ['p1', 'p2'] as const) for (const source of abilityHolders(state, p)) {
    const list = defOf(state, source.id).static;
    if (list) out.push({ source, list });
  }
  if (here) here.sources = out;
  return out;
}

/** Bonuses granted to `perm` by auras and anthem-style static abilities on the battlefield. */
export function staticBonuses(state: GameState, perm: Permanent): StaticBonus {
  if (read?.state !== state) return freshBonuses(state, perm);
  const kept = read.bonus[nested] ??= new Map();
  let out = kept.get(perm);
  if (!out) kept.set(perm, out = freshBonuses(state, perm));
  return out;
}
function freshBonuses(state: GameState, perm: Permanent): StaticBonus {
  const out: StaticBonus = { power: 0, toughness: 0, keywords: [], cantAttackOrBlock: false };
  const def = defOf(state, perm.id);
  const add = (keywords: Keyword[], source: Permanent): void => {
    // "Goaded" is about the player whose permanent says so.
    if (keywords.includes('goaded:you')) keywords = keywords.map((k) => (k === 'goaded:you' ? (`goaded:${source.controller}` as Keyword) : k));
    if (def.lostAt === undefined && !def.lost) out.keywords.push(...keywords);
    else for (const k of keywords) if (keepsKeyword(def, k, source.stamp ?? 0)) out.keywords.push(k);
  };
  {
    for (const { source, list } of staticSources(state)) {
      for (const st of list) {
        if (st.kind === 'attachedPump' || st.kind === 'attachedCantAttackOrBlock') {
          if (source.attachedTo !== perm.id) continue;
          if (st.kind === 'attachedPump') {
            out.power += st.power;
            out.toughness += st.toughness;
            if (st.keywords) add(st.keywords, source);
          } else {
            out.cantAttackOrBlock = true;
          }
        } else if (st.kind === 'anthem') {
          if (!def.cardTypes.includes('creature')) continue;
          if (source.controller !== perm.controller) continue;
          if (st.scope === 'otherCreaturesYouControl' && source.id === perm.id) continue;
          if (st.subtype && !def.subtypes.some((x) => x.toLowerCase() === st.subtype!.toLowerCase())) continue;
          out.power += st.power;
          out.toughness += st.toughness;
          if (st.keywords) add(st.keywords, source);
        } else if (st.kind === 'bonus') {
          if (st.to === 'attached' ? source.attachedTo !== perm.id
            : st.to === 'self' ? source.id !== perm.id
              : !permMatches(state, perm, parseQuery(st.to), source.controller, source.id, true)) continue;
          const ctx = { controller: source.controller, sourceId: source.id };
          if (!checkCond(state, st.if, ctx, true)) continue;
          const per = evalAmt(state, st.per, perContext(st.to, st.per, ctx, perm), true);
          out.power += st.power * per;
          out.toughness += st.toughness * per;
          if (st.keywords) add(st.keywords, source);
        }
      }
    }
  }
  return out;
}

export function effectivePower(state: GameState, perm: Permanent): number {
  const def = defOf(state, perm.id);
  if (!def.cardTypes.includes('creature')) return 0;
  return Math.max(0, isSwitched(perm) ? rawToughness(state, perm, def) : rawPower(state, perm, def));
}

export function effectiveToughness(state: GameState, perm: Permanent): number {
  const def = defOf(state, perm.id);
  if (!def.cardTypes.includes('creature')) return 0;
  return Math.max(0, isSwitched(perm) ? rawPower(state, perm, def) : rawToughness(state, perm, def));
}

const isSwitched = (perm: Permanent): boolean => !!perm.modifiers && perm.modifiers.filter((m) => m.switched).length % 2 === 1;
function rawPower(state: GameState, perm: Permanent, def: CardDef): number {
  let p = def.power ?? 0;
  for (const m of perm.modifiers ?? []) if (m.basePower !== undefined) p = m.basePower;
  p += perm.plus1Counters + staticBonuses(state, perm).power;
  for (const m of perm.modifiers ?? []) p += m.power;
  return p;
}
function rawToughness(state: GameState, perm: Permanent, def: CardDef): number {
  let t = def.toughness ?? 0;
  for (const m of perm.modifiers ?? []) if (m.baseToughness !== undefined) t = m.baseToughness;
  t += perm.plus1Counters + staticBonuses(state, perm).toughness;
  for (const m of perm.modifiers ?? []) t += m.toughness;
  return t;
}

export function keywordsOf(state: GameState, perm: Permanent): ReadonlySet<Keyword> {
  if (read?.state !== state) return freshKeywords(state, perm);
  const kept = read.keywords[nested] ??= new Map();
  let out = kept.get(perm);
  if (!out) kept.set(perm, out = freshKeywords(state, perm));
  return out;
}
function freshKeywords(state: GameState, perm: Permanent): Set<Keyword> {
  const def = defOf(state, perm.id);
  const out = new Set<Keyword>(def.keywords);
  const lost = def.lostAt !== undefined || !!def.lost;
  for (const k of counterKeywords(perm)) out.add(k);
  if (perm.marks?.suspected) { out.add('menace'); out.add('cantBlock'); }
  for (const m of perm.modifiers ?? []) for (const k of m.keywords ?? []) if (!lost || keepsKeyword(def, k, m.stamp ?? 0)) out.add(k);
  const bonus = staticBonuses(state, perm);
  for (const k of bonus.keywords) out.add(k);
  return out;
}

export function hasKeyword(state: GameState, perm: Permanent, kw: Keyword): boolean {
  return keywordsOf(state, perm).has(kw);
}

export function isCreaturePerm(state: GameState, perm: Permanent): boolean {
  return defOf(state, perm.id).cardTypes.includes('creature');
}

export function canAttackNow(state: GameState, perm: Permanent): boolean {
  if (!isCreaturePerm(state, perm)) return false;
  if (perm.tapped) return false;
  const kws = keywordsOf(state, perm);
  if ((kws.has('defender') && !kws.has('ignoresDefender')) || kws.has('cantAttack')) return false;
  const bonus = staticBonuses(state, perm);
  if (bonus.cantAttackOrBlock) return false;
  if (perm.summoningSick && !kws.has('haste')) return false;
  return !barredFromAttack(state, perm);
}

export function canBlockNow(state: GameState, perm: Permanent): boolean {
  if (!isCreaturePerm(state, perm)) return false;
  if (perm.tapped) return false;
  const kws = keywordsOf(state, perm);
  if (kws.has('cantBlock')) return false;
  if (staticBonuses(state, perm).cantAttackOrBlock) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Mana payment (auto-tap)
// ---------------------------------------------------------------------------

interface ManaSourceInfo {
  perm: Permanent;
  colors: ManaColor[];
  /** What tapping it gives: one entry per mana. A single-mana source may offer several colours. */
  units: ManaColor[][];
  /** The ways to tap it, each a list of mana; `units` is the first. */
  ways: ManaUnit[][];
  rank: number;
}

const lockCache = new WeakMap<CardDef, boolean>();
/** Is anything in play that stops activated abilities, mana abilities included? */
function stopsAbilities(state: GameState): boolean {
  for (const p of ['p1', 'p2'] as const) for (const perm of state.players[p].battlefield) {
    const def = defOf(state, perm.id);
    if (!def.static) continue;
    let v = lockCache.get(def);
    if (v === undefined) lockCache.set(def, v = /"noActivate"/.test(JSON.stringify(def.static)));
    if (v) return true;
  }
  return false;
}

export function manaSources(state: GameState, player: PlayerId, exclude: readonly string[] = []): ManaSourceInfo[] {
  const out: ManaSourceInfo[] = [];
  const locks = stopsAbilities(state);
  const swaps = manaSwaps(state);
  const bonuses = tapBonuses(state, player);
  for (const perm of state.players[player].battlefield) {
    if (perm.tapped || (locks && hasKeyword(state, perm, 'noActivate'))) continue;
    if (exclude.includes(perm.id)) continue;
    const def = defOf(state, perm.id);
    if (!def.mana || manaBarred(def)) continue;
    const creature = def.cardTypes.includes('creature');
    // Creatures with summoning sickness cannot use {T} mana abilities.
    if (creature && perm.summoningSick && !hasKeyword(state, perm, 'haste')) continue;
    let ways = sourceWays(state, player, perm, def, bonuses);
    if (!ways.length) continue;
    if (swaps.length) ways = ways.map((w) => swapMana(state, swaps, perm, w.map((u) => u.colors)).map((colors, i) => ({ ...(w[i] ?? w[0]), colors })));
    // Mana that can be spent on little else goes first.
    const special = ways[0]!.some((u) => u.only || u.rider);
    out.push({
      perm, colors: ways.length > 1 || swaps.length ? [...new Set(ways.flatMap((w) => w.flatMap((u) => u.colors)))] : def.mana.colors, units: ways[0]!.map((u) => u.colors), ways,
      rank: (def.mana.sacrifice ? 3 : creature ? 2 : def.cardTypes.includes('land') ? 0 : 1) - (special ? 0.5 : 0),
    });
  }
  // Prefer lands, then artifacts, then creatures; sources that are used up come last.
  out.sort((a, b) => a.rank - b.rank);
  return out;
}

export function unitCanPay(colors: readonly ManaColor[], pip: Pip, unit?: ManaUnit, wild?: ReadonlySet<Color2> | 'all' | null): boolean {
  if (pip === 'S') return !!unit?.kinds?.includes('snow');
  if (wild && pip !== 'C' && (wild === 'all' || colors.some((c) => wild.has(c as Color2)))) return true;
  if (wild === 'all') return true;
  if (colors.includes('any') && pip !== 'C') return true;
  if (pip.length === 3) return colors.includes(pip[0] as Color) || colors.includes(pip[2] as Color);
  return colors.includes(pip as Color2);
}

export interface ManaPlan {
  /** Permanents to tap. */
  sources: string[];
  /** Unspent mana remaining afterwards. */
  pool: Color2[];
  /** Unspent mana with strings attached remaining afterwards. */
  tied?: TiedMana[];
  /** The mana spent, one letter each (creatures or artifacts that helped give none). */
  spent?: string;
  /** What happens because this mana was spent, and the tags of where it came from. */
  riders?: { r: ManaRider; source: string }[];
  kinds?: string[];
}

/**
 * Find a deterministic way to pay `cost` from unspent mana and untapped sources, or null. `exclude`
 * lists permanents that may not be tapped (e.g. the source of an ability with a {T} cost).
 */
export function planMana(state: GameState, player: PlayerId, cost: string | null | undefined, exclude: readonly string[] = [], help?: 'convoke' | 'improvise' | 'waterbend'): ManaPlan | null {
  const parsed = parseManaCost(cost);
  if (!parsed.valid) return null;
  const pool = state.players[player].mana ?? [];
  const tied = state.players[player].tiedMana;
  const total = parsed.pips.length + parsed.generic;
  if (total === 0) return { sources: [], pool: [...pool], ...(tied ? { tied: [...tied] } : {}) };
  const sources = onlyPool(player) ? [] : manaSources(state, player, exclude);
  if (help && mayHelp(player)) {
    // Creatures or artifacts tapped to help pay come after real mana.
    for (const perm of state.players[player].battlefield) {
      const def = defOf(state, perm.id);
      if (perm.tapped || exclude.includes(perm.id) || sources.some((x) => x.perm === perm)) continue;
      if (help === 'waterbend' ? !def.cardTypes.some((t) => t === 'creature' || t === 'artifact') : !def.cardTypes.includes(help === 'convoke' ? 'creature' : 'artifact')) continue;
      const colors: ManaColor[] = help === 'convoke' ? [...def.colors] : [];
      sources.push({ perm, colors, units: [colors], ways: [[{ colors }]], rank: 9 });
    }
  }
  // Which way to tap the sources that have several: usually the first one will do.
  const several = sources.filter((s) => s.ways.length > 1);
  const picks = new Map(several.map((s) => [s, 0]));
  for (let tries = 0; tries < 64; tries++) {
    const plan = planWith(state, player, parsed, pool, tied ?? [], sources, (s) => s.ways[picks.get(s) ?? 0]!);
    if (plan) return plan;
    let i = 0;
    for (; i < several.length; i++) {
      const s = several[i]!;
      const n = picks.get(s)! + 1;
      if (n < s.ways.length) { picks.set(s, n); break; }
      picks.set(s, 0);
    }
    if (i === several.length) return null;
  }
  return null;
}

function planWith(state: GameState, player: PlayerId, parsed: ParsedCost, pool: readonly Color2[], tied: readonly TiedMana[], sources: readonly ManaSourceInfo[], wayOf: (s: ManaSourceInfo) => ManaUnit[]): ManaPlan | null {
  const wild = wildMana(state, player);
  // Every available mana: the pool first (source -1; with strings attached, before plain mana), then each source's output.
  const units: (ManaUnit & { src: number; at?: number })[] = [];
  tied.forEach((t, at) => { if (maySpend(t.only)) units.push({ colors: [t.c], src: -1, at, ...(t.kinds ? { kinds: t.kinds } : {}), ...(t.rider ? { rider: [{ colors: [t.c], r: t.rider }] } : {}) }); });
  for (const c of spendOrder(state, player, pool)) units.push({ colors: [c], src: -1 });
  sources.forEach((src, i) => { for (const u of wayOf(src)) units.push({ ...u, src: i }); });
  if (units.length < parsed.pips.length + parsed.generic) return null;

  // Most restricted coloured pips first.
  const options = (pip: Pip): number => units.filter((u) => unitCanPay(u.colors, pip, u, wild)).length;
  const pips = parsed.pips.map((pip) => ({ pip, n: options(pip) + (pip[0] === '2' ? 1000 : 0) })).sort((a, b) => a.n - b.n).map((x) => x.pip);
  const used = new Array<boolean>(units.length).fill(false);
  const gave = new Map<number, Pip>();
  const failed = new Set<string>();
  /** The colour each group of same-coloured mana has been settled on. */
  const groups = new Map<string, string>();
  const groupOf = (u: { same?: string; src: number }): string | undefined => (u.same ? `${u.src}${u.same}` : undefined);
  let doubled = 0;
  const colorFor = (u: ManaUnit, pip: Pip): string => (pip.length === 1 ? pip : u.colors.includes('any') || u.colors.includes(pip[0] as Color) ? pip[0]! : pip[2]!);
  const assign = (i: number): boolean => {
    if (i >= pips.length) return units.length - used.filter(Boolean).length >= parsed.generic + doubled * 2;
    const key = `${i}:${used.map((u) => (u ? '1' : '0')).join('')}${groups.size ? [...groups].join() : ''}:${doubled}`;
    if (failed.has(key)) return false;
    const tried = new Set<string>();
    const pip = pips[i]!;
    for (let u = 0; u < units.length; u++) {
      const unit = units[u]!;
      if (used[u] || !unitCanPay(unit.colors, pip, unit, wild)) continue;
      const g = groupOf(unit);
      const settled = g ? groups.get(g) : undefined;
      if (settled && pip !== 'S' && !pip.split('/').includes(settled)) continue;
      // Interchangeable sources need only be tried once.
      const sig = `${unit.colors.join('')}${unit.kinds?.includes('snow') ? '*' : ''}|${unit.src < 0 ? 'pool' : wayOf(sources[unit.src]!).length > 1 ? unit.src : sources[unit.src]!.rank}`;
      if (tried.has(sig)) continue;
      tried.add(sig);
      used[u] = true;
      gave.set(u, pip);
      const fixes = g && !settled && pip !== 'S' && unitCanPay(unit.colors, pip);
      if (fixes) groups.set(g, unit.colors.includes('any') && pip[0] === '2' ? pip[2]! : colorFor(unit, pip));
      if (assign(i + 1)) return true;
      used[u] = false;
      gave.delete(u);
      if (fixes) groups.delete(g);
    }
    if (pip[0] === '2') {
      doubled++;
      if (assign(i + 1)) return true;
      doubled--;
    }
    failed.add(key);
    return false;
  };
  if (!assign(0)) return null;
  const tapped = new Set<number>();
  units.forEach((u, i) => { if (used[i] && u.src >= 0) tapped.add(u.src); });
  for (let g = 0; g < parsed.generic + doubled * 2; g++) {
    // Unspent mana and leftovers of sources already being tapped first, then the next source.
    let pick = units.findIndex((u, i) => !used[i] && (u.src < 0 || tapped.has(u.src)));
    if (pick < 0) pick = units.findIndex((_, i) => !used[i]);
    if (pick < 0) return null;
    used[pick] = true;
    if (units[pick]!.src >= 0) tapped.add(units[pick]!.src);
  }
  const left: Color2[] = [];
  const keep = tied.filter((t, at) => !units.some((u, i) => used[i] && u.at === at));
  const riders: { r: ManaRider; source: string }[] = [];
  const kinds: string[] = [];
  const spent = units.map((u, i) => {
    if (!used[i] || (u.src >= 0 && sources[u.src]!.rank === 9)) return '';
    const g = groupOf(u);
    const pip = gave.get(i);
    const c = (g ? groups.get(g) : undefined) ?? (pip && pip !== 'S' && unitCanPay(u.colors, pip) ? (pip[0] === '2' ? pip[2]! : colorFor(u, pip)) : u.colors[0]!);
    const color = c === 'any' ? 'W' : c;
    if (u.kinds) kinds.push(...u.kinds);
    for (const x of u.rider ?? []) if (x.colors.includes('any') || x.colors.includes(color as ManaColor)) riders.push({ r: x.r, source: u.src < 0 ? tied[u.at!]!.src ?? '' : sources[u.src]!.perm.id });
    return color;
  }).join('');
  units.forEach((u, i) => {
    if (used[i] || (u.src >= 0 && !tapped.has(u.src)) || u.at !== undefined) return;
    const g = groupOf(u);
    const c = (g ? groups.get(g) as Color2 | undefined : undefined) ?? (u.src < 0 ? u.colors[0] as Color2 : settleColor(state, player, u.colors));
    if (g) groups.set(g, c);
    if (u.only || u.rider || u.kinds) keep.push({ c, ...(u.only ? { only: u.only } : {}), ...(u.rider ? { rider: u.rider[0]!.r, src: sources[u.src]!.perm.id } : {}), ...(u.kinds ? { kinds: u.kinds } : {}) });
    else left.push(c);
  });
  return {
    sources: [...tapped].sort((a, b) => a - b).map((i) => sources[i]!.perm.id), pool: left, spent,
    ...(keep.length ? { tied: keep } : {}), ...(riders.length ? { riders } : {}), ...(kinds.length ? { kinds } : {}),
  };
}

export function findManaPayment(state: GameState, player: PlayerId, cost: string | null | undefined, exclude: readonly string[] = []): string[] | null {
  return planMana(state, player, cost, exclude)?.sources ?? null;
}

/** Change the generic part of a cost; it never goes below zero. */
export function reduceGeneric(cost: string, n: number): string {
  if (n === 0) return cost;
  let generic = -n;
  const rest = cost.replace(/\{(\d+)\}/g, (_m, d: string) => { generic += Number(d); return ''; });
  return `${generic > 0 ? `{${generic}}` : ''}${rest}`;
}

/** What a spell costs after effects that make it cost more or less. */
export function adjustCost(state: GameState, player: PlayerId, instanceId: string, cost: string, def: CardDef = defOf(state, instanceId), used?: string[]): string {
  let n = 0;
  let floor = 0;
  const colored: { less: string; times: number; spill: boolean }[] = [];
  for (const l of def.cast?.less ?? []) {
    const ctx = { controller: player, sourceId: instanceId, ...(used ? { used } : {}) };
    if (l.aim || !checkCond(state, l.if, ctx)) continue;
    n += l.n * evalAmt(state, l.per, ctx);
    if (l.pips) colored.push({ less: l.pips, times: evalAmt(state, l.per, ctx), spill: true });
  }
  for (const p of ['p1', 'p2'] as const) for (const perm of abilityHolders(state, p)) {
    for (const st of defOf(state, perm.id).static ?? []) {
      if (st.kind !== 'costLess' || (st.who !== 'any' && (st.who === 'you') !== (p === player))) continue;
      if (!cardInZoneMatches(def, parseQuery(st.q)) || !checkCond(state, st.if, { controller: p, sourceId: perm.id })) continue;
      if (st.aim || !costApplies(state, st, player, instanceId, def)) continue;
      if (st.floor) floor = Math.max(floor, st.floor);
      if (st.pips) colored.push({ less: st.pips, times: st.per ? evalAmt(state, st.per, { controller: p, sourceId: perm.id }) : 1, spill: !!st.spill });
      n += st.n * (st.per ? evalAmt(state, st.per, { controller: p, sourceId: perm.id }) : 1);
      if (st.add) cost += st.add;
    }
  }
  for (const c of colored) cost = reducePips(cost, c.less, c.times, c.spill);
  cost = reduceGeneric(mergeGeneric(cost), n);
  return floor ? atLeast(cost, floor) : cost;
}

/** How many times a static ability of this kind applies to the player. */
export function sumStatic(state: GameState, player: PlayerId, kind: 'extraLand' | 'noMaxHand'): number {
  let n = 0;
  for (const perm of abilityHolders(state, player)) for (const st of defOf(state, perm.id).static ?? []) if (st.kind === kind && (st.kind !== 'extraLand' || checkCond(state, st.if, { controller: player, sourceId: perm.id }, true))) n += st.kind === 'extraLand' ? st.n : 1;
  return n;
}

/** Replace each {X} in a cost by a number. */
export function costWithX(cost: string | null | undefined, x: number): string {
  return (cost ?? '').replace(/\{X\}/g, x > 0 ? `{${x}}` : '');
}
export const hasX = (cost: string | null | undefined): boolean => !!cost && cost.includes('{X}');

export function addCosts(...costs: (string | null | undefined)[]): string {
  return costs.filter(Boolean).join('');
}

export function canPayMana(state: GameState, player: PlayerId, cost: string | null | undefined, exclude: readonly string[] = [], help?: 'convoke' | 'improvise' | 'waterbend'): boolean {
  return planMana(state, player, cost, exclude, help) !== null;
}

// ---------------------------------------------------------------------------
// Targeting
// ---------------------------------------------------------------------------

export function permMatchesKind(state: GameState, perm: Permanent, kind: TargetKind, player: PlayerId, sourceId?: string): boolean {
  const def = defOf(state, perm.id);
  const types = def.cardTypes;
  const isCreature = types.includes('creature');
  const isArt = types.includes('artifact');
  const isEnch = types.includes('enchantment');
  const isLand = types.includes('land');
  const opp = opponentOf(player);
  switch (kind) {
    case 'anyTarget':
      return isCreature || types.includes('planeswalker');
    case 'creature': return isCreature;
    case 'creatureYouControl': return isCreature && perm.controller === player;
    case 'opponentCreature': return isCreature && perm.controller === opp;
    case 'otherCreature': return isCreature && perm.id !== sourceId;
    case 'nonblackCreature': return isCreature && !def.colors.includes('B');
    case 'nonartifactCreature': return isCreature && !isArt;
    case 'nonartifactNonblackCreature': return isCreature && !isArt && !def.colors.includes('B');
    case 'artifact': return isArt;
    case 'enchantment': return isEnch;
    case 'artifactOrEnchantment': return isArt || isEnch;
    case 'permanent': return true;
    case 'nonlandPermanent': return !isLand;
    case 'nonlandPermanentYouControl': return !isLand && perm.controller === player;
    case 'permanentYouControl': return perm.controller === player;
    case 'land': return isLand;
    default: return isQuery(kind) && !parseQuery(kind).z && permMatches(state, perm, parseQuery(kind), player, sourceId);
  }
}

/** Legal targets for `kind` from `player`'s point of view, in deterministic order. */
export function targetCandidates(state: GameState, player: PlayerId, kind: TargetKind, sourceId?: string, colors: readonly Color[] = [], from?: CardDef): string[] {
  return reading(state, () => candidatesNow(state, player, kind, sourceId, colors, from));
}
function candidatesNow(state: GameState, player: PlayerId, kind: TargetKind, sourceId: string | undefined, colors: readonly Color[], from: CardDef | undefined): string[] {
  const opp = opponentOf(player);
  const out: string[] = [];
  const source = from ?? (sourceId && state.cardOf[sourceId] ? lastDef(state, sourceId) : undefined);
  // Spells are cast and checked without a source; what a permanent card aims at as it enters is an ability's target.
  const spell = !sourceId && (!from || from.cardTypes.some((t) => t === 'instant' || t === 'sorcery' || t === 'enchantment'));
  const canTargetPerm = (perm: Permanent): boolean => { const kws = keywordsOf(state, perm); return !(spell && kws.has('noSpells')) && targetAllowed(kws, perm.controller === player, colors, source); };
  const players = [player, opp].filter((p) => !hasRule(state, p, 'shroud') && (p === player || !hasRule(state, p, 'hexproof')) && !playerProtected(state, p, source, player));
  const permKinds: TargetKind[] = [
    'anyTarget', 'creature', 'creatureYouControl', 'opponentCreature', 'otherCreature',
    'nonblackCreature', 'nonartifactCreature', 'nonartifactNonblackCreature',
    'artifact', 'enchantment', 'artifactOrEnchantment', 'permanent', 'nonlandPermanent', 'nonlandPermanentYouControl',
    'permanentYouControl', 'land',
  ];
  const q = isQuery(kind) ? parseQuery(kind) : null;
  if (permKinds.includes(kind) || (q && !q.z)) {
    for (const p of [player, opp]) {
      for (const perm of state.players[p].battlefield) {
        if (permMatchesKind(state, perm, kind, player, sourceId) && canTargetPerm(perm)) out.push(perm.id);
      }
    }
  }
  if (q) {
    if (q.pl === 'any') out.push(...players);
    else if (q.pl === 'opp' && players.includes(opp)) out.push(opp);
    if (q.z === 'stack') {
      for (const item of state.stack) {
        if (q.ab && item.kind === 'ability') { if (abilityFits(state, item, q, player)) out.push(item.id); continue; }
        if (q.abil ? !abilityTargetable(state, item, q) : item.kind !== 'spell') continue;
        if ((q.single && item.targets.filter(Boolean).length !== 1) || (q.ab && q.ab !== 'also') || (q.ctl === 'you' && item.controller !== player) || (q.ctl === 'opp' && item.controller === player)) continue;
        if (cardInZoneMatches(item.kind === 'ability' ? lastDef(state, item.card) : defOf(state, item.card), q)) out.push(item.id);
      }
    } else if (q.z === 'gy') {
      for (const p of [player, opp]) {
        if ((q.ctl === 'you' && p !== player) || (q.ctl === 'opp' && p === player)) continue;
        for (const id of state.players[p].graveyard) if (!(q.oth && id === sourceId) && gyNowOk(state, id, q, sourceId) && cardInZoneMatches(defOf(state, id), q)) out.push(id);
      }
    }
  } else if (kind === 'anyTarget' || kind === 'player' || kind === 'anyPlayer') {
    out.push(...players);
  } else if (kind === 'opponent') {
    if (players.includes(opp)) out.push(opp);
  } else if (kind === 'spell' || kind === 'creatureSpell' || kind === 'noncreatureSpell') {
    for (const item of state.stack) {
      if (item.kind !== 'spell') continue;
      const def = defOf(state, item.card);
      if (kind === 'spell' || (kind === 'creatureSpell' && def.cardTypes.includes('creature')) || (kind === 'noncreatureSpell' && !def.cardTypes.includes('creature'))) {
        out.push(item.id);
      }
    }
  } else if (kind === 'creatureInYourGraveyard') {
    for (const id of state.players[player].graveyard) if (isCreatureCard(defOf(state, id))) out.push(id);
  } else if (kind === 'instantOrSorceryInYourGraveyard') {
    for (const id of state.players[player].graveyard) {
      const t = defOf(state, id).cardTypes;
      if (t.includes('instant') || t.includes('sorcery')) out.push(id);
    }
  } else if (kind === 'creatureInAnyGraveyard') {
    for (const p of [player, opp]) for (const id of state.players[p].graveyard) if (isCreatureCard(defOf(state, id))) out.push(id);
  }
  return out;
}

export function isLegalTarget(state: GameState, player: PlayerId, kind: TargetKind, targetId: string, sourceId?: string, colors: readonly Color[] = [], from?: CardDef): boolean {
  return targetCandidates(state, player, kind, sourceId, colors, from).includes(targetId);
}

/** Human-readable label for a target reference (permanent, player or stack item). */
export function targetLabel(state: GameState, targetId: string): string {
  if (targetId === 'p1' || targetId === 'p2') return targetId;
  const stack = findStackItem(state, targetId);
  if (stack) {
    if (stack.kind === 'spell') return cardNameOf(state, stack.card);
    return stack.abilityName || 'ability';
  }
  const found = findPermanent(state, targetId);
  if (found) return defOf(state, found.perm.id).name;
  if (state.cardOf[targetId]) return cardNameOf(state, targetId);
  return targetId;
}

// ---------------------------------------------------------------------------
// Misc helpers
// ---------------------------------------------------------------------------

export function isColor(def: CardDef, color: Color): boolean {
  return def.colors.includes(color);
}

export function cardTypeSet(def: CardDef): Set<CardType> {
  return new Set(def.cardTypes);
}

export function isTokenId(state: GameState, instanceId: string): boolean {
  const cardId = state.cardOf[instanceId];
  return !!cardId && !!state.cardDefs[cardId]?.isToken;
}

export function describeCardTypes(def: CardDef): string {
  return def.typeLine;
}

export function manaProductionLabel(mana: ManaProduction | undefined): string {
  if (!mana) return '';
  return mana.colors.map((c) => (c === 'any' ? 'any colour' : c)).join(' or ');
}

export function colorCode(c: Color | 'C' | 'any'): string {
  return c;
}
