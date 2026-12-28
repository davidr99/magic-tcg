// The board on wide screens: zones that open when used, life in the corners and the hand as a fan.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { CardDef, CardRef, PermanentView, PlayerId, PlayerSideView } from '@magic-tcg/engine';
import { getDef } from '../../cards';
import { GAP, HELD_SHOWN, ZONES, ZONE_NAMES, arrange, attachedStep, beside, placeSize, planField, tucksOf, type BoardItem, type BoardLayout, type InUse, type Zone } from '../../layout';
import type { LayoutSettings } from '../../layout-settings';
import { update } from '../../store';
import { CardBack, MiniCard } from '../CardView';
import { extrasOf } from './extras';
import { AutoPay } from './AutoPay';
import { orbsOf } from './mana';
import { asideLabel } from './names';

type Defs = Record<string, CardDef>;
/** Draws a permanent, or the one of several equal ones that a click on them would use. */
type RenderPermanent = (cards: PermanentView[]) => ComponentChildren;

/** The size of an element, kept up to date. */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize((cur) => (cur.width === el.clientWidth && cur.height === el.clientHeight ? cur : { width: el.clientWidth, height: el.clientHeight }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Is there room for the wide board? Phones and small windows keep the stacked one. */
export function useWide(): boolean {
  // Lower than this and the cards get too small to recognise. With a mouse, narrower windows work too.
  const query = '(min-width: 760px) and (min-height: 600px) and (hover: hover), (min-width: 941px) and (min-height: 600px)';
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useLayoutEffect(() => {
    const m = matchMedia(query);
    const change = () => setWide(m.matches);
    change();
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, []);
  return wide;
}

/** While something is open: Escape, or a click on an empty spot of the wide board, closes it. */
export function useDismiss(active: boolean, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current(); };
    const onClick = (e: MouseEvent) => {
      const el = e.target as Element;
      if (el.closest('.wide-board') && !el.closest('.action-pop, button, select, label, [role="button"], .card')) close.current();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('click', onClick); };
  }, [active]);
}

/** Cards glide to where they are now, such as out of a pile or back into it. */
function useGlide(field: { current: HTMLElement | null }, width: number, height: number): void {
  const last = useRef({ width: 0, height: 0, at: new Map<string, { x: number; y: number }>(), places: new Map<HTMLElement, { x: number; y: number }>() });
  useLayoutEffect(() => {
    const at = new Map<string, { x: number; y: number }>();
    const places = new Map<HTMLElement, { x: number; y: number }>();
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const before = last.current;
    // After a change of the window's size everything is simply elsewhere.
    const moves = !calm && before.at.size > 0 && before.width === width && before.height === height;
    for (const el of field.current?.querySelectorAll<HTMLElement>('.place[data-ids]') ?? []) {
      const zone = el.offsetParent as HTMLElement | null;
      const now = { x: el.offsetLeft + (zone?.offsetLeft ?? 0), y: el.offsetTop + (zone?.offsetTop ?? 0) };
      const cards = el.dataset.ids!.split(' ').filter(Boolean);
      for (const id of cards) at.set(id, now);
      places.set(el, now);
      if (!moves) continue;
      const from = before.places.get(el) ?? cards.map((id) => before.at.get(id)).find((x) => !!x);
      if (from && (Math.abs(from.x - now.x) > 2 || Math.abs(from.y - now.y) > 2)) el.animate([{ translate: `${from.x - now.x}px ${from.y - now.y}px` }, { translate: '0 0' }], { duration: 220, easing: 'ease-out' });
      else if (!from && cards.length) el.animate([{ opacity: 0, scale: 0.75 }, { opacity: 1, scale: 1 }], { duration: 200 });
    }
    last.current = { width, height, at, places };
  });
}

/** One player's half: Left, Top, Bottom and Right. */
function Field({ side, mine, layout, turn, everyone, defs, use, onAll, renderPermanent, renderWaiting }: {
  side: PlayerSideView; mine: boolean; layout: BoardLayout; turn: number; everyone: PermanentView[]; defs: Defs; use: InUse; onAll: (cards: PermanentView[]) => void;
  renderPermanent: RenderPermanent; renderWaiting: (card: CardRef, side: PlayerSideView) => ComponentChildren;
}) {
  const [ref, { width, height }] = useSize<HTMLElement>();
  const items = arrange(side, everyone, (id) => getDef(id, defs), layout, mine ? use : { out: use.out });
  useGlide(ref, width, height);
  const extras = extrasOf(side);
  // An emptied zone closes when the next turn starts, so nothing moves while someone is clicking.
  const open = useRef<{ turn: number; layout: BoardLayout; zones: Set<Zone> }>({ turn, layout, zones: new Set() });
  if (open.current.turn !== turn || open.current.layout !== layout) open.current = { turn, layout, zones: new Set() };
  for (const z of ZONES) if (items[z].length || (z === layout.extras && extras.length)) open.current.zones.add(z);
  const plan = planField(items, open.current.zones, width, height, extras.length, layout, Math.max(1, window.innerHeight / 990));

  const inside = (item: BoardItem) => {
    if (item.waiting) return <div class="front">{renderWaiting(item.waiting, side)}</div>;
    const ready = item.cards.filter((p) => !p.tapped);
    const tapped = item.cards.filter((p) => p.tapped);
    const front = ready.length ? ready : tapped;
    if (item.part === 'sent' && !front.length) return <div class="front empty-place">Attackers</div>;
    if (!front.length) return <div class="front empty-place" />;
    const sendAll = mine && use.attackers && item.part === 'pile' && ready.length > 1 && ready[0]!.canAttack;
    return (
      <>
        <div class={`front ${ready.length > 1 ? 'deep' : ''} ${ready.length > 2 ? 'deeper' : ''}`}>
          {renderPermanent(front)}
          {sendAll ? <button type="button" class="send-all" onClick={() => onAll(ready)}>All {ready.length}</button>
            : front.length > 1 && <span class={`pile-count ${item.part === 'sent' ? 'sent' : ''}`}>×{front.length}</span>}
        </div>
        {ready.length > 0 && tapped.length > 0 && <div class="front behind">{renderPermanent(tapped)}</div>}
        {ready.length > 0 && tapped.length > 0 && <span class="pile-count turned" title={`${tapped.length} tapped`}>⟳ {tapped.length}</span>}
      </>
    );
  };
  const place = (item: BoardItem, show: number, lastOfRow: boolean) => {
    const n = tucksOf(item);
    const held = item.held ?? [];
    const shown = held.slice(0, HELD_SHOWN);
    const more = held.slice(HELD_SHOWN);
    const up = (i: number) => ({ bottom: `calc(var(--cw) * ${attachedStep(n) * (n - i)})` });
    const nameOf = (cardId: string) => getDef(cardId, defs)?.name ?? 'a card';
    const holder = (id: string) => nameOf([...item.cards, ...item.attached].find((p) => p.holds?.some((c) => c.instanceId === id))?.cardId ?? '');
    const { w, h } = placeSize(item);
    return (
      <div key={item.id} data-ids={item.waiting ? item.id : item.cards.map((p) => p.id).join(' ')} class={`place ${n ? 'hosting' : ''} ${item.part ?? ''}`}
        style={{ width: `calc(var(--cw) * ${w})`, height: `calc(var(--cw) * ${h})`, marginRight: show < 1 && !lastOfRow ? `calc((var(--cw) * ${w} + ${GAP}px) * ${show - 1})` : undefined }}>
        {shown.map((c, i) => (
          <div key={c.instanceId} class="tucked held" style={up(i)} data-held={[c, ...(i ? [] : more)].map((x) => x.instanceId).join(' ')}>
            <MiniCard cardId={c.cardId} extraDefs={defs} title={`${nameOf(c.cardId)}: in exile, held by ${holder(c.instanceId)}`} onClick={() => update({ inspect: { cardId: c.cardId, pinned: true } })} />
            {i === 0 && more.length > 0 && <span class="held-more" title={`Also held in exile: ${more.map((x) => nameOf(x.cardId)).join(', ')}`}>+{more.length}</span>}
          </div>
        ))}
        {item.attached.map((p, i) => <div key={p.id} class="tucked" style={up(shown.length + i)}>{renderPermanent([p])}</div>)}
        {inside(item)}
      </div>
    );
  };
  const zone = (z: Zone) => {
    const p = plan[z];
    if (!p || width === 0) return null;
    return (
      <div key={z} class={`zone zone-${z}`} role="group" aria-label={`${mine ? 'Your' : "Opponent's"} ${ZONE_NAMES[z].toLowerCase()} zone`} style={{ width: `${p.width}px`, height: `${p.height}px`, '--cw': `${p.card}px` }}>
        <span class="zone-name" aria-hidden="true">{ZONE_NAMES[z]}</span>
        <div class="zone-cards">{p.rows.flatMap((n, row) => {
          const from = p.rows.slice(0, row).reduce((a, b) => a + b, 0);
          return [...(row ? [<i key={`row ${row}`} class="next-row" />] : []), ...items[z].slice(from, from + n).map((x, i) => place(x, p.show, i === n - 1))];
        })}</div>
        {p.chips > 0 && <div class="zone-extras" style={{ height: `${p.chips}px` }}>{extras.map((x) => <span key={x.key} class="extra-chip" title={x.title}>{x.text}{x.value !== undefined && <> <b class={x.low ? 'low' : undefined}>{x.value}</b></>}</span>)}</div>}
      </div>
    );
  };
  const center = mine ? [zone('top'), zone('bottom')] : [zone('bottom'), zone('top')];
  return (
    <section class={`half ${mine ? 'mine' : 'theirs'}`} ref={ref} aria-label={mine ? 'Your battlefield' : "Opponent's battlefield"}>
      {zone('left')}
      {(plan.top || plan.bottom) && <div class="half-center">{center}</div>}
      {zone('right')}
    </section>
  );
}

/** Life in the corner, with the unspent mana along its curve. */
function LifeCorner({ side, player, name, mine, active, targetable, hint, onClick }: { side: PlayerSideView; player: PlayerId; name: string; hint: string; mine: boolean; active: boolean; targetable: boolean; onClick: () => void }) {
  const orbs = orbsOf(side);
  const step = Math.min(15, 75 / Math.max(1, orbs.length - 1));
  const label = <small class="corner-name">{active && <span class="turn-dot" aria-label="Active player">●</span>} {name}</small>;
  return (
    <div data-end={player} class={`corner ${mine ? 'mine' : 'theirs'} ${active ? 'active' : ''} ${targetable ? 'targetable' : ''}`} onClick={targetable ? onClick : undefined} role={targetable ? 'button' : undefined} tabIndex={targetable ? 0 : undefined}
      onKeyDown={targetable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined} title={targetable ? `${hint} ${name}` : `${name}: ${side.life} life`}>
      <div class="corner-text">{!mine && label}<b class={side.life <= 5 ? 'low' : ''} aria-label={`${side.life} life`}>{side.life}</b>{mine && label}</div>
      <div aria-live="polite">
        {orbs.map((o, i) => {
          const a = ((80 - i * step) * Math.PI) / 180;
          const x = Math.cos(a) * 100;
          const y = Math.sin(a) * 100;
          return <span key={o.key} class="orb-spot" style={{ left: `${mine ? x : 100 - x}%`, top: `${mine ? 100 - y : y}%` }}><span class={o.cls} role="img" title={o.text} aria-label={o.text}>{o.amount}</span></span>;
        })}
      </div>
    </div>
  );
}

function Heaps({ side, player, mine, defs, onPile }: { side: PlayerSideView; player: PlayerId; mine: boolean; defs: Defs; onPile: (zone: 'graveyard' | 'exile') => void }) {
  const whose = mine ? 'your' : "opponent's";
  const top = side.top;
  const heaps = [
    <div class="heap" key="library" title={`${side.libraryCount} cards in ${whose} library`}>
      <div class="heap-card library">
        {top ? <MiniCard cardId={top.cardId} extraDefs={defs} onClick={() => update({ inspect: { cardId: top.cardId, pinned: true } })} /> : <CardBack />}
        <b>{side.libraryCount}</b>
      </div>
      <span>Library</span>
    </div>,
    <button type="button" class="heap" key="graveyard" data-end={`graveyard:${player}`} title={`Browse ${whose} graveyard`} onClick={() => onPile('graveyard')}><div class="heap-card tombstone"><b>{side.graveyard.length}</b></div><span>Graveyard</span></button>,
    <button type="button" class="heap" key="exile" data-end={`exile:${player}`} title={`Browse ${whose} exile`} onClick={() => onPile('exile')}><div class="heap-card exiled"><b>{side.exile.length}</b></div><span>Exile</span></button>,
  ];
  return <div class="heaps">{mine ? heaps.reverse() : heaps}</div>;
}

export interface FanCard { id: string; node: ComponentChildren; fromPile?: boolean }

/** Your hand, spread along the bottom edge. The card under the pointer rises. */
function Fan({ cards }: { cards: FanCard[] }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const card = Math.round(Math.max(76, Math.min(height * 0.87, 150)));
  const n = cards.length;
  const step = n > 1 ? Math.min(card * 0.84, (width - 24 - card) / (n - 1)) : 0;
  const middle = (n - 1) / 2;
  const bend = Math.min(3, 18 / Math.max(1, n));
  return (
    <div class="fan" ref={ref} aria-label={`Your hand: ${n} cards`} style={{ '--cw': `${card}px` }}>
      {n === 0 && <span class="muted">Your hand is empty.</span>}
      {cards.map((c, i) => (
        <div key={c.id} data-card={c.id} class={`fan-card ${c.fromPile ? 'from-pile' : ''}`} style={{ marginLeft: i ? `${step - card}px` : 0, '--turn': `${((i - middle) * bend).toFixed(2)}deg`, '--drop': `${((i - middle) ** 2 * bend * 0.4).toFixed(1)}px` }}>{c.node}</div>
      ))}
    </div>
  );
}

function OpponentHand({ side, defs, away }: { side: PlayerSideView; defs: Defs; away: string | null }) {
  const known = side.hand ?? [];
  const hidden = Math.max(0, side.handCount - known.length);
  return (
    <div class="their-hand" title={`${side.handCount} cards in hand`} aria-label={`Opponent's hand: ${side.handCount} cards`}>
      {known.map((c) => <MiniCard key={c.instanceId} cardId={c.cardId} extraDefs={defs} onClick={() => update({ inspect: { cardId: c.cardId, pinned: true } })} />)}
      {Array.from({ length: Math.min(hidden, 12) }, (_, i) => <CardBack key={i} />)}
      {hidden > 12 && <span class="muted">+{hidden - 12}</span>}
      {away && <span class="away-note">{away}</span>}
    </div>
  );
}

export function WideBoard({ mine, theirs, me, opp, layout, names, turn, active, away, targets, targetHint, defs, hand, autoPay, use, onAll, onPlayer, onPile, renderPermanent, renderWaiting, children, arrows }: {
  mine: PlayerSideView; theirs: PlayerSideView; me: PlayerId; opp: PlayerId; layout: LayoutSettings; names: Record<PlayerId, string>; turn: number; active: PlayerId | null; away: string | null;
  /** Players that can be clicked, and what that does: "Target", "Attack". */
  targets: ReadonlySet<string>; targetHint: string; defs: Defs; hand: FanCard[]; autoPay: boolean; use: InUse; onAll: (cards: PermanentView[]) => void; onPlayer: (p: PlayerId) => void; onPile: (player: PlayerId, zone: 'graveyard' | 'exile') => void;
  renderPermanent: RenderPermanent; renderWaiting: (card: CardRef, side: PlayerSideView) => ComponentChildren;
  /** The band between the players, and whatever floats over the board. */
  children: ComponentChildren;
  arrows: ComponentChildren;
}) {
  const everyone = [...mine.battlefield, ...theirs.battlefield];
  const field = { turn, everyone, defs, use, onAll, renderPermanent, renderWaiting };
  return (
    <div class="board wide-board">
      <section class="edge theirs">
        <Heaps side={theirs} player={opp} mine={false} defs={defs} onPile={(z) => onPile(opp, z)} />
        <OpponentHand side={theirs} defs={defs} away={away} />
        <LifeCorner side={theirs} player={opp} hint={targetHint} name={names[opp]} mine={false} active={active === opp} targetable={targets.has(opp)} onClick={() => onPlayer(opp)} />
      </section>
      <Field side={theirs} mine={false} layout={layout.theirs ?? layout.mine} {...field} />
      {children}
      <Field side={mine} mine layout={layout.mine} {...field} />
      <section class="edge mine">
        <LifeCorner side={mine} player={me} hint={targetHint} name={names[me]} mine active={active === me} targetable={targets.has(me)} onClick={() => onPlayer(me)} />
        <AutoPay on={autoPay} />
        <Fan cards={hand} />
        <Heaps side={mine} player={me} mine defs={defs} onPile={(z) => onPile(me, z)} />
      </section>
      {/* Last, so that everything is in its place when they are drawn. */}
      {arrows}
    </div>
  );
}

/** A card in exile that can be used later. */
export function WaitingCard({ card, side, defs, selected, playable, onClick }: { card: CardRef; side: PlayerSideView; defs: Defs; selected: boolean; playable: boolean; onClick: () => void }) {
  return (
    <div class="waiting" data-card={card.instanceId}>
      <MiniCard cardId={card.cardId} extraDefs={defs} label={asideLabel(side, card.instanceId)} selected={selected} playable={playable} onClick={onClick} />
    </div>
  );
}

/** A menu that opens next to the card it belongs to, or above it for a card in hand. */
export function CardMenu({ cardId, children }: { cardId: string; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  // Runs after every update: the menu grows and shrinks as choices are made.
  useLayoutEffect(() => {
    const menu = ref.current;
    const card = document.querySelector(`[data-card="${CSS.escape(cardId)}"], [data-perm="${CSS.escape(cardId)}"]`);
    if (!menu || !card) return;
    const r = card.getBoundingClientRect();
    const fan = card.closest('.fan');
    // A card in hand rises when picked; its menu stays clear of that.
    const top = fan ? fan.getBoundingClientRect().top - r.height * 0.3 : r.top;
    const at = beside({ left: r.left, top, width: r.width, height: r.height }, menu.offsetWidth, menu.offsetHeight, window.innerWidth, window.innerHeight, !!fan);
    menu.style.left = `${at.left}px`;
    menu.style.top = `${at.top}px`;
  });
  return <div class="action-pop beside-card" role="dialog" aria-label="Card actions" ref={ref}>{children}</div>;
}
