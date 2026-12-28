// Choices between targets: what each option stands for, so that players can click it on the board.
import { describe, expect, it } from 'vitest';
import { getLegalActions, getPlayerView, type GameState } from '../src/index.js';
import { addPermanent, boardCard, freshGame, handCard, play, resolveStack } from './scenario.js';

const LIBRARY = Array<string>(20).fill('Forest');
const lands = (n: number, name: string) => Array<string>(n).fill(name);
const game = (o: Parameters<typeof freshGame>[0]): GameState => freshGame({ p1Library: LIBRARY, p2Library: LIBRARY, ...o });
const name = (s: GameState, id: string) => (s.cardOf[id] ? s.cardDefs[s.cardOf[id]!]!.name : id);
const aims = (s: GameState) => getPlayerView(s, s.pending!.player).pending!.aims!;
/** Casts a creature and lets it enter, which triggers its ability. */
function enter(s: GameState, card: string): GameState {
  const id = handCard(s, 'p1', card);
  return resolveStack(play(s, 'p1', getLegalActions(s, 'p1').find((x) => x.type === 'castSpell' && x.card === id)!).state);
}
/** Picks the option that stands for `id`. */
const aim = (s: GameState, id: string): GameState => play(s, s.pending!.player, { type: 'resolveChoice', choiceId: s.pending!.id, option: aims(s).ids.indexOf(id) }).state;

describe('a choice between targets', () => {
  it('tells which permanent each option is and what asks for it', () => {
    let s = enter(game({ p1Hand: ['Banisher Priest'], p1Board: lands(3, 'Plains'), p2Board: ['Serra Angel', 'Grizzly Bears'] }), 'Banisher Priest');
    expect(aims(s).ids.map((id) => name(s, id))).toEqual(['Serra Angel', 'Grizzly Bears']);
    expect(aims(s).ids).toHaveLength(s.pending!.options!.length);
    expect(aims(s)).toMatchObject({ from: boardCard(s, 'p1', 'Banisher Priest').id });
    expect(aims(s)).not.toHaveProperty('picked');
    s = resolveStack(aim(s, boardCard(s, 'p2', 'Grizzly Bears').id));
    expect(s.players.p2.battlefield.map((x) => name(s, x.id))).toEqual(['Serra Angel']);
  });

  it('is only told to the player who chooses', () => {
    const s = enter(game({ p1Hand: ['Banisher Priest'], p1Board: lands(3, 'Plains'), p2Board: ['Serra Angel', 'Grizzly Bears'] }), 'Banisher Priest');
    expect(getPlayerView(s, 'p1').pending).toHaveProperty('aims');
    for (const viewer of ['p2', null] as const) expect(getPlayerView(s, viewer).pending).not.toHaveProperty('aims');
  });

  it('has an empty target for taking none', () => {
    let s = enter(game({ p1Hand: ['Aerie Auxiliary'], p1Board: [...lands(5, 'Plains'), 'Grizzly Bears', 'Serra Angel'] }), 'Aerie Auxiliary');
    expect(aims(s).ids.at(-1)).toBe('');
    expect(s.pending!.options!.at(-1)).toBe('No target');
    const bears = boardCard(s, 'p1', 'Grizzly Bears').id;
    s = aim(s, bears);
    // The next target remembers the first one, which cannot be picked again.
    expect(aims(s).picked).toEqual([bears]);
    expect(aims(s).ids).not.toContain(bears);
    s = resolveStack(aim(s, ''));
    expect(s.pending).toBeNull();
    expect(boardCard(s, 'p1', 'Grizzly Bears').plus1Counters).toBe(1);
    expect(boardCard(s, 'p1', 'Serra Angel').plus1Counters).toBe(0);
  });

  it('offers every target, however many there are', () => {
    const s0 = game({ p1Hand: ['Banisher Priest'], p1Board: lands(3, 'Plains') });
    for (let i = 0; i < 70; i++) addPermanent(s0, 'p2', 'Grizzly Bears');
    let s = enter(s0, 'Banisher Priest');
    expect(aims(s).ids).toHaveLength(70);
    const last = aims(s).ids.at(-1)!;
    s = resolveStack(aim(s, last));
    expect(s.players.p2.battlefield.some((x) => x.id === last)).toBe(false);
    expect(s.players.p2.battlefield).toHaveLength(69);
  });

  it('tells which target a copied spell has already', () => {
    let s = game({ p1Hand: ['Lightning Bolt', 'Twincast'], p1Board: ['Mountain', 'Island', 'Island'], p2Board: ['Serra Angel'] });
    const angel = boardCard(s, 'p2', 'Serra Angel').id;
    const cast = (card: string, target?: string) => { s = play(s, 'p1', getLegalActions(s, 'p1').find((x) => x.type === 'castSpell' && x.card === handCard(s, 'p1', card) && (!target || x.targets?.[0] === target))!).state; };
    cast('Lightning Bolt', 'p2');
    cast('Twincast');
    while (!s.pending) s = play(s, s.priority!, { type: 'pass' }).state;
    expect(aims(s)).toMatchObject({ now: 'p2', from: s.stack.at(-1)!.id });
    expect(aims(s).ids[0]).toBe('p2');
    // The copy hits its new target, the spell itself the old one.
    s = resolveStack(aim(s, angel));
    expect(boardCard(s, 'p2', 'Serra Angel').damage).toBe(3);
    expect(s.players.p2.life).toBe(17);
  });
});
