// The wide board: which zone a card goes to, and that everything fits.
import { describe, expect, it } from 'vitest';
import type { CardDef, PermanentView, PlayerSideView } from '@magic-tcg/engine';
import { ALL_CARDS } from '@magic-tcg/cards';
import { DEFAULT_LAYOUT, GAP, PLACE_WIDTH, SMALLEST, ZONES, arrange, beside, fitCards, placeHeight, planField, rowsHeight, type BoardItem, type Zone } from '../src/layout.js';

const byName = new Map(ALL_CARDS.map((c) => [c.name, c]));
const defs = new Map(ALL_CARDS.map((c) => [c.id, c]));
const def = (id: string): CardDef | undefined => defs.get(id);
const perm = (id: string, name: string, attachedTo?: string) => ({ id, cardId: byName.get(name)!.id, attachments: [], ...(attachedTo ? { attachedTo } : {}) }) as unknown as PermanentView;
const side = (battlefield: PermanentView[], more: Partial<PlayerSideView> = {}) => ({ battlefield, exile: [], graveyard: [], ...more }) as unknown as PlayerSideView;
const ids = (items: BoardItem[]) => items.map((x) => x.id);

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
    expect(a.top.map((x) => [x.id, x.attached.map((p) => p.id)])).toEqual([['elf', ['boots', 'nested']]]);
    expect(ids(a.left)).toEqual(['loose']);
    expect(b.top.map((x) => [x.id, x.attached.map((p) => p.id)])).toEqual([['theirs', ['pacifism']]]);
    expect(ZONES.flatMap((z) => [...a[z], ...b[z]]).flatMap((x) => [x.id, ...x.attached.map((p) => p.id)]).sort()).toEqual(all.map((p) => p.id).sort());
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

  it('puts equal cards next to each other', () => {
    const names = ['Forest', 'Mountain', 'Forest', 'Island', 'Mountain'];
    const s = side(names.map((n, i) => perm(`${n}${i}`, n)));
    expect(ids(arrange(s, s.battlefield, def).bottom).map((x) => x.replace(/\d/, ''))).toEqual(['Forest', 'Forest', 'Island', 'Mountain', 'Mountain']);
  });

  it('has a rule for every kind of permanent', () => {
    const matches = DEFAULT_LAYOUT.rules.map((r) => r.match);
    for (const type of ['creature', 'planeswalker', 'land', 'artifact', 'enchantment', 'suspended', 'foretold', 'plotted', 'warped', 'rebound']) expect(matches).toContain(type);
  });
});

describe('sizes on the wide board', () => {
  const plain = (n: number, attached = 0): BoardItem[] => Array.from({ length: n }, (_, i) => ({ id: `${i}`, attached: Array.from({ length: attached }, (_, k) => perm(`${i}-${k}`, 'Pacifism')) }));

  it('fits any number of cards into any space', () => {
    // 'mixed': only every fourth card has something attached.
    for (const n of [1, 2, 3, 7, 12, 25, 60]) for (const attached of [0, 1, 5, 'mixed'] as const) for (const w of [90, 200, 480, 700, 1500]) for (const h of [60, 90, 150, 300, 500]) {
      const items = attached === 'mixed' ? plain(n).map((x, i) => (i % 4 === 1 ? plain(2, 1)[1]! : x)) : plain(n, attached);
      const { card, overlap } = fitCards(items.map(placeHeight), w, h, 104);
      const step = card * PLACE_WIDTH + GAP - overlap;
      const where = `${n} cards (${attached}) in ${w}x${h}: card ${card}, overlap ${overlap}`;
      expect(card, where).toBeLessThanOrEqual(104);
      // As the browser wraps them: a row takes places while they fit, each with its gap and overlap.
      const perRow = Math.max(1, 1 + Math.floor((w - card * PLACE_WIDTH) / Math.max(0.01, step)));
      expect(card * PLACE_WIDTH, where).toBeLessThanOrEqual(w);
      expect(rowsHeight(items.map(placeHeight), perRow, card), where).toBeLessThanOrEqual(h + 0.01);
      if (overlap) expect(card, where).toBeLessThanOrEqual(SMALLEST);
    }
  });

  it('does not give up a second row because one card has something attached', () => {
    const heights = [...plain(20), ...plain(1, 1)].map(placeHeight);
    expect(fitCards(heights, 900, 176, 104)).toEqual({ card: SMALLEST, overlap: 0 });
  });

  it('gives closed zones no space and never uses more than there is', () => {
    const none = { left: [], top: [], bottom: [], right: [] };
    const all: Zone[] = ['left', 'top', 'bottom', 'right'];
    for (let mask = 1; mask < 16; mask++) for (const [w, h] of [[640, 150], [960, 230], [1600, 360]] as const) {
      const open = new Set(all.filter((_, i) => mask & (1 << i)));
      const items = { ...none, ...Object.fromEntries([...open].map((z) => [z, plain(9)])) } as Record<Zone, BoardItem[]>;
      const plan = planField(items, open, w, h, 2, 'right');
      for (const z of all) expect(!!plan[z]).toBe(open.has(z));
      const columns = [plan.left, plan.top ?? plan.bottom, plan.right].filter((x) => !!x);
      expect(columns.reduce((a, p) => a + p.width, 0) + 6 * (columns.length - 1)).toBeLessThanOrEqual(w);
      if (plan.top && plan.bottom) expect(plan.top.height + plan.bottom.height + 6).toBe(h);
    }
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
