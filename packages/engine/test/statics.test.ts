// Outcomes of continuous effects, restrictions, replacement effects and choices made on entering.
import { describe, expect, it } from 'vitest';
import {
  completeBlocks, defOf, effectivePower, effectiveToughness, getLegalActions, getPlayerView, hasKeyword, type Action, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { refreshDerived } from '../src/layers.js';
import { boardCard, expectRejected, freshGame, handCard, play, type ScenarioOptions } from './scenario.js';

const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = many(20, 'Mountain');
type Answer = Partial<Extract<Action, { type: 'resolveChoice' }>>;
type Pick = (s: GameState) => Answer | null;

/** A game with libraries, and Auras or Equipment put on creatures: [aura, host]. */
function game(o: ScenarioOptions, on: [string, string][] = [], chosen: Record<string, Permanent['chosen']> = {}): GameState {
  const s = freshGame({ p1Library: lib, p2Library: lib, ...o });
  const all = (['p1', 'p2'] as const).flatMap((p) => s.players[p].battlefield);
  const named = (n: string): Permanent => all.find((x) => defOf(s, x.id).name === n)!;
  for (const [a, h] of on) { named(a).attachedTo = named(h).id; named(h).attachments.push(named(a).id); }
  all.forEach((x, i) => { x.stamp = i + 1; });
  s.clock = all.length + 1;
  for (const [n, c] of Object.entries(chosen)) named(n).chosen = c;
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
/** Answer a "choose one" prompt with the option of this name. */
const choose = (name: string): Pick => (s) => (s.pending?.kind === 'option' ? { option: s.pending.options!.indexOf(name) } : null);
type Cast = Extract<Action, { type: 'castSpell' }>;
const casts = (s: GameState, name: string, p: PlayerId = 'p1'): Cast[] => {
  const id = s.players[p].hand.find((x) => defOf(s, x).name === name);
  return getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && a.card === id);
};
function cast(s: GameState, name: string, target?: string, pick?: Pick, p: PlayerId = 'p1'): GameState {
  const a = casts(s, name, p).find((x) => !target || JSON.stringify(x).includes(`"${target}"`));
  if (!a) throw new Error(`can't cast ${name}`);
  return settle(play(s, p, a).state, pick);
}
const land = (s: GameState, name: string, pick?: Pick): GameState => settle(play(s, 'p1', { type: 'playLand', card: handCard(s, 'p1', name) }).state, pick);
const abilities = (s: GameState, id: string, p: PlayerId = 'p1') => getLegalActions(s, p).filter((a): a is Extract<Action, { type: 'activateAbility' }> => a.type === 'activateAbility' && a.permanent === id);
const size = (s: GameState, p: PlayerId, name: string): string => { const x = boardCard(s, p, name); return `${effectivePower(s, x)}/${effectiveToughness(s, x)}`; };
const has = (s: GameState, p: PlayerId, name: string, k: Parameters<typeof hasKeyword>[2]): boolean => hasKeyword(s, boardCard(s, p, name), k);
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => defOf(s, id).name);
const field = (s: GameState, p: PlayerId): string[] => names(s, s.players[p].battlefield.map((x) => x.id));
const until = (s: GameState, done: (s: GameState) => boolean): GameState => {
  for (let i = 0; i < 80 && !done(s); i++) s = s.pending ? settle(s) : play(s, s.priority!, { type: 'pass' }).state;
  if (!done(s)) throw new Error('never got there');
  return s;
};
/** p1 attacks with these; ends in the declare blockers step with p2 to act. */
function attack(s: GameState, ...who: string[]): GameState {
  s = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1' && !x.combat);
  s = play(s, 'p1', { type: 'declareAttackers', attackers: who.map((n) => boardCard(s, 'p1', n).id) }).state;
  return until(s, (x) => x.step === 'declareBlockers' && x.priority === 'p2');
}
const blockWith = (s: GameState, pairs: [string, string][]): Action => ({ type: 'declareBlockers', blocks: Object.fromEntries(pairs.map(([b, a]) => [boardCard(s, 'p2', b).id, boardCard(s, 'p1', a).id])) });
const afterCombat = (s: GameState): GameState => until(s, (x) => x.step === 'main2' || x.phase === 'ended');

describe('what permanents are', () => {
  it('Lignify replaces size, type and abilities, and the creature gets them back', () => {
    let s = game({ p1Board: ['Serra Angel', 'Lignify'] }, [['Lignify', 'Serra Angel']]);
    expect(size(s, 'p1', 'Serra Angel')).toBe('0/4');
    expect(has(s, 'p1', 'Serra Angel', 'flying')).toBe(false);
    expect(defOf(s, boardCard(s, 'p1', 'Serra Angel').id).subtypes).toEqual(['Treefolk']);
    s = game({ p1Board: ['Serra Angel', 'Lignify', ...many(3, 'Forest')], p1Hand: ['Naturalize'] }, [['Lignify', 'Serra Angel']]);
    s = cast(s, 'Naturalize', boardCard(s, 'p1', 'Lignify').id);
    expect(size(s, 'p1', 'Serra Angel')).toBe('4/4');
    expect(has(s, 'p1', 'Serra Angel', 'flying')).toBe(true);
    expect(s.derived).toBeUndefined();
  });
  it('a set size replaces one a card works out for itself, while bonuses still count', () => {
    const s = game({ p1Hand: many(5, 'Mountain'), p1Board: ['Maro', 'Lignify', 'Glorious Anthem'] }, [['Lignify', 'Maro']]);
    expect(size(s, 'p1', 'Maro')).toBe('1/5');
    expect(size(game({ p1Hand: many(5, 'Mountain'), p1Board: ['Maro'] }), 'p1', 'Maro')).toBe('5/5');
  });
  it('Humility strips abilities but not a later grant', () => {
    expect(has(game({ p1Board: ['Serra Angel', 'Humility', 'Archetype of Imagination'] }), 'p1', 'Serra Angel', 'flying')).toBe(false);
    const s = game({ p1Board: ['Serra Angel', 'Humility', 'Levitation'] });
    expect(size(s, 'p1', 'Serra Angel')).toBe('1/1');
    expect(has(s, 'p1', 'Serra Angel', 'flying')).toBe(true);
    expect(has(s, 'p1', 'Serra Angel', 'vigilance')).toBe(false);
  });
  it('Blood Moon makes nonbasic lands tap for red only', () => {
    const s = game({ p1Board: ['Blood Moon', 'Watery Grave', 'Island'] });
    expect(defOf(s, boardCard(s, 'p1', 'Watery Grave').id).mana?.colors).toEqual(['R']);
    expect(defOf(s, boardCard(s, 'p1', 'Island').id).mana?.colors).toEqual(['U']);
  });
  it('an animated artifact is a 5/5 creature that can attack', () => {
    const s = game({ p1Board: ['Spellbook', 'Ensoul Artifact'] }, [['Ensoul Artifact', 'Spellbook']]);
    expect(size(s, 'p1', 'Spellbook')).toBe('5/5');
    expect(getPlayerView(s, 'p1').players.p1.battlefield[0]!.canAttack).toBe(true);
  });
  it('Erebos is a creature only with enough devotion', () => {
    const is = (b: string[]): boolean => { const s = game({ p1Board: ['Erebos, God of the Dead', ...b] }); return defOf(s, boardCard(s, 'p1', 'Erebos, God of the Dead').id).cardTypes.includes('creature'); };
    expect(is([])).toBe(false);
    expect(is(many(3, 'Blood Artist'))).toBe(false);
    expect(is(many(4, 'Blood Artist'))).toBe(true);
  });
  it('Archetype of Imagination keeps opponents from flying at all', () => {
    let s = game({ p1Board: ['Archetype of Imagination'], p2Board: ['Grizzly Bears', 'Serra Angel', ...many(2, 'Island')], p2Hand: ['Jump'] });
    expect(has(s, 'p2', 'Serra Angel', 'flying')).toBe(false);
    s = play(s, 'p1', { type: 'pass' }).state;
    if (s.priority === 'p2' && casts(s, 'Jump', 'p2').length) s = cast(s, 'Jump', boardCard(s, 'p2', 'Grizzly Bears').id, undefined, 'p2');
    expect(has(s, 'p2', 'Grizzly Bears', 'flying')).toBe(false);
  });
});

describe('granted abilities', () => {
  it('Cryptolith Rite lets creatures tap for mana', () => {
    const s = game({ p1Hand: ['Grizzly Bears'], p1Board: ['Cryptolith Rite', 'Elvish Mystic', 'Serra Angel'] });
    expect(casts(s, 'Grizzly Bears')).toHaveLength(1);
    expect(casts(game({ p1Hand: ['Grizzly Bears'], p1Board: ['Elvish Mystic', 'Serra Angel'] }), 'Grizzly Bears')).toHaveLength(0);
  });
  it('a quoted ability can be used and seen by the client', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Arcane Teachings'] }, [['Arcane Teachings', 'Grizzly Bears']]);
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    const v = getPlayerView(s, 'p1');
    const shown = v.players.p1.battlefield[0]!;
    expect(v.defs[shown.cardId]?.activated).toHaveLength(1);
    expect(v.defs[shown.cardId]?.art).toBeTruthy();
    s = settle(play(s, 'p1', abilities(s, bear).find((a) => a.targets?.includes('p2'))!).state);
    expect(s.players.p2.life).toBe(19);
  });
  it('an ability gained until end of turn is gone the next turn', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Island'], p1Hand: ['Retraction Helix'], p2Board: ['Serra Angel'] });
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    s = cast(s, 'Retraction Helix', bear);
    expect(abilities(s, bear).length).toBeGreaterThan(0);
    const used = settle(play(s, 'p1', abilities(s, bear).find((a) => a.targets?.includes(boardCard(s, 'p2', 'Serra Angel').id))!).state);
    expect(field(used, 'p2')).toEqual([]);
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(defOf(s, bear).activated).toBeUndefined();
  });
  it('Turn to Frog lasts until end of turn', () => {
    let s = game({ p1Board: many(2, 'Island'), p1Hand: ['Turn to Frog'], p2Board: ['Serra Angel'] });
    s = cast(s, 'Turn to Frog', boardCard(s, 'p2', 'Serra Angel').id);
    expect(size(s, 'p2', 'Serra Angel')).toBe('1/1');
    expect(has(s, 'p2', 'Serra Angel', 'flying')).toBe(false);
    expect(defOf(s, boardCard(s, 'p2', 'Serra Angel').id)).toMatchObject({ colors: ['U'], subtypes: ['Frog'] });
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(size(s, 'p2', 'Serra Angel')).toBe('4/4');
    expect(has(s, 'p2', 'Serra Angel', 'flying')).toBe(true);
  });
});

describe('choices', () => {
  it('a creature type chosen on entering shapes the card and is shown', () => {
    let s = game({ p1Hand: ['Adaptive Automaton'], p1Board: ['Llanowar Elves', 'Grizzly Bears', ...many(3, 'Forest')] });
    s = cast(s, 'Adaptive Automaton', undefined, choose('Elf'));
    expect(size(s, 'p1', 'Llanowar Elves')).toBe('2/2');
    expect(size(s, 'p1', 'Grizzly Bears')).toBe('2/2');
    expect(defOf(s, boardCard(s, 'p1', 'Adaptive Automaton').id).subtypes).toContain('Elf');
    expect(getPlayerView(s, 'p2').players.p1.battlefield.find((x) => x.chosen)?.chosen).toEqual(['Elf']);
  });
  it('Coldsteel Heart makes the chosen colour', () => {
    let s = game({ p1Hand: ['Coldsteel Heart'], p1Board: many(2, 'Mountain') });
    s = cast(s, 'Coldsteel Heart', undefined, choose('Blue'));
    const heart = boardCard(s, 'p1', 'Coldsteel Heart');
    expect(heart.tapped).toBe(true);
    expect(defOf(s, heart.id).mana?.colors).toEqual(['U']);
  });
  it('a colour chosen by a spell gives protection from it', () => {
    let s = game({ p1Hand: ['Gods Willing'], p1Board: ['Grizzly Bears', 'Plains'], p2Hand: ['Lightning Bolt', 'Doom Blade'], p2Board: [...many(1, 'Mountain'), ...many(2, 'Swamp')] });
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    s = cast(s, 'Gods Willing', bear, choose('Red'));
    s = play(s, 'p1', { type: 'pass' }).state;
    expect(casts(s, 'Lightning Bolt', 'p2').some((a) => a.targets?.includes(bear))).toBe(false);
    expect(casts(s, 'Doom Blade', 'p2').some((a) => a.targets?.includes(bear))).toBe(true);
  });
  it('Wild Mongrel changes colour until end of turn', () => {
    let s = game({ p1Hand: ['Island'], p1Board: ['Wild Mongrel'] });
    const id = boardCard(s, 'p1', 'Wild Mongrel').id;
    s = settle(play(s, 'p1', abilities(s, id)[0]!).state, choose('Black'));
    expect(size(s, 'p1', 'Wild Mongrel')).toBe('3/3');
    expect(defOf(s, id).colors).toEqual(['B']);
  });
  it('a shock land asks for 2 life, a reveal land for a card', () => {
    const s = game({ p1Hand: ['Watery Grave'] });
    const paid = land(s, 'Watery Grave');
    expect([paid.players.p1.life, boardCard(paid, 'p1', 'Watery Grave').tapped]).toEqual([18, false]);
    const not = land(s, 'Watery Grave', () => ({ yes: false }));
    expect([not.players.p1.life, boardCard(not, 'p1', 'Watery Grave').tapped]).toEqual([20, true]);
    expect(boardCard(land(game({ p1Hand: ['Fortified Village', 'Forest'] }), 'Fortified Village'), 'p1', 'Fortified Village').tapped).toBe(false);
    expect(boardCard(land(game({ p1Hand: ['Fortified Village', 'Island'] }), 'Fortified Village'), 'p1', 'Fortified Village').tapped).toBe(true);
  });
});

describe('rules for players', () => {
  it('Rule of Law stops the second spell', () => {
    let s = game({ p1Hand: ['Lightning Bolt', 'Shock'], p1Board: ['Rule of Law', ...many(2, 'Mountain')] });
    s = cast(s, 'Lightning Bolt', 'p2');
    expect(casts(s, 'Shock')).toHaveLength(0);
  });
  it('Ghostly Prison charges for each attacker', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Serra Angel', ...many(3, 'Mountain')], p2Board: ['Ghostly Prison'] });
    s = until(s, (x) => x.step === 'declareAttackers' && x.priority === 'p1');
    const [a, b] = ['Grizzly Bears', 'Serra Angel'].map((n) => boardCard(s, 'p1', n).id) as [string, string];
    expectRejected(s, 'p1', { type: 'declareAttackers', attackers: [a, b] });
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [b] }).state;
    expect(s.players.p1.battlefield.filter((x) => x.tapped && defOf(s, x.id).name === 'Mountain')).toHaveLength(2);
  });
  it('Prowling Serpopard protects creature spells from counters', () => {
    const run = (board: string[]): string[] => {
      let s = game({ p1Hand: ['Grizzly Bears'], p1Board: [...board, ...many(2, 'Forest')], p2Hand: ['Cancel'], p2Board: many(3, 'Island') });
      s = play(s, 'p1', casts(s, 'Grizzly Bears')[0]!).state;
      if (s.priority === 'p1') s = play(s, 'p1', { type: 'pass' }).state;
      return field(cast(s, 'Cancel', undefined, undefined, 'p2'), 'p1');
    };
    expect(run(['Prowling Serpopard'])).toContain('Grizzly Bears');
    expect(run([])).not.toContain('Grizzly Bears');
  });
  it('Stony Silence turns off artifact abilities, mana included', () => {
    const s = game({ p1Hand: ['Grizzly Bears'], p1Board: ['Stony Silence', 'Sol Ring', 'Forest'] });
    expect(casts(s, 'Grizzly Bears')).toHaveLength(0);
  });
  it('Platinum Angel keeps its controller in the game', () => {
    let s = game({ p1Life: 1, p1Board: ['Platinum Angel'], p2Hand: ['Lightning Bolt'], p2Board: ['Mountain'] });
    s = play(s, 'p1', { type: 'pass' }).state;
    s = cast(s, 'Lightning Bolt', 'p1', undefined, 'p2');
    expect(s.players.p1.life).toBe(-2);
    expect(s.phase).toBe('play');
  });
  it('costs go up and down', () => {
    const can = (hand: string, board: string[]): boolean => casts(game({ p1Hand: [hand], p1Board: board }), hand).length > 0;
    expect(can('Lightning Bolt', ['Mountain', 'Sphere of Resistance'])).toBe(false);
    expect(can('Lightning Bolt', ['Mountain', 'Mountain', 'Sphere of Resistance'])).toBe(true);
    expect(can('Grizzly Bears', ['Forest', 'Forest', 'Thalia, Guardian of Thraben'])).toBe(true);
    expect(can('Divination', ['Island', 'Island', 'Goblin Electromancer'])).toBe(true);
    const s = game({ p1Board: ['Training Grounds', 'Turtle-Duck', 'Forest'] });
    expect(abilities(s, boardCard(s, 'p1', 'Turtle-Duck').id)).toHaveLength(1);
  });
  it('Jin-Gitaxias makes the opponent discard down', () => {
    let s = game({ p1Board: ['Jin-Gitaxias, Core Augur'], p2Hand: many(3, 'Island'), active: 'p2' });
    s = until(s, (x) => x.activePlayer === 'p1');
    expect(s.players.p2.hand).toHaveLength(0);
  });
  it('Seedborn Muse untaps in the opponent\'s untap step', () => {
    let s = game({ p1Board: ['Seedborn Muse', 'Forest'], p1Tapped: ['Forest'] });
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(boardCard(s, 'p1', 'Forest').tapped).toBe(false);
  });
});

describe('blocking', () => {
  it('everything able to block a lure does', () => {
    let s = game({ p1Board: ['Prized Unicorn', 'Serra Angel'], p2Board: ['Grizzly Bears', 'Hill Giant', 'Air Elemental'] });
    s = attack(s, 'Prized Unicorn', 'Serra Angel');
    expectRejected(s, 'p2', { type: 'pass' });
    expectRejected(s, 'p2', blockWith(s, [['Air Elemental', 'Serra Angel']]));
    const all = completeBlocks(s, 'p2', {});
    expect(Object.keys(all)).toHaveLength(3);
    expect(getPlayerView(s, 'p2').combat?.mustBlock).toEqual(all);
    play(s, 'p2', { type: 'declareBlockers', blocks: all });
  });
  it('a creature that needs three blockers', () => {
    let s = game({ p1Board: ['Troll of Khazad-dûm'], p2Board: ['Grizzly Bears', 'Hill Giant', 'Air Elemental'] });
    s = attack(s, 'Troll of Khazad-dûm');
    expectRejected(s, 'p2', blockWith(s, [['Grizzly Bears', 'Troll of Khazad-dûm'], ['Hill Giant', 'Troll of Khazad-dûm']]));
    play(s, 'p2', blockWith(s, [['Grizzly Bears', 'Troll of Khazad-dûm'], ['Hill Giant', 'Troll of Khazad-dûm'], ['Air Elemental', 'Troll of Khazad-dûm']]));
  });
  it('Bower Passage keeps fliers from blocking its controller', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Bower Passage'], p2Board: ['Air Elemental', 'Hill Giant'] });
    s = attack(s, 'Grizzly Bears');
    expectRejected(s, 'p2', blockWith(s, [['Air Elemental', 'Grizzly Bears']]));
    play(s, 'p2', blockWith(s, [['Hill Giant', 'Grizzly Bears']]));
  });
  it('protection from a type stops blocks and damage', () => {
    let s = game({ p1Board: ['Baneslayer Angel'], p2Board: ['Shivan Dragon', 'Air Elemental'] });
    s = attack(s, 'Baneslayer Angel');
    expectRejected(s, 'p2', blockWith(s, [['Shivan Dragon', 'Baneslayer Angel']]));
    play(s, 'p2', blockWith(s, [['Air Elemental', 'Baneslayer Angel']]));
  });
  it('High Alert assigns damage by toughness and lets walls attack', () => {
    let s = game({ p1Board: ['High Alert', 'Fog Bank', 'Wall of Wood'], p2Board: ['Grizzly Bears'] });
    s = afterCombat(attack(s, 'Wall of Wood'));
    expect(s.players.p2.life).toBe(17);
  });
});

describe('replacement effects', () => {
  it('Furnace of Rath doubles damage to players and creatures', () => {
    let s = game({ p1Hand: ['Shock'], p1Board: ['Furnace of Rath', 'Mountain'] });
    s = cast(s, 'Shock', 'p2');
    expect(s.players.p2.life).toBe(16);
  });
  it('life gain can be doubled, turned to loss or stopped', () => {
    const gain = (o: ScenarioOptions): number => cast(game({ p1Hand: ['Angel\'s Mercy'], ...o, p1Board: [...many(4, 'Plains'), ...(o.p1Board ?? [])] }), 'Angel\'s Mercy').players.p1.life;
    expect(gain({})).toBe(27);
    expect(gain({ p1Board: ['Rhox Faithmender'] })).toBe(34);
    expect(gain({ p2Board: ['Tainted Remedy'] })).toBe(13);
    expect(gain({ p2Board: ['Sulfuric Vortex'] })).toBe(20);
  });
  it('Thought Reflection doubles draws', () => {
    const s = cast(game({ p1Hand: ['Divination'], p1Board: ['Thought Reflection', ...many(3, 'Island')] }), 'Divination');
    expect(s.players.p1.hand).toHaveLength(4);
  });
  it('tokens and counters are multiplied', () => {
    let s = cast(game({ p1Hand: ['Dragon Fodder'], p1Board: ['Parallel Lives', 'Doubling Season', ...many(2, 'Mountain')] }), 'Dragon Fodder');
    expect(field(s, 'p1').filter((n) => n.startsWith('Goblin'))).toHaveLength(8);
    s = game({ p1Hand: ['Battlegrowth'], p1Board: ['Hardened Scales', 'Grizzly Bears', 'Forest'], p2Board: ['Hill Giant'] });
    expect(size(cast(s, 'Battlegrowth', boardCard(s, 'p1', 'Grizzly Bears').id), 'p1', 'Grizzly Bears')).toBe('4/4');
    expect(boardCard(cast(s, 'Battlegrowth', boardCard(s, 'p2', 'Hill Giant').id), 'p2', 'Hill Giant').plus1Counters).toBe(1);
  });
  it('Metallic Mimic gives others of its type a counter', () => {
    const s = cast(game({ p1Hand: ['Llanowar Elves'], p1Board: ['Metallic Mimic', 'Forest'] }, [], { 'Metallic Mimic': { type: 'Elf' } }), 'Llanowar Elves');
    expect(size(s, 'p1', 'Llanowar Elves')).toBe('2/2');
  });
  it('Rest in Peace exiles what would go to a graveyard, so nothing dies', () => {
    let s = game({ p1Hand: ['Shock'], p1Board: ['Rest in Peace', 'Blood Artist', 'Mountain'], p2Board: ['Grizzly Bears'] });
    s = cast(s, 'Shock', boardCard(s, 'p2', 'Grizzly Bears').id);
    expect(names(s, s.players.p2.exile)).toEqual(['Grizzly Bears']);
    expect(names(s, s.players.p1.exile)).toEqual(['Shock']);
    expect(s.players.p1.life).toBe(20);
  });
  it('Pillar of Flame exiles the creature it kills, even one that would come back', () => {
    let s = game({ p1Hand: ['Pillar of Flame'], p1Board: ['Mountain'], p2Board: ['Young Wolf'] });
    s = cast(s, 'Pillar of Flame', boardCard(s, 'p2', 'Young Wolf').id);
    expect(field(s, 'p2')).toEqual([]);
    expect(names(s, s.players.p2.exile)).toEqual(['Young Wolf']);
  });
  it('Urabrask makes opposing creatures enter tapped', () => {
    const s = cast(game({ p1Hand: ['Grizzly Bears'], p1Board: many(2, 'Forest'), p2Board: ['Urabrask the Hidden'] }), 'Grizzly Bears');
    expect(boardCard(s, 'p1', 'Grizzly Bears').tapped).toBe(true);
  });
  it('Phantom Centaur loses a counter instead of taking damage; Fog Bank takes and deals no combat damage', () => {
    let s = game({ p1Hand: ['Shock'], p1Board: ['Mountain'], p2Board: ['Phantom Centaur'] });
    boardCard(s, 'p2', 'Phantom Centaur').plus1Counters = 3;
    s = cast(s, 'Shock', boardCard(s, 'p2', 'Phantom Centaur').id);
    expect(size(s, 'p2', 'Phantom Centaur')).toBe('4/2');
    s = game({ p1Board: ['Hill Giant'], p2Board: ['Fog Bank'] });
    s = attack(s, 'Hill Giant');
    s = afterCombat(play(s, 'p2', blockWith(s, [['Fog Bank', 'Hill Giant']])).state);
    expect(field(s, 'p2')).toEqual(['Fog Bank']);
    s = game({ p1Hand: ['Shock'], p1Board: ['Mountain'], p2Board: ['Fog Bank'] });
    expect(field(cast(s, 'Shock', boardCard(s, 'p2', 'Fog Bank').id), 'p2')).toEqual([]);
  });
  it('umbra armour is destroyed in place of its creature', () => {
    let s = game({ p1Hand: ['Day of Judgment'], p1Board: many(4, 'Plains'), p2Board: ['Grizzly Bears', 'Hyena Umbra'] }, [['Hyena Umbra', 'Grizzly Bears']]);
    s = cast(s, 'Day of Judgment');
    expect(field(s, 'p2')).toEqual(['Grizzly Bears']);
    expect(names(s, s.players.p2.graveyard)).toEqual(['Hyena Umbra']);
  });
});

describe('conditions', () => {
  it('counts what happened this turn', () => {
    let s = game({ p1Hand: ['Shock', 'Shock'], p1Board: ['Brightspear Zealot', ...many(2, 'Mountain')] });
    s = cast(s, 'Shock', 'p2');
    expect(size(s, 'p1', 'Brightspear Zealot')).toBe('2/4');
    s = cast(s, 'Shock', 'p2');
    expect(size(s, 'p1', 'Brightspear Zealot')).toBe('4/4');
    expect(size(until(s, (x) => x.activePlayer === 'p2'), 'p1', 'Brightspear Zealot')).toBe('2/4');
  });
  it('"other" in an effect on a whole group leaves out each member itself', () => {
    const s = game({ p1Board: ['Skeletal Swarming', 'Drudge Skeletons', 'Drudge Skeletons'] });
    expect(size(s, 'p1', 'Drudge Skeletons')).toBe('2/1');
  });
  it('"as long as it\'s equipped", threshold and delirium', () => {
    expect(size(game({ p1Board: ['Skyhunter Cub'] }), 'p1', 'Skyhunter Cub')).toBe('2/2');
    const s = game({ p1Board: ['Skyhunter Cub', 'Bonesplitter'] }, [['Bonesplitter', 'Skyhunter Cub']]);
    expect(size(s, 'p1', 'Skyhunter Cub')).toBe('5/3');
    expect(has(s, 'p1', 'Skyhunter Cub', 'flying')).toBe(true);
    const grim = (g: string[]): string => size(game({ p1Board: ['Grim Flayer'], p1Graveyard: g }), 'p1', 'Grim Flayer');
    expect(grim(['Shock', 'Divination', 'Grizzly Bears'])).toBe('2/2');
    expect(grim(['Shock', 'Divination', 'Grizzly Bears', 'Island'])).toBe('4/4');
  });
  it('protection gained from a colour removes Auras of that colour, unless the Aura says it stays', () => {
    let s = game({ p1Board: ['Grizzly Bears', 'Pacifism', 'Plains'], p1Hand: ['Gods Willing'] }, [['Pacifism', 'Grizzly Bears']]);
    s = cast(s, 'Gods Willing', boardCard(s, 'p1', 'Grizzly Bears').id, choose('White'));
    expect(field(s, 'p1')).not.toContain('Pacifism');
    s = game({ p1Board: ['Grizzly Bears', 'Floating Shield', 'Mountain'], p1Hand: ['Shock'] }, [['Floating Shield', 'Grizzly Bears']], { 'Floating Shield': { color: 'W' } });
    s = cast(s, 'Shock', 'p2');
    expect(field(s, 'p1')).toContain('Floating Shield');
    expect(has(s, 'p1', 'Grizzly Bears', 'proW')).toBe(true);
  });
});
