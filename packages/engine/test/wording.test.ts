// Cards whose text was once misread: what "it", "that creature", "other" and "if you didn't" refer to.
import { describe, expect, it } from 'vitest';
import { effectivePower, effectiveToughness, getLegalActions, type Action, type GameState, type Permanent } from '../src/index.js';
import { freshGame, handCard, play } from './scenario.js';

const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lands = [...many(5, 'Swamp'), ...many(5, 'Island'), ...many(5, 'Plains'), ...many(5, 'Mountain'), ...many(5, 'Forest')];
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]!.name;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id));
const find = (s: GameState, name: string, p: 'p1' | 'p2' = 'p1'): Permanent => s.players[p].battlefield.find((x) => nameOf(s, x.id) === name)!;
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;

/** Lets everything resolve; `say` answers yes/no questions and `pick` chooses cards. */
function settle(s: GameState, say = true, pick?: string): GameState {
  for (let i = 0; i < 80 && s.phase === 'play' && (s.pending || s.stack.length); i++) {
    const c = s.pending;
    if (!c) { s = play(s, s.priority!, { type: 'pass' }).state; continue; }
    const cards = (c.candidates ?? []).filter((x) => !pick || nameOf(s, x.instanceId) === pick);
    s = play(s, c.player, {
      type: 'resolveChoice', choiceId: c.id,
      ...(c.kind === 'cards' ? { selected: say ? cards.slice(0, Math.max(1, c.min ?? 0)).map((x) => x.instanceId) : (c.candidates ?? []).slice(0, c.min ?? 0).map((x) => x.instanceId) } : c.kind === 'option' ? { option: 0 } : { yes: say }),
    }).state;
  }
  return s;
}
type Aim = { at?: string; say?: boolean; pick?: string; how?: (a: Action) => boolean };
function act(s: GameState, type: Action['type'], id: string, { at, say, pick, how }: Aim = {}): GameState {
  const a = getLegalActions(s, 'p1').find((x) => x.type === type && ('card' in x ? x.card === id : 'permanent' in x && x.permanent === id) && (!at || JSON.stringify(x).includes(`"${at}"`)) && (!how || how(x)));
  if (!a) throw new Error(`no ${type} for ${nameOf(s, id)}`);
  return settle(play(s, 'p1', a).state, say, pick);
}
const cast = (s: GameState, name: string, aim?: Aim): GameState => act(s, 'castSpell', handCard(s, 'p1', name), aim);
const top = (...cards: string[]): string[] => [...cards, ...many(20, 'Mountain')];

describe('other than the ones already spoken of', () => {
  it('the target of Phalanx Tactics does not get the bonus for the others', () => {
    let s = freshGame({ p1Hand: ['Phalanx Tactics'], p1Board: [...lands, 'Grizzly Bears', 'Hill Giant'] });
    s = cast(s, 'Phalanx Tactics', { at: find(s, 'Grizzly Bears').id });
    expect([size(s, find(s, 'Grizzly Bears')), size(s, find(s, 'Hill Giant'))]).toEqual(['4/3', '4/4']);
  });
  it("In Oketra's Name gives Zombies only the first bonus", () => {
    let s = freshGame({ p1Hand: ["In Oketra's Name"], p1Board: [...lands, 'Scathe Zombies', 'Hill Giant'] });
    s = cast(s, "In Oketra's Name");
    expect([size(s, find(s, 'Scathe Zombies')), size(s, find(s, 'Hill Giant'))]).toEqual(['4/3', '4/4']);
  });
  it('Martial Coup spares its own Soldiers', () => {
    let s = freshGame({ p1Hand: ['Martial Coup'], p1Board: [...lands, 'Hill Giant'], p2Board: ['Craw Wurm'] });
    s = cast(s, 'Martial Coup', { how: (a) => 'x' in a && a.x === 5 });
    expect(s.players.p1.battlefield.filter((x) => x.isToken)).toHaveLength(5);
    expect([find(s, 'Hill Giant'), find(s, 'Craw Wurm', 'p2')]).toEqual([undefined, undefined]);
  });
});

describe('that creature is never the card itself', () => {
  it.each([['Grizzly Bears', 1], ['Elite Vanguard', 2]] as const)('Elder Cathar gives %s %i counters', (who, n) => {
    let s = freshGame({ p1Hand: ['Murder'], p1Board: [...lands, 'Elder Cathar', who] });
    s = cast(s, 'Murder', { at: find(s, 'Elder Cathar').id, pick: who });
    expect(find(s, who).plus1Counters).toBe(n);
  });
  it.each([['Grizzly Bears', 0], ['Elite Vanguard', 1]] as const)('Falkenrath Aristocrat looks at the sacrificed %s', (who, n) => {
    let s = freshGame({ p1Board: [...lands, 'Falkenrath Aristocrat', who] });
    s = act(s, 'activateAbility', find(s, 'Falkenrath Aristocrat').id, { pick: who });
    expect(find(s, who)).toBeUndefined();
    expect(find(s, 'Falkenrath Aristocrat').plus1Counters).toBe(n);
  });
});

it('Doomgape gains life equal to the toughness of the creature that was sacrificed', () => {
  let s = freshGame({ active: 'p2', step: 'end', p1Board: ['Doomgape', 'Hill Giant'], p1Library: top(), p2Library: top() });
  for (let i = 0; i < 20 && !(s.activePlayer === 'p1' && !s.stack.length && !s.pending && s.step !== 'upkeep'); i++) s = s.pending || s.stack.length ? settle(s, true, 'Hill Giant') : play(s, s.priority!, { type: 'pass' }).state;
  expect([find(s, 'Hill Giant'), s.players.p1.life]).toEqual([undefined, 23]);
});

describe('cards that were or were not taken', () => {
  it.each([[true, 0], [false, 1]] as const)('Rosecot Knight gets its counter only without a card, taking one: %s', (say, n) => {
    let s = freshGame({ p1Hand: ['Rosecot Knight'], p1Board: lands, p1Library: top('Sol Ring') });
    s = cast(s, 'Rosecot Knight', { say });
    expect(find(s, 'Rosecot Knight').plus1Counters).toBe(n);
  });
  it.each([[true, 16], [false, 20]] as const)('Sorin the Mirthless costs life only for a card that was taken: %s', (say, life) => {
    let s = freshGame({ p1Board: [...lands, 'Sorin the Mirthless'], p1Library: top('Hill Giant') });
    find(s, 'Sorin the Mirthless').counters = { loyalty: 4 };
    s = act(s, 'activateAbility', find(s, 'Sorin the Mirthless').id, { say });
    expect(s.players.p1.life).toBe(life);
  });
  it('Treasure Hunt also takes the nonland card it stops at', () => {
    let s = freshGame({ p1Hand: ['Treasure Hunt'], p1Board: lands, p1Library: ['Island', 'Island', 'Hill Giant', ...many(5, 'Forest')] });
    s = cast(s, 'Treasure Hunt');
    expect(names(s, s.players.p1.hand).sort()).toEqual(['Hill Giant', 'Island', 'Island']);
  });
  it('Grave Consequences counts each graveyard for its own player', () => {
    let s = freshGame({ p1Hand: ['Grave Consequences'], p1Board: lands, p1Graveyard: ['Hill Giant'], p2Graveyard: many(3, 'Hill Giant'), p1Library: top() });
    s = cast(s, 'Grave Consequences', { say: false });
    expect([s.players.p1.life, s.players.p2.life]).toEqual([19, 17]);
  });
  it('Commune with Lava lets the exiled cards be played', () => {
    let s = freshGame({ p1Hand: ['Commune with Lava'], p1Board: lands, p1Library: top('Hill Giant') });
    s = cast(s, 'Commune with Lava', { how: (a) => 'x' in a && a.x === 1 });
    const giant = s.players.p1.exile.find((id) => nameOf(s, id) === 'Hill Giant')!;
    expect(getLegalActions(s, 'p1').some((a) => a.type === 'castSpell' && a.card === giant)).toBe(true);
  });
});

it('Glory works from the graveyard', () => {
  const s = freshGame({ p1Board: [...lands, 'Hill Giant'], p1Graveyard: ['Glory'] });
  expect(getLegalActions(s, 'p1').some((a) => a.type === 'activateAbility' && nameOf(s, a.permanent) === 'Glory')).toBe(true);
});
