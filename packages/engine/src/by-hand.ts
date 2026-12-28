// Players who turned automatic payment off: nothing is tapped for them, so only the mana in their pool pays.
// What they could pay after tapping still counts for what they are offered, and for whether the game waits for them.
import type { GameState, PendingChoice, PlayerId } from './types.js';

/** Whose pool is meant, whether it is all that counts right now, and whether creatures, artifacts or cards may pay for the rest. */
let hand: { player: PlayerId; only: boolean; help: boolean; helped: boolean } | null = null;

/** Is nothing but the unspent mana of this player to be counted? */
export const onlyPool = (player: PlayerId): boolean => !!hand?.only && hand.player === player;

/** May something other than mana, such as convoke, pay for part of it? */
export function mayHelp(player: PlayerId): boolean {
  if (!onlyPool(player)) return true;
  hand!.helped = true;
  return hand!.help;
}

/** Runs `fn` with only the mana in the pool; `helped`: something else could have paid for part of it. */
export function fromPool<T>(player: PlayerId, help: boolean, fn: () => T): { out: T; helped: boolean } {
  const outer = hand;
  const now = hand = { player, only: true, help, helped: false };
  try { return { out: fn(), helped: now.helped }; } finally { hand = outer; }
}

/** Runs `fn`, an action of this player, who pays by hand if they turned automatic payment off. */
export function decidedBy<T>(state: GameState, player: PlayerId, fn: () => T): T {
  const outer = hand;
  hand = state.players[player].paysByHand ? { player, only: false, help: true, helped: false } : null;
  try { return fn(); } finally { hand = outer; }
}
/** Is this player, who pays by hand, the one acting? */
export const paysNow = (player: PlayerId): boolean => hand?.player === player;
/** From here until something is paid, only what the pool can pay is possible. */
export function startPaying(): void { if (hand) hand.only = true; }
export function donePaying(): void { if (hand) hand.only = false; }

/** The mana a choice is about, or '' if it may come to cost some. Undefined when it has nothing to do with mana. */
export function manaAsked(pending: PendingChoice): string | undefined {
  const e = pending.resume.effect;
  switch (e.kind) {
    case 'counterUnlessPay': case 'may': return e.cost;
    case 'unless': return e.pay.mana ?? e.pay.with?.mana;
    case 'payX': return e.energy ? undefined : e.cost;
    case 'rulesPick': return e.each;
    case 'zone': return e.op.op === 'ifYes' ? e.op.cost : undefined;
    case 'castNow': return e.effect.cost ?? '';
    default: return undefined;
  }
}

/** While asked to pay, a player who does so by hand can tap for the mana. */
export const paysChoice = (state: GameState, player: PlayerId): boolean =>
  state.pending?.player === player && !!state.players[player].paysByHand && manaAsked(state.pending) !== undefined;
