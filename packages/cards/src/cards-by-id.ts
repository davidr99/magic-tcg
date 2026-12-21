// Playable card map (curated + auto-converted), kept in its own module to avoid import cycles.
import type { CardDef } from '@magic-tcg/engine';
import { CURATED_CARDS } from './curated.generated.js';
import { AUTO_CARDS } from './auto.generated.js';

export const ALL_CARDS: CardDef[] = [...CURATED_CARDS, ...AUTO_CARDS];
export const CARDS_BY_ID: Record<string, CardDef> = Object.fromEntries(ALL_CARDS.map((c) => [c.id, c]));
