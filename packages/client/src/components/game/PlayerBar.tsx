// A player's name, life, mana and counts in one bar.
import type { PlayerId, PlayerSideView } from '@magic-tcg/engine';
import { cardName } from '../../cards';

const MANA_ORDER = ['W', 'U', 'B', 'R', 'G', 'C'];
const MANA_NAMES: Record<string, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green', C: 'colorless' };

/** A player's unspent mana: one orb for each colour they have, with how much. */
function ManaPool({ side }: { side: PlayerSideView }) {
  const orbs = (list: readonly string[] | undefined, special: boolean) => MANA_ORDER.map((c) => {
    const n = (list ?? []).filter((m) => m === c).length;
    if (!n) return null;
    const text = `${n} ${MANA_NAMES[c]} mana${special ? ' with a restriction, a bonus or a longer life' : ''}`;
    // Keyed by the amount too, so that it pops when the number changes.
    return <span key={`${c}${special ? '*' : ''}${n}`} class={`mana-orb orb-${c.toLowerCase()} ${special ? 'special' : ''}`} role="img" title={text} aria-label={text}>{n}</span>;
  });
  return <span class="mana-pool" aria-live="polite">{orbs(side.mana, false)}{orbs(side.tiedMana, true)}</span>;
}

export function PlayerBar({ side, playerId, name, mine, active, away, targetable, onClick, onPile }: {
  side: PlayerSideView; playerId: PlayerId; name: string; mine: boolean; active: boolean; away?: number | null;
  targetable?: boolean; onClick?: () => void; onPile: (zone: 'graveyard' | 'exile') => void;
}) {
  return (
    <div class={`player-bar ${mine ? 'mine' : 'theirs'} ${active ? 'active' : ''} ${targetable ? 'targetable' : ''}`} onClick={targetable ? onClick : undefined} role={targetable ? 'button' : undefined} title={targetable ? `Target ${name}` : undefined}>
      <span class="pname">{active && <span class="turn-dot" aria-label="Active player">●</span>} {name}{away != null && <span class="away"> · disconnected ({away}s)</span>}</span>
      <span class="life-total" title={`${name} life total`}>
        <span class="life-label">LIFE</span>
        <b class={side.life <= 5 ? 'low' : ''}>{side.life}</b>
      </span>
      <ManaPool side={side} />
      <span class="counts">
        {!!side.poison && <span class="count" title="Poison counters: ten lose the game">Poison <b class="low">{side.poison}/10</b></span>}
        {!!side.energy && <span class="count" title="Energy counters">Energy <b>{side.energy}</b></span>}
        {!!side.experience && <span class="count" title="Experience counters">Experience <b>{side.experience}</b></span>}
        {side.monarch && <span class="count" title="The monarch draws an extra card each turn">♛ Monarch</span>}
        {(side.emblems ?? []).map((x) => <span key={x.id} class="count emblem" title={x.text}>✦ Emblem</span>)}
        {!!side.phased?.length && <span class="count" title={side.phased.map((c) => cardName(c.cardId)).join(', ')}>Phased out <b>{side.phased.length}</b></span>}
        {side.initiative && <span class="count" title="Ventures into the Undercity each upkeep">Initiative</span>}
        {side.dungeon && <span class="count" title={side.dungeon.name}>Dungeon: {side.dungeon.room}</span>}
        {!!side.speed && <span class="count" title="Speed: goes up once on each of your turns when an opponent loses life; 4 is max speed">Speed <b>{side.speed}</b></span>}
        {!!side.ring && <span class="count" title="Times the Ring has tempted this player">Ring <b>{side.ring}</b></span>}
        <span class="count" title="Cards in library">Library <b>{side.libraryCount}</b></span>
        {!mine && <span class="count" title={side.hand?.map((c) => cardName(c.cardId)).join(', ') || 'Cards in hand'}>Hand <b>{side.handCount}</b>{side.hand?.length ? `: ${side.hand.map((c) => cardName(c.cardId)).join(', ')}` : ''}</span>}
        {!mine && side.top && <span class="count" title="Top card of the library">Top: {cardName(side.top.cardId)}</span>}
        <button type="button" class="count link" onClick={(e) => { e.stopPropagation(); onPile('graveyard'); }} title="Browse graveyard">Graveyard <b>{side.graveyard.length}</b></button>
        <button type="button" class="count link" onClick={(e) => { e.stopPropagation(); onPile('exile'); }} title="Browse exile">Exile <b>{side.exile.length}</b></button>
        {mine && <span class="count" title="Lands played this turn">Lands played <b>{side.landsPlayedThisTurn}</b></span>}
      </span>
    </div>
  );
}
