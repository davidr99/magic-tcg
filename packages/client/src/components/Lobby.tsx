import { useState } from 'preact/hooks';
import type { PlayerId } from '@magic-tcg/engine';
import { CARDS_BY_ID, validatePlayableDeck } from '@magic-tcg/cards';
import { COLOR_NAMES, STARTER_DECKS, deckSummary, type StarterDeck } from '../cards';
import { openProgress, send, toast, update, type AppState } from '../store';
import { Chat } from './Chat';
import { ManaSymbol, MiniCard } from './CardView';

function inviteLink(code: string): string {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', code);
  return url.toString();
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`, 'good', 1800);
  } catch {
    window.prompt(`Copy the ${what.toLowerCase()}:`, text);
  }
}

/** Parse "4 Lightning Bolt" / "Lightning Bolt" lines into card ids. */
export function parseDeckList(text: string): { cards: string[]; errors: string[] } {
  const byName = new Map<string, string>();
  for (const d of Object.values(CARDS_BY_ID)) {
    const key = d.name.toLowerCase();
    if (!byName.has(key)) byName.set(key, d.id);
  }
  const cards: string[] = [];
  const errors: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const m = /^(\d+)\s*x?\s+(.+)$/i.exec(line);
    const n = m ? Number(m[1]) : 1;
    const key = (m ? m[2]! : line).trim().toLowerCase();
    const id = CARDS_BY_ID[key] ? key : byName.get(key);
    if (!id) errors.push(`Unknown or unplayable card: ${line}`);
    else for (let i = 0; i < Math.min(n, 60); i++) cards.push(id);
  }
  return { cards, errors };
}

export function Lobby({ s }: { s: AppState }) {
  const room = s.room!;
  const me = room.you;
  const opp: PlayerId = me === 'p1' ? 'p2' : 'p1';
  const meP = room.players.find((p) => p.seat === me);
  const oppP = room.players.find((p) => p.seat === opp);
  const [open, setOpen] = useState<string | null>(meP?.deck && meP.deck !== 'custom' ? meP.deck : null);
  const [custom, setCustom] = useState('');
  const [showCustom, setShowCustom] = useState(false);
  const finished = room.status === 'finished';
  const vsComputer = !!room.computerSeat;
  const link = inviteLink(room.code);
  const enabledDecks = STARTER_DECKS.filter((d) => validatePlayableDeck(d.cards).ok);
  const savedDecks = s.profile.decks.filter((d) => validatePlayableDeck(d.cards).ok);

  const pickStarter = (id: string) => {
    send({ type: 'selectDeck', deck: { kind: 'starter', deckId: id } });
    setOpen(id);
  };
  const pickSaved = (cards: string[]) => {
    send({ type: 'selectDeck', deck: { kind: 'custom', cards } });
    setOpen(null);
  };
  const submitCustom = () => {
    const { cards, errors } = parseDeckList(custom);
    if (errors.length) {
      toast(errors.slice(0, 3).join(' · '), 'error', 5000);
      return;
    }
    send({ type: 'selectDeck', deck: { kind: 'custom', cards } });
  };
  const deckNameFor = (label: string | null): string => {
    if (!label) return 'choosing a deck…';
    if (label === 'custom') return 'Custom / saved deck';
    return STARTER_DECKS.find((d) => d.id === label)?.name ?? label;
  };

  return (
    <div class="lobby">
      <header class="lobby-head">
        <div>
          <div class="muted small">{vsComputer ? 'Mode' : 'Room code'}</div>
          {vsComputer
            ? <div class="computer-room-title">Vs Computer</div>
            : <div class="room-code" aria-label={`Room code ${room.code.split('').join(' ')}`}>{room.code}</div>}
        </div>
        {vsComputer ? (
          <div class="computer-banner">
            <b>Training Battle · {room.computerDifficulty ? room.computerDifficulty[0]!.toUpperCase() + room.computerDifficulty.slice(1) : 'Normal'} level</b>
            <span>The Computer is ready with a starter deck. Pick your deck and press Ready!</span>
          </div>
        ) : (
          <div class="invite-tools">
            <input type="text" readOnly value={link} aria-label="Invite link" onFocus={(e) => (e.target as HTMLInputElement).select()} />
            <button type="button" class="primary" onClick={() => copy(link, 'Invite link')}>Copy invite link</button>
            <button type="button" onClick={() => copy(room.code, 'Room code')}>Copy code</button>
          </div>
        )}
        <div class="row">
          <button type="button" onClick={() => openProgress('shop')} title={`Money: $${s.profile.money}`}>Shop · ${s.profile.money}</button>
          <button type="button" onClick={() => openProgress('collection')}>Collection</button>
          <button type="button" onClick={() => openProgress('builder')}>Deck Builder</button>
          <button type="button" onClick={() => update({ showRules: true })}>Rules</button>
          <button type="button" class="ghost" onClick={() => send({ type: 'leaveRoom' })}>Leave room</button>
        </div>
      </header>

      <div class="lobby-grid">
        <section class="panel seats">
          <h2>Players</h2>
          {(['p1', 'p2'] as const).map((seat) => {
            const p = room.players.find((x) => x.seat === seat);
            return (
              <div class={`seat ${p ? '' : 'empty'} ${seat === me ? 'me' : ''}`} key={seat}>
                {p ? (
                  <>
                    <span class={`dot ${p.connected ? 'on' : 'off'}`} title={p.connected ? 'Connected' : 'Disconnected'} aria-label={p.connected ? 'Connected' : 'Disconnected'} />
                    <span class="seat-name">{p.name}{seat === me ? ' (you)' : ''}</span>
                    <span class="seat-deck">{deckNameFor(p.deck)}</span>
                    <span class={`seat-ready ${p.ready || room.rematchRequested[seat] ? 'yes' : ''}`}>
                      {finished ? (room.rematchRequested[seat] ? '✓ Rematch' : '') : p.ready ? '✓ Ready' : 'Not ready'}
                    </span>
                    <span class="seat-wins" title="Games won in this room">{room.wins[seat]} {room.wins[seat] === 1 ? 'win' : 'wins'}</span>
                  </>
                ) : (
                  <span class="muted">Waiting for a friend to join… share the invite link.</span>
                )}
              </div>
            );
          })}
          <div class="ready-box">
            {finished && !oppP ? (
              <>
                <button type="button" class="primary big" onClick={() => send({ type: 'leaveRoom' })}>Back to Home</button>
                <p class="muted small">Your opponent left the room.</p>
              </>
            ) : finished && oppP ? (
              <>
                <button type="button" class="primary big" disabled={room.rematchRequested[me] || !meP?.deckValid} onClick={() => send({ type: 'rematch' })}>
                  {room.rematchRequested[me] ? 'Waiting for opponent…' : 'Start rematch'}
                </button>
                <p class="muted small">Changing your deck resets both rematch requests.</p>
              </>
            ) : (
              <button
                type="button"
                class={meP?.ready ? 'big' : 'primary big'}
                disabled={!meP?.deckValid}
                onClick={() => send({ type: 'ready', ready: !meP?.ready })}
                aria-pressed={!!meP?.ready}
              >
                {meP?.ready ? 'Not ready' : 'Ready!'}
              </button>
            )}
            {!meP?.deckValid && <p class="muted small">Pick a deck to get ready.</p>}
            {meP?.ready && !oppP && <p class="muted small">The game starts as soon as your friend joins and is ready.</p>}
            {meP?.ready && oppP && !oppP.ready && !finished && <p class="muted small">Waiting for {oppP.name} to get ready…</p>}
          </div>
        </section>

        <section class="panel decks">
          <h2>Choose a deck</h2>
          <div class="deck-list">
            {enabledDecks.map((d) => {
              const selected = meP?.deck === d.id;
              const expanded = open === d.id;
              return (
                <div class={`deck ${selected ? 'selected' : ''}`} key={d.id}>
                  <div class="deck-top">
                    <ManaSymbol sym={d.color} size={22} />
                    <span class="deck-name">{d.name}</span>
                    <span class="muted small">{COLOR_NAMES[d.color] ?? d.color} · 60 cards</span>
                  </div>
                  <p class="deck-desc">{d.blurb}</p>
                  <div class="row">
                    <button type="button" class={selected ? 'on' : 'primary'} onClick={() => pickStarter(d.id)} aria-pressed={selected}>
                      {selected ? '✓ Selected' : 'Use this deck'}
                    </button>
                    <button type="button" class="ghost" onClick={() => setOpen(expanded ? null : d.id)} aria-expanded={expanded}>
                      {expanded ? 'Hide cards' : 'Show cards'}
                    </button>
                  </div>
                  {expanded && <DeckList deck={d} />}
                </div>
              );
            })}
          </div>

          {savedDecks.length > 0 && (
            <div class="saved-decks-lobby">
              <h3>Your saved decks</h3>
              <div class="deck-list">
                {savedDecks.map((d) => (
                  <div class="saved-deck-row" key={d.id}>
                    <div>
                      <b>{d.name}</b>
                      <div class="muted small">{d.cards.length} cards · {deckSummary(d.cards).length} unique</div>
                    </div>
                    <button type="button" onClick={() => pickSaved(d.cards)}>Use this deck</button>
                  </div>
                ))}
              </div>
              <p class="muted small">Build or edit decks in the Deck Builder.</p>
            </div>
          )}

          <div class="custom-deck">
            <button type="button" class="ghost" onClick={() => setShowCustom(!showCustom)} aria-expanded={showCustom}>
              {showCustom ? 'Hide custom deck' : 'Paste a custom deck list (advanced)'}
            </button>
            {showCustom && (
              <div>
                <p class="muted small">One card per line, e.g. <code>4 Lightning Bolt</code>, <code>2 Serra Angel</code> or <code>24 Mountain</code>. Exactly 60 cards, at most 4 copies of a name (basic lands unlimited), at least one land.</p>
                <textarea rows={8} value={custom} onInput={(e) => setCustom((e.target as HTMLTextAreaElement).value)} aria-label="Custom deck list" placeholder={'4 Monastery Swiftspear\n4 Lightning Bolt\n4 Shock\n20 Mountain\n…'} />
                <div class="row">
                  <button type="button" onClick={submitCustom}>Use custom deck</button>
                  <span class="muted small">{parseDeckList(custom).cards.length} cards</span>
                </div>
              </div>
            )}
          </div>
        </section>

        <section class="panel lobby-chat">
          <h2>Chat</h2>
          <Chat s={s} />
        </section>
      </div>
    </div>
  );
}

function DeckList({ deck }: { deck: StarterDeck }) {
  const rows = deckSummary(deck.cards);
  let lastGroup = '';
  return (
    <div class="deck-cards">
      {rows.map((c) => {
        const header = c.group !== lastGroup ? c.group : null;
        lastGroup = c.group;
        return (
          <div key={c.id} class="deck-group-wrap">
            {header && <div class="deck-group-label">{header}</div>}
            <div class="deck-card-row">
              <span class="qty">{c.count}×</span>
              <MiniCard cardId={c.id} class="tiny-card" />
              <span class="dc-name">{c.name}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
