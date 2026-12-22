// How named ways of casting work together with copies, zone changes, continuous effects and other rules.
import { describe, expect, it } from 'vitest';
import { FACE_DOWN_WAY, effectivePower, effectiveToughness, getLegalActions, getPlayerView, type Action, type GameState, type Permanent } from '../src/index.js';
import { addPermanent, cardId, freshGame, handCard, play } from './scenario.js';

type Cast = Extract<Action, { type: 'castSpell' }>;
const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = many(20, 'Mountain');
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]!.name;
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
const castsOf = (s: GameState, id: string): Cast[] => getLegalActions(s, 'p1').filter((a): a is Cast => a.type === 'castSpell' && a.card === id);

function settle(s: GameState): GameState {
  for (let i = 0; i < 80 && s.phase === 'play' && (s.pending || s.stack.length); i++) {
    const c = s.pending;
    if (c) s = play(s, c.player, { type: 'resolveChoice', choiceId: c.id, ...(c.kind === 'cards' ? { selected: c.candidates!.slice(0, Math.max(1, c.min ?? 0)).map((x) => x.instanceId) } : c.kind === 'option' ? { option: 0 } : { yes: true }) }).state;
    else s = play(s, s.priority!, { type: 'pass' }).state;
  }
  return s;
}
function cast(s: GameState, name: string, how: (a: Cast) => boolean = () => true): GameState {
  const a = castsOf(s, handCard(s, 'p1', name)).find(how);
  if (!a) throw new Error(`cannot cast ${name}`);
  return settle(play(s, 'p1', a).state);
}
const faceDown = (s: GameState): Permanent => s.players.p1.battlefield.find((x) => x.faceDown)!;

describe('face-down permanents and other rules', () => {
  const start = (...hand: string[]) => cast(freshGame({ p1Hand: ['Grim Haruspex', ...hand], p1Board: [...many(5, 'Swamp'), ...many(5, 'Island'), ...many(3, 'Plains')], p1Library: lib, p2Library: lib }), 'Grim Haruspex', (a) => a.way === FACE_DOWN_WAY);

  it('a token copy of a face-down creature is a plain 2/2 that gives nothing away', () => {
    const before = start('Cackling Counterpart');
    const down = faceDown(before);
    const s = cast(before, 'Cackling Counterpart', (a) => a.targets?.[0] === down.id);
    const token = s.players.p1.battlefield.find((x) => x.isToken)!;
    expect(size(s, token)).toBe('2/2');
    expect(s.cardDefs[s.cardOf[token.id]!]!.triggers ?? []).toEqual([]);
    expect(JSON.stringify(getPlayerView(s, 'p2'))).not.toContain(cardId('Grim Haruspex'));
  });

  it('exiled and returned, it comes back face up', () => {
    const before = start('Cloudshift');
    const s = cast(before, 'Cloudshift', (a) => a.targets?.[0] === faceDown(before).id);
    const back = s.players.p1.battlefield.at(-1)!;
    expect([nameOf(s, back.id), back.faceDown, back.trueCard]).toEqual(['Grim Haruspex', undefined, undefined]);
  });

  it('bonuses from other permanents apply face down and face up', () => {
    let s = start();
    addPermanent(s, 'p1', 'Glorious Anthem');
    expect(size(s, faceDown(s))).toBe('3/3');
    s = play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'special' && a.how === 'faceUp')!).state;
    expect(size(s, s.players.p1.battlefield.find((x) => nameOf(s, x.id) === 'Grim Haruspex')!)).toBe('4/3');
  });
});

describe('ways of casting and other permissions', () => {
  it('optional costs may be paid for a card an effect lets you cast from exile', () => {
    const s = freshGame({ p1Hand: ["Light 'Em Up"], p1Board: [...many(4, 'Mountain'), 'Craw Wurm'], p2Board: ['Craw Wurm'], p1Library: lib, p2Library: lib });
    const id = handCard(s, 'p1', "Light 'Em Up");
    s.players.p1.hand = [];
    s.players.p1.exile.push(id);
    (s.players.p1.playable ??= []).push({ id, until: s.turn });
    const theirs = s.players.p2.battlefield[0]!.id;
    const done = settle(play(s, 'p1', castsOf(s, id).find((a) => a.extra?.includes('Casualty') && a.targets?.[0] === theirs)!).state);
    // The spell and its copy: 2 damage each kill the 6/4.
    expect(done.players.p2.battlefield.length).toBe(0);
    expect([done.players.p1.exile.includes(id), done.players.p1.playable?.some((x) => x.id === id) ?? false, done.players.p1.graveyard.includes(id)]).toEqual([false, false, true]);
  });

  it('a card cast free by an effect still pays its optional costs', () => {
    const s = freshGame({ p1Hand: ["Light 'Em Up"], p1Board: ['Craw Wurm'], p2Board: ['Craw Wurm'], p1Library: lib, p2Library: lib });
    const id = handCard(s, 'p1', "Light 'Em Up");
    s.players.p1.hand = [];
    s.players.p1.exile.push(id);
    (s.players.p1.playable ??= []).push({ id, until: s.turn, free: true });
    expect(castsOf(s, id).some((a) => !a.extra)).toBe(true);
    const done = settle(play(s, 'p1', castsOf(s, id).find((a) => a.extra?.includes('Casualty') && a.targets?.[0] === s.players.p2.battlefield[0]!.id)!).state);
    expect(done.players.p1.battlefield.length).toBe(0);
    expect(done.players.p2.battlefield.length).toBe(0);
  });

  it('what was sacrificed for the cost still counts', () => {
    const s = cast(freshGame({ p1Hand: ['Fling'], p1Board: [...many(2, 'Mountain'), 'Craw Wurm'], p1Library: lib, p2Library: lib }), 'Fling', (a) => a.targets?.[0] === 'p2');
    expect(s.players.p2.life).toBe(14);
  });

  it('"each player may discard their hand and draw seven cards" is one choice for each player', () => {
    const s = cast(freshGame({ p1Hand: ["Raphael's Technique", 'Fling'], p2Hand: ['Fling', 'Fling'], p1Board: many(6, 'Mountain'), p1Library: lib, p2Library: lib }), "Raphael's Technique", (a) => !a.way);
    expect([s.players.p1.hand.length, s.players.p2.hand.length, s.players.p1.graveyard.length, s.players.p2.graveyard.length]).toEqual([7, 7, 2, 2]);
  });

  it('Wings of Hubris: the creature is sacrificed at end of turn, though the Equipment is long gone', () => {
    let s = freshGame({ p1Board: ['Craw Wurm', 'Wings of Hubris'], p1Library: lib, p2Library: lib });
    const [wurm, wings] = s.players.p1.battlefield;
    wings!.attachedTo = wurm!.id;
    wurm!.attachments.push(wings!.id);
    s = settle(play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility' && a.permanent === wings!.id)!).state);
    expect(s.players.p1.battlefield.map((x) => nameOf(s, x.id))).toEqual(['Craw Wurm']);
    for (let i = 0; i < 40 && s.activePlayer === 'p1'; i++) s = s.pending || s.stack.length ? settle(s) : play(s, s.priority!, { type: 'pass' }).state;
    expect(s.players.p1.battlefield.length).toBe(0);
  });
});
