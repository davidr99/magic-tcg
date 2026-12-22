// Heuristic computer opponent. It only picks from the engine's legal actions and
// answers pending choices, so it always plays by the same rules as a human.
import {
  applyAction, canAttackNow, canBlockNow, defOf, effectivePower, effectiveToughness, findPermanent, getLegalActions, hasKeyword,
  keywordsOf, isWalker, loyaltyOf, manaSources, opponentOf, blockerBlockReason, checkDeclareAttackers, checkDeclareBlockers, evasionReason, isManaAbility, leastUseful, requiredAttackers, someHaveToAttack, faceDef, blockerOf, blocksAllowed,
  completeBlocks, helpingPower,
  blockFloor, combatPower,
  type Action, type CardDef, type GameState, type Permanent, type PlayerId, type PendingChoice,
} from '@magic-tcg/engine';

import { attackPlans, healthOf, threatOf, worthDefending } from './bot-walkers.js';
import { bestOf, evaluate, needsSim, playOut, setBudget, thin, tryAction } from './bot-sim.js';

export const COMPUTER_NAME = 'Arcane AI';
export type BotDifficulty = 'easy' | 'normal' | 'hard';
export type BotRng = () => number;

function hash(state: GameState, salt: number): number {
  let x = (state.rng ^ Math.imul(state.turn + 1, 2654435761) ^ Math.imul(salt, 40503)) >>> 0;
  x ^= x << 13; x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5; x >>>= 0;
  return x / 4294967296;
}

function handLands(state: GameState, player: PlayerId): number {
  return state.players[player].hand.filter((id) => defOf(state, id).cardTypes.includes('land')).length;
}

function cardValue(state: GameState, instanceId: string): number {
  const d = defOf(state, instanceId);
  if (d.cardTypes.includes('creature')) return 2 + (d.power ?? 0) + (d.toughness ?? 0) + (d.keywords.length * 0.5);
  if (d.cardTypes.includes('land')) return 1.2;
  if (d.cardTypes.includes('planeswalker')) return 4 + d.manaValue * 0.8;
  return 1.5 + d.manaValue * 0.4;
}

/** How much the bot wants to keep something: a permanent on the battlefield, or a card. */
function keepValue(state: GameState, id: string): number {
  const perm = findPermanent(state, id)?.perm;
  if (!perm) return cardValue(state, id);
  const d = defOf(state, id);
  if (perm.isToken && !d.cardTypes.includes('creature')) return 0.5;
  if (isWalker(state, perm)) return 3 + loyaltyOf(state, perm) + d.manaValue * 0.3;
  if (d.cardTypes.includes('creature')) return 1 + effectivePower(state, perm) + effectiveToughness(state, perm) + d.manaValue * 0.3;
  return d.cardTypes.includes('land') ? 3 : 2 + d.manaValue;
}

/** Which colour, creature type... to name: the most common one, among the opponent's cards for protection, else among ours. */
function chooseEntry(state: GameState, player: PlayerId, eff: Extract<PendingChoice['resume']['effect'], { kind: 'entry' }>): number {
  const text = JSON.stringify(eff.effects ?? (eff.perm ? defOf(state, eff.perm) : ''));
  const foe = state.players[opponentOf(player)];
  const me = state.players[player];
  const ids = eff.what.c === 'color' && /"pro\$color"|"prevent"/.test(text)
    ? [...foe.battlefield.map((x) => x.id), ...foe.graveyard]
    : [...me.battlefield.map((x) => x.id), ...me.hand, ...me.graveyard, ...me.library];
  const seen = new Map<string, number>();
  for (const id of ids) {
    const d = defOf(state, id);
    for (const v of eff.what.c === 'color' ? d.colors : d.subtypes) seen.set(v, (seen.get(v) ?? 0) + 1);
  }
  let best = 0;
  eff.values.forEach((v, i) => { if ((seen.get(v) ?? 0) > (seen.get(eff.values[best]!) ?? 0)) best = i; });
  return best;
}

function answerChoice(state: GameState, player: PlayerId, pending: PendingChoice, difficulty: BotDifficulty, depth = 0): Action {
  const eff = pending.resume.effect;
  const respond = (extra: { yes?: boolean; option?: number; selected?: string[] }): Action => ({ type: 'resolveChoice', choiceId: pending.id, ...extra });
  const answer = (s: GameState, p: PlayerId, c: PendingChoice, d: number): Action => answerChoice(s, p, c, difficulty, d);
  // A cost may need creatures of a total power, or cards of a total mana value.
  const enough = (ids: string[], need: number, worth: (id: string) => number): string[] => {
    const picked: string[] = [];
    let total = 0;
    for (const id of ids) {
      if (total >= need && picked.length) break;
      picked.push(id);
      total += Math.max(0, worth(id));
    }
    return picked;
  };
  if ((eff.kind === 'payCost' && eff.more) || (eff.kind === 'castNow' && eff.ask === 'pay')) {
    const ids = (pending.candidates ?? []).map((c) => c.instanceId).sort((a, b) => keepValue(state, a) - keepValue(state, b));
    if (eff.power !== undefined) return respond({ selected: enough(ids, eff.power, (id) => effectivePower(state, findPermanent(state, id)!.perm)) });
    if (eff.mv !== undefined) return respond({ selected: enough(ids, eff.mv, (id) => defOf(state, id).manaValue) });
    return respond({ selected: ids.slice(0, eff.count || pending.max) });
  }
  if (eff.kind === 'may' || (eff.kind === 'castNow' && eff.ask === 'cast')) {
    if (depth >= 2) return respond({ yes: true });
    return bestOf(state, player, [respond({ yes: true }), respond({ yes: false })], answer, depth + 1, !!state.combat)?.action ?? respond({ yes: false });
  }
  if (eff.kind === 'unless') {
    // Compare paying (with the least valuable things) with declining.
    const n = pending.max ?? 1;
    const ids = (pending.candidates ?? []).map((c) => c.instanceId).sort((a, b) => keepValue(state, a) - keepValue(state, b));
    const pay = pending.kind === 'cards' ? respond({ selected: ids.slice(0, n) }) : respond({ yes: true });
    const decline = pending.kind === 'cards' ? respond({ selected: [] }) : respond({ yes: false });
    if (depth >= 2) return decline;
    return bestOf(state, player, [decline, pay], answer, depth + 1, !!state.combat)?.action ?? decline;
  }
  if (eff.kind === 'entry') {
    if (eff.what.c === 'payLife') return respond({ yes: state.players[player].life > 5 + eff.what.n });
    if (eff.what.c === 'reveal') return respond({ selected: (pending.candidates ?? []).slice(0, 1).map((c) => c.instanceId) });
    return respond({ option: chooseEntry(state, player, eff) });
  }
  if (eff.kind === 'rulesPick') {
    const ids = (pending.candidates ?? []).map((c) => c.instanceId);
    const all = [...state.players.p1.battlefield, ...state.players.p2.battlefield];
    // It stays tapped while something depends on that.
    if (eff.op === 'staysTapped') return respond({ selected: ids.filter((id) => all.some((x) => x.heldBy?.hold?.source === id || x.modifiers?.some((m) => m.held?.source === id))) });
    if (eff.op === 'untapSome') return respond({ selected: [...ids].sort((a, b) => keepValue(state, b) - keepValue(state, a)).slice(0, pending.max) });
    if (eff.op === 'band' || depth >= 2) return respond({ selected: [] });
    return bestOf(state, player, [respond({ selected: [] }), respond({ selected: ids.slice(0, pending.max) })], answer, depth + 1, !!state.combat)?.action ?? respond({ selected: [] });
  }
  if (eff.kind === 'zone') return answerZone(state, player, pending, eff, answer, depth);
  if (eff.kind === 'manifestDread') {
    // A creature can be turned face up later.
    const ids = (pending.candidates ?? []).map((c) => c.instanceId).sort((a, b) => Number(defOf(state, b).cardTypes.includes('creature')) - Number(defOf(state, a).cardTypes.includes('creature')) || cardValue(state, b) - cardValue(state, a));
    return respond({ selected: ids.slice(0, 1) });
  }
  if (eff.kind === 'triggerTarget' || eff.kind === 'triggerMode' || eff.kind === 'choose' || eff.kind === 'payX' || eff.kind === 'castNow') {
    const all = (pending.options ?? []).map((_, option) => respond({ option }));
    if (depth >= 2) return all[0]!;
    return bestOf(state, player, thin(all, depth === 0 ? 20 : 6), answer, depth + 1, !!state.combat)?.action ?? all[0]!;
  }
  if (eff.kind === 'payCost' || eff.kind === 'edict' || eff.kind === 'search' || eff.kind === 'dig' || eff.kind === 'handPick' || eff.kind === 'legendRule') {
    const ids = (pending.candidates ?? []).map((c) => c.instanceId).sort((a, b) => keepValue(state, a) - keepValue(state, b));
    if (eff.kind === 'edict' && (eff.act === 'untap' || eff.act === 'counter')) {
      const mine = state.players[player].battlefield;
      const good = ids.filter((id) => mine.some((x) => x.id === id && (eff.act === 'counter' || x.tapped))).reverse();
      const rest = (pending.min ?? 0) > good.length ? ids.filter((id) => !good.includes(id)).slice(0, (pending.min ?? 0) - good.length) : [];
      return respond({ selected: [...good, ...rest].slice(0, pending.max ?? 1) });
    }
    if (eff.kind === 'edict' && (eff.act === 'bearer' || eff.act === 'attach' || eff.act === 'note')) return respond({ selected: ids.reverse().slice(0, pending.max ?? 1) });
    if (eff.kind === 'edict') return respond({ selected: ids.slice(0, pending.min ?? 1) });
    if (eff.kind === 'payCost') {
      if (eff.count > 0) {
        const cost = eff.action.type === 'activateAbility' ? defOf(state, eff.action.permanent).activated?.[eff.action.ability]?.cost : eff.action.type === 'castSpell' ? defOf(state, eff.action.card).cast?.additional : undefined;
        // Tap what is not needed for mana.
        return respond({ selected: cost?.tapOther ? leastUseful(state, ids, eff.count) : ids.slice(0, eff.count) });
      }
      // Crew: the smallest creatures that are strong enough together.
      const cost = eff.action.type === 'activateAbility' ? defOf(state, eff.action.permanent).activated?.[eff.action.ability]?.cost : undefined;
      const need = cost?.crew ?? 0;
      const picked: string[] = [];
      let total = 0;
      for (const id of ids) {
        if (total >= need) break;
        picked.push(id);
        total += helpingPower(state, id, cost?.saddle ? 'saddle' : 'crew');
      }
      return respond({ selected: picked });
    }
    return respond({ selected: ids.reverse().slice(0, pending.max ?? 1) });
  }
  if (eff.kind === 'proliferate') {
    // More counters where they help: ours that are good, theirs that are bad.
    const good = (id: string): boolean => {
      const perm = findPermanent(state, id)!.perm;
      const bad = perm.plus1Counters < 0 || !!perm.counters?.stun || !!perm.counters?.age;
      return (perm.controller === player) !== bad;
    };
    return respond({ selected: (pending.candidates ?? []).map((c) => c.instanceId).filter(good) });
  }
  if (eff.kind === 'populate' || eff.kind === 'bolster') {
    const ids = (pending.candidates ?? []).map((c) => c.instanceId).sort((a, b) => keepValue(state, b) - keepValue(state, a));
    return respond({ selected: ids.slice(0, 1) });
  }
  if (pending.kind === 'cards') {
    const cands = pending.candidates ?? [];
    const min = pending.min ?? 0;
    const max = pending.max ?? cands.length;
    let chosen: string[] = [];
    if (eff.kind === 'scry') {
      const lands = handLands(state, player);
      for (const c of cands) {
        const d = defOf(state, c.instanceId);
        const isLand = d.cardTypes.includes('land');
        if ((isLand && lands >= 5) || (!isLand && d.manaValue >= 6 && lands < 2 && difficulty !== 'easy')) chosen.push(c.instanceId);
      }
      chosen = chosen.slice(0, max);
    } else if (eff.kind === 'searchLand') {
      // Pick a basic land that produces a colour we already have cards for (prefer on-colour duals later).
      const colors = new Set<string>();
      for (const id of state.players[player].hand) {
        const d = defOf(state, id);
        for (const c of d.colors) colors.add(c);
      }
      const ranked = [...cands].sort((a, b) => {
        const da = defOf(state, a.instanceId), db = defOf(state, b.instanceId);
        const ca = (da.mana?.colors ?? []).filter((c) => colors.has(c)).length;
        const cb = (db.mana?.colors ?? []).filter((c) => colors.has(c)).length;
        return cb - ca;
      });
      chosen = ranked.slice(0, Math.max(min, 1)).map((c) => c.instanceId);
    } else if (eff.kind === 'mulliganBottom') {
      const lands = handLands(state, player);
      const ranked = [...cands].sort((a, b) => {
        const da = defOf(state, a.instanceId), db = defOf(state, b.instanceId);
        const aLand = da.cardTypes.includes('land'), bLand = db.cardTypes.includes('land');
        const sa = aLand ? (lands > 4 ? 5 : -1) : da.manaValue;
        const sb = bLand ? (lands > 4 ? 5 : -1) : db.manaValue;
        return sb - sa;
      });
      chosen = ranked.slice(0, max).map((c) => c.instanceId);
    } else {
      // Discard: excess lands first, otherwise the most expensive cards.
      const lands = handLands(state, player);
      const ranked = [...cands].sort((a, b) => {
        const da = defOf(state, a.instanceId), db = defOf(state, b.instanceId);
        const aLand = da.cardTypes.includes('land'), bLand = db.cardTypes.includes('land');
        const sa = aLand ? (lands > 4 ? 100 + lands : 0) : 10 + da.manaValue;
        const sb = bLand ? (lands > 4 ? 100 + lands : 0) : 10 + db.manaValue;
        return sb - sa;
      });
      chosen = ranked.slice(0, min).map((c) => c.instanceId);
    }
    if (chosen.length < min) {
      for (const c of cands) {
        if (chosen.length >= min) break;
        if (!chosen.includes(c.instanceId)) chosen.push(c.instanceId);
      }
    }
    if (chosen.length > max) chosen = chosen.slice(0, max);
    return { type: 'resolveChoice', choiceId: pending.id, selected: chosen };
  }
  if (pending.kind === 'yesNo') {
    if (eff.kind === 'counterUnlessPay') {
      const parsed = eff.amount;
      // Pay if we can afford it and the spell is worth saving; the engine auto-taps lands.
      const sources = manaSources(state, eff.player).length;
      return { type: 'resolveChoice', choiceId: pending.id, yes: sources >= parsed };
    }
    return { type: 'resolveChoice', choiceId: pending.id, yes: false };
  }
  return { type: 'resolveChoice', choiceId: pending.id, option: 0 };
}

/** Decisions of the zone effects: looking at cards, copying, voting, casting for free. */
function answerZone(
  state: GameState, player: PlayerId, pending: PendingChoice, eff: Extract<PendingChoice['resume']['effect'], { kind: 'zone' }>,
  answer: (s: GameState, p: PlayerId, c: PendingChoice, d: number) => Action, depth: number,
): Action {
  const respond = (extra: { yes?: boolean; option?: number; selected?: string[] }): Action => ({ type: 'resolveChoice', choiceId: pending.id, ...extra });
  const judge = (all: Action[], most: number): Action => (depth >= 2 || all.length === 1 ? all[0]! : bestOf(state, player, thin(all, depth === 0 ? most : 5), answer, depth + 1, !!state.combat)?.action ?? all[0]!);
  if (pending.kind === 'yesNo') return judge([respond({ yes: true }), respond({ yes: false })], 2);
  if (pending.kind === 'option') return judge((pending.options ?? []).map((_, option) => respond({ option })), 16);
  const min = pending.min ?? 0;
  const max = pending.max ?? 1;
  const ids = (pending.candidates ?? []).map((c) => c.instanceId).sort((a, b) => keepValue(state, b) - keepValue(state, a));
  if (eff.op.op === 'take') {
    const list = eff.op.good ? ids : ids.reverse();
    const cap = eff.e.kind === 'take' ? eff.e.totalMv : undefined;
    const want = eff.op.good ? max : min;
    if (cap === undefined) return respond({ selected: list.slice(0, want) });
    const picked: string[] = [];
    let left = cap;
    for (const id of list) {
      const mv = defOf(state, id).manaValue;
      if (picked.length < want && mv <= left) { picked.push(id); left -= mv; }
    }
    return respond({ selected: picked });
  }
  if (eff.op.op === 'castPay') return respond({ selected: ids.reverse().slice(0, min) });
  // One of several objects, or none: a host, something to copy, a card to cast.
  return judge([...ids.map((id) => respond({ selected: [id] })), ...(min === 0 ? [respond({ selected: [] })] : [])], 10);
}

function wantsKeep(state: GameState, player: PlayerId, difficulty: BotDifficulty): boolean {
  const hand = state.players[player].hand;
  const lands = hand.filter((id) => defOf(state, id).cardTypes.includes('land')).length;
  const mulligans = state.mulligan[player].count;
  if (mulligans >= 3) return true;
  if (difficulty === 'easy') return hash(state, lands * 7 + mulligans) > 0.15 || lands >= 1;
  if (lands === 0) return false;
  if (lands === 1) {
    const hasCheap = hand.some((id) => {
      const d = defOf(state, id);
      return !d.cardTypes.includes('land') && d.manaValue <= 2;
    });
    return hasCheap || mulligans >= 2;
  }
  if (lands > 5) return false;
  return true;
}

/** Casts and activations of cards only the look-ahead understands. */
function simActions(state: GameState, legal: Action[]): Action[] {
  return legal.filter((a) => {
    if (a.type === 'castSpell') return needsSim(defOf(state, a.card));
    if (a.type === 'special') return true;
    if (a.type !== 'activateAbility') return false;
    const def = defOf(state, a.permanent);
    return needsSim(def) && !isManaAbility(def.activated![a.ability]!);
  });
}

/** At most `per` ways to use each card or ability, so one flexible card cannot crowd out the rest. */
function fewPerCard(actions: Action[], per: number, max: number): Action[] {
  const groups = new Map<string, Action[]>();
  for (const a of actions) {
    const key = a.type === 'castSpell' ? `${a.card}${a.face ?? ''}` : a.type === 'activateAbility' ? `${a.permanent}:${a.ability}` : a.type === 'special' ? `${a.card}:${a.how}` : a.type;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  return thin([...groups.values()].flatMap((g) => thin(g, per)), max);
}

function choosePlayPhaseAction(state: GameState, player: PlayerId, difficulty: BotDifficulty): Action | null {
  const opp = opponentOf(player);
  if (state.priority !== player) return null;
  const legal = getLegalActions(state, player);
  const passes = legal.find((a) => a.type === 'pass');
  const pass: Action = passes ?? { type: 'pass' };
  const combat = state.combat;
  const active = state.activePlayer === player;
  const mainEmpty = active && (state.step === 'main1' || state.step === 'main2') && state.stack.length === 0;

  // Declare attackers step.
  if (active && state.step === 'declareAttackers' && combat === null) {
    // Only creatures the engine agrees can attack (accounts for summoning sickness, defender, Pacifism, etc.).
    const candidates = state.players[player].battlefield.filter((p) => {
      const d = defOf(state, p.id);
      if (!d.cardTypes.includes('creature')) return false;
      if (!canAttackNow(state, p)) return false;
      return combatPower(state, p) > 0 || hasKeyword(state, p, 'unblockable');
    }).map((p) => p.id);
    const forced = requiredAttackers(state, player);
    const some = forced.length ? [] : someHaveToAttack(state, player);
    const attack = (ids: string[]): Action => {
      let attackers = [...new Set([...ids, ...forced])];
      // Too dear to attack with everything (or not allowed alone): leave the weakest at home.
      if (attackers.length > 1 && checkDeclareAttackers(state, player, attackers) !== null) {
        const ranked = attackers.sort((a, b) => effectivePower(state, findPermanent(state, b)!.perm) - effectivePower(state, findPermanent(state, a)!.perm));
        while (ranked.length > 1 && checkDeclareAttackers(state, player, ranked) !== null) ranked.pop();
        attackers = ranked;
      }
      if (attackers.length > 0 && forced.length > 0 && checkDeclareAttackers(state, player, attackers) !== null) attackers = [...forced];
      // Some creature has to: the one that is missed least.
      if (some.length && (!attackers.length || checkDeclareAttackers(state, player, attackers) !== null)) attackers = [some.reduce((a, b) => (effectivePower(state, findPermanent(state, b)!.perm) < effectivePower(state, findPermanent(state, a)!.perm) ? b : a))];
      return attackers.length > 0 && checkDeclareAttackers(state, player, attackers) === null ? { type: 'declareAttackers', attackers } : pass;
    };
    if (candidates.length === 0) return attack([]);
    let chosen = candidates;
    if (difficulty === 'easy') {
      chosen = candidates.filter((_, i) => hash(state, i + 3) > 0.25);
      if (chosen.length === 0) chosen = [candidates[0]!];
    } else {
      // Attack unless the creature would just die to a blocker without trading; go all in when the
      // total attack is lethal. Hard also keeps back mana dorks unless they have haste.
      const totalPower = candidates.reduce((sum, id) => sum + effectivePower(state, findPermanent(state, id)!.perm), 0);
      const lethalAlpha = totalPower >= state.players[opp].life;
      chosen = candidates.filter((id) => {
        const p = findPermanent(state, id)!.perm;
        const d = defOf(state, p.id);
        if (difficulty === 'hard' && d.mana && effectivePower(state, p) <= 1 && !hasKeyword(state, p, 'haste') && state.players[player].hand.some((h) => !defOf(state, h).cardTypes.includes('land'))) return false;
        if (lethalAlpha) return true;
        return !isBadAttack(state, p, opp);
      });
    }
    const plain = attack(chosen);
    if (difficulty === 'easy' || plain.type !== 'declareAttackers') return plain;
    const plans = attackPlans(state, player, plain.attackers);
    if (plans.length === 1) return plain;
    // With planeswalkers on the other side, compare who is worth attacking.
    return bestOf(state, player, plans, (s, p, c, d) => answerChoice(s, p, c, difficulty, d), 1, true)?.action ?? plain;
  }

  // Declare blockers step.
  if (!active && state.step === 'declareBlockers' && combat && !combat.blocksDeclared) {
    const attackers = combat.attackers;
    const myCreatures = state.players[player].battlefield.filter((p) => canBlockNow(state, p));
    const blocks: Record<string, string> = {};
    const used = new Set<string>();
    const sorted = [...attackers].sort((a, b) => {
      const pa = findPermanent(state, a)?.perm, pb = findPermanent(state, b)?.perm;
      return (pb ? effectivePower(state, pb) : 0) - (pa ? effectivePower(state, pa) : 0);
    });
    for (const attackerId of sorted) {
      const attacker = findPermanent(state, attackerId)?.perm;
      if (!attacker) continue;
      const eligible = myCreatures.filter((b) => !used.has(b.id) && blockerBlockReason(state, b.id, attackerId) === null);
      if (eligible.length === 0) continue;
      if (hash(state, sorted.indexOf(attackerId) + 11) < 0.08) continue; // occasional odd block
      const attackerPower = effectivePower(state, attacker);
      const aTough = effectiveToughness(state, attacker);
      // Score blockers: prefer surviving and killing the attacker; otherwise chump only when worthwhile.
      const scored = eligible.map((b) => {
        const bPower = effectivePower(state, b);
        const bTough = effectiveToughness(state, b);
        const survives = bTough > attackerPower || hasKeyword(state, b, 'indestructible');
        const kills = bPower >= aTough || hasKeyword(state, b, 'deathtouch');
        return { b, score: (kills ? 10 : 0) + (survives ? 6 : 0) + bPower + bTough };
      }).sort((x, y) => y.score - x.score);
      const atWalker = combat.targets?.[attackerId] !== undefined && combat.targets[attackerId] !== player;
      const desperate = atWalker ? worthDefending(state, attackerId, scored[0]!.b)
        : state.players[player].life <= attackerPower + 2 || attackerPower >= 4 || state.players[player].life <= 6;
      const need = blockFloor(state, attacker);
      if (need > 1) {
        // A menacing attacker is legal with either zero or at least two blockers — never exactly one.
        if (scored.length < need) continue;
        const pair = scored.slice(0, need);
        const combinedKills = pair.some((p) => hasKeyword(state, p.b, 'deathtouch')) || pair.reduce((sum, p) => sum + effectivePower(state, p.b), 0) >= aTough;
        if (combinedKills || desperate) {
          for (const p of pair) {
            blocks[p.b.id] = attackerId;
            used.add(p.b.id);
          }
        }
        continue;
      }
      const pick = scored[0]!;
      const bPower = effectivePower(state, pick.b);
      const survives = effectiveToughness(state, pick.b) > attackerPower;
      const kills = bPower >= aTough;
      const worthIt = kills || survives || desperate || difficulty === 'easy';
      if (worthIt) {
        blocks[pick.b.id] = attackerId;
        used.add(pick.b.id);
      }
    }
    // A creature that can block several takes on more attackers while it survives them.
    for (const b of myCreatures) {
      let room = blocks[b.id] ? blocksAllowed(state, b) - 1 : 0;
      let left = effectiveToughness(state, b) - (blocks[b.id] ? effectivePower(state, findPermanent(state, blocks[b.id]!)!.perm) : 0);
      for (const a of room > 0 ? sorted : []) {
        const p = findPermanent(state, a)?.perm;
        if (room <= 0) break;
        if (!p || Object.values(blocks).includes(a) || blockFloor(state, p) > 1 || blockerBlockReason(state, b.id, a) !== null) continue;
        if (hasKeyword(state, p, 'deathtouch') || left - effectivePower(state, p) <= 0) continue;
        left -= effectivePower(state, p);
        blocks[`${b.id}+${Object.keys(blocks).filter((k) => blockerOf(k) === b.id).length + 1}`] = a;
        room--;
      }
    }
    // Some creatures have to block, or be blocked.
    for (const all of [completeBlocks(state, player, blocks), completeBlocks(state, player, {})]) {
      if (Object.keys(all).length > 0 && checkDeclareBlockers(state, player, all) === null) return { type: 'declareBlockers', blocks: all };
    }
    return pass;
  }

  // Main phase with an empty stack: the bot's proactive turn.
  if (mainEmpty) {
    // 1. Play a land.
    const allLands = legal.filter((a): a is Extract<Action, { type: 'playLand' }> => a.type === 'playLand');
    // A card that is a spell on one side is only played as a land while lands are short.
    const realLands = allLands.filter((a) => defOf(state, a.card).cardTypes.includes('land'));
    const short = state.players[player].battlefield.filter((x) => defOf(state, x.id).cardTypes.includes('land')).length < 4;
    const landActs = realLands.length || !short ? realLands : allLands;
    if (landActs.length > 0 && (difficulty !== 'easy' || hash(state, 5) > 0.05)) {
      // Hard prefers a land that produces colours needed by cards in hand.
      if (difficulty === 'hard') {
        const needed = new Set<string>();
        for (const id of state.players[player].hand) {
          const d = defOf(state, id);
          if (d.cardTypes.includes('land')) continue;
          for (const c of d.colors) needed.add(c);
        }
        landActs.sort((a, b) => {
          const da = faceDef(defOf(state, a.card), a.face), db = faceDef(defOf(state, b.card), b.face);
          const sa = (da.mana?.colors ?? []).filter((c) => needed.has(c)).length;
          const sb = (db.mana?.colors ?? []).filter((c) => needed.has(c)).length;
          return sb - sa;
        });
      }
      return landActs[0]!;
    }

    const castActs = legal.filter((a): a is Extract<Action, { type: 'castSpell' }> => a.type === 'castSpell' && !needsSim(defOf(state, a.card)));
    const actActs = legal.filter((a): a is Extract<Action, { type: 'activateAbility' }> => a.type === 'activateAbility' && !needsSim(defOf(state, a.permanent)));

    // Easy sometimes just passes instead of casting.
    if (difficulty === 'easy' && hash(state, 7) < 0.12 && castActs.length > 0) return pass;

    // Score cast actions. Group by def and choose targets via pickTargets.
    const byCard = new Map<string, Action[]>();
    for (const a of castActs) {
      const key = a.card;
      if (!byCard.has(key)) byCard.set(key, []);
      byCard.get(key)!.push(a);
    }
    const choices: { action: Action; score: number }[] = [];
    for (const [card, acts] of byCard) {
      const def = defOf(state, card);
      const effs = def.spellEffects ?? [];
      const hasTarget = (def.targets?.length ?? 0) > 0 || !!def.etb?.some((e) => 'target' in e);
      let targetAction: Action | null = null;
      if (hasTarget && (def.cardTypes.includes('instant') || def.cardTypes.includes('sorcery'))) {
        // pickTargets expects a def id lookup: pass actions that cast this card.
        targetAction = pickTargetsForCard(state, player, def, acts, difficulty);
        if (!targetAction) continue;
      } else if (hasTarget) {
        const actsWithTarget = acts as Extract<Action, { type: 'castSpell' }>[];
        const aura = auraPolarity(def);
        if (aura === 'buff') {
          // Beneficial Auras (Holy Strength, Flight, ...) go on our own best creature.
          const own = actsWithTarget
            .map((a) => ({ a, p: findPermanent(state, a.targets?.[0] ?? '')?.perm }))
            .filter((x) => !!x.p && x.p.controller === player && !staticCantAttack(state, x.p))
            .sort((x, y) => effectivePower(state, y.p!) + effectiveToughness(state, y.p!) - effectivePower(state, x.p!) - effectiveToughness(state, x.p!));
          if (own.length === 0) continue;
          targetAction = own[0]!.a;
        } else if (aura === 'debuff') {
          // Pacifism-style Auras go on the opponent's best creature.
          const theirs = actsWithTarget
            .map((a) => ({ a, p: findPermanent(state, a.targets?.[0] ?? '')?.perm }))
            .filter((x) => !!x.p && x.p.controller === opp)
            .sort((x, y) => effectivePower(state, y.p!) - effectivePower(state, x.p!));
          if (theirs.length === 0) continue;
          targetAction = theirs[0]!.a;
        } else {
          // ETB-targeted creatures (e.g. Viashino Pyromancer, Ravenous Rats, Man-o'-War): prefer opponent targets.
          const preferred = actsWithTarget.filter((a) => {
            const t = a.targets?.[0];
            if (!t) return false;
            if (t === opp) return true;
            const p = findPermanent(state, t)?.perm;
            if (p) return p.controller === opp;
            if (def.etb?.some((e) => e.kind === 'returnFromGraveyardToHand')) {
              return state.players[player].graveyard.includes(t);
            }
            return false;
          });
          targetAction = preferred[0] ?? (acts[0] as Action);
        }
      } else {
        targetAction = acts[0] as Action;
      }
      let score = 0;
      const isCreature = def.cardTypes.includes('creature');
      if (isCreature) {
        if (def.mana && (def.power ?? 0) <= 1) score = 2 + def.manaValue * 0.3; // mana dorks early
        else score = 10 + def.manaValue * 1.2 + (def.power ?? 0) + (def.toughness ?? 0) * 0.6 + def.keywords.length * 2;
        if (def.etb?.some((e) => e.kind === 'searchLand')) score += 6;
      } else if (effs.some((e) => e.kind === 'pump' && (e.power < 0 || e.toughness < 0))) {
        // -X/-X spells are removal: only worth casting when they kill an opposing creature.
        const t = (targetAction as Extract<Action, { type: 'castSpell' }>).targets?.[0] ?? '';
        const p = findPermanent(state, t)?.perm;
        if (!p || p.controller !== opp) continue;
        score = 16 + effectivePower(state, p);
      } else if (effs.some((e) => e.kind === 'draw' && (e.player === 'you' || e.player === 'chosen0')) || effs.some((e) => e.kind === 'scry')) {
        score = 8 + def.manaValue * 0.8; // card draw / selection
      } else if (effs.some((e) => e.kind === 'createTokens')) {
        score = 12 + def.manaValue * 1.2;
      } else if (effs.some((e) => e.kind === 'searchLand')) {
        score = 13; // ramp is great early
      } else if (effs.some((e) => e.kind === 'destroy' || e.kind === 'exile' || e.kind === 'counterSpell' || e.kind === 'counterUnlessPay' || e.kind === 'returnToHand' || e.kind === 'fight')) {
        // Removal only if it can target something opposing.
        const t = (targetAction as Extract<Action, { type: 'castSpell' }>).targets?.[0] ?? '';
        if (t === opp || findPermanent(state, t)?.perm.controller === opp) score = 16 + def.manaValue;
        else continue;
      } else if (effs.some((e) => e.kind === 'damage')) {
        const t = (targetAction as Extract<Action, { type: 'castSpell' }>).targets?.[0] ?? '';
        const dmg = effs.reduce((s, e) => s + (e.kind === 'damage' ? e.amount : 0), 0);
        if (t === opp) score = state.players[opp].life <= dmg ? 100 : 5 + dmg;
        else {
          const p = findPermanent(state, t)?.perm;
          if (p && p.controller === opp) {
            const lethal = dmg >= healthOf(state, p);
            score = isWalker(state, p) ? (lethal ? 20 + loyaltyOf(state, p) : 5 + dmg) : lethal ? 18 + effectivePower(state, p) * 2 : 3;
          } else continue;
        }
      } else if (effs.some((e) => e.kind === 'discard')) {
        const hand = state.players[opp].hand.length;
        if (hand === 0) continue;
        score = 7 + def.manaValue;
      } else if (effs.some((e) => e.kind === 'loseLife' && e.player === 'chosen0') || effs.some((e) => e.kind === 'discard')) {
        score = 6;
      } else if (effs.some((e) => e.kind === 'pump' && e.power >= 0 && e.toughness >= 0 && (e.power > 0 || e.toughness > 0))) {
        // Combat tricks are held for combat, not cast in the main phase.
        continue;
      } else {
        score = 3;
      }
      // Don't cast pure life gain / utility if low impact unless easy.
      if (difficulty === 'easy' && hash(state, card.length + score) < 0.1) continue;
      choices.push({ action: targetAction, score });
    }

    // Activated abilities (e.g. pingers). Estimate by effect.
    for (const a of actActs) {
      const perm = findPermanent(state, a.permanent)?.perm;
      if (!perm) continue;
      const def = defOf(state, perm.id);
      const ab = def.activated?.[a.ability];
      if (!ab) continue;
      const effs = ab.effects;
      if (effs.some((e) => e.kind === 'damage')) {
        const dmg = effs.reduce((s, e) => s + (e.kind === 'damage' ? e.amount : 0), 0);
        const t = a.targets?.[0];
        if (t === undefined) {
          // Ping to each opponent.
          choices.push({ action: a, score: 9 });
        } else if (t === opp) {
          choices.push({ action: a, score: state.players[opp].life <= dmg ? 100 : 4 });
        } else {
          const p = findPermanent(state, t)?.perm;
          if (p && p.controller === opp) {
            const lethal = !hasKeyword(state, p, 'indestructible') && dmg >= healthOf(state, p);
            if (lethal || difficulty !== 'hard') choices.push({ action: a, score: lethal ? 17 + effectivePower(state, p) * 2 : 2 });
          }
        }
      } else if (effs.some((e) => e.kind === 'searchLand')) {
        choices.push({ action: a, score: 11 });
      }
    }

    const sims = fewPerCard(simActions(state, legal), 12, difficulty === 'easy' ? 12 : 40);
    if (sims.length > 0) {
      const now = evaluate(state, player, true);
      for (const action of sims) {
        const value = tryAction(state, player, action, (s, p, c, d) => answerChoice(s, p, c, difficulty, d), 1);
        // Worth it only when the board ends up clearly better, so nothing is repeated for no gain.
        if (value !== null && value - now > 0.4) choices.push({ action, score: 6 + (value - now) * 1.6 });
      }
    }

    if (choices.length === 0) return pass;
    choices.sort((a, b) => b.score - a.score);
    if (difficulty === 'easy') {
      const pick = choices[Math.floor(hash(state, choices.length + 17) * choices.length)] ?? choices[0]!;
      return pick.action;
    }
    return choices[0]!.action;
  }

  // Instant-speed priority (stack non-empty, combat, or opponent's turn).
  return chooseInstantAction(state, player, legal, pass, difficulty, opponentOf(player));
}

/** Wrapper that reuses target preference logic with a specific card's cast actions. */
function pickTargetsForCard(state: GameState, player: PlayerId, def: CardDef, actions: Action[], difficulty: BotDifficulty): Action | null {
  const opp = opponentOf(player);
  const casts = actions as Extract<Action, { type: 'castSpell' }>[];
  if (casts.length === 0) return null;
  const effs = def.spellEffects ?? [];
  const isDamage = effs.some((e) => e.kind === 'damage');
  const isPump = effs.some((e) => e.kind === 'pump');
  const isCounter = effs.some((e) => e.kind === 'counterSpell' || e.kind === 'counterUnlessPay');
  const isRemoval = effs.some((e) => e.kind === 'destroy' || e.kind === 'exile' || e.kind === 'fight');
  const isBounce = effs.some((e) => e.kind === 'returnToHand');
  if (isCounter) {
    const good = casts.filter((a) => {
      const item = state.stack.find((s) => s.id === a.targets?.[0]);
      return item && item.controller === opp;
    });
    return good[0] ?? null;
  }
  const shrink = shrinkAmount(def);
  if (shrink > 0) {
    // -X/-X: kill the most powerful opposing creature it can.
    const kills = casts
      .map((a) => ({ a, p: findPermanent(state, a.targets?.[0] ?? '')?.perm }))
      .filter((x) => !!x.p && x.p.controller === opp && effectiveToughness(state, x.p) <= shrink)
      .sort((x, y) => effectivePower(state, y.p!) - effectivePower(state, x.p!));
    return kills[0]?.a ?? null;
  }
  if (isPump) {
    // Only cast pumps on our own creatures during combat.
    if (!state.combat) return null;
    const own = casts.filter((a) => {
      const p = findPermanent(state, a.targets?.[0] ?? '')?.perm;
      return p && p.controller === player;
    });
    return own[0] ?? null;
  }
  if (isBounce) {
    const good = casts.filter((a) => {
      const p = findPermanent(state, a.targets?.[0] ?? '')?.perm;
      return p && p.controller === opp && (isWalker(state, p) || effectivePower(state, p) >= 3 || hasKeyword(state, p, 'flying'));
    });
    return good[0] ?? null;
  }
  if (isRemoval) {
    const good = casts.filter((a) => {
      const p = findPermanent(state, a.targets?.[0] ?? '')?.perm;
      return !!p && p.controller === opp;
    });
    if (good.length === 0) return null;
    good.sort((a, b) => {
      const pa = findPermanent(state, a.targets?.[0] ?? '')?.perm;
      const pb = findPermanent(state, b.targets?.[0] ?? '')?.perm;
      return (pb ? threatOf(state, pb) : 0) - (pa ? threatOf(state, pa) : 0);
    });
    return good[0]!;
  }
  if (isDamage) {
    let amount = 0;
    for (const e of effs) if (e.kind === 'damage') amount += e.amount;
    const options = casts.map((a) => ({ a, target: a.targets?.[0] ?? '' })).filter(({ target }) => {
      if (target === opp) return true;
      if (target === player) return false;
      const p = findPermanent(state, target)?.perm;
      return !!p && p.controller === opp;
    });
    if (options.length === 0) return null;
    const score = (t: string): number => {
      if (t === opp) return state.players[opp].life <= amount ? 100 : 3;
      const p = findPermanent(state, t)?.perm;
      if (!p) return 0;
      const kills = !hasKeyword(state, p, 'indestructible') && amount >= healthOf(state, p);
      return (kills ? 20 : 5) + (isWalker(state, p) ? 2 + loyaltyOf(state, p) / 2 : effectivePower(state, p));
    };
    options.sort((x, y) => score(y.target) - score(x.target));
    return options[0]!.a;
  }
  // Targeted utility. Beneficial effects (draw, gain life, untap) target ourselves or our own
  // permanents; harmful ones (discard, mill, life loss, tap) target the opponent.
  if (casts.every((a) => !a.targets || a.targets.length === 0)) return casts[0]!;
  const lifeLoss = effs.reduce((sum, e) => sum + (e.kind === 'loseLife' && e.player === 'chosen0' ? e.amount : 0), 0);
  const beneficial = effs.some((e) => (e.kind === 'draw' || e.kind === 'gainLife') && e.player === 'chosen0') || effs.some((e) => e.kind === 'untap');
  const harmfulToSelf = lifeLoss >= state.players[player].life;
  const finishesOpp = lifeLoss > 0 && lifeLoss >= state.players[opp].life;
  const wantOwn = beneficial && !harmfulToSelf && !finishesOpp;
  const isMine = (t: string): boolean => t === player || findPermanent(state, t)?.perm.controller === player;
  const isTheirs = (t: string): boolean => t === opp || findPermanent(state, t)?.perm.controller === opp;
  const preferred = casts.filter((a) => {
    const t = a.targets?.[0] ?? '';
    return wantOwn ? isMine(t) : isTheirs(t);
  });
  if (preferred.length) return preferred[0]!;
  // Never hurt ourselves or help the opponent when no sensible target exists.
  return null;
}

/** Total -X toughness of a -X/-X spell (0 when it is not one). */
function shrinkAmount(def: CardDef): number {
  let n = 0;
  for (const e of def.spellEffects ?? []) if (e.kind === 'pump' && e.toughness < 0 && e.target === 'chosen0') n -= e.toughness;
  return n;
}

/** Whether an Aura helps ('buff') or hinders ('debuff') the creature it enchants. */
function auraPolarity(def: CardDef): 'buff' | 'debuff' | null {
  const statics = def.static ?? [];
  if (statics.some((st) => st.kind === 'attachedCantAttackOrBlock')) return 'debuff';
  const pump = statics.find((st) => st.kind === 'attachedPump');
  if (pump && pump.kind === 'attachedPump') return pump.power < 0 || pump.toughness < 0 ? 'debuff' : 'buff';
  return null;
}

function staticCantAttack(state: GameState, perm: Permanent): boolean {
  return !canAttackNow(state, { ...perm, tapped: false, summoningSick: false }) && !hasKeyword(state, perm, 'defender');
}

/** Could `blocker` legally block `attacker` if it attacked (ignoring menace)? */
function couldBlock(state: GameState, blocker: Permanent, attacker: Permanent): boolean {
  if (!canBlockNow(state, blocker)) return false;
  const a = keywordsOf(state, attacker);
  const b = keywordsOf(state, blocker);
  if (a.has('unblockable')) return false;
  if (a.has('flying') && !b.has('flying') && !b.has('reach')) return false;
  return evasionReason(state, attacker, blocker) === null;
}

/**
 * An attack is bad when the defender has an untapped creature that can block it, kill it and
 * survive (so the attacker dies for nothing).
 */
function isBadAttack(state: GameState, attacker: Permanent, defender: PlayerId): boolean {
  if (hasKeyword(state, attacker, 'indestructible')) return false;
  const aPower = effectivePower(state, attacker);
  const aTough = effectiveToughness(state, attacker);
  const aDeathtouch = hasKeyword(state, attacker, 'deathtouch');
  const blockers = state.players[defender].battlefield.filter((b) => couldBlock(state, b, attacker));
  if (hasKeyword(state, attacker, 'menace') && blockers.length < 2) return false;
  return blockers.some((b) => {
    const kills = effectivePower(state, b) >= aTough || hasKeyword(state, b, 'deathtouch');
    const survives = hasKeyword(state, b, 'indestructible') || (!aDeathtouch && effectiveToughness(state, b) > aPower);
    const firstStrikes = (hasKeyword(state, b, 'firstStrike') || hasKeyword(state, b, 'doubleStrike')) && !hasKeyword(state, attacker, 'firstStrike') && !hasKeyword(state, attacker, 'doubleStrike');
    return kills && (survives || (firstStrikes && effectivePower(state, b) >= aTough));
  });
}

function chooseInstantAction(state: GameState, player: PlayerId, legal: Action[], pass: Action, difficulty: BotDifficulty, opp: PlayerId): Action {
  // Never respond to our own spell on the stack (let it resolve).
  const top = state.stack[state.stack.length - 1];
  const casts = legal.filter((a): a is Extract<Action, { type: 'castSpell' }> => a.type === 'castSpell' && !needsSim(defOf(state, a.card)));
  const acts = legal.filter((a): a is Extract<Action, { type: 'activateAbility' }> => a.type === 'activateAbility' && !needsSim(defOf(state, a.permanent)));

  if (top && top.controller === player) return pass;

  const blocksIn = !!state.combat && !state.combat.damageDone && (!!state.combat.blocksDeclared || (state.step === 'declareBlockers' && state.activePlayer === player));
  if (difficulty !== 'easy' && (top || blocksIn || (state.activePlayer === opp && state.step === 'end'))) {
    const answer = (s: GameState, p: PlayerId, c: PendingChoice, d: number): Action => answerChoice(s, p, c, difficulty, d);
    const options = fewPerCard(simActions(state, legal), 8, 24);
    if (options.length > 0) {
      const wait = evaluate(playOut(state, blocksIn, answer, 1), player, !blocksIn);
      const best = bestOf(state, player, options, answer, 1, blocksIn);
      if (best && best.value - wait > 0.8) return best.action;
    }
  }

  if (top && top.controller === opp) {
    // Countermagic first.
    for (const a of casts) {
      const def = defOf(state, a.card);
      const effs = def.spellEffects ?? [];
      if (!effs.some((e) => e.kind === 'counterSpell' || e.kind === 'counterUnlessPay')) continue;
      const t = a.targets?.[0];
      if (t !== top.id) continue;
      if (difficulty === 'easy' && hash(state, 31) < 0.4) continue;
      // Don't waste a counterspell on a tiny spell when the opponent has cards and mana; simple threshold.
      const topDef = top.kind === 'spell' ? defOf(state, top.card) : null;
      if (difficulty === 'hard' && topDef && topDef.manaValue < 2 && state.turn <= 4) continue;
      return a;
    }
    // Instant removal of the spell's source or a key creature is not modeled; pass.
    return pass;
  }

  // Combat tricks and instant removal during combat.
  if (state.combat && state.step !== 'endCombat' && state.step !== 'main1' && state.step !== 'main2') {
    const inCombat = (id: string | undefined, side: PlayerId): boolean => {
      if (!id) return false;
      const p = findPermanent(state, id)?.perm;
      if (!p || p.controller !== side) return false;
      const c = state.combat!;
      return c.attackers.includes(id) || Object.prototype.hasOwnProperty.call(c.blocks, id);
    };
    for (const a of casts) {
      const def = defOf(state, a.card);
      const effs = def.spellEffects ?? [];
      if (effs.some((e) => e.kind === 'pump' && e.power >= 0 && e.toughness >= 0 && (e.power > 0 || e.toughness > 0))) {
        const t = a.targets?.[0];
        if (inCombat(t, player) && difficulty !== 'easy') return a;
      }
      const shrink = shrinkAmount(def);
      if (shrink > 0 && difficulty !== 'easy') {
        const p = findPermanent(state, a.targets?.[0] ?? '')?.perm;
        if (p && inCombat(p.id, opp) && effectiveToughness(state, p) <= shrink) return a;
      }
      if (effs.some((e) => e.kind === 'damage')) {
        const dmg = effs.reduce((s, e) => s + (e.kind === 'damage' ? e.amount : 0), 0);
        const t = a.targets?.[0];
        if (t === opp && state.players[opp].life <= dmg) return a;
        const p = findPermanent(state, t ?? '')?.perm;
        if (p && p.controller === opp && (state.combat.attackers.includes(p.id) || Object.values(state.combat.blocks).includes(p.id))) {
          if (dmg >= effectiveToughness(state, p) - p.damage && difficulty !== 'easy') return a;
        }
      }
    }
  }

  // At the end of the opponent's turn, use instant-speed activated abilities (e.g. pingers) if useful.
  if (state.activePlayer === opp && difficulty !== 'easy') {
    for (const a of acts) {
      const perm = findPermanent(state, a.permanent)?.perm;
      if (!perm) continue;
      const ab = defOf(state, perm.id).activated?.[a.ability];
      if (!ab) continue;
      if (ab.effects.some((e) => e.kind === 'damage')) {
        const dmg = ab.effects.reduce((s, e) => s + (e.kind === 'damage' ? e.amount : 0), 0);
        const t = a.targets?.[0];
        if (t === undefined) return a; // each opponent
        if (t === opp) return a;
        const p = findPermanent(state, t)?.perm;
        if (p && p.controller === opp && dmg >= healthOf(state, p)) return a;
      }
    }
  }
  return pass;
}

/**
 * Choose an action for the computer player. Returns null if it is not this player's
 * turn to decide anything (no priority, not in setup, no pending choice).
 */
export function chooseBotAction(state: GameState, player: PlayerId, difficulty: BotDifficulty = 'normal', _rng?: BotRng): Action | null {
  if (state.phase === 'ended') return null;
  // Every move costs more on a crowded board, so fewer are looked at there.
  const crowd = state.players.p1.battlefield.length + state.players.p2.battlefield.length;
  setBudget(crowd <= 40 ? 700 : Math.max(120, Math.round(700 * (40 / crowd) ** 2.5)));
  if (state.pending) {
    if (state.pending.player !== player) return null;
    return answerChoice(state, player, state.pending, difficulty);
  }
  if (state.phase === 'setup') {
    if (state.mulligan[player].kept) return null;
    return wantsKeep(state, player, difficulty) ? { type: 'keepHand' } : { type: 'mulligan' };
  }
  if (state.priority !== player) return null;
  return choosePlayPhaseAction(state, player, difficulty) ?? { type: 'pass' };
}

// Exported for tests so they can verify bot decisions never fail validation.
export function botActionIsLegal(state: GameState, player: PlayerId, action: Action): boolean {
  return applyAction(state, player, action).ok;
}

void keywordsOf;
