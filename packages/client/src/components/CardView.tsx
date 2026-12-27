// Card faces: official card images, mini images, card back, mana symbols and fallback frames for tokens.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type { CardDef } from '@magic-tcg/engine';
import {
  CARD_BACK_URL, assetUrl, cardFallbackImageUrl, cardImageUrl, cardProxyAvailable, cardProxyImageUrl, colorClass,
  getCatalogueEntry, getDef, manaSymbols, otherParts, pictureId, splitTypeLine, typeLineLabel,
} from '../cards';
import { keywordLabel } from '../keywords';
import { getState, update } from '../store';

const SYMBOL_TITLES: Record<string, string> = {
  W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless', X: 'X', S: 'Snow',
};

export function ManaSymbol({ sym, size = 16 }: { sym: string; size?: number }) {
  const s = sym.toUpperCase();
  if (s.includes('/')) {
    const [a = '', b = '', life] = s.split('/');
    const cls = (x: string) => `var(--mana-${/^[WUBRG]$/.test(x) ? x.toLowerCase() : 'n'})`;
    const text = b === 'P' ? `${SYMBOL_TITLES[a] ?? a} mana or 2 life` : life ? `${SYMBOL_TITLES[a] ?? a} or ${SYMBOL_TITLES[b] ?? b} mana or 2 life` : `${SYMBOL_TITLES[a] ?? `${a} generic`} or ${SYMBOL_TITLES[b] ?? b} mana`;
    return <span class="ms" style={{ width: size, height: size, fontSize: Math.max(7, size * 0.42), background: `linear-gradient(135deg, ${cls(a)} 50%, ${cls(b)} 50%)` }} title={text} aria-label={text}>{s}</span>;
  }
  const cls = ['ms', `ms-${s === 'C' || /^\d+$/.test(s) || s === 'X' || s === 'S' ? (s === 'C' ? 'c' : 'n') : s.toLowerCase()}`].join(' ');
  const title = /^\d+$/.test(s) ? `${s} generic mana` : s === 'X' ? 'X mana' : `${SYMBOL_TITLES[s] ?? s} mana`;
  return <span class={cls} style={{ width: size, height: size, fontSize: Math.max(9, size * 0.62) }} title={title} aria-label={title}>{s}</span>;
}

export function ManaCost({ cost, size = 15 }: { cost: string | null | undefined; size?: number }) {
  const symbols = manaSymbols(cost);
  if (symbols.length === 0) return null;
  return (
    <span class="mana-cost" aria-label={`Mana cost ${cost}`}>
      {symbols.map((s, i) => <ManaSymbol key={i} sym={s} size={size} />)}
    </span>
  );
}

/**
 * Image fallback chain: bundled local image (curated cards) -> Scryfall CDN -> same-origin server proxy -> CSS card face.
 * The proxy lets the game show every catalogue card even on networks where the CDN is blocked.
 */
export function cardImageErrorHandler(cardId: string | undefined) {
  return (e: Event) => {
    const img = e.currentTarget as HTMLImageElement;
    const stage = img.dataset.fallback ?? '';
    const fallback = cardFallbackImageUrl(cardId);
    if (stage !== 'remote' && stage !== 'proxy' && fallback && img.src !== fallback) {
      img.dataset.fallback = 'remote';
      img.src = fallback;
      return;
    }
    const proxy = cardProxyImageUrl(cardId);
    if (stage !== 'proxy' && proxy && img.src !== proxy && cardProxyAvailable(cardId)) {
      img.dataset.fallback = 'proxy';
      img.src = proxy;
      return;
    }
    img.style.visibility = 'hidden';
  };
}

function useInspect(cardId: string | undefined) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (timer.current) clearTimeout(timer.current);
  }, []);
  if (!cardId) return {};
  const cancelHover = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };
  const close = () => {
    cancelHover();
    if (!getState().inspect?.pinned) update({ inspect: null });
  };
  return {
    onMouseEnter: (e: MouseEvent) => {
      cancelHover();
      const el = e.currentTarget as HTMLElement;
      hoverTimer.current = setTimeout(() => update({ inspect: { cardId, ...(el.closest('.wide-board') ? { at: el } : {}) } }), 420);
    },
    onMouseLeave: close,
    onMouseDown: close,
    onTouchStart: () => {
      cancelHover();
      longPressed.current = false;
      timer.current = setTimeout(() => {
        longPressed.current = true;
        update({ inspect: { cardId, pinned: true } });
      }, 480);
    },
    onTouchEnd: (e: TouchEvent) => {
      if (timer.current) clearTimeout(timer.current);
      if (longPressed.current) e.preventDefault();
    },
    onTouchMove: () => {
      if (timer.current) clearTimeout(timer.current);
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      update({ inspect: { cardId, pinned: true } });
    },
  };
}

export interface CardDisplay {
  cardId: string;
  name: string;
  typeLine: string;
  manaCost: string | null;
  oracleText: string;
  power?: number | string;
  toughness?: number | string;
  colors: string[];
  isToken?: boolean;
  keywords?: string[];
}

export function displayFor(cardId: string, extraDefs?: Record<string, CardDef>): CardDisplay | null {
  const def = getDef(cardId, extraDefs);
  if (def) {
    return {
      cardId, name: def.name, typeLine: def.typeLine, manaCost: def.manaCost, oracleText: def.oracleText,
      ...(def.power !== undefined ? { power: def.power } : {}),
      ...(def.toughness !== undefined ? { toughness: def.toughness } : {}),
      colors: def.colors, isToken: def.isToken, keywords: def.keywords,
    };
  }
  const cat = getCatalogueEntry(cardId);
  if (!cat) return null;
  return {
    cardId, name: cat[1], typeLine: cat[6], manaCost: cat[7] || null, oracleText: cat[8],
    ...(cat[9] !== '' ? { power: cat[9] } : {}), ...(cat[10] !== '' ? { toughness: cat[10] } : {}),
    colors: colorsFromTypeLine(cat[6], cat[7]),
  };
}

function colorsFromTypeLine(_typeLine: string, _cost: string): string[] {
  // Catalogue rows do not store colour separately; fall back to a neutral frame for collector-only cards.
  return [];
}

/** CSS card face shown underneath the official image and used on its own for tokens (which have no card image). */
export function CardFaceFallback({ card, compact }: { card: CardDisplay; compact?: boolean }) {
  const { types, subtypes } = splitTypeLine(card.typeLine || '');
  const isCreature = card.power !== undefined && card.toughness !== undefined;
  return (
    <div class={`card-face ${colorClass(card.colors, card.typeLine)} ${compact ? 'compact' : ''} ${card.isToken ? 'is-token' : ''}`} aria-hidden="true">
      <div class="cf-head">
        <span class="cf-name">{card.name}</span>
        <ManaCost cost={card.manaCost} size={compact ? 12 : 14} />
      </div>
      <div class="cf-type">{types}{subtypes ? ` — ${subtypes}` : ''}</div>
      <div class="cf-art">
        {card.isToken ? <span class="cf-token-mark">TOKEN</span> : <span class="cf-sigil">{card.name.slice(0, 1)}</span>}
      </div>
      <div class="cf-text">
        <div class="cf-rules">{stripReminder(card.oracleText) || (card.isToken ? '' : '')}</div>
        {card.isToken && card.keywords?.length ? <div class="cf-keywords">{card.keywords.map((k) => keywordLabel(k)).join(', ')}</div> : null}
      </div>
      {isCreature && <div class="cf-pt"><span>{card.power}</span>/<span>{card.toughness}</span></div>}
    </div>
  );
}

function stripReminder(text: string): string {
  let out = text || '';
  for (let i = 0; i < 3; i++) out = out.replace(/\([^()]*\)/g, '');
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Name, cost and text of the other parts of a card: its back, its Adventure, its prepared spell. */
export function OtherParts({ def, extraDefs, textClass }: { def: CardDef | undefined; extraDefs?: Record<string, CardDef>; textClass: string }) {
  return (
    <>
      {otherParts(def, extraDefs).map((f) => (
        <div key={f.id}>
          <div><b>{f.name}</b> <ManaCost cost={f.castCost ?? f.manaCost} size={14} /></div>
          <div class="muted small">{f.typeLine}{f.power !== undefined ? ` · ${f.power}/${f.toughness}` : ''}</div>
          {f.oracleText && <div class={textClass}>{f.oracleText}</div>}
        </div>
      ))}
    </>
  );
}

export function FullCard({ cardId, extraDefs }: { cardId: string; extraDefs?: Record<string, CardDef> }) {
  const card = displayFor(cardId, extraDefs);
  if (!card) return <div class="card full unknown">Unknown card</div>;
  const picture = pictureId(cardId, extraDefs);
  const src = cardImageUrl(picture);
  const label = `${card.name} — ${card.typeLine}`;
  return (
    <div class={`card full ${colorClass(card.colors, card.typeLine)}`} aria-label={label} title={card.name}>
      {src ? (
        <>
          <CardFaceFallback card={card} />
          <img class="card-img-full" src={src} alt={`${card.name} card`} draggable={false} onError={cardImageErrorHandler(picture)} />
        </>
      ) : (
        <CardFaceFallback card={card} />
      )}
    </div>
  );
}

export function MiniCard(props: {
  cardId: string;
  extraDefs?: Record<string, CardDef>;
  onClick?: () => void;
  selected?: boolean;
  playable?: boolean;
  dim?: boolean;
  label?: string;
  children?: ComponentChildren;
  class?: string;
  disabledReason?: string;
  title?: string;
}) {
  const card = displayFor(props.cardId, props.extraDefs);
  const inspect = useInspect(props.cardId);
  if (!card) return <div class="card mini">?</div>;
  const picture = pictureId(props.cardId, props.extraDefs);
  const src = cardImageUrl(picture);
  const cls = ['card', 'mini', colorClass(card.colors, card.typeLine), props.selected ? 'selected' : '', props.playable ? 'playable' : '', props.dim ? 'dim' : '', props.onClick ? 'clickable' : '', props.class ?? ''].filter(Boolean).join(' ');
  const body = (
    <>
      <CardFaceFallback card={card} compact />
      {src && <img class="card-img" src={src} alt={card.name} loading="lazy" decoding="async" draggable={false} onError={cardImageErrorHandler(picture)} />}
      {props.label && <div class="mini-label">{props.label}</div>}
      {props.children}
    </>
  );
  const summary = props.disabledReason ? `${card.name}: ${props.disabledReason}` : `${card.name} — ${card.typeLine}`;
  const title = props.title ?? summary;
  if (props.onClick) {
    return (
      <button type="button" class={cls} onClick={props.onClick} aria-pressed={props.selected} title={title} aria-label={card.name} {...inspect}>
        {body}
      </button>
    );
  }
  return <div class={cls} title={title} {...inspect}>{body}</div>;
}

export function CardBack({ small }: { small?: boolean }) {
  return (
    <div class={`card back ${small ? 'tiny' : 'mini'}`} aria-hidden="true">
      <img src={assetUrl(CARD_BACK_URL)} alt="" loading="lazy" decoding="async" draggable={false} />
    </div>
  );
}

export function catalogueCardSubtitle(cardId: string): string {
  const cat = getCatalogueEntry(cardId);
  if (!cat) return '';
  return `${typeLineLabel(cat)}${cat[9] ? ` · ${cat[9]}/${cat[10]}` : ''}`;
}
