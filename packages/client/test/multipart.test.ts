// Cards with several parts in the client: every way to play one is named, and each part is found by its id.
import { describe, expect, it } from 'vitest';
import { getLegalActions, type GameState } from '@magic-tcg/engine';
import { ALL_CARDS } from '@magic-tcg/cards';
import { freshGame } from '../../engine/test/scenario.js';
import { cardName, getDef, otherParts, pictureId } from '../src/cards.js';
import { actionsFor, wayLabel, waysOf } from '../src/choices.js';

const idOf = (start: string): string => ALL_CARDS.find((c) => c.name === start || c.name.startsWith(`${start} // `))!.id;
function labels(name: string, board: string[], where: 'p1Hand' | 'p1Graveyard' = 'p1Hand'): string[] {
  const s: GameState = freshGame({ [where]: [idOf(name)], p1Board: board, p2Board: ['Grizzly Bears', 'Sol Ring', 'Glorious Anthem'] });
  const id = [...s.players.p1.hand, ...s.players.p1.graveyard][0]!;
  return waysOf(actionsFor(getLegalActions(s, 'p1'), id)).map((w) => wayLabel(w.actions[0]!, getDef(idOf(name))));
}
const many = (n: string): string[] => Array<string>(8).fill(n);

describe('cards with several parts', () => {
  it('names each way to play the card', () => {
    expect(labels('Murderous Rider', many('Swamp'))).toEqual(['Cast Murderous Rider {1}{B}{B}', 'Cast Swift End {1}{B}{B} (Adventure)']);
    expect(labels('Wear', [...many('Mountain'), 'Plains'])).toEqual(['Cast Wear {1}{R}', 'Cast Tear {W}', 'Cast Wear // Tear {1}{R}{W} (Fuse)']);
    expect(labels('Boggart Trawler', many('Swamp')).sort()).toEqual(['Cast Boggart Trawler {2}{B}', 'Play Boggart Bog']);
    expect(labels('Mourning Patrol', many('Plains'), 'p1Graveyard')).toEqual(['Cast Morning Apparition {3}{W} (Disturb)']);
    expect(labels('Combat Thresher', many('Plains'))).toEqual(expect.arrayContaining(['Cast Combat Thresher {2}{W} (Prototype)']));
  });
  it('finds a part by its id, with the picture of the right side', () => {
    const waif = idOf('Reckless Waif'), rider = idOf('Murderous Rider');
    expect(cardName(`${waif}#1`)).toBe('Merciless Predator');
    expect(pictureId(`${waif}#1`)).toBe(`${waif}#back`);
    expect(pictureId(`${rider}#1`)).toBe(rider);
    expect(otherParts(getDef(waif)).map((d) => d.name)).toEqual(['Merciless Predator']);
    expect(otherParts(getDef(`${waif}#1`)).map((d) => d.name)).toEqual(['Reckless Waif']);
  });
});
