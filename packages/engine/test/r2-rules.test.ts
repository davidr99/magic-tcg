// Outcomes of the rules about combat, untapping, control, phasing, turn structure, Auras on players and moving attachments.
import { describe, expect, it } from 'vitest';
import {
  defOf, effectivePower, effectiveToughness, getLegalActions, getPlayerView, hasKeyword, requiredAttackers, type Action, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { refreshDerived } from '../src/layers.js';
import { boardCard, expectRejected, freshGame, handCard, play, type ScenarioOptions } from './scenario.js';

const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = many(30, 'Mountain');
type Answer = Partial<Extract<Action, { type: 'resolveChoice' }>>;
type Pick = (s: GameState) => Answer | null;

/** A game with libraries, and Auras or Equipment put on creatures or players: [aura, host]. */
function game(o: ScenarioOptions, on: [string, string][] = []): GameState {
  const s = freshGame({ p1Library: lib, p2Library: lib, ...o });
  const all = (['p1', 'p2'] as const).flatMap((p) => s.players[p].battlefield);
  const named = (n: string): Permanent => all.find((x) => defOf(s, x.id).name === n)!;
  for (const [a, h] of on) {
    if (h === 'p1' || h === 'p2') named(a).attachedTo = h;
    else { named(a).attachedTo = named(h).id; named(h).attachments.push(named(a).id); }
  }
  all.forEach((x, i) => { x.stamp = i + 1; });
  s.clock = all.length + 1;
  refreshDerived(s);
  return s;
}
function settle(s: GameState, pick: Pick = () => null): GameState {
  for (let i = 0; i < 80 && s.phase === 'play'; i++) {
    if (s.pending) {
      const c = s.pending;
      const own = pick(s) ?? (c.kind === 'cards' ? { selected: c.candidates!.slice(0, c.max).map((x) => x.instanceId) } : c.kind === 'yesNo' ? { yes: true } : { option: 0 });
      s = play(s, c.player, { type: 'resolveChoice', choiceId: c.id, ...own }).state;
    } else if (s.stack.length) s = play(s, s.priority!, { type: 'pass' }).state;
    else break;
  }
  return s;
}
/** Answer target choices with this card. */
const aim = (name: string): Pick => (s) => {
  const c = s.pending!;
  if (c.kind !== 'option') return null;
  const at = c.options!.findIndex((o) => o.includes(name));
  return at >= 0 ? { option: at } : null;
};
type Cast = Extract<Action, { type: 'castSpell' }>;
type Use = Extract<Action, { type: 'activateAbility' }>;
const casts = (s: GameState, name: string, p: PlayerId = 'p1'): Cast[] => {
  const id = handCard(s, p, name);
  return getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && a.card === id);
};
function cast(s: GameState, name: string, targets: string[] = [], pick?: Pick, p: PlayerId = 'p1'): GameState {
  const a = casts(s, name, p).find((x) => targets.every((t, i) => x.targets?.[i] === t));
  if (!a) throw new Error(`can't cast ${name}`);
  return settle(play(s, p, a).state, pick);
}
function use(s: GameState, name: string, targets: string[] = [], pick?: Pick, p: PlayerId = 'p1'): GameState {
  const id = boardCard(s, p, name).id;
  const a = getLegalActions(s, p).filter((x): x is Use => x.type === 'activateAbility' && x.permanent === id).find((x) => targets.every((t, i) => x.targets?.[i] === t));
  if (!a) throw new Error(`can't use ${name}`);
  return settle(play(s, p, a).state, pick);
}
/** Pass (answering choices, attacking and blocking with nothing) until this holds. */
function until(s: GameState, done: (s: GameState) => boolean, pick?: Pick): GameState {
  for (let i = 0; i < 300 && s.phase === 'play'; i++) {
    s = s.pending ? settle(s, pick) : s;
    if (done(s) && !s.pending) return s;
    if (s.phase === 'play' && !s.pending) s = play(s, s.priority!, { type: 'pass' }).state;
  }
  if (!done(s)) throw new Error(`never happened (step ${s.step}, turn ${s.turn})`);
  return s;
}
const toAttack = (s: GameState, p: PlayerId = 'p1', pick?: Pick): GameState => until(s, (x) => x.step === 'declareAttackers' && x.activePlayer === p && x.priority === p && x.stack.length === 0 && !x.combat?.attackers.length, pick);
const attack = (s: GameState, names: string[], p: PlayerId = 'p1', pick?: Pick): GameState => settle(play(s, p, { type: 'declareAttackers', attackers: names.map((n) => boardCard(s, p, n).id) }).state, pick);
const toBlock = (s: GameState): GameState => until(s, (x) => x.step === 'declareBlockers' && !x.combat!.blocksDeclared && x.priority !== x.activePlayer);
const on = (s: GameState, p: PlayerId, name: string): boolean => s.players[p].battlefield.some((x) => defOf(s, x.id).name === name);
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
const turnOf = (s: GameState, p: PlayerId, step: GameState['step'] = 'main1', pick?: Pick): GameState => { const t = s.turn; return until(s, (x) => x.turn > t && x.activePlayer === p && x.step === step, pick); };

describe('control', () => {
  it('control for as long as a permanent stays ends when it leaves', () => {
    let s = game({ p1Hand: ['Sower of Temptation', 'Unsummon'], p1Board: many(6, 'Island'), p2Board: ['Craw Wurm'] });
    s = cast(s, 'Sower of Temptation', [], aim('Craw Wurm'));
    expect(on(s, 'p1', 'Craw Wurm')).toBe(true);
    s = cast(s, 'Unsummon', [boardCard(s, 'p1', 'Sower of Temptation').id]);
    expect([on(s, 'p1', 'Craw Wurm'), on(s, 'p2', 'Craw Wurm')]).toEqual([false, true]);
  });
  it('exchanges control of two creatures, and Homeward Path gives them back', () => {
    let s = game({ p1Hand: ['Switcheroo'], p1Board: [...many(6, 'Island'), 'Grizzly Bears', 'Homeward Path'], p2Board: ['Craw Wurm'] });
    s = cast(s, 'Switcheroo', []);
    expect([on(s, 'p1', 'Craw Wurm'), on(s, 'p2', 'Grizzly Bears')]).toEqual([true, true]);
    s = use(s, 'Homeward Path');
    const back = getLegalActions(s, 'p1').length; void back;
    expect([on(s, 'p2', 'Craw Wurm'), on(s, 'p1', 'Grizzly Bears')]).toEqual([true, true]);
  });
  it('a chosen creature is noted and the others cannot block', () => {
    let s = game({ p1Hand: ['Goblin War Cry'], p1Board: [...many(4, 'Mountain')], p2Board: ['Craw Wurm', 'Grizzly Bears'] });
    s = cast(s, 'Goblin War Cry', [], (x) => (x.pending!.kind === 'cards' ? { selected: [boardCard(x, 'p2', 'Craw Wurm').id] } : null));
    expect([hasKeyword(s, boardCard(s, 'p2', 'Craw Wurm'), 'cantBlock'), hasKeyword(s, boardCard(s, 'p2', 'Grizzly Bears'), 'cantBlock')]).toEqual([false, true]);
  });
});

describe('untapping', () => {
  it('a creature may stay tapped to keep another one tapped', () => {
    let s = game({ p1Board: ['Sand Squid'], p2Board: ['Craw Wurm'] });
    s = use(s, 'Sand Squid', [boardCard(s, 'p2', 'Craw Wurm').id]);
    s = turnOf(s, 'p2');
    expect(boardCard(s, 'p2', 'Craw Wurm').tapped).toBe(true);
    let asked = false;
    const keep = turnOf(s, 'p1', 'main1', (x) => { asked = true; return x.pending!.kind === 'cards' ? { selected: x.pending!.candidates!.slice(0, x.pending!.max).map((c) => c.instanceId) } : { yes: true }; });
    expect(asked).toBe(true);
    const squid = boardCard(keep, 'p1', 'Sand Squid').tapped;
    const wurm = boardCard(turnOf(keep, 'p2'), 'p2', 'Craw Wurm').tapped;
    expect(wurm).toBe(squid);
  });
  it('Winter Orb lets only one land untap', () => {
    let s = game({ p1Board: ['Winter Orb'], p2Board: many(4, 'Forest'), p2Tapped: ['Forest'] });
    s = turnOf(s, 'p2');
    expect(s.players.p2.battlefield.filter((x) => !x.tapped).length).toBe(1);
  });
  it('Eon Hub: nobody has an upkeep', () => {
    let s = game({ p1Board: ['Eon Hub'], p2Board: ['Phyrexian Arena'] });
    s = turnOf(s, 'p2');
    expect(s.players.p2.life).toBe(20);
  });
});

describe('phasing', () => {
  it('a creature phases out with its Aura and both come back before their controller untaps', () => {
    let s = game({ p1Hand: ['Reality Ripple'], p1Board: [...many(2, 'Island'), 'Grizzly Bears', 'Holy Strength'] }, [['Holy Strength', 'Grizzly Bears']]);
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    s = cast(s, 'Reality Ripple', [bear]);
    expect([on(s, 'p1', 'Grizzly Bears'), on(s, 'p1', 'Holy Strength')]).toEqual([false, false]);
    expect(getPlayerView(s, 'p2').players.p1.phased?.length).toBe(2);
    expect(s.players.p1.graveyard.length).toBe(1);
    s = turnOf(s, 'p2');
    expect(on(s, 'p1', 'Grizzly Bears')).toBe(false);
    s = turnOf(s, 'p1');
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('3/4');
    expect(boardCard(s, 'p1', 'Grizzly Bears').id).toBe(bear);
  });
  it('phasing: there one turn and gone the next', () => {
    let s = game({ p1Board: ['Breezekeeper'] });
    s = turnOf(s, 'p1');
    expect(on(s, 'p1', 'Breezekeeper')).toBe(false);
    s = turnOf(s, 'p1');
    expect(on(s, 'p1', 'Breezekeeper')).toBe(true);
  });
  it("Teferi's Protection: no damage, no life change, everything gone until the next turn", () => {
    let s = game({ p1Hand: ["Teferi's Protection"], p1Board: [...many(3, 'Plains'), 'Grizzly Bears'], p2Board: ['Craw Wurm'] });
    s = cast(s, "Teferi's Protection");
    expect(s.players.p1.battlefield.length).toBe(0);
    expect(s.players.p1.exile.length).toBe(1);
    s = attack(toAttack(s, 'p2'), ['Craw Wurm'], 'p2');
    s = turnOf(s, 'p1');
    expect([s.players.p1.life, s.players.p1.battlefield.filter((x) => !x.tapped).length]).toEqual([20, 4]);
  });
});

describe('turns and phases', () => {
  it('Aggravated Assault gives a second combat in which untapped creatures attack again', () => {
    let s = game({ p1Board: ['Aggravated Assault', 'Craw Wurm', ...many(5, 'Mountain')] });
    s = attack(toAttack(s), ['Craw Wurm']);
    s = until(s, (x) => x.step === 'main2' && x.priority === 'p1');
    expect(s.players.p2.life).toBe(14);
    s = use(s, 'Aggravated Assault');
    s = attack(toAttack(s), ['Craw Wurm']);
    s = until(s, (x) => x.step === 'main2' && x.priority === 'p1');
    expect([s.players.p2.life, s.turn]).toEqual([8, 1]);
  });
  it('Final Fortune: another turn, and the game is lost at its end', () => {
    let s = game({ p1Hand: ['Final Fortune'], p1Board: many(2, 'Mountain') });
    s = cast(s, 'Final Fortune');
    s = turnOf(s, 'p1');
    expect(s.turn).toBe(2);
    s = until(s, (x) => x.phase !== 'play');
    expect(s.winner).toBe('p2');
  });
  it('False Peace: the player skips the combat phases of their next turn', () => {
    let s = game({ p1Hand: ['False Peace'], p1Board: many(1, 'Plains'), p2Board: ['Craw Wurm'] });
    s = cast(s, 'False Peace', ['p2']);
    const seen = new Set<string>();
    s = until(turnOf(s, 'p2'), (x) => { if (x.activePlayer === 'p2') seen.add(x.step); return x.activePlayer === 'p1'; });
    expect([seen.has('main1'), seen.has('declareAttackers')]).toEqual([true, false]);
  });
});

describe('life and the end of the game', () => {
  it('Mirror Universe swaps life totals', () => {
    const s = use(until(game({ p1Board: ['Mirror Universe'], p1Life: 3, p2Life: 17, step: 'upkeep' }), () => true), 'Mirror Universe', ['p2']);
    expect([s.players.p1.life, s.players.p2.life]).toEqual([17, 3]);
  });
  it('an opponent of Abyssal Persecutor cannot lose', () => {
    let s = game({ p1Board: ['Abyssal Persecutor'], p2Life: 4 });
    s = attack(toAttack(s), ['Abyssal Persecutor']);
    s = until(s, (x) => x.step === 'main2');
    expect([s.players.p2.life <= 0, s.phase]).toEqual([true, 'play']);
  });
  it('Felidar Sovereign wins at 40 life', () => {
    let s = game({ p2Board: ['Felidar Sovereign'], p2Life: 41 });
    s = until(s, (x) => x.phase !== 'play' || (x.turn === 2 && x.step === 'main1'));
    expect(s.winner).toBe('p2');
  });
  it("Oketra's Last Mercy restores the starting life total and keeps lands tapped", () => {
    let s = game({ p1Hand: ["Oketra's Last Mercy"], p1Board: many(3, 'Plains'), p1Life: 2 });
    s = cast(s, "Oketra's Last Mercy");
    expect(s.players.p1.life).toBe(20);
    s = turnOf(s, 'p1');
    expect(s.players.p1.battlefield.filter((x) => !x.tapped).length).toBe(0);
  });
});

describe('attacking', () => {
  it('a goaded creature has to attack', () => {
    let s = game({ p1Hand: ['Jeering Homunculus'], p1Board: many(4, 'Island'), p2Board: ['Craw Wurm'] });
    s = cast(s, 'Jeering Homunculus', [], aim('Craw Wurm'));
    s = toAttack(s, 'p2');
    expect(requiredAttackers(s, 'p2')).toEqual([boardCard(s, 'p2', 'Craw Wurm').id]);
    expectRejected(s, 'p2', { type: 'pass' });
  });
  it("Kardur also makes creatures attack that come later", () => {
    let s = game({ p1Hand: ['Kardur, Doomscourge'], p1Board: [...many(3, 'Swamp'), ...many(3, 'Mountain')], p2Hand: ['Raging Goblin'], p2Board: many(1, 'Mountain') });
    s = cast(s, 'Kardur, Doomscourge');
    s = cast(turnOf(s, 'p2'), 'Raging Goblin', [], undefined, 'p2');
    s = toAttack(s, 'p2');
    expect(requiredAttackers(s, 'p2')).toEqual([boardCard(s, 'p2', 'Raging Goblin').id]);
  });
  it('Trove of Temptation makes the opponent attack with something', () => {
    const s = toAttack(game({ p1Board: ['Trove of Temptation'], p2Board: ['Craw Wurm', 'Grizzly Bears'] }), 'p2');
    expectRejected(s, 'p2', { type: 'pass' });
    expect(attack(s, ['Grizzly Bears'], 'p2').players.p1.life).toBe(18);
  });
  it('Silent Arbiter allows one attacker and one blocker', () => {
    let s = toAttack(game({ p1Board: ['Craw Wurm', 'Hill Giant'], p2Board: ['Silent Arbiter', 'Grizzly Bears'] }));
    expectRejected(s, 'p1', { type: 'declareAttackers', attackers: s.players.p1.battlefield.map((x) => x.id) });
    s = toBlock(attack(s, ['Craw Wurm']));
    const wurm = boardCard(s, 'p1', 'Craw Wurm').id;
    expectRejected(s, 'p2', { type: 'declareBlockers', blocks: Object.fromEntries(s.players.p2.battlefield.map((x) => [x.id, wurm])) });
  });
  it('Scarred Puma needs a black or green creature next to it', () => {
    const s = toAttack(game({ p1Board: ['Scarred Puma', 'Hill Giant', 'Craw Wurm'] }));
    const id = (n: string): string => boardCard(s, 'p1', n).id;
    expectRejected(s, 'p1', { type: 'declareAttackers', attackers: [id('Scarred Puma'), id('Hill Giant')] });
    expect(attack(s, ['Scarred Puma', 'Craw Wurm']).players.p2.life).toBe(12);
  });
  it('an enchanted creature that cannot attack its enchanter', () => {
    const s = toAttack(game({ p1Board: ['Vow of Duty'], p2Board: ['Craw Wurm', 'Grizzly Bears'] }, [['Vow of Duty', 'Craw Wurm']]), 'p2');
    expect(size(s, boardCard(s, 'p2', 'Craw Wurm'))).toBe('8/6');
    expectRejected(s, 'p2', { type: 'declareAttackers', attackers: [boardCard(s, 'p2', 'Craw Wurm').id] });
  });
  it('Berserk destroys the creature at the end only if it attacked', () => {
    const start = (): GameState => cast(game({ p1Hand: ['Berserk'], p1Board: ['Forest', 'Craw Wurm'] }), 'Berserk', []);
    expect(size(start(), boardCard(start(), 'p1', 'Craw Wurm'))).toBe('12/4');
    expect(on(turnOf(start(), 'p2'), 'p1', 'Craw Wurm')).toBe(true);
    expect(on(turnOf(attack(toAttack(start()), ['Craw Wurm']), 'p2'), 'p1', 'Craw Wurm')).toBe(false);
  });
});

describe('blocking', () => {
  it('a creature that can block more than one attacker does', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Hill Giant'], p2Board: ['Watcher in the Web'] });
    s = toBlock(attack(toAttack(s), ['Grizzly Bears', 'Hill Giant']));
    const w = boardCard(s, 'p2', 'Watcher in the Web').id;
    expect(getPlayerView(s, 'p2').combat!.blockLimits?.[w]).toBeGreaterThan(1);
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [w]: boardCard(s, 'p1', 'Grizzly Bears').id, [`${w}+2`]: boardCard(s, 'p1', 'Hill Giant').id } }).state;
    s = until(s, (x) => x.step === 'main2');
    expect(s.players.p2.life).toBe(20);
  });
  it('an ordinary creature cannot block twice', () => {
    const s = toBlock(attack(toAttack(game({ p1Board: ['Grizzly Bears', 'Hill Giant'], p2Board: ['Craw Wurm'] })), ['Grizzly Bears', 'Hill Giant']));
    const w = boardCard(s, 'p2', 'Craw Wurm').id;
    expectRejected(s, 'p2', { type: 'declareBlockers', blocks: { [w]: boardCard(s, 'p1', 'Grizzly Bears').id, [`${w}+2`]: boardCard(s, 'p1', 'Hill Giant').id } });
  });
  it('Talruum Piper is blocked by everything that flies', () => {
    const s = toBlock(attack(toAttack(game({ p1Board: ['Talruum Piper'], p2Board: ['Wind Drake', 'Grizzly Bears'] })), ['Talruum Piper']));
    const piper = boardCard(s, 'p1', 'Talruum Piper').id;
    expectRejected(s, 'p2', { type: 'pass' });
    const after = play(s, 'p2', { type: 'declareBlockers', blocks: { [boardCard(s, 'p2', 'Wind Drake').id]: piper } }).state;
    expect([after.players.p2.life, on(after, 'p2', 'Wind Drake')]).toEqual([20, false]);
  });
  it('Kraken of the Straits is only blocked by creatures at least as strong as there are Islands', () => {
    const s = toBlock(attack(toAttack(game({ p1Board: ['Kraken of the Straits', ...many(3, 'Island')], p2Board: ['Grizzly Bears', 'Hill Giant'] })), ['Kraken of the Straits']));
    const can = getPlayerView(s, 'p2').combat!.canBlock!;
    expect([can[boardCard(s, 'p2', 'Grizzly Bears').id], can[boardCard(s, 'p2', 'Hill Giant').id]?.length]).toEqual([undefined, 1]);
  });
  it("Trailblazer's Boots: nonbasic landwalk", () => {
    const at = (land: string): GameState => toBlock(attack(toAttack(game({ p1Board: ['Grizzly Bears', "Trailblazer's Boots"], p2Board: ['Craw Wurm', land] }, [["Trailblazer's Boots", 'Grizzly Bears']])), ['Grizzly Bears']));
    expect(Object.keys(getPlayerView(at('Forest'), 'p2').combat!.canBlock!).length).toBe(1);
    expect(Object.keys(getPlayerView(at('Homeward Path'), 'p2').combat!.canBlock ?? {}).length).toBe(0);
  });
  it('Curtain of Light: an unblocked attacker becomes blocked and deals no damage', () => {
    let s = game({ p1Board: ['Craw Wurm'], p2Hand: ['Curtain of Light'], p2Board: many(2, 'Plains') });
    s = until(attack(toAttack(s), ['Craw Wurm']), (x) => x.step === 'declareBlockers' && x.priority === 'p2');
    s = cast(s, 'Curtain of Light', [boardCard(s, 'p1', 'Craw Wurm').id], undefined, 'p2');
    s = until(s, (x) => x.step === 'main2');
    expect(s.players.p2.life).toBe(20);
  });
  it('a band is blocked together', () => {
    let s = game({ p1Board: ['Benalish Hero', 'Hill Giant'], p2Board: ['Craw Wurm'] });
    let asked = false;
    s = attack(toAttack(s), ['Benalish Hero', 'Hill Giant'], 'p1', (x) => { asked = true; return x.pending!.kind === 'cards' ? { selected: x.pending!.candidates!.slice(0, x.pending!.max).map((c) => c.instanceId) } : { yes: true }; });
    expect(asked).toBe(true);
    s = toBlock(s);
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [boardCard(s, 'p2', 'Craw Wurm').id]: boardCard(s, 'p1', 'Hill Giant').id } }).state;
    s = until(s, (x) => x.step === 'main2');
    expect(s.players.p2.life).toBe(20);
    expect(on(s, 'p2', 'Craw Wurm')).toBe(false);
  });
});

describe('Auras on players and other attachments', () => {
  it('Curse of Vitality: the enchanted player is attacked, the attacker and the enchanter gain life', () => {
    const mine = attack(toAttack(game({ p1Board: ['Curse of Vitality', 'Grizzly Bears'] }, [['Curse of Vitality', 'p2']])), ['Grizzly Bears']);
    expect([mine.players.p1.life, mine.players.p2.life]).toEqual([22, 18]);
    const theirs = attack(toAttack(game({ p1Board: ['Curse of Vitality'], p2Board: ['Grizzly Bears'] }, [['Curse of Vitality', 'p1']]), 'p2'), ['Grizzly Bears'], 'p2');
    expect([theirs.players.p1.life, theirs.players.p2.life]).toEqual([20, 22]);
  });
  it('Curse of Shallow Graves gives the attacking player the token', () => {
    const s = attack(toAttack(game({ p1Board: ['Curse of Shallow Graves'], p2Board: ['Grizzly Bears'] }, [['Curse of Shallow Graves', 'p1']]), 'p2'), ['Grizzly Bears'], 'p2');
    expect([s.players.p1.battlefield.length, s.players.p2.battlefield.filter((x) => x.isToken && x.tapped).length]).toEqual([1, 1]);
  });
  it('Curse of Thirst counts the Curses on that player only', () => {
    let s = game({ p1Board: ['Curse of Thirst', 'Curse of Vitality', 'Curse of Bounty'] }, [['Curse of Thirst', 'p2'], ['Curse of Vitality', 'p2'], ['Curse of Bounty', 'p1']]);
    s = turnOf(s, 'p2');
    expect(s.players.p2.life).toBe(18);
  });
  it('Curses act on the enchanted player each upkeep and draw step', () => {
    let s = game({ p1Board: ['Curse of the Bloody Tome', 'Curse of Obsession'], p2Graveyard: ['Grizzly Bears'] }, [['Curse of the Bloody Tome', 'p2'], ['Curse of Obsession', 'p2']]);
    s = turnOf(s, 'p2');
    expect([s.players.p2.graveyard.length, s.players.p2.hand.length, s.players.p1.hand.length]).toEqual([3, 3, 0]);
    s = turnOf(s, 'p1');
    expect(s.players.p2.hand.length).toBe(0);
    s = game({ p1Board: ['Curse of Oblivion', 'Cruel Reality'], p2Board: ['Craw Wurm'], p2Graveyard: many(3, 'Forest') }, [['Curse of Oblivion', 'p2'], ['Cruel Reality', 'p2']]);
    s = turnOf(s, 'p2');
    expect([s.players.p2.exile.length, on(s, 'p2', 'Craw Wurm'), s.players.p2.life]).toEqual([2, false, 20]);
    expect(turnOf(s, 'p2').players.p2.life).toBe(15);
  });
  it('Aura Finesse moves an Aura', () => {
    let s = game({ p1Hand: ['Aura Finesse'], p1Board: ['Island', 'Grizzly Bears', 'Hill Giant', 'Holy Strength'] }, [['Holy Strength', 'Grizzly Bears']]);
    s = cast(s, 'Aura Finesse', [boardCard(s, 'p1', 'Holy Strength').id, boardCard(s, 'p1', 'Hill Giant').id]);
    expect([size(s, boardCard(s, 'p1', 'Grizzly Bears')), size(s, boardCard(s, 'p1', 'Hill Giant'))]).toEqual(['2/2', '4/5']);
  });
  it("On Serra's Wings makes it legendary", () => {
    const s = game({ p1Board: ['Grizzly Bears', "On Serra's Wings"] }, [["On Serra's Wings", 'Grizzly Bears']]);
    expect(defOf(s, boardCard(s, 'p1', 'Grizzly Bears').id).supertypes).toEqual(['legendary']);
  });
});

describe('"as long as" and lasting changes', () => {
  it('Halam Djinn shrinks while red is the most common colour', () => {
    const at = (other: string[]): string => { const s = game({ p1Board: ['Halam Djinn'], p2Board: other }); return size(s, boardCard(s, 'p1', 'Halam Djinn')); };
    expect([at([]), at(['Grizzly Bears']), at(['Grizzly Bears', 'Craw Wurm'])]).toEqual(['4/3', '4/3', '6/5']);
  });
  it('Enduring Courage comes back as an enchantment only', () => {
    let s = game({ p1Hand: ['Murder', 'Murder'], p1Board: ['Enduring Courage', ...many(6, 'Swamp')] });
    s = cast(s, 'Murder', [boardCard(s, 'p1', 'Enduring Courage').id]);
    const d = defOf(s, boardCard(s, 'p1', 'Enduring Courage').id);
    expect(d.cardTypes).toEqual(['enchantment']);
    s = turnOf(s, 'p1');
    expect(defOf(s, boardCard(s, 'p1', 'Enduring Courage').id).cardTypes).toEqual(['enchantment']);
  });
  it('a bonus until end of combat ends with the combat', () => {
    let s = attack(toAttack(game({ p1Board: ['Murk Dwellers'] })), ['Murk Dwellers']);
    s = until(s, (x) => x.step === 'main2');
    expect([s.players.p2.life, size(s, boardCard(s, 'p1', 'Murk Dwellers'))]).toEqual([16, '2/2']);
  });
  it('Nevinyrral cannot be the target of creature abilities or artifacts, but of an instant', () => {
    const s = game({ active: 'p2', p1Board: ['Nevinyrral, Urborg Tyrant'], p2Hand: ['Murder', 'Pacifism'], p2Board: [...many(3, 'Swamp'), ...many(2, 'Plains')] });
    const n = boardCard(s, 'p1', 'Nevinyrral, Urborg Tyrant').id;
    expect([casts(s, 'Murder', 'p2').some((a) => a.targets?.[0] === n), casts(s, 'Pacifism', 'p2').some((a) => a.targets?.[0] === n)]).toEqual([true, false]);
  });
});

describe('words bound to the right object', () => {
  it('Spreading Plague destroys the other creatures that share a colour with the new one', () => {
    let s = game({ p1Hand: ['Grizzly Bears'], p1Board: ['Spreading Plague', 'Elvish Visionary', ...many(2, 'Forest')], p2Board: ['Craw Wurm', 'Walking Corpse'] });
    s = cast(s, 'Grizzly Bears');
    expect([on(s, 'p1', 'Grizzly Bears'), on(s, 'p1', 'Elvish Visionary'), on(s, 'p2', 'Craw Wurm'), on(s, 'p2', 'Walking Corpse')]).toEqual([true, false, false, true]);
  });
  it('Structural Collapse takes an artifact and a land', () => {
    let s = game({ p1Hand: ['Structural Collapse'], p1Board: many(6, 'Mountain'), p2Board: ['Ornithopter', 'Forest', 'Island'] });
    s = cast(s, 'Structural Collapse', ['p2']);
    expect([on(s, 'p2', 'Ornithopter'), s.players.p2.battlefield.length, s.players.p2.life]).toEqual([false, 1, 18]);
  });
  it('Crown of Vigor helps the enchanted creature and those of its types, not the rest', () => {
    let s = game({ p1Board: ['Llanowar Elves', 'Elvish Visionary', 'Grizzly Bears', 'Crown of Vigor'] }, [['Crown of Vigor', 'Llanowar Elves']]);
    s = use(s, 'Crown of Vigor');
    expect(['Llanowar Elves', 'Elvish Visionary', 'Grizzly Bears'].map((n) => size(s, boardCard(s, 'p1', n)))).toEqual(['2/2', '2/2', '2/2']);
  });
  it('Giant Turtle cannot attack two turns running', () => {
    let s = attack(toAttack(game({ p1Board: ['Giant Turtle', 'Grizzly Bears'] })), ['Giant Turtle']);
    s = toAttack(turnOf(turnOf(s, 'p2'), 'p1'));
    const id = boardCard(s, 'p1', 'Giant Turtle').id;
    expectRejected(s, 'p1', { type: 'declareAttackers', attackers: [id] });
    s = toAttack(turnOf(turnOf(s, 'p2'), 'p1'));
    expect(attack(s, ['Giant Turtle']).players.p2.life).toBeLessThan(20);
  });
  it('Fight to the Death destroys the blockers and what they blocked', () => {
    let s = attack(toAttack(game({ p1Board: ['Craw Wurm', 'Grizzly Bears', 'Mountain', 'Plains'], p1Hand: ['Fight to the Death'], p2Board: ['Walking Corpse'] })), ['Craw Wurm', 'Grizzly Bears']);
    s = toBlock(s);
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [boardCard(s, 'p2', 'Walking Corpse').id]: boardCard(s, 'p1', 'Craw Wurm').id } }).state;
    s = until(s, (x) => x.priority === 'p1');
    s = cast(s, 'Fight to the Death');
    expect([on(s, 'p1', 'Craw Wurm'), on(s, 'p1', 'Grizzly Bears'), on(s, 'p2', 'Walking Corpse')]).toEqual([false, true, false]);
  });
  it('creatures tougher than they are strong hit with their toughness', () => {
    let s = attack(toAttack(game({ p1Board: ['Bedrock Tortoise', 'Grizzly Bears'] })), ['Bedrock Tortoise', 'Grizzly Bears']);
    s = until(s, (x) => x.step === 'main2');
    expect(s.players.p2.life).toBe(12);
  });
  it('an attacker stays blocked when its blocker is taken out of combat', () => {
    let s = attack(toAttack(game({ p1Board: ['Craw Wurm', 'Labyrinth of Skophos', ...many(4, 'Mountain')], p2Board: ['Walking Corpse'] })), ['Craw Wurm']);
    s = toBlock(s);
    const corpse = boardCard(s, 'p2', 'Walking Corpse').id;
    s = until(play(s, 'p2', { type: 'declareBlockers', blocks: { [corpse]: boardCard(s, 'p1', 'Craw Wurm').id } }).state, (x) => x.priority === 'p1');
    s = until(use(s, 'Labyrinth of Skophos', [corpse]), (x) => x.step === 'main2');
    expect([on(s, 'p2', 'Walking Corpse'), s.players.p2.life]).toEqual([true, 20]);
  });
  it('another creature that entered this turn counts even after it is gone', () => {
    let s = game({ p1Hand: ['Grizzly Bears', 'Lightning Bolt'], p1Board: ['Wary Farmer', 'Bristlebane Outrider', ...many(2, 'Forest'), 'Mountain'] });
    const now = (x: GameState): string => size(x, boardCard(x, 'p1', 'Bristlebane Outrider'));
    expect(now(s)).toBe('3/5');
    s = cast(s, 'Grizzly Bears');
    expect(now(s)).toBe('5/5');
    s = cast(s, 'Lightning Bolt', [boardCard(s, 'p1', 'Grizzly Bears').id]);
    expect([on(s, 'p1', 'Grizzly Bears'), now(s)]).toEqual([false, '5/5']);
    expect(now(turnOf(s, 'p2'))).toBe('3/5');
  });
  it('Time Elemental deals its damage at end of combat, with the sacrifice', () => {
    let s = attack(toAttack(game({ p1Board: ['Time Elemental'], p2Board: ['Grizzly Bears'] })), ['Time Elemental']);
    expect([on(s, 'p1', 'Time Elemental'), s.players.p1.life]).toEqual([true, 20]);
    s = until(s, (x) => x.step === 'main2');
    expect([on(s, 'p1', 'Time Elemental'), s.players.p1.life]).toEqual([false, 15]);
  });
  it('"can\'t be blocked this combat" ends with that combat', () => {
    let s = attack(toAttack(game({ p1Board: ["Yuan Shao's Infantry"], p2Board: ['Grizzly Bears'] })), ["Yuan Shao's Infantry"]);
    s = until(s, (x) => x.step === 'main2');
    expect([s.players.p2.life, hasKeyword(s, boardCard(s, 'p1', "Yuan Shao's Infantry"), 'unblockable')]).toEqual([18, false]);
  });
  it('Burn Together sacrifices the creature that dealt the damage', () => {
    const s = game({ p1Hand: ['Callous Sell-Sword'], p1Board: ['Craw Wurm', 'Mountain'], p2Board: ['Hill Giant'] });
    const wurm = boardCard(s, 'p1', 'Craw Wurm').id, giant = boardCard(s, 'p2', 'Hill Giant').id;
    const a = casts(s, 'Callous Sell-Sword').find((x) => x.targets?.[0] === wurm && x.targets[1] === giant)!;
    const done = settle(play(s, 'p1', a).state);
    expect([on(done, 'p1', 'Craw Wurm'), on(done, 'p2', 'Hill Giant')]).toEqual([false, false]);
  });
  it('Blast Zone counts the counters it had', () => {
    let s = game({ p1Board: ['Blast Zone', ...many(4, 'Mountain')], p2Board: ['Llanowar Elves', 'Grizzly Bears'] });
    boardCard(s, 'p1', 'Blast Zone').counters = { charge: 1 };
    const id = boardCard(s, 'p1', 'Blast Zone').id;
    const acts = getLegalActions(s, 'p1').filter((x): x is Use => x.type === 'activateAbility' && x.permanent === id);
    s = settle(play(s, 'p1', acts.find((x) => x.ability === 1) ?? acts.at(-1)!).state);
    expect([on(s, 'p2', 'Llanowar Elves'), on(s, 'p2', 'Grizzly Bears')]).toEqual([false, true]);
  });
  it('"as long as it\'s legendary" is about the equipped creature, not the Equipment', () => {
    const s = game({ p1Board: ['Grizzly Bears', "Tenza, Godo's Maul"] });
    boardCard(s, 'p1', "Tenza, Godo's Maul").attachedTo = boardCard(s, 'p1', 'Grizzly Bears').id;
    boardCard(s, 'p1', 'Grizzly Bears').attachments = [boardCard(s, 'p1', "Tenza, Godo's Maul").id];
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('3/3');
  });
  it('Mizzium Tank is a creature only until end of turn', () => {
    let s = cast(game({ p1Hand: ['Lightning Bolt'], p1Board: ['Mizzium Tank', 'Mountain'] }), 'Lightning Bolt', ['p2']);
    const id = s.players.p1.battlefield.find((x) => defOf(s, x.id).name === 'Mizzium Tank')!.id;
    const tank = (x: GameState): string[] => defOf(x, id).cardTypes;
    s = settle(s);
    expect(tank(s)).toContain('creature');
    s = turnOf(s, 'p2');
    expect(tank(s)).toEqual(['artifact']);
  });
  it('what can\'t be the target of spells can still be the target of abilities', () => {
    const s = game({ p1Hand: ['Lightning Bolt', 'Spectral Shield'], p1Board: ['Grizzly Bears', 'Prodigal Sorcerer', 'Mountain', 'Plains', ...many(2, 'Island')] });
    const bears = boardCard(s, 'p1', 'Grizzly Bears').id;
    const aims = (x: GameState): boolean => casts(x, 'Lightning Bolt').some((a) => a.targets?.includes(bears));
    expect(aims(s)).toBe(true);
    const done = cast(s, 'Spectral Shield', [bears]);
    expect([aims(done), size(done, boardCard(done, 'p1', 'Grizzly Bears'))]).toEqual([false, '2/4']);
    expect(getLegalActions(done, 'p1').some((a) => a.type === 'activateAbility' && a.targets?.includes(bears))).toBe(true);
  });
});
