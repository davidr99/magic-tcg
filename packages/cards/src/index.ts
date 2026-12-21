// @magic-tcg/cards — the complete Magic: The Gathering catalogue plus playable card definitions.
import { validateCardDef, type CardDef } from '@magic-tcg/engine';
import { CATALOGUE, CATALOGUE_SETS } from './catalogue.generated.js';
import {
  CATALOGUE_BY_ID, catalogueImageId, catalogueImageUrl, catalogueKindByIndex, catalogueKindLabel, catalogueKindLabel as kindLabel,
  localCardImagePath, REMOTE_IMAGE_BASE, RARITY_LABELS,
  type CatalogueEntry, type CatalogueKind, type CatalogueSet,
} from './catalogue.js';
import { ALL_CARDS, CARDS_BY_ID } from './cards-by-id.js';
import { CURATED_CARDS, CURATED_IDS, CURATED_IMAGE_INFO, LOCAL_IMAGE_IDS } from './curated.generated.js';
import { AUTO_CARDS } from './auto.generated.js';

export const SET_ID = 'magic-the-gathering';
export const SET_NAME = 'Magic: The Gathering Collection';

export const CATALOGUE_SETS_BY_ID: Record<string, CatalogueSet> = Object.fromEntries(CATALOGUE_SETS.map((s) => [s.id, s]));
export const CATALOGUE_BY_ID_MAP = CATALOGUE_BY_ID;
export const LOCAL_IMAGE_ID_SET = new Set(LOCAL_IMAGE_IDS);

export {
  CATALOGUE, CATALOGUE_SETS, CATALOGUE_BY_ID, CURATED_CARDS, AUTO_CARDS, ALL_CARDS, CARDS_BY_ID, CURATED_IDS,
  CURATED_IMAGE_INFO, LOCAL_IMAGE_IDS, catalogueImageId, catalogueImageUrl, catalogueKindByIndex, catalogueKindLabel, kindLabel,
  localCardImagePath, REMOTE_IMAGE_BASE, RARITY_LABELS,
};
export type { CatalogueEntry, CatalogueKind, CatalogueSet };

export * from './progression.js';
export { STARTER_DECKS, getStarterDeck } from './decks.js';
export type { StarterDeck } from './decks.js';
export { chooseBotAction, COMPUTER_NAME } from './bot.js';
export { parseDeckList, normalizeCardName, describeImportProblems } from './deck-import.js';
export type { DeckImportResult, DeckImportProblem } from './deck-import.js';
export type { BotDifficulty, BotRng } from './bot.js';

import { STARTER_DECKS } from './decks.js';

export function getCard(id: string): CardDef | undefined {
  return CARDS_BY_ID[id];
}

export function getCatalogueCard(id: string): CatalogueEntry | undefined {
  return CATALOGUE_BY_ID[id];
}

export function catalogueSetName(entry: CatalogueEntry): string {
  return CATALOGUE_SETS[entry[2]]?.name ?? 'Unknown set';
}

/** Run the engine validator over every playable definition (used by tests and tooling). */
export function validatePlayableCards(): string[] {
  const errs: string[] = [];
  const ids = new Set<string>();
  for (const d of ALL_CARDS) {
    if (ids.has(d.id)) errs.push(`duplicate card id "${d.id}"`);
    ids.add(d.id);
    for (const e of validateCardDef(d)) errs.push(e);
  }
  return errs;
}

/** Basic land ids by colour, for deck helpers. */
export const BASIC_LAND_IDS: Record<string, string> = {
  W: CURATED_IDS['Plains'] ?? '',
  U: CURATED_IDS['Island'] ?? '',
  B: CURATED_IDS['Swamp'] ?? '',
  R: CURATED_IDS['Mountain'] ?? '',
  G: CURATED_IDS['Forest'] ?? '',
  C: CURATED_IDS['Wastes'] ?? '',
};

/** Sanity helper: all starter decks are 60 legal playable cards. */
export function starterDecksValid(): boolean {
  return STARTER_DECKS.every((d) => d.cards.length === 60 && d.cards.every((id) => !!CARDS_BY_ID[id]));
}
