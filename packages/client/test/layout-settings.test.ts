// The layout settings: whatever was saved, a complete layout comes out, and typed subtypes are understood.
import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, MANA_ROCK } from '../src/layout.js';
import { DEFAULT_SETTINGS, RULE_NAMES, SORT_NAMES, findMatch, knownSubtypes, moved, readSettings, ruleName } from '../src/layout-settings.js';

describe('saved layouts', () => {
  it('come back as they were saved', () => {
    const own = {
      mine: { rules: [{ match: 'Goblin', zone: 'left' }, { match: MANA_ROCK, zone: 'bottom' }, ...[...DEFAULT_LAYOUT.rules].reverse()], sorts: [...DEFAULT_LAYOUT.sorts].reverse(), extras: 'top' },
      theirs: { ...DEFAULT_LAYOUT, extras: 'left' },
    };
    expect(readSettings(JSON.parse(JSON.stringify(own)))).toEqual(own);
    expect(readSettings(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)))).toEqual(DEFAULT_SETTINGS);
  });

  it('are the defaults when nothing usable was saved', () => {
    for (const x of [undefined, null, 5, 'x', [], {}, { mine: null }, { mine: { rules: 'x', sorts: {}, extras: 'middle' } }, { mine: { rules: [null, 1, {}, { match: 'creature' }] } }]) expect(readSettings(x), JSON.stringify(x)).toEqual(DEFAULT_SETTINGS);
  });

  it('are repaired: unknown and double lines go, missing ones come back', () => {
    const { mine } = readSettings({ mine: {
      rules: [{ match: 'land', zone: 'top' }, { match: 'Elf', zone: 'left' }, { match: 'elf', zone: 'top' }, { match: 'ELF', zone: 'top' }, { match: 'Goblin', zone: 'nowhere' }, { match: 'constructor', zone: 'left' }, { match: 'x'.repeat(500), zone: 'left' }],
      sorts: ['played', 'played', 'size', 'name'],
    } });
    expect(mine.rules.slice(0, 2)).toEqual([{ match: 'land', zone: 'top' }, { match: 'Elf', zone: 'left' }]);
    expect(mine.rules.map((r) => r.match).sort()).toEqual([...DEFAULT_LAYOUT.rules.map((r) => r.match), 'Elf'].sort());
    expect(mine.sorts).toEqual(['played', 'name', 'type', 'subtype', 'color', 'value']);
    const many = readSettings({ mine: { rules: Array.from({ length: 5000 }, (_, i) => ({ match: `Type${i}`, zone: 'top' })) } }).mine.rules;
    expect(many.length).toBeLessThan(100);
    for (const r of DEFAULT_LAYOUT.rules) expect(many).toContainEqual(r);
  });

  it('have a name for every line', () => {
    for (const r of DEFAULT_LAYOUT.rules) expect(RULE_NAMES[r.match]).toBeTruthy();
    for (const x of DEFAULT_LAYOUT.sorts) expect(SORT_NAMES[x]).toBeTruthy();
    expect([ruleName('land'), ruleName(MANA_ROCK), ruleName('Goblin')]).toEqual(['Lands', 'Mana rocks', 'Goblin']);
  });
});

it('moves a line up or down', () => {
  expect(moved(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
  expect(moved(['a', 'b', 'c', 'd'], 3, 1)).toEqual(['a', 'd', 'b', 'c']);
  expect(moved(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
});

describe('typed subtypes', () => {
  it('are found in any spelling a player is likely to use', () => {
    const cases: Record<string, string | undefined> = {
      Goblin: 'Goblin', ' goblins ': 'Goblin', Elves: 'Elf', wolves: 'Wolf', Faeries: 'Faerie', allies: 'Ally', Plains: 'Plains', islands: 'Island', "Urza's": "Urza's", 'Urza\u2019s': "Urza's", 'assembly-worker': 'Assembly-Worker',
      equipment: 'Equipment', treasures: 'Treasure', map: 'Map', 'Mana rock': MANA_ROCK, 'mana  ROCKS': MANA_ROCK, Creatures: 'creature', 'foretold cards': 'foretold',
      Gobln: undefined, '': undefined, s: undefined, constructor: undefined,
    };
    for (const [typed, want] of Object.entries(cases)) expect(findMatch(typed), typed).toBe(want);
  });

  it('are offered once each, in order', () => {
    const all = knownSubtypes();
    expect(new Set(all.map((x) => x.toLowerCase())).size).toBe(all.length);
    for (const x of ['Goblin', 'Equipment', 'Vehicle', 'Aura', 'Treasure', 'Forest']) expect(all).toContain(x);
    for (const x of all) expect(findMatch(x), x).toBe(x);
  });
});
