import { describe, expect, it } from 'vitest';
import { CARDS_BY_ID, CATALOGUE, describeImportProblems, parseDeckList, validatePlayableDeck } from '../src/index.js';
import { CARD_NAME_ALIASES } from '../src/aliases.generated.js';

const names = (ids: string[]) => ids.map((id) => CARDS_BY_ID[id]!.name);
const count = (ids: string[], name: string) => names(ids).filter((n) => n === name).length;

describe('deck list import', () => {
  it('reads plain "N Name" lists', () => {
    const r = parseDeckList('4 Lightning Bolt\n4 Shock\n52 Mountain');
    expect(r.problems).toEqual([]);
    expect(r.cards).toHaveLength(60);
    expect(validatePlayableDeck(r.cards).ok).toBe(true);
  });

  it('reads count styles: 4x, 4 x, "Name x4", CSV and bare names', () => {
    const r = parseDeckList('4x Lightning Bolt\n2 x Shock\nSerra Angel x3\n1,Giant Growth\nCounterspell\n- 2 Llanowar Elves');
    expect(r.problems).toEqual([]);
    expect(count(r.cards, 'Lightning Bolt')).toBe(4);
    expect(count(r.cards, 'Shock')).toBe(2);
    expect(count(r.cards, 'Serra Angel')).toBe(3);
    expect(count(r.cards, 'Giant Growth')).toBe(1);
    expect(count(r.cards, 'Counterspell')).toBe(1);
    expect(count(r.cards, 'Llanowar Elves')).toBe(2);
  });

  it('reads an MTG Arena export with set codes and a sideboard section', () => {
    const text = [
      'Deck',
      '4 Lightning Bolt (M11) 149',
      '4 Shock (M21) 159',
      '52 Mountain (ANB) 114',
      '',
      'Sideboard',
      '2 Serra Angel (M20) 39',
    ].join('\n');
    const r = parseDeckList(text);
    expect(r.problems).toEqual([]);
    expect(r.cards).toHaveLength(60);
    expect(r.skipped).toBe(2);
    expect(validatePlayableDeck(r.cards).ok).toBe(true);
  });

  it('reads Moxfield extras: foil marks, tags, curly quotes and lower case', () => {
    const r = parseDeckList('4 lightning bolt (2X2) 117 *F* #Removal\n4 SHOCK [M21]\n52 Mountain');
    expect(r.problems).toEqual([]);
    expect(r.cards).toHaveLength(60);
  });

  it('treats the last blank-line block of an MTGO list as the sideboard', () => {
    const r = parseDeckList('4 Lightning Bolt\n4 Shock\n52 Mountain\n\n3 Serra Angel\n2 Giant Growth');
    expect(r.cards).toHaveLength(60);
    expect(r.skipped).toBe(5);
  });

  it('skips SB: lines, "// Sideboard" comments and Name/About lines', () => {
    const r = parseDeckList('About\nName: Burn\n// Main\n4 Lightning Bolt\n56 Mountain\n// Sideboard\n4 Shock\nSB: 2 Serra Angel');
    expect(r.problems).toEqual([]);
    expect(r.cards).toHaveLength(60);
    expect(r.skipped).toBe(6);
  });

  it('does not mistake card names for headers', () => {
    // "Island" and "Forest" look nothing like headers but share words with type headers.
    const r = parseDeckList('Creatures (4)\n4 Llanowar Elves\nLands\n56 Forest');
    expect(r.problems).toEqual([]);
    expect(r.cards).toHaveLength(60);
  });

  it('reports unplayable and unknown cards by name', () => {
    const unplayable = CATALOGUE.find((e) => e[5] === 0 && !e[1].includes('/'))![1];
    const r = parseDeckList(`4 Lightning Bolt\n2 ${unplayable} (XYZ) 1\n3 Not A Real Card Name\n51 Mountain`);
    expect(r.cards).toHaveLength(55);
    expect(r.problems).toEqual([
      { name: unplayable, count: 2, reason: 'unplayable' },
      { name: 'Not A Real Card Name', count: 3, reason: 'unknown' },
    ]);
    const msg = describeImportProblems(r.problems);
    expect(msg).toContain(unplayable);
    expect(msg).toContain('Not A Real Card Name');
  });

  it('accepts Scryfall alternate (flavour) names, Arena "A-" names and either face of a double-faced card', () => {
    const playableNames = new Set(Object.values(CARDS_BY_ID).map((d) => d.name));
    const alias = Object.entries(CARD_NAME_ALIASES).find(([, real]) => playableNames.has(real));
    const dfc = CATALOGUE.find((e) => e[1].includes(' // '))![1];
    const lines = ['4 A-Lightning Bolt', `1 ${dfc.split(' // ')[1]}`, `1 ${dfc}`];
    if (alias) lines.push(`2 ${alias[0]}`);
    const r = parseDeckList(lines.join('\n'));
    expect(count(r.cards, 'Lightning Bolt')).toBe(4);
    if (alias) expect(count(r.cards, alias[1])).toBe(2);
    // The double-faced card is a real card, so it is reported as not playable rather than unknown.
    for (const p of r.problems) expect(p.reason).toBe('unplayable');
  });
});
