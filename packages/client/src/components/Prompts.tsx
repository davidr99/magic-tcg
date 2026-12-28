// Setup (opening hand / mulligan), pending choices and end-of-game prompts.
import { useEffect, useState } from 'preact/hooks';
import type { Action, CardRef, ChoiceView, PlayerId, PlayerView } from '@magic-tcg/engine';
import type { RoomState } from '@magic-tcg/protocol';
import { cardName, getDef } from '../cards';
import { endReasonText } from '../log';
import { act, dismissSummary, openProgress, send, type AppState } from '../store';
import { CardBack, ManaCost, MiniCard } from './CardView';
import { Modal } from './Modal';

export function SetupPanel({ view, me, legal, busy, opponentName }: { view: PlayerView; me: PlayerId; legal: Action[]; busy: boolean; opponentName: string }) {
  const opp: PlayerId = me === 'p1' ? 'p2' : 'p1';
  const mine = view.players[me];
  const theirs = view.players[opp];
  const hand = mine.hand ?? [];
  const lands = hand.filter((c) => getDef(c.cardId)?.cardTypes.includes('land')).length;
  const canKeep = legal.some((a) => a.type === 'keepHand');
  const canMulligan = legal.some((a) => a.type === 'mulligan');
  return (
    <div class="setup panel" role="region" aria-label="Opening hand">
      <h2>{mine.mulligans > 0 ? `Mulligan hand (${mine.mulligans})` : 'Your opening hand'}</h2>
      <p class="hint">
        You drew 7 cards. <b>Keep</b> this hand, or take a <b>London mulligan</b>: shuffle it back, draw 7 again, and if you keep after N mulligans you put N cards from your hand on the bottom of your library.
        {' '}You have <b>{lands}</b> land{lands === 1 ? '' : 's'} and <b>{hand.length}</b> card{hand.length === 1 ? '' : 's'} in hand.
      </p>
      <div class="setup-hand">
        {hand.map((c) => (
          <div class="setup-card" key={c.instanceId}>
            <MiniCard cardId={c.cardId} extraDefs={view.defs} />
          </div>
        ))}
      </div>
      <div class="setup-status">
        <span class={mine.mulligans > 0 ? 'warn-text' : 'muted small'}>
          {mine.mulligans > 0 ? `If you keep now, you will put ${mine.mulligans} card${mine.mulligans === 1 ? '' : 's'} on the bottom of your library.` : 'Tip: most decks want 2–5 lands in their opening hand.'}
        </span>
        <span class="muted small">
          {theirs.mulligans > 0 ? `${opponentName} mulliganed ${theirs.mulligans} time${theirs.mulligans === 1 ? '' : 's'}.` : `${opponentName} is choosing…`}
        </span>
      </div>
      <div class="row end setup-buttons">
        <button type="button" disabled={!canMulligan || busy} onClick={() => act({ type: 'mulligan' })}>Mulligan ({mine.mulligans + 1})</button>
        <button type="button" class="primary big" disabled={!canKeep || busy} onClick={() => act({ type: 'keepHand' })}>Keep hand</button>
      </div>
    </div>
  );
}

const PURPOSE_TITLE: Record<string, string> = {
  discard: 'Discard cards',
  cleanupDiscard: 'Discard down to seven',
  search: 'Search your library',
  scry: 'Scry',
  mulliganBottom: 'London mulligan — bottom cards',
  counterUnlessPay: 'Pay mana?',
  may: 'You may…',
  triggerTarget: 'Choose a target',
  triggerMode: 'Choose one',
  payCost: 'Pay the cost',
  sacrifice: 'Sacrifice',
  legendRule: 'Legend rule',
  pick: 'Choose your permanents',
  unless: 'Will you pay?',
  choose: 'Choose one',
  dig: 'Look at the top of your library',
  handPick: "Your opponent's hand",
  proliferate: 'Proliferate',
  populate: 'Populate',
  bolster: 'Choose a creature',
  explore: 'Explore',
  payX: 'Pay mana?',
  entry: 'Make a choice',
  entryReveal: 'Reveal a card?',
  take: 'Choose cards',
  vote: 'Vote',
  retarget: 'New target for the copy',
  castFree: 'Cast without paying',
  auraHost: 'Attach the Aura',
  clone: 'Enter as a copy',
  castNow: 'Cast this card?',
  castHow: 'How to cast it',
  manifestDread: 'Manifest dread',
};

export function ChoicePrompt({ choice, view, me, busy, onHide }: { choice: ChoiceView; view: PlayerView; me: PlayerId; busy: boolean; onHide: () => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  useEffect(() => { setSel([]); setFilter(''); }, [choice.id]);
  const title = PURPOSE_TITLE[choice.purpose] ?? 'Make a choice';
  const answer = (extra: { selected?: string[]; yes?: boolean; option?: number }) => act({ type: 'resolveChoice', choiceId: choice.id, ...extra });

  /** Automatic payment is off, so the mana has to be there first. */
  const payHint = choice.pays?.cost && (choice.pays.short || choice.kind === 'option') ? <p class="muted">You pay by hand: look at the board and tap for the mana first.</p> : null;

  if (choice.kind === 'yesNo') {
    return (
      <Modal title={title} onClose={onHide}
        footer={<><button type="button" class="ghost" onClick={onHide}>Look at the board</button><button type="button" disabled={busy} onClick={() => answer({ yes: false })}>No</button><button type="button" class="primary" disabled={busy} onClick={() => answer({ yes: true })}>{choice.purpose === 'counterUnlessPay' ? 'Yes, pay' : 'Yes'}</button></>}>
        <p class="prompt">{choice.prompt}</p>
        {payHint}
      </Modal>
    );
  }
  if (choice.kind === 'option') {
    return (
      <Modal title={title} onClose={onHide} footer={<button type="button" class="ghost" onClick={onHide}>Look at the board</button>}>
        <p class="prompt">{choice.prompt}</p>
        {payHint}
        <div class="option-list">
          {(choice.options?.length ?? 0) > 20 && <input type="search" value={filter} placeholder="Type to filter" aria-label="Filter the options" onInput={(e) => setFilter(e.currentTarget.value)} />}
          {(choice.options ?? []).map((o, i) => o.toLowerCase().includes(filter.trim().toLowerCase()) && <button type="button" key={i} disabled={busy} onClick={() => answer({ option: i })}>{o}</button>)}
        </div>
      </Modal>
    );
  }
  const cands: CardRef[] = choice.candidates ?? [];
  const min = Math.min(choice.min ?? 0, cands.length);
  const max = Math.min(choice.max ?? cands.length, cands.length);
  const toggle = (id: string) => {
    setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : max === 1 ? [id] : s.length >= max ? s : [...s, id]));
  };
  const ok = sel.length >= min && sel.length <= max;
  const countText = min === max ? `Choose ${min}` : `Choose ${min} to ${max}`;
  const zoneLabel = choice.zone === 'library' ? 'Library' : choice.purpose === 'handPick' ? "Opponent's hand" : choice.zone === 'hand' ? (cands.length > 0 && cands.every((c) => view.players[me].hand?.some((h) => h.instanceId === c.instanceId)) ? 'Your hand' : 'Hand') : choice.zone === 'graveyard' ? 'Graveyard' : undefined;
  return (
    <Modal
      title={title} onClose={onHide} wide
      footer={
        <>
          <button type="button" onClick={onHide} class="ghost">Look at the board</button>
          <span class="muted">{countText} · {sel.length} selected</span>
          <button type="button" class="primary" disabled={!ok || busy} onClick={() => answer({ selected: sel })}>
            {sel.length === 0 && min === 0 ? (choice.purpose === 'payCost' && /choose none to cancel/.test(choice.prompt) ? 'Cancel' : 'Choose none') : 'Confirm'}
          </button>
        </>
      }
    >
      <p class="prompt">{choice.prompt}</p>
      {zoneLabel && <div class="muted small choice-zone">{zoneLabel}{choice.purpose === 'scry' ? ' · cards are shown in top-to-bottom order' : ''}</div>}
      {cands.length === 0 && <p class="muted">There is nothing to choose.</p>}
      <div class="choice-grid">
        {cands.map((c, i) => (
          <div class="choice-item" key={c.instanceId}>
            <MiniCard cardId={c.cardId} extraDefs={view.defs} onClick={() => toggle(c.instanceId)} selected={sel.includes(c.instanceId)} playable label={sel.includes(c.instanceId) ? `Selected${choice.purpose === 'mulliganBottom' ? ' · bottom' : ''}` : undefined} />
            {choice.purpose === 'scry' && <span class="muted small choice-index">#{i + 1}</span>}
          </div>
        ))}
      </div>
    </Modal>
  );
}

export function EndSummary({ room, view, me, ended, profile }: {
  room: RoomState | null; view: PlayerView | null; me: PlayerId;
  ended: { winner: PlayerId; reason: string; youWon: boolean; reward?: number }; profile: AppState['profile'];
}) {
  const opp: PlayerId = me === 'p1' ? 'p2' : 'p1';
  const oppPresent = !!room?.players.find((p) => p.seat === opp);
  const canRematch = room?.status === 'finished' && oppPresent;
  const iAsked = room?.rematchRequested[me];
  const theyAsked = room?.rematchRequested[opp];
  const myName = room?.players.find((p) => p.seat === me)?.name ?? 'You';
  const oppName = room?.players.find((p) => p.seat === opp)?.name ?? 'Opponent';
  return (
    <Modal
      title={ended.youWon ? 'Victory!' : 'Defeat'}
      class={`end-summary ${ended.youWon ? 'won' : 'lost'}`}
      footer={
        <div class="end-actions">
          <button type="button" class="ghost" onClick={() => send({ type: 'leaveRoom' })}>Leave room</button>
          <button type="button" onClick={dismissSummary}>{canRematch ? 'Change decks' : 'Back to lobby'}</button>
          {canRematch && (
            <button type="button" class="primary" disabled={iAsked} onClick={() => send({ type: 'rematch' })}>
              {iAsked ? 'Waiting for opponent…' : 'Rematch'}
            </button>
          )}
        </div>
      }
    >
      <p class="big-result">{ended.youWon ? 'You won the match.' : `${oppName} won the match.`}</p>
      <p>{endReasonText(ended.reason, ended.youWon)}</p>
      {view && (
        <p class="muted">
          Life {view.players[me].life}–{view.players[opp].life} · turn {view.turn}
        </p>
      )}
      {room?.status === 'finished' && typeof ended.reward === 'number' && (
        <div class="reward-box">
          <div><b>Prize money:</b> {ended.reward > 0 ? <span class="money-inline">+${ended.reward}</span> : 'already saved'}</div>
          <div class="muted small">Planeswalker Card balance: <b>${profile.money}</b> · record {profile.wins}–{profile.losses}</div>
          <button type="button" class="primary" onClick={() => openProgress('shop')}>Spend your winnings in the Shop</button>
        </div>
      )}
      {room && <p class="score">Series: {myName} <b>{room.wins[me]}</b> – <b>{room.wins[opp]}</b> {oppName}</p>}
      {!oppPresent && <p class="muted">Your opponent has left the room.</p>}
      {theyAsked && !iAsked && <p class="good">{oppName} wants a rematch!</p>}
    </Modal>
  );
}

export function cardLabelFor(cardId: string): string {
  return getDef(cardId)?.name ?? cardName(cardId);
}
