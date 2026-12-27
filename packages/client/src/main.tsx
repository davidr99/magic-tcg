import { render, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import './styles.css';
import { CURATED_IDS } from '@magic-tcg/cards';
import { catalogueSetName, getCatalogueEntry, getDef, rarityLabel } from './cards';
import { connect, getState, update, useAppState, type AppState } from './store';
import { FullCard, ManaCost, OtherParts } from './components/CardView';
import { Game } from './components/Game';
import { Home } from './components/Home';
import { Lobby } from './components/Lobby';
import { Progression } from './components/Progression';
import { beside } from './layout';
import { Rules } from './components/Rules';

function Toasts({ s }: { s: AppState }) {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {s.toasts.map((t) => <div key={t.id} class={`toast ${t.kind}`}>{t.text}</div>)}
    </div>
  );
}

/** The large card shown while the pointer rests on a small one: next to it on the wide board, otherwise in the corner. */
function FloatingCard({ at, children }: { at?: HTMLElement; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !at) return;
    const place = beside(at.getBoundingClientRect(), el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight, !!at.closest('.fan'));
    el.style.left = `${place.left}px`;
    el.style.top = `${place.top}px`;
  }, [at]);
  return <div class={`inspector floating ${at ? 'beside-card' : ''}`} aria-hidden="true" ref={ref}>{children}</div>;
}

function Inspector({ s }: { s: AppState }) {
  const ins = s.inspect;
  useEffect(() => {
    if (!ins?.pinned) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') update({ inspect: null }); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ins?.pinned]);
  if (!ins || !ins.cardId) return null;
  const defs = s.game?.view.defs;
  const def = getDef(ins.cardId, defs);
  const cat = def ? undefined : getCatalogueEntry(ins.cardId);
  if (!def && !cat) return null;
  const owned = s.profile.collection[def?.faceOf ?? ins.cardId] ?? 0;
  const body = (
    <div class="inspector-inner">
      <FullCard cardId={ins.cardId} extraDefs={defs} />
      <div class="inspector-extra">
        {def ? (
          <>
            <div><b>{def.name}</b> <ManaCost cost={def.manaCost} size={16} /></div>
            <div>{def.typeLine}</div>
            {def.oracleText && <div class="inspector-rules">{def.oracleText}</div>}
            {def.power !== undefined && <div><b>{def.power}</b> / {def.toughness}</div>}
            <OtherParts def={def} extraDefs={defs} textClass="inspector-rules" />
            {!def.isToken && !ins.at && <div>Owned: <b>{owned}</b></div>}
            {def.isToken ? <div class="muted">Token creature</div> : !ins.at && <div class="good">Playable in decks</div>}
          </>
        ) : cat ? (
          <>
            <div><b>{cat[1]}</b> <ManaCost cost={cat[7]} size={16} /></div>
            <div>{cat[6]}</div>
            {cat[8] && <div class="inspector-rules">{cat[8]}</div>}
            {cat[9] !== '' && <div><b>{cat[9]}</b> / {cat[10]}</div>}
            <div>{rarityLabel(cat)} · {catalogueSetName(cat)}</div>
            <div>Owned: <b>{owned}</b></div>
            <div class={cat[5] ? 'good' : 'muted'}>{cat[5] ? 'Playable in decks' : 'Collector card — effect not playable yet'}</div>
          </>
        ) : null}
      </div>
    </div>
  );
  if (ins.pinned) {
    return (
      <div class="modal-backdrop inspector-modal" onClick={() => update({ inspect: null })} role="dialog" aria-modal="true" aria-label={`${def?.name ?? cat?.[1] ?? 'Card'} card`}>
        <div class="inspector pinned" onClick={(e) => e.stopPropagation()}>
          {body}
          <button type="button" class="primary" onClick={() => update({ inspect: null })} autoFocus>Close</button>
        </div>
      </div>
    );
  }
  return <FloatingCard key={ins.cardId} at={ins.at}>{body}</FloatingCard>;
}

function ConnectionBanner({ s }: { s: AppState }) {
  if (s.native || s.localGame) return null;
  if (s.fatal) {
    return <div class="conn-banner fatal" role="alert">{s.fatal} <button type="button" onClick={() => location.reload()}>Reload</button></div>;
  }
  if (s.conn === 'open') return null;
  return (
    <div class="conn-banner" role="alert">
      {s.everConnected ? 'Connection lost — reconnecting…' : 'Connecting to the server…'}
      <span class="spinner small" aria-hidden="true" />
    </div>
  );
}

function App() {
  const s = useAppState();
  let screen;
  if (!s.room) screen = <Home s={s} />;
  else if (s.game && s.meta && (s.room.status === 'playing' || (s.ended && !s.summaryDismissed))) screen = <Game s={s} />;
  else if (s.room.status === 'playing') screen = <div class="loading"><span class="spinner" aria-hidden="true" /> Shuffling libraries…</div>;
  else screen = <Lobby s={s} />;
  return (
    <>
      <ConnectionBanner s={s} />
      {screen}
      <Toasts s={s} />
      <Inspector s={s} />
      {s.progressTab && <Progression s={s} />}
      {s.showRules && <Rules />}
    </>
  );
}

connect();
render(<App />, document.getElementById('app')!);

if (import.meta.env.PROD && !getState().native && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* HTTP LAN origins are not secure contexts; online play still works */ });
  });
}

// Referenced so the curated ids stay in the initial chunk for the home showcase.
void CURATED_IDS;
