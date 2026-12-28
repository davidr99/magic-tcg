// A player's name, life, mana and counts in one bar.
import type { PlayerId, PlayerSideView } from '@magic-tcg/engine';
import { cardName } from '../../cards';
import { extrasOf } from './extras';
import { AutoPay } from './AutoPay';
import { orbsOf } from './mana';

function ManaPool({ side }: { side: PlayerSideView }) {
  return <span class="mana-pool" aria-live="polite">{orbsOf(side).map((o) => <span key={o.key} class={o.cls} role="img" title={o.text} aria-label={o.text}>{o.amount}</span>)}</span>;
}

export function PlayerBar({ side, playerId, name, mine, active, away, targetable, autoPay, onClick, onPile }: {
  side: PlayerSideView; playerId: PlayerId; name: string; mine: boolean; active: boolean; away?: number | null;
  targetable?: boolean; /** Whether it is on; only for the player's own bar. */ autoPay?: boolean; onClick?: () => void; onPile: (zone: 'graveyard' | 'exile') => void;
}) {
  return (
    <div class={`player-bar ${mine ? 'mine' : 'theirs'} ${active ? 'active' : ''} ${targetable ? 'targetable' : ''}`} onClick={targetable ? onClick : undefined} role={targetable ? 'button' : undefined} title={targetable ? `Target ${name}` : undefined}>
      <span class="pname">{active && <span class="turn-dot" aria-label="Active player">●</span>} {name}{away != null && <span class="away"> · disconnected ({away}s)</span>}</span>
      <span class="life-total" title={`${name} life total`}>
        <span class="life-label">LIFE</span>
        <b class={side.life <= 5 ? 'low' : ''}>{side.life}</b>
      </span>
      <ManaPool side={side} />
      {autoPay !== undefined && <AutoPay on={autoPay} />}
      <span class="counts">
        {extrasOf(side).map((x) => <span key={x.key} class={`count ${x.emblem ? 'emblem' : ''}`} title={x.title}>{x.text}{x.value !== undefined && <> <b class={x.low ? 'low' : undefined}>{x.value}</b></>}</span>)}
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
