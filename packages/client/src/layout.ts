// Where each card goes on the wide board, which cards share a pile, and how large all of it is drawn.
import { CREATURE_TYPES, isManaAbility, type CardDef, type CardRef, type PermanentView, type PlayerSideView } from '@magic-tcg/engine';

export type Zone = 'left' | 'top' | 'bottom' | 'right';
export const ZONES: readonly Zone[] = ['left', 'top', 'bottom', 'right'];
export const ZONE_NAMES: Record<Zone, string> = { left: 'Left', top: 'Top', bottom: 'Bottom', right: 'Right' };

export interface Rule { match: string; zone: Zone }
/** By the order of the rules, first subtype, colour, mana value, name, and what was there first. */
export type Sort = 'type' | 'subtype' | 'color' | 'value' | 'name' | 'played';
/** Matches artifacts that make mana, besides creatures and lands. */
export const MANA_ROCK = 'mana rock';

/** Top is the row nearest the middle of the table, for both players. */
export interface BoardLayout {
  /** The first rule that matches a card decides its zone. A rule names a card type, a subtype, MANA_ROCK or a way of waiting in exile. */
  rules: readonly Rule[];
  /** What cards in a zone are sorted by, the most important first. */
  sorts: readonly Sort[];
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
  sorts: ['type', 'subtype', 'color', 'value', 'name', 'played'],
  extras: 'right',
};

/** Does a rule for this type or subtype apply to a permanent? */
export function fits(match: string, def: CardDef | undefined): boolean {
  if (!def) return false;
  if (match === MANA_ROCK) return def.cardTypes.includes('artifact') && !def.cardTypes.includes('creature') && !def.cardTypes.includes('land') && (!!def.mana || !!def.activated?.some(isManaAbility));
  if (def.cardTypes.some((t) => t === match)) return true;
  const want = match.toLowerCase();
  return def.subtypes.some((x) => x.toLowerCase() === want) || (def.keywords.includes('changeling') && CREATURE_TYPES.some((x) => x.toLowerCase() === want));
}

/** One place on the board: a permanent with what is attached to it, a pile, or a card waiting in exile. */
export interface BoardItem {
  id: string;
  /** Every permanent here, without what is attached. More than one, or none while all of them were sent to attack, makes it a pile. */
  cards: PermanentView[];
  attached: PermanentView[];
  /** Cards in exile that go with these permanents, such as what a Banisher Priest exiled. */
  held?: CardRef[];
  waiting?: CardRef;
  /** While attackers are picked: beside a pile is a place for those of its cards that will attack. */
  part?: 'pile' | 'sent';
}

/** What the player is doing, as far as it takes cards out of their piles. */
export interface InUse {
  /** Attacking, blocking, a target, or the source of something on the stack: shown on their own. */
  out: ReadonlySet<string>;
  /** The attackers picked so far, while they are being picked. */
  attackers?: ReadonlySet<string>;
  /** What a permanent can be used for now; cards that differ in it do not share a pile. */
  offers?: (id: string) => string;
}
const IDLE: InUse = { out: new Set() };

/** Equal for permanents that are the same in every way that matters. Whatever the view may add later counts as a difference. */
export function sameKey(p: PermanentView, creature: boolean): string {
  const { id, tapped, enteredTurn, attachments, summoningSick, canAttack, canBlock, ...rest } = p;
  if (attachments.length || p.faceDown || p.holds?.length) return `only ${id}`;
  const waits = creature && summoningSick && !p.keywords.includes('haste');
  const plain = (x: unknown): unknown => (Array.isArray(x) ? [...x].sort() : x && typeof x === 'object' ? Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)) : x);
  return JSON.stringify([waits, ...Object.entries(rest).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, plain(x)])]);
}

const COLORS = ['W', 'U', 'B', 'R', 'G'];
const colorOrder = (def: CardDef | undefined) => (!def?.colors.length ? COLORS.length + 1 : def.colors.length > 1 ? COLORS.length : COLORS.indexOf(def.colors[0]!));

/** Sorts one player's permanents and waiting cards into zones, each from left to right, with equal cards in piles. `everyone` is every permanent in play. */
export function arrange(side: PlayerSideView, everyone: readonly PermanentView[], def: (cardId: string) => CardDef | undefined, layout: BoardLayout = DEFAULT_LAYOUT, use: InUse = IDLE): Record<Zone, BoardItem[]> {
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
  /** One permanent with everything that stays with it. */
  const alone = (perm: PermanentView): BoardItem => {
    const on = attached.get(perm.id) ?? [];
    const held = [perm, ...on].flatMap((p) => p.holds ?? []);
    return { id: perm.id, cards: [perm], attached: on, ...(held.length ? { held } : {}) };
  };
  const out: Record<Zone, { item: BoardItem; order: (number | string)[] }[]> = { left: [], top: [], bottom: [], right: [] };
  /** `at`: when it came, compared with the others. `aside`: how a card in exile waits. */
  const put = (item: BoardItem, card: CardDef | undefined, at: number[], aside?: string) => {
    const found = layout.rules.findIndex((r) => (aside ? r.match === aside : fits(r.match, card)));
    const by: Record<Sort, number | string> = { type: found < 0 ? layout.rules.length : found, subtype: card?.subtypes[0] ?? '~', color: colorOrder(card), value: card?.manaValue ?? 0, name: card?.name ?? '', played: at[0]! };
    out[layout.rules[found]?.zone ?? 'top'].push({ item, order: [...layout.sorts.map((x) => by[x]), ...at] });
  };
  const groups = new Map<string, { perm: PermanentView; i: number }[]>();
  side.battlefield.forEach((perm, i) => {
    if (hosted.has(perm.id)) return;
    const key = attached.has(perm.id) ? `only ${perm.id}` : sameKey(perm, !!def(perm.cardId)?.cardTypes.includes('creature'));
    groups.set(key, [...(groups.get(key) ?? []), { perm, i }]);
  });
  for (const [key, group] of groups) {
    const card = def(group[0]!.perm.cardId);
    // Cards that left the pile stay next to it, and it keeps its place whichever of its cards is used.
    const place = (item: BoardItem, order: number, i = 0) => put(item, card, [group[0]!.i, order, i]);
    for (const { perm, i } of group) if (use.out.has(perm.id)) place(alone(perm), 99, i);
    const rest = group.map((x) => x.perm).filter((p) => !use.out.has(p.id));
    const tapped = rest.filter((p) => p.tapped);
    const ready = new Map<string, PermanentView[]>();
    for (const p of rest) if (!p.tapped) {
      const can = `${p.canAttack} ${p.canBlock} ${use.offers?.(p.id) ?? ''}`;
      ready.set(can, [...(ready.get(can) ?? []), p]);
    }
    const piles = ready.size ? [...ready.values()] : tapped.length ? [[]] : [];
    piles.forEach((pile, n) => {
      const all = n === 0 ? [...pile, ...tapped] : pile;
      const id = `${key} ${n}`;
      if (use.attackers && pile.length > 1 && pile[0]!.canAttack) {
        place({ id, cards: all.filter((p) => !use.attackers!.has(p.id)), attached: [], part: 'pile' }, 2 * n);
        place({ id: `${id} sent`, cards: pile.filter((p) => use.attackers!.has(p.id)), attached: [], part: 'sent' }, 2 * n + 1);
      } else if (all.length === 1) place(alone(all[0]!), 2 * n);
      else place({ id, cards: all, attached: [], part: 'pile' }, 2 * n);
    });
  }
  side.exile.forEach((ref, i) => {
    const how = side.aside?.[ref.instanceId]?.how;
    // They count as newer than everything in play.
    if (how) put({ id: ref.instanceId, cards: [], attached: [], waiting: ref }, def(ref.cardId), [side.battlefield.length + i], how);
  });
  const sorted = (zone: Zone) => out[zone].sort((a, b) => {
    for (let i = 0; i < Math.min(a.order.length, b.order.length); i++) {
      if (a.order[i]! < b.order[i]!) return -1;
      if (a.order[i]! > b.order[i]!) return 1;
    }
    return 0;
  }).map((x) => x.item);
  return { left: sorted('left'), top: sorted('top'), bottom: sorted('bottom'), right: sorted('right') };
}

/** Sizes below are in card widths. A place is wide enough for a tapped card, so tapping moves nothing. */
export const PLACE_WIDTH = 1.12;
/** A pile has room for its tapped cards, which stick out sideways from behind the others. */
export const PILE_WIDTH = 1.42;
const CARD_HEIGHT = 88 / 63;
export const GAP = 5;
/** Below this many pixels a card is hard to recognise, so cards overlap instead. */
export const SMALLEST = 56;

/** No more held cards than this are drawn; a number stands for the rest. */
export const HELD_SHOWN = 3;
/** How many cards show above the front one. */
export const tucksOf = (item: BoardItem): number => item.attached.length + Math.min(HELD_SHOWN, item.held?.length ?? 0);
/** How much of each of them shows above the one in front of it. */
export const attachedStep = (count: number) => Math.min(0.24, 0.9 / Math.max(1, count));
export interface Size { w: number; h: number }
export const placeSize = (item: BoardItem): Size => ({ w: item.part === 'pile' ? PILE_WIDTH : PLACE_WIDTH, h: CARD_HEIGHT + tucksOf(item) * attachedStep(tucksOf(item)) });

export interface Fit {
  /** The width of a card in pixels. */
  card: number;
  /** How much of each place shows before the next one covers it; 1 when nothing overlaps. */
  show: number;
  /** How many places go in each row. */
  rows: number[];
}

/** Fills rows from left to right. */
export function rowsOf(sizes: readonly Size[], width: number, card: number, show = 1): number[] {
  const rows: number[] = [];
  let at = 0;
  for (const { w } of sizes) {
    if (!rows.length || at + w * card > width) { rows.push(0); at = 0; }
    rows[rows.length - 1]!++;
    at += (w * card + GAP) * show;
  }
  return rows;
}

/** A row is as tall as its tallest place. */
export function rowsHeight(sizes: readonly Size[], rows: readonly number[], card: number): number {
  let total = -GAP;
  let from = 0;
  for (const n of rows) {
    total += Math.max(...sizes.slice(from, from + n).map((x) => x.h)) * card + GAP;
    from += n;
  }
  return total;
}

/** The largest card width at which all places fit in the space, and how far neighbours cover each other if they must. */
export function fitCards(sizes: readonly Size[], width: number, height: number, largest: number): Fit {
  if (sizes.length === 0) return { card: largest, show: 1, rows: [] };
  const widest = Math.max(...sizes.map((x) => x.w));
  const attempt = (card: number, show: number): Fit | null => {
    const rows = rowsOf(sizes, width, card, show);
    return widest * card <= width && rowsHeight(sizes, rows, card) <= height ? { card, show, rows } : null;
  };
  for (let card = Math.floor(largest); card >= SMALLEST; card--) {
    const fit = attempt(card, 1);
    if (fit) return fit;
  }
  const card = Math.max(8, Math.floor(Math.min(SMALLEST, height / Math.max(...sizes.map((x) => x.h)), width / widest)));
  // On top of each other they fit in one row; from there, show as much of each as possible.
  let best: Fit = attempt(card, 1) ?? { card, show: 0, rows: [sizes.length] };
  for (let low = 0, high = 1, i = 0; i < 12 && best.show < 1; i++) {
    const show = (low + high) / 2;
    const fit = attempt(card, show);
    if (fit) { best = fit; low = show; } else high = show;
  }
  return best;
}

export interface ZonePlan extends Fit { width: number; height: number; chips: number }

const EDGE = 10; // the padding and border of a zone, both sides together
const NAME = 18; // the strip with a zone's name
const CHIP = 27;
const between = 6;

/** Divides one player's side between its open zones. Closed zones are null and take no space. */
export function planField(items: Record<Zone, BoardItem[]>, open: ReadonlySet<Zone>, width: number, height: number, chips: number, layout: BoardLayout = DEFAULT_LAYOUT, scale = 1): Record<Zone, ZonePlan | null> {
  const chipZone = layout.extras;
  const isCenter = (z: Zone) => z === 'top' || z === 'bottom';
  // One below the other in a column, side by side in the center.
  const chipLines = isCenter(chipZone) ? Math.ceil(chips / Math.max(1, Math.floor(width / 320))) : chips;
  const chipSpace = (z: Zone, h = height) => (z === chipZone ? Math.min(chipLines * CHIP, Math.floor(h * 0.4)) : 0);
  const guess = Math.max(SMALLEST, Math.min(92 * scale, height / 3));
  const column = (z: Zone) => {
    if (!open.has(z)) return 0;
    const perColumn = Math.max(1, Math.floor((height - NAME - EDGE - chipSpace(z) + GAP) / (guess * CARD_HEIGHT + GAP)));
    const columns = Math.min(3, Math.max(1, Math.ceil(items[z].length / perColumn)));
    const widest = Math.max(PLACE_WIDTH, ...items[z].map((x) => placeSize(x).w));
    return Math.round(Math.max(112, Math.min(width * 0.25, columns * (guess * widest + GAP) + EDGE)));
  };
  let left = column('left');
  let right = column('right');
  if (!open.has('top') && !open.has('bottom') && left + right > 0) {
    // Nothing between them: they share the whole width.
    const all = width - (left && right ? between : 0);
    left = Math.round((all * left) / (left + right));
    right = right && all - left;
  }
  const center = width - (left ? left + between : 0) - (right ? right + between : 0);
  const both = open.has('top') && open.has('bottom');
  // The row with the creatures is the larger one.
  const main = layout.rules.find((r) => r.match === 'creature')?.zone === 'bottom' ? 'bottom' : 'top';
  const top = both ? Math.round((height - between) * (main === 'top' ? 0.57 : 0.43)) : height;
  const plan = (z: Zone, w: number, h: number, largest: number): ZonePlan | null => {
    if (!open.has(z)) return null;
    const chipsHigh = chipSpace(z, h);
    // A pixel to spare: browsers round widths when they decide what still fits in a row.
    const across = w - EDGE - (isCenter(z) ? NAME : 0) - 1;
    const down = h - EDGE - (isCenter(z) ? 0 : NAME) - chipsHigh;
    return { width: w, height: h, chips: chipsHigh, ...fitCards(items[z].map(placeSize), across, down, largest * scale) };
  };
  return {
    left: plan('left', left, height, 92),
    top: plan('top', center, top, main === 'top' ? 104 : 84),
    bottom: plan('bottom', center, both ? height - between - top : height, main === 'top' ? 84 : 104),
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
