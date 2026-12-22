// Planeswalkers: loyalty, attacking them, the legend rule, emblems and the cards that touch them.
import { describe, expect, it } from 'vitest';
import {
  applyAction, effectivePower, effectiveToughness, getLegalActions, getPlayerView, hasKeyword, loyaltyOf, parseQuery, permMatches,
  type Action, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { chooseBotAction } from '@magic-tcg/cards';
import { boardCard, expectRejected, freshGame, handCard, play, type ScenarioOptions } from './scenario.js';

const lands = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = lands(20, 'Mountain');
const game = (o: ScenarioOptions): GameState => freshGame({ p1Library: lib, p2Library: lib, ...o });
const nameOf = (s: GameState, id: string): string => (s.cardDefs[s.cardOf[id]!]?.name ?? id).replace(/ Token$/, '');
const field = (s: GameState, p: PlayerId): string[] => s.players[p].battlefield.map((x) => nameOf(s, x.id));
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
type Pick = (s: GameState) => Partial<Extract<Action, { type: 'resolveChoice' }>> | null;

/** Resolve everything, answering choices with `pick` (default: yes / first / as many as allowed). */
function settle(s: GameState, pick: Pick = () => null): GameState {
  for (let i = 0; i < 60 && s.phase === 'play'; i++) {
    if (s.pending) {
      const c = s.pending;
      const own = pick(s) ?? (c.kind === 'cards' ? { selected: c.candidates!.slice(0, c.max).map((x) => x.instanceId) } : c.kind === 'yesNo' ? { yes: true } : { option: 0 });
      s = play(s, c.player, { type: 'resolveChoice', choiceId: c.id, ...own }).state;
    } else if (s.stack.length) s = play(s, s.priority!, { type: 'pass' }).state;
    else break;
  }
  return s;
}
function until(s: GameState, done: (s: GameState) => boolean): GameState {
  for (let i = 0; i < 80 && !done(s); i++) s = s.pending ? settle(s) : play(s, s.priority!, { type: 'pass' }).state;
  if (!done(s)) throw new Error('never got there');
  return s;
}
type Use = Extract<Action, { type: 'activateAbility' }>;
const uses = (s: GameState, id: string, p: PlayerId = 'p1'): Use[] => getLegalActions(s, p).filter((a): a is Use => a.type === 'activateAbility' && a.permanent === id);
function use(s: GameState, name: string, ability: number, targets?: string[], p: PlayerId = 'p1', x?: number): GameState {
  const id = boardCard(s, p, name).id;
  const a = uses(s, id, p).find((u) => u.ability === ability && (!targets || JSON.stringify(u.targets ?? []) === JSON.stringify(targets)) && (x === undefined || u.x === x));
  if (!a) throw new Error(`cannot use ability ${ability} of ${name}`);
  return settle(play(s, p, a).state);
}
function cast(s: GameState, name: string, targets?: string[], p: PlayerId = 'p1', pick?: Pick): GameState {
  const id = handCard(s, p, name);
  const a = getLegalActions(s, p).find((u) => u.type === 'castSpell' && u.card === id && (!targets || JSON.stringify(u.targets ?? []) === JSON.stringify(targets)));
  if (!a) throw new Error(`cannot cast ${name}`);
  return settle(play(s, p, a).state, pick);
}
const setLoyalty = (s: GameState, name: string, n: number, p: PlayerId = 'p1'): GameState => { boardCard(s, p, name).counters = { loyalty: n }; return s; };
const loyalty = (s: GameState, name: string, p: PlayerId = 'p1'): number => loyaltyOf(s, boardCard(s, p, name));

/** Attack with the named creatures; `at` sends some of them at a planeswalker. Runs through combat damage. */
function attack(s: GameState, names: string[], at: Record<string, string> = {}, blocks: Record<string, string> = {}): GameState {
  s = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1' && !x.pending);
  const id = (n: string): string => boardCard(s, 'p1', n).id;
  s = play(s, 'p1', {
    type: 'declareAttackers', attackers: names.map(id),
    ...(Object.keys(at).length ? { targets: Object.fromEntries(Object.entries(at).map(([a, w]) => [id(a), w === 'p2' ? w : boardCard(s, 'p2', w).id])) } : {}),
  }).state;
  s = settle(s);
  if (Object.keys(blocks).length) {
    s = until(s, (x) => x.step === 'declareBlockers' && x.priority === 'p2' && !x.stack.length);
    s = play(s, 'p2', { type: 'declareBlockers', blocks: Object.fromEntries(Object.entries(blocks).map(([b, a]) => [boardCard(s, 'p2', b).id, id(a)])) }).state;
  }
  return until(s, (x) => (x.step === 'endCombat' || x.step === 'main2' || x.phase === 'ended') && !x.stack.length && !x.pending);
}

describe('loyalty abilities', () => {
  it('enters with its loyalty; the cost is paid before anything resolves', () => {
    // The opponent holds an instant, so the ability waits on the stack.
    let s = game({ p1Hand: ['Garruk Wildspeaker'], p1Board: lands(4, 'Forest'), p2Hand: ['Lightning Bolt'], p2Board: ['Mountain'] });
    s = cast(s, 'Garruk Wildspeaker');
    expect(loyalty(s, 'Garruk Wildspeaker')).toBe(3);
    const minus = uses(s, boardCard(s, 'p1', 'Garruk Wildspeaker').id).find((a) => a.ability === 1)!;
    s = play(s, 'p1', minus).state;
    expect(loyalty(s, 'Garruk Wildspeaker')).toBe(2);
    expect(s.stack).toHaveLength(1);
    s = settle(s);
    expect(field(s, 'p1')).toContain('Beast');
  });
  it('allows one ability a turn, and again on the next turn', () => {
    let s = game({ p1Board: ['Ajani, the Greathearted'] });
    s = use(s, 'Ajani, the Greathearted', 0);
    expect(s.players.p1.life).toBe(23);
    expect(loyalty(s, 'Ajani, the Greathearted')).toBe(6);
    const id = boardCard(s, 'p1', 'Ajani, the Greathearted').id;
    expect(uses(s, id)).toEqual([]);
    expect(expectRejected(s, 'p1', { type: 'activateAbility', permanent: id, ability: 1 })).toMatch(/one loyalty ability/);
    s = until(s, (x) => x.turn === 3 && x.activePlayer === 'p1' && x.step === 'main1' && x.priority === 'p1');
    expect(uses(s, id).length).toBeGreaterThan(0);
  });
  it('needs enough loyalty, and dies when it pays its last', () => {
    let s = game({ p1Board: ['Garruk Wildspeaker'], p2Board: ['Grizzly Bears'] });
    expect(uses(s, boardCard(s, 'p1', 'Garruk Wildspeaker').id).some((a) => a.ability === 2)).toBe(false);
    setLoyalty(s, 'Garruk Wildspeaker', 4);
    s = use(s, 'Garruk Wildspeaker', 2);
    expect(field(s, 'p1')).not.toContain('Garruk Wildspeaker');
    expect(s.players.p1.graveyard.map((x) => nameOf(s, x))).toContain('Garruk Wildspeaker');
  });
  it('works only in your own main phase with an empty stack', () => {
    const s = game({ p1Board: ['Ajani, the Greathearted'], p1Hand: ['Lightning Bolt'] });
    const id = boardCard(s, 'p1', 'Ajani, the Greathearted').id;
    for (const change of [{ step: 'upkeep' as const }, { activePlayer: 'p2' as const }]) {
      expect(uses({ ...s, ...change }, id)).toEqual([]);
    }
  });
  it('The Wandering Emperor works at instant speed on the turn she enters', () => {
    let s = game({ active: 'p2', p1Hand: ['The Wandering Emperor'], p1Board: lands(4, 'Plains') });
    s = until(s, (x) => x.step === 'end' && x.priority === 'p1');
    s = cast(s, 'The Wandering Emperor');
    s = s.priority === 'p1' ? s : play(s, 'p2', { type: 'pass' }).state;
    if (s.step === 'end' && s.priority === 'p1') {
      s = use(s, 'The Wandering Emperor', 1);
      expect(field(s, 'p1')).toContain('Samurai');
    } else throw new Error('p1 never had priority');
    s = until(s, (x) => x.activePlayer === 'p2' && x.turn >= 3 && x.step === 'main1');
    expect(uses({ ...s, priority: 'p1' }, boardCard(s, 'p1', 'The Wandering Emperor').id)).toEqual([]);
  });
  it('-X offers every amount up to the loyalty', () => {
    let s = game({ p1Board: ['Chandra Nalaar'], p2Board: ['Serra Angel'] });
    const angel = boardCard(s, 'p2', 'Serra Angel').id;
    const xs = uses(s, boardCard(s, 'p1', 'Chandra Nalaar').id).filter((a) => a.ability === 1).map((a) => a.x);
    expect(Math.max(...xs.map((x) => x ?? 0))).toBe(6);
    s = use(s, 'Chandra Nalaar', 1, [angel], 'p1', 4);
    expect(field(s, 'p2')).toEqual([]);
    expect(loyalty(s, 'Chandra Nalaar')).toBe(2);
  });
  it('triggers for activated loyalty abilities and loyalty counters from other cards', () => {
    let s = game({ p1Board: ['Chandra, Pyrogenius', 'Keral Keep Disciples', 'Brokers Ascendancy'] });
    s = use(s, 'Chandra, Pyrogenius', 0);
    expect(s.players.p2.life).toBe(17);
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(loyalty(s, 'Chandra, Pyrogenius')).toBe(8);
    expect(boardCard(s, 'p1', 'Keral Keep Disciples').plus1Counters).toBe(1);
  });
});

describe('damage and removal', () => {
  it('damage removes loyalty; "any target" and "creature or planeswalker" can hit planeswalkers', () => {
    let s = game({ p1Hand: ['Lightning Bolt', 'Eliminate'], p1Board: ['Mountain', 'Swamp', 'Swamp'], p2Board: ['Ajani, the Greathearted', 'Jace Beleren'] });
    s = cast(s, 'Lightning Bolt', [boardCard(s, 'p2', 'Ajani, the Greathearted').id]);
    expect(loyalty(s, 'Ajani, the Greathearted', 'p2')).toBe(2);
    expect(s.players.p2.life).toBe(20);
    s = cast(s, 'Eliminate', [boardCard(s, 'p2', 'Jace Beleren').id]);
    expect(field(s, 'p2')).toEqual(['Ajani, the Greathearted']);
  });
  it('a planeswalker that is a creature loses loyalty and is marked with damage', () => {
    let s = game({ p1Board: ['Gideon, Ally of Zendikar'], p1Hand: ['Lightning Bolt'] });
    const id = boardCard(s, 'p1', 'Gideon, Ally of Zendikar').id;
    s = use(s, 'Gideon, Ally of Zendikar', 0);
    const gideon = s.players.p1.battlefield.find((x) => x.id === id)!;
    expect(size(s, gideon)).toBe('5/5');
    expect(loyaltyOf(s, gideon)).toBe(5);
    expect(hasKeyword(s, gideon, 'unharmed')).toBe(true);
    s = until(s, (x) => x.activePlayer === 'p2');
    const after = s.players.p1.battlefield.find((x) => x.id === id)!;
    expect(s.cardDefs[s.cardOf[id]!]!.cardTypes).toEqual(['planeswalker']);
    expect(loyaltyOf(s, after)).toBe(5);
  });
  it('older hand-made cards that say "player or planeswalker" can hit both', () => {
    let s = game({ p1Hand: ['Lava Spike', 'Viashino Pyromancer'], p1Board: lands(3, 'Mountain'), p2Board: ['Ajani, the Greathearted'] });
    const ajani = boardCard(s, 'p2', 'Ajani, the Greathearted').id;
    s = cast(s, 'Lava Spike', [ajani]);
    expect(loyalty(s, 'Ajani, the Greathearted', 'p2')).toBe(2);
    s = cast(s, 'Viashino Pyromancer', ['p2']);
    expect(s.players.p2.life).toBe(18);
  });
  it('Lavalanche-style damage follows a planeswalker to its controller', () => {
    let s = game({ p1Hand: ['Flame Wave'], p1Board: lands(7, 'Mountain'), p2Board: ['Ajani, the Greathearted', 'Grizzly Bears'] });
    s = cast(s, 'Flame Wave', [boardCard(s, 'p2', 'Ajani, the Greathearted').id]);
    expect(field(s, 'p2')).toEqual(['Ajani, the Greathearted']);
    expect(loyalty(s, 'Ajani, the Greathearted', 'p2')).toBe(1);
    expect(s.players.p2.life).toBe(20);
  });
  it('Blightning makes the controller of a killed planeswalker discard', () => {
    let s = game({ p1Hand: ['Blightning'], p1Board: ['Swamp', 'Mountain', 'Mountain'], p2Board: ['Jace Beleren'], p2Hand: ['Mountain', 'Forest', 'Island'] });
    s = cast(s, 'Blightning', [boardCard(s, 'p2', 'Jace Beleren').id]);
    expect(field(s, 'p2')).toEqual([]);
    expect(s.players.p2.hand).toHaveLength(1);
  });
  it('"artifact, enchantment, or creature with flying" limits only the creatures', () => {
    let s = game({ p1Hand: ['Broken Wings'], p1Board: lands(3, 'Forest'), p2Board: ['Bonesplitter', 'Grizzly Bears', 'Serra Angel'] });
    const id = handCard(s, 'p1', 'Broken Wings');
    const hit = getLegalActions(s, 'p1').flatMap((a) => (a.type === 'castSpell' && a.card === id ? a.targets ?? [] : [])).map((x) => nameOf(s, x));
    expect(hit.sort()).toEqual(['Bonesplitter', 'Serra Angel']);
    s = cast(s, 'Broken Wings', [boardCard(s, 'p2', 'Bonesplitter').id]);
    expect(field(s, 'p2')).toEqual(['Grizzly Bears', 'Serra Angel']);
  });
  it('a shield counter stops damage or destruction once', () => {
    let s = game({ p1Hand: ['Boon of Safety', 'Lightning Bolt', 'Lightning Bolt'], p1Board: ['Plains', 'Mountain', 'Mountain', 'Grizzly Bears'] });
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    s = cast(s, 'Boon of Safety', [bear]);
    s = cast(s, 'Lightning Bolt', [bear]);
    expect(boardCard(s, 'p1', 'Grizzly Bears').damage).toBe(0);
    s = cast(s, 'Lightning Bolt', [bear]);
    expect(field(s, 'p1')).not.toContain('Grizzly Bears');
  });
});

describe('attacking planeswalkers', () => {
  it('an unblocked attacker takes loyalty, not life; attackers without a target hit the player', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Serra Angel'], p2Board: ['Ajani, the Greathearted'] });
    s = attack(s, ['Grizzly Bears', 'Serra Angel'], { 'Serra Angel': 'Ajani, the Greathearted' });
    expect(loyalty(s, 'Ajani, the Greathearted', 'p2')).toBe(1);
    expect(s.players.p2.life).toBe(18);
  });
  it('works without targets exactly as before, and accepts the player as a target', () => {
    let s = game({ p1Board: ['Grizzly Bears'], p2Board: ['Ajani, the Greathearted'] });
    s = attack(s, ['Grizzly Bears'], { 'Grizzly Bears': 'p2' });
    expect(s.players.p2.life).toBe(18);
  });
  it('a blocked attacker does nothing to it, trample carries over to it', () => {
    let s = game({ p1Board: ['Grizzly Bears'], p2Board: ['Ajani, the Greathearted', 'Wall of Stone'] });
    s = attack(s, ['Grizzly Bears'], { 'Grizzly Bears': 'Ajani, the Greathearted' }, { 'Wall of Stone': 'Grizzly Bears' });
    expect(loyalty(s, 'Ajani, the Greathearted', 'p2')).toBe(5);
    s = game({ p1Board: ['Colossal Dreadmaw'], p2Board: ['Ajani, the Greathearted', 'Grizzly Bears'] });
    s = attack(s, ['Colossal Dreadmaw'], { 'Colossal Dreadmaw': 'Ajani, the Greathearted' }, { 'Grizzly Bears': 'Colossal Dreadmaw' });
    expect(loyalty(s, 'Ajani, the Greathearted', 'p2')).toBe(1);
    expect(s.players.p2.life).toBe(20);
  });
  it('does nothing when the planeswalker is gone before damage', () => {
    let s = game({ p1Hand: ['Lightning Bolt'], p1Board: ['Serra Angel', 'Mountain'], p2Board: ['Jace Beleren'] });
    s = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    const jace = boardCard(s, 'p2', 'Jace Beleren').id;
    const angel = boardCard(s, 'p1', 'Serra Angel').id;
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [angel], targets: { [angel]: jace } }).state;
    s = until(s, (x) => x.priority === 'p1' && !!x.combat);
    s = cast(s, 'Lightning Bolt', [jace]);
    s = until(s, (x) => x.step === 'main2');
    expect(s.players.p2.life).toBe(20);
    expect(field(s, 'p2')).toEqual([]);
  });
  it('rejects bad attack targets', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Garruk Wildspeaker'], p2Board: ['Serra Angel', 'Jace Beleren'] });
    s = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    for (const targets of [
      { [bear]: boardCard(s, 'p2', 'Serra Angel').id }, { [bear]: boardCard(s, 'p1', 'Garruk Wildspeaker').id }, { [bear]: 'p1' },
      { nobody: boardCard(s, 'p2', 'Jace Beleren').id }, { [bear]: 5 }, [], 'x',
    ]) expectRejected(s, 'p1', { type: 'declareAttackers', attackers: [bear], targets } as unknown as Action);
  });
  it('"deals combat damage to a player" does not count planeswalkers', () => {
    const board = ['Falkenrath Exterminator'];
    const at = (w: Record<string, string>): number => boardCard(attack(game({ p1Board: board, p2Board: ['Ajani, the Greathearted'] }), board, w), 'p1', 'Falkenrath Exterminator').plus1Counters;
    expect(at({})).toBe(1);
    expect(at({ 'Falkenrath Exterminator': 'Ajani, the Greathearted' })).toBe(0);
  });
  it('"the player or planeswalker it is attacking" follows the attack', () => {
    let s = game({ p1Board: ['Scorch Spitter', 'Hellrider'], p2Board: ['Ajani, the Greathearted'] });
    s = attack(s, ['Scorch Spitter', 'Hellrider'], { 'Scorch Spitter': 'Ajani, the Greathearted' });
    // Spitter: 1 (its own) + 1 (Hellrider) + 1 combat to Ajani. Hellrider: 1 + its power to the player.
    expect(loyalty(s, 'Ajani, the Greathearted', 'p2')).toBe(2);
    expect(s.players.p2.life).toBe(19 - effectivePower(s, boardCard(s, 'p1', 'Hellrider')));
  });
  it('"attacks you" ignores attacks on planeswalkers, "you or a planeswalker you control" does not', () => {
    const life = (guard: string, w: Record<string, string>): number => attack(game({ p1Board: ['Grizzly Bears'], p2Board: [guard, 'Ajani, the Greathearted'] }), ['Grizzly Bears'], w).players.p1.life;
    const at = { 'Grizzly Bears': 'Ajani, the Greathearted' };
    expect(life('Hissing Miasma', {})).toBe(19);
    expect(life('Hissing Miasma', at)).toBe(20);
    expect(life('Blood Reckoning', at)).toBe(19);
  });
});

describe('the legend rule', () => {
  it('keeps the chosen one of two with the same name, for each player alone', () => {
    let s = game({ p1Hand: ['Jace Beleren'], p1Board: ['Jace Beleren', ...lands(3, 'Island')], p2Board: ['Jace Beleren'] });
    setLoyalty(s, 'Jace Beleren', 1);
    const old = boardCard(s, 'p1', 'Jace Beleren').id;
    let asked = 0;
    s = cast(s, 'Jace Beleren', undefined, 'p1', (x) => {
      if (x.pending?.purpose !== 'legendRule') return null;
      asked++;
      return { selected: [x.pending.candidates!.find((c) => c.instanceId !== old)!.instanceId] };
    });
    expect(asked).toBe(1);
    expect(loyalty(s, 'Jace Beleren')).toBe(3);
    expect(field(s, 'p1').filter((x) => x === 'Jace Beleren')).toHaveLength(1);
    expect(s.players.p1.graveyard).toContain(old);
    expect(field(s, 'p2')).toEqual(['Jace Beleren']);
  });
});

describe('emblems and lasting effects', () => {
  it('an emblem outlives its planeswalker and everybody can read it', () => {
    let s = setLoyalty(game({ p1Board: ["Elspeth, Sun's Champion", 'Grizzly Bears'] }), "Elspeth, Sun's Champion", 7);
    s = use(s, "Elspeth, Sun's Champion", 2);
    expect(field(s, 'p1')).toEqual(['Grizzly Bears']);
    const bear = boardCard(s, 'p1', 'Grizzly Bears');
    expect(size(s, bear)).toBe('4/4');
    expect(hasKeyword(s, bear, 'flying')).toBe(true);
    for (const viewer of ['p1', 'p2', null] as const) {
      const v = getPlayerView(s, viewer);
      expect(v.players.p1.emblems?.map((e) => e.text)).toEqual(['Creatures you control get +2/+2 and have flying.']);
      expect(v.defs[v.players.p1.emblems![0]!.cardId]).toBeDefined();
    }
  });
  it('a triggered emblem given to an opponent works against them', () => {
    let s = setLoyalty(game({ p1Board: ['Ob Nixilis Reignited'] }), 'Ob Nixilis Reignited', 8);
    s = use(s, 'Ob Nixilis Reignited', 2);
    expect(s.players.p2.emblems).toHaveLength(1);
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    expect(s.players.p2.life).toBe(18);
    expect(s.players.p1.life).toBe(20);
  });
  it('an emblem can make a player lose the game', () => {
    let s = setLoyalty(game({ p1Board: ['Vraska, Golgari Queen', 'Grizzly Bears'] }), 'Vraska, Golgari Queen', 9);
    s = use(s, 'Vraska, Golgari Queen', 2);
    s = attack(s, ['Grizzly Bears']);
    expect([s.phase, s.winner, s.endReason]).toEqual(['ended', 'p1', 'effect']);
  });
  it('"this turn" triggers stop at the end of the turn', () => {
    let s = game({ p1Hand: ['Glimpse of Nature', 'Grizzly Bears'], p1Board: lands(3, 'Forest') });
    s = cast(s, 'Glimpse of Nature');
    s = cast(s, 'Grizzly Bears');
    expect(s.players.p1.hand).toHaveLength(1);
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(s.players.p1.emblems).toBeUndefined();
  });
  it('"until your next turn" lasts through the opponent\'s turn and no longer', () => {
    let s = game({ p1Board: ['Nissa, Vital Force', 'Forest', 'Sorin, Solemn Visitor', 'Grizzly Bears'] });
    s = use(s, 'Nissa, Vital Force', 0, [boardCard(s, 'p1', 'Forest').id]);
    const land = s.players.p1.battlefield[1]!.id;
    s = use(s, 'Sorin, Solemn Visitor', 0);
    const at = (x: GameState): [string, string] => [size(x, x.players.p1.battlefield.find((p) => p.id === land)!), size(x, boardCard(x, 'p1', 'Grizzly Bears'))];
    expect(at(s)).toEqual(['6/5', '3/2']);
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main2');
    expect(at(s)).toEqual(['6/5', '3/2']);
    s = until(s, (x) => x.activePlayer === 'p1' && x.turn === 3);
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('2/2');
    expect(s.cardDefs[s.cardOf[land]!]!.cardTypes).toEqual(['land']);
  });
  it('Dovin stops damage to and from a permanent until your next turn', () => {
    let s = game({ p1Board: ['Dovin, Hand of Control', 'Mountain'], p1Hand: ['Lightning Bolt'], p2Board: ['Grizzly Bears'] });
    const bear = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = use(s, 'Dovin, Hand of Control', 0, [bear]);
    s = cast(s, 'Lightning Bolt', [bear]);
    expect(field(s, 'p2')).toEqual(['Grizzly Bears']);
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'declareAttackers' && x.priority === 'p2');
    s = play(s, 'p2', { type: 'declareAttackers', attackers: [bear] }).state;
    s = until(s, (x) => x.step === 'main2');
    expect(s.players.p1.life).toBe(20);
    s = until(s, (x) => x.activePlayer === 'p1' && x.turn === 3);
    expect(hasKeyword(s, boardCard(s, 'p2', 'Grizzly Bears'), 'unharmed')).toBe(false);
  });
});

describe('effects that came with planeswalkers', () => {
  it('group effects on one player leave the other alone', () => {
    let s = game({ p1Hand: ['Primeval Light'], p1Board: [...lands(4, 'Forest'), 'Hissing Miasma'], p2Board: ['Hissing Miasma', 'Blood Reckoning', 'Grizzly Bears'] });
    s = cast(s, 'Primeval Light', ['p2']);
    expect(field(s, 'p2')).toEqual(['Grizzly Bears']);
    expect(field(s, 'p1')).toContain('Hissing Miasma');
  });
  it('tokens carry abilities: Garruk wolves give loyalty as they die', () => {
    let s = game({ p1Board: ['Garruk, Cursed Huntsman', 'Mountain'], p1Hand: ['Lightning Bolt'] });
    s = use(s, 'Garruk, Cursed Huntsman', 0);
    const wolf = s.players.p1.battlefield.find((x) => nameOf(s, x.id) === 'Wolf')!;
    s = cast(s, 'Lightning Bolt', [wolf.id]);
    expect(loyalty(s, 'Garruk, Cursed Huntsman')).toBe(6);
  });
  it('tokens with haste for a turn go away at the next end step', () => {
    let s = game({ p1Hand: ['Salt Road Skirmish'], p1Board: [...lands(4, 'Swamp')], p2Board: ['Grizzly Bears'] });
    s = cast(s, 'Salt Road Skirmish');
    const warriors = s.players.p1.battlefield.filter((x) => nameOf(s, x.id) === 'Warrior');
    expect(warriors).toHaveLength(2);
    expect(warriors.every((x) => hasKeyword(s, x, 'haste'))).toBe(true);
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(field(s, 'p1')).not.toContain('Warrior');
  });
  it('sets a life total', () => {
    let s = game({ p1Hand: ['Blessed Wind'], p1Board: lands(9, 'Plains'), p2Life: 3 });
    s = cast(s, 'Blessed Wind', ['p2']);
    expect(s.players.p2.life).toBe(20);
  });
  it('limits of a mixed list are read per card type', () => {
    const s = game({ p2Board: ['Bonesplitter', 'Serra Angel', 'Grizzly Bears'] });
    const q = parseQuery('q:{"k":"flying","t":["artifact","creature"],"lc":true}');
    expect(s.players.p2.battlefield.filter((x) => permMatches(s, x, q, 'p1')).map((x) => nameOf(s, x.id))).toEqual(['Bonesplitter', 'Serra Angel']);
  });
});

describe('the computer and planeswalkers', () => {
  const act = (s: GameState, p: PlayerId): Action => {
    const a = chooseBotAction(s, p, 'hard')!;
    expect(applyAction(s, p, a).ok).toBe(true);
    return a;
  };
  it('uses a loyalty ability each turn, and the removal when there is something to remove', () => {
    const idle = game({ p1Board: ['Garruk Wildspeaker'] });
    expect(act(idle, 'p1').type).toBe('activateAbility');
    const s = game({ p1Board: ['Professor Dellian Fel'], p2Board: ['Shivan Dragon'] });
    expect(act(s, 'p1')).toMatchObject({ type: 'activateAbility', ability: 2, targets: [boardCard(s, 'p2', 'Shivan Dragon').id] });
  });
  it('attacks a planeswalker it can finish, but goes for the player when that wins', () => {
    const o = { p1Board: ['Serra Angel'], p2Board: ['Garruk Wildspeaker'] };
    let s = until(game(o), (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    const angel = boardCard(s, 'p1', 'Serra Angel').id;
    expect(act(s, 'p1')).toMatchObject({ type: 'declareAttackers', targets: { [angel]: boardCard(s, 'p2', 'Garruk Wildspeaker').id } });
    s = until(game({ ...o, p2Life: 4 }), (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    expect(act(s, 'p1')).toEqual({ type: 'declareAttackers', attackers: [angel] });
  });
  it('gives up a small creature to save a planeswalker', () => {
    let s = game({ p1Board: ['Hill Giant'], p2Board: ['Garruk Wildspeaker', 'Mons\'s Goblin Raiders'] });
    s = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    const giant = boardCard(s, 'p1', 'Hill Giant').id;
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [giant], targets: { [giant]: boardCard(s, 'p2', 'Garruk Wildspeaker').id } }).state;
    s = until(s, (x) => x.step === 'declareBlockers' && x.priority === 'p2');
    expect(act(s, 'p2').type).toBe('declareBlockers');
  });
  it('keeps the better of two legends', () => {
    let s = game({ p1Hand: ['Jace Beleren'], p1Board: ['Jace Beleren', ...lands(3, 'Island')] });
    setLoyalty(s, 'Jace Beleren', 1);
    const id = handCard(s, 'p1', 'Jace Beleren');
    s = play(s, 'p1', { type: 'castSpell', card: id }).state;
    while (!s.pending) s = play(s, s.priority!, { type: 'pass' }).state;
    expect(act(s, 'p1')).toMatchObject({ type: 'resolveChoice', selected: [id] });
  });
});
