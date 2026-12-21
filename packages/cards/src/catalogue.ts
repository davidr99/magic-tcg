// Types and helpers for the complete Magic: The Gathering card catalogue (Scryfall oracle cards).
import { CATALOGUE } from './catalogue.generated.js';

export type CatalogueKind = 'creature' | 'spells' | 'artifacts' | 'land' | 'planeswalker' | 'other';

export const KIND_LABEL: Record<CatalogueKind, string> = {
  creature: 'Creatures',
  spells: 'Instants & Sorceries',
  artifacts: 'Artifacts & Enchantments',
  land: 'Lands',
  planeswalker: 'Planeswalkers',
  other: 'Other',
};

/**
 * Compact catalogue row:
 * [id, name, setIndex, rarityIndex, kindIndex, playable, typeLine, manaCost, oracleText, power, toughness, imageId]
 * imageId overrides the Scryfall UUID used in the image path for multi-face cards ("" = none).
 * rarityIndex: 0 Common, 1 Uncommon, 2 Rare, 3 Mythic.
 */
export type CatalogueEntry = [
  string, string, number, number, number, 0 | 1, string, string, string, string, string, string,
];

export interface CatalogueSet {
  id: string;
  name: string;
  code: string;
  series: string;
  releaseDate: string;
}

export const RARITY_LABELS = ['Common', 'Uncommon', 'Rare', 'Mythic'] as const;
export const RARITY_BUCKETS = ['common', 'uncommon', 'rare', 'ultra'] as const;
export type RarityBucket = (typeof RARITY_BUCKETS)[number];

export const REMOTE_IMAGE_BASE = 'https://cards.scryfall.io/normal/front';

export function catalogueImageId(entry: CatalogueEntry): string {
  if (entry[11] === 'none') return '';
  return entry[11] || entry[0];
}

export function catalogueImageUrl(entry: CatalogueEntry, size: 'small' | 'normal' | 'large' = 'normal'): string {
  const id = catalogueImageId(entry);
  if (!id) return '';
  const sizePath = size === 'normal' ? 'normal' : size;
  return `https://cards.scryfall.io/${sizePath}/front/${id[0]}/${id[1]}/${id}.jpg`;
}

/** Local bundled image path for curated cards. */
export function localCardImagePath(cardId: string): string {
  return `mtg/cards/${cardId}.jpg`;
}

export const CATALOGUE_BY_ID: Record<string, CatalogueEntry> = Object.fromEntries(CATALOGUE.map((e) => [e[0], e]));

export function catalogueKindLabel(kind: CatalogueKind): string {
  return KIND_LABEL[kind];
}

export function catalogueKindByIndex(idx: number): CatalogueKind {
  return (['creature', 'spells', 'artifacts', 'land', 'planeswalker', 'other'] as const)[idx] ?? 'other';
}
