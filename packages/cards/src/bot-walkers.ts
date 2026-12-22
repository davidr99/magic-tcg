// What the computer opponent knows about planeswalkers: what they are worth, which ones to attack
// and when to put a creature in the way.
import {
  attackableWalkers, defOf, effectivePower, effectiveToughness, findPermanent, isWalker, loyaltyOf,
  type Action, type GameState, type Permanent, type PlayerId,
} from '@magic-tcg/engine';

export function walkerValue(state: GameState, perm: Permanent): number {
  const loyalty = loyaltyOf(state, perm);
  if (loyalty <= 0) return 0;
  return 2.5 + Math.min(loyalty, 7) + Math.max(0, loyalty - 7) * 0.3 + defOf(state, perm.id).manaValue * 0.4;
}

/** What a player's emblems are worth; with `lasting` those that end this turn count for nothing. */
export function emblemsValue(state: GameState, player: PlayerId, lasting: boolean): number {
  let v = 0;
  for (const e of state.players[player].emblems ?? []) v += !e.lasting ? 9 : e.lasting.until === 'endOfTurn' ? (lasting ? 0 : 0.5) : 1.5;
  return v;
}

const onlyWalker = (state: GameState, perm: Permanent): boolean => isWalker(state, perm) && !defOf(state, perm.id).cardTypes.includes('creature');

/** The damage that finishes a creature or planeswalker off. */
export function healthOf(state: GameState, perm: Permanent): number {
  return onlyWalker(state, perm) ? loyaltyOf(state, perm) : effectiveToughness(state, perm) - perm.damage;
}

/** How much a permanent matters as a target, on the scale of power plus toughness. */
export function threatOf(state: GameState, perm: Permanent): number {
  return isWalker(state, perm) ? 4 + loyaltyOf(state, perm) : effectivePower(state, perm) + effectiveToughness(state, perm);
}

/** Ways to split an attack between the player and their planeswalkers, the plain attack first. */
export function attackPlans(state: GameState, player: PlayerId, attackers: string[]): Action[] {
  const plans: Action[] = [{ type: 'declareAttackers', attackers }];
  const walkers = attackableWalkers(state, player)
    .sort((a, b) => walkerValue(state, b) - walkerValue(state, a));
  const power = (id: string): number => effectivePower(state, findPermanent(state, id)!.perm);
  const split = (list: Permanent[], spare: number): Record<string, string> => {
    const free = [...attackers].filter((id) => power(id) > 0).sort((a, b) => power(a) - power(b));
    const targets: Record<string, string> = {};
    for (const w of list) {
      let need = loyaltyOf(state, w) + spare;
      // One attacker that is just big enough, otherwise the biggest ones together.
      while (need > 0 && free.length > 0) {
        const at = free.findIndex((id) => power(id) >= need);
        const id = free.splice(at < 0 ? free.length - 1 : at, 1)[0]!;
        targets[id] = w.id;
        need -= power(id);
      }
    }
    return targets;
  };
  const add = (targets: Record<string, string>): void => {
    if (Object.keys(targets).length > 0) plans.push({ type: 'declareAttackers', attackers, targets });
  };
  for (const w of walkers.slice(0, 3)) add(split([w], 0));
  if (walkers.length > 1) add(split(walkers, 0));
  if (walkers.length > 0) add(Object.fromEntries(attackers.map((id) => [id, walkers[0]!.id])));
  return plans;
}

/** Is it worth losing `blocker` to keep this attacker away from the planeswalker it attacks? */
export function worthDefending(state: GameState, attackerId: string, blocker: Permanent): boolean {
  const walker = findPermanent(state, state.combat?.targets?.[attackerId] ?? '')?.perm;
  const attacker = findPermanent(state, attackerId)?.perm;
  if (!walker || !attacker) return false;
  const lost = Math.min(loyaltyOf(state, walker), effectivePower(state, attacker));
  const saved = lost >= loyaltyOf(state, walker) ? walkerValue(state, walker) : lost;
  return saved > 1.5 + effectivePower(state, blocker) * 1.3 + effectiveToughness(state, blocker) * 0.7;
}
