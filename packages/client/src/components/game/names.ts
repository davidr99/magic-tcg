// What things on the board are called in menus and messages.
import type { PlayerId, PlayerSideView, PlayerView } from '@magic-tcg/engine';
import { cardName, getDef } from '../../cards';

export function targetName(v: PlayerView, me: PlayerId, opp: PlayerId, names: Record<PlayerId, string>, id: string): string {
  if (id === '') return 'no target';
  if (id === 'p1' || id === 'p2') return id === me ? 'yourself' : names[id];
  const stack = v.stack.find((s) => s.id === id);
  if (stack) return stack.name;
  for (const p of ['p1', 'p2'] as const) {
    const b = v.players[p].battlefield.find((x) => x.id === id);
    if (b) return `${getDef(b.cardId, v.defs)?.name ?? cardName(b.cardId, v.defs)}${b.controller === me ? '' : ` (${names[opp]})`}`;
    const c = [...v.players[p].graveyard, ...v.players[p].exile, ...(v.players[p].hand ?? [])].find((x) => x.instanceId === id);
    if (c) return cardName(c.cardId, v.defs);
  }
  return 'target';
}

/** How an exiled card is set aside: "Foretold", "Suspended: 2". */
export function asideLabel(side: PlayerSideView, id: string): string {
  const a = side.aside?.[id];
  return a ? `${a.how[0]!.toUpperCase()}${a.how.slice(1)}${a.time !== undefined ? `: ${a.time}` : ''}` : 'Exile';
}
