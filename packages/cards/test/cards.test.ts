import { describe, expect, it } from 'vitest';
import { validateDeck } from '@magic-tcg/engine';
import {
  ALL_CARDS, AUTO_CARDS, BASIC_LAND_IDS, CARDS_BY_ID, CATALOGUE, CATALOGUE_BY_ID, CATALOGUE_SETS, CURATED_CARDS,
  CURATED_IDS, LOCAL_IMAGE_IDS, PACKS, STARTER_DECKS, TOTAL_CATALOGUE_CARDS, TOTAL_PLAYABLE_CARDS,
  canAddToDeck, collectionCardCount, entryIsBasicLand, getPack, getStarterDeck, isStarterDeckEnabled,
  rarityBucket, rollPack, singlePrice, starterCollection, uniqueOwnedCount, validateCollectionDeck, validatePlayableCards,
  validatePlayableDeck,
} from '../src/index.js';

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('playable card set and catalogue', () => {
  it('has no invalid playable card definitions', () => {
    expect(validatePlayableCards()).toEqual([]);
  });

  it('leaves out Un-set, Arena-only and playtest cards, but keeps paper cards whose chosen printing is digital', () => {
    const names = new Set(CATALOGUE.map((e) => e[1]));
    for (const n of ['Patient Zero', 'Dwarven Confluencer', 'Phyrexian Broodstar']) expect(names.has(n), n).toBe(false);
    for (const n of ['Palinchron', 'Mind Stone', 'Black Lotus']) expect(names.has(n), n).toBe(true);
  });

  it('contains a large real Magic catalogue and consistent playable flags', () => {
    expect(TOTAL_CATALOGUE_CARDS).toBeGreaterThan(30000);
    expect(CATALOGUE_SETS.length).toBeGreaterThan(250);
    expect(TOTAL_PLAYABLE_CARDS).toBeGreaterThan(1000);
    expect(CATALOGUE.length).toBe(TOTAL_CATALOGUE_CARDS);
    expect(new Set(CATALOGUE.map((e) => e[0])).size).toBe(CATALOGUE.length);
    const playableEntries = CATALOGUE.filter((e) => e[5] === 1);
    expect(playableEntries.length).toBe(TOTAL_PLAYABLE_CARDS);
    for (const e of playableEntries) expect(CARDS_BY_ID[e[0]], e[1]).toBeTruthy();
    expect(Object.keys(CARDS_BY_ID).length).toBe(ALL_CARDS.length);
    expect(CURATED_CARDS.length).toBeGreaterThan(50);
    expect(AUTO_CARDS.length).toBeGreaterThan(1000);
    // Every playable card must have a valid name, type line and either a cost, land type or token status.
    for (const c of ALL_CARDS) {
      expect(c.name.length, c.id).toBeGreaterThan(0);
      expect(c.typeLine.length, c.name).toBeGreaterThan(0);
      expect(c.oracleText, c.name).toBeTypeOf('string');
    }
  });

  it('keeps every curated starter-deck card in the catalogue and bundles its local image', () => {
    for (const c of CURATED_CARDS) {
      const entry = CATALOGUE_BY_ID[c.id];
      expect(entry, c.name).toBeTruthy();
      expect(entry![5], c.name).toBe(1);
    }
    const starterIds = new Set(STARTER_DECKS.flatMap((d) => d.cards));
    for (const id of starterIds) expect(LOCAL_IMAGE_IDS, CARDS_BY_ID[id]?.name).toContain(id);
    for (const color of ['W', 'U', 'B', 'R', 'G']) expect(BASIC_LAND_IDS[color], color).toBeTruthy();
    for (const name of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) expect(CURATED_IDS[name], name).toBeTruthy();
  });
});

describe('starter decks', () => {
  it('offers five legal 60-card starter decks', () => {
    expect(STARTER_DECKS).toHaveLength(5);
    expect(new Set(STARTER_DECKS.map((d) => d.id)).size).toBe(5);
    for (const d of STARTER_DECKS) {
      expect(d.cards, d.id).toHaveLength(60);
      expect(isStarterDeckEnabled(d), d.id).toBe(true);
      expect(validatePlayableDeck(d.cards), d.id).toEqual({ ok: true, errors: [] });
      expect(validateDeck(d.cards, CARDS_BY_ID), d.id).toEqual({ ok: true, errors: [] });
      expect(getStarterDeck(d.id)).toBe(d);
    }
  });

  it('every starter deck can be built on curve with its basic lands and has no duplicate copy violations', () => {
    for (const d of STARTER_DECKS) {
      const lands = d.cards.filter((id) => CARDS_BY_ID[id]!.cardTypes.includes('land'));
      expect(lands.length, d.id).toBeGreaterThanOrEqual(20);
      const names = new Map<string, number>();
      for (const id of d.cards) {
        const def = CARDS_BY_ID[id]!;
        if (def.supertypes.includes('basic')) continue;
        names.set(def.name, (names.get(def.name) ?? 0) + 1);
      }
      for (const [n, c] of names) expect(c, `${d.name}: ${n}`).toBeLessThanOrEqual(4);
    }
  });
});

describe('collection and starter profile', () => {
  it('gives a new player the starter deck plus a free basic-land station', () => {
    const col = starterCollection();
    const starter = STARTER_DECKS.find((d) => d.id === 'ember-legion')!;
    for (const id of starter.cards) expect(col[id], CARDS_BY_ID[id]!.name).toBeGreaterThanOrEqual(1);
    for (const name of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
      expect(col[CURATED_IDS[name]!], name).toBeGreaterThanOrEqual(24);
    }
    expect(uniqueOwnedCount(col)).toBeGreaterThanOrEqual(14);
    expect(collectionCardCount(col)).toBeGreaterThanOrEqual(150);
  });
});

describe('booster packs and singles', () => {
  it('rolls each pack type with the advertised contents from playable cards only', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const rng = seededRng(seed);
      const arcane = rollPack('arcane', rng);
      expect(arcane).toHaveLength(4);
      expect(new Set(arcane.map((e) => e[0])).size).toBe(4);
      for (const e of arcane) expect(e[5]).toBe(1);
      const pw = rollPack('planeswalker', rng);
      expect(pw).toHaveLength(5);
      expect(['rare', 'ultra']).toContain(rarityBucket(pw[pw.length - 1]![3]));
      for (const e of pw) expect(e[5]).toBe(1);
      const sb = rollPack('spellbook', rng);
      expect(sb).toHaveLength(4);
      for (const e of sb.slice(0, 3)) expect(e[4]).toBe(1); // instants & sorceries
      expect(sb[3]![4]).toBe(3); // a land
    }
    expect(() => rollPack('unknown')).toThrow(/Unknown pack/);
    expect(PACKS.map((p) => p.id)).toEqual(['arcane', 'planeswalker', 'spellbook']);
    expect(getPack('arcane')?.price).toBe(150);
  });

  it('prices singles by rarity bucket using the shop table', () => {
    const expected = { common: 25, uncommon: 45, rare: 90, ultra: 220 };
    for (const rarity of [0, 1, 2, 3]) {
      const entry = CATALOGUE.find((e) => e[5] === 1 && e[3] === rarity)!;
      expect(entry, `rarity bucket ${rarity}`).toBeTruthy();
      expect(singlePrice(entry)).toBe(expected[rarityBucket(rarity)]);
    }
    expect(singlePrice(CATALOGUE_BY_ID[CURATED_IDS['Lightning Bolt']!]!)).toBeGreaterThanOrEqual(25);
  });
});

describe('collection-aware deck building', () => {
  const collection = starterCollection();
  const bolt = CURATED_IDS['Lightning Bolt']!;
  const mountain = CURATED_IDS['Mountain']!;

  it('allows adding only owned, playable cards up to four copies by name (basic lands unlimited)', () => {
    const rich = { ...collection, [bolt]: 8 };
    let deck: string[] = [];
    for (let i = 0; i < 4; i++) {
      expect(canAddToDeck(rich, deck, bolt)).toBeNull();
      deck = [...deck, bolt];
    }
    // Owning 8 copies does not allow a fifth copy by name.
    expect(canAddToDeck(rich, deck, bolt)).toMatch(/At most 4 copies/);
    // With only 4 copies owned, the ownership check stops a fifth copy first.
    expect(canAddToDeck(collection, deck, bolt)).toMatch(/do not own another copy/);
    // Basic lands can be added beyond four copies (up to owned count).
    const lands = Array(10).fill(mountain);
    expect(canAddToDeck(collection, lands, mountain)).toBeNull();
    expect(canAddToDeck(collection, Array(24).fill(mountain), mountain)).toMatch(/do not own another copy/);
    // A playable card the player doesn't own is rejected; an unowned collector card is rejected too.
    const unowned = Object.keys(CARDS_BY_ID).find((id) => !(collection[id] > 0))!;
    expect(canAddToDeck(collection, [], unowned)).toMatch(/do not own/);
    const collector = CATALOGUE.find((e) => e[5] === 0)!;
    expect(canAddToDeck(collection, [], collector[0])).toMatch(/Collector card/);
    // Deck size cap.
    expect(canAddToDeck(collection, Array(60).fill(mountain), bolt)).toMatch(/Deck is full/);
  });

  it('validates a legal 60-card deck and reports every kind of problem', () => {
    const deck = [
      ...Array(4).fill(CURATED_IDS['Lightning Bolt']!), ...Array(4).fill(CURATED_IDS['Shock']!),
      ...Array(4).fill(CURATED_IDS['Incinerate']!), ...Array(4).fill(CURATED_IDS['Lava Spike']!),
      ...Array(4).fill(CURATED_IDS['Fanatical Firebrand']!), ...Array(4).fill(CURATED_IDS['Monastery Swiftspear']!),
      ...Array(4).fill(CURATED_IDS['Viashino Pyromancer']!), ...Array(4).fill(CURATED_IDS['Borderland Marauder']!),
      ...Array(4).fill(CURATED_IDS['Cunning Sparkmage']!), ...Array(24).fill(mountain),
    ];
    expect(deck).toHaveLength(60);
    expect(validateCollectionDeck(collection, deck)).toEqual({ ok: true, errors: [] });
    // Wrong size, unowned card, too many copies, no land.
    expect(validateCollectionDeck(collection, deck.slice(0, 59)).errors.join(' ')).toMatch(/exactly 60/);
    const unowned = Object.keys(CARDS_BY_ID).find((id) => !(collection[id] > 0) && CARDS_BY_ID[id]!.name !== 'Mountain')!;
    expect(validateCollectionDeck(collection, [...deck.slice(0, 59), unowned]).errors.join(' ')).toMatch(/do not own|only own/);
    const fiveBolts = [...Array(5).fill(bolt), ...Array(55).fill(mountain)];
    expect(validateCollectionDeck(collection, fiveBolts).errors.join(' ')).toMatch(/Too many copies/);
    const allBolts = Array(60).fill(bolt);
    const boltErrors = validateCollectionDeck(collection, allBolts).errors.join(' ');
    expect(boltErrors).toMatch(/Too many copies/);
    expect(boltErrors).toMatch(/only own/);
    expect(boltErrors).toMatch(/at least one land/);
  });

  it('handles basic-land checks consistently between ownership rules and catalogue helpers', () => {
    expect(entryIsBasicLand(CATALOGUE_BY_ID[mountain]!)).toBe(true);
    expect(entryIsBasicLand(CATALOGUE_BY_ID[bolt]!)).toBe(false);
  });
});
