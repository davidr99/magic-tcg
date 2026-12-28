// The wide board: which zone a card goes to, and that everything fits.
import { describe, expect, it } from 'vitest';
import type { CardDef, PermanentView, PlayerSideView } from '@magic-tcg/engine';
import { ALL_CARDS } from '@magic-tcg/cards';
import { DEFAULT_LAYOUT, GAP, HELD_SHOWN, MANA_ROCK, PILE_WIDTH, SMALLEST, ZONES, arrange, beside, fitCards, fits, placeSize, planField, rowsHeight, tucksOf, type BoardItem, type BoardLayout, type InUse, type Zone } from '../src/layout.js';

const byName = new Map(ALL_CARDS.map((c) => [c.name, c]));
const defs = new Map(ALL_CARDS.map((c) => [c.id, c]));
const def = (id: string): CardDef | undefined => defs.get(id);
const perm = (id: string, name: string, attachedTo?: string, more: Partial<PermanentView> = {}) => ({ id, cardId: byName.get(name)!.id, attachments: [], keywords: [], tapped: false, summoningSick: false, enteredTurn: 1, canAttack: true, canBlock: true, ...(attachedTo ? { attachedTo } : {}), ...more }) as unknown as PermanentView;
const side = (battlefield: PermanentView[], more: Partial<PlayerSideView> = {}) => ({ battlefield, exile: [], graveyard: [], ...more }) as unknown as PlayerSideView;
/** The cards of each place, such as "a+b" for a pile. */
const ids = (items: BoardItem[]) => items.map((x) => x.waiting?.instanceId ?? x.cards.map((p) => p.id).join('+'));

describe('zones of the wide board', () => {
  it('sends each card type to its default zone', () => {
    const s = side([
      perm('land', 'Forest'), perm('elf', 'Llanowar Elves'), perm('robot', 'Solemn Simulacrum'), perm('ring', 'Sol Ring'),
      perm('ench', 'Impact Tremors'), perm('walker', 'Chandra Nalaar'),
    ]);
    const z = arrange(s, s.battlefield, def);
    expect(ids(z.top).sort()).toEqual(['elf', 'robot']);
    expect(ids(z.bottom)).toEqual(['land']);
    expect(ids(z.left)).toEqual(['ring', 'ench']);
    expect(ids(z.right)).toEqual(['walker']);
  });

  it('keeps attached cards with their host, whoever controls them', () => {
    const mine = [perm('elf', 'Llanowar Elves'), perm('boots', 'Lightning Greaves', 'elf'), perm('pacifism', 'Pacifism', 'theirs'), perm('loose', 'Lightning Greaves')];
    const theirs = [perm('theirs', 'Llanowar Elves'), perm('nested', 'Pacifism', 'boots')];
    const all = [...mine, ...theirs];
    const a = arrange(side(mine), all, def);
    const b = arrange(side(theirs), all, def);
    expect(a.top.map((x) => [x.cards[0]!.id, x.attached.map((p) => p.id)])).toEqual([['elf', ['boots', 'nested']]]);
    expect(ids(a.left)).toEqual(['loose']);
    expect(b.top.map((x) => [x.cards[0]!.id, x.attached.map((p) => p.id)])).toEqual([['theirs', ['pacifism']]]);
    expect(ZONES.flatMap((z) => [...a[z], ...b[z]]).flatMap((x) => [...x.cards.map((p) => p.id), ...x.attached.map((p) => p.id)]).sort()).toEqual(all.map((p) => p.id).sort());
  });

  it('keeps cards in exile with the permanent that holds them, also when that is attached to another', () => {
    const cards = (...names: string[]) => names.map((n) => ({ instanceId: `x ${n}`, cardId: byName.get(n)!.id }));
    const s = side([
      perm('priest', 'Banisher Priest', undefined, { holds: cards('Serra Angel') }), perm('other', 'Banisher Priest'), perm('third', 'Banisher Priest'),
      perm('elf', 'Llanowar Elves'), perm('binder', 'Spellbinder', 'elf', { holds: cards('Shock') }),
    ], { exile: [{ instanceId: 'x Serra Angel', cardId: byName.get('Serra Angel')!.id }] });
    const z = arrange(s, s.battlefield, def);
    expect(ids(z.top).sort()).toEqual(['elf', 'other+third', 'priest']);
    const held = Object.fromEntries(z.top.filter((x) => x.held).map((x) => [x.id, x.held!.map((c) => c.instanceId)]));
    expect(held).toEqual({ priest: ['x Serra Angel'], elf: ['x Shock'] });
    // The same while it attacks.
    const out = arrange(s, s.battlefield, def, DEFAULT_LAYOUT, { out: new Set(['priest']) });
    expect(out.top.find((x) => x.id === 'priest')?.held).toHaveLength(1);
  });

  it('makes room for the first few held cards only', () => {
    const item = (held: number, attached = 0): BoardItem => ({ id: 'x', cards: [], attached: Array.from({ length: attached }, (_, i) => perm(`a${i}`, 'Pacifism')), held: Array.from({ length: held }, (_, i) => ({ instanceId: `${i}`, cardId: 'x' })) });
    expect([0, 1, 3, 9].map((n) => tucksOf(item(n)))).toEqual([0, 1, HELD_SHOWN, HELD_SHOWN]);
    expect(tucksOf(item(9, 2))).toBe(HELD_SHOWN + 2);
    expect(placeSize(item(1))).toEqual(placeSize(item(0, 1)));
    expect(placeSize(item(40)).h).toBe(placeSize(item(3)).h);
  });

  it('shows an Aura on a player as a card of its own', () => {
    const s = side([perm('curse', 'Pacifism', 'p2')]);
    expect(ids(arrange(s, s.battlefield, def).left)).toEqual(['curse']);
  });

  it('shows cards waiting in exile after planeswalkers, and leaves other exiled cards out', () => {
    const card = byName.get('Shock')!.id;
    const s = side([perm('walker', 'Chandra Nalaar')], {
      exile: ['gone', 'later', 'told'].map((instanceId) => ({ instanceId, cardId: card })),
      aside: { later: { how: 'suspended', time: 2 }, told: { how: 'foretold' } },
    });
    const z = arrange(s, s.battlefield, def);
    expect(ids(z.right)).toEqual(['walker', 'later', 'told']);
    expect(z.right[1]!.waiting?.instanceId).toBe('later');
  });

  it('has a rule for every kind of permanent', () => {
    const matches = DEFAULT_LAYOUT.rules.map((r) => r.match);
    for (const type of ['creature', 'planeswalker', 'land', 'artifact', 'enchantment', 'suspended', 'foretold', 'plotted', 'warped', 'rebound']) expect(matches).toContain(type);
  });
});

describe("the player's own rules", () => {
  const own = (more: Partial<BoardLayout>): BoardLayout => ({ ...DEFAULT_LAYOUT, ...more });
  const mixed = [perm('goblin', 'Raging Goblin'), perm('bear', 'Grizzly Bears'), perm('robot', 'Solemn Simulacrum'), perm('ring', 'Sol Ring'), perm('signet', 'Arcane Signet'), perm('boots', 'Lightning Greaves'), perm('forest', 'Forest')];
  const zones = (layout: BoardLayout, cards = mixed) => { const z = arrange(side(cards), cards, def, layout); return Object.fromEntries(ZONES.map((k) => [k, ids(z[k])])); };

  it('lets the first rule that matches win', () => {
    expect(zones(DEFAULT_LAYOUT)).toMatchObject({ top: expect.arrayContaining(['robot']) });
    expect(zones(own({ rules: [{ match: 'artifact', zone: 'left' }, ...DEFAULT_LAYOUT.rules] })).left).toContain('robot');
    expect(zones(own({ rules: [{ match: 'Goblin', zone: 'right' }, ...DEFAULT_LAYOUT.rules] }))).toMatchObject({ right: ['goblin'], top: ['bear', 'robot'] });
    // Below a rule that already took the card, it does nothing.
    expect(zones(own({ rules: [...DEFAULT_LAYOUT.rules, { match: 'Goblin', zone: 'right' }] })).right).toEqual([]);
  });

  it('knows subtypes, changelings and mana rocks', () => {
    const is = (name: string, match: string) => fits(match, byName.get(name));
    expect(['Raging Goblin', 'Grizzly Bears'].map((x) => is(x, 'Goblin'))).toEqual([true, false]);
    const shape = ALL_CARDS.find((c) => c.keywords.includes('changeling') && c.cardTypes.includes('creature'))!;
    expect([fits('Goblin', shape), fits('Equipment', shape), fits('Forest', shape)]).toEqual([true, false, false]);
    expect(['Sol Ring', 'Arcane Signet', 'Lightning Greaves', 'Forest', 'Llanowar Elves'].map((x) => is(x, MANA_ROCK))).toEqual([true, true, false, false, false]);
    expect(zones(own({ rules: [{ match: MANA_ROCK, zone: 'bottom' }, ...DEFAULT_LAYOUT.rules] }))).toMatchObject({ bottom: expect.arrayContaining(['ring', 'signet', 'forest']), left: ['boots'] });
  });

  it('sorts by what the player put first', () => {
    const cards = [perm('angel', 'Serra Angel'), perm('goblin', 'Raging Goblin'), perm('bear', 'Grizzly Bears'), perm('elf', 'Llanowar Elves'), perm('bear2', 'Grizzly Bears')];
    const top = (...first: BoardLayout['sorts']) => zones(own({ sorts: [...first, ...DEFAULT_LAYOUT.sorts.filter((x) => !first.includes(x))] }), cards).top;
    expect(top('played')).toEqual(['angel', 'goblin', 'bear+bear2', 'elf']);
    expect(top('value', 'name')).toEqual(['elf', 'goblin', 'bear+bear2', 'angel']);
    expect(top('name')).toEqual(['bear+bear2', 'elf', 'goblin', 'angel']);
    expect(top('color')).toEqual(['angel', 'goblin', 'bear+bear2', 'elf']);
  });

  it('keeps cards that left a pile beside it, however the zone is sorted', () => {
    const cards = ['G0', 'x', 'G1', 'G2'].map((id) => perm(id, id === 'x' ? 'Runeclaw Bear' : 'Grizzly Bears'));
    for (const first of DEFAULT_LAYOUT.sorts) {
      const layout = own({ sorts: [first, ...DEFAULT_LAYOUT.sorts.filter((x) => x !== first)] });
      expect(ids(arrange(side(cards), cards, def, layout, { out: new Set(['G2']) }).top), first).toEqual(['G0+G1', 'G2', 'x']);
    }
  });

  it('sends each kind of waiting card where the player wants it, whatever type it has', () => {
    const goblin = byName.get('Raging Goblin')!.id;
    const s = side([perm('forest', 'Forest')], { exile: ['later', 'told'].map((instanceId) => ({ instanceId, cardId: goblin })), aside: { later: { how: 'suspended', time: 2 }, told: { how: 'foretold' } } });
    const rules = [{ match: 'Goblin', zone: 'left' as const }, ...DEFAULT_LAYOUT.rules.map((r) => (r.match === 'suspended' ? { ...r, zone: 'bottom' as const } : r))];
    for (const first of ['type', 'played'] as const) {
      const z = arrange(s, s.battlefield, def, own({ rules, sorts: [first, 'name', 'subtype', 'color', 'value'] }));
      expect([ids(z.left), ids(z.bottom), ids(z.right)]).toEqual([[], ['forest', 'later'], ['told']]);
    }
  });
});

describe('piles', () => {
  const many = (name: string, n: number, more: Partial<PermanentView> = {}, from = 0) => Array.from({ length: n }, (_, i) => perm(`${name[0]}${i + from}`, name, undefined, more));
  const top = (cards: PermanentView[], use?: InUse) => arrange(side(cards), cards, def, DEFAULT_LAYOUT, use).top;
  const nothing = { out: new Set<string>() };

  it('groups equal cards, and keeps different ones next to each other', () => {
    const names = ['Forest', 'Mountain', 'Forest', 'Island', 'Mountain'];
    const s = side(names.map((n, i) => perm(`${n[0]}${i}`, n)));
    expect(ids(arrange(s, s.battlefield, def).bottom)).toEqual(['F0+F2', 'I3', 'M1+M4']);
  });

  it('keeps tapped cards in the pile, behind the others', () => {
    expect(ids(top([perm('a', 'Grizzly Bears', undefined, { tapped: true, canAttack: false, canBlock: false }), ...many('Grizzly Bears', 2)]))).toEqual(['G0+G1+a']);
    expect(ids(top(many('Grizzly Bears', 3, { tapped: true })))).toEqual(['G0+G1+G2']);
  });

  it('separates cards that differ in anything that matters', () => {
    const different: Partial<PermanentView>[] = [
      { damage: 1 }, { plus1Counters: 1 }, { counters: { shield: 1 } }, { power: 5 }, { keywords: ['flying'] }, { summoningSick: true }, { owner: 'p2' }, { isToken: true },
      { chosen: ['Elf'] }, { marks: { solved: 1 } }, { traits: 'x' }, { canBlock: false }, { faceDown: true }, { saddled: true },
      // Something the view may only learn about later.
      { somethingNew: true } as Partial<PermanentView>,
    ];
    for (const more of different) expect(ids(top([...many('Grizzly Bears', 2), perm('x', 'Grizzly Bears', undefined, more)])), JSON.stringify(more)).toEqual(['G0+G1', 'x']);
  });

  it('ignores what makes no difference', () => {
    const same: Partial<PermanentView>[] = [{ enteredTurn: 9 }, { traits: undefined }];
    for (const more of same) expect(top([...many('Grizzly Bears', 2), perm('x', 'Grizzly Bears', undefined, more)])).toHaveLength(1);
    // Only creatures wait a turn, and not those with haste.
    const lands = [perm('a', 'Forest'), perm('b', 'Forest', undefined, { summoningSick: true })];
    expect(ids(arrange(side(lands), lands, def).bottom)).toEqual(['a+b']);
    expect(ids(top([perm('a', 'Raging Goblin', undefined, { keywords: ['haste'] }), perm('b', 'Raging Goblin', undefined, { keywords: ['haste'], summoningSick: true })]))).toEqual(['a+b']);
    expect(ids(top([perm('a', 'Serra Angel', undefined, { keywords: ['flying', 'vigilance'] }), perm('b', 'Serra Angel', undefined, { keywords: ['vigilance', 'flying'] })]))).toEqual(['a+b']);
  });

  it('never puts face-down cards or cards with something attached in a pile', () => {
    expect(ids(top(many('Grizzly Bears', 2, { faceDown: true })))).toEqual(['G0', 'G1']);
    const cards = [...many('Grizzly Bears', 3), perm('aura', 'Pacifism', 'G1')];
    cards[1]!.attachments.push('aura');
    expect(ids(top(cards))).toEqual(['G0+G2', 'G1']);
  });

  it('takes a card out while it is used, and puts it back after', () => {
    const cards = [...many('Grizzly Bears', 4), perm('z', 'Runeclaw Bear')];
    expect(ids(top(cards, { out: new Set(['G0', 'G2']) }))).toEqual(['G1+G3', 'G0', 'G2', 'z']);
    expect(ids(top(cards, { out: new Set(['G0', 'G1', 'G2', 'G3']) }))).toEqual(['G0', 'G1', 'G2', 'G3', 'z']);
    expect(ids(top(cards, nothing))).toEqual(['G0+G1+G2+G3', 'z']);
  });

  it('separates cards that can be used differently now, such as one that used its ability', () => {
    expect(ids(top(many('Grizzly Bears', 3), { ...nothing, offers: (id) => (id === 'G1' ? '' : 'ability 0') }))).toEqual(['G0+G2', 'G1']);
  });

  it('has a place for the attackers of a pile that stays while they are picked', () => {
    const cards = [...many('Grizzly Bears', 3), perm('t', 'Grizzly Bears', undefined, { tapped: true, canAttack: false }), perm('lone', 'Runeclaw Bear')];
    const at = (...picked: string[]) => top(cards, { ...nothing, attackers: new Set(picked) });
    expect(ids(at())).toEqual(['G0+G1+G2+t', '', 'lone']);
    expect(ids(at('G1', 'lone'))).toEqual(['G0+G2+t', 'G1', 'lone']);
    expect(ids(at('G0', 'G1', 'G2'))).toEqual(['t', 'G0+G1+G2', 'lone']);
    for (const x of [at('G1'), at('G0', 'G1', 'G2')]) {
      expect(x.map((y) => y.id)).toEqual(at().map((y) => y.id));
      expect(x.map((y) => placeSize(y).w)).toEqual(at().map((y) => placeSize(y).w));
    }
  });

  it('loses no card, whatever is in use', () => {
    const cards = [...many('Grizzly Bears', 6), ...many('Grizzly Bears', 3, { tapped: true, canAttack: false }, 6), ...many('Raging Goblin', 4, { summoningSick: true })];
    for (let mask = 0; mask < 64; mask++) for (const attack of [false, true]) {
      const picked = new Set(cards.filter((_, i) => mask & (1 << i)).map((p) => p.id));
      const items = top(cards, attack ? { ...nothing, attackers: picked } : { out: picked });
      expect(items.flatMap((x) => x.cards.map((p) => p.id)).sort()).toEqual(cards.map((p) => p.id).sort());
      expect(new Set(items.map((x) => x.id)).size).toBe(items.length);
    }
  });
});

describe('sizes on the wide board', () => {
  const plain = (n: number, attached = 0): BoardItem[] => Array.from({ length: n }, (_, i) => ({ id: `${i}`, cards: [], attached: Array.from({ length: attached }, (_, k) => perm(`${i}-${k}`, 'Pacifism')) }));

  it('fits any number of cards into any space', () => {
    const pile = (x: BoardItem): BoardItem => ({ ...x, part: 'pile' });
    // 'mixed': some places are piles, and only every fourth card has something attached.
    for (const n of [1, 2, 3, 7, 12, 25, 60]) for (const attached of [0, 1, 5, 'mixed'] as const) for (const w of [90, 200, 480, 700, 1500]) for (const h of [60, 90, 150, 300, 500]) {
      const items = attached === 'mixed' ? plain(n).map((x, i) => (i % 4 === 1 ? plain(2, 1)[1]! : i % 3 === 0 ? pile(x) : x)) : plain(n, attached);
      const sizes = items.map(placeSize);
      const { card, show, rows } = fitCards(sizes, w, h, 104);
      const where = `${n} cards (${attached}) in ${w}x${h}: card ${card}, show ${show}, rows ${rows}`;
      expect(card, where).toBeLessThanOrEqual(104);
      expect(rows.reduce((a, b) => a + b, 0), where).toBe(n);
      expect(rowsHeight(sizes, rows, card), where).toBeLessThanOrEqual(h + 0.01);
      let from = 0;
      for (const count of rows) {
        const row = sizes.slice(from, from + count);
        const right = row.map((_, i) => row.slice(0, i).reduce((a, x) => a + (x.w * card + GAP) * show, 0) + row[i]!.w * card);
        expect(Math.max(...right), where).toBeLessThanOrEqual(w + 0.01);
        from += count;
      }
      if (show < 1) expect(card, where).toBeLessThanOrEqual(SMALLEST);
    }
  });

  it('does not give up a second row because one card has something attached', () => {
    const sizes = [...plain(20), ...plain(1, 1)].map(placeSize);
    expect(fitCards(sizes, 900, 176, 104)).toEqual({ card: SMALLEST, show: 1, rows: [13, 8] });
  });

  it('leaves room beside a pile for its tapped cards', () => {
    expect(placeSize({ id: 'x', cards: [], attached: [], part: 'pile' }).w).toBe(PILE_WIDTH);
  });

  it('gives closed zones no space and never uses more than there is', () => {
    const none = { left: [], top: [], bottom: [], right: [] };
    const all: Zone[] = ['left', 'top', 'bottom', 'right'];
    for (let mask = 1; mask < 16; mask++) for (const [w, h] of [[640, 150], [960, 230], [1600, 360]] as const) {
      const open = new Set(all.filter((_, i) => mask & (1 << i)));
      const items = { ...none, ...Object.fromEntries([...open].map((z) => [z, plain(9)])) } as Record<Zone, BoardItem[]>;
      const plan = planField(items, open, w, h, 2);
      for (const z of all) expect(!!plan[z]).toBe(open.has(z));
      const columns = [plan.left, plan.top ?? plan.bottom, plan.right].filter((x) => !!x);
      expect(columns.reduce((a, p) => a + p.width, 0) + 6 * (columns.length - 1)).toBeLessThanOrEqual(w);
      if (plan.top && plan.bottom) expect(plan.top.height + plan.bottom.height + 6).toBe(h);
    }
  });

  it('puts emblems and the like in any zone, and still fits', () => {
    const none = { left: [], top: [], bottom: [], right: [] };
    for (const z of ZONES) for (const chips of [1, 4, 12]) for (const [w, h] of [[640, 150], [1400, 330]] as const) {
      const where = `${chips} in ${z} at ${w}x${h}`;
      const plan = planField({ ...none, [z]: plain(5) }, new Set([z, 'top']), w, h, chips, { ...DEFAULT_LAYOUT, extras: z })[z]!;
      expect(plan.chips, where).toBeGreaterThan(20);
      expect(plan.chips + rowsHeight(plain(5).map(placeSize), plan.rows, plan.card), where).toBeLessThanOrEqual(plan.height);
    }
  });

  it('gives the row with the creatures more room', () => {
    const items = { left: [], top: plain(3), bottom: plain(3), right: [] };
    const sizes = (zone: Zone) => { const p = planField(items, new Set<Zone>(['top', 'bottom']), 1000, 300, 0, { ...DEFAULT_LAYOUT, rules: [{ match: 'creature', zone }, ...DEFAULT_LAYOUT.rules.slice(1)] }); return [p.top!.height, p.bottom!.height]; };
    expect(sizes('top')).toEqual([168, 126]);
    expect(sizes('bottom')).toEqual([126, 168]);
    expect(sizes('left')).toEqual([168, 126]);
  });

  it('lets the columns share the board while nothing is between them', () => {
    const none = { left: [], top: [], bottom: [], right: [] };
    expect(planField({ ...none, right: plain(2) }, new Set<Zone>(['right']), 1000, 300, 0).right!.width).toBe(1000);
    const both = planField({ ...none, left: plain(2), right: plain(2) }, new Set<Zone>(['left', 'right']), 1000, 300, 0);
    expect(both.left!.width + both.right!.width + 6).toBe(1000);
  });

  it('keeps windows next to a card on the screen', () => {
    for (const left of [0, 500, 1180]) for (const top of [0, 300, 700]) for (const above of [false, true]) {
      const p = beside({ left, top, width: 100, height: 140 }, 300, 400, 1280, 800, above);
      expect(p.left).toBeGreaterThanOrEqual(8);
      expect(p.left + 300).toBeLessThanOrEqual(1272);
      expect(p.top).toBeGreaterThanOrEqual(8);
      expect(p.top + 400).toBeLessThanOrEqual(792);
    }
  });
});
