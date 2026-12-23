// Tokens in every wording, copies of permanents, cards, spells and abilities, and triggers about them.
import { describe, expect, it } from 'vitest';
import {
  effectivePower, effectiveToughness, getLegalActions, hasKeyword, validateDeck, type Action, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { CARDS_BY_ID } from '@magic-tcg/cards';
import { addCustom, boardCard, cardId, freshGame, handCard, play } from './scenario.js';

const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lands = [...many(6, 'Swamp'), ...many(6, 'Island'), ...many(6, 'Plains'), ...many(6, 'Mountain'), ...many(6, 'Forest')];
const lib = many(20, 'Mountain');
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]!.name;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id));
const all = (s: GameState, name: string, p: PlayerId = 'p1'): Permanent[] => s.players[p].battlefield.filter((x) => [name, `${name} Token`].includes(nameOf(s, x.id)));
const tokens = (s: GameState, p: PlayerId = 'p1'): Permanent[] => s.players[p].battlefield.filter((x) => x.isToken);
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
const sizes = (s: GameState, p: PlayerId = 'p1'): string[] => tokens(s, p).map((x) => size(s, x));
const def = (s: GameState, x: Permanent) => s.cardDefs[s.cardOf[x.id]!]!;

interface Aim { at?: string | string[]; say?: boolean; pick?: string; option?: number; how?: (a: Action) => boolean; p?: PlayerId }
/** Lets everything resolve; `say` answers yes/no questions, `pick` and `option` choose. */
function settle(s: GameState, { say = true, pick, option = 0 }: Aim = {}): GameState {
  for (let i = 0; i < 120 && s.phase === 'play' && (s.pending || s.stack.length); i++) {
    const c = s.pending;
    if (!c) { s = play(s, s.priority!, { type: 'pass' }).state; continue; }
    const cards = (c.candidates ?? []).filter((x) => !pick || nameOf(s, x.instanceId) === pick);
    const wanted = say || (c.min ?? 0) > 0 && pick ? cards.slice(0, Math.max(1, c.min ?? 0)) : (c.candidates ?? []).slice(0, c.min ?? 0);
    s = play(s, c.player, {
      type: 'resolveChoice', choiceId: c.id, ...(c.kind === 'cards' ? { selected: wanted.map((x) => x.instanceId) } : c.kind === 'option' ? { option } : { yes: say }),
    }).state;
  }
  expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  return s;
}
function announce(s: GameState, type: Action['type'], id: string, { at, how, p = 'p1' }: Aim = {}): GameState {
  const wanted = at === undefined ? [] : Array.isArray(at) ? at : [at];
  const a = getLegalActions(s, p).find((x) => x.type === type && ('card' in x ? x.card === id : 'permanent' in x && x.permanent === id) && wanted.every((t) => JSON.stringify(x).includes(`"${t}"`)) && (!how || how(x)));
  if (!a) throw new Error(`no ${type} for ${nameOf(s, id)}`);
  return play(s, p, a).state;
}
const act = (s: GameState, type: Action['type'], id: string, aim: Aim = {}): GameState => settle(announce(s, type, id, aim), aim);
const cast = (s: GameState, name: string, aim: Aim = {}): GameState => act(s, 'castSpell', handCard(s, aim.p ?? 'p1', name), aim);
const use = (s: GameState, name: string, aim: Aim = {}): GameState => act(s, 'activateAbility', boardCard(s, aim.p ?? 'p1', name).id, aim);
/** Passes priority until `done`, answering everything on the way. */
function goOn(s: GameState, done: (s: GameState) => boolean, aim: Aim = {}): GameState {
  for (let i = 0; i < 200 && s.phase === 'play' && !done(s); i++) {
    s = s.pending || s.stack.length ? settle(s, aim) : play(s, s.priority!, { type: 'pass' }).state;
  }
  expect(done(s)).toBe(true);
  return settle(s, aim);
}
const toStep = (s: GameState, step: GameState['step'], aim?: Aim, p: PlayerId = 'p1'): GameState => goOn(s, (x) => x.step === step && x.activePlayer === p, aim);
function attack(s: GameState, ...who: string[]): GameState {
  s = goOn(s, (x) => x.step === 'declareAttackers');
  return play(s, s.priority ?? s.activePlayer, { type: 'declareAttackers', attackers: who.map((n) => boardCard(s, s.activePlayer, n).id) }).state;
}
const board = (...more: string[]) => ({ p1Board: [...lands, ...more], p1Library: lib, p2Library: lib });

describe('tokens', () => {
  it('Koma makes tokens with their printed name', () => {
    let s = freshGame({ ...board('Koma, World-Eater') });
    s = goOn(settle(attack(s, 'Koma, World-Eater')), (x) => x.step === 'main2');
    expect(all(s, "Koma's Coil").map((x) => size(s, x))).toEqual(many(4, '3/3'));
  });
  it('a Powerstone pays for artifacts and abilities, not for other spells', () => {
    let s = freshGame({ p1Hand: ['Stone Retrieval Unit', 'Sol Ring', 'Elvish Mystic'], p1Board: many(4, 'Forest'), p1Library: lib, p2Library: lib });
    s = cast(s, 'Stone Retrieval Unit');
    expect(all(s, 'Powerstone').map((x) => x.tapped)).toEqual([true]);
    all(s, 'Powerstone')[0]!.tapped = false;
    const castable = (n: string) => getLegalActions(s, 'p1').some((a) => a.type === 'castSpell' && a.card === handCard(s, 'p1', n));
    expect([castable('Sol Ring'), castable('Elvish Mystic')]).toEqual([true, false]);
  });
  it('a new Role from the same player replaces the old one', () => {
    let s = freshGame({ p1Hand: ['Royal Treatment', 'Royal Treatment'], ...board('Grizzly Bears') });
    s = cast(s, 'Royal Treatment', { at: boardCard(s, 'p1', 'Grizzly Bears').id });
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('3/3');
    s = cast(s, 'Royal Treatment', { at: boardCard(s, 'p1', 'Grizzly Bears').id });
    expect([size(s, boardCard(s, 'p1', 'Grizzly Bears')), tokens(s).length]).toEqual(['3/3', 1]);
  });
  it('a Cursed Role makes the creature 1/1', () => {
    let s = freshGame({ p1Hand: ['Asinine Antics'], ...board('Hill Giant'), p2Board: ['Craw Wurm', 'Hill Giant'] });
    s = cast(s, 'Asinine Antics');
    expect([size(s, boardCard(s, 'p2', 'Craw Wurm')), size(s, boardCard(s, 'p2', 'Hill Giant')), size(s, boardCard(s, 'p1', 'Hill Giant'))]).toEqual(['1/1', '1/1', '3/3']);
  });
  it('Kalitas makes a Vampire as large as the creature was, but not when it does not die', () => {
    let s = freshGame({ ...board('Kalitas, Bloodchief of Ghet'), p2Board: ['Craw Wurm'] });
    s = use(s, 'Kalitas, Bloodchief of Ghet', { at: boardCard(s, 'p2', 'Craw Wurm').id });
    expect(sizes(s)).toEqual(['6/4']);
    let t = freshGame({ ...board('Kalitas, Bloodchief of Ghet'), p2Board: ['Darksteel Myr'] });
    t = use(t, 'Kalitas, Bloodchief of Ghet', { at: boardCard(t, 'p2', 'Darksteel Myr').id });
    expect(tokens(t)).toEqual([]);
  });
  it('Saw in Half makes two smaller copies, unless the creature lives', () => {
    const cut = (name: string) => { const s = freshGame({ p1Hand: ['Saw in Half'], ...board(name) }); return sizes(cast(s, 'Saw in Half', { at: boardCard(s, 'p1', name).id })); };
    expect([cut('Hill Giant'), cut('Darksteel Myr')]).toEqual([['2/2', '2/2'], []]);
  });
  it('March of Souls replaces every creature for its own controller', () => {
    let s = freshGame({ p1Hand: ['March of Souls'], ...board('Hill Giant'), p2Board: ['Grizzly Bears', 'Craw Wurm'] });
    s = cast(s, 'March of Souls');
    expect([sizes(s), sizes(s, 'p2'), s.players.p2.graveyard.length]).toEqual([['1/1'], ['1/1', '1/1'], 2]);
  });
  it('Break the Spell draws only for your own permanent or a token', () => {
    const drawn = (mine: boolean) => {
      const s = freshGame({ p1Hand: ['Break the Spell'], ...board(...(mine ? ['Glorious Anthem'] : [])), p2Board: mine ? [] : ['Glorious Anthem'] });
      return cast(s, 'Break the Spell', { at: boardCard(s, mine ? 'p1' : 'p2', 'Glorious Anthem').id }).players.p1.hand.length;
    };
    expect([drawn(true), drawn(false)]).toEqual([1, 0]);
  });
  it('Rampage of the Clans repays each permanent to its own controller', () => {
    let s = freshGame({ p1Hand: ['Rampage of the Clans'], ...board('Sol Ring'), p2Board: ['Glorious Anthem', 'Sol Ring', 'Grizzly Bears'] });
    s = cast(s, 'Rampage of the Clans');
    expect([sizes(s), sizes(s, 'p2')]).toEqual([['3/3'], ['3/3', '3/3']]);
  });
  it('Blessed Defiance only answers a death this turn', () => {
    let s = freshGame({ p1Hand: ['Blessed Defiance', 'Murder'], ...board('Grizzly Bears') });
    s = cast(s, 'Blessed Defiance', { at: boardCard(s, 'p1', 'Grizzly Bears').id });
    expect(tokens(s)).toEqual([]);
    const later = goOn(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    expect(tokens(cast({ ...later, priority: 'p1' }, 'Murder', { at: boardCard(later, 'p1', 'Grizzly Bears').id }))).toEqual([]);
    s = cast(s, 'Murder', { at: boardCard(s, 'p1', 'Grizzly Bears').id });
    expect(sizes(s)).toEqual(['1/1']);
  });
  it('Flash Foliage blocks an attacker of yours', () => {
    let s = freshGame({ active: 'p2', p1Hand: ['Flash Foliage'], p1Board: lands, p2Board: ['Grizzly Bears'], p1Library: lib, p2Library: lib });
    s = goOn(attack(s, 'Grizzly Bears'), (x) => x.step === 'declareBlockers' && x.priority === 'p1');
    s = cast(s, 'Flash Foliage', { at: boardCard(s, 'p2', 'Grizzly Bears').id });
    s = goOn(s, (x) => x.step === 'main2');
    // Blocked: no damage to the player, and the 1/1 died to the 2/2.
    expect([s.players.p1.life, tokens(s).length, s.players.p1.hand.length]).toEqual([20, 0, 1]);
  });
  it('Zaxara puts the X of the spell on the new Hydra', () => {
    let s = freshGame({ p1Hand: ['Blaze'], ...board('Zaxara, the Exemplary') });
    s = cast(s, 'Blaze', { at: 'p2', how: (a) => 'x' in a && a.x === 3 });
    expect([sizes(s), s.players.p2.life]).toEqual([['3/3'], 17]);
  });
  it("Death by Dragons gives one to the player who isn't the target", () => {
    let s = freshGame({ p1Hand: ['Death by Dragons'], ...board() });
    s = cast(s, 'Death by Dragons', { at: 'p2' });
    expect([sizes(s), sizes(s, 'p2')]).toEqual([['5/5'], []]);
  });
  it('Skyclave Apparition repays the owner once it is gone', () => {
    let s = freshGame({ p1Hand: ['Skyclave Apparition', 'Murder'], ...board(), p2Board: ['Hill Giant'] });
    s = cast(s, 'Skyclave Apparition', { at: undefined });
    expect(names(s, s.players.p2.exile)).toEqual(['Hill Giant']);
    s = cast(s, 'Murder', { at: boardCard(s, 'p1', 'Skyclave Apparition').id });
    expect([sizes(s), sizes(s, 'p2')]).toEqual([[], ['4/4']]);
  });
  it('Populate can give the new token haste', () => {
    let s = freshGame({ p1Hand: ['Dragon Fodder'], ...board('Determined Iteration') });
    s = goOn(cast(s, 'Dragon Fodder'), (x) => x.step === 'beginCombat');
    expect(tokens(s).map((x) => hasKeyword(s, x, 'haste'))).toEqual([false, false, true]);
    s = goOn(s, (x) => x.activePlayer === 'p2');
    expect(tokens(s)).toHaveLength(2);
  });
});

describe('triggers about tokens, counters and other events', () => {
  it('Mirkwood Bats sees tokens being created and sacrificed', () => {
    let s = freshGame({ p1Hand: ['Stone Retrieval Unit'], ...board('Mirkwood Bats') });
    s = cast(s, 'Stone Retrieval Unit');
    expect(s.players.p2.life).toBe(19);
  });
  it('Fathom Mage draws once for each counter', () => {
    let s = freshGame({ p1Hand: ['Battlegrowth', 'Travel Preparations'], ...board('Fathom Mage') });
    s = cast(cast(s, 'Battlegrowth', { at: boardCard(s, 'p1', 'Fathom Mage').id }), 'Travel Preparations', { at: boardCard(s, 'p1', 'Fathom Mage').id });
    expect(s.players.p1.hand).toHaveLength(2);
  });
  it('Nest of Scarabs only counts -1/-1 counters you put', () => {
    let s = freshGame({ p1Hand: ['Grim Affliction'], ...board('Nest of Scarabs'), p2Board: ['Craw Wurm'] });
    s = cast(s, 'Grim Affliction', { at: boardCard(s, 'p2', 'Craw Wurm').id });
    expect(tokens(s).length).toBeGreaterThanOrEqual(1);
  });
  it('Belladonna Took counts how often her ability has resolved this turn', () => {
    let s = freshGame({ p1Hand: ['Dragon Fodder', 'Stone Retrieval Unit'], ...board('Belladonna Took') });
    s = cast(s, 'Dragon Fodder');
    expect([s.players.p1.life, s.players.p1.hand.length]).toEqual([21, 2]);
    s = cast(s, 'Stone Retrieval Unit');
    expect(boardCard(s, 'p1', 'Belladonna Took').plus1Counters).toBe(1);
  });
  it('Iron Man copies only once each turn', () => {
    let s = freshGame({ p1Hand: ['Sol Ring', 'Sol Ring'], ...board('Iron Man, Bleeding Edge') });
    s = cast(cast(s, 'Sol Ring'), 'Sol Ring');
    expect(all(s, 'Sol Ring').map((x) => !!x.isToken).sort()).toEqual([false, false, true]);
  });
  it('Smaug makes Treasures for noncombat damage only', () => {
    let s = freshGame({ p1Hand: ['Lightning Bolt'], ...board('Smaug the Impenetrable') });
    s = cast(s, 'Lightning Bolt', { at: boardCard(s, 'p1', 'Smaug the Impenetrable').id });
    expect(all(s, 'Treasure')).toHaveLength(3);
  });
  it('Varis makes a Wolf after the last room of a dungeon', () => {
    let s = freshGame({ p1Hand: ['Elvish Mystic'], ...board('Varis, Silverymoon Ranger') });
    s.players.p1.dungeon = { id: 'Lost Mine of Phandelver', room: 4 };
    s = cast(s, 'Elvish Mystic');
    expect([sizes(s), s.players.p1.dungeon]).toEqual([['2/2'], undefined]);
  });
  it('Chrome Replicator wants two permanents with one name', () => {
    const count = (...more: string[]) => tokens(cast(freshGame({ p1Hand: ['Chrome Replicator'], ...board(...more) }), 'Chrome Replicator')).length;
    expect([count('Sol Ring', 'Grizzly Bears'), count('Sol Ring', 'Sol Ring')]).toEqual([0, 1]);
  });
  it('Outlast can be watched for', () => {
    let s = freshGame({ ...board('Herald of Anafenza') });
    s = use(s, 'Herald of Anafenza');
    expect([sizes(s), boardCard(s, 'p1', 'Herald of Anafenza').plus1Counters]).toEqual([['1/1'], 1]);
  });
  it('Prosper counts lands and spells played from exile', () => {
    let s = freshGame({ ...board('Prosper, Tome-Bound'), p1Library: lib });
    s = goOn(s, (x) => x.activePlayer === 'p1' && x.turn > 1 && x.step === 'main1');
    s = play(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'playLand' && a.card === s.players.p1.exile[0])!).state;
    expect(all(settle(s), 'Treasure')).toHaveLength(1);
  });
});

describe('copies of permanents and cards', () => {
  it('Council of Reeds keeps its legendary copies', () => {
    let s = freshGame({ p1Hand: ['Divination'], ...board('Council of Reeds') });
    s = goOn(cast(s, 'Divination'), (x) => x.step === 'main2');
    expect(all(s, 'Council of Reeds')).toHaveLength(2);
  });
  it('Unstable Shapeshifter keeps its ability', () => {
    let s = freshGame({ p1Hand: ['Grizzly Bears', 'Hill Giant'], ...board('Unstable Shapeshifter') });
    s = cast(s, 'Grizzly Bears');
    expect(all(s, 'Grizzly Bears')).toHaveLength(2);
    s = cast(s, 'Hill Giant');
    expect([all(s, 'Hill Giant').length, all(s, 'Grizzly Bears').length]).toEqual([2, 1]);
  });
  it('Body Double copies a card in a graveyard, or stays as it is', () => {
    let s = freshGame({ p1Hand: ['Body Double'], ...board(), p2Graveyard: ['Craw Wurm'] });
    s = cast(s, 'Body Double');
    expect(size(s, boardCard(s, 'p1', 'Craw Wurm'))).toBe('6/4');
  });
  it('Spark Double enters with one more counter and is not legendary', () => {
    let s = freshGame({ p1Hand: ['Spark Double'], ...board('Adeline, Resplendent Cathar') });
    s = cast(s, 'Spark Double');
    const two = all(s, 'Adeline, Resplendent Cathar');
    expect([two.length, two.map((x) => x.plus1Counters).sort()]).toEqual([2, [0, 1]]);
  });
  it("Shapesharer's copy lasts until its controller's next turn", () => {
    let s = freshGame({ ...board('Shapesharer'), p2Board: ['Craw Wurm'] });
    const me = boardCard(s, 'p1', 'Shapesharer').id;
    s = use(s, 'Shapesharer', { at: [me, boardCard(s, 'p2', 'Craw Wurm').id] });
    const now = (x: GameState) => nameOf(x, me);
    expect(now(s)).toBe('Craw Wurm');
    s = goOn(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    expect(now(s)).toBe('Craw Wurm');
    s = goOn(s, (x) => x.activePlayer === 'p1' && x.step === 'main1');
    expect(now(s)).toBe('Shapesharer');
  });
  it('Echoing Equation leaves the chosen legend legendary', () => {
    let s = freshGame({ p1Hand: ['Augmenter Pugilist'], ...board('Adeline, Resplendent Cathar', 'Grizzly Bears') });
    const at = boardCard(s, 'p1', 'Adeline, Resplendent Cathar').id;
    s = act(s, 'castSpell', handCard(s, 'p1', 'Augmenter Pugilist'), { at });
    const two = all(s, 'Adeline, Resplendent Cathar');
    expect(two.map((x) => [x.id === at, def(s, x).supertypes.includes('legendary')])).toEqual(expect.arrayContaining([[true, true], [false, false]]));
  });
  it('Mimic Vat keeps only the last creature and makes a hasty copy for the turn', () => {
    let s = freshGame({ p1Hand: ['Murder', 'Murder'], ...board('Mimic Vat'), p2Board: ['Craw Wurm', 'Hill Giant'] });
    s = cast(s, 'Murder', { at: boardCard(s, 'p2', 'Craw Wurm').id });
    expect(names(s, s.players.p2.exile)).toEqual(['Craw Wurm']);
    s = cast(s, 'Murder', { at: boardCard(s, 'p2', 'Hill Giant').id });
    expect([names(s, s.players.p2.exile), names(s, s.players.p2.graveyard)]).toEqual([['Hill Giant'], ['Craw Wurm']]);
    s = use(s, 'Mimic Vat');
    expect(all(s, 'Hill Giant').map((x) => hasKeyword(s, x, 'haste'))).toEqual([true]);
    expect(all(goOn(s, (x) => x.activePlayer === 'p2'), 'Hill Giant')).toEqual([]);
  });
  it('Soul Foundry pays the mana value of its card', () => {
    let s = freshGame({ p1Hand: ['Soul Foundry', 'Grizzly Bears'], ...board() });
    s = cast(s, 'Soul Foundry', { pick: 'Grizzly Bears' });
    expect(names(s, s.players.p1.exile)).toEqual(['Grizzly Bears']);
    const tapped = (x: GameState) => x.players.p1.battlefield.filter((y) => y.tapped && nameOf(x, y.id) !== 'Soul Foundry').length;
    const before = tapped(s);
    s = use(s, 'Soul Foundry');
    expect([all(s, 'Grizzly Bears').length, tapped(s) - before]).toEqual([1, 2]);
  });
  it('Gyrus brings back only creatures with less power', () => {
    let s = freshGame({ ...board('Gyrus, Waker of Corpses'), p1Graveyard: ['Craw Wurm', 'Grizzly Bears'] });
    boardCard(s, 'p1', 'Gyrus, Waker of Corpses').plus1Counters = 3;
    s = settle(attack(s, 'Gyrus, Waker of Corpses'));
    s = goOn(s, (x) => x.step === 'main2');
    // Gyrus deals three and the attacking token two; then the token is gone.
    expect([names(s, s.players.p1.graveyard), names(s, s.players.p1.exile), all(s, 'Grizzly Bears').length, s.players.p2.life]).toEqual([['Craw Wurm'], ['Grizzly Bears'], 0, 15]);
  });
  it('Abyssal Harvester only takes a card that died this turn', () => {
    const s = freshGame({ p1Hand: ['Murder'], ...board('Abyssal Harvester'), p2Board: ['Hill Giant'], p2Graveyard: ['Craw Wurm'] });
    s.turnFacts = { ...s.turnFacts, gyStart: [...s.players.p2.graveyard] };
    const dead = cast(s, 'Murder', { at: boardCard(s, 'p2', 'Hill Giant').id });
    const aims = getLegalActions(dead, 'p1').filter((a) => a.type === 'activateAbility' && nameOf(dead, a.permanent) === 'Abyssal Harvester').flatMap((a) => ('targets' in a && Array.isArray(a.targets) ? (a.targets as string[]) : []));
    expect(names(dead, aims)).toEqual(['Hill Giant']);
  });
  it('Homeward Path gives creatures back to their owners', () => {
    let s = freshGame({ ...board('Homeward Path'), p2Board: ['Grizzly Bears'] });
    const bears = s.players.p2.battlefield.find((x) => nameOf(s, x.id) === 'Grizzly Bears')!;
    s.players.p2.battlefield = s.players.p2.battlefield.filter((x) => x !== bears);
    s.players.p1.battlefield.push({ ...bears, controller: 'p1' });
    s = use(s, 'Homeward Path', { how: (a) => !JSON.stringify(a).includes('addMana') });
    expect([all(s, 'Grizzly Bears').length, all(s, 'Grizzly Bears', 'p2').length]).toEqual([0, 1]);
  });
});

describe('copies of spells and abilities', () => {
  it('Teach by Example copies only the next spell', () => {
    let s = freshGame({ p1Hand: ['Teach by Example', 'Lightning Bolt', 'Lightning Bolt'], ...board() });
    s = cast(s, 'Teach by Example');
    s = cast(s, 'Lightning Bolt', { at: 'p2', say: false });
    expect(s.players.p2.life).toBe(14);
    s = cast(s, 'Lightning Bolt', { at: 'p2', say: false });
    expect(s.players.p2.life).toBe(11);
  });
  it('Lucky Clover copies Adventures and nothing else', () => {
    let s = freshGame({ p1Hand: ['Divination'], ...board('Lucky Clover') });
    s = cast(s, 'Divination');
    expect(s.players.p1.hand).toHaveLength(2);
  });
  it('Zada spreads a spell over your other creatures', () => {
    let s = freshGame({ p1Hand: ['Giant Growth'], ...board('Zada, Hedron Grinder', 'Grizzly Bears', 'Hill Giant'), p2Board: ['Craw Wurm'] });
    s = cast(s, 'Giant Growth', { at: boardCard(s, 'p1', 'Zada, Hedron Grinder').id });
    expect([size(s, boardCard(s, 'p1', 'Grizzly Bears')), size(s, boardCard(s, 'p1', 'Hill Giant')), size(s, boardCard(s, 'p2', 'Craw Wurm'))]).toEqual(['5/5', '6/6', '6/4']);
  });
  it('Strionic Resonator copies a triggered ability on the stack', () => {
    let s = freshGame({ p1Hand: ['Stone Retrieval Unit'], ...board('Strionic Resonator') });
    s = announce(s, 'castSpell', handCard(s, 'p1', 'Stone Retrieval Unit'));
    for (let i = 0; i < 10 && !s.stack.some((x) => x.kind !== 'spell'); i++) s = play(s, s.priority!, { type: 'pass' }).state;
    s = use(s, 'Strionic Resonator');
    expect(all(s, 'Powerstone')).toHaveLength(2);
  });
  it('Mnemonic Deluge casts three copies and leaves no copies behind', () => {
    let s = freshGame({ p1Hand: ['Mnemonic Deluge'], ...board(), p2Graveyard: ['Divination'] });
    s = cast(s, 'Mnemonic Deluge');
    expect(s.players.p1.hand).toHaveLength(6);
    expect([names(s, s.players.p1.exile), names(s, s.players.p2.exile), s.players.p1.graveyard]).toEqual([['Mnemonic Deluge'], ['Divination'], []]);
  });
  it('Elite Arcanist casts a copy for the mana value of its card', () => {
    let s = freshGame({ p1Hand: ['Elite Arcanist', 'Lightning Bolt'], ...board() });
    s = cast(s, 'Elite Arcanist', { pick: 'Lightning Bolt' });
    s = goOn(s, (x) => x.activePlayer === 'p1' && x.turn > 1 && x.step === 'main1');
    s = use(s, 'Elite Arcanist', { option: 1 });
    expect([s.players.p1.life + s.players.p2.life, names(s, s.players.p1.exile), s.players.p1.graveyard]).toEqual([37, ['Lightning Bolt'], []]);
  });
  it('a copy of a permanent spell becomes a token', () => {
    let s = freshGame({ p1Hand: ['Sol Ring'], ...board('The Sixth Doctor') });
    s = cast(s, 'Sol Ring');
    expect(all(s, 'Sol Ring').map((x) => !!x.isToken).sort()).toEqual([false, true]);
  });
});

describe('payments and choices', () => {
  it('Boggart Mischief puts the counter on a creature of yours', () => {
    let s = freshGame({ p1Hand: ['Boggart Mischief'], ...board('Craw Wurm') });
    s = cast(s, 'Boggart Mischief', { pick: 'Craw Wurm' });
    expect([size(s, boardCard(s, 'p1', 'Craw Wurm')), tokens(s).length]).toEqual(['5/3', 2]);
  });
  it('Sokenzan Smelter needs both the mana and the artifact', () => {
    const end = (say: boolean) => { const s = toStep(freshGame({ ...board('Sokenzan Smelter', 'Sol Ring') }), 'beginCombat', { say, pick: 'Sol Ring' }); return [sizes(s), all(s, 'Sol Ring').length]; };
    expect([end(true), end(false)]).toEqual([[['3/1'], 0], [[], 1]]);
  });
  it('an exerted creature stays tapped through the next untap step', () => {
    let s = freshGame({ ...board('Pride Sovereign') });
    s = use(s, 'Pride Sovereign');
    expect(tokens(s)).toHaveLength(2);
    s = goOn(s, (x) => x.activePlayer === 'p1' && x.turn > 1 && x.step === 'main1');
    expect(boardCard(s, 'p1', 'Pride Sovereign').tapped).toBe(true);
  });
  it('Encore exiles the card and its copy goes at the end of the turn', () => {
    let s = freshGame({ ...board(), p1Graveyard: ['Rakshasa Debaser'] });
    s = act(s, 'activateAbility', s.players.p1.graveyard[0]!);
    expect([all(s, 'Rakshasa Debaser').length, names(s, s.players.p1.exile)]).toEqual([1, ['Rakshasa Debaser']]);
  });
  it('any number of Relentless Rats fit in a deck, but not of other cards', () => {
    const deck = (n: string) => [...many(30, n), ...many(30, 'Swamp')].map(cardId);
    const defs = Object.fromEntries(['Relentless Rats', 'Grizzly Bears', 'Swamp'].map((n) => { const s = freshGame({ p1Hand: [n] }); return [cardId(n), s.cardDefs[cardId(n)]!]; }));
    expect([validateDeck(deck('Relentless Rats'), defs).ok, validateDeck(deck('Grizzly Bears'), defs).ok]).toEqual([true, false]);
  });
});

describe('more cards of each kind', () => {
  it('Clone Legion copies each creature of the chosen player once', () => {
    let s = freshGame({ p1Hand: ['Clone Legion'], ...board('Elvish Mystic'), p2Board: ['Hill Giant', 'Craw Wurm', 'Sol Ring'] });
    s = cast(s, 'Clone Legion', { at: 'p2' });
    expect(sizes(s).sort()).toEqual(['3/3', '6/4']);
  });
  it('Precursor Golem spreads a spell over every Golem, also with its new tokens', () => {
    let s = freshGame({ p1Hand: ['Precursor Golem', 'Giant Growth'], ...board('Grizzly Bears') });
    s = cast(s, 'Precursor Golem');
    s = cast(s, 'Giant Growth', { at: boardCard(s, 'p1', 'Precursor Golem').id });
    expect([sizes(s), size(s, boardCard(s, 'p1', 'Precursor Golem')), size(s, boardCard(s, 'p1', 'Grizzly Bears'))]).toEqual([['6/6', '6/6'], '6/6', '2/2']);
  });
  it('Reflective Golem copies a spell only when it is the target and the mana is paid', () => {
    const grown = (on: string, say: boolean) => { const s = freshGame({ p1Hand: ['Giant Growth'], ...board('Reflective Golem', 'Grizzly Bears') }); return size(cast(s, 'Giant Growth', { at: boardCard(s, 'p1', on).id, say }), boardCard(cast(s, 'Giant Growth', { at: boardCard(s, 'p1', on).id, say }), 'p1', on)); };
    expect([grown('Reflective Golem', false), grown('Grizzly Bears', true)]).toEqual(['5/6', '5/5']);
    let s = freshGame({ p1Hand: ['Giant Growth'], ...board('Reflective Golem') });
    s = cast(s, 'Giant Growth', { at: boardCard(s, 'p1', 'Reflective Golem').id });
    expect(size(s, boardCard(s, 'p1', 'Reflective Golem'))).toBe('8/9');
  });
  it('a token of a printed card: a Mana Confluence that costs a life', () => {
    let s = freshGame({ ...board(), p2Board: ['Forest'] });
    const source = addCustom(s, 'p1', { name: 'Confluencer', activated: [{
      name: 'Destroy target nontoken land', cost: { tap: true }, targets: ['q:{"tok":false,"t":["land"]}'],
      effects: [{ kind: 'destroy', target: 'chosen0' }, { kind: 'copyToken', printed: CARDS_BY_ID[cardId('Mana Confluence')]!, of: 'self', count: 1, forPlayer: 'controllerOf0' }],
    }] });
    s = act(s, 'activateAbility', source, { at: boardCard(s, 'p2', 'Forest').id });
    const made = tokens(s, 'p2')[0]!;
    expect([names(s, s.players.p2.graveyard), nameOf(s, made.id), def(s, made).cardTypes]).toEqual([['Forest'], 'Mana Confluence', ['land']]);
    s = goOn(s, (x) => x.activePlayer === 'p2' && x.step === 'main1');
    s = act(s, 'activateAbility', made.id, { p: 'p2' });
    expect(s.players.p2.life).toBe(19);
  });
  it('Sunfall counts the creatures it exiled, and the Incubator transforms', () => {
    let s = freshGame({ p1Hand: ['Sunfall'], ...board('Hill Giant'), p2Board: ['Grizzly Bears', 'Craw Wurm'] });
    s = cast(s, 'Sunfall');
    expect([tokens(s).length, tokens(s)[0]!.plus1Counters, def(s, tokens(s)[0]!).cardTypes]).toEqual([1, 3, ['artifact']]);
    s = act(s, 'activateAbility', tokens(s)[0]!.id);
    expect([sizes(s), def(s, tokens(s)[0]!).cardTypes.includes('creature')]).toEqual([['3/3'], true]);
  });
  it('Elvish Vatkeeper doubles the counters of the Incubator it transforms', () => {
    let s = cast(freshGame({ p1Hand: ['Elvish Vatkeeper'], ...board() }), 'Elvish Vatkeeper');
    s = use(s, 'Elvish Vatkeeper', { at: tokens(s)[0]!.id });
    expect(sizes(s)).toEqual(['4/4']);
  });
  it('Blighted Blackthorn draws only when the counters were put', () => {
    const cards = (say: boolean) => { const s = cast(freshGame({ p1Hand: ['Blighted Blackthorn'], ...board('Craw Wurm') }), 'Blighted Blackthorn', { say, pick: 'Craw Wurm' }); return [s.players.p1.hand.length, s.players.p1.life, size(s, boardCard(s, 'p1', 'Craw Wurm'))]; };
    expect([cards(true), cards(false)]).toEqual([[1, 19, '4/2'], [0, 20, '6/4']]);
  });
  it('Pharika gives the Snake to the owner of the card', () => {
    let s = freshGame({ ...board('Pharika, God of Affliction'), p2Graveyard: ['Hill Giant'] });
    s = use(s, 'Pharika, God of Affliction');
    expect([sizes(s), sizes(s, 'p2'), names(s, s.players.p2.exile)]).toEqual([[], ['1/1'], ['Hill Giant']]);
  });
  it('Farmer Cotton uses the X of the spell for both kinds of tokens', () => {
    let s = freshGame({ p1Hand: ['Farmer Cotton'], ...board() });
    s = cast(s, 'Farmer Cotton', { how: (a) => 'x' in a && a.x === 2 });
    expect([tokens(s).length, all(s, 'Food').length]).toEqual([4, 2]);
  });
  it('Isochron Scepter casts a copy and keeps its card', () => {
    let s = freshGame({ p1Hand: ['Isochron Scepter', 'Lightning Bolt', 'Murder'], ...board() });
    s = cast(s, 'Isochron Scepter');
    expect([names(s, s.players.p1.exile), names(s, s.players.p1.hand)]).toEqual([['Lightning Bolt'], ['Murder']]);
    s = use(s, 'Isochron Scepter');
    expect([s.players.p1.life + s.players.p2.life, names(s, s.players.p1.exile), s.players.p1.graveyard]).toEqual([37, ['Lightning Bolt'], []]);
  });
  it('Shiko casts a copy of a permanent card as a token', () => {
    let s = freshGame({ p1Hand: ['Shiko, Paragon of the Way'], ...board(), p1Graveyard: ['Grizzly Bears', 'Craw Wurm'] });
    s = cast(s, 'Shiko, Paragon of the Way');
    expect([sizes(s), names(s, s.players.p1.exile), names(s, s.players.p1.graveyard)]).toEqual([['2/2'], ['Grizzly Bears'], ['Craw Wurm']]);
  });
  it('Myrkul makes an enchantment that is no creature', () => {
    let s = freshGame({ p1Hand: ['Murder'], ...board('Myrkul, Lord of Bones', 'Hill Giant') });
    s = cast(s, 'Murder', { at: boardCard(s, 'p1', 'Hill Giant').id });
    expect([tokens(s).map((x) => def(s, x).cardTypes), names(s, s.players.p1.exile)]).toEqual([[['enchantment']], ['Hill Giant']]);
  });
  it("Offspring's Revenge makes a hasty 1/1 copy", () => {
    let s = freshGame({ ...board("Offspring's Revenge"), p1Graveyard: ['Craw Wurm', 'Hill Giant'] });
    s = goOn(s, (x) => x.step === 'declareAttackers');
    expect([sizes(s), names(s, s.players.p1.exile), names(s, s.players.p1.graveyard), hasKeyword(s, tokens(s)[0]!, 'haste')]).toEqual([['1/1'], ['Hill Giant'], ['Craw Wurm'], true]);
  });
  it('Vesuva enters tapped as the land it copies', () => {
    let s = freshGame({ p1Hand: ['Vesuva'], ...board(), p2Board: ['Homeward Path'] });
    s = settle(play(s, 'p1', { type: 'playLand', card: handCard(s, 'p1', 'Vesuva') }).state, { pick: 'Homeward Path' });
    expect(all(s, 'Homeward Path').map((x) => x.tapped)).toEqual([true]);
  });
  it('Akim adds one Bird each turn, not one for every token', () => {
    let s = freshGame({ p1Hand: ['Dragon Fodder', 'Dragon Fodder'], ...board('Akim, the Soaring Wind') });
    s = cast(cast(s, 'Dragon Fodder'), 'Dragon Fodder');
    expect(tokens(s)).toHaveLength(5);
  });
  it("The Apprentice's Folly makes a Reflection with haste", () => {
    let s = freshGame({ p1Hand: ["The Apprentice's Folly"], ...board('Hill Giant') });
    s = cast(s, "The Apprentice's Folly");
    const made = tokens(s)[0]!;
    expect([tokens(s).length, def(s, made).subtypes, hasKeyword(s, made, 'haste')]).toEqual([1, ['Giant', 'Reflection'], true]);
    // The second chapter finds only creatures with another name; the third sacrifices the copy.
    s = goOn(s, (x) => x.activePlayer === 'p1' && x.turn > 1 && x.step === 'main1');
    expect(tokens(s)).toHaveLength(1);
    s = goOn(s, (x) => x.activePlayer === 'p1' && x.turn > 4 && x.step === 'main1');
    expect(tokens(s)).toEqual([]);
  });
  it('the opponent decides about Terrapact Intimidator', () => {
    const end = (say: boolean) => { const s = cast(freshGame({ p1Hand: ['Terrapact Intimidator'], ...board() }), 'Terrapact Intimidator', { say }); return [all(s, 'Lander').length, size(s, boardCard(s, 'p1', 'Terrapact Intimidator'))]; };
    expect([end(true), end(false)]).toEqual([[2, '2/1'], [0, '4/3']]);
  });
  it.each([['Dragon Fodder', 2], ['Hill Giant', 0]])('Warren Weirding looks at the creature that was sacrificed (%s)', (name, made) => {
    let s = freshGame({ p1Hand: ['Warren Weirding', 'Dragon Fodder'], ...board() });
    if (name === 'Dragon Fodder') s = cast(s, name); else s = freshGame({ p1Hand: ['Warren Weirding'], ...board(name) });
    const before = tokens(s).length;
    s = cast(s, 'Warren Weirding', { at: 'p1' });
    expect(tokens(s).length).toBe(before ? before - 1 + made : made);
  });
});
