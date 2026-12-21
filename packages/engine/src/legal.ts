// Legality checks shared by action validation, auto-pass logic, the views and the bot.
import type { Action, ActivatedAbility, CardDef, GameState, PlayerId, TargetKind } from './types.js';
import {
  canAttackNow, canBlockNow, canPayMana, defOf, findPermanent, hasKeyword, isCreatureCard, isInstantSpeed,
  keywordsOf, opponentOf, targetCandidates,
} from './core.js';

/** All target kinds a card's cast action must satisfy (spell targets plus ETB targets, in order). */
export function spellTargetKinds(def: CardDef): TargetKind[] {
  return (def.targets ?? []).map((t) => t.kind);
}

export function abilityTargetKinds(ability: ActivatedAbility): TargetKind[] {
  return ability.targets ?? [];
}

/**
 * All ordered target combinations for the given kinds. Returns [] when no target is legal.
 * Each separate target slot may choose any legal target, including the same permanent/player
 * as another slot (e.g. Agony Warp or Bounty of Might with multiple "target creature" sentences).
 */
export function targetCombos(
  state: GameState, player: PlayerId, kinds: TargetKind[], sourceId?: string, optional?: readonly boolean[],
): string[][] {
  if (kinds.length === 0) return [[]];
  // An optional slot (an enters-the-battlefield trigger's target) with no legal choice is left empty ('').
  const lists = kinds.map((k, i) => {
    const l = targetCandidates(state, player, k, sourceId);
    return l.length === 0 && optional?.[i] ? [''] : l;
  });
  if (lists.some((l) => l.length === 0)) return [];
  const out: string[][] = [];
  const chosen: string[] = [];
  const rec = (i: number): void => {
    if (out.length >= 256) return;
    if (i === lists.length) {
      out.push([...chosen]);
      return;
    }
    for (const id of lists[i]!) {
      chosen.push(id);
      rec(i + 1);
      chosen.pop();
      if (out.length >= 256) return;
    }
  };
  rec(0);
  // Trailing empty optional slots are dropped, so a creature whose ETB trigger has no target is cast with no targets.
  return out.map((c) => {
    let n = c.length;
    while (n > 0 && c[n - 1] === '') n--;
    return n === c.length ? c : c.slice(0, n);
  });
}

/**
 * Target combinations for casting `def`. Spell targets are required; ETB trigger targets are
 * optional: a creature can be cast when its ETB trigger has no legal target (the trigger then does nothing).
 */
export function castTargetCombos(state: GameState, player: PlayerId, def: CardDef): string[][] {
  const specs = def.targets ?? [];
  return targetCombos(state, player, specs.map((t) => t.kind), undefined, specs.map((t) => t.for === 'etb'));
}

/** Returns null if `player` may cast the card in hand right now, else a readable reason. */
export function castBlockReason(state: GameState, player: PlayerId, instanceId: string, requirePriority = true): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  const def = defOf(state, instanceId);
  if (!state.players[player].hand.includes(instanceId)) return 'That card is not in your hand';
  if (def.cardTypes.includes('land')) return 'Lands are played, not cast';
  if (requirePriority && state.priority !== player) return 'You do not have priority';
  if (isInstantSpeed(def)) {
    if (requirePriority && state.priority !== player) return 'You do not have priority';
  } else {
    if (state.activePlayer !== player) return 'You can only cast this during your own main phase';
    if (state.step !== 'main1' && state.step !== 'main2') return 'You can only cast this during your main phase';
    if (state.stack.length > 0) return 'You can only cast this when the stack is empty';
  }
  if (!canPayMana(state, player, def.manaCost)) return `Not enough mana (needs ${def.manaCost ?? '0'})`;
  if ((def.targets?.length ?? 0) > 0 && castTargetCombos(state, player, def).length === 0) return 'No legal targets';
  return null;
}

/** Returns null if `player` may play the land right now, else a reason. */
export function playLandBlockReason(state: GameState, player: PlayerId, instanceId: string): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  if (state.priority !== player) return 'You do not have priority';
  if (state.activePlayer !== player) return 'You can only play a land during your own turn';
  if (state.step !== 'main1' && state.step !== 'main2') return 'You can only play a land during your main phase';
  if (state.stack.length > 0) return 'You can only play a land when the stack is empty';
  if (!state.players[player].hand.includes(instanceId)) return 'That card is not in your hand';
  const def = defOf(state, instanceId);
  if (!def.cardTypes.includes('land')) return 'That card is not a land';
  if (state.players[player].landsPlayedThisTurn >= 1) return 'You have already played a land this turn';
  return null;
}

/** Returns null if `player` may activate ability `idx` of `permId` right now, else a reason. */
export function activationBlockReason(state: GameState, player: PlayerId, permId: string, idx: number, requirePriority = true): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  const found = findPermanent(state, permId);
  if (!found) return 'That permanent is no longer on the battlefield';
  const perm = found.perm;
  if (perm.controller !== player) return 'You do not control that permanent';
  const def = defOf(state, perm.id);
  const ability = def.activated?.[idx];
  if (!ability) return 'No such ability';
  if (requirePriority && state.priority !== player) return 'You do not have priority';
  if (ability.sorcery) {
    if (state.activePlayer !== player) return 'You can only activate this during your own main phase';
    if (state.step !== 'main1' && state.step !== 'main2') return 'You can only activate this during your main phase';
    if (state.stack.length > 0) return 'You can only activate this when the stack is empty';
  }
  const cost = ability.cost;
  if (cost.tap) {
    if (perm.tapped) return 'This permanent is already tapped';
    if (isCreatureCard(def) && perm.summoningSick && !hasKeyword(state, perm, 'haste')) return 'This creature has summoning sickness';
  }
  if (cost.life && state.players[player].life < cost.life) return 'Not enough life';
  // A permanent tapped as part of the cost cannot also be tapped for mana to pay it.
  if (cost.mana && !canPayMana(state, player, cost.mana, cost.tap ? [perm.id] : [])) return `Not enough mana (needs ${cost.mana})`;
  const kinds = abilityTargetKinds(ability);
  if (kinds.length > 0 && targetCombos(state, player, kinds, permId).length === 0) return 'No legal targets';
  return null;
}

/** Does `player` (who currently has priority) have any instant-speed spell or ability to use? */
export function hasInstantActions(state: GameState, player: PlayerId): boolean {
  if (state.phase !== 'play' || state.priority !== player) return false;
  const ps = state.players[player];
  for (const id of ps.hand) {
    const def = defOf(state, id);
    if (!isInstantSpeed(def)) continue;
    if (castBlockReason(state, player, id, true) === null) return true;
  }
  for (const perm of [...ps.battlefield]) {
    const def = defOf(state, perm.id);
    if (!def.activated?.length) continue;
    for (let i = 0; i < def.activated.length; i++) {
      if (def.activated[i]!.sorcery) continue;
      if (activationBlockReason(state, player, perm.id, i, true) === null) return true;
    }
  }
  return false;
}

/** Creatures that could legally be declared as attackers right now. */
export function possibleAttackers(state: GameState, player: PlayerId): string[] {
  if (state.phase !== 'play' || state.activePlayer !== player || state.step !== 'declareAttackers' || state.combat !== null) return [];
  return state.players[player].battlefield.filter((p) => canAttackNow(state, p)).map((p) => p.id);
}

/** Reason a specific blocker cannot block a specific attacker, or null if legal. */
export function blockerBlockReason(state: GameState, blockerId: string, attackerId: string): string | null {
  const combat = state.combat;
  if (!combat) return 'There is no combat';
  const defender = opponentOf(state.activePlayer);
  const blockerFound = findPermanent(state, blockerId);
  if (!blockerFound || blockerFound.perm.controller !== defender) return 'You do not control that blocker';
  const blocker = blockerFound.perm;
  if (!canBlockNow(state, blocker)) return 'That creature cannot block';
  if (!combat.attackers.includes(attackerId)) return 'That creature is not attacking';
  const attackerFound = findPermanent(state, attackerId);
  if (!attackerFound || attackerFound.perm.controller !== state.activePlayer) return 'That attacker is no longer attacking';
  const attacker = attackerFound.perm;
  const aKws = keywordsOf(state, attacker);
  const bKws = keywordsOf(state, blocker);
  if (aKws.has('unblockable')) return 'That attacker cannot be blocked';
  if (aKws.has('flying') && !bKws.has('flying') && !bKws.has('reach')) return 'Only flying or reach creatures can block a flying attacker';
  return null;
}

/** True if the defending player has any legal block available. */
export function hasPossibleBlockers(state: GameState, defender: PlayerId): boolean {
  if (state.phase !== 'play' || state.activePlayer === defender || state.step !== 'declareBlockers') return false;
  const combat = state.combat;
  if (!combat || combat.attackers.length === 0 || combat.blocksDeclared) return false;
  const blockers = state.players[defender].battlefield.filter((p) => canBlockNow(state, p));
  for (const attackerId of combat.attackers) {
    const attacker = findPermanent(state, attackerId)?.perm;
    if (!attacker) continue;
    const eligible = blockers.filter((b) => blockerBlockReason(state, b.id, attackerId) === null);
    const need = hasKeyword(state, attacker, 'menace') ? 2 : 1;
    if (eligible.length >= need) return true;
  }
  return false;
}

export function validateDeclareAttackers(state: GameState, player: PlayerId, attackers: string[]): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  if (state.priority !== player || state.activePlayer !== player) return 'Not your turn to attack';
  if (state.step !== 'declareAttackers') return 'You can only declare attackers in your declare attackers step';
  if (state.combat !== null) return 'Attackers have already been declared';
  if (!Array.isArray(attackers)) return 'Invalid attackers';
  const seen = new Set<string>();
  for (const id of attackers) {
    if (typeof id !== 'string' || seen.has(id)) return 'Invalid attacker list';
    seen.add(id);
    const found = findPermanent(state, id);
    if (!found || found.perm.controller !== player) return 'You do not control that creature';
    if (!canAttackNow(state, found.perm)) {
      const kws = keywordsOf(state, found.perm);
      if (kws.has('defender')) return 'A creature with defender cannot attack';
      if (found.perm.summoningSick && !kws.has('haste')) return 'That creature has summoning sickness';
      if (found.perm.tapped) return 'That creature is tapped';
      return 'That creature cannot attack';
    }
  }
  return null;
}

export function validateDeclareBlockers(state: GameState, player: PlayerId, blocks: Record<string, string>): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  const defender = opponentOf(state.activePlayer);
  if (player !== defender) return 'Only the defending player declares blockers';
  if (state.priority !== player) return 'You do not have priority';
  if (state.step !== 'declareBlockers') return 'You can only declare blockers in the declare blockers step';
  const combat = state.combat;
  if (!combat || combat.attackers.length === 0) return 'There is nothing to block';
  if (combat.blocksDeclared) return 'Blockers have already been declared';
  if (!blocks || typeof blocks !== 'object' || Array.isArray(blocks)) return 'Invalid blocks';
  const counts: Record<string, number> = {};
  for (const [blockerId, attackerId] of Object.entries(blocks)) {
    if (typeof attackerId !== 'string') return 'Invalid blocks';
    const why = blockerBlockReason(state, blockerId, attackerId);
    if (why) return why;
    counts[attackerId] = (counts[attackerId] ?? 0) + 1;
  }
  for (const attackerId of combat.attackers) {
    const attacker = findPermanent(state, attackerId)?.perm;
    if (!attacker) continue;
    if (hasKeyword(state, attacker, 'menace')) {
      const n = counts[attackerId] ?? 0;
      if (n === 1) return 'A creature with menace can only be blocked by two or more creatures';
    }
  }
  return null;
}

/** Convenience: can `player` take any priority action that is not just passing? (Used by bot/tests.) */
export function hasAnyPriorityAction(state: GameState, player: PlayerId): boolean {
  if (state.priority !== player) return false;
  if (hasInstantActions(state, player)) return true;
  if (state.activePlayer === player && state.stack.length === 0) {
    if (state.step === 'main1' || state.step === 'main2') return true;
  }
  if (state.step === 'declareAttackers' && state.combat === null && possibleAttackers(state, player).length > 0) return true;
  if (state.step === 'declareBlockers' && hasPossibleBlockers(state, player)) return true;
  return false;
}
