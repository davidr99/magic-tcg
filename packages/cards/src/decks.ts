// Legal 60-card starter decks that are always available as rental decks.
import { STARTER_DECKS as GENERATED_DECKS } from './curated.generated.js';

export interface StarterDeck {
  id: string;
  name: string;
  blurb: string;
  accent: string;
  /** Mono-colour identity: W, U, B, R or G. */
  color: string;
  cards: string[];
}

export const STARTER_DECKS: StarterDeck[] = GENERATED_DECKS;

export function getStarterDeck(id: string): StarterDeck | undefined {
  return STARTER_DECKS.find((d) => d.id === id);
}
