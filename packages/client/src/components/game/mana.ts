// A player's unspent mana as a list of orbs, one for each colour they have.
import type { PlayerSideView } from '@magic-tcg/engine';

const MANA_ORDER = ['W', 'U', 'B', 'R', 'G', 'C'];
const MANA_NAMES: Record<string, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green', C: 'colorless' };

export interface Orb { key: string; cls: string; amount: number; text: string }

export function orbsOf(side: PlayerSideView): Orb[] {
  const orbs = (list: readonly string[] | undefined, special: boolean) => MANA_ORDER.flatMap((c) => {
    const n = (list ?? []).filter((m) => m === c).length;
    if (!n) return [];
    // Keyed by the amount too, so that it pops when the number changes.
    return [{ key: `${c}${special ? '*' : ''}${n}`, cls: `mana-orb orb-${c.toLowerCase()} ${special ? 'special' : ''}`, amount: n, text: `${n} ${MANA_NAMES[c]} mana${special ? ' with a restriction, a bonus or a longer life' : ''}` }];
  });
  return [...orbs(side.mana, false), ...orbs(side.tiedMana, true)];
}
