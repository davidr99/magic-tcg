import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_SAVED_DECKS, PROFILE_KEY, buySingle, deleteDeck, loadProfile, openPack, persistProfile, recordMatch, resetProfile,
  saveDeck, type TrainerProfile,
} from '../src/profile.js';
import { CATALOGUE, PACKS, STARTER_DECKS, WIN_REWARD, LOSS_REWARD, STARTING_MONEY } from '@magic-tcg/cards';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
  clear() { this.map.clear(); }
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
}
const storage = new MemoryStorage();
(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = storage;

beforeEach(() => storage.clear());

describe('Planeswalker Card profile', () => {
  it('starts with money, a starter deck, the land station and a full collection record', () => {
    const p = loadProfile();
    expect(p.money).toBe(STARTING_MONEY);
    expect(p.wins).toBe(0);
    expect(p.losses).toBe(0);
    expect(p.decks).toHaveLength(1);
    expect(p.decks[0]!.cards).toHaveLength(60);
    expect(p.activeDeckId).toBe(p.decks[0]!.id);
    expect(Object.values(p.collection).reduce((a, b) => a + b, 0)).toBeGreaterThan(100);
  });

  it('persists and restores progress across saves, and tolerates corrupt or unknown data', () => {
    let p = loadProfile();
    p = persistProfile({ ...p, name: 'Liliana', money: 777, wins: 3, losses: 2, streak: 2, bestStreak: 2 });
    const loaded = loadProfile();
    expect(loaded.name).toBe('Liliana');
    expect(loaded.money).toBe(777);
    expect(loaded.wins).toBe(3);
    expect(loaded.losses).toBe(2);
    // Unknown collection ids and invalid counts are dropped.
    const raw = JSON.parse(storage.getItem(PROFILE_KEY)!);
    raw.collection['not-a-card'] = 5;
    raw.collection[STARTER_DECKS[0]!.cards[0]] = -3;
    storage.setItem(PROFILE_KEY, JSON.stringify(raw));
    const repaired = loadProfile();
    expect(repaired.collection['not-a-card']).toBeUndefined();
    expect(repaired.collection[STARTER_DECKS[0]!.cards[0]] ?? 0).toBe(0); // negative counts are dropped
    // Corrupt JSON falls back to a fresh save.
    storage.setItem(PROFILE_KEY, '{broken');
    expect(loadProfile().money).toBe(STARTING_MONEY);
    // Wrong version falls back to a fresh save.
    storage.setItem(PROFILE_KEY, JSON.stringify({ ...loaded, version: 99 }));
    expect(loadProfile().money).toBe(STARTING_MONEY);
  });

  it('awards win/loss money exactly once per match id and tracks streaks', () => {
    let p = loadProfile();
    const r1 = recordMatch(p, 'm1', true, 'life');
    expect(r1.reward).toBe(WIN_REWARD);
    expect(r1.duplicate).toBe(false);
    p = r1.profile;
    expect(p.money).toBe(STARTING_MONEY + WIN_REWARD);
    expect(p.wins).toBe(1);
    expect(p.streak).toBe(1);
    // Replaying the same matchId does not pay again.
    const r1b = recordMatch(p, 'm1', true, 'life');
    expect(r1b.duplicate).toBe(true);
    expect(r1b.reward).toBe(0);
    expect(r1b.profile.money).toBe(p.money);
    p = recordMatch(p, 'm2', true, 'life').profile;
    expect(p.streak).toBe(2);
    expect(p.bestStreak).toBe(2);
    const r3 = recordMatch(p, 'm3', false, 'concede');
    expect(r3.reward).toBe(LOSS_REWARD);
    p = r3.profile;
    expect(p.losses).toBe(1);
    expect(p.streak).toBe(0);
    expect(p.bestStreak).toBe(2);
    expect(p.money).toBe(STARTING_MONEY + WIN_REWARD * 2 + LOSS_REWARD);
    // Reloading preserves the seen match ids so a reconnect cannot double-pay.
    expect(loadProfile().seenMatches).toEqual(expect.arrayContaining(['m1', 'm2', 'm3']));
    expect(loadProfile().money).toBe(p.money);
  });

  it('opens packs, deducts money and adds the pulled cards to the collection', () => {
    let p = loadProfile();
    const before = Object.values(p.collection).reduce((a, b) => a + b, 0);
    const res = openPack(p, 'arcane', () => 0.42);
    expect(res.ok).toBe(true);
    expect(res.price).toBe(PACKS[0]!.price);
    expect(res.pulls).toHaveLength(4);
    expect(res.profile.money).toBe(p.money - PACKS[0]!.price);
    expect(res.profile.packsOpened).toBe(1);
    expect(Object.values(res.profile.collection).reduce((a, b) => a + b, 0)).toBe(before + 4);
    for (const pull of res.pulls) expect(res.profile.collection[pull.entry[0]]).toBeGreaterThanOrEqual(1);
    p = res.profile;
    const poor = openPack({ ...p, money: 10 }, 'arcane');
    expect(poor.ok).toBe(false);
    expect(poor.reason).toMatch(/You need \$140 more/);
    expect(openPack(p, 'planeswalker').ok).toBe(false); // only $150 left
    expect(openPack(p, 'nope').reason).toMatch(/Unknown pack/);
  });

  it('buys single cards at their rarity price and rejects unaffordable or collector cards', () => {
    const p = loadProfile();
    const card = STARTER_DECKS[0]!.cards[0]!;
    const buy = buySingle(p, card);
    expect(buy.ok).toBe(true);
    expect(buy.price).toBeGreaterThan(0);
    expect(buy.profile.money).toBe(p.money - buy.price!);
    expect(buy.profile.cardsBought).toBe(1);
    expect(buy.profile.collection[card]).toBe((p.collection[card] ?? 0) + 1);
    expect(buySingle({ ...p, money: 0 }, card).ok).toBe(false);
    const collector = CATALOGUE.find((e) => e[5] === 0)!;
    const res = buySingle({ ...p, money: 9999 }, collector[0]);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/Collector card/);
  });

  it('saves, updates and deletes decks, keeping at most 12', () => {
    let p = loadProfile();
    const cards = STARTER_DECKS[1]!.cards;
    const first = saveDeck(p, { name: '  Azorius Test  ', cards });
    p = first.profile;
    expect(first.deck.name).toBe('Azorius Test');
    expect(p.decks).toHaveLength(2);
    expect(p.activeDeckId).toBe(first.deck.id);
    // Overwrite the same deck.
    const updated = saveDeck(p, { id: first.deck.id, name: 'Updated', cards: STARTER_DECKS[2]!.cards });
    p = updated.profile;
    expect(p.decks).toHaveLength(2);
    expect(p.decks.find((d) => d.id === first.deck.id)?.name).toBe('Updated');
    // Create more than the cap; only the newest 12 are kept.
    for (let i = 0; i < 15; i++) p = saveDeck(p, { name: `Deck ${i}`, cards: STARTER_DECKS[i % 5]!.cards }).profile;
    expect(p.decks.length).toBe(MAX_SAVED_DECKS);
    expect(p.decks.some((d) => d.name === 'Deck 14')).toBe(true);
    // Delete the active deck; activeDeckId moves to another deck.
    const active = p.activeDeckId!;
    p = deleteDeck(p, active);
    expect(p.decks.some((d) => d.id === active)).toBe(false);
    expect(p.activeDeckId).not.toBe(active);
    if (p.decks[0]) expect(p.decks.find((d) => d.id === p.activeDeckId)).toBeTruthy();
    // Reset returns to a fresh profile.
    const reset = resetProfile();
    expect(reset.money).toBe(STARTING_MONEY);
    expect(reset.decks).toHaveLength(1);
  });

  it('drops saved decks that contain cards which are no longer playable when loading', () => {
    const p = loadProfile();
    const raw = JSON.parse(JSON.stringify(p)) as TrainerProfile;
    raw.decks.push({ id: 'bad', name: 'Bad deck', cards: ['not-a-real-card', ...STARTER_DECKS[0]!.cards.slice(0, 59)], updatedAt: Date.now() });
    storage.setItem(PROFILE_KEY, JSON.stringify(raw));
    const loaded = loadProfile();
    expect(loaded.decks.some((d) => d.id === 'bad')).toBe(false);
    expect(loaded.decks.length).toBeGreaterThanOrEqual(1);
  });
});
