// Planeswalkers: loyalty, what attackers attack, the legend rule, and emblems.
import { legendOk } from './r2-amounts.js';
import type {
  ActivatedAbility, CardDef, Effect, GameEvent, GameState, Permanent, PlayerId,
} from './types.js';
import { checkCond, defOf, findPermanent, opponentOf, parseQuery, permMatches } from './core.js';
import { rulesOn } from './rules.js';
import { movePermToZone, requestChoice, runDiesTrigger } from './effects.js';

export function isWalker(state: GameState, perm: Permanent): boolean {
  return defOf(state, perm.id).cardTypes.includes('planeswalker');
}

export function loyaltyOf(state: GameState, perm: Permanent): number {
  return perm.counters?.loyalty ?? defOf(state, perm.id).loyalty ?? 0;
}

/** Counters of a given name on a permanent. */
export function namedCounters(state: GameState, perm: Permanent, name: string): number {
  return name === 'loyalty' ? loyaltyOf(state, perm) : perm.counters?.[name] ?? 0;
}

export function addNamedCounters(state: GameState, perm: Permanent, name: string, n: number): void {
  const now = Math.max(0, namedCounters(state, perm, name) + n);
  (perm.counters ??= {})[name] = now;
}

/** A shield counter is used up instead of damage or destruction. */
export function useShield(state: GameState, perm: Permanent): boolean {
  if (!perm.counters?.shield) return false;
  addNamedCounters(state, perm, 'shield', -1);
  return true;
}

/** What damage does to a permanent: planeswalkers lose loyalty, creatures have it marked (a planeswalker creature gets both). */
export function markDamage(state: GameState, perm: Permanent, amount: number): void {
  const walker = isWalker(state, perm);
  if (walker) addNamedCounters(state, perm, 'loyalty', -amount);
  if (!walker || defOf(state, perm.id).cardTypes.includes('creature')) perm.damage += amount;
}

/** A player's permanents and emblems: everything whose abilities work without being on the stack. */
export function abilityHolders(state: GameState, p: PlayerId): Permanent[] {
  const { battlefield, emblems } = state.players[p];
  return emblems?.length ? [...battlefield, ...emblems] : battlefield;
}

// ---------------------------------------------------------------------------
// Loyalty abilities
// ---------------------------------------------------------------------------

export function loyaltyBlockReason(state: GameState, perm: Permanent, ability: ActivatedAbility): string | null {
  const cost = ability.cost.loyalty;
  if (cost === undefined) return null;
  if (perm.abilityUses?.loyalty) return 'You can use only one loyalty ability of each planeswalker each turn';
  if (cost !== 'X' && loyaltyOf(state, perm) + cost < 0) return 'Not enough loyalty';
  return null;
}

/** Is this ability limited to the main phase right now? */
export function sorceryOnly(state: GameState, player: PlayerId, source: string, ability: ActivatedAbility): boolean {
  if (ability.sorcery && /^equip\b/i.test(ability.name ?? '') && rulesOn(state, player, 'equipFlash').length) return false;
  return !!ability.sorcery && !(ability.instantIf && checkCond(state, ability.instantIf, { controller: player, sourceId: source }));
}

export function payLoyalty(state: GameState, perm: Permanent, ability: ActivatedAbility, x: number | undefined): void {
  const cost = ability.cost.loyalty;
  if (cost === undefined) return;
  (perm.abilityUses ??= {}).loyalty = 1;
  addNamedCounters(state, perm, 'loyalty', cost === 'X' ? -(x ?? 0) : cost);
}

// ---------------------------------------------------------------------------
// Attacking planeswalkers
// ---------------------------------------------------------------------------

/** Planeswalkers `player` could attack. */
export function attackableWalkers(state: GameState, player: PlayerId): Permanent[] {
  return state.players[opponentOf(player)].battlefield.filter((x) => isWalker(state, x));
}

export function attackTargetsError(state: GameState, player: PlayerId, attackers: string[], targets: Record<string, string> | undefined): string | null {
  if (targets === undefined) return null;
  if (!targets || typeof targets !== 'object' || Array.isArray(targets)) return 'Invalid attack targets';
  const ok = new Set<string>([opponentOf(player), ...attackableWalkers(state, player).map((x) => x.id)]);
  for (const [id, at] of Object.entries(targets)) {
    if (!attackers.includes(id)) return 'Only an attacking creature can have an attack target';
    if (typeof at !== 'string' || !ok.has(at)) return 'You can only attack your opponent or a planeswalker they control';
  }
  return null;
}

/** The player or planeswalker an attacker is attacking; undefined when it is not attacking. */
export function attackedBy(state: GameState, attacker: string | undefined): string | undefined {
  if (!attacker || !state.combat?.attackers.includes(attacker)) return undefined;
  return state.combat.targets?.[attacker] ?? opponentOf(state.activePlayer);
}

// ---------------------------------------------------------------------------
// The legend rule
// ---------------------------------------------------------------------------

/** Ask a player who controls two legendary permanents with the same name which to keep. */
export function applyLegendRule(state: GameState, events: GameEvent[]): boolean {
  for (const p of [state.activePlayer, opponentOf(state.activePlayer)]) {
    const byName = new Map<string, string[]>();
    for (const perm of state.players[p].battlefield) {
      const def = defOf(state, perm.id);
      if (!def.supertypes.includes('legendary') || legendOk(state, perm)) continue;
      byName.set(def.name, [...(byName.get(def.name) ?? []), perm.id]);
    }
    for (const [name, ids] of byName) {
      if (ids.length < 2) continue;
      requestChoice(state, events, {
        player: p, kind: 'cards', purpose: 'legendRule', zone: 'battlefield',
        prompt: `Legend rule: choose which ${name} to keep. The rest go to the graveyard.`,
        candidates: ids.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' })), min: 1, max: 1,
        resume: { effect: { kind: 'legendRule', player: p, ids }, ctx: { controller: p, targets: [] }, remaining: [], after: 'none' },
      });
      return true;
    }
  }
  return false;
}

export function finishLegendRule(state: GameState, ids: string[], keep: string[], events: GameEvent[]): void {
  for (const id of ids) {
    if (keep.includes(id) || !findPermanent(state, id)) continue;
    const def = defOf(state, id);
    const moved = movePermToZone(state, id, 'graveyard', events, { reason: 'legendRule' });
    if (moved && def.cardTypes.includes('creature')) runDiesTrigger(state, moved.controller, id, def, events);
  }
}

// ---------------------------------------------------------------------------
// Emblems
// ---------------------------------------------------------------------------

export function createEmblem(state: GameState, player: PlayerId, source: CardDef | undefined, e: Extract<Effect, { kind: 'emblem' }>, events: GameEvent[]): void {
  const cardId = `emblem:${e.name ?? source?.name ?? ''}:${e.text}`;
  state.cardDefs[cardId] ??= {
    id: cardId, name: e.name ?? `${source?.name ?? 'Planeswalker'} emblem`, manaCost: null, manaValue: 0, colors: [], typeLine: 'Emblem',
    cardTypes: [], supertypes: [], subtypes: [], keywords: [], oracleText: e.text, isToken: true, ...(source ? { art: source.art ?? source.id } : {}),
    ...(e.triggers ? { triggers: e.triggers } : {}), ...(e.static ? { static: e.static } : {}),
  };
  const id = `k${state.nextInstance++}`;
  state.cardOf[id] = cardId;
  (state.players[player].emblems ??= []).push({
    id, owner: player, controller: player, tapped: false, summoningSick: false, enteredTurn: state.turn, damage: 0, plus1Counters: 0, attachments: [], stamp: (state.clock = (state.clock ?? 0) + 1),
    ...(e.until ? { lasting: { card: cardId, until: e.until === 'endOfTurn' ? 'endOfTurn' : player } } : {}),
  });
  events.push({ type: 'emblemCreated', player, card: cardId, permanentId: id, text: e.text });
}

// ---------------------------------------------------------------------------
// Durations that outlast the turn
// ---------------------------------------------------------------------------

/** Undo a temporary change of what a permanent is, down to one that lasts longer if there is one. */
export function endAnimation(state: GameState, perm: Permanent): void {
  if (!perm.animatedFrom) return;
  state.cardOf[perm.id] = perm.lasting?.card ?? perm.animatedFrom;
  if (!perm.lasting) { delete perm.animatedFrom; delete perm.animatedAt; }
}

/** Emblems standing for a temporary effect go away. */
export function endEmblems(state: GameState, until: PlayerId | 'endOfTurn'): void {
  for (const p of ['p1', 'p2'] as const) {
    const ps = state.players[p];
    if (!ps.emblems) continue;
    ps.emblems = ps.emblems.filter((x) => x.lasting?.until !== until);
    if (!ps.emblems.length) delete ps.emblems;
  }
}

/** "Until your next turn" effects of `player` end as their turn begins. */
export function endUntilNextTurn(state: GameState, player: PlayerId): void {
  endEmblems(state, player);
  for (const p of ['p1', 'p2'] as const) for (const perm of state.players[p].battlefield) {
    if (perm.modifiers) {
      perm.modifiers = perm.modifiers.filter((m) => m.expires !== 'nextTurn' || m.by !== player);
      if (perm.modifiers.length === 0) delete perm.modifiers;
    }
    if (perm.lasting?.until === player) {
      delete perm.lasting;
      endAnimation(state, perm);
    }
  }
}
