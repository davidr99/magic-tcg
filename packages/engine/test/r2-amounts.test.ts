// Outcomes of the second round of mechanics for triggers, amounts, choices and new keywords.
import { describe, expect, it } from 'vitest';
import {
  effectivePower, effectiveToughness, getLegalActions, getPlayerView, hasKeyword, type Action, type GameEvent, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { refreshDerived } from '../src/layers.js';
import { redactEvents } from '../src/index.js';
import { addCustom, addPermanent, boardCard, freshGame, handCard, play } from './scenario.js';

const lands = (n: number, name: string): string[] => Array<string>(n).fill(name);
const lib = lands(20, 'Mountain');
const nameOf = (s: GameState, id: string): string => s.cardDefs[s.cardOf[id]!]!.name;
const names = (s: GameState, ids: string[]): string[] => ids.map((id) => nameOf(s, id));
const field = (s: GameState, p: PlayerId): string[] => names(s, s.players[p].battlefield.map((x) => x.id));
const size = (s: GameState, x: Permanent): string => `${effectivePower(s, x)}/${effectiveToughness(s, x)}`;
type Pick = (s: GameState) => string[] | number | boolean | null;

/** What has happened since the last `start`. */
let log: GameEvent[] = [];
function go(s: GameState, p: PlayerId, a: Action): GameState {
  const r = play(s, p, a);
  log.push(...r.events);
  // States must stay plain data.
  expect(JSON.parse(JSON.stringify(r.state))).toEqual(r.state);
  return r.state;
}
function answer(s: GameState, pick: Pick): GameState {
  const c = s.pending!;
  const own = pick(s);
  const base = { type: 'resolveChoice', choiceId: c.id } as const;
  if (c.kind === 'yesNo') return go(s, c.player, { ...base, yes: own === null ? true : !!own });
  if (c.kind === 'option') return go(s, c.player, { ...base, option: typeof own === 'number' ? own : 0 });
  const wanted = Array.isArray(own) ? own : null;
  const free = [...c.candidates!];
  const selected = wanted
    ? wanted.map((n) => { const i = free.findIndex((x) => nameOf(s, x.instanceId) === n); if (i < 0) throw new Error(`${n} is not on offer: ${names(s, free.map((x) => x.instanceId)).join(', ')}`); return free.splice(i, 1)[0]!.instanceId; })
    : free.slice(0, c.max).map((x) => x.instanceId);
  return go(s, c.player, { ...base, selected });
}
/** Resolve everything, answering choices with `pick` (null: yes / first / as many as allowed). */
function settle(s: GameState, pick: Pick = () => null): GameState {
  for (let i = 0; i < 80 && s.phase === 'play'; i++) {
    if (s.pending) s = answer(s, pick);
    else if (s.stack.length) s = go(s, s.priority!, { type: 'pass' });
    else return s;
  }
  return s;
}
/** Go on until there is a decision or nothing left to resolve. */
function toChoice(s: GameState): GameState {
  for (let i = 0; i < 40 && !s.pending && s.stack.length; i++) s = go(s, s.priority!, { type: 'pass' });
  expect(s.pending).toBeTruthy();
  return s;
}
type Cast = Extract<Action, { type: 'castSpell' }>;
const casts = (s: GameState, id: string, p: PlayerId = 'p1'): Cast[] => getLegalActions(s, p).filter((a): a is Cast => a.type === 'castSpell' && a.card === id);
/** Announce a spell (aimed at `at`, if given) without resolving it. */
function announce(s: GameState, name: string, at?: string, p: PlayerId = 'p1'): GameState {
  const a = casts(s, handCard(s, p, name), p).find((x) => at === undefined || x.targets?.includes(at));
  if (!a) throw new Error(`cannot cast ${name}`);
  return go(s, p, a);
}
const cast = (s: GameState, name: string, pick?: Pick, at?: string): GameState => settle(announce(s, name, at), pick);
function activate(s: GameState, id: string, pick?: Pick, how: (a: Extract<Action, { type: 'activateAbility' }>) => boolean = () => true): GameState {
  const a = getLegalActions(s, 'p1').filter((x): x is Extract<Action, { type: 'activateAbility' }> => x.type === 'activateAbility' && x.permanent === id).find(how);
  if (!a) throw new Error(`cannot activate ${nameOf(s, id)}`);
  return settle(go(s, 'p1', a), pick);
}
function until(s: GameState, done: (s: GameState) => boolean, pick?: Pick): GameState {
  for (let i = 0; i < 120 && !done(s); i++) s = s.pending ? answer(s, pick ?? (() => null)) : go(s, s.priority!, { type: 'pass' });
  if (!done(s)) throw new Error('never got there');
  return s;
}
function start(opts: Parameters<typeof freshGame>[0], seed?: number): GameState {
  log = [];
  const s = freshGame({ p1Library: lib, p2Library: lib, ...opts }, seed);
  refreshDerived(s);
  return s;
}
const seen = (type: GameEvent['type']): GameEvent[] => log.filter((e) => e.type === type);

const on = (s: GameState, name: string, p: PlayerId = 'p1'): Permanent => boardCard(s, p, name);
const count = (s: GameState, name: string, p: PlayerId = 'p1'): number => field(s, p).filter((n) => n === name).length;
/** Announce with full control over the way, the extras, the modes and the targets. */
function announceAs(s: GameState, name: string, ok: (a: Cast) => boolean, p: PlayerId = 'p1'): GameState {
  const a = casts(s, handCard(s, p, name), p).find(ok);
  if (!a) throw new Error(`cannot cast ${name} that way`);
  return go(s, p, a);
}
/** To the next main phase of a player's own turn. */
const mainOf = (s: GameState, p: PlayerId, pick?: Pick): GameState => until(s, (x) => x.activePlayer === p && x.step === 'main1' && x.priority === p && !x.pending && !x.stack.length, pick);
function attack(s: GameState, ids: string[]): GameState {
  s = until(s, (x) => x.step === 'declareAttackers' && x.priority === s.activePlayer);
  return go(s, s.activePlayer, { type: 'declareAttackers', attackers: ids });
}

describe('splice', () => {
  it('adds the text and the cost of the spliced card, which stays in hand', () => {
    let s = start({ p1Hand: ['Lava Spike', 'Glacial Ray'], p1Board: lands(3, 'Mountain'), p2Board: ['Grizzly Bears'] });
    const bear = on(s, 'Grizzly Bears', 'p2').id;
    s = settle(announceAs(s, 'Lava Spike', (a) => !!a.extra?.includes('Splice Glacial Ray') && a.targets?.[0] === 'p2' && a.targets?.[1] === bear));
    expect(s.players.p2.life).toBe(17);
    expect(field(s, 'p2')).toEqual([]);
    expect(names(s, s.players.p1.hand)).toEqual(['Glacial Ray']);
    expect(s.players.p1.battlefield.every((x) => x.tapped)).toBe(true);
  });
  it('needs the mana for both and an Arcane spell', () => {
    const poor = start({ p1Hand: ['Lava Spike', 'Glacial Ray'], p1Board: lands(2, 'Mountain') });
    expect(casts(poor, handCard(poor, 'p1', 'Lava Spike')).some((a) => a.extra?.length)).toBe(false);
    const plain = start({ p1Hand: ['Lightning Bolt', 'Glacial Ray'], p1Board: lands(6, 'Mountain') });
    expect(casts(plain, handCard(plain, 'p1', 'Lightning Bolt')).some((a) => a.extra?.length)).toBe(false);
  });
  it('several cards may be spliced onto one spell', () => {
    let s = start({ p1Hand: ['Lava Spike', 'Glacial Ray', 'Desperate Ritual'], p1Board: lands(5, 'Mountain') });
    s = settle(announceAs(s, 'Lava Spike', (a) => a.extra?.length === 2 && a.targets?.every((t) => t === 'p2') === true));
    expect(s.players.p2.life).toBe(15);
    expect(s.players.p1.mana).toHaveLength(3);
    expect(names(s, s.players.p1.hand).sort()).toEqual(['Desperate Ritual', 'Glacial Ray']);
  });
});

describe('spells that stay behind', () => {
  it('cipher: a copy may be cast each time the creature connects', () => {
    let s = start({ p1Hand: ['Paranoid Delusions'], p1Board: ['Grizzly Bears', 'Island', 'Swamp'] });
    s = cast(s, 'Paranoid Delusions', undefined, 'p2');
    expect(s.players.p2.graveyard).toHaveLength(3);
    expect(names(s, s.players.p1.exile)).toEqual(['Paranoid Delusions']);
    s = attack(s, [on(s, 'Grizzly Bears').id]);
    s = until(s, (x) => x.step === 'main2' && !x.stack.length && !x.pending, (x) => (x.pending!.kind === 'option' ? 1 : null));
    expect(s.players.p2.life).toBe(18);
    expect(s.players.p2.graveyard).toHaveLength(6);
    expect(names(s, s.players.p1.exile)).toEqual(['Paranoid Delusions']);
  });
  it('cipher declined: the card goes to the graveyard', () => {
    let s = start({ p1Hand: ['Paranoid Delusions'], p1Board: ['Grizzly Bears', 'Island', 'Swamp'] });
    s = cast(s, 'Paranoid Delusions', (x) => (x.pending!.kind === 'yesNo' ? false : []), 'p2');
    expect(names(s, s.players.p1.graveyard)).toEqual(['Paranoid Delusions']);
  });
  it('paradigm: a copy each first main phase of its caster', () => {
    let s = start({ p1Hand: ['Decorum Dissertation'], p1Board: lands(5, 'Swamp') });
    s = cast(s, 'Decorum Dissertation', undefined, 'p2');
    expect(s.players.p2.life).toBe(18);
    expect(names(s, s.players.p1.exile)).toEqual(['Decorum Dissertation']);
    s = mainOf(mainOf(s, 'p2'), 'p1');
    expect(s.players.p1.life + s.players.p2.life).toBe(36);
    s = mainOf(mainOf(s, 'p2'), 'p1');
    expect(s.players.p1.life + s.players.p2.life).toBe(34);
  });
  it('haunt: a creature card haunts another and works again when that dies', () => {
    let s = start({ p1Hand: ['Lightning Bolt', 'Lightning Bolt'], p1Board: ['Absolver Thrull', 'Grizzly Bears', 'Mountain', 'Mountain'], p2Board: ['Mana Reflection'] });
    s = cast(s, 'Lightning Bolt', undefined, on(s, 'Absolver Thrull').id);
    expect(names(s, s.players.p1.exile)).toEqual(['Absolver Thrull']);
    expect(field(s, 'p2')).toEqual(['Mana Reflection']);
    s = cast(s, 'Lightning Bolt', undefined, on(s, 'Grizzly Bears').id);
    expect(field(s, 'p2')).toEqual([]);
  });
  it('haunt on a spell', () => {
    let s = start({ p1Hand: ['Cry of Contrition', 'Shock'], p1Board: ['Swamp', 'Mountain'], p2Board: ['Grizzly Bears'], p2Hand: ['Forest', 'Island'] });
    s = cast(s, 'Cry of Contrition', undefined, 'p2');
    expect(s.players.p2.hand).toHaveLength(1);
    expect(names(s, s.players.p1.exile)).toEqual(['Cry of Contrition']);
    s = cast(s, 'Shock', (x) => (x.pending!.candidates?.some((c) => c.instanceId === 'p2') ? null : null), on(s, 'Grizzly Bears', 'p2').id);
    expect(s.players.p2.hand.length).toBeLessThan(2);
  });
});

describe('mana that is replaced', () => {
  it('Contamination makes every land produce one black mana', () => {
    const s = start({ p1Hand: ['Shock', 'Cry of Contrition'], p1Board: ['Mountain', 'Contamination'] });
    expect(casts(s, handCard(s, 'p1', 'Shock'))).toEqual([]);
    expect(casts(s, handCard(s, 'p1', 'Cry of Contrition')).length).toBeGreaterThan(0);
  });
  it('Mana Reflection doubles, twice as much with two of them', () => {
    const a = start({ p1Hand: ['Hill Giant'], p1Board: ['Mountain', 'Mountain', 'Mana Reflection'] });
    expect(casts(a, handCard(a, 'p1', 'Hill Giant')).length).toBeGreaterThan(0);
    const b = start({ p1Hand: ['Hill Giant'], p1Board: ['Mountain', 'Mana Reflection'] });
    expect(casts(b, handCard(b, 'p1', 'Hill Giant'))).toEqual([]);
    const c = start({ p1Hand: ['Hill Giant'], p1Board: ['Mountain', 'Mana Reflection', 'Mana Reflection'] });
    expect(casts(c, handCard(c, 'p1', 'Hill Giant')).length).toBeGreaterThan(0);
  });
});

describe('choices as something enters', () => {
  it('Primal Plasma takes the chosen shape', () => {
    for (const [option, want, flying] of [[0, '3/3', false], [1, '2/2', true], [2, '1/6', false]] as const) {
      let s = start({ p1Hand: ['Primal Plasma'], p1Board: lands(4, 'Island') });
      s = cast(s, 'Primal Plasma', () => option);
      expect(size(s, on(s, 'Primal Plasma'))).toBe(want);
      expect(hasKeyword(s, on(s, 'Primal Plasma'), 'flying')).toBe(flying);
      expect(hasKeyword(s, on(s, 'Primal Plasma'), 'defender')).toBe(option === 2);
    }
  });
  it('tribute: the opponent chooses between counters and the ability', () => {
    for (const paid of [true, false]) {
      let s = start({ p1Hand: ['Ornitharch'], p1Board: lands(5, 'Plains') });
      const asked: PlayerId[] = [];
      s = cast(s, 'Ornitharch', (x) => { asked.push(x.pending!.player); return x.pending!.kind === 'option' ? (paid ? 0 : 1) : paid; });
      expect(asked).toEqual(['p2']);
      const birds = field(s, 'p1').length - 6;
      expect([on(s, 'Ornitharch').plus1Counters, birds]).toEqual(paid ? [2, 0] : [0, 2]);
    }
  });
  it('devour counts what was sacrificed', () => {
    let s = start({ p1Hand: ['Preyseizer Dragon'], p1Board: [...lands(6, 'Mountain'), 'Grizzly Bears', 'Hill Giant'] });
    s = cast(s, 'Preyseizer Dragon');
    expect(on(s, 'Preyseizer Dragon').plus1Counters).toBe(4);
    expect(names(s, s.players.p1.graveyard).sort()).toEqual(['Grizzly Bears', 'Hill Giant']);
  });
  it('unleash: with the counter it can not block', () => {
    let s = start({ p1Hand: ['Grim Roustabout'], p1Board: lands(2, 'Swamp') });
    s = cast(s, 'Grim Roustabout');
    expect(size(s, on(s, 'Grim Roustabout'))).toBe('2/2');
    expect(hasKeyword(s, on(s, 'Grim Roustabout'), 'cantBlock')).toBe(true);
  });
  it('amplify reveals cards from hand', () => {
    let s = start({ p1Hand: ['Embalmed Brawler', 'Scathe Zombies', 'Grizzly Bears'], p1Board: lands(3, 'Swamp') });
    s = cast(s, 'Embalmed Brawler');
    expect(on(s, 'Embalmed Brawler').plus1Counters).toBe(1);
    expect(s.players.p1.hand).toHaveLength(2);
  });
});

describe('other ways and costs', () => {
  it('impending: no creature until the last time counter is gone', () => {
    let s = start({ p1Hand: ['Overlord of the Mistmoors'], p1Board: lands(4, 'Plains') });
    s = settle(announceAs(s, 'Overlord of the Mistmoors', (a) => /impending/i.test(a.way ?? '')));
    const id = on(s, 'Overlord of the Mistmoors').id;
    const isCreature = (x: GameState): boolean => x.derived?.[id]?.cardTypes.includes('creature') ?? true;
    expect(s.players.p1.battlefield.find((p) => p.id === id)!.counters?.['time']).toBe(4);
    expect(field(s, 'p1')).toHaveLength(7);
    for (let i = 0; i < 4; i++) { expect(isCreature(s)).toBe(false); s = mainOf(mainOf(s, 'p2'), 'p1'); }
    expect(s.players.p1.battlefield.find((p) => p.id === id)!.counters?.['time'] ?? 0).toBe(0);
    expect(isCreature(s)).toBe(true);
  });
  it('waterbend: artifacts and creatures help to pay', () => {
    let s = start({ p1Board: ['Ruthless Waterbender', 'Grizzly Bears', 'Hill Giant'] });
    s = activate(s, on(s, 'Ruthless Waterbender').id);
    expect(s.players.p1.battlefield.filter((x) => x.tapped)).toHaveLength(2);
    const t = start({ p1Board: ['Ruthless Waterbender'] });
    expect(getLegalActions(t, 'p1').some((a) => a.type === 'activateAbility')).toBe(false);
  });
  it('the untap symbol needs a tapped creature', () => {
    const s = start({ p1Board: ['Safehold Sentry', ...lands(3, 'Plains')] });
    expect(getLegalActions(s, 'p1').some((a) => a.type === 'activateAbility')).toBe(false);
    let t = start({ p1Board: ['Safehold Sentry', ...lands(3, 'Plains')], p1Tapped: ['Safehold Sentry'] });
    t = activate(t, on(t, 'Safehold Sentry').id);
    expect(on(t, 'Safehold Sentry').tapped).toBe(false);
    expect(size(t, on(t, 'Safehold Sentry'))).toBe('2/4');
  });
  it('offering: cast at instant speed for the difference in cost', () => {
    let s = start({ active: 'p2', p1Hand: ['Patron of the Akki'], p1Board: ['Goblin Piker', ...lands(4, 'Mountain')] });
    s.priority = 'p1';
    s = settle(announceAs(s, 'Patron of the Akki', () => true));
    expect(field(s, 'p1')).toContain('Patron of the Akki');
    expect(field(s, 'p1')).not.toContain('Goblin Piker');
    const t = start({ active: 'p2', p1Hand: ['Patron of the Akki'], p1Board: ['Grizzly Bears', ...lands(6, 'Mountain')] });
    t.priority = 'p1';
    expect(casts(t, handCard(t, 'p1', 'Patron of the Akki'))).toEqual([]);
  });
  it('blight as an additional cost, or mana instead', () => {
    let s = start({ p1Hand: ["Bogslither's Embrace"], p1Board: ['Hill Giant', 'Swamp', 'Swamp'], p2Board: ['Grizzly Bears'] });
    s = cast(s, "Bogslither's Embrace", undefined, on(s, 'Grizzly Bears', 'p2').id);
    expect(size(s, on(s, 'Hill Giant'))).toBe('2/2');
    expect(field(s, 'p2')).toEqual([]);
    const t = start({ p1Hand: ["Bogslither's Embrace"], p1Board: ['Swamp', 'Swamp'], p2Board: ['Grizzly Bears'] });
    expect(casts(t, handCard(t, 'p1', "Bogslither's Embrace"))).toEqual([]);
  });
  it('collecting evidence as a cost of an ability', () => {
    const s = start({ p1Board: ['Forensic Researcher'], p2Board: ['Grizzly Bears'], p1Graveyard: ['Shock', 'Shock'] });
    const taps = (x: GameState): Action[] => getLegalActions(x, 'p1').filter((a) => a.type === 'activateAbility' && a.targets?.includes(on(x, 'Grizzly Bears', 'p2').id));
    expect(taps(s)).toEqual([]);
    let t = start({ p1Board: ['Forensic Researcher'], p2Board: ['Grizzly Bears'], p1Graveyard: ['Shock', 'Hill Giant'] });
    t = settle(go(t, 'p1', taps(t)[0]!));
    expect(on(t, 'Grizzly Bears', 'p2').tapped).toBe(true);
    expect(t.players.p1.exile.length).toBeGreaterThan(0);
  });
  it('transfigure finds a creature with the same mana value', () => {
    let s = start({ p1Board: ['Fleshwrither', ...lands(3, 'Swamp')], p1Library: ['Hill Giant', 'Grizzly Bears', 'Forest'] });
    s = activate(s, on(s, 'Fleshwrither').id);
    expect(field(s, 'p1')).toContain('Hill Giant');
    expect(names(s, s.players.p1.graveyard)).toEqual(['Fleshwrither']);
  });
  it('flash only while the condition holds', () => {
    for (const land of ['Desert of the True', 'Forest']) {
      const s = start({ active: 'p2', p1Hand: ['Colossal Rattlewurm'], p1Board: [land, ...lands(4, 'Forest')] });
      s.priority = 'p1';
      expect(casts(s, handCard(s, 'p1', 'Colossal Rattlewurm')).length > 0).toBe(land !== 'Forest');
    }
  });
});

describe('watching one object', () => {
  it('Adarkar Valkyrie returns the creature under your control', () => {
    let s = start({ p1Hand: ['Shock'], p1Board: ['Adarkar Valkyrie', 'Mountain'], p2Board: ['Grizzly Bears'] });
    const bear = on(s, 'Grizzly Bears', 'p2').id;
    s = activate(s, on(s, 'Adarkar Valkyrie').id, undefined, (a) => !!a.targets?.includes(bear));
    s = cast(s, 'Shock', undefined, bear);
    expect(field(s, 'p1')).toContain('Grizzly Bears');
  });
  it('only this turn', () => {
    let s = start({ p1Hand: ['Shock'], p1Board: ['Adarkar Valkyrie', 'Mountain'], p2Board: ['Grizzly Bears'] });
    const bear = on(s, 'Grizzly Bears', 'p2').id;
    s = activate(s, on(s, 'Adarkar Valkyrie').id, undefined, (a) => !!a.targets?.includes(bear));
    s = mainOf(mainOf(s, 'p2'), 'p1');
    s = cast(s, 'Shock', undefined, bear);
    expect(field(s, 'p1')).not.toContain('Grizzly Bears');
    expect(names(s, s.players.p2.graveyard)).toContain('Grizzly Bears');
  });
});

describe('spells and abilities given other targets', () => {
  it('Untimely Malfunction turns a bolt around', () => {
    let s = start({ active: 'p2', p2Hand: ['Lightning Bolt'], p2Board: ['Mountain'], p1Hand: ['Untimely Malfunction'], p1Board: lands(2, 'Mountain') });
    s = announce(s, 'Lightning Bolt', 'p1', 'p2');
    const bolt = s.stack[0]!.id;
    s = settle(announceAs(s, 'Untimely Malfunction', (a) => a.targets?.length === 1 && a.targets[0] === bolt));
    expect([s.players.p1.life, s.players.p2.life]).toEqual([20, 17]);
  });
  it('a spell with two targets can not be chosen by it', () => {
    let s = start({ active: 'p2', p2Hand: ["Rivals' Duel"], p2Board: lands(4, 'Mountain'), p1Hand: ['Untimely Malfunction'], p1Board: [...lands(2, 'Mountain'), 'Grizzly Bears', 'Hill Giant'] });
    s = announce(s, "Rivals' Duel", undefined, 'p2');
    const id = s.stack[0]!.id;
    expect(casts(s, handCard(s, 'p1', 'Untimely Malfunction')).some((a) => a.targets?.includes(id))).toBe(false);
  });
});

describe('unusual targets', () => {
  it('up to X targets, X from the board', () => {
    let s = start({ p1Hand: ["Mogis's Marauder"], p1Board: [...lands(3, 'Swamp'), 'Grizzly Bears', 'Hill Giant', 'Goblin Piker'] });
    s = cast(s, "Mogis's Marauder");
    // Devotion to black is one: the Marauder itself.
    expect(s.players.p1.battlefield.filter((x) => hasKeyword(s, x, 'intimidate'))).toHaveLength(1);
  });
  it('two targets that share a creature type, or none', () => {
    const s = start({ p1Hand: ['Raise the Draugr'], p1Board: lands(2, 'Swamp'), p1Graveyard: ['Goblin Piker', 'Raging Goblin', 'Grizzly Bears'] });
    const pairs = casts(s, handCard(s, 'p1', 'Raise the Draugr')).filter((a) => a.targets?.length === 2).map((a) => names(s, a.targets!).sort().join(' + '));
    expect([...new Set(pairs)]).toEqual(['Goblin Piker + Raging Goblin']);
    const t = start({ p1Hand: ["Rivals' Duel"], p1Board: lands(4, 'Mountain'), p2Board: ['Goblin Piker', 'Raging Goblin', 'Grizzly Bears'] });
    const duels = casts(t, handCard(t, 'p1', "Rivals' Duel")).map((a) => names(t, a.targets!).sort().join(' + '));
    expect([...new Set(duels)].sort()).toEqual(['Goblin Piker + Grizzly Bears', 'Grizzly Bears + Raging Goblin']);
  });
  it('creatures with greater power than the target', () => {
    let s = start({ p1Hand: ['Fell the Mighty'], p1Board: [...lands(5, 'Plains'), 'Grizzly Bears'], p2Board: ['Hill Giant', 'Raging Goblin'] });
    s = cast(s, 'Fell the Mighty', undefined, on(s, 'Grizzly Bears').id);
    expect(field(s, 'p1')).toContain('Grizzly Bears');
    expect(field(s, 'p2')).toEqual(['Raging Goblin']);
  });
});

describe('each player keeps some', () => {
  it('Slaughter the Strong: total power four or less', () => {
    let s = start({ p1Hand: ['Slaughter the Strong'], p1Board: lands(3, 'Plains'), p2Board: ['Grizzly Bears', 'Goblin Piker', 'Hill Giant'] });
    s = toChoice(announce(s, 'Slaughter the Strong'));
    expect(s.pending!.player).toBe('p2');
    const ids = Object.fromEntries(s.pending!.candidates!.map((c) => [nameOf(s, c.instanceId), c.instanceId]));
    // More than that is not kept: only what fits, in the order chosen.
    const greedy = play(s, 'p2', { type: 'resolveChoice', choiceId: s.pending!.id, selected: [ids['Hill Giant']!, ids['Grizzly Bears']!] }).state;
    expect(field(greedy, 'p2')).toEqual(['Hill Giant']);
    s = settle(s, () => ['Grizzly Bears', 'Goblin Piker']);
    expect(field(s, 'p2').sort()).toEqual(['Goblin Piker', 'Grizzly Bears']);
  });
  it('By Invitation Only: a chosen number', () => {
    let s = start({ p1Hand: ['By Invitation Only'], p1Board: [...lands(5, 'Plains'), 'Grizzly Bears'], p2Board: ['Grizzly Bears', 'Goblin Piker', 'Hill Giant'] });
    s = cast(s, 'By Invitation Only', (x) => (x.pending!.candidates ? null : 2));
    expect(field(s, 'p1')).toHaveLength(5);
    expect(field(s, 'p2')).toHaveLength(1);
  });
  it('Phyrexian Dreadnought dies unless power twelve is sacrificed', () => {
    let s = start({ p1Hand: ['Phyrexian Dreadnought'], p1Board: ['Mountain', 'Grizzly Bears'] });
    s = cast(s, 'Phyrexian Dreadnought', (x) => (x.pending!.kind === 'yesNo' ? true : []));
    expect(names(s, s.players.p1.graveyard)).toContain('Phyrexian Dreadnought');
  });
});

describe('face-down permanents', () => {
  const faceDown = (s: GameState): { s: GameState; id: string } => {
    s = settle(announceAs(s, 'Willbender', (a) => /morph|face down/i.test(a.way ?? ''), 'p2'));
    return { s, id: s.players.p2.battlefield.find((x) => x.faceDown)!.id };
  };
  const shown = (s: GameState, id: string, p: PlayerId): string | undefined => {
    const v = getPlayerView(s, p);
    return [...v.players.p1.battlefield, ...v.players.p2.battlefield].find((x) => x.id === id)!.trueCard;
  };
  it('Smoke Teller shows it to its controller only', () => {
    let { s, id } = faceDown(start({ active: 'p2', p2Hand: ['Willbender'], p2Board: lands(3, 'Island'), p1Board: ['Smoke Teller', 'Island', 'Forest'] }));
    expect(shown(s, id, 'p1')).toBeUndefined();
    s = mainOf(s, 'p1');
    s = activate(s, on(s, 'Smoke Teller').id);
    expect(s.cardDefs[shown(s, id, 'p1')!]!.name).toBe('Willbender');
  });
  it('Keeper of the Lens sees them all the time', () => {
    const { s, id } = faceDown(start({ active: 'p2', p2Hand: ['Willbender'], p2Board: lands(3, 'Island'), p1Board: ['Keeper of the Lens'] }));
    expect(s.cardDefs[shown(s, id, 'p1')!]!.name).toBe('Willbender');
  });
  it('Break Open turns it up, which triggers', () => {
    let { s, id } = faceDown(start({ active: 'p2', p2Hand: ['Willbender'], p2Board: lands(3, 'Island'), p1Hand: ['Break Open'], p1Board: lands(2, 'Mountain') }));
    s = go(s, 'p2', { type: 'pass' });
    s = settle(announce(s, 'Break Open', id));
    expect(nameOf(s, s.players.p2.battlefield.find((x) => x.id === id)!.id)).toBe('Willbender');
  });
});

describe('hideaway', () => {
  it('the card lies face down and is played later', () => {
    let s = start({ p1Hand: ['Fight Rigging'], p1Board: [...lands(3, 'Forest'), 'Shivan Dragon', 'Hill Giant'], p1Library: ['Forest', 'Grizzly Bears', 'Forest', 'Forest', 'Forest', ...lib] });
    s = cast(s, 'Fight Rigging', () => ['Grizzly Bears']);
    const bear = s.players.p1.exile[0]!;
    expect(nameOf(s, bear)).toBe('Grizzly Bears');
    const seenBy = (p: PlayerId): string => getPlayerView(s, p).players.p1.exile[0]!.cardId;
    expect(seenBy('p1')).toBe(s.cardOf[bear]);
    expect(seenBy('p2')).not.toBe(s.cardOf[bear]);
    expect(JSON.stringify(redactEvents(log, 'p2'))).not.toContain(s.cardOf[bear]);
    expect(JSON.stringify(redactEvents(log, 'p1'))).toContain(s.cardOf[bear]);
    expect(JSON.stringify(getPlayerView(s, 'p2'))).not.toContain(s.cardOf[bear]);
    // The Dragon grows to six: not enough. A second counter next turn is.
    s = until(s, (x) => x.step === 'main2');
    expect(field(s, 'p1')).not.toContain('Grizzly Bears');
    s = mainOf(s, 'p2');
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'main2', (x) => null);
    expect(field(s, 'p1')).toContain('Grizzly Bears');
    expect(s.veiled).toBeUndefined();
  });
});

describe('time', () => {
  it('time travel changes suspended cards and permanents', () => {
    let s = start({ p1Hand: ['Search for Tomorrow', 'Wibbly-wobbly, Timey-wimey'], p1Board: ['Forest', 'Island', 'Island'] });
    const tomorrow = handCard(s, 'p1', 'Search for Tomorrow');
    s = settle(go(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'special' && a.card === tomorrow && a.how === 'suspend')!));
    const time = (x: GameState): number => x.players.p1.aside![tomorrow]!.time!;
    expect(time(s)).toBe(2);
    const more = cast(s, 'Wibbly-wobbly, Timey-wimey', (x) => (x.pending!.kind === 'option' ? 1 : null));
    const less = cast(s, 'Wibbly-wobbly, Timey-wimey', (x) => (x.pending!.kind === 'option' ? 2 : null));
    expect([time(more), time(less)]).toEqual([3, 1]);
  });
  it('miracle: the first card drawn may be cast for less', () => {
    let s = start({ active: 'p2', p1Library: ['Temporal Mastery', ...lib], p1Board: lands(2, 'Island') });
    s = until(s, (x) => x.activePlayer === 'p1' && x.step === 'main1' && !x.stack.length && !x.pending);
    expect(names(s, s.players.p1.exile)).toEqual(['Temporal Mastery']);
    s = until(s, (x) => x.turn > 2);
    expect(s.activePlayer).toBe('p1');
  });
  it('dredge replaces a draw', () => {
    let s = start({ p1Hand: ['Divination'], p1Board: lands(3, 'Island'), p1Graveyard: ['Golgari Grave-Troll'] });
    let n = 0;
    s = cast(s, 'Divination', (x) => (x.pending!.kind === 'option' ? (n++ ? 0 : 1) : null));
    expect(names(s, s.players.p1.hand)).toContain('Golgari Grave-Troll');
    expect(s.players.p1.hand).toHaveLength(2);
    expect(s.players.p1.graveyard).toHaveLength(7);
  });
  it('Time Stop ends the turn and exiles the stack', () => {
    let s = start({ active: 'p2', p2Hand: ['Lightning Bolt'], p2Board: ['Mountain'], p1Hand: ['Time Stop'], p1Board: lands(6, 'Island') });
    s = announce(s, 'Lightning Bolt', 'p1', 'p2');
    s = announce(s, 'Time Stop');
    s = until(s, (x) => x.activePlayer === 'p1');
    expect(s.players.p1.life).toBe(20);
    expect(names(s, s.players.p2.exile)).toEqual(['Lightning Bolt']);
    expect(names(s, s.players.p1.exile)).toEqual(['Time Stop']);
  });
  it('phasing: out and in again on its controller’s untap steps', () => {
    let s = start({ p1Board: ['Breezekeeper'] });
    s = mainOf(mainOf(s, 'p2'), 'p1');
    expect(field(s, 'p1')).toEqual([]);
    s = mainOf(mainOf(s, 'p2'), 'p1');
    expect(field(s, 'p1')).toEqual(['Breezekeeper']);
    expect(on(s, 'Breezekeeper').summoningSick).toBe(false);
  });
  it('damage that is not removed', () => {
    let s = start({ p1Hand: ['Shock', 'Shock'], p1Board: ['Mountain', 'Mountain'], p2Board: ['Centaur Courser'] });
    addCustom(s, 'p1', { name: 'Lasting Wounds', static: [{ kind: 'rule', rule: 'damageStays', who: 'any', q: 'q:{"ctl":"opp","t":["creature"]}' }] });
    const id = on(s, 'Centaur Courser', 'p2').id;
    s = cast(s, 'Shock', undefined, id);
    s = mainOf(mainOf(s, 'p2'), 'p1');
    expect(on(s, 'Centaur Courser', 'p2').damage).toBe(2);
    s = cast(s, 'Shock', undefined, id);
    expect(field(s, 'p2')).toEqual([]);
  });
});

describe('for the rest of the game', () => {
  it('ascend with ten permanents, and it stays', () => {
    let s = start({ p1Hand: ['Forest'], p1Board: ['Skymarcher Aspirant', ...lands(8, 'Plains')] });
    expect(hasKeyword(s, on(s, 'Skymarcher Aspirant'), 'flying')).toBe(false);
    s = go(s, 'p1', { type: 'playLand', card: handCard(s, 'p1', 'Forest') });
    expect(hasKeyword(s, on(s, 'Skymarcher Aspirant'), 'flying')).toBe(true);
    s.players.p1.battlefield = s.players.p1.battlefield.slice(0, 2);
    s = mainOf(s, 'p2');
    expect(hasKeyword(s, on(s, 'Skymarcher Aspirant'), 'flying')).toBe(true);
  });
  it('split second: nothing may be cast in answer', () => {
    let s = start({ p1Hand: ['Krosan Grip'], p1Board: lands(3, 'Forest'), p2Board: ['Contamination', 'Island', 'Island'], p2Hand: ['Counterspell'] });
    s.players.p2.battlefield = s.players.p2.battlefield.slice(0);
    addPermanent(s, 'p2', 'Mana Reflection');
    s = start({ p1Hand: ['Krosan Grip'], p1Board: lands(3, 'Forest'), p2Board: ['Mana Reflection', 'Island', 'Island'], p2Hand: ['Counterspell'] });
    s = go(announce(s, 'Krosan Grip'), 'p1', { type: 'pass' });
    expect(casts(s, handCard(s, 'p2', 'Counterspell'), 'p2')).toEqual([]);
    s = settle(s);
    expect(field(s, 'p2')).not.toContain('Mana Reflection');
  });
});

describe('creature keywords', () => {
  it('soulbond pairs and unpairs', () => {
    let s = start({ p1Hand: ['Wolfir Silverheart', 'Shock'], p1Board: [...lands(5, 'Forest'), 'Mountain', 'Grizzly Bears'] });
    s.players.p1.battlefield.find((x) => nameOf(s, x.id) === 'Mountain')!.tapped = true;
    s = cast(s, 'Wolfir Silverheart');
    expect(size(s, on(s, 'Grizzly Bears'))).toBe('6/6');
    expect(size(s, on(s, 'Wolfir Silverheart'))).toBe('8/8');
    s.players.p1.battlefield = s.players.p1.battlefield.filter((x) => nameOf(s, x.id) !== 'Wolfir Silverheart');
    s = mainOf(s, 'p2');
    expect(size(s, on(s, 'Grizzly Bears'))).toBe('2/2');
  });
  it('exploit', () => {
    let s = start({ p1Hand: ['Fell Stinger'], p1Board: [...lands(3, 'Swamp'), 'Grizzly Bears'] });
    s = cast(s, 'Fell Stinger', (x) => (x.pending!.candidates?.some((c) => c.instanceId.startsWith('c')) ? ['Grizzly Bears'] : null));
    expect(names(s, s.players.p1.graveyard)).toEqual(['Grizzly Bears']);
    expect(s.players.p1.life + s.players.p2.life).toBe(38);
  });
  it('enlist adds the power of the tapped creature', () => {
    let s = start({ p1Board: ['Benalish Faithbonder', 'Hill Giant'] });
    const base = effectivePower(s, on(s, 'Benalish Faithbonder'));
    s = settle(attack(s, [on(s, 'Benalish Faithbonder').id]));
    expect(on(s, 'Hill Giant').tapped).toBe(true);
    expect(effectivePower(s, on(s, 'Benalish Faithbonder'))).toBe(base + 3);
  });
  it('dethrone against the player with the most life', () => {
    for (const life of [20, 10]) {
      let s = start({ p1Board: ['Marchesa, the Black Rose', 'Grizzly Bears'], p2Life: life });
      s = settle(attack(s, [on(s, 'Grizzly Bears').id]));
      expect(on(s, 'Grizzly Bears').plus1Counters).toBe(life === 20 ? 1 : 0);
    }
  });
  it('earthbend: the land comes back when it dies', () => {
    let s = start({ p1Hand: ['Badgermole', 'Shock'], p1Board: [...lands(5, 'Forest'), 'Mountain'] });
    s.players.p1.battlefield.find((x) => nameOf(s, x.id) === 'Mountain')!.tapped = true;
    s = settle(announce(s, 'Badgermole'));
    const land = s.players.p1.battlefield.find((x) => x.plus1Counters === 2)!;
    expect(size(s, land)).toBe('2/2');
    s = mainOf(mainOf(s, 'p2'), 'p1');
    s = cast(s, 'Shock', undefined, land.id);
    expect(field(s, 'p1').filter((n) => n === 'Forest' || n === 'Mountain')).toHaveLength(6);
  });
  it('airbend: castable from exile for {2}', () => {
    let s = start({ p1Hand: ["Airbender's Reversal"], p1Board: [...lands(4, 'Plains'), 'Shivan Dragon'] });
    const dragon = on(s, 'Shivan Dragon').id;
    s = cast(s, "Airbender's Reversal", undefined, dragon);
    expect(names(s, s.players.p1.exile)).toContain('Shivan Dragon');
    s = settle(go(s, 'p1', casts(s, dragon)[0]!));
    expect(field(s, 'p1')).toContain('Shivan Dragon');
    expect(s.players.p1.battlefield.filter((x) => x.tapped)).toHaveLength(4);
  });
  it('firebending mana lasts until the end of combat', () => {
    let s = start({ p1Board: ['Fire Sages', 'Mountain', 'Mountain'] });
    const id = on(s, 'Fire Sages').id;
    // The ability costs three.
    expect(getLegalActions(s, 'p1').some((a) => a.type === 'activateAbility')).toBe(false);
    s = settle(attack(s, [id]));
    expect(s.players.p1.mana).toEqual(['R']);
    const later = until(s, (x) => x.step === 'main2');
    expect(later.players.p1.mana ?? []).toEqual([]);
    s = activate(s, id);
    expect(on(s, 'Fire Sages').plus1Counters).toBe(1);
    expect(s.players.p1.mana ?? []).toEqual([]);
  });
  it('empower Jace makes the token, then adds to it', () => {
    let s = start({ p1Hand: ["Protege's Awakening", "Protege's Awakening"], p1Board: lands(8, 'Island') });
    s = cast(s, "Protege's Awakening");
    const jace = (): Permanent[] => s.players.p1.battlefield.filter((x) => x.isToken);
    expect(jace()).toHaveLength(1);
    expect(jace()[0]!.counters?.['loyalty']).toBe(6);
    s = cast(s, "Protege's Awakening");
    expect(jace().map((x) => x.counters?.['loyalty'])).toEqual([12]);
  });
  it('suspect: menace and no blocking', () => {
    let s = start({ p1Hand: ['Convenient Target'], p1Board: ['Mountain'], p2Board: ['Grizzly Bears'] });
    s = cast(s, 'Convenient Target');
    expect(hasKeyword(s, on(s, 'Grizzly Bears', 'p2'), 'menace')).toBe(true);
    expect(hasKeyword(s, on(s, 'Grizzly Bears', 'p2'), 'cantBlock')).toBe(true);
  });
  it('toxic', () => {
    let s = start({ p1Board: ['Venerated Rotpriest'] });
    s = until(attack(s, [on(s, 'Venerated Rotpriest').id]), (x) => x.step === 'main2');
    expect(s.players.p2.poison).toBe(1);
    expect(s.players.p2.life).toBe(19);
  });
  it('myriad has no other opponent to copy for', () => {
    let s = start({ p1Board: ['Grizzly Bears', 'Legion Loyalty'] });
    s = settle(attack(s, [on(s, 'Grizzly Bears').id]));
    expect(count(s, 'Grizzly Bears')).toBe(1);
  });
});

describe('triggers', () => {
  it('an additional time', () => {
    let s = start({ p1Hand: ['Wall of Omens'], p1Board: ['Panharmonicon', 'Plains', 'Plains'] });
    s = cast(s, 'Wall of Omens');
    expect(s.players.p1.hand).toHaveLength(2);
  });
  it('no legend rule', () => {
    let s = start({ p1Hand: ['Isamaru, Hound of Konda'], p1Board: ['Isamaru, Hound of Konda', 'Mirror Box', 'Plains'] });
    s = cast(s, 'Isamaru, Hound of Konda');
    expect(count(s, 'Isamaru, Hound of Konda')).toBe(2);
    expect(size(s, on(s, 'Isamaru, Hound of Konda'))).toBe('4/4');
  });
  it('the third time this turn', () => {
    let s = start({ p1Board: ['Inner-Flame Igniter', ...lands(9, 'Mountain')] });
    const id = on(s, 'Inner-Flame Igniter').id;
    s = activate(activate(s, id), id);
    expect(hasKeyword(s, on(s, 'Inner-Flame Igniter'), 'firstStrike')).toBe(false);
    s = activate(s, id);
    expect(hasKeyword(s, on(s, 'Inner-Flame Igniter'), 'firstStrike')).toBe(true);
  });
  it('asks whether the entering creature was cast, not the source', () => {
    let s = start({ p1Hand: ['Grizzly Bears', 'Raise the Alarm'], p1Board: ['Forest', 'Forest', 'Plains', 'Plains', 'Rapid Augmenter'] });
    s = settle(announceAs(s, 'Grizzly Bears', () => true));
    expect(on(s, 'Rapid Augmenter').plus1Counters).toBe(0);
    let t = start({ p1Hand: ['Raise the Alarm'], p1Board: ['Plains', 'Plains', 'Rapid Augmenter'] });
    t = cast(t, 'Raise the Alarm');
    expect(on(t, 'Rapid Augmenter').plus1Counters).toBe(2);
  });
});

describe('life and amounts', () => {
  it('Repay in Kind and Loxodon Lifechanter', () => {
    let s = start({ p1Life: 7, p2Life: 31, p1Hand: ['Repay in Kind'], p1Board: lands(7, 'Swamp') });
    s = cast(s, 'Repay in Kind');
    expect([s.players.p1.life, s.players.p2.life]).toEqual([7, 7]);
    let t = start({ p1Life: 3, p1Hand: ['Loxodon Lifechanter'], p1Board: [...lands(6, 'Plains'), 'Hill Giant'] });
    t = cast(t, 'Loxodon Lifechanter');
    expect(t.players.p1.life).toBe(9);
  });
  it('Atarka’s Command: no life gain this turn only', () => {
    let s = start({ p1Hand: ["Atarka's Command"], p1Board: ['Mountain', 'Forest'], p2Hand: ['Angel of Mercy'], p2Board: lands(5, 'Plains') });
    s = settle(announceAs(s, "Atarka's Command", (a) => a.modes?.join() === '0,1'));
    expect(s.players.p2.life).toBe(17);
    s = mainOf(s, 'p2');
    s = settle(announce(s, 'Angel of Mercy', undefined, 'p2'));
    expect(s.players.p2.life).toBe(20);
  });
  it('playable until your next end step', () => {
    let s = start({ p1Hand: ['Opera Love Song'], p1Board: lands(2, 'Mountain'), p1Library: ['Forest', 'Island', ...lib] });
    s = settle(announceAs(s, 'Opera Love Song', (a) => a.modes?.[0] === 0));
    const offered = (x: GameState): number => getLegalActions(x, 'p1').filter((a) => a.type === 'playLand' && x.players.p1.exile.includes(a.card)).length;
    expect(offered(s)).toBe(2);
    s = mainOf(mainOf(s, 'p2'), 'p1');
    expect(offered(s)).toBe(0);
  });
  it('reinforce X', () => {
    let s = start({ p1Hand: ['Swell of Courage'], p1Board: [...lands(5, 'Plains'), 'Grizzly Bears'] });
    s = settle(go(s, 'p1', getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility' && a.x === 3)!));
    expect(on(s, 'Grizzly Bears').plus1Counters).toBe(3);
  });
  it('modular with sunburst', () => {
    let s = start({ p1Hand: ['Arcbound Wanderer'], p1Board: ['Plains', 'Island', 'Swamp', 'Swamp', 'Swamp', 'Swamp'] });
    s = cast(s, 'Arcbound Wanderer');
    expect(on(s, 'Arcbound Wanderer').plus1Counters).toBe(3);
  });
});
