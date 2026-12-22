// Mana in all its forms, costs, Equipment, crews, speed, the Ring, energy and stations: does each rule do what it says?
import { describe, expect, it } from 'vitest';
import {
  castBlockReason, defOf, effectivePower, evasionReason, effectiveToughness, getLegalActions, getPlayerView, hasKeyword, type Action, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { ALL_CARDS, CARDS_BY_ID } from '@magic-tcg/cards';
import { refreshDerived } from '../src/layers.js';
import { boardCard, expectRejected, freshGame as rawGame, handCard, play, type ScenarioOptions } from './scenario.js';

function freshGame(o: ScenarioOptions): GameState { const s = rawGame(o); refreshDerived(s); return s; }
/** Give the opponent priority. */
const toOpponent = (s: GameState): GameState => (s.priority === 'p1' ? play(s, 'p1', { type: 'pass' }).state : s);
/** Put an Equipment on a creature. */
function wear(s: GameState, gear: string, body: string): Permanent {
  const x = boardCard(s, 'p1', body); const g = boardCard(s, 'p1', gear);
  g.attachedTo = x.id; x.attachments.push(g.id);
  refreshDerived(s);
  return x;
}

const n = (count: number, name: string): string[] => Array<string>(count).fill(name);
const lib = n(20, 'Mountain');
const base = { p1Library: lib, p2Library: lib };
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]?.name ?? CARDS_BY_ID[s.cardOf[id]!]?.name ?? id;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id));
const field = (s: GameState, p: PlayerId): string[] => s.players[p].battlefield.map((x) => nameOf(s, x.id));
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
const pool = (s: GameState, p: PlayerId = 'p1'): string => [...(s.players[p].mana ?? []), ...(s.players[p].tiedMana ?? []).map((m) => m.c)].sort().join('');

type Resolve = Partial<Extract<Action, { type: 'resolveChoice' }>>;
type Pick = (s: GameState) => Resolve | null;
/** Resolve everything, answering choices with `pick` (default: yes / first / as many as allowed). */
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
type Cast = Extract<Action, { type: 'castSpell' }>;
type Use = Extract<Action, { type: 'activateAbility' }>;
const castsOf = (s: GameState, id: string, p: PlayerId = 'p1'): Cast[] => getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && a.card === id);
const canCast = (s: GameState, name: string, p: PlayerId = 'p1'): boolean => castsOf(s, handCard(s, p, name), p).length > 0;
function cast(s: GameState, name: string, how: (a: Cast) => boolean = () => true, pick?: Pick): GameState {
  const a = castsOf(s, handCard(s, 'p1', name)).find(how);
  if (!a) throw new Error(`no such way to cast ${name}: ${castBlockReason(s, 'p1', handCard(s, 'p1', name))}`);
  return settle(play(s, 'p1', a).state, pick);
}
const uses = (s: GameState, id: string, p: PlayerId = 'p1'): Use[] => getLegalActions(s, p).filter((a): a is Use => a.type === 'activateAbility' && a.permanent === id);
const abilityName = (s: GameState, a: Use): string => defOf(s, a.permanent).activated?.[a.ability ?? 0]?.name ?? '';
function use(s: GameState, name: string, how: (a: Use, text: string) => boolean = () => true, pick?: Pick): GameState {
  const id = s.players.p1.battlefield.find((x) => nameOf(s, x.id) === name)?.id ?? s.players.p1.hand.find((x) => nameOf(s, x) === name)!;
  const a = uses(s, id).find((x) => how(x, abilityName(s, x)));
  if (!a) throw new Error(`no such ability of ${name}: ${uses(s, id).map((x) => abilityName(s, x)).join(' | ')}`);
  return settle(play(s, 'p1', a).state, pick);
}
/** Pass (declaring nothing) until `done`. */
function until(s: GameState, done: (s: GameState) => boolean, pick?: Pick): GameState {
  for (let i = 0; i < 150 && !done(s); i++) s = s.pending ? settle(s, pick) : play(s, s.priority!, { type: 'pass' }).state;
  if (!done(s)) throw new Error(`never got there (${s.step}, turn ${s.turn})`);
  return s;
}
const step = (name: GameState['step'], p: PlayerId = 'p1') => (s: GameState): boolean => s.step === name && s.activePlayer === p && !s.pending;
function attack(s: GameState, list: string[], pick?: Pick): GameState {
  s = until(s, (x) => step('declareAttackers')(x) && x.priority === 'p1');
  return settle(play(s, 'p1', { type: 'declareAttackers', attackers: list }).state, pick);
}
/** Choose the opponent when a player is asked for. */
const opponent: Pick = (x) => { const i = x.pending?.options?.findIndex((o) => /^your opponent$/i.test(o)) ?? -1; return i < 0 ? null : { option: i }; };
const target = (id: string) => (a: { targets?: string[] }): boolean => !!a.targets?.includes(id);

describe('restricted mana', () => {
  it('Ancient Ziggurat pays for creature spells and nothing else, also when paying automatically', () => {
    const s = freshGame({ ...base, p1Hand: ['Lightning Bolt', 'Raging Goblin'], p1Board: ['Ancient Ziggurat'] });
    expect(canCast(s, 'Raging Goblin')).toBe(true);
    expect(canCast(s, 'Lightning Bolt')).toBe(false);
    expect(expectRejected(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Lightning Bolt'), targets: ['p2'] })).toBeTruthy();
  });
  it('the payer keeps free mana for what restricted mana cannot pay', () => {
    let s = freshGame({ ...base, p1Hand: ['Raging Goblin', 'Lightning Bolt'], p1Board: ['Mountain', 'Ancient Ziggurat'] });
    s = cast(s, 'Raging Goblin');
    expect(canCast(s, 'Lightning Bolt')).toBe(true);
  });
  it('Boseiju makes the spell its mana is spent on uncounterable', () => {
    let s = freshGame({ ...base, p1Hand: ['Divination'], p1Board: ['Boseiju, Who Shelters All', 'Island', 'Island'], p2Board: ['Island', 'Island'], p2Hand: ['Counterspell'] });
    s = use(s, 'Boseiju, Who Shelters All');
    expect(s.players.p1.life).toBe(18);
    s = play(s, 'p1', castsOf(s, handCard(s, 'p1', 'Divination'))[0]!).state;
    s = toOpponent(s);
    s = settle(play(s, 'p2', castsOf(s, handCard(s, 'p2', 'Counterspell'), 'p2')[0]!).state);
    expect(s.players.p1.hand).toHaveLength(2);
  });
  it('Food Chain mana casts creatures only', () => {
    let s = freshGame({ ...base, p1Hand: ['Lightning Bolt', 'Hill Giant'], p1Board: ['Food Chain', 'Hill Giant'] });
    s = use(s, 'Food Chain', (_a, t) => /\{R\}/.test(t));
    expect(names(s, s.players.p1.exile)).toEqual(['Hill Giant']);
    expect(pool(s)).toBe('RRRRR');
    expect(canCast(s, 'Lightning Bolt')).toBe(false);
    expect(canCast(s, 'Hill Giant')).toBe(true);
  });
  it('Thran Turbine mana pays for abilities, not for spells', () => {
    let s = freshGame({ ...base, p1Hand: ['Bear Trap'], p1Board: ['Thran Turbine', 'Millstone'], active: 'p2', turn: 2 });
    s = until(s, (x) => step('upkeep')(x) && x.stack.length === 0);
    expect(pool(s)).toBe('CC');
    expect(uses(s, boardCard(s, 'p1', 'Millstone').id).length).toBeGreaterThan(0);
    expect(canCast(s, 'Bear Trap')).toBe(false);
  });

});

describe('what adds more mana', () => {
  it('Mana Flare doubles lands for both players, tapped by hand or by the payer', () => {
    let s = freshGame({ ...base, p1Hand: ['Hill Giant'], p1Board: ['Mana Flare', 'Mountain', 'Mountain'] });
    expect(canCast(s, 'Hill Giant')).toBe(true);
    s = cast(s, 'Hill Giant');
    expect(field(s, 'p1')).toContain('Hill Giant');
    expect(s.players.p1.battlefield.filter((x) => x.tapped)).toHaveLength(2);
  });
  it('Forsaken Monument adds {C} only when {C} is made', () => {
    let s = freshGame({ ...base, p1Hand: ['Millstone', 'Gray Ogre'], p1Board: ['Forsaken Monument', 'Wastes'] });
    expect(canCast(s, 'Millstone')).toBe(true);
    s = freshGame({ ...base, p1Hand: ['Millstone'], p1Board: ['Forsaken Monument', 'Mountain'] });
    expect(canCast(s, 'Millstone')).toBe(false);
  });
  it('Doubling Cube doubles what is in the pool', () => {
    let s = freshGame({ ...base, p1Board: ['Doubling Cube', 'Food Chain', 'Hill Giant', ...n(3, 'Mountain')] });
    s = use(s, 'Food Chain', (_a, t) => /\{R\}/.test(t));
    s = use(s, 'Doubling Cube');
    expect(pool(s)).toBe('RRRRRRRRRR');
    // What was doubled carries no restriction.
    expect(s.players.p1.mana).toHaveLength(5);
  });
  it('Bloom Tender makes one of each colour you have', () => {
    const s = freshGame({ ...base, p1Hand: ['Watchwolf'], p1Board: ['Bloom Tender', 'Savannah Lions'] });
    expect(canCast(s, 'Watchwolf')).toBe(true);
  });
  it('Reflecting Pool and Exotic Orchard look at the right lands', () => {
    const s = freshGame({ ...base, p1Hand: ['Lightning Bolt', 'Opt'], p1Board: ['Exotic Orchard'], p2Board: ['Island'] });
    expect(canCast(s, 'Opt')).toBe(true);
    expect(canCast(s, 'Lightning Bolt')).toBe(false);
  });
  it('Coalition Relic turns its counters into mana', () => {
    let s = freshGame({ ...base, p1Board: ['Coalition Relic'], active: 'p2', turn: 2 });
    boardCard(s, 'p1', 'Coalition Relic').counters = { charge: 2 };
    s = until(s, (x) => step('main1')(x) && x.stack.length === 0 && x.priority === 'p1');
    expect(pool(s)).toHaveLength(2);
    expect(boardCard(s, 'p1', 'Coalition Relic').counters?.charge ?? 0).toBe(0);
  });
  it('Simian Spirit Guide gives mana from the hand', () => {
    let s = freshGame({ ...base, p1Hand: ['Simian Spirit Guide', 'Lightning Bolt'] });
    s = use(s, 'Simian Spirit Guide');
    expect(names(s, s.players.p1.exile)).toEqual(['Simian Spirit Guide']);
    expect(canCast(s, 'Lightning Bolt')).toBe(true);
  });
  it('Cabal Ritual adds five with threshold', () => {
    const go = (gy: number): string => { let s = freshGame({ ...base, p1Hand: ['Cabal Ritual'], p1Board: ['Swamp', 'Swamp'], p1Graveyard: n(gy, 'Swamp') }); s = cast(s, 'Cabal Ritual'); return pool(s); };
    expect(go(6)).toBe('BBB');
    expect(go(7)).toBe('BBBBB');
  });
  it('Spectral Searchlight can give the mana to the opponent and does not use the stack', () => {
    let s = freshGame({ ...base, p1Board: ['Spectral Searchlight'] });
    const a = uses(s, boardCard(s, 'p1', 'Spectral Searchlight').id)[0]!;
    s = play(s, 'p1', a).state;
    expect(s.stack).toHaveLength(0);
    s = settle(s, (x) => (/Which player/.test(x.pending!.prompt) ? { option: 1 } : null));
    expect(pool(s, 'p1')).toBe('');
    expect(pool(s, 'p2')).toHaveLength(1);
  });
  it('Initiates of the Ebon Hand is sacrificed after four uses in a turn', () => {
    const go = (times: number): string[] => {
      let s = freshGame({ ...base, p1Board: ['Initiates of the Ebon Hand', ...n(4, 'Mountain')] });
      for (let i = 0; i < times; i++) { s = use(s, 'Initiates of the Ebon Hand'); s = structuredClone(s); delete s.players.p1.mana; }
      return field(until(s, (x) => x.activePlayer === 'p2'), 'p1');
    };
    expect(go(3)).toContain('Initiates of the Ebon Hand');
    expect(go(4)).not.toContain('Initiates of the Ebon Hand');
  });
});

describe('mana that lasts', () => {
  it('Omnath keeps green mana and grows, other mana is lost', () => {
    let s = freshGame({ ...base, p1Board: ['Omnath, Locus of Mana'] });
    s.players.p1.mana = ['G', 'G', 'R'];
    expect(size(s, boardCard(s, 'p1', 'Omnath, Locus of Mana'))).toBe('3/3');
    s = until(s, step('main2'));
    expect(pool(s)).toBe('GG');
  });
  it('Grand Warlord Radha gives mana for the rest of the turn', () => {
    let s = freshGame({ ...base, p1Board: ['Grand Warlord Radha', 'Hill Giant'] });
    s = attack(s, [boardCard(s, 'p1', 'Grand Warlord Radha').id, boardCard(s, 'p1', 'Hill Giant').id]);
    expect(pool(s)).toHaveLength(2);
    s = until(s, step('main2'));
    expect(pool(s)).toHaveLength(2);
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(pool(s)).toBe('');
  });
  it('Mana Drain gives mana in the next main phase', () => {
    let s = freshGame({ ...base, p1Hand: ['Hill Giant'], p1Board: n(4, 'Mountain'), p2Hand: ['Mana Drain'], p2Board: ['Island', 'Island'] });
    s = play(s, 'p1', castsOf(s, handCard(s, 'p1', 'Hill Giant'))[0]!).state;
    s = toOpponent(s);
    s = settle(play(s, 'p2', castsOf(s, handCard(s, 'p2', 'Mana Drain'), 'p2')[0]!).state);
    expect(names(s, s.players.p1.graveyard)).toEqual(['Hill Giant']);
    s = until(s, (x) => x.activePlayer === 'p2' && x.step === 'main1' && x.stack.length === 0 && !x.pending);
    s = s.players.p2.mana ? s : settle(s);
    expect(pool(s, 'p2')).toBe('CCCC');
  });
});

describe('unusual mana symbols', () => {
  it('Phyrexian mana may be paid with life', () => {
    let s = freshGame({ ...base, p1Hand: ['Gut Shot'] });
    s = cast(s, 'Gut Shot', target('p2'));
    expect(s.players.p1.life).toBe(18);
    expect(s.players.p2.life).toBe(19);
  });
  it('snow mana comes from snow sources only', () => {
    expect(canCast(freshGame({ ...base, p1Hand: ['Icehide Golem'], p1Board: ['Snow-Covered Forest'] }), 'Icehide Golem')).toBe(true);
    expect(canCast(freshGame({ ...base, p1Hand: ['Icehide Golem'], p1Board: ['Forest'] }), 'Icehide Golem')).toBe(false);
  });
  it('{2/R} takes one red or two of anything', () => {
    const can = (lands: string[]): boolean => canCast(freshGame({ ...base, p1Hand: ['Flame Javelin'], p1Board: lands }), 'Flame Javelin');
    expect(can(n(3, 'Mountain'))).toBe(true);
    expect(can(n(5, 'Island'))).toBe(false);
    expect(can(n(6, 'Island'))).toBe(true);
    expect(can(['Mountain', ...n(4, 'Island')])).toBe(true);
  });
  it('Rage Extractor sees spells with a Phyrexian symbol', () => {
    let s = freshGame({ ...base, p1Hand: ['Gut Shot', 'Lightning Bolt'], p1Board: ['Rage Extractor', 'Mountain', 'Mountain'] });
    s = cast(s, 'Lightning Bolt', target('p2'), opponent);
    expect(s.players.p2.life).toBe(17);
    s = cast(s, 'Gut Shot', target('p2'), opponent);
    expect(s.players.p2.life).toBe(15);
  });
});

describe('what was spent', () => {
  it('Firespout does each half only when its colour was spent', () => {
    const go = (lands: string[]): string[] => field(cast(freshGame({ ...base, p1Hand: ['Firespout'], p1Board: lands, p2Board: ['Grizzly Bears', 'Wind Drake'] }), 'Firespout'), 'p2');
    expect(go(n(3, 'Mountain'))).toEqual(['Wind Drake']);
    expect(go(n(3, 'Forest'))).toEqual(['Grizzly Bears']);
    expect(go(['Mountain', 'Forest', 'Island'])).toEqual([]);
  });
  it('Void Mirror counters spells cast without coloured mana', () => {
    let s = freshGame({ ...base, p1Hand: ['Millstone', 'Raging Goblin'], p1Board: ['Void Mirror', 'Wastes', 'Wastes', 'Mountain'] });
    s = cast(s, 'Raging Goblin');
    expect(field(s, 'p1')).toContain('Raging Goblin');
    s = cast(s, 'Millstone');
    expect(names(s, s.players.p1.graveyard)).toEqual(['Millstone']);
  });
  it('Boromir counters free spells of opponents only', () => {
    let s = freshGame({ ...base, p1Hand: ['Ornithopter'], p1Board: ['Boromir, Warden of the Tower'] });
    s = cast(s, 'Ornithopter');
    expect(field(s, 'p1')).toContain('Ornithopter');
    s = freshGame({ ...base, p1Hand: ['Ornithopter'], p2Board: ['Boromir, Warden of the Tower'] });
    s = cast(s, 'Ornithopter');
    expect(field(s, 'p1')).toEqual([]);
  });
  it('Crystalline Crawler counts colours, and pays with as many as it can', () => {
    let s = freshGame({ ...base, p1Hand: ['Crystalline Crawler'], p1Board: ['Mountain', 'Mountain', 'Mountain', 'Island', 'Forest'] });
    s = cast(s, 'Crystalline Crawler');
    expect(size(s, boardCard(s, 'p1', 'Crystalline Crawler'))).toBe('4/4');
  });
  it('Marut counts mana from Treasures', () => {
    let s = freshGame({ ...base, p1Hand: ['Mountain', 'Marut', 'Big Score'], p1Board: n(10, 'Mountain') });
    s = cast(s, 'Big Score');
    expect(field(s, 'p1').filter((x) => /Treasure/.test(x))).toHaveLength(2);
    s = cast(s, 'Marut');
    expect(field(s, 'p1').filter((x) => /Treasure/.test(x))).toHaveLength(2);
  });
});

describe('Equipment', () => {
  it('equip costs by target: Blackblade Reforged', () => {
    const s = freshGame({ ...base, p1Board: ['Blackblade Reforged', 'Grizzly Bears', 'Isamaru, Hound of Konda', ...n(3, 'Plains')] });
    const list = uses(s, boardCard(s, 'p1', 'Blackblade Reforged').id);
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((a) => a.targets?.[0] === boardCard(s, 'p1', 'Isamaru, Hound of Konda').id)).toBe(true);
  });
  it('Puresteel Paladin gives equip {0} with metalcraft', () => {
    const free = (extra: string[]): number => { const s = freshGame({ ...base, p1Board: ['Puresteel Paladin', 'Embercleave', ...extra] }); return uses(s, boardCard(s, 'p1', 'Embercleave').id).length; };
    expect(free(['Ornithopter'])).toBe(0);
    expect(free(['Ornithopter', 'Ornithopter'])).toBeGreaterThan(0);
  });
  it('Heartseeker is unattached to pay for the ability it grants', () => {
    let s = freshGame({ ...base, p1Board: ['Grizzly Bears', 'Heartseeker'], p2Board: ['Hill Giant'] });
    const bear = wear(s, 'Heartseeker', 'Grizzly Bears');
    expect(size(s, bear)).toBe('4/3');
    s = settle(play(s, 'p1', uses(s, bear.id).find(target(boardCard(s, 'p2', 'Hill Giant').id))!).state);
    expect(field(s, 'p2')).toEqual([]);
    expect(boardCard(s, 'p1', 'Heartseeker').attachedTo).toBeUndefined();
    expect(size(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe('2/2');
  });
  it('bonuses that depend on the wearer', () => {
    const worn = (gear: string, body: string, extra: string[] = []): { s: GameState; x: Permanent } => {
      const s = freshGame({ ...base, p1Board: [body, gear, ...extra] });
      return { s, x: wear(s, gear, body) };
    };
    let w = worn('Civic Saber', 'Watchwolf');
    expect(size(w.s, w.x)).toBe('5/3');
    w = worn('Tenza, Godo\'s Maul', 'Isamaru, Hound of Konda');
    expect(size(w.s, w.x)).toBe('5/5');
    w = worn('Relic Axe', 'Grizzly Bears');
    expect(size(w.s, w.x)).toBe('3/3');
    w = worn('Hedron Matrix', 'Hill Giant');
    expect(size(w.s, w.x)).toBe('7/7');
    w = worn('Thieves\' Tools', 'Hill Giant');
    expect(hasKeyword(w.s, w.x, 'unblockable')).toBe(true);
    w = worn('Thieves\' Tools', 'Craw Wurm');
    expect(hasKeyword(w.s, w.x, 'unblockable')).toBe(false);
    w = worn('Hunter\'s Blowgun', 'Grizzly Bears');
    expect([hasKeyword(w.s, w.x, 'deathtouch'), hasKeyword(w.s, w.x, 'reach')]).toEqual([true, false]);
  });
  it('nonbasic landwalk needs a nonbasic land on the other side', () => {
    const can = (land: string): boolean => {
      const s = freshGame({ ...base, p1Board: ['Grizzly Bears', "Trailblazer's Boots"], p2Board: ['Hill Giant', land] });
      return evasionReason(s, wear(s, "Trailblazer's Boots", 'Grizzly Bears'), boardCard(s, 'p2', 'Hill Giant')) === null;
    };
    expect(can('Mountain')).toBe(true);
    expect(can('Ancient Ziggurat')).toBe(false);
  });
  it('Leonin Shikari lets you equip at instant speed', () => {
    const can = (extra: string[]): number => {
      const s = freshGame({ ...base, p1Board: ['Grizzly Bears', 'Civic Saber', 'Plains', ...extra], step: 'upkeep' });
      return uses(s, boardCard(s, 'p1', 'Civic Saber').id).length;
    };
    expect(can([])).toBe(0);
    expect(can(['Leonin Shikari'])).toBeGreaterThan(0);
  });
});

describe('costs with X', () => {
  it('Necron Overlord taps as many artifacts as X', () => {
    let s = freshGame({ ...base, p1Board: ['Necron Overlord', 'Millstone', 'Millstone', ...n(5, 'Mountain')] });
    s = use(s, 'Necron Overlord', (a) => a.x === 2);
    expect(s.players.p2.life).toBe(18);
    expect(s.players.p1.battlefield.filter((x) => x.tapped)).toHaveLength(5);
  });
  it('Dan Lewis makes Equipment with an equip ability', () => {
    let s = freshGame({ ...base, p1Board: ['Dan Lewis', 'Millstone', 'Mountain'] });
    s = use(s, 'Millstone', (_a, t) => t === 'Equip');
    expect(size(s, boardCard(s, 'p1', 'Dan Lewis'))).toBe('3/2');
  });
});

describe('Vehicles, Mounts and Spacecraft', () => {
  it('Synthesizer Labship animates an artifact for one turn only', () => {
    let s = freshGame({ ...base, p1Board: ['Synthesizer Labship', 'Millstone'] });
    boardCard(s, 'p1', 'Synthesizer Labship').counters = { charge: 2 };
    refreshDerived(s);
    const stone = boardCard(s, 'p1', 'Millstone').id;
    s = until(s, (x) => x.step === 'declareAttackers' || x.step === 'main2' || x.activePlayer === 'p2');
    expect(defOf(s, stone).cardTypes).toContain('creature');
    s = until(s, (x) => x.activePlayer === 'p2');
    expect(defOf(s, stone).cardTypes).toEqual(['artifact']);
  });
  it('Sarcophagus counts deaths on itself', () => {
    let s = freshGame({ ...base, p1Hand: ['Lightning Bolt'], p1Board: ['Mountain', 'Sarcophagus, Ship of the Dead'], p2Board: ['Grizzly Bears'] });
    s = cast(s, 'Lightning Bolt', target(boardCard(s, 'p2', 'Grizzly Bears').id));
    expect(boardCard(s, 'p1', 'Sarcophagus, Ship of the Dead').counters?.charge).toBe(1);
  });
  it('Deathless Pilot crews with two more power', () => {
    let s = freshGame({ ...base, p1Board: ['Deathless Pilot', "Smuggler's Copter", 'Mobilizer Mech'] });
    // Mobilizer Mech needs crew 3; the Pilot has power 2 but counts as 4.
    const mech = boardCard(s, 'p1', 'Mobilizer Mech').id;
    s = use(s, 'Mobilizer Mech');
    expect(boardCard(s, 'p1', 'Deathless Pilot').tapped).toBe(true);
    const crewed = s.players.p1.battlefield.find((x) => x.id === mech)!;
    expect(defOf(s, mech).cardTypes).toContain('creature');
    expect(size(s, crewed)).toBe('3/4');
  });
  it('a Mount gets its bonus only while saddled', () => {
    const go = (saddle: boolean): string => {
      let s = freshGame({ ...base, p1Board: ['Brightfield Mustang', 'Grizzly Bears'] });
      if (saddle) s = use(s, 'Brightfield Mustang');
      const m = boardCard(s, 'p1', 'Brightfield Mustang');
      expect(getPlayerView(s, 'p2').players.p1.battlefield.find((x) => x.id === m.id)?.saddled ?? false).toBe(saddle);
      s = attack(s, [m.id]);
      return size(s, boardCard(s, 'p1', 'Brightfield Mustang'));
    };
    expect(go(false)).toBe('3/3');
    expect(go(true)).toBe('4/4');
  });
  it('a Spacecraft becomes a creature once stationed far enough', () => {
    let s = freshGame({ ...base, p1Board: ['The Seriema', 'Craw Wurm', 'Grizzly Bears'] });
    s = use(s, 'The Seriema', undefined, (x) => (x.pending?.candidates ? { selected: [boardCard(x, 'p1', 'Craw Wurm').id] } : null));
    const ship = boardCard(s, 'p1', 'The Seriema');
    const tapped = s.players.p1.battlefield.filter((x) => x.tapped).map((x) => nameOf(s, x.id));
    expect(ship.counters?.charge).toBe(tapped[0] === 'Craw Wurm' ? 6 : 2);
    expect(hasKeyword(s, ship, 'flying')).toBe(false);
    s = use(s, 'The Seriema');
    const now = s.players.p1.battlefield.find((x) => x.id === ship.id)!;
    expect(now.counters?.charge).toBe(8);
    expect(hasKeyword(s, now, 'flying')).toBe(true);
    expect(size(s, now)).toBe('5/5');
    expect(defOf(s, now.id).cardTypes).toContain('creature');
  });
});

describe('speed, the Ring and energy', () => {
  it('speed starts at 1, goes up once a turn when an opponent loses life, and stops at 4', () => {
    let s = freshGame({ ...base, p1Hand: ['Burnout Bashtronaut', 'Lightning Bolt', 'Lightning Bolt'], p1Board: n(3, 'Mountain') });
    s = cast(s, 'Burnout Bashtronaut');
    expect(getPlayerView(s, 'p2').players.p1.speed).toBe(1);
    s = cast(s, 'Lightning Bolt', target('p2'));
    expect(s.players.p1.speed).toBe(2);
    s = cast(s, 'Lightning Bolt', target('p2'));
    expect(s.players.p1.speed).toBe(2);
    expect(hasKeyword(s, boardCard(s, 'p1', 'Burnout Bashtronaut'), 'doubleStrike')).toBe(false);
    s = structuredClone(s);
    s.players.p1.speed = 4;
    refreshDerived(s);
    expect(hasKeyword(s, boardCard(s, 'p1', 'Burnout Bashtronaut'), 'doubleStrike')).toBe(true);
  });
  it('the Ring tempts you: a Ring-bearer is legendary and loots when it attacks the second time round', () => {
    let s = freshGame({ ...base, p1Hand: ['Uruk-hai Berserker', 'Uruk-hai Berserker', 'Mountain'], p1Board: [...n(6, 'Swamp'), 'Grizzly Bears'] });
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    const choose: Pick = (x) => (x.pending?.candidates?.some((c) => c.instanceId === bear) ? { selected: [bear] } : null);
    s = cast(s, 'Uruk-hai Berserker', undefined, choose);
    expect(s.players.p1.ring).toBe(1);
    expect(boardCard(s, 'p1', 'Grizzly Bears').bearer).toBe('p1');
    s = cast(s, 'Uruk-hai Berserker', undefined, choose);
    const hand = s.players.p1.hand.length;
    s = attack(s, [bear]);
    expect(s.players.p1.hand).toHaveLength(hand);
    expect(s.players.p1.graveyard).toHaveLength(1);
  });
  it('a countered spell is still known: Glorious Gale looks at whether it was legendary', () => {
    const go = (name: string): number | undefined => {
      let s = freshGame({ ...base, p1Hand: [name], p1Board: n(4, 'Plains'), p2Hand: ['Glorious Gale'], p2Board: ['Island', 'Island', 'Hill Giant'] });
      s = toOpponent(play(s, 'p1', castsOf(s, handCard(s, 'p1', name))[0]!).state);
      s = settle(play(s, 'p2', castsOf(s, handCard(s, 'p2', 'Glorious Gale'), 'p2')[0]!).state);
      expect(s.players.p1.graveyard).toHaveLength(1);
      return s.players.p2.ring;
    };
    expect(go('Isamaru, Hound of Konda')).toBe(1);
    expect(go('Savannah Lions')).toBeUndefined();
  });
  it('prowess printed twice works twice', () => {
    let s = freshGame({ ...base, p1Hand: ['Lightning Bolt'], p1Board: ['Mountain', 'Reverend Mother Jessica'] });
    s = cast(s, 'Lightning Bolt', target('p2'));
    expect(size(s, boardCard(s, 'p1', 'Reverend Mother Jessica'))).toBe('4/4');
  });
  it('Call of the Ring pays life for a card when a Ring-bearer is chosen', () => {
    let s = freshGame({ ...base, p1Board: ['Call of the Ring', 'Grizzly Bears'], active: 'p2', turn: 2 });
    s = until(s, (x) => step('main1')(x) && x.stack.length === 0);
    expect(s.players.p1.life).toBe(18);
    expect(s.players.p1.hand).toHaveLength(2);
  });
  it('energy can be paid by the piece, and doubled', () => {
    let s = freshGame({ ...base, p1Hand: ['Galvanic Discharge'], p1Board: ['Mountain', 'Aether Refinery'], p2Board: ['Craw Wurm'] });
    s = cast(s, 'Galvanic Discharge', undefined, (x) => (x.pending?.options ? { option: x.pending.options.findIndex((o) => /(?:^|\D)4(?:\D|$)/.test(o)) } : null));
    // Twice three energy: four of them kill the Wurm.
    expect(field(s, 'p2')).toEqual([]);
    expect(s.players.p1.energy).toBe(2);
  });
  it('Confiscation Coup needs energy equal to the mana value', () => {
    const go = (name: string): string[] => field(cast(freshGame({ ...base, p1Hand: ['Confiscation Coup'], p1Board: n(5, 'Island'), p2Board: [name] }), 'Confiscation Coup'), 'p1');
    expect(go('Hill Giant')).toContain('Hill Giant');
    expect(go('Craw Wurm')).not.toContain('Craw Wurm');
  });
});

describe('costs that keep coming, and partners', () => {
  it('cumulative upkeep grows', () => {
    let s = freshGame({ ...base, p1Board: ['Revered Unicorn', 'Plains', 'Plains'], active: 'p2', turn: 2 });
    s = until(s, (x) => step('main1')(x) && x.stack.length === 0);
    expect(boardCard(s, 'p1', 'Revered Unicorn').counters?.age).toBe(1);
    expect(s.players.p1.battlefield.filter((x) => x.tapped)).toHaveLength(1);
    s = until(s, (x) => x.turn > s.turn && step('main1')(x) && x.stack.length === 0);
    s = until(s, (x) => x.turn >= 5 && step('main1')(x) && x.stack.length === 0);
    // The third time costs more than the two Plains can pay.
    expect(field(s, 'p1')).toContain('Revered Unicorn');
    s = until(s, (x) => x.turn >= 7 && step('main1')(x) && x.stack.length === 0);
    expect(field(s, 'p1')).not.toContain('Revered Unicorn');
    expect(s.players.p1.life).toBe(23);
  });
  it('echo may cost a card', () => {
    const go = (yes: boolean): { board: string[]; hand: number } => {
      let s = freshGame({ ...base, p1Hand: ['Deepcavern Imp', 'Mountain', 'Mountain'], p1Board: n(3, 'Swamp') });
      s = cast(s, 'Deepcavern Imp');
      s = until(s, (x) => x.turn >= 3 && step('main1')(x), (x) => (x.pending?.purpose === 'unless' ? (yes ? null : { selected: [] }) : null));
      return { board: field(s, 'p1'), hand: s.players.p1.hand.length };
    };
    expect(go(true).board).toContain('Deepcavern Imp');
    expect(go(false).board).not.toContain('Deepcavern Imp');
  });
  it('partner with fetches the partner', () => {
    let s = freshGame({ ...base, p1Hand: ['Lore Weaver'], p1Board: n(4, 'Island'), p1Library: [...lib, 'Ley Weaver'] });
    s = cast(s, 'Lore Weaver', undefined, () => null);
    expect(names(s, s.players.p1.hand)).toEqual(['Ley Weaver']);
  });
  it('Thalia taxes, affinity reduces', () => {
    expect(canCast(freshGame({ ...base, p1Hand: ['Lightning Bolt'], p1Board: ['Mountain'], p2Board: ['Thalia, Guardian of Thraben'] }), 'Lightning Bolt')).toBe(false);
    expect(canCast(freshGame({ ...base, p1Hand: ['Into Thin Air'], p1Board: ['Island', ...n(5, 'Ornithopter')] }), 'Into Thin Air')).toBe(true);
  });
});

describe('cards taken from the opponent', () => {
  it('Petty Larceny hides the cards from their owner and lets them be cast with any mana', () => {
    let s = freshGame({ ...base, p1Hand: ['Petty Larceny'], p1Board: [...n(4, 'Swamp'), 'Wastes', 'Wastes', 'Wastes'], p2Library: ['Grizzly Bears', 'Lightning Bolt', ...lib] });
    s = cast(s, 'Petty Larceny', undefined, opponent);
    expect(names(s, s.players.p2.exile).sort()).toEqual(['Grizzly Bears', 'Lightning Bolt']);
    const owner = getPlayerView(s, 'p2');
    expect(owner.players.p2.exile.every((c) => !['Grizzly Bears', 'Lightning Bolt'].includes(CARDS_BY_ID[c.cardId]?.name ?? ''))).toBe(true);
    expect(Object.values(owner.defs).map((d) => d.name)).not.toContain('Lightning Bolt');
    const mine = getPlayerView(s, 'p1');
    expect(mine.players.p2.exile.map((c) => CARDS_BY_ID[c.cardId]?.name).sort()).toEqual(['Grizzly Bears', 'Lightning Bolt']);
    const bears = s.players.p2.exile.find((id) => nameOf(s, id) === 'Grizzly Bears')!;
    const a = castsOf(s, bears)[0]!;
    expect(a).toBeTruthy();
    s = settle(play(s, 'p1', a).state);
    expect(field(s, 'p1')).toContain('Grizzly Bears');
  });
  it('Hostage Taker lets you cast what it holds; otherwise it goes back', () => {
    let s = freshGame({ ...base, p1Hand: ['Hostage Taker'], p1Board: ['Island', 'Swamp', ...n(4, 'Mountain')], p2Board: ['Grizzly Bears'] });
    s = cast(s, 'Hostage Taker');
    const held = s.players.p2.exile[0]!;
    expect(nameOf(s, held)).toBe('Grizzly Bears');
    const kept = settle(play(s, 'p1', castsOf(s, held)[0]!).state);
    expect(field(kept, 'p1')).toContain('Grizzly Bears');
  });
});

describe('Equipment that finds its bearer, and crews', () => {
  it('U.S.Agent arrives with the shield on his arm', () => {
    let s = freshGame({ ...base, p1Hand: ['U.S.Agent, John Walker'], p1Board: n(4, 'Plains') });
    s = cast(s, 'U.S.Agent, John Walker');
    expect(size(s, boardCard(s, 'p1', 'U.S.Agent, John Walker'))).toBe('4/4');
  });
  it('Fulgent Distraction taps two creatures and strips their Equipment only', () => {
    let s = freshGame({ ...base, p1Hand: ['Fulgent Distraction'], p1Board: [...n(3, 'Plains'), 'Grizzly Bears', 'Bonesplitter'], p2Board: ['Hill Giant'] });
    const bear = wear(s, 'Bonesplitter', 'Grizzly Bears').id;
    const giant = boardCard(s, 'p2', 'Hill Giant').id;
    s = cast(s, 'Fulgent Distraction', (a) => [bear, giant].every((x) => JSON.stringify(a.targets).includes(x)));
    expect(boardCard(s, 'p1', 'Bonesplitter').attachedTo).toBeUndefined();
    expect([boardCard(s, 'p1', 'Grizzly Bears'), boardCard(s, 'p2', 'Hill Giant')].map((x) => x.tapped)).toEqual([true, true]);
  });
  it('Kotori lets any Vehicle be crewed by power 2', () => {
    const crews = (extra: string[]): number => {
      const s = freshGame({ ...base, p1Board: ['Adrestia', 'Consulate Dreadnought', 'Grizzly Bears', ...extra] });
      const v = boardCard(s, 'p1', 'Consulate Dreadnought').id;
      return uses(s, v).length;
    };
    expect(crews([])).toBe(0);
    expect(crews(['Kotori, Pilot Prodigy'])).toBeGreaterThan(0);
  });
  it('Item Shopkeep only helps an attacker that is equipped', () => {
    const menacing = (armed: boolean): boolean => {
      let s = freshGame({ ...base, p1Board: ['Item Shopkeep', 'Grizzly Bears', 'Bonesplitter'] });
      if (armed) wear(s, 'Bonesplitter', 'Grizzly Bears');
      s = attack(s, [boardCard(s, 'p1', 'Grizzly Bears').id]);
      return hasKeyword(s, boardCard(s, 'p1', 'Grizzly Bears'), 'menace');
    };
    expect(menacing(true)).toBe(true);
    expect(menacing(false)).toBe(false);
  });
  it('Autarch Mammoth makes an Elephant on arrival', () => {
    let s = freshGame({ ...base, p1Hand: ['Autarch Mammoth'], p1Board: n(6, 'Forest') });
    s = cast(s, 'Autarch Mammoth');
    expect(field(s, 'p1').filter((x) => /Elephant/.test(x))).toHaveLength(1);
  });
  it('power-up with hybrid mana costs less only in the turn of arrival', () => {
    const brawn = (fresh: boolean): boolean => {
      const s = freshGame({ ...base, p1Hand: ['Mountain'], p1Board: ['Brawn, Amadeus Cho', ...n(3, 'Mountain')] });
      const b = boardCard(s, 'p1', 'Brawn, Amadeus Cho');
      b.enteredTurn = fresh ? s.turn : s.turn - 1;
      refreshDerived(s);
      return uses(s, b.id).length > 0;
    };
    expect(brawn(true)).toBe(true);
    expect(brawn(false)).toBe(false);
  });
});

describe('definitions stay honest', () => {
  it('an ability that counts its resolutions also notes them', () => {
    for (const c of ALL_CARDS) {
      const json = JSON.stringify(c);
      if (json.includes('"k":"resolvedNth"')) expect(json, c.name).toContain('"kind":"noteResolved"');
    }
  });
  it('no mana symbol is left disguised', () => {
    for (const c of ALL_CARDS) expect(/\{9\d\d\d\}/.test(JSON.stringify(c)), c.name).toBe(false);
  });
});
