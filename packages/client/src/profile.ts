// Persistent "Planeswalker Card" save: money, record, card collection and saved decks.
// Stored in localStorage so progress survives reloads and browser restarts.
import {
  CATALOGUE_BY_ID, PACKS, STARTING_MONEY, STARTER_DECKS, WIN_REWARD, LOSS_REWARD,
  getPack, isPlayableSavedDeck, isStarterDeckEnabled, rollPack, singlePrice, starterCollection, type CatalogueEntry,
} from '@magic-tcg/cards';

export const PROFILE_KEY = 'mtg.profile.v1';
export const PROFILE_VERSION = 1;
export const MAX_SAVED_DECKS = 12;
export const MAX_SEEN_MATCHES = 5000;

export interface SavedDeck {
  id: string;
  name: string;
  cards: string[];
  updatedAt: number;
}

export interface TrainerProfile {
  version: number;
  name: string;
  money: number;
  wins: number;
  losses: number;
  streak: number;
  bestStreak: number;
  packsOpened: number;
  cardsBought: number;
  collection: Record<string, number>;
  decks: SavedDeck[];
  activeDeckId: string | null;
  seenMatches: string[];
  createdAt: number;
  lastSavedAt: number;
  unsaved?: true;
}

export interface PackPull {
  entry: CatalogueEntry;
  ownedBefore: number;
  ownedAfter: number;
}

export interface PackOpenResult {
  ok: boolean;
  reason?: string;
  packId: string;
  price: number;
  pulls: PackPull[];
  profile: TrainerProfile;
}

export interface SingleBuyResult {
  ok: boolean;
  reason?: string;
  entry?: CatalogueEntry;
  price: number;
  profile: TrainerProfile;
}

export interface MatchReward {
  profile: TrainerProfile;
  reward: number;
  duplicate: boolean;
}

function freshProfile(): TrainerProfile {
  const now = Date.now();
  const starter = STARTER_DECKS.find((d) => d.id === 'ember-legion' && isStarterDeckEnabled(d))
    ?? STARTER_DECKS.find((d) => isStarterDeckEnabled(d))
    ?? STARTER_DECKS[0]!;
  const deck: SavedDeck = {
    id: `starter-${starter.id}`,
    name: starter.name,
    cards: [...starter.cards],
    updatedAt: now,
  };
  return {
    version: PROFILE_VERSION,
    name: '',
    money: STARTING_MONEY,
    wins: 0,
    losses: 0,
    streak: 0,
    bestStreak: 0,
    packsOpened: 0,
    cardsBought: 0,
    collection: starterCollection(),
    decks: [deck],
    activeDeckId: deck.id,
    seenMatches: [],
    createdAt: now,
    lastSavedAt: 0,
  };
}

function isNonNegInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0;
}

/** Load the saved profile, repairing missing fields and dropping unknown card ids. */
export function loadProfile(): TrainerProfile {
  const base = freshProfile();
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return base;
    const p = JSON.parse(raw) as Partial<TrainerProfile> | null;
    if (!p || p.version !== PROFILE_VERSION || typeof p !== 'object') return base;
    const collection: Record<string, number> = {};
    if (p.collection && typeof p.collection === 'object') {
      for (const [id, n] of Object.entries(p.collection)) if (CATALOGUE_BY_ID[id] && isNonNegInt(n) && n > 0) collection[id] = n;
    }
    const decks: SavedDeck[] = Array.isArray(p.decks)
      ? p.decks.filter((d) => !!d && typeof d.id === 'string' && typeof d.name === 'string'
          && Array.isArray(d.cards) && d.cards.length > 0 && isPlayableSavedDeck(d))
        .slice(0, MAX_SAVED_DECKS)
        .map((d) => ({ id: d.id, name: d.name, cards: d.cards, updatedAt: typeof d.updatedAt === 'number' ? d.updatedAt : Date.now() }))
      : base.decks;
    const activeDeckId = p.activeDeckId && decks.some((d) => d.id === p.activeDeckId) ? p.activeDeckId : decks[0]?.id ?? null;
    return {
      version: PROFILE_VERSION,
      name: typeof p.name === 'string' ? p.name : '',
      money: isNonNegInt(p.money) ? p.money : base.money,
      wins: isNonNegInt(p.wins) ? p.wins : 0,
      losses: isNonNegInt(p.losses) ? p.losses : 0,
      streak: isNonNegInt(p.streak) ? p.streak : 0,
      bestStreak: isNonNegInt(p.bestStreak) ? p.bestStreak : 0,
      packsOpened: isNonNegInt(p.packsOpened) ? p.packsOpened : 0,
      cardsBought: isNonNegInt(p.cardsBought) ? p.cardsBought : 0,
      collection: Object.keys(collection).length ? collection : base.collection,
      decks,
      activeDeckId,
      seenMatches: Array.isArray(p.seenMatches) ? p.seenMatches.filter((x): x is string => typeof x === 'string').slice(-MAX_SEEN_MATCHES) : [],
      createdAt: typeof p.createdAt === 'number' ? p.createdAt : base.createdAt,
      lastSavedAt: typeof p.lastSavedAt === 'number' ? p.lastSavedAt : base.lastSavedAt,
    };
  } catch {
    return base;
  }
}

export function saveProfile(profile: TrainerProfile): boolean {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

export function persistProfile(profile: TrainerProfile): TrainerProfile {
  const { unsaved, ...data } = profile;
  const next = { ...data, lastSavedAt: Date.now() };
  return saveProfile(next) ? next : { ...data, unsaved: true };
}

export function resetProfile(): TrainerProfile {
  return persistProfile(freshProfile());
}

/** Award prize money for a finished match exactly once per matchId. Wins pay $150; losses pay $40. */
export function recordMatch(profile: TrainerProfile, matchId: string, won: boolean, _reason: string): MatchReward {
  if (!matchId || profile.seenMatches.includes(matchId)) return { profile, reward: 0, duplicate: true };
  const reward = won ? WIN_REWARD : LOSS_REWARD;
  const streak = won ? profile.streak + 1 : 0;
  const next: TrainerProfile = {
    ...profile,
    money: profile.money + reward,
    wins: profile.wins + (won ? 1 : 0),
    losses: profile.losses + (won ? 0 : 1),
    streak,
    bestStreak: Math.max(profile.bestStreak, streak),
    seenMatches: [...profile.seenMatches, matchId].slice(-MAX_SEEN_MATCHES),
  };
  return { profile: persistProfile(next), reward, duplicate: false };
}

/** Open a booster pack: deduct money, roll cards and add them to the collection. */
export function openPack(profile: TrainerProfile, packId: string, rng: () => number = Math.random): PackOpenResult {
  const pack = getPack(packId);
  if (!pack) return { ok: false, reason: 'Unknown pack', packId, price: 0, pulls: [], profile };
  if (profile.money < pack.price) {
    return { ok: false, reason: `You need $${pack.price - profile.money} more for the ${pack.name}`, packId, price: pack.price, pulls: [], profile };
  }
  const cards = rollPack(pack.id, rng);
  const collection = { ...profile.collection };
  const pulls: PackPull[] = cards.map((entry) => {
    const ownedBefore = collection[entry[0]] ?? 0;
    collection[entry[0]] = ownedBefore + 1;
    return { entry, ownedBefore, ownedAfter: ownedBefore + 1 };
  });
  const next: TrainerProfile = {
    ...profile,
    money: profile.money - pack.price,
    packsOpened: profile.packsOpened + 1,
    collection,
  };
  return { ok: true, packId: pack.id, price: pack.price, pulls, profile: persistProfile(next) };
}

/** Buy one specific card at its rarity price. */
export function buySingle(profile: TrainerProfile, cardId: string): SingleBuyResult {
  const entry = CATALOGUE_BY_ID[cardId];
  if (!entry) return { ok: false, reason: 'Unknown card', price: 0, profile };
  if (entry[5] !== 1) return { ok: false, reason: 'Collector card — not playable yet, so it cannot be bought for battle', entry, price: 0, profile };
  const price = singlePrice(entry);
  if (profile.money < price) return { ok: false, reason: `You need $${price - profile.money} more for ${entry[1]}`, entry, price, profile };
  const next: TrainerProfile = {
    ...profile,
    money: profile.money - price,
    cardsBought: profile.cardsBought + 1,
    collection: { ...profile.collection, [cardId]: (profile.collection[cardId] ?? 0) + 1 },
  };
  return { ok: true, entry, price, profile: persistProfile(next) };
}

/** Create or overwrite a saved deck (newest 12 kept). */
export function saveDeck(profile: TrainerProfile, deck: { id?: string; name: string; cards: string[] }): { profile: TrainerProfile; deck: SavedDeck } {
  const now = Date.now();
  const existing = deck.id ? profile.decks.find((d) => d.id === deck.id) : undefined;
  const saved: SavedDeck = {
    id: existing?.id ?? deck.id ?? `deck-${now}-${Math.floor(Math.random() * 1e6)}`,
    name: deck.name.trim() || 'My Deck',
    cards: [...deck.cards],
    updatedAt: now,
  };
  let decks = existing ? profile.decks.map((d) => (d.id === saved.id ? saved : d)) : [...profile.decks, saved];
  if (decks.length > MAX_SAVED_DECKS) decks = [...decks].sort((a, b) => a.updatedAt - b.updatedAt).slice(-MAX_SAVED_DECKS);
  return { profile: persistProfile({ ...profile, decks, activeDeckId: saved.id }), deck: saved };
}

export function deleteDeck(profile: TrainerProfile, deckId: string): TrainerProfile {
  const decks = profile.decks.filter((d) => d.id !== deckId);
  const next: TrainerProfile = {
    ...profile,
    decks,
    activeDeckId: profile.activeDeckId === deckId ? decks[0]?.id ?? null : profile.activeDeckId,
  };
  return persistProfile(next);
}

export function savedDeckFromStarter(deckId: string): { name: string; cards: string[] } | null {
  const d = STARTER_DECKS.find((s) => s.id === deckId);
  return d ? { name: d.name, cards: [...d.cards] } : null;
}

export { PACKS, WIN_REWARD, LOSS_REWARD, STARTING_MONEY };
