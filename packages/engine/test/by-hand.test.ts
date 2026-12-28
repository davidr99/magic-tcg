// Automatic payment turned off: nothing is tapped for the player, and the game says what each action still costs.
import { describe, expect, it } from 'vitest';
import { getLegalActions, getPlayerView, applyAction, type Action, type GameState, type PlayerId, type ToPay } from '../src/index.js';
import { boardCard, freshGame, handCard, play } from './scenario.js';

const LIBRARY = Array<string>(20).fill('Mountain');
const auto = (o: Parameters<typeof freshGame>[0]): GameState => freshGame({ p1Library: LIBRARY, p2Library: LIBRARY, ...o });
const off = (s: GameState, p: PlayerId = 'p1'): GameState => play(s, p, { type: 'autoPay', on: false }).state;
const game = (o: Parameters<typeof freshGame>[0]): GameState => off(auto(o));
const tap = (s: GameState, name: string, mana: string, p: PlayerId = 'p1'): GameState =>
  play(s, p, getLegalActions(s, p).find((a) => a.type === 'tapForMana' && a.mana === mana && s.cardDefs[s.cardOf[a.permanent]!]!.name === name)!).state;
type Cast = Extract<Action, { type: 'castSpell' }>;
const casts = (s: GameState, name: string, p: PlayerId = 'p1'): Cast[] => getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && s.cardDefs[s.cardOf[a.card]!]!.name === name);
const owed = (s: GameState, name: string, p: PlayerId = 'p1'): ToPay | undefined => casts(s, name, p)[0]!.toPay;
const cast = (s: GameState, name: string, p: PlayerId = 'p1'): GameState => play(s, p, casts(s, name, p)[0]!).state;
const tapped = (s: GameState, p: PlayerId = 'p1'): string[] => s.players[p].battlefield.filter((x) => x.tapped).map((x) => s.cardDefs[s.cardOf[x.id]!]!.name).sort();
const failure = (s: GameState, p: PlayerId, a: Action): string => { const r = applyAction(s, p, a); return r.ok ? 'allowed' : r.error; };

describe('paying by hand', () => {
  it('can be turned on and off at any time, and only its player is told', () => {
    let s = off(auto({ p1Board: ['Forest'] }), 'p2');
    expect(s.priority).toBe('p1');
    expect([getPlayerView(s, 'p2').players.p2.paysByHand, getPlayerView(s, 'p1').players.p2.paysByHand]).toEqual([true, undefined]);
    s = play(s, 'p2', { type: 'autoPay', on: true }).state;
    expect(s.players.p2.paysByHand).toBeUndefined();
  });

  it('a card can be cast once enough mana was tapped for, and nothing else is tapped', () => {
    let s = game({ p1Board: ['Island', 'Island', 'Mountain'], p1Hand: ['Diamond Mare'] });
    expect(owed(s, 'Diamond Mare')).toEqual({ cost: '{2}', short: true });
    expect(failure(s, 'p1', casts(s, 'Diamond Mare')[0]!)).toMatch(/Not enough mana/);
    s = tap(s, 'Island', 'U');
    expect(owed(s, 'Diamond Mare')).toEqual({ cost: '{2}', short: true });
    s = tap(s, 'Mountain', 'R');
    expect(owed(s, 'Diamond Mare')).toBeUndefined();
    s = cast(s, 'Diamond Mare');
    expect([tapped(s), s.players.p1.mana]).toEqual([['Island', 'Mountain'], undefined]);
  });

  it('what cannot be paid at all is not offered', () => {
    const s = game({ p1Board: ['Island'], p1Hand: ['Diamond Mare', 'Shock'] });
    expect([casts(s, 'Diamond Mare'), casts(s, 'Shock')]).toEqual([[], []]);
    // The Island cannot give red, so tapping it does not help Shock; tapping the wrong land takes a card away.
    const t = tap(game({ p1Board: ['Izzet Guildgate'], p1Hand: ['Shock'] }), 'Izzet Guildgate', 'U');
    expect(casts(t, 'Shock')).toEqual([]);
  });

  it('abilities and special actions work the same way', () => {
    let s = game({ p1Board: ['Mountain', 'Mountain', 'Shivan Dragon'] });
    const breathe = () => getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility') as Extract<Action, { type: 'activateAbility' }>;
    expect(breathe().toPay).toEqual({ cost: '{R}', short: true });
    expect(failure(s, 'p1', breathe())).toMatch(/Not enough mana/);
    s = tap(s, 'Mountain', 'R');
    expect(breathe().toPay).toBeUndefined();
    s = play(s, 'p1', breathe()).state;
    expect(tapped(s)).toEqual(['Mountain']);
  });

  it('each X says what it costs', () => {
    let s = game({ p1Board: ['Mountain', 'Mountain', 'Mountain'], p1Hand: ['Blaze'] });
    const xs = () => [...new Map(casts(s, 'Blaze').map((a) => [a.x, a.toPay?.cost ?? 'paid']))];
    expect(xs()).toEqual([[1, '{1}{R}'], [2, '{2}{R}']]);
    s = tap(tap(s, 'Mountain', 'R'), 'Mountain', 'R');
    expect(xs()).toEqual([[1, 'paid'], [2, '{2}{R}']]);
  });

  it('creatures can still pay for convoke', () => {
    let s = game({ p1Board: ['Plains', 'Plains', 'Grizzly Bears', 'Grizzly Bears', 'Grizzly Bears'], p1Hand: ['Conclave Tribunal'], p2Board: ['Craw Wurm'] });
    expect(owed(s, 'Conclave Tribunal')).toEqual({ cost: '{3}{W}', short: true });
    s = tap(s, 'Plains', 'W');
    expect(owed(s, 'Conclave Tribunal')).toEqual({ cost: '{3}{W}' });
    expect(tapped(cast(s, 'Conclave Tribunal'))).toEqual(['Grizzly Bears', 'Grizzly Bears', 'Grizzly Bears', 'Plains']);
    s = tap(s, 'Plains', 'W');
    expect(tapped(cast(s, 'Conclave Tribunal'))).toEqual(['Grizzly Bears', 'Grizzly Bears', 'Plains', 'Plains']);
  });

  it('cards in the graveyard can still pay for delve', () => {
    const s = tap(game({ p1Board: ['Island', 'Island'], p1Hand: ['Treasure Cruise'], p1Graveyard: Array<string>(7).fill('Shock') }), 'Island', 'U');
    expect(owed(s, 'Treasure Cruise')).toEqual({ cost: '{7}{U}' });
    const asked = cast(s, 'Treasure Cruise');
    const done = asked.pending ? play(asked, 'p1', { type: 'resolveChoice', choiceId: asked.pending.id, selected: asked.pending.candidates!.map((c) => c.instanceId) }).state : asked;
    expect([tapped(done), done.players.p1.exile.length]).toEqual([['Island'], 7]);
  });

  it('a tax on attacking has to be tapped for first', () => {
    let s = game({ p1Board: ['Island', 'Island', 'Grizzly Bears'], p2Board: ['Propaganda'] });
    while (s.step !== 'declareAttackers') s = play(s, s.priority!, { type: 'pass' }).state;
    const attack: Action = { type: 'declareAttackers', attackers: [boardCard(s, 'p1', 'Grizzly Bears').id] };
    expect(failure(s, 'p1', attack)).toBe('Attacking with these creatures costs {2}: tap for the mana first');
    s = play(tap(tap(s, 'Island', 'U'), 'Island', 'U'), 'p1', attack).state;
    expect([s.players.p2.life, s.players.p1.mana, tapped(s)]).toEqual([18, undefined, ['Grizzly Bears', 'Island', 'Island']]);
  });

  it('the game still waits for a player who could respond after tapping', () => {
    let s = auto({ p1Board: ['Forest', 'Forest'], p1Hand: ['Grizzly Bears'], p2Board: ['Island', 'Island'], p2Hand: ['Counterspell'] });
    s = cast(off(s, 'p2'), 'Grizzly Bears');
    expect(s.priority).toBe('p2');
    s = tap(tap(s, 'Island', 'U', 'p2'), 'Island', 'U', 'p2');
    s = cast(s, 'Counterspell', 'p2');
    expect(tapped(s, 'p2')).toEqual(['Island', 'Island']);
  });

  it('asked to pay, the player can tap for it before answering', () => {
    let s = auto({ p1Board: ['Forest', 'Forest', 'Forest', 'Forest', 'Forest', 'Forest'], p1Hand: ['Grizzly Bears'], p2Board: ['Island', 'Island', 'Island'], p2Hand: ['Mana Leak'] });
    s = cast(tap(tap(off(s), 'Forest', 'G'), 'Forest', 'G'), 'Grizzly Bears');
    s = cast(s, 'Mana Leak', 'p2');
    if (!s.pending) s = play(s, 'p1', { type: 'pass' }).state;
    const ask = () => getPlayerView(s, 'p1').pending!;
    const yes = (): Action => ({ type: 'resolveChoice', choiceId: ask().id, yes: true });
    expect([ask().pays, getPlayerView(s, 'p2').pending!.pays]).toEqual([{ cost: '{3}', short: true }, undefined]);
    expect(failure(s, 'p1', yes())).toBe('Tap for mana first: this costs {3}');
    s = tap(s, 'Forest', 'G');
    s = play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'untapMana')!).state;
    s = tap(tap(tap(s, 'Forest', 'G'), 'Forest', 'G'), 'Forest', 'G');
    expect(ask().pays).toEqual({ cost: '{3}' });
    s = play(s, 'p1', yes()).state;
    expect([tapped(s).length, s.players.p1.mana, s.floated]).toEqual([5, undefined, undefined]);
    expect(boardCard(s, 'p1', 'Grizzly Bears')).toBeTruthy();
  });

  it('with automatic payment on, choices offer no lands and actions say nothing about mana', () => {
    const s = auto({ p1Board: ['Island', 'Island'], p1Hand: ['Diamond Mare'] });
    expect(owed(s, 'Diamond Mare')).toBeUndefined();
    expect(tapped(cast(s, 'Diamond Mare'))).toEqual(['Island', 'Island']);
    expect(handCard(s, 'p1', 'Diamond Mare')).toBeTruthy();
  });
});
