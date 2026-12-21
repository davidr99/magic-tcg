// Pure progression rules: prize money, booster packs, single-card prices and
// collection-aware deck building. No DOM or storage APIs live here.
import { validateDeck, DECK_SIZE, MAX_COPIES, type CardDef } from '@magic-tcg/engine';
import { CATALOGUE, CATALOGUE_SETS } from './catalogue.generated.js';
import { CATALOGUE_BY_ID, catalogueKindByIndex, type CatalogueEntry } from './catalogue.js';
import { AUTO_CARDS } from './auto.generated.js';
import { CURATED_CARDS, CURATED_IDS, STARTER_DECKS } from './curated.generated.js';
import { CARDS_BY_ID } from './cards-by-id.js';

export { CATALOGUE_BY_ID };

export const CATALOGUE_SET_COUNT = CATALOGUE_SETS.length;
export const TOTAL_CATALOGUE_CARDS = CATALOGUE.length;
export const TOTAL_PLAYABLE_CARDS = CATALOGUE.filter((e) => e[5] === 1).length;

export const STARTING_MONEY = 300;
export const WIN_REWARD = 150;
export const LOSS_REWARD = 40;
export const MAX_DECK_SIZE = DECK_SIZE;
export const MAX_NAMED_COPIES = MAX_COPIES;

export type RarityBucket = 'common' | 'uncommon' | 'rare' | 'ultra';

export function rarityBucket(rarityIndex: number): RarityBucket {
  return rarityIndex === 3 ? 'ultra' : rarityIndex === 2 ? 'rare' : rarityIndex === 1 ? 'uncommon' : 'common';
}

export function entryRarityBucket(entry: CatalogueEntry): RarityBucket {
  return rarityBucket(entry[3]);
}

export const SINGLE_PRICES: Record<RarityBucket, number> = { common: 25, uncommon: 45, rare: 90, ultra: 220 };

export function singlePrice(entry: CatalogueEntry): number {
  return SINGLE_PRICES[rarityBucket(entry[3])];
}

export function entryIsBasicLand(entry: CatalogueEntry): boolean {
  const def = CARDS_BY_ID[entry[0]];
  if (def) return def.cardTypes.includes('land') && def.supertypes.includes('basic');
  return entry[4] === 3 && /Basic Land/i.test(entry[6]);
}

export function isPlayableCardId(cardId: string): boolean {
  return !!CARDS_BY_ID[cardId];
}

/** Validate a deck against the verified playable card set (used for starter/custom decks). */
export function validatePlayableDeck(cards: string[]): { ok: boolean; errors: string[] } {
  return validateDeck(cards, CARDS_BY_ID);
}

/** A starter deck is enabled only while every card in it is still playable. */
export function isStarterDeckEnabled(deck: { cards: string[] }): boolean {
  return validatePlayableDeck(deck.cards).ok;
}

/** Saved decks are kept only when every card is still in the verified playable set. */
export function isPlayableDeckCard(cardId: string): boolean {
  return !!CARDS_BY_ID[cardId];
}

export function isPlayableSavedDeck(deck: { cards: string[]; name?: string }): boolean {
  return deck.cards.length > 0 && deck.cards.every((id) => !!CARDS_BY_ID[id]);
}

// ---------------------------------------------------------------------------
// Booster packs
// ---------------------------------------------------------------------------

let pools: Record<RarityBucket, CatalogueEntry[]> | null = null;
let spellPool: CatalogueEntry[] | null = null;
let landPool: CatalogueEntry[] | null = null;

function poolsFor(): Record<RarityBucket, CatalogueEntry[]> {
  if (!pools) {
    pools = { common: [], uncommon: [], rare: [], ultra: [] };
    for (const e of CATALOGUE) if (e[5] === 1) pools[rarityBucket(e[3])].push(e);
  }
  return pools;
}

export interface PackDef {
  id: 'arcane' | 'planeswalker' | 'spellbook';
  name: string;
  price: number;
  cards: number;
  blurb: string;
  accent: string;
}

export const PACKS: PackDef[] = [
  {
    id: 'arcane', name: 'Arcane Booster', price: 150, cards: 4, accent: '#f0a23a',
    blurb: '4 playable cards from across the Magic catalogue. Mostly Common and Uncommon with a shot at something Rare or Mythic.',
  },
  {
    id: 'planeswalker', name: 'Planeswalker Booster', price: 300, cards: 5, accent: '#a678ff',
    blurb: '5 playable cards with much better odds. The final card is guaranteed Rare or better, with a strong chance of a Mythic.',
  },
  {
    id: 'spellbook', name: 'Spellbook Pack', price: 200, cards: 4, accent: '#3f8cff',
    blurb: '3 noncreature spells (instants, sorceries, auras) plus 1 land to power up your deck.',
  },
];

export function getPack(id: string): PackDef | undefined {
  return PACKS.find((p) => p.id === id);
}

const ARCANE_WEIGHTS: [RarityBucket, number][] = [['common', 58], ['uncommon', 28], ['rare', 10], ['ultra', 4]];
const PLANESWALKER_WEIGHTS: [RarityBucket, number][] = [['common', 20], ['uncommon', 34], ['rare', 30], ['ultra', 16]];

function pickFrom(list: CatalogueEntry[], rng: () => number): CatalogueEntry {
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))]!;
}
function pickWeighted(pool: Record<RarityBucket, CatalogueEntry[]>, weights: [RarityBucket, number][], rng: () => number): CatalogueEntry {
  const total = weights.reduce((s, [, w]) => s + w, 0);
  let roll = rng() * total;
  for (const [bucket, w] of weights) {
    roll -= w;
    if (roll < 0) return pickFrom(pool[bucket], rng);
  }
  return pickFrom(pool[weights[weights.length - 1]![0]], rng);
}

/** Roll the contents of a booster pack. `rng` can be injected for deterministic tests. */
export function rollPack(packId: string, rng: () => number = Math.random): CatalogueEntry[] {
  const pack = getPack(packId);
  if (!pack) throw new Error(`Unknown pack ${packId}`);
  const byBucket = poolsFor();
  const picked: CatalogueEntry[] = [];
  const used = new Set<string>();
  const addUnique = (choose: () => CatalogueEntry, attempts = 20) => {
    let card = choose();
    for (let i = 0; i < attempts && used.has(card[0]); i++) card = choose();
    used.add(card[0]);
    picked.push(card);
  };
  if (pack.id === 'spellbook') {
    if (!spellPool) {
      spellPool = CATALOGUE.filter((e) => e[5] === 1 && (catalogueKindByIndex(e[4]) === 'spells'));
      if (spellPool.length < 3) {
        spellPool = CATALOGUE.filter((e) => e[5] === 1 && catalogueKindByIndex(e[4]) !== 'land' && catalogueKindByIndex(e[4]) !== 'creature');
      }
    }
    if (!landPool) landPool = CATALOGUE.filter((e) => e[5] === 1 && catalogueKindByIndex(e[4]) === 'land');
    for (let i = 0; i < 3; i++) addUnique(() => pickFrom(spellPool!, rng));
    addUnique(() => pickFrom(landPool!, rng));
    return picked;
  }
  const weights = pack.id === 'planeswalker' ? PLANESWALKER_WEIGHTS : ARCANE_WEIGHTS;
  const normalCount = pack.id === 'planeswalker' ? pack.cards - 1 : pack.cards;
  for (let i = 0; i < normalCount; i++) addUnique(() => pickWeighted(byBucket, weights, rng));
  if (pack.id === 'planeswalker') addUnique(() => pickWeighted(byBucket, [['rare', 70], ['ultra', 30]], rng));
  const order: RarityBucket[] = ['common', 'uncommon', 'rare', 'ultra'];
  return picked.sort((a, b) => order.indexOf(rarityBucket(a[3])) - order.indexOf(rarityBucket(b[3])));
}

// ---------------------------------------------------------------------------
// Collection
// ---------------------------------------------------------------------------

/** The cards a new player starts with: one complete starter deck plus a basic-land station. */
export function starterCollection(): Record<string, number> {
  const deck = STARTER_DECKS.find((d) => d.id === 'ember-legion' && isStarterDeckEnabled(d))
    ?? STARTER_DECKS.find((d) => isStarterDeckEnabled(d)) ?? STARTER_DECKS[0]!;
  const out: Record<string, number> = {};
  for (const id of deck.cards) out[id] = (out[id] ?? 0) + 1;
  // Every player gets a free land station (24 of each basic land) so any colour combination can be built.
  for (const name of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
    const id = CURATED_IDS[name];
    if (id) out[id] = Math.max(24, out[id] ?? 0);
  }
  return out;
}

export function collectionCardCount(collection: Record<string, number>): number {
  return Object.values(collection).reduce((s, n) => s + n, 0);
}

export function uniqueOwnedCount(collection: Record<string, number>): number {
  return Object.values(collection).filter((n) => n > 0).length;
}

// ---------------------------------------------------------------------------
// Collection-aware deck building
// ---------------------------------------------------------------------------

/** Returns null if the card can be added to the deck, otherwise a player-facing reason. */
export function canAddToDeck(collection: Record<string, number>, deckCards: string[], cardId: string): string | null {
  const entry = CATALOGUE_BY_ID[cardId];
  if (!entry) return 'Unknown card';
  if (entry[5] !== 1) return 'Collector card — its effect is not playable yet';
  if (deckCards.length >= MAX_DECK_SIZE) return `Deck is full (${MAX_DECK_SIZE} cards)`;
  const owned = collection[cardId] ?? 0;
  const inDeck = deckCards.filter((id) => id === cardId).length;
  if (inDeck >= owned) return owned === 0 ? 'You do not own this card yet' : 'You do not own another copy of this card';
  if (!entryIsBasicLand(entry)) {
    const name = entry[1];
    const named = deckCards.filter((id) => CATALOGUE_BY_ID[id]?.[1] === name).length;
    if (named >= MAX_NAMED_COPIES) return `At most ${MAX_NAMED_COPIES} copies of a card by name`;
  }
  return null;
}

export interface DeckValidation {
  ok: boolean;
  errors: string[];
}

/** Validate a custom deck against the player's collection (60 cards, 4-by-name limit, owned copies, at least one land). */
export function validateCollectionDeck(collection: Record<string, number>, cards: string[]): DeckValidation {
  const errors: string[] = [];
  if (cards.length !== MAX_DECK_SIZE) errors.push(`Deck must have exactly ${MAX_DECK_SIZE} cards (has ${cards.length})`);
  const byId = new Map<string, number>();
  const byName = new Map<string, number>();
  let basicLands = 0;
  let lands = 0;
  for (const id of cards) {
    const entry = CATALOGUE_BY_ID[id];
    if (!entry) { errors.push(`Unknown card "${id}"`); continue; }
    if (entry[5] !== 1) errors.push(`"${entry[1]}" is a collector card and is not playable yet`);
    byId.set(id, (byId.get(id) ?? 0) + 1);
    if (entry[4] === 3) lands++;
    if (entryIsBasicLand(entry)) basicLands++;
    else byName.set(entry[1], (byName.get(entry[1]) ?? 0) + 1);
  }
  for (const [id, n] of byId) {
    const owned = collection[id] ?? 0;
    if (n > owned) errors.push(`You only own ${owned} cop${owned === 1 ? 'y' : 'ies'} of "${CATALOGUE_BY_ID[id]?.[1] ?? id}" (deck has ${n})`);
  }
  for (const [name, n] of byName) if (n > MAX_NAMED_COPIES) errors.push(`Too many copies of "${name}" (${n} > ${MAX_NAMED_COPIES})`);
  if (lands === 0) errors.push('Deck needs at least one land');
  void basicLands;
  return { ok: errors.length === 0, errors };
}

export { CURATED_CARDS, AUTO_CARDS };
export type { CardDef };
