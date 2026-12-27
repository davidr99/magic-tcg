// Where each card goes on the wide board, and how large it is drawn there.
import type { CardDef, CardRef, PermanentView, PlayerSideView } from '@magic-tcg/engine';

export type Zone = 'left' | 'top' | 'bottom' | 'right';
export const ZONES: readonly Zone[] = ['left', 'top', 'bottom', 'right'];
export const ZONE_NAMES: Record<Zone, string> = { left: 'Left', top: 'Top', bottom: 'Bottom', right: 'Right' };

/** Top is the row nearest the middle of the table, for both players. */
export interface BoardLayout {
  /** The first rule that matches a card decides its zone. A rule names a card type or a way of waiting in exile. */
  rules: readonly { match: string; zone: Zone }[];
  /** Where a player's emblems, poison and similar things are listed. */
  extras: Zone;
}

export const DEFAULT_LAYOUT: BoardLayout = {
  rules: [
    { match: 'creature', zone: 'top' },
    { match: 'planeswalker', zone: 'right' },
    { match: 'land', zone: 'bottom' },
    { match: 'artifact', zone: 'left' },
    { match: 'enchantment', zone: 'left' },
    { match: 'suspended', zone: 'right' },
    { match: 'foretold', zone: 'right' },
    { match: 'plotted', zone: 'right' },
    { match: 'warped', zone: 'right' },
    { match: 'rebound', zone: 'right' },
  ],
  extras: 'right',
};

/** A permanent with what is attached to it, or a card waiting in exile. */
export interface BoardItem {
  id: string;
  perm?: PermanentView;
  attached: PermanentView[];
  waiting?: CardRef;
}

const COLORS = ['W', 'U', 'B', 'R', 'G'];
const colorOrder = (def: CardDef | undefined) => (!def?.colors.length ? COLORS.length + 1 : def.colors.length > 1 ? COLORS.length : COLORS.indexOf(def.colors[0]!));

/** Sorts one player's permanents and waiting cards into zones, each from left to right. `everyone` is every permanent in play. */
export function arrange(side: PlayerSideView, everyone: readonly PermanentView[], def: (cardId: string) => CardDef | undefined, layout: BoardLayout = DEFAULT_LAYOUT): Record<Zone, BoardItem[]> {
  const byId = new Map(everyone.map((p) => [p.id, p]));
  const attached = new Map<string, PermanentView[]>();
  const hosted = new Set<string>();
  for (const p of everyone) {
    let host = p;
    // Equipment on a creature may carry an Aura of its own; all of it stays with the creature.
    for (let i = 0; i < 20 && host.attachedTo && byId.has(host.attachedTo); i++) host = byId.get(host.attachedTo)!;
    if (host.id === p.id) continue;
    hosted.add(p.id);
    attached.set(host.id, [...(attached.get(host.id) ?? []), p]);
  }
  const out: Record<Zone, { item: BoardItem; order: (number | string)[] }[]> = { left: [], top: [], bottom: [], right: [] };
  const put = (item: BoardItem, kinds: readonly string[], card: CardDef | undefined, played: number) => {
    const found = layout.rules.findIndex((r) => kinds.includes(r.match));
    const zone = layout.rules[found]?.zone ?? 'top';
    out[zone].push({ item, order: [found < 0 ? layout.rules.length : found, card?.subtypes[0] ?? '~', colorOrder(card), card?.manaValue ?? 0, card?.name ?? '', played] });
  };
  side.battlefield.forEach((perm, i) => {
    if (hosted.has(perm.id)) return;
    const card = def(perm.cardId);
    put({ id: perm.id, perm, attached: attached.get(perm.id) ?? [] }, card?.cardTypes ?? [], card, i);
  });
  side.exile.forEach((ref, i) => {
    const how = side.aside?.[ref.instanceId]?.how;
    if (how) put({ id: ref.instanceId, attached: [], waiting: ref }, [how], def(ref.cardId), i);
  });
  const sorted = (zone: Zone) => out[zone].sort((a, b) => {
    for (let i = 0; i < a.order.length; i++) {
      if (a.order[i]! < b.order[i]!) return -1;
      if (a.order[i]! > b.order[i]!) return 1;
    }
    return 0;
  }).map((x) => x.item);
  return { left: sorted('left'), top: sorted('top'), bottom: sorted('bottom'), right: sorted('right') };
}

/** Sizes below are in card widths. A place is wide enough for a tapped card, so tapping moves nothing. */
export const PLACE_WIDTH = 1.12;
const CARD_HEIGHT = 88 / 63;
export const GAP = 5;
/** Below this many pixels a card is hard to recognise, so cards overlap instead. */
export const SMALLEST = 56;

/** How much of each attached card shows above the one in front of it. */
export const attachedStep = (count: number) => Math.min(0.24, 0.9 / Math.max(1, count));
export const placeHeight = (item: BoardItem) => CARD_HEIGHT + item.attached.length * attachedStep(item.attached.length);

export interface Fit { card: number; overlap: number }

/** The height of rows holding so many places each; a row is as tall as its tallest place. */
export function rowsHeight(heights: readonly number[], perRow: number, card: number): number {
  let total = -GAP;
  for (let i = 0; i < heights.length; i += perRow) total += Math.max(...heights.slice(i, i + perRow)) * card + GAP;
  return total;
}

/** The largest card width at which all places fit in the space, and by how much neighbours overlap if they must. */
export function fitCards(heights: readonly number[], width: number, height: number, largest: number): Fit {
  const n = heights.length;
  if (n === 0) return { card: largest, overlap: 0 };
  for (let card = Math.floor(largest); card >= SMALLEST; card--) {
    const perRow = Math.floor((width + GAP) / (card * PLACE_WIDTH + GAP));
    if (perRow > 0 && rowsHeight(heights, perRow, card) <= height) return { card, overlap: 0 };
  }
  const card = Math.max(8, Math.floor(Math.min(SMALLEST, height / Math.max(...heights), width / PLACE_WIDTH)));
  let perRow = n;
  while (perRow > 1 && rowsHeight(heights, perRow - 1, card) <= height) perRow--;
  const place = card * PLACE_WIDTH;
  return { card, overlap: perRow > 1 ? Math.max(0, Math.round((place + GAP - (width - place) / (perRow - 1)) * 100 + 5) / 100) : 0 };
}

export interface ZonePlan extends Fit { width: number; height: number; chips: number }

const EDGE = 10; // the padding and border of a zone, both sides together
const NAME = 18; // the strip with a zone's name
const CHIP = 27;
const between = 6;

/** Divides one player's side between its open zones. Closed zones are null and take no space. */
export function planField(items: Record<Zone, BoardItem[]>, open: ReadonlySet<Zone>, width: number, height: number, chips: number, chipZone: Zone, scale = 1): Record<Zone, ZonePlan | null> {
  const chipSpace = (z: Zone) => (z === chipZone ? Math.min(chips * CHIP, Math.floor(height * 0.4)) : 0);
  const guess = Math.max(SMALLEST, Math.min(92 * scale, height / 3));
  const column = (z: Zone) => {
    if (!open.has(z)) return 0;
    const perColumn = Math.max(1, Math.floor((height - NAME - EDGE - chipSpace(z) + GAP) / (guess * CARD_HEIGHT + GAP)));
    const columns = Math.min(3, Math.max(1, Math.ceil(items[z].length / perColumn)));
    return Math.round(Math.max(112, Math.min(width * 0.25, columns * (guess * PLACE_WIDTH + GAP) + EDGE)));
  };
  const left = column('left');
  const right = column('right');
  const center = width - (left ? left + between : 0) - (right ? right + between : 0);
  const both = open.has('top') && open.has('bottom');
  const top = both ? Math.round((height - between) * 0.57) : height;
  const plan = (z: Zone, w: number, h: number, largest: number): ZonePlan | null => {
    if (!open.has(z)) return null;
    const isCenter = z === 'top' || z === 'bottom';
    const across = w - EDGE - (isCenter ? NAME : 0);
    const down = h - EDGE - (isCenter ? 0 : NAME) - chipSpace(z);
    return { width: w, height: h, chips: chipSpace(z), ...fitCards(items[z].map(placeHeight), across, down, largest * scale) };
  };
  return {
    left: plan('left', left, height, 92),
    top: plan('top', center, top, 104),
    bottom: plan('bottom', center, both ? height - between - top : height, 84),
    right: plan('right', right, height, 92),
  };
}

export interface Box { left: number; top: number; width: number; height: number }

/** Where to put a window of the given size next to a card, or above it, without leaving the screen. */
export function beside(card: Box, width: number, height: number, screenWidth: number, screenHeight: number, above = false): { left: number; top: number } {
  const clamp = (x: number, max: number) => Math.max(8, Math.min(max - 8, x));
  if (above) return { left: clamp(card.left + card.width / 2 - width / 2, screenWidth - width), top: clamp(card.top - height - 10, screenHeight - height) };
  const right = card.left + card.width + 10;
  return { left: clamp(right + width > screenWidth - 8 ? card.left - width - 10 : right, screenWidth - width), top: clamp(card.top + card.height / 2 - height / 2, screenHeight - height) };
}
