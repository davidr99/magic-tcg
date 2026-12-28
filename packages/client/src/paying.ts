// Paying by hand: with automatic payment off, what the player picked waits until they tapped for enough mana.
import type { Action, ToPay } from '@magic-tcg/engine';
import type { CardAction } from './choices';

export interface Held {
  /** The action that waits, as JSON text without what it still costs. */
  key: string;
  /** The card or permanent it is about. */
  card: string;
  cost: string;
  /** The turn and step it was picked in; it does not outlast them. */
  at: string;
}

export const toPayOf = (a: Action): ToPay | undefined => ('toPay' in a ? a.toPay : undefined);
export const withoutCost = <A extends Action>(a: A): A => { const { toPay: _, ...rest } = a as A & { toPay?: ToPay }; return rest as A; };

export function holdFor(a: CardAction, cost: string, at: string): Held {
  return { key: JSON.stringify(withoutCost(a)), card: 'card' in a ? a.card : a.permanent, cost, at };
}

/** The action that waits, as it stands now; undefined once the mana that is left cannot pay for it. */
export function heldAction(legal: readonly Action[], held: Held): Action | undefined {
  return legal.find((a) => JSON.stringify(withoutCost(a)) === held.key);
}

const KEY = 'mtg.autopay';
export function loadAutoPay(): boolean {
  try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; }
}
export function saveAutoPay(on: boolean): void {
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* It lasts until the page closes. */ }
}
