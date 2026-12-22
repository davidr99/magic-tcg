// Speed, the Ring, creatures that saddle and crew, attaching other permanents and energy events.
import type { Effect, EffectCtx, GameEvent, GameState, Permanent, PlayerId, Query } from './types.js';
import { defOf, effectivePower, effectiveToughness, findPermanent, hasSubtype, keywordsOf, opponentOf } from './core.js';
import { attachPermanent, resolvePermanentTargets } from './effects.js';
import { hasRule, paramsOf, protectsFrom } from './rules.js';
import { createEmblem } from './walkers.js';
import { refreshDerived } from './layers.js';
import { auraHosts } from './zones.js';

type Emblem = Extract<Effect, { kind: 'emblem' }>;

// ---------------------------------------------------------------------------
// Speed
// ---------------------------------------------------------------------------

const SPEED: Emblem = {
  kind: 'emblem', text: 'Whenever an opponent loses life during your turn, your speed increases by 1. This happens only once each turn. Max speed is 4.',
  triggers: [{
    on: 'loseLife', player: 'opp', batch: true, once: true, text: 'Increase your speed by 1',
    when: { k: 'and', all: [{ k: 'yourTurn' }, { k: 'mayAccelerate' }] }, effects: [{ kind: 'speed', count: 1 }],
  }],
};
export const MAX_SPEED = 4;

/** Is there still room to go faster? */
export const mayAccelerate = (state: GameState, player: PlayerId): boolean => (state.players[player].speed ?? 0) < MAX_SPEED || hasRule(state, player, 'overdrive');

/** "Start your engines!": a player without speed who controls such a permanent gets speed 1. */
export function startEngines(state: GameState, events: GameEvent[]): void {
  for (const p of ['p1', 'p2'] as const) {
    if (state.players[p].speed !== undefined || !state.players[p].battlefield.some((x) => defOf(state, x.id).keywords.includes('startEngines'))) continue;
    setSpeed(state, p, 1, events);
  }
}

export function setSpeed(state: GameState, player: PlayerId, to: number, events: GameEvent[]): void {
  const ps = state.players[player];
  const was = ps.speed;
  ps.speed = Math.max(0, hasRule(state, player, 'overdrive') ? to : Math.min(MAX_SPEED, to));
  if (was === undefined) createEmblem(state, player, undefined, { ...SPEED, name: 'Speed' }, events);
  if (was !== ps.speed) events.push({ type: 'speedChanged', player, from: was ?? 0, to: ps.speed });
}

// ---------------------------------------------------------------------------
// The Ring
// ---------------------------------------------------------------------------

const BEARER = 'q:{"bearer":true,"ctl":"you"}' as const;
const RING: { text: string; static?: Emblem['static']; triggers?: Emblem['triggers'] }[] = [
  { text: "Your Ring-bearer is legendary and can't be blocked by creatures with greater power.", static: [{ kind: 'change', to: BEARER, addSups: ['legendary'] }, { kind: 'bonus', to: BEARER, power: 0, toughness: 0, keywords: ['skulk'] }] },
  { text: 'Whenever your Ring-bearer attacks, draw a card, then discard a card.', triggers: [{ on: 'attacks', who: BEARER, text: 'Draw a card, then discard a card', effects: [{ kind: 'draw', player: 'you', count: 1 }, { kind: 'discard', player: 'you', count: 1 }] }] },
  { text: "Whenever your Ring-bearer becomes blocked by a creature, that creature's controller sacrifices it at end of combat.", triggers: [{ on: 'blockedBy', who: BEARER, other: 'q:{"t":["creature"]}', text: 'The blocking creature is sacrificed at end of combat', effects: [{ kind: 'delay', at: 'endCombat', effects: [{ kind: 'sacrifice', target: 'subject' }] }] }] },
  { text: 'Whenever your Ring-bearer deals combat damage to a player, each opponent loses 3 life.', triggers: [{ on: 'combatDamagePlayer', who: BEARER, text: 'Each opponent loses 3 life', effects: [{ kind: 'loseLife', player: 'eachOpponent', amount: 3 }] }] },
];

/** The Ring tempts a player: the emblem gains its next ability, then they choose a Ring-bearer. */
export function ringTempts(state: GameState, player: PlayerId, events: GameEvent[]): Effect[] {
  const ps = state.players[player];
  const level = Math.min(RING.length, ps.ring ?? 0) + 1;
  ps.ring = (ps.ring ?? 0) + 1;
  if (level <= RING.length) {
    const parts = RING.slice(0, level);
    ps.emblems = (ps.emblems ?? []).filter((x) => !x.ring);
    createEmblem(state, player, undefined, { kind: 'emblem', name: 'The Ring', text: parts.map((x) => x.text).join('\n'), static: parts.flatMap((x) => x.static ?? []), triggers: parts.flatMap((x) => x.triggers ?? []) }, events);
    ps.emblems.at(-1)!.ring = true;
    refreshDerived(state);
  }
  return [{ kind: 'edict', player: 'you', q: 'q:{"t":["creature"],"ctl":"you"}', count: 1, act: 'bearer' }, { kind: 'ringTempted' }];
}

export function makeBearer(state: GameState, perm: Permanent): void {
  for (const x of state.players[perm.controller].battlefield) if (x.bearer === perm.controller) delete x.bearer;
  perm.bearer = perm.controller;
  refreshDerived(state);
}

export const bearerOf = (state: GameState, player: PlayerId): Permanent | undefined => state.players[player].battlefield.find((x) => x.bearer === player);

// ---------------------------------------------------------------------------
// Saddle and crew
// ---------------------------------------------------------------------------

export type HelpKind = 'crew' | 'saddle' | 'station';

/** The power a creature counts for as it is tapped to crew, saddle or station. */
export function helpingPower(state: GameState, id: string, how: HelpKind): number {
  const perm = findPermanent(state, id)!.perm;
  let n = effectivePower(state, perm);
  let times = 1;
  for (const x of paramsOf(keywordsOf(state, perm), 'helps')) {
    const [kinds, rule] = x.split('=') as [string, string];
    if (!kinds.split('+').includes(how)) continue;
    if (rule === 'toughness') n = effectiveToughness(state, perm);
    else if (rule.startsWith('x')) times *= Number(rule.slice(1));
    else n += Number(rule);
  }
  return Math.max(0, n * times);
}

/** Remember who crewed or saddled a permanent, as its cost is paid. */
export function noteHelp(state: GameState, perm: Permanent, by: string[], how: HelpKind, events: GameEvent[]): void {
  const known = perm.helpedBy?.turn === state.turn ? perm.helpedBy.ids : [];
  perm.helpedBy = { turn: state.turn, ids: [...known, ...by] };
  events.push({ type: 'helped', permanentId: perm.id, player: perm.controller, by, how });
}

export function saddle(state: GameState, perm: Permanent, events: GameEvent[]): void {
  perm.saddled = state.turn;
  events.push({ type: 'becameReady', permanentId: perm.id, player: perm.controller, how: 'saddle' });
}

/** The parts of a query about mounts, crews and the Ring. */
export function mechanicMatches(state: GameState, perm: Permanent, q: Query, sourceId: string | undefined): boolean {
  if (q.saddled !== undefined && (perm.saddled === state.turn) !== q.saddled) return false;
  if (q.bearer !== undefined && (perm.bearer === perm.controller) !== q.bearer) return false;
  if (q.helped) {
    const mount = sourceId ? findPermanent(state, sourceId)?.perm ?? state.left?.[sourceId]?.perm : undefined;
    if (mount?.helpedBy?.turn !== state.turn || !mount.helpedBy.ids.includes(perm.id)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Attaching permanents other than the source
// ---------------------------------------------------------------------------

export function unattach(state: GameState, perm: Permanent, events: GameEvent[]): void {
  const host = perm.attachedTo ? findPermanent(state, perm.attachedTo)?.perm : undefined;
  if (host) host.attachments = host.attachments.filter((x) => x !== perm.id);
  if (!perm.attachedTo) return;
  delete perm.attachedTo;
  refreshDerived(state);
  events.push({ type: 'permanentUnattached', card: defOf(state, perm.id).id, permanentId: perm.id, player: perm.controller });
}

/** Could this Aura or Equipment be on that permanent? */
function canCarry(state: GameState, to: Permanent, perm: Permanent): boolean {
  const def = defOf(state, perm.id);
  if (hasSubtype(def, 'Equipment')) return !def.cardTypes.includes('creature') && defOf(state, to.id).cardTypes.includes('creature') && !protectsFrom(keywordsOf(state, to), def.colors, def);
  return hasSubtype(def, 'Aura') && auraHosts(state, perm.id, perm.controller).includes(to.id);
}

/** Attach a permanent to another one where that is possible. */
export function attachWherePossible(state: GameState, perm: Permanent, to: Permanent | undefined, events: GameEvent[]): void {
  if (!to || to.id === perm.id || perm.attachedTo === to.id || !canCarry(state, to, perm)) return;
  attachPermanent(state, perm, to, events);
}

export function applyMechanic(state: GameState, ctx: EffectCtx, e: Extract<Effect, { kind: 'speed' | 'ringTempted' | 'saddle' | 'crewed' | 'attachThese' | 'unattach' }>, n: number, events: GameEvent[]): void {
  switch (e.kind) {
    case 'speed': {
      const p = e.player === 'opponent' ? opponentOf(ctx.controller) : ctx.controller;
      // Without speed there is nothing to raise or lower.
      if (state.players[p].speed !== undefined) setSpeed(state, p, state.players[p].speed! + n, events);
      break;
    }
    case 'ringTempted': events.push({ type: 'ringTempted', player: ctx.controller, ...(bearerOf(state, ctx.controller) ? { bearer: bearerOf(state, ctx.controller)!.id } : {}) }); break;
    case 'saddle': for (const x of resolvePermanentTargets(state, ctx, e.target)) saddle(state, x, events); break;
    case 'crewed': for (const x of resolvePermanentTargets(state, ctx, 'self')) events.push({ type: 'becameReady', permanentId: x.id, player: x.controller, how: 'crew' }); break;
    case 'attachThese': {
      const to = resolvePermanentTargets(state, ctx, e.to)[0];
      for (const x of resolvePermanentTargets(state, ctx, e.what)) attachWherePossible(state, x, to, events);
      break;
    }
    case 'unattach': for (const x of resolvePermanentTargets(state, ctx, e.target)) if (!e.st || e.st.some((t) => hasSubtype(defOf(state, x.id), t))) unattach(state, x, events); break;
  }
}
