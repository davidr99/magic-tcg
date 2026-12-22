// The Computer makes use of the parts of a card.
import { describe, expect, it } from 'vitest';
import { applyAction, type Action, type GameState } from '@magic-tcg/engine';
import { ALL_CARDS, chooseBotAction } from '../src/index.js';
import { freshGame } from '../../engine/test/scenario.js';

const idOf = (start: string): string => ALL_CARDS.find((c) => c.name === start || c.name.startsWith(`${start} // `))!.id;
const lib = Array<string>(25).fill('Mountain');
const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
/** What the Computer does with the rest of its main phase. */
function mainPhase(s: GameState): Action[] {
  const done: Action[] = [];
  for (let i = 0; i < 40 && s.activePlayer === 'p1' && s.step === 'main1' && s.phase === 'play'; i++) {
    const p = s.pending?.player ?? s.priority!;
    const a = chooseBotAction(s, p, 'hard')!;
    if (p === 'p1') done.push(a);
    const r = applyAction(s, p, a);
    if (!r.ok) throw new Error(r.error);
    s = r.state;
  }
  return done;
}

describe('the Computer', () => {
  it('uses the Adventure as removal', () => {
    const s = freshGame({ p1Hand: [idOf('Murderous Rider')], p1Board: many(3, 'Swamp'), p2Board: ['Serra Angel'], p1Library: lib, p2Library: lib });
    expect(mainPhase(s)[0]).toMatchObject({ type: 'castSpell', face: 1 });
  });
  it('plays a modal card as a land when short of lands, and keeps it as a spell later', () => {
    const early = freshGame({ p1Hand: [idOf('Boggart Trawler')], p1Board: ['Swamp'], p1Library: lib, p2Library: lib });
    expect(mainPhase(early)).toContainEqual(expect.objectContaining({ type: 'playLand', face: 1 }));
    const late = freshGame({ p1Hand: [idOf('Boggart Trawler')], p1Board: many(6, 'Swamp'), p1Library: lib, p2Library: lib });
    const did = mainPhase(late);
    expect(did.some((a) => a.type === 'playLand')).toBe(false);
    expect(did.some((a) => a.type === 'castSpell')).toBe(true);
  });
  it('levels up, gains Class levels and casts prepared spells', () => {
    const level = freshGame({ p1Board: ['Student of Warfare', ...many(4, 'Plains')], p1Library: lib, p2Library: lib });
    expect(mainPhase(level).filter((a) => a.type === 'activateAbility').length).toBeGreaterThanOrEqual(2);
    const cls = freshGame({ p1Board: ['Wizard Class', ...many(3, 'Island')], p1Library: lib, p2Library: lib });
    expect(mainPhase(cls).some((a) => a.type === 'activateAbility')).toBe(true);
    const prep = freshGame({ p1Hand: [idOf('Campus Composer')], p1Board: many(9, 'Island'), p1Library: lib, p2Library: lib });
    expect(mainPhase(prep).filter((a) => a.type === 'castSpell').map((a) => (a as { face?: number }).face)).toEqual([undefined, 1]);
  });
  it('casts from the graveyard with disturb and plays Sagas', () => {
    const dis = freshGame({ p1Graveyard: [idOf('Mourning Patrol')], p1Board: many(4, 'Plains'), p1Library: lib, p2Library: lib });
    expect(mainPhase(dis)).toContainEqual(expect.objectContaining({ type: 'castSpell', face: 1 }));
    const saga = freshGame({ p1Hand: ['History of Benalia'], p1Board: many(3, 'Plains'), p1Library: lib, p2Library: lib });
    expect(mainPhase(saga).some((a) => a.type === 'castSpell')).toBe(true);
  });
});
