// Combat, untapping, control, phasing and turn structure beyond the basics: control and other changes that last as long as
// something holds, goad, extra blocks, bands, extra and skipped phases, phasing, and Auras on players.
import type {
  ChangeStatic, Color, Cond, Effect, EffectCtx, EffectTarget, GameEvent, GameState, Keyword, Modifier, PendingChoice, PermanentEffectTarget, Permanent, PlayerId, Query, QueryKind, Side, Step,
} from './types.js';
import {
  canPayMana, cardInZoneMatches, defOf, effectivePower, effectiveToughness, evalAmt, findPermanent, hasKeyword, hasSubtype, infoAbout, isCreaturePerm, isQuery,
  keywordsOf, opponentOf, parseQuery, permMatches, permsMatching,
} from './core.js';
import { lastDef, nextStamp, refreshDerived } from './layers.js';
import {
  attachPermanent, changeControl, endGame, gainLife, loseLife, payManaCost, refs, requestChoice, resolvePermanentTargets, resolvePlayerTargets, tapPerm, untapPerm,
} from './effects.js';
import { attackTax, hasRule, paramsOf, protectsFrom, rulesOn } from './rules.js';
import { possibleAttackers } from './legal.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * What a lasting effect depends on: `by` controls the source, the source is on the battlefield, is tapped (and controlled),
 * is attached to it; it is enchanted; `by` controls it; this combat phase goes on.
 */
export interface Hold { source: string; how: HoldHow; by?: PlayerId; /** Which combat of the turn. */ n?: number }
export type HoldHow = 'controlled' | 'here' | 'tapped' | 'controlledTapped' | 'attached' | 'enchanted' | 'theirs' | 'combat';

export type RulesEffect =
  /** `to` (default you) gains control, for good, for a while, or for as long as `how` holds. */
  | { kind: 'takeControl'; target: PermanentEffectTarget; to?: EffectTarget; /** They are then the ones spoken of ('mem'). */ note?: boolean; how?: HoldHow; until?: 'endOfTurn' } & Side
  /** Each player gains control of the matching permanents they own. */
  | { kind: 'ownersControl'; q: QueryKind }
  | { kind: 'exchangeControl'; a: PermanentEffectTarget; b: PermanentEffectTarget }
  /** Each player gains control of all matching permanents the other controls, until end of turn. */
  | { kind: 'swapSides'; q: QueryKind }
  /** Life becomes the starting life total. */
  | { kind: 'startingLife'; player: EffectTarget }
  /** Changes that last for as long as `how` holds. */
  | { kind: 'whileHeld'; target: PermanentEffectTarget; how: HoldHow; power?: number; toughness?: number; keywords: Keyword[] } & Side
  /** Becomes something else for good, or for as long as `how` holds. */
  | { kind: 'changeWhile'; target: PermanentEffectTarget; how?: HoldHow; change: Omit<ChangeStatic, 'kind' | 'to' | 'if' | 'per'>; keywords?: Keyword[] } & Side
  /** Its power, toughness or both become equal to the other's until end of turn; `swap`: they exchange them. */
  | { kind: 'swapSizes'; target: PermanentEffectTarget; of: PermanentEffectTarget; what: 'power' | 'toughness' | 'both'; swap?: boolean }
  | { kind: 'goad'; target: PermanentEffectTarget; how?: HoldHow } & Side
  | { kind: 'phaseOut'; target: PermanentEffectTarget; how?: HoldHow; tapped?: boolean } & Side
  /** Everything phased out phases in as everything with phasing phases out. */
  | { kind: 'phaseSwap' }
  /** Suspected: menace and can't block, until it no longer is. */
  | { kind: 'suspectIt'; target: PermanentEffectTarget; off?: boolean }
  /** Untaps the tapped ones and taps the untapped ones, all at once. */
  | { kind: 'tapSwap'; q: QueryKind }
  | { kind: 'extraPhases'; add: ('combat' | 'main')[] }
  | { kind: 'skipNext'; player: EffectTarget; what: 'untap' | 'turn' | 'combat' | 'combats'; count?: number }
  | { kind: 'winGame'; player: EffectTarget }
  /** Exchange life totals, or your life total with the source's power or toughness. */
  | { kind: 'lifeSwap'; a: EffectTarget; b: EffectTarget | 'selfPower' | 'selfToughness' }
  | { kind: 'becomeBlocked'; target: PermanentEffectTarget }
  /** Attach an Aura or Equipment to something else it can be attached to. */
  | { kind: 'moveAttachment'; what: PermanentEffectTarget; to: PermanentEffectTarget }
  /** Blocks the attacker (default the source) this turn if able. */
  | { kind: 'mustBlockIt'; target: PermanentEffectTarget; attacker?: PermanentEffectTarget } & Side
  /** The player taps any number of matching permanents, which are then the ones spoken of. */
  | { kind: 'tapAnyNumber'; q: QueryKind; act?: 'untap'; player?: EffectTarget; min?: number; max?: number; /** Mana paid for each. */ each?: string }
  /** Power, toughness, or both become this until end of turn. */
  | { kind: 'doubleSize'; target: PermanentEffectTarget; what: 'power' | 'toughness' | 'both' };

export type RulesCond =
  /** The source hasn't dealt damage since it entered. */
  | { k: 'neverDealt' }
  | { k: 'dungeonDone' }
  /** A permanent like this (or another one) entered under your control this turn, even if it is gone. */
  | { k: 'cameToday'; q: string; oth?: boolean; min?: number }
  /** The source attacked during its controller's last turn. */
  | { k: 'attackedLast'; who: 'self' | 'host' }
  /** Your life total is at least this much above the starting life total. */
  | { k: 'overStartLife'; by: number }
  /** This is the first combat phase of the turn. */
  | { k: 'inCombat' } | { k: 'afterBlocks' } | { k: 'firstCombat' }
  | { k: 'isMonarch'; who: 'opp' | 'host' }
  /** No colour is more common among all permanents than this one. */
  | { k: 'commonColor'; c: Color }
  /** This is an extra turn. */
  | { k: 'extraTurn' }
  /** The source was blocked this turn. */
  | { k: 'wasBlocked' }
  /** You (or with 'host' what this is attached to) are controlled by the player: "as long as you control enchanted creature". */
  | { k: 'hostIs'; who: 'you' | 'opp' }
  /** The attacking player has more of these than you. */
  | { k: 'fewerThanAttacker'; q: QueryKind };

export type RulesChoice = { kind: 'rulesPick'; player: PlayerId; op: 'staysTapped' | 'untapSome' | 'band' | 'tapAny'; key?: string; ids?: string[]; act?: 'untap'; each?: string };

export type RulesEvent =
  | { type: 'permanentPhased'; player: PlayerId; card: string; permanentId: string; out: boolean }
  | { type: 'becameBlocked'; player: PlayerId; permanentId: string }
  | { type: 'phaseSkipped'; player: PlayerId; what: 'untap' | 'turn' | 'combat' | 'combats' }
  | { type: 'exerted'; player: PlayerId; permanentId: string; card: string }
  | { type: 'goaded'; player: PlayerId; permanentId: string; card: string }
  | { type: 'lifeSwapped'; player: PlayerId };

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** The creature a key of `blocks` stands for: a creature that blocks several has more than one key ("c5", "c5+2"). */
export const blockerOf = (key: string): string => { const at = key.indexOf('+'); return at < 0 ? key : key.slice(0, at); };

const REFS: Record<string, (ctx: Partial<EffectCtx>) => string | undefined> = {
  '@chosen0': (c) => c.targets?.[0], '@chosen1': (c) => c.targets?.[1], '@chosen2': (c) => c.targets?.[2], '@subject': (c) => c.subject, '@paid': (c) => c.paid?.[0], '@mem': (c) => c.mem?.[0],
  '@who': (c) => c.subjectPlayer, '@you': (c) => c.controller,
};
/** The kind without its ties to other targets, to list what could be chosen at all. */
export function looseKind<T extends string>(kind: T): T {
  const q = JSON.parse(kind.slice(2)) as Query;
  const rel = q.rel?.filter((r) => !r.to.startsWith('@chosen'));
  if (rel?.length) q.rel = rel; else delete q.rel;
  return `q:${JSON.stringify(q)}` as T;
}
/** Fill in the objects a query of a resolving effect is about. */
export function bindRefs<T extends string>(kind: T, ctx: Partial<EffectCtx>): T {
  if (!kind.includes('"@') && !kind.includes('"xv"')) return kind;
  let out: string = kind.replace(/"(@(?:chosen\d|subject|paid|mem|who|you))"/g, (_m, r: string) => JSON.stringify(REFS[r]?.(ctx) ?? ''));
  if (out.includes('"xv"')) out = `q:${JSON.stringify(withX(JSON.parse(out.slice(2)) as Query, ctx.x ?? 0))}`;
  return out as T;
}
/** A target "with mana value X" once X is known. */
export function withX(q: Query, x: number): Query {
  if (!q.xv) return q;
  const { xv, ...rest } = q;
  const at = xv.of === 'mv' ? { mvmax: x, ...(xv.is === '=' ? { mvmin: x } : {}) } : { pmax: x, ...(xv.is === '=' ? { pmin: x } : {}) };
  return { ...rest, ...at };
}

const permOrLeft = (state: GameState, id: string | undefined): Permanent | undefined => (id ? findPermanent(state, id)?.perm ?? state.left?.[id]?.perm : undefined);
const CREATURE_TYPES = (state: GameState, id: string): string[] => { const d = lastDef(state, id); return d.cardTypes.includes('creature') ? d.subtypes.filter((s) => !['Aura', 'Equipment', 'Vehicle', 'Saga', 'Food', 'Treasure', 'Clue', 'Blood', 'Map'].includes(s)) : []; };

function related(state: GameState, perm: Permanent, is: NonNullable<Query['rel']>[number]['is'], id: string): boolean {
  const pairs = Object.entries(state.combat?.blocks ?? {});
  switch (is) {
    case 'not': return perm.id !== id;
    case 'is': return perm.id === id;
    case 'controlledBy': return perm.controller === id;
    case 'blocking': return pairs.some(([b, a]) => a === id && blockerOf(b) === perm.id);
    case 'blockedBy': return pairs.some(([b, a]) => a === perm.id && blockerOf(b) === id);
    case 'foughtWith': return pairs.some(([b, a]) => (a === id && blockerOf(b) === perm.id) || (a === perm.id && blockerOf(b) === id));
    case 'blockedNow': return !!state.duels?.some(([b, a]) => a === id && b === perm.id);
    case 'blockedByNow': return !!state.duels?.some(([b, a]) => b === id && a === perm.id);
    case 'attachedTo': return perm.attachedTo === id;
    default: break;
  }
  if (!state.cardOf[id]) return false;
  const a = lastDef(state, perm.id), b = lastDef(state, id);
  switch (is) {
    case 'sharesColor': return a.colors.some((c) => b.colors.includes(c));
    case 'sameName': return a.name === b.name;
    case 'shareCardType': return a.cardTypes.some((t) => b.cardTypes.includes(t));
    case 'shareArtifactOrCreature': return a.cardTypes.some((t) => (t === 'artifact' || t === 'creature') && b.cardTypes.includes(t));
    case 'sharesType': return CREATURE_TYPES(state, id).some((t) => hasSubtype(a, t)) || CREATURE_TYPES(state, perm.id).some((t) => hasSubtype(b, t));
    default: break;
  }
  const other = permOrLeft(state, id);
  if (!other) return false;
  const known = infoAbout(state, {}, id);
  if (is === 'mvUpTo') return a.manaValue <= b.manaValue;
  const power = known?.power ?? effectivePower(state, other);
  return is === 'powerUpTo' ? effectivePower(state, perm) <= power : effectivePower(state, perm) < power;
}

export function rulesPermMatch(state: GameState, perm: Permanent, q: Query, player: PlayerId, sourceId: string | undefined, printed: boolean): boolean {
  if (q.or && !q.or.some((x) => permMatches(state, perm, x, player, sourceId, printed))) return false;
  if (q.not && permMatches(state, perm, q.not, player, sourceId, printed)) return false;
  if (q.blkd !== undefined) {
    const c = state.combat;
    if (!c?.attackers.includes(perm.id) || (Object.values(c.blocks).includes(perm.id) || !!c.forced?.includes(perm.id)) !== q.blkd) return false;
  }
  if (q.solo !== undefined && (state.combat?.attackers.length === 1 && state.combat.attackers[0] === perm.id) !== q.solo) return false;
  if (q.foughtNow) {
    const attacked = perm.attackedTurn === state.turn, blocked = !!state.duels?.some(([b]) => b === perm.id);
    if (q.foughtNow === 'duel') { if (!state.duels?.some(([b, a]) => b === perm.id || a === perm.id)) return false; } else if (!(q.foughtNow === 'attacked' ? attacked : q.foughtNow === 'blocked' ? blocked : attacked || blocked)) return false;
  }
  if (q.atPl && (!state.combat?.attackers.includes(perm.id) || state.combat.targets?.[perm.id])) return false;
  if (q.lastAtk !== undefined && (!!perm.lastAttack && perm.lastAttack === state.lastTurnOf?.[perm.controller]) !== q.lastAtk) return false;
  if (q.susp && !perm.counters?.suspected) return false;
  if (q.commonCol && !defOf(state, perm.id).colors.some((c) => commonColors(state).includes(c))) return false;
  if (q.sameHost && (!perm.attachedTo || perm.attachedTo !== permOrLeft(state, sourceId)?.attachedTo)) return false;
  if (q.auraBy && !perm.attachments.some((id) => { const x = findPermanent(state, id)?.perm; return !!x && x.controller === player && hasSubtype(defOf(state, id), 'Aura'); })) return false;
  if (q.ctlHost !== undefined && (perm.controller === hostPlayer(state, sourceId)) !== q.ctlHost) return false;
  if (q.rel) {
    for (const r of q.rel) {
      const id = r.to === '@self' ? sourceId : r.to === '@host' ? permOrLeft(state, sourceId)?.attachedTo : r.to;
      if (!id || !related(state, perm, r.is, id)) return false;
    }
  }
  if (!q.goad && !q.ptEq && !q.tall && !q.cmpA && !q.extreme) return true;
  if (!printed) return measured(state, perm, q, player, sourceId, printed);
  // Static abilities that look at keywords or sizes may depend on each other: two levels deep, only what is printed counts.
  if (deep >= 2) {
    const def = defOf(state, perm.id), p = def.power ?? 0, t = def.toughness ?? 0;
    return !q.goad && !q.cmpA && !q.extreme && (!q.ptEq || p === t) && (!q.tall || t > p);
  }
  deep++;
  try { return measured(state, perm, q, player, sourceId, printed); } finally { deep--; }
}
let deep = 0;

/** The parts of a query that ask for keywords and sizes as they are now. */
function measured(state: GameState, perm: Permanent, q: Query, player: PlayerId, sourceId: string | undefined, printed: boolean): boolean {
  if (q.goad && !paramsOf(keywordsOf(state, perm), 'goaded').length) return false;
  if (q.ptEq && effectivePower(state, perm) !== effectiveToughness(state, perm)) return false;
  if (q.tall && effectiveToughness(state, perm) <= effectivePower(state, perm)) return false;
  if (q.cmpA) {
    const v = q.cmpA.of === 'mv' ? defOf(state, perm.id).manaValue : q.cmpA.of === 'power' ? effectivePower(state, perm) : effectiveToughness(state, perm);
    const n = evalAmt(state, q.cmpA.a, { controller: player, ...(sourceId ? { sourceId } : {}) });
    if (!(q.cmpA.is === '<' ? v < n : q.cmpA.is === '=' ? v === n : v <= n)) return false;
  }
  if (q.extreme) {
    const { extreme, extremeOwn, ...rest } = q;
    const v = (x: Permanent): number => (extreme.endsWith('Mv') ? defOf(state, x.id).manaValue : effectivePower(state, x));
    const all = [...state.players.p1.battlefield, ...state.players.p2.battlefield].filter((x) => (!extremeOwn || x.controller === perm.controller) && permMatches(state, x, rest, player, sourceId, printed)).map(v);
    if (!all.length || v(perm) !== (extreme.startsWith('least') ? Math.min(...all) : Math.max(...all))) return false;
  }
  return true;
}

/** The player an Aura is attached to, or the controller of the permanent it is attached to. */
export function hostPlayer(state: GameState, sourceId: string | undefined): PlayerId | undefined {
  const at = permOrLeft(state, sourceId)?.attachedTo;
  if (at === 'p1' || at === 'p2') return at;
  return at ? permOrLeft(state, at)?.controller : undefined;
}

const COMBAT: readonly Step[] = ['beginCombat', 'declareAttackers', 'declareBlockers', 'combatDamage', 'endCombat'];

/** The most common colour among all permanents, or all that are tied for it. */
export function commonColors(state: GameState): Color[] {
  const n = (['W', 'U', 'B', 'R', 'G'] as const).map((c) => [c, [...state.players.p1.battlefield, ...state.players.p2.battlefield].filter((x) => defOf(state, x.id).colors.includes(c)).length] as const);
  const most = Math.max(...n.map(([, x]) => x));
  return most > 0 ? n.filter(([, x]) => x === most).map(([c]) => c) : [];
}

export function rulesCond(state: GameState, c: Cond, ctx: Partial<EffectCtx> & { controller: PlayerId }): boolean | undefined {
  const me = permOrLeft(state, ctx.sourceId);
  switch (c.k) {
    case 'neverDealt': return !!me && !me.dealt;
    case 'attackedLast': {
      const perm = c.who === 'self' ? me : permOrLeft(state, me?.attachedTo);
      return !!perm?.lastAttack && perm.lastAttack === state.lastTurnOf?.[perm.controller];
    }
    case 'cameToday': {
      const q = parseQuery(c.q as `q:${string}`);
      const fits = (x: { id: string; card?: string }): boolean => (c.oth && x.id === ctx.sourceId ? false : q.fd || !x.card ? !x.card && (q.fd || q.t?.includes('creature')) === true && !q.st : cardInZoneMatches(state.cardDefs[x.card]!, q));
      return (state.turnFacts?.came?.filter((x) => x.by === ctx.controller && fits(x)).length ?? 0) >= (c.min ?? 1);
    }
    case 'dungeonDone': return !!state.players[ctx.controller].dungeonsDone;
    case 'overStartLife': return state.players[ctx.controller].life >= (state.startLife ?? 20) + c.by;
    case 'inCombat': return COMBAT.includes(state.step);
    case 'afterBlocks': return !!state.combat?.blocksDeclared;
    case 'firstCombat': return (state.combats ?? 0) <= 1;
    case 'commonColor': return commonColors(state).includes(c.c);
    case 'extraTurn': return !!state.extraTurnNow;
    case 'isMonarch': return state.monarch !== undefined && state.monarch === (c.who === 'opp' ? opponentOf(ctx.controller) : hostPlayer(state, ctx.sourceId));
    case 'wasBlocked': return !!state.duels?.some(([, a]) => a === ctx.sourceId);
    case 'hostIs': return hostPlayer(state, ctx.sourceId) === (c.who === 'you' ? ctx.controller : opponentOf(ctx.controller));
    case 'fewerThanAttacker': return permsMatching(state, c.q, state.activePlayer).filter((x) => x.controller === state.activePlayer).length > permsMatching(state, c.q, ctx.controller).filter((x) => x.controller === ctx.controller).length;
    default: return undefined;
  }
}

// ---------------------------------------------------------------------------
// Things that last as long as something holds
// ---------------------------------------------------------------------------

export function stillHeld(state: GameState, hold: Hold, perm: Permanent): boolean {
  const source = findPermanent(state, hold.source)?.perm;
  switch (hold.how) {
    case 'controlled': return source?.controller === hold.by;
    case 'here': return !!source;
    case 'tapped': return !!source?.tapped;
    case 'controlledTapped': return !!source?.tapped && source.controller === hold.by;
    case 'attached': return source?.attachedTo === perm.id;
    case 'enchanted': return perm.attachments.some((id) => hasSubtype(defOf(state, id), 'Aura'));
    case 'theirs': return perm.controller === hold.by;
    case 'combat': return COMBAT.includes(state.step) && hold.n === (state.combats ?? 0);
  }
}
const holdFor = (state: GameState, ctx: EffectCtx, how: HoldHow): Hold => ({ source: ctx.sourceId ?? '', how, by: ctx.controller, ...(how === 'combat' ? { n: state.combats ?? 0 } : {}) });

/** Drop everything whose reason has ended. */
export function endHeld(state: GameState, events: GameEvent[]): void {
  for (const p of ['p1', 'p2'] as const) {
    for (const perm of [...state.players[p].battlefield]) {
      if (perm.modifiers?.some((m) => m.held && !stillHeld(state, m.held, perm))) {
        perm.modifiers = perm.modifiers.filter((m) => !m.held || stillHeld(state, m.held, perm));
        if (!perm.modifiers.length) delete perm.modifiers;
      }
      if (perm.changes?.some((c) => c.held && !stillHeld(state, c.held, perm))) {
        perm.changes = perm.changes.filter((c) => !c.held || stillHeld(state, c.held, perm));
        if (!perm.changes.length) delete perm.changes;
      }
    }
    for (const perm of [...(state.players[p].phased ?? [])]) if (perm.phasedUntil && !stillHeld(state, perm.phasedUntil, perm)) { delete perm.phasedUntil; phaseIn(state, perm, events); }
  }
}

/** Has the reason for `held` ended? The changed control of a permanent goes back when it has. */
export function holdOver(state: GameState, perm: Permanent, held: NonNullable<Permanent['heldBy']>): boolean {
  return held.hold ? !stillHeld(state, held.hold, perm) : findPermanent(state, held.aura)?.perm.attachedTo !== perm.id;
}

function takeControl(state: GameState, ctx: EffectCtx, perm: Permanent, to: PlayerId, e: { how?: HoldHow; until?: 'endOfTurn' }, events: GameEvent[]): void {
  if (perm.controller === to) return;
  const before = perm.controller;
  if (e.how) {
    const hold = holdFor(state, ctx, e.how);
    if (e.how !== 'enchanted' && !stillHeld(state, hold, perm)) return;
    const from = perm.controlReturnsTo ?? before;
    delete perm.controlReturnsTo;
    perm.heldBy = { aura: hold.source, from, hold, ...(perm.heldBy ? { prev: perm.heldBy } : {}) };
  } else if (e.until) perm.controlReturnsTo ??= before;
  else {
    delete perm.controlReturnsTo;
    if (perm.heldBy?.hold) delete perm.heldBy;
  }
  changeControl(state, perm, to, events);
}

const lasting = (perm: Permanent, m: Omit<Modifier, 'power' | 'toughness'> & Partial<Modifier>): void => { (perm.modifiers ??= []).push({ power: 0, toughness: 0, ...m }); };

// ---------------------------------------------------------------------------
// Phasing
// ---------------------------------------------------------------------------

export function phaseOut(state: GameState, perm: Permanent, events: GameEvent[], withId?: string): void {
  const side = state.players[perm.controller];
  const at = side.battlefield.indexOf(perm);
  if (at < 0) return;
  if (state.combat) leaveCombat(state, perm.id);
  side.battlefield.splice(at, 1);
  (side.phased ??= []).push(perm);
  if (withId) perm.phasedWith = withId;
  else if (perm.attachedTo) {
    const host = findPermanent(state, perm.attachedTo)?.perm;
    if (host) host.attachments = host.attachments.filter((x) => x !== perm.id);
  }
  events.push({ type: 'permanentPhased', player: perm.controller, card: lastDef(state, perm.id).id, permanentId: perm.id, out: true });
  for (const id of perm.attachments) { const a = findPermanent(state, id)?.perm; if (a) phaseOut(state, a, events, perm.id); }
}

export function phaseIn(state: GameState, perm: Permanent, events: GameEvent[]): void {
  const side = state.players[perm.controller];
  side.phased = side.phased?.filter((x) => x !== perm);
  if (!side.phased?.length) delete side.phased;
  side.battlefield.push(perm);
  if (perm.phasedWith) delete perm.phasedWith;
  else if (perm.attachedTo && perm.attachedTo !== 'p1' && perm.attachedTo !== 'p2') {
    const host = findPermanent(state, perm.attachedTo)?.perm;
    if (host) host.attachments.push(perm.id); else delete perm.attachedTo;
  }
  if (perm.phasedTapped) { delete perm.phasedTapped; perm.tapped = true; }
  events.push({ type: 'permanentPhased', player: perm.controller, card: defOf(state, perm.id).id, permanentId: perm.id, out: false });
  for (const p of ['p1', 'p2'] as const) for (const a of [...(state.players[p].phased ?? [])]) if (a.phasedWith === perm.id) phaseIn(state, a, events);
}

/** The start of the untap step: what is phased out phases in, and what has phasing phases out. */
function phasingStep(state: GameState, players: readonly PlayerId[], events: GameEvent[]): void {
  const back = players.flatMap((p) => (state.players[p].phased ?? []).filter((x) => !x.phasedWith && !x.phasedUntil));
  const away = players.flatMap((p) => state.players[p].battlefield.filter((x) => hasKeyword(state, x, 'phasing')));
  if (!back.length && !away.length) return;
  for (const x of away) phaseOut(state, x, events);
  for (const x of back) phaseIn(state, x, events);
  refreshDerived(state);
}

/** Ends "until end of turn" for permanents that are phased out. */
export function endTurnPhased(state: GameState): void {
  for (const p of ['p1', 'p2'] as const) for (const perm of [...(state.players[p].phased ?? [])]) {
    if (perm.controlReturnsTo && perm.controlReturnsTo !== p) {
      state.players[p].phased = state.players[p].phased!.filter((x) => x !== perm);
      if (!state.players[p].phased!.length) delete state.players[p].phased;
      perm.controller = perm.controlReturnsTo;
      (state.players[perm.controller].phased ??= []).push(perm);
    }
    delete perm.controlReturnsTo;
    delete perm.regen;
    delete perm.fought;
    delete perm.abilityUses;
    if (perm.changes) perm.changes = perm.changes.filter((c) => c.stays || c.held);
    if (!perm.changes?.length) delete perm.changes;
    perm.damage = 0;
    perm.deathtouchDamage = false;
    perm.modifiers = perm.modifiers?.filter((m) => m.expires !== 'endOfTurn');
    if (!perm.modifiers?.length) delete perm.modifiers;
  }
}

// ---------------------------------------------------------------------------
// Turn structure
// ---------------------------------------------------------------------------

/** Whose turn is next, once skipped turns are left out. */
export function nextPlayer(state: GameState, events: GameEvent[]): PlayerId {
  let from = state.activePlayer;
  for (let i = 0; i < 50; i++) {
    const extra = state.extraTurns?.shift();
    const p = extra ?? opponentOf(from);
    if (extra) state.extraTurnNow = true; else delete state.extraTurnNow;
    const skips = state.players[p].skips;
    if (!skips?.turn) return p;
    skips.turn--;
    events.push({ type: 'phaseSkipped', player: p, what: 'turn' });
    from = p;
  }
  return opponentOf(from);
}

/** Called as a turn ends: remember it as its player's last one, with what attacked during it. */
export function noteTurnEnd(state: GameState): void {
  const p = state.activePlayer;
  (state.lastTurnOf ??= {})[p] = state.turn;
  for (const perm of state.players[p].battlefield) if (perm.attackedTurn === state.turn) perm.lastAttack = state.turn;
}

export function newTurnRules(state: GameState): void {
  delete state.extraPhases;
  delete state.phaseResume;
  delete state.combats;
  delete state.noCombat;
  delete state.duels;
  const skips = state.players[state.activePlayer].skips;
  if (skips?.combats) { skips.combats--; state.noCombat = true; }
}

/** The step after `from`, when an additional or skipped phase changes it; undefined when the turn goes on as usual. */
export function otherNextStep(state: GameState, from: Step, events: GameEvent[]): Step | undefined {
  if (from !== 'main1' && from !== 'endCombat' && from !== 'main2') return undefined;
  const usual: Step = from === 'main1' ? 'beginCombat' : from === 'endCombat' ? 'main2' : 'end';
  let step: Step = usual;
  const p = state.activePlayer;
  for (let i = 0; i < 100; i++) {
    if (state.extraPhases?.length) {
      state.phaseResume ??= step;
      step = state.extraPhases.shift() === 'combat' ? 'beginCombat' : 'main2';
      if (!state.extraPhases.length) delete state.extraPhases;
    } else if (state.phaseResume) {
      step = state.phaseResume;
      delete state.phaseResume;
    }
    if (step !== 'beginCombat') break;
    const skips = state.players[p].skips;
    if (state.noCombat || skips?.combat) {
      if (!state.noCombat && skips?.combat) skips.combat--;
      events.push({ type: 'phaseSkipped', player: p, what: 'combat' });
      // What follows a skipped combat phase: more extra phases, or the rest of the turn.
      if (!state.extraPhases?.length && !state.phaseResume) { step = 'main2'; break; }
      continue;
    }
    state.combats = (state.combats ?? 0) + 1;
    break;
  }
  return step;
}

/** Work through the untap step's phasing, skips and choices. True when a player has to choose first. */
export function untapChoices(state: GameState, p: PlayerId, events: GameEvent[]): boolean {
  const ps = state.players[p];
  if (!state.untapPlan) {
    phasingStep(state, [p], events);
    state.untapPlan = { keep: [], asked: [] };
    if (ps.skips?.untap || hasRule(state, p, 'skipUntap')) {
      if (ps.skips?.untap) ps.skips.untap--;
      events.push({ type: 'phaseSkipped', player: p, what: 'untap' });
      state.untapPlan.keep = ps.battlefield.map((x) => x.id);
      state.untapPlan.asked = ['all'];
    }
  }
  const plan = state.untapPlan;
  if (plan.asked.includes('all')) return false;
  const untaps = (x: Permanent): boolean => x.tapped && !x.stunned && !plan.keep.includes(x.id) && !hasKeyword(state, x, 'doesntUntap');
  const ask = (op: 'staysTapped' | 'untapSome', key: string, ids: string[], max: number, prompt: string, limited?: string[]): true => {
    requestChoice(state, events, {
      player: p, kind: 'cards', purpose: op, zone: 'battlefield', prompt, candidates: refs(state, ids), min: 0, max,
      resume: { effect: { kind: 'rulesPick', player: p, op, key, ...(limited ? { ids: limited } : {}) }, ctx: { controller: p, targets: [] }, remaining: [], after: 'finishUntap' },
    });
    return true;
  };
  if (!plan.asked.includes('may')) {
    const may = ps.battlefield.filter((x) => untaps(x) && hasKeyword(state, x, 'mayStayTapped'));
    if (may.length) return ask('staysTapped', 'may', may.map((x) => x.id), may.length, 'Untap step: choose what stays tapped');
    plan.asked.push('may');
  }
  for (const { st, source, controller } of rulesOn(state, p, 'untapLimit')) {
    const key = `${source.id}:${st.q ?? ''}`;
    if (plan.asked.includes(key)) continue;
    const some = ps.battlefield.filter((x) => untaps(x) && (!st.q || permMatches(state, x, parseQuery(st.q), controller, source.id)));
    if (some.length > (st.n ?? 1)) return ask('untapSome', key, some.map((x) => x.id), st.n ?? 1, `Untap step: choose ${st.n === 1 || !st.n ? 'one permanent' : `up to ${st.n} permanents`} to untap (${defOf(state, source.id).name})`, some.map((x) => x.id));
    plan.asked.push(key);
  }
  return false;
}

/** Does this stay tapped in the untap step going on? */
export const staysTapped = (state: GameState, id: string): boolean => !!state.untapPlan?.keep.includes(id);

// ---------------------------------------------------------------------------
// Combat
// ---------------------------------------------------------------------------

/** Take a creature out of combat. */
export function leaveCombat(state: GameState, id: string): void {
  if (!state.combat) return;
  state.combat.attackers = state.combat.attackers.filter((x) => x !== id);
  for (const key of Object.keys(state.combat.blocks)) if (blockerOf(key) === id) {
    // What it was blocking stays blocked.
    const by = state.combat.blocks[key]!;
    if (!state.combat.forced?.includes(by)) (state.combat.forced ??= []).push(by);
    delete state.combat.blocks[key];
  }
}

/** How many attackers it may block. */
export function blocksAllowed(state: GameState, blocker: Permanent): number {
  return 1 + paramsOf(keywordsOf(state, blocker), 'moreBlocks').reduce((n, x) => n + Number(x), 0);
}

/** Why the same creature can't make all these blocks. */
export function sameBlockerError(state: GameState, blocks: Record<string, string>): string | null {
  const by = new Map<string, string[]>();
  for (const [key, a] of Object.entries(blocks)) by.set(blockerOf(key), [...(by.get(blockerOf(key)) ?? []), a]);
  for (const [id, at] of by) {
    if (at.length < 2) continue;
    const perm = findPermanent(state, id)?.perm;
    if (!perm || new Set(at).size !== at.length) return 'Invalid blocks';
    const n = blocksAllowed(state, perm);
    if (at.length > n) return n === 1 ? 'That creature can only block one attacker' : `That creature can only block ${n} attackers`;
  }
  return null;
}

/** Can't it attack at all: neither the player nor a planeswalker? With `at`, about that planeswalker (or the player when null). */
export function barredFromAttack(state: GameState, perm: Permanent, at?: string | null): boolean {
  const you = opponentOf(perm.controller);
  const walkers = state.players[you].battlefield.some((x) => defOf(state, x.id).cardTypes.includes('planeswalker'));
  for (const { st, source, controller } of rulesOn(state, perm.controller, 'noAttackYou')) {
    if (controller !== you) continue;
    if (st.q && !permMatches(state, perm, parseQuery(st.q), controller, source.id)) continue;
    if (at === undefined ? st.walkers || !walkers : at === null || st.walkers) return true;
  }
  return false;
}

/** Why this set of attackers isn't allowed. */
export function attackersError(state: GameState, player: PlayerId, attackers: readonly string[], targets?: Record<string, string>): string | null {
  const walker = (id: string): string | null => { const t = targets?.[id]; return t && t !== 'p1' && t !== 'p2' ? t : null; };
  for (const id of attackers) {
    const perm = findPermanent(state, id)?.perm;
    if (!perm) continue;
    if (barredFromAttack(state, perm, walker(id))) return walker(id) ? "That creature can't attack that planeswalker" : "That creature can't attack that player";
    if (attackers.length > 1 && hasKeyword(state, perm, 'attacksAlone')) return 'That creature can only attack alone';
    if (walker(id) && hasKeyword(state, perm, 'attacksPlayer')) return 'That creature has to attack the player';
    if (walker(id) && paramsOf(keywordsOf(state, perm), 'goaded').includes(player)) return 'A creature you goaded attacks your opponent if able';
  }
  for (const id of attackers) if (lacksCompany(state, id, attackers, 'attackWith')) return 'That creature can only attack together with others';
  const most = maxAttackers(state, player);
  if (!attackers.length && someHaveToAttack(state, player).length) return 'At least one creature has to attack';
  if (attackers.length > most) return `No more than ${most} creature${most === 1 ? '' : 's'} can attack`;
  return null;
}
export function maxAttackers(state: GameState, player: PlayerId): number {
  return Math.min(Infinity, ...rulesOn(state, player, 'maxAttackers').map(({ st }) => st.n ?? 1));
}

export const canSacrifice = (state: GameState, perm: Permanent | null): boolean => !perm || !hasKeyword(state, perm, 'cantSacrifice');

/** Creatures one of which has to attack, when a rule asks for an attack. */
export function someHaveToAttack(state: GameState, player: PlayerId): string[] {
  if (!rulesOn(state, player, 'someAttack').length) return [];
  return possibleAttackers(state, player).filter((id) => !hasKeyword(state, findPermanent(state, id)!.perm, 'cantAttackAlone') && !attackTax(state, player, 1, [id]) && !attackTax(state, player, 1, [id], true) && !attackersError(state, player, [id]));
}

function lacksCompany(state: GameState, id: string, all: readonly string[], what: 'attackWith' | 'blockWith'): boolean {
  const perm = findPermanent(state, id)?.perm;
  return !!perm && paramsOf(keywordsOf(state, perm), what).some((p) => {
    const need = JSON.parse(p) as { q: Query; n: number };
    return all.filter((x) => x !== id && permMatches(state, findPermanent(state, x)!.perm, need.q, perm.controller, perm.id)).length < need.n;
  });
}
export function maxBlockers(state: GameState, player: PlayerId): number {
  return Math.min(Infinity, ...rulesOn(state, player, 'maxBlockers').map(({ st }) => st.n ?? 1));
}
/** What these blocks cost, in generic mana or in life. */
export function blockTaxOf(state: GameState, player: PlayerId, blocks: Record<string, string>, life: boolean): number {
  let n = 0;
  for (const { st, source, controller } of rulesOn(state, player, 'blockTax')) {
    if (!!st.life !== life) continue;
    const paid = new Set<string>();
    for (const [key, a] of Object.entries(blocks)) {
      const b = findPermanent(state, blockerOf(key))?.perm, at = findPermanent(state, a)?.perm;
      if (!b || !at || paid.has(b.id) || (st.q && !permMatches(state, b, parseQuery(st.q), controller, source.id)) || (st.vs && !permMatches(state, at, parseQuery(st.vs), controller, source.id))) continue;
      paid.add(b.id);
      n += (st.n ?? 1) * evalAmt(state, st.per, { controller, sourceId: source.id });
    }
  }
  return n;
}
export function payBlockTax(state: GameState, player: PlayerId, blocks: Record<string, string>, events: GameEvent[]): void {
  const mana = blockTaxOf(state, player, blocks, false), life = blockTaxOf(state, player, blocks, true);
  if (mana > 0) payManaCost(state, player, `{${mana}}`, events);
  if (life > 0) loseLife(state, player, life, events);
}
/** Why these creatures can't block together. */
export function blockersError(state: GameState, player: PlayerId, blocks: Record<string, string>, ids: readonly string[]): string | null {
  const most = maxBlockers(state, player);
  if (ids.length > most) return `No more than ${most} creature${most === 1 ? '' : 's'} can block`;
  if (ids.some((id) => lacksCompany(state, id, ids, 'blockWith'))) return 'That creature can only block together with others';
  const mana = blockTaxOf(state, player, blocks, false);
  if (mana > 0 && !canPayMana(state, player, `{${mana}}`)) return `You have to pay {${mana}} to block like that`;
  if (blockTaxOf(state, player, blocks, true) > state.players[player].life) return 'You do not have enough life to block like that';
  return null;
}

/** Leave out attackers until the rest may attack together. */
export function trimAttackers(state: GameState, player: PlayerId, attackers: string[], must: readonly string[]): string[] {
  const perm = (id: string): Permanent => findPermanent(state, id)!.perm;
  let out = [...attackers].sort((a, b) => Number(must.includes(b)) - Number(must.includes(a)) || effectivePower(state, perm(b)) - effectivePower(state, perm(a)));
  out = out.slice(0, maxAttackers(state, player));
  const alone = out.find((id) => hasKeyword(state, perm(id), 'attacksAlone'));
  if (alone && out.length > 1) out = must.includes(alone) ? [alone] : out.filter((id) => !hasKeyword(state, perm(id), 'attacksAlone'));
  for (let again = true; again;) { again = false; const id = out.find((x) => lacksCompany(state, x, out, 'attackWith')); if (id) { out = out.filter((x) => x !== id); again = true; } }
  return attackers.filter((id) => out.includes(id));
}

/** Ask which attackers form a band, when some have banding. */
export function askBand(state: GameState, player: PlayerId, events: GameEvent[]): void {
  const c = state.combat;
  if (!c || state.pending || c.attackers.length < 2 || !c.attackers.some((id) => { const p = findPermanent(state, id)?.perm; return !!p && hasKeyword(state, p, 'banding'); })) return;
  requestChoice(state, events, {
    player, kind: 'cards', purpose: 'band', zone: 'battlefield', prompt: 'Form a band? Choose attackers with banding and up to one without (none for no band)',
    candidates: refs(state, c.attackers), min: 0, max: c.attackers.length,
    resume: { effect: { kind: 'rulesPick', player, op: 'band' }, ctx: { controller: player, targets: [] }, remaining: [], after: 'none' },
  });
}

/** Everything in a band is blocked by whatever blocks one of them. */
export function bandBlocks(state: GameState, blocks: Record<string, string>): Record<string, string> {
  const bands = state.combat?.bands;
  if (!bands?.length) return blocks;
  const out = { ...blocks };
  for (const [key, a] of Object.entries(blocks)) {
    const id = blockerOf(key);
    for (const other of bands.find((b) => b.includes(a)) ?? []) {
      if (Object.entries(out).some(([k, x]) => blockerOf(k) === id && x === other)) continue;
      let n = 2;
      while (`${id}+${n}` in out) n++;
      out[`${id}+${n}`] = other;
    }
  }
  return out;
}

export function noteDuels(state: GameState, blocks: Record<string, string>): void {
  for (const [key, a] of Object.entries(blocks)) (state.duels ??= []).push([blockerOf(key), a]);
}

/** One creature that takes all the damage: whoever divides it wants to lose as little as possible. */
export function spareVictim(state: GameState, power: number, deadly: boolean, among: readonly Permanent[]): Permanent {
  const safe = among.find((x) => hasKeyword(state, x, 'indestructible') || (!deadly && effectiveToughness(state, x) - x.damage > power));
  return safe ?? [...among].sort((a, b) => defOf(state, a.id).manaValue - defOf(state, b.id).manaValue || effectivePower(state, a) - effectivePower(state, b))[0]!;
}

/** How a blocker's damage is divided among the attackers it blocks. */
export function divideBlockDamage(state: GameState, blocker: Permanent, power: number, attackers: Permanent[]): [Permanent, number][] {
  const deadly = hasKeyword(state, blocker, 'deathtouch');
  if (attackers.length < 2) return attackers.map((x) => [x, power]);
  if (attackers.some((x) => hasKeyword(state, x, 'banding') && state.combat?.bands?.some((b) => b.includes(x.id)))) return [[spareVictim(state, power, deadly, attackers), power]];
  const out: [Permanent, number][] = [];
  const order = [...attackers].sort((a, b) => effectiveToughness(state, a) - effectiveToughness(state, b) || a.id.localeCompare(b.id));
  let left = power;
  order.forEach((x, i) => {
    if (left <= 0) return;
    const n = i === order.length - 1 ? left : Math.min(left, deadly ? 1 : Math.max(1, effectiveToughness(state, x) - x.damage));
    out.push([x, n]);
    left -= n;
  });
  return out;
}

// ---------------------------------------------------------------------------
// Auras and players
// ---------------------------------------------------------------------------

/** Can this Aura or Equipment be attached to that permanent? */
export function canAttachTo(state: GameState, perm: Permanent, host: Permanent): boolean {
  if (perm.id === host.id) return false;
  const def = defOf(state, perm.id);
  if (protectsFrom(keywordsOf(state, host), def.colors, def)) return false;
  if (hasSubtype(def, 'Equipment')) return isCreaturePerm(state, host);
  const kind = def.targets?.[0]?.kind;
  if (!kind) return false;
  if (isQuery(kind)) return permMatches(state, host, parseQuery(kind), perm.controller, perm.id);
  return kind === 'creature' ? isCreaturePerm(state, host) : false;
}

export function playerProtected(state: GameState, player: PlayerId, source: ReturnType<typeof defOf> | undefined, by?: PlayerId): boolean {
  if (!source) return false;
  return rulesOn(state, player, 'proPlayer').some(({ st }) => (!st.q || cardInZoneMatches(source, parseQuery(st.q))) && !(st.own && by === player));
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

interface Run { remaining: Effect[]; after: PendingChoice['resume']['after'] }

export function applyRulesEffect(state: GameState, ctx: EffectCtx, e: Effect, events: GameEvent[], run: Run): void {
  const targets = (t: string): Permanent[] => resolvePermanentTargets(state, ctx, t);
  switch (e.kind) {
    case 'takeControl': {
      const to = resolvePlayerTargets(state, ctx, e.to ?? 'you')[0];
      const all = targets(e.target);
      if (to) for (const perm of all) takeControl(state, ctx, perm, to, e, events);
      if (e.note) ctx.mem = all.map((x) => x.id);
      break;
    }
    case 'ownersControl':
      for (const perm of permsMatching(state, e.q, ctx.controller, ctx.sourceId)) takeControl(state, ctx, perm, perm.owner, {}, events);
      break;
    case 'exchangeControl': {
      const a = targets(e.a)[0], b = targets(e.b)[0];
      if (!a || !b || a === b || a.controller === b.controller) break;
      const [p, q] = [a.controller, b.controller];
      takeControl(state, ctx, a, q, {}, events);
      takeControl(state, ctx, b, p, {}, events);
      (ctx.done ??= {}).counters = (ctx.done.counters ?? 0) + 1;
      break;
    }
    case 'whileHeld':
      for (const perm of targets(e.target)) {
        const held = holdFor(state, ctx, e.how);
        if (stillHeld(state, held, perm)) lasting(perm, { power: e.power ?? 0, toughness: e.toughness ?? 0, keywords: e.keywords, expires: 'permanent', held });
      }
      break;
    case 'changeWhile': {
      const stamp = nextStamp(state);
      for (const perm of targets(e.target)) {
        const held = e.how ? holdFor(state, ctx, e.how) : undefined;
        if (held && !stillHeld(state, held, perm)) continue;
        (perm.changes ??= []).push({ stamp, st: { ...e.change, kind: 'change', to: 'self' }, ...(held ? { held } : { stays: true }) });
        if (e.keywords?.length) lasting(perm, { keywords: e.keywords, expires: 'permanent', ...(held ? { held } : {}) });
      }
      refreshDerived(state);
      break;
    }
    case 'swapSides': {
      const both = (['p1', 'p2'] as const).map((p) => [opponentOf(p), permsMatching(state, bindRefs(e.q, ctx), ctx.controller, ctx.sourceId).filter((x) => x.controller === p)] as const);
      for (const [to, list] of both) for (const perm of list) takeControl(state, ctx, perm, to, { until: 'endOfTurn' }, events);
      refreshDerived(state);
      break;
    }
    case 'startingLife':
      for (const p of resolvePlayerTargets(state, ctx, e.player)) {
        const diff = (state.startLife ?? 20) - state.players[p].life;
        if (diff > 0) gainLife(state, p, diff, events); else if (diff < 0) loseLife(state, p, -diff, events);
      }
      break;
    case 'swapSizes': {
      const b = targets(e.of)[0];
      if (!b) break;
      const [bp, bt] = [effectivePower(state, b), effectiveToughness(state, b)];
      for (const a of targets(e.target)) {
        const [ap, at] = [effectivePower(state, a), effectiveToughness(state, a)];
        lasting(a, { ...(e.what === 'toughness' ? {} : { basePower: bp }), ...(e.what === 'power' ? {} : { baseToughness: bt }), expires: 'endOfTurn' });
        if (e.swap) lasting(b, { ...(e.what === 'toughness' ? {} : { basePower: ap }), ...(e.what === 'power' ? {} : { baseToughness: at }), expires: 'endOfTurn' });
      }
      break;
    }
    case 'goad':
      for (const perm of targets(e.target)) {
        const keywords: Keyword[] = ['mustAttack', `goaded:${ctx.controller}`];
        if (e.how) lasting(perm, { keywords, expires: 'permanent', held: holdFor(state, ctx, e.how) });
        else lasting(perm, { keywords, expires: 'nextTurn', by: ctx.controller });
        events.push({ type: 'goaded', player: perm.controller, permanentId: perm.id, card: defOf(state, perm.id).id });
      }
      break;
    case 'phaseOut':
      for (const perm of targets(e.target)) {
        if (!findPermanent(state, perm.id)) continue;
        if (e.how) {
          const hold = holdFor(state, ctx, e.how);
          if (!stillHeld(state, hold, perm)) continue;
          perm.phasedUntil = hold;
        }
        if (e.tapped) perm.phasedTapped = true;
        phaseOut(state, perm, events);
      }
      refreshDerived(state);
      break;
    case 'suspectIt':
      for (const perm of targets(e.target)) {
        const now = !!perm.counters?.suspected;
        if (now === !e.off) continue;
        if (e.off) {
          delete perm.counters!.suspected;
          perm.modifiers = perm.modifiers?.filter((m) => !m.suspected);
        } else {
          (perm.counters ??= {}).suspected = 1;
          lasting(perm, { keywords: ['menace', 'cantBlock'], expires: 'permanent', suspected: true });
        }
      }
      break;
    case 'tapSwap': {
      const all = permsMatching(state, bindRefs(e.q, ctx), ctx.controller, ctx.sourceId);
      const [down, up] = [all.filter((x) => x.tapped), all.filter((x) => !x.tapped)];
      ctx.mem = undefined;
      for (const x of down) untapPerm(state, x, events);
      for (const x of up) tapPerm(state, x, events);
      break;
    }
    case 'phaseSwap': phasingStep(state, ['p1', 'p2'], events); break;
    case 'extraPhases': state.extraPhases = [...e.add, ...(state.extraPhases ?? [])]; break;
    case 'skipNext':
      for (const p of resolvePlayerTargets(state, ctx, e.player)) { const skips = (state.players[p].skips ??= {}); skips[e.what] = (skips[e.what] ?? 0) + (e.count ?? 1); }
      break;
    case 'winGame': {
      const p = resolvePlayerTargets(state, ctx, e.player)[0];
      if (p && !hasRule(state, p, 'cantWin') && !hasRule(state, opponentOf(p), 'cantLose')) endGame(state, p, 'effect', events);
      break;
    }
    case 'lifeSwap': {
      const a = resolvePlayerTargets(state, ctx, e.a)[0];
      if (!a) break;
      const setTo = (p: PlayerId, n: number): void => { const d = n - state.players[p].life; if (d > 0) gainLife(state, p, d, events); else if (d < 0) loseLife(state, p, -d, events); };
      const may = (p: PlayerId, n: number): boolean => !hasRule(state, p, 'lifeLocked') && (n <= state.players[p].life || !hasRule(state, p, 'cantGain'));
      const mine = state.players[a].life;
      if (e.b === 'selfPower' || e.b === 'selfToughness') {
        const me = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
        if (!me) break;
        const n = e.b === 'selfPower' ? effectivePower(state, me) : effectiveToughness(state, me);
        if (!may(a, n)) break;
        setTo(a, n);
        lasting(me, { ...(e.b === 'selfPower' ? { basePower: mine } : { baseToughness: mine }), expires: 'permanent' });
        break;
      }
      const b = resolvePlayerTargets(state, ctx, e.b)[0];
      if (!b || a === b) break;
      const theirs = state.players[b].life;
      if (!may(a, theirs) || !may(b, mine)) break;
      setTo(a, theirs);
      setTo(b, mine);
      events.push({ type: 'lifeSwapped', player: a });
      break;
    }
    case 'becomeBlocked':
      for (const perm of targets(e.target)) {
        const c = state.combat;
        if (!c?.attackers.includes(perm.id) || c.forced?.includes(perm.id) || Object.values(c.blocks).includes(perm.id)) continue;
        (c.forced ??= []).push(perm.id);
        events.push({ type: 'becameBlocked', player: perm.controller, permanentId: perm.id });
      }
      break;
    case 'moveAttachment': {
      const to = targets(e.to)[0];
      for (const perm of targets(e.what)) if (to && perm.attachedTo !== to.id && canAttachTo(state, perm, to)) attachPermanent(state, perm, to, events);
      break;
    }
    case 'mustBlockIt': {
      const attacker = e.attacker ? targets(e.attacker)[0]?.id : ctx.sourceId;
      if (attacker) for (const perm of targets(e.target)) perm.provokedBy = attacker;
      break;
    }
    case 'tapAnyNumber': {
      const p = resolvePlayerTargets(state, ctx, e.player ?? 'you')[0];
      if (!p) break;
      const ids = permsMatching(state, bindRefs(e.q, ctx), p, ctx.sourceId).filter((x) => x.controller === p && x.tapped === (e.act === 'untap')).map((x) => x.id);
      ctx.mem = [];
      let most = Math.min(ids.length, e.max ?? ids.length);
      while (e.each && most > 0 && !canPayMana(state, p, e.each.repeat(most))) most--;
      if (!most) break;
      requestChoice(state, events, {
        player: p, kind: 'cards', purpose: 'tapAny', zone: 'battlefield', prompt: `Choose ${most < ids.length ? `up to ${most}` : 'any number of'} permanents to ${e.act ?? 'tap'}${e.each ? ` (${e.each} each)` : ''}`, candidates: refs(state, ids), min: Math.min(e.min ?? 0, most), max: most,
        resume: { effect: { kind: 'rulesPick', player: p, op: 'tapAny', ...(e.act ? { act: e.act } : {}), ...(e.each ? { each: e.each } : {}) }, ctx, remaining: run.remaining, after: run.after },
      });
      break;
    }
    case 'doubleSize':
      for (const perm of targets(e.target)) lasting(perm, { power: e.what === 'toughness' ? 0 : effectivePower(state, perm), toughness: e.what === 'power' ? 0 : effectiveToughness(state, perm), expires: 'endOfTurn' });
      break;
    default: break;
  }
}

export function finishRulesChoice(state: GameState, pending: PendingChoice, selected: string[], events: GameEvent[]): void {
  const e = pending.resume.effect;
  if (e.kind !== 'rulesPick') return;
  const plan = state.untapPlan;
  switch (e.op) {
    case 'staysTapped': if (plan) { plan.keep.push(...selected); plan.asked.push('may'); } break;
    case 'untapSome': if (plan) { plan.keep.push(...(e.ids ?? []).filter((id) => !selected.includes(id))); plan.asked.push(e.key ?? ''); } break;
    case 'band': {
      const c = state.combat;
      const has = (id: string): boolean => { const p = findPermanent(state, id)?.perm; return !!p && hasKeyword(state, p, 'banding'); };
      const plain = selected.filter((id) => !has(id));
      const band = selected.filter((id) => has(id) || id === plain[0]);
      // A band attacks one player or planeswalker.
      const same = band.filter((id) => (c?.targets?.[id] ?? '') === (c?.targets?.[band[0]!] ?? ''));
      if (c && same.length > 1 && same.some(has)) c.bands = [same];
      break;
    }
    case 'tapAny': {
      const ctx = pending.resume.ctx;
      ctx.mem = [...selected];
      if (e.each && selected.length) payManaCost(state, e.player, e.each.repeat(selected.length), events);
      for (const id of selected) { const p = findPermanent(state, id)?.perm; if (p) { if (e.act === 'untap') untapPerm(state, p, events); else tapPerm(state, p, events); } }
      break;
    }
  }
}
