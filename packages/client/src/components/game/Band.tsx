// The band between the players: the stack, the turn tracker and the priority compass.
import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import type { CardDef, PlayerId, PlayerView } from '@magic-tcg/engine';
import { update } from '../../store';
import { PHASE_WIDTHS, TURN_STEPS, stepIndex, turnText, type Compass, type Tip } from '../../turn';
import { ManaCost, MiniCard } from '../CardView';
import { targetName } from './names';

/** The stack with its top card first, and what that one does. */
export function StackView({ v, me, names, defs }: { v: PlayerView; me: PlayerId; names: Record<PlayerId, string>; defs: Record<string, CardDef> }) {
  const items = [...v.stack].reverse();
  const top = items[0];
  if (!top) return <div class="stack-empty">Stack is empty</div>;
  const opp: PlayerId = me === 'p1' ? 'p2' : 'p1';
  const who = (id: PlayerId) => (id === me ? 'You' : names[id]);
  const targets = top.targets.map((t) => targetName(v, me, opp, names, t)).join(', ');
  return (
    <div class="stack-view" aria-label={`The stack: ${items.length}`}>
      <div class="stack-cards">
        {items.slice(0, 5).map((x) => (
          <div key={x.id} data-end={`stack:${x.id}`} class="stack-place" title={`${who(x.controller)}: ${x.name}`}>
            <MiniCard cardId={x.cardId} extraDefs={defs} onClick={() => update({ inspect: { cardId: x.cardId, pinned: true } })} />
          </div>
        ))}
      </div>
      <div class="stack-text">
        <b title={top.name}>{top.name}</b>
        <span>{who(top.controller)}{targets && <> → <em>{targets}</em></>}</span>
        {items.length > 1 && <span class="muted">{items.length - 1} more below</span>}
      </div>
    </div>
  );
}

/** The turn in words, how far it is, and what this step is for or what to do now. */
function TurnTracker({ v, me, opponent, tip }: { v: PlayerView; me: PlayerId; opponent: string; tip: Tip }) {
  const now = stepIndex(v);
  const [turn, whose, step] = turnText(v, me, opponent);
  return (
    <div class={`tracker ${v.activePlayer === me ? '' : 'opps'}`}>
      <div class="turn-line" title={`${turn}${whose}${step}`}><span>{turn}</span><span class="turn-whose">{whose}</span><span>{step}{v.day && <span class="day-note"> ({v.day})</span>}</span></div>
      <div class="meter" aria-hidden="true">
        {PHASE_WIDTHS.map((width, phase) => (
          <div key={phase} style={{ flex: width }}>
            {TURN_STEPS.map((x, i) => x.phase === phase && <span key={x.key} class={i < now ? 'done' : i === now ? 'now' : ''} title={x.name} />)}
          </div>
        ))}
      </div>
      <div class={`tip ${tip.go ? 'go' : ''}`} role="status" title={tip.text}>{tip.cost && <><ManaCost cost={tip.cost} size={16} /> </>}{tip.text}</div>
    </div>
  );
}

function CompassButton({ compass, busy, onPress }: { compass: Compass; busy: boolean; onPress: (does: NonNullable<Compass['does']>) => void }) {
  const pressed = useRef('');
  const off = !compass.does || busy;
  return (
    // Not "disabled" while waiting: that would take the keyboard focus away each time.
    <button type="button" class={`compass ${compass.toward}`} aria-disabled={off}
      onKeyDown={(e) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); }}
      onClick={(e) => {
        if (off) return;
        // The second half of a double-click must not end the next phase too.
        if (e.detail > 1 && pressed.current !== compass.label) return;
        pressed.current = compass.label;
        onPress(compass.does!);
      }}>
      <span class="compass-text"><strong>{compass.label}</strong>{compass.detail && <small>{compass.detail}</small>}</span>
      <span class="dial" aria-hidden="true">
        <svg viewBox="0 0 66 66"><path d="M33 57 L22 27 L33 33 L44 27Z" fill="#e8b44a" /><path d="M33 12 L27 26 L33 29 L39 26Z" fill="#6b59a8" /></svg>
      </span>
    </button>
  );
}

export function Band({ v, me, opponent, tip, compass, busy, unread, stack, extra, confirmConcede, layoutOpen, onPress, onLog, onLayout, onConcede }: {
  v: PlayerView; me: PlayerId; opponent: string; tip: Tip; compass: Compass; busy: boolean; unread: number; confirmConcede: boolean; layoutOpen: boolean;
  stack: ComponentChildren;
  /** Smaller buttons next to the compass, such as Clear and Cancel. */
  extra: ComponentChildren;
  onPress: (does: NonNullable<Compass['does']>) => void; onLog: () => void; onLayout: () => void; onConcede: () => void;
}) {
  return (
    <section class="band">
      <div class="band-left">
        <div class="band-items">{stack}</div>
        <div class="band-tools">
          <button type="button" onClick={onLog} title="Log and chat">Log{unread > 0 && <span class="unread" title={`${unread} unread`}>{unread}</span>}</button>
          <button type="button" class="layout-btn" aria-expanded={layoutOpen} onClick={onLayout} title="Layout settings" aria-label="Layout settings">
            <svg viewBox="0 0 20 16" aria-hidden="true"><path d="M1 1h4v14H1zM7 1h6v8H7zM7 11h6v4H7zM15 1h4v14h-4z" /></svg>
          </button>
          {v.phase !== 'ended' && <button type="button" class={confirmConcede ? 'danger' : 'ghost'} onClick={onConcede} title={confirmConcede ? 'Click again to give up this game' : 'Give up this game'}>{confirmConcede ? 'Sure?' : 'Concede'}</button>}
        </div>
      </div>
      <TurnTracker v={v} me={me} opponent={opponent} tip={tip} />
      <div class="band-right"><div class="band-extra">{extra}</div><CompassButton compass={compass} busy={busy} onPress={onPress} /></div>
    </section>
  );
}
