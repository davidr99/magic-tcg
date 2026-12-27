// Cards in exile that go with a permanent: what the view says about them, and when that ends.
import { describe, expect, it } from 'vitest';
import { getLegalActions, getPlayerView, type GameState, type PlayerId } from '../src/index.js';
import { boardCard, freshGame, handCard, play, resolveStack } from './scenario.js';

const LIBRARY = Array<string>(20).fill('Forest');
const lands = (n: number, name: string) => Array<string>(n).fill(name);
const game = (o: Parameters<typeof freshGame>[0]): GameState => freshGame({ p1Library: LIBRARY, p2Library: LIBRARY, ...o });
const name = (s: GameState, id: string) => s.cardDefs[s.cardOf[id]!]!.name;
/** What each permanent of p1 holds, as `viewer` sees it. */
const holds = (s: GameState, viewer: PlayerId | null = 'p2') => {
  const v = getPlayerView(s, viewer);
  return Object.fromEntries(v.players.p1.battlefield.filter((x) => x.holds).map((x) => [name(s, x.id), x.holds!.map((c) => v.defs[c.cardId]?.name)]));
};
/** Casts a card, from the hand or from exile, and lets it and what it triggers resolve. */
function cast(s: GameState, card: string, target?: string): GameState {
  const a = getLegalActions(s, 'p1').find((x) => x.type === 'castSpell' && x.card === card && (!target || x.targets?.[0] === target));
  if (!a) throw new Error(`cannot cast ${name(s, card)}`);
  return settle(play(s, 'p1', a).state);
}
function settle(state: GameState): GameState {
  let s = state;
  for (let i = 0; i < 20 && (s.pending || s.stack.length); i++) {
    if (!s.pending) { s = resolveStack(s); continue; }
    const p = s.pending;
    const pick = (p.candidates ?? []).slice(0, Math.max(1, p.min ?? 1)).map((c) => c.instanceId);
    s = play(s, p.player, { type: 'resolveChoice', choice: pick } as never).state;
  }
  return s;
}

describe('cards held in exile', () => {
  it('go with the permanent that exiled them until it leaves', () => {
    let s = game({ p1Hand: ['Banisher Priest', 'Murder'], p1Board: [...lands(3, 'Plains'), ...lands(3, 'Swamp')], p2Board: ['Serra Angel'] });
    expect(holds(s)).toEqual({});
    s = cast(s, handCard(s, 'p1', 'Banisher Priest'));
    expect(holds(s)).toEqual({ 'Banisher Priest': ['Serra Angel'] });
    expect(holds(s, 'p1')).toEqual(holds(s));
    s = cast(s, handCard(s, 'p1', 'Murder'), boardCard(s, 'p1', 'Banisher Priest').id);
    expect(holds(s)).toEqual({});
    expect(boardCard(s, 'p2', 'Serra Angel')).toBeTruthy();
  });

  it('are also told for Oblivion Ring and for a card taken from the hand', () => {
    let s = game({ p1Hand: ['Oblivion Ring'], p1Board: lands(3, 'Plains'), p2Board: ['Serra Angel'] });
    s = cast(s, handCard(s, 'p1', 'Oblivion Ring'));
    expect(holds(s)).toEqual({ 'Oblivion Ring': ['Serra Angel'] });
    s = game({ p1Board: ['Kitesail Freebooter'], p2Exile: ['Shock'] });
    boardCard(s, 'p1', 'Kitesail Freebooter').handUntilLeaves = [s.players.p2.exile[0]!];
    expect(holds(s)).toEqual({ 'Kitesail Freebooter': ['Shock'] });
  });

  it('stay secret while they lie face down', () => {
    const s = game({ p1Board: ['Windbrisk Heights'], p1Exile: ['Shivan Dragon'] });
    const card = s.players.p1.exile[0]!;
    s.linked = { [s.players.p1.battlefield[0]!.id]: [card] };
    s.veiled = { [card]: 'p1' };
    expect(holds(s, 'p1')).toEqual({ 'Windbrisk Heights': ['Shivan Dragon'] });
    for (const viewer of ['p2', null] as const) {
      expect(holds(s, viewer)['Windbrisk Heights']).toHaveLength(1);
      expect(JSON.stringify(getPlayerView(s, viewer))).not.toContain('Shivan');
    }
  });

  it('are not told twice when they wait to be cast later', () => {
    const s = game({ p1Board: ['Oblivion Ring'], p1Exile: ['Rift Bolt'] });
    const card = s.players.p1.exile[0]!;
    s.linked = { [s.players.p1.battlefield[0]!.id]: [card] };
    s.players.p1.aside = { [card]: { how: 'suspended', time: 1 } as never };
    expect(holds(s)).toEqual({});
  });

  it('are no longer held once they were cast, even if they are exiled again', () => {
    let s = game({ p1Hand: ['Hostage Taker', 'Swords to Plowshares', 'Murder'], p1Board: [...lands(4, 'Island'), ...lands(7, 'Swamp'), 'Plains'], p2Board: ['Grizzly Bears'] });
    s = cast(s, handCard(s, 'p1', 'Hostage Taker'));
    expect(holds(s)).toEqual({ 'Hostage Taker': ['Grizzly Bears'] });
    const bears = s.players.p2.exile[0]!;
    s = cast(s, bears);
    expect(boardCard(s, 'p1', 'Grizzly Bears').id).toBe(bears);
    s = cast(s, handCard(s, 'p1', 'Swords to Plowshares'), bears);
    expect(s.players.p2.exile).toContain(bears);
    expect(holds(s)).toEqual({});
    s = cast(s, handCard(s, 'p1', 'Murder'), boardCard(s, 'p1', 'Hostage Taker').id);
    expect(s.players.p2.exile).toContain(bears);
    expect(s.players.p2.battlefield).toEqual([]);
  });
});
