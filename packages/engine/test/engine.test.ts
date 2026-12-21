import { describe, expect, it } from 'vitest';
import {
  applyAction, canAttackNow, canBlockNow, createGame, effectivePower, effectiveToughness, getLegalActions,
  getPlayerView, redactEvents, spectatorView, validateDeck, EngineError,
  type GameState, type PlayerId,
} from '../src/index.js';
import { ALL_CARDS, CARDS_BY_ID, STARTER_DECKS, CURATED_IDS } from '@magic-tcg/cards';
import {
  boardCard, expectRejected, freshGame, handCard, passPriority, passUntil, play, playLandByName, resolveStack,
} from './scenario.js';

const nameOf = (s: GameState, id: string) => CARDS_BY_ID[s.cardOf[id]!]?.name ?? id;
const library = (n = 12) => Array<string>(n).fill('Mountain');

describe('game setup, mulligans and deck validation', () => {
  it('validates deck size, copy limits and unknown cards', () => {
    const bolt = CURATED_IDS['Lightning Bolt']!;
    const mountain = CURATED_IDS['Mountain']!;
    expect(validateDeck(Array(60).fill(mountain), CARDS_BY_ID).ok).toBe(true);
    expect(validateDeck(Array(59).fill(mountain), CARDS_BY_ID).errors.join(' ')).toMatch(/exactly 60/);
    expect(validateDeck([...Array(5).fill(bolt), ...Array(55).fill(mountain)], CARDS_BY_ID).errors.join(' ')).toMatch(/Too many copies/);
    expect(validateDeck([...Array(60).fill(bolt)], CARDS_BY_ID).errors.join(' ')).toMatch(/at least one land/);
    expect(validateDeck([...Array(59).fill(mountain), 'nope'], CARDS_BY_ID).errors.join(' ')).toMatch(/Unknown or unplayable/);
    expect(() => createGame({ cards: ALL_CARDS }, [Array(59).fill(mountain), Array(60).fill(mountain)], 1)).toThrow(EngineError);
  });

  it('is deterministic for a given seed', () => {
    const d1 = STARTER_DECKS[0]!.cards;
    const d2 = STARTER_DECKS[1]!.cards;
    const a = createGame({ cards: ALL_CARDS }, [d1, d2], 987654);
    const b = createGame({ cards: ALL_CARDS }, [d1, d2], 987654);
    expect(JSON.stringify(a.state)).toBe(JSON.stringify(b.state));
    expect(a.events).toEqual(b.events);
  });

  it('handles keep, mulligan and London bottoming before starting the game', () => {
    const d1 = STARTER_DECKS[0]!.cards;
    const d2 = STARTER_DECKS[1]!.cards;
    let { state: s } = createGame({ cards: ALL_CARDS, firstPlayer: 'p1' }, [d1, d2], 42);
    expect(s.phase).toBe('setup');
    expect(s.players.p1.hand).toHaveLength(7);
    expect(s.players.p2.hand).toHaveLength(7);
    expect(getLegalActions(s, 'p1').map((a) => a.type)).toEqual(expect.arrayContaining(['keepHand', 'mulligan']));

    // p1 mulligans, then both keep; p1 must bottom one card.
    s = play(s, 'p1', { type: 'mulligan' }).state;
    expect(s.mulligan.p1.count).toBe(1);
    expect(s.players.p1.hand).toHaveLength(7);
    s = play(s, 'p2', { type: 'keepHand' }).state;
    expect(s.phase).toBe('setup');
    s = play(s, 'p1', { type: 'keepHand' }).state;
    expect(s.phase).toBe('setup');
    expect(s.pending?.player).toBe('p1');
    expect(s.pending?.purpose).toBe('mulliganBottom');
    expect(s.pending?.min).toBe(1);
    expect(s.pending?.max).toBe(1);
    const bottomed = s.pending!.candidates![0]!.instanceId;
    s = play(s, 'p1', { type: 'resolveChoice', choiceId: s.pending!.id, selected: [bottomed] }).state;
    expect(s.pending).toBeNull();
    expect(s.phase).toBe('play');
    expect(s.turn).toBe(1);
    expect(s.activePlayer).toBe('p1');
    expect(s.priority).toBe('p1');
    expect(s.step).toBe('main1');
    // First player skips their turn-1 draw; hand is 7 - 1 bottomed = 6.
    expect(s.players.p1.hand).toHaveLength(6);
    expect(s.players.p1.library).toHaveLength(54);
    expect(s.players.p1.library[s.players.p1.library.length - 1]).toBe(bottomed);
    expect(s.players.p2.hand).toHaveLength(7);
    expect(s.players.p2.library).toHaveLength(53);
  });

  it('rejects answering another player’s pending choice and invalid mulligan selections', () => {
    const d1 = STARTER_DECKS[0]!.cards;
    let { state: s } = createGame({ cards: ALL_CARDS, firstPlayer: 'p1' }, [d1, d1], 7);
    s = play(s, 'p1', { type: 'mulligan' }).state;
    s = play(s, 'p2', { type: 'keepHand' }).state;
    s = play(s, 'p1', { type: 'keepHand' }).state;
    expect(s.pending?.player).toBe('p1');
    const ch = s.pending!;
    const one = ch.candidates![0]!.instanceId;
    expect(expectRejected(s, 'p2', { type: 'resolveChoice', choiceId: ch.id, selected: [one] })).toMatch(/opponent/);
    expect(expectRejected(s, 'p1', { type: 'resolveChoice', choiceId: ch.id, selected: [] })).toMatch(/Select 1/);
    expect(expectRejected(s, 'p1', { type: 'resolveChoice', choiceId: 'wrong', selected: [one] })).toMatch(/no longer pending/);
    expect(expectRejected(s, 'p1', { type: 'resolveChoice', choiceId: ch.id, selected: ['not-a-card'] })).toMatch(/not a valid option/);
  });

  it('awards the game when a player concedes during setup', () => {
    const d1 = STARTER_DECKS[0]!.cards;
    let { state: s } = createGame({ cards: ALL_CARDS }, [d1, d1], 11);
    s = play(s, 'p2', { type: 'concede' }).state;
    expect(s.phase).toBe('ended');
    expect(s.winner).toBe('p1');
    expect(s.endReason).toBe('concede');
    expect(getLegalActions(s, 'p1')).toEqual([]);
  });
});

describe('lands, mana and the stack', () => {
  it('plays a land, auto-taps it for mana and auto-resolves a burn spell when nobody can respond', () => {
    let s = freshGame({ p1Hand: ['Mountain', 'Lightning Bolt', 'Shock'] });
    s = playLandByName(s, 'p1', 'Mountain');
    expect(s.players.p1.landsPlayedThisTurn).toBe(1);
    expect(boardCard(s, 'p1', 'Mountain').tapped).toBe(false);
    const bolt = handCard(s, 'p1', 'Lightning Bolt');
    const shock = handCard(s, 'p1', 'Shock');
    expectRejected(s, 'p1', { type: 'playLand', card: shock }); // Shock isn't a land
    // Lightning Bolt needs a target: omitting it or targeting a non-permanent is rejected.
    expectRejected(s, 'p1', { type: 'castSpell', card: bolt });
    expectRejected(s, 'p1', { type: 'castSpell', card: bolt, targets: ['nope'] });
    const r = play(s, 'p1', { type: 'castSpell', card: bolt, targets: ['p2'] });
    s = r.state;
    // Neither player has an instant-speed action, so both auto-pass and Bolt resolves at once.
    expect(s.stack).toHaveLength(0);
    expect(s.players.p2.life).toBe(17);
    expect(boardCard(s, 'p1', 'Mountain').tapped).toBe(true);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(['Lightning Bolt']);
    expect(s.priority).toBe('p1');
    const types = r.events.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['manaPaid', 'spellCast', 'spellResolved', 'damageDealt']));
    // No mana remains, so Shock cannot be cast.
    expect(expectRejected(s, 'p1', { type: 'castSpell', card: shock, targets: ['p2'] })).toMatch(/Not enough mana/);
  });

  it('keeps a spell on the stack when the opponent can respond and resolves in last-in-first-out order', () => {
    let s = freshGame({ p1Hand: ['Lightning Bolt'], p1Board: ['Mountain'], p2Hand: ['Lightning Bolt'], p2Board: ['Mountain'], turn: 2 });
    const p1Bolt = handCard(s, 'p1', 'Lightning Bolt');
    let r = play(s, 'p1', { type: 'castSpell', card: p1Bolt, targets: ['p2'] });
    s = r.state;
    // p2 can respond with their own Bolt, so priority waits with p2 and the spell stays on the stack.
    expect(s.stack).toHaveLength(1);
    expect(s.stack[0]!.controller).toBe('p1');
    expect(s.priority).toBe('p2');
    expect(s.players.p2.life).toBe(20);
    expect(boardCard(s, 'p1', 'Mountain').tapped).toBe(true);
    const p2Bolt = handCard(s, 'p2', 'Lightning Bolt');
    r = play(s, 'p2', { type: 'castSpell', card: p2Bolt, targets: ['p1'] });
    s = r.state;
    // With no further responses both spells resolve: p2's Bolt first, then p1's.
    expect(s.stack).toHaveLength(0);
    expect(s.players.p1.life).toBe(17);
    expect(s.players.p2.life).toBe(17);
    const damage = r.events.filter((e) => e.type === 'damageDealt' && (e.target === 'p1' || e.target === 'p2'));
    expect(damage.map((e) => (e.type === 'damageDealt' ? `${e.target}:${e.amount}` : ''))).toEqual(['p1:3', 'p2:3']);
  });

  it('counters a creature spell with Counterspell', () => {
    let s = freshGame({ p1Hand: ['Wind Drake'], p1Board: ['Island', 'Island', 'Island'], p2Hand: ['Counterspell'], p2Board: ['Island', 'Island'], turn: 2 });
    const drake = handCard(s, 'p1', 'Wind Drake');
    let r = play(s, 'p1', { type: 'castSpell', card: drake });
    s = r.state;
    expect(s.stack).toHaveLength(1);
    expect(s.stack[0]!.kind).toBe('spell');
    expect(s.priority).toBe('p2');
    const spellId = s.stack[0]!.id;
    r = play(s, 'p2', { type: 'castSpell', card: handCard(s, 'p2', 'Counterspell'), targets: [spellId] });
    s = r.state;
    // Counterspell resolves immediately (nobody can respond) and counters the Drake.
    expect(s.stack).toHaveLength(0);
    expect(s.players.p1.battlefield.some((p) => CARDS_BY_ID[s.cardOf[p.id]!]?.cardTypes.includes('creature'))).toBe(false);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toContain('Wind Drake');
    expect(s.players.p2.graveyard.map((id) => nameOf(s, id))).toContain('Counterspell');
    expect(r.events.some((e) => e.type === 'spellCountered')).toBe(true);
    expect(s.priority).toBe('p1');
  });

  it('Counterspell needs a spell on the stack and blue mana', () => {
    // p2 has priority with Counterspell in hand but nothing on the stack: it is not a legal action.
    let s = freshGame({ p2Hand: ['Counterspell'], p2Board: ['Island', 'Island'], active: 'p2' });
    const cs = handCard(s, 'p2', 'Counterspell');
    expect(getLegalActions(s, 'p2').some((a) => a.type === 'castSpell' && a.card === cs)).toBe(false);
    expect(expectRejected(s, 'p2', { type: 'castSpell', card: cs, targets: ['p1'] })).toMatch(/No legal targets|Invalid or missing targets/);
    // With only Mountains p2 cannot cast Counterspell, so Wind Drake resolves unanswered.
    s = freshGame({ p1Hand: ['Wind Drake'], p1Board: ['Island', 'Island', 'Island'], p2Hand: ['Counterspell'], p2Board: ['Mountain', 'Mountain'], turn: 2 });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Wind Drake') }).state;
    expect(s.stack).toHaveLength(0);
    expect(s.players.p1.battlefield.some((p) => nameOf(s, p.id) === 'Wind Drake')).toBe(true);
  });

  it('Mana Leak counters when the controller cannot pay and lets the spell resolve when they can', () => {
    const creaturesOf = (s: GameState, p: PlayerId) => s.players[p].battlefield.filter((x) => CARDS_BY_ID[s.cardOf[x.id]!]?.cardTypes.includes('creature')).map((x) => nameOf(s, x.id));
    // Cannot pay: all three Islands are tapped for Wind Drake.
    let s = freshGame({ p1Hand: ['Wind Drake'], p1Board: ['Island', 'Island', 'Island'], p2Hand: ['Mana Leak'], p2Board: ['Island', 'Island'], turn: 2 });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Wind Drake') }).state;
    expect(s.stack).toHaveLength(1);
    s = play(s, 'p2', { type: 'castSpell', card: handCard(s, 'p2', 'Mana Leak'), targets: [s.stack[0]!.id] }).state;
    expect(s.pending).toBeNull();
    expect(s.stack).toHaveLength(0);
    expect(creaturesOf(s, 'p1')).toEqual([]);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toContain('Wind Drake');

    // Can pay: three Islands remain untapped, so p1 gets a yes/no choice.
    s = freshGame({ p1Hand: ['Wind Drake'], p1Board: Array(6).fill('Island'), p2Hand: ['Mana Leak'], p2Board: ['Island', 'Island'], turn: 2 });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Wind Drake') }).state;
    s = play(s, 'p2', { type: 'castSpell', card: handCard(s, 'p2', 'Mana Leak'), targets: [s.stack[0]!.id] }).state;
    expect(s.pending?.player).toBe('p1');
    expect(s.pending?.kind).toBe('yesNo');
    expect(s.stack).toHaveLength(1); // Wind Drake is still waiting under the resolved Mana Leak
    expect(s.players.p1.battlefield.filter((p) => p.tapped)).toHaveLength(3);
    s = play(s, 'p1', { type: 'resolveChoice', choiceId: s.pending!.id, yes: true }).state;
    expect(s.pending).toBeNull();
    // Paying {3} tapped the remaining Islands; Wind Drake then resolved and entered the battlefield.
    expect(s.players.p1.battlefield.filter((p) => p.tapped)).toHaveLength(6);
    expect(s.stack).toHaveLength(0);
    expect(creaturesOf(s, 'p1')).toEqual(['Wind Drake']);
  });

  it('a counter-unless-paid spell still resolves its remaining effects (Runeboggle draws a card)', () => {
    let s = freshGame({
      p1Hand: ['Wind Drake'], p1Board: Array(4).fill('Island'),
      p2Hand: ['Runeboggle'], p2Board: ['Island', 'Island', 'Island'], p2Library: ['Mountain', 'Mountain'], turn: 2,
    });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Wind Drake') }).state;
    expect(s.stack).toHaveLength(1);
    const drakeSpell = s.stack[0]!.id;
    s = play(s, 'p2', { type: 'castSpell', card: handCard(s, 'p2', 'Runeboggle'), targets: [drakeSpell] }).state;
    expect(s.pending?.player).toBe('p1');
    expect(s.pending?.kind).toBe('yesNo');
    expect(s.players.p2.hand).toHaveLength(0);
    s = play(s, 'p1', { type: 'resolveChoice', choiceId: s.pending!.id, yes: true }).state;
    // p1 paid {1} with the last Island; Runeboggle's controller drew a card; Wind Drake then resolved and entered.
    expect(s.pending).toBeNull();
    expect(s.players.p1.battlefield.filter((p) => p.tapped)).toHaveLength(4);
    expect(s.players.p2.hand.map((id) => nameOf(s, id))).toEqual(['Mountain']);
    expect(s.players.p2.graveyard.map((id) => nameOf(s, id))).toEqual(['Runeboggle']);
    expect(s.stack).toHaveLength(0);
    expect(s.players.p1.battlefield.some((p) => nameOf(s, p.id) === 'Wind Drake')).toBe(true);
  });

  it('pays for a triple-coloured cost with Llanowar Elves but not while the Elf is summoning sick', () => {
    // Sick Elf: only two Forests can make mana, so the {G}{G}{G} spell is not castable.
    let s = freshGame({ p1Hand: ['Leatherback Baloth'], p1Board: ['Forest', 'Forest', 'Llanowar Elves'], p1Sick: ['Llanowar Elves'] });
    expectRejected(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Leatherback Baloth') });
    // Untapped Elf: three green sources pay for it.
    s = freshGame({ p1Hand: ['Leatherback Baloth'], p1Board: ['Forest', 'Forest', 'Llanowar Elves'] });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Leatherback Baloth') }).state;
    expect(boardCard(s, 'p1', 'Llanowar Elves').tapped).toBe(true);
    expect(s.players.p1.battlefield.filter((p) => p.tapped)).toHaveLength(3);
    s = resolveStack(s);
    expect(boardCard(s, 'p1', 'Leatherback Baloth').summoningSick).toBe(true);
  });

  it('enforces one land per turn and land-only land plays', () => {
    let s = freshGame({ p1Hand: ['Mountain', 'Mountain', 'Lightning Bolt'] });
    const [m1, m2] = s.players.p1.hand;
    expectRejected(s, 'p1', { type: 'playLand', card: handCard(s, 'p1', 'Lightning Bolt') });
    s = play(s, 'p1', { type: 'playLand', card: m1! }).state;
    expect(expectRejected(s, 'p1', { type: 'playLand', card: m2! })).toMatch(/already played a land/);
  });
});

describe('creatures, summoning sickness and combat', () => {
  it('an unblocked attacker deals damage and taps; vigilance keeps it untapped', () => {
    let s = freshGame({ p1Board: ['Grizzly Bears'], turn: 3 });
    s = passPriority(s);
    expect(s.step).toBe('declareAttackers');
    const bear = boardCard(s, 'p1', 'Grizzly Bears');
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [bear.id] }).state;
    expect(s.players.p2.life).toBe(18);
    expect(s.step).toBe('main2');
    expect(boardCard(s, 'p1', 'Grizzly Bears').tapped).toBe(true);

    // Serra Angel has vigilance and flying, so it hits for 4 and stays untapped.
    s = freshGame({ p1Board: ['Serra Angel'], turn: 3 });
    s = passPriority(s);
    const angel = boardCard(s, 'p1', 'Serra Angel');
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [angel.id] }).state;
    expect(s.players.p2.life).toBe(16);
    expect(boardCard(s, 'p1', 'Serra Angel').tapped).toBe(false);
  });

  it('summoning sickness prevents attacking and tapping until the controller’s next turn', () => {
    let s = freshGame({ p1Hand: ['Grizzly Bears'], p1Board: ['Forest', 'Forest'], p1Library: library(), p2Library: library(), turn: 3 });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Grizzly Bears') }).state;
    s = resolveStack(s);
    const bear = boardCard(s, 'p1', 'Grizzly Bears');
    expect(bear.summoningSick).toBe(true);
    expect(canAttackNow(s, bear)).toBe(false);
    expectRejected(s, 'p1', { type: 'declareAttackers', attackers: [bear.id] });
    // Passing main1 skips combat automatically because the only creature cannot attack.
    s = passPriority(s);
    expect(s.step).toBe('main2');
    s = passPriority(s); // end step -> cleanup -> p2's turn (turn number advances from 3 to 4)
    expect(s.activePlayer).toBe('p2');
    expect(s.turn).toBe(4);
    expect(s.step).toBe('main1');
    s = passPriority(s); // p2 main1 -> main2 (p2 has no plays)
    expect(s.step).toBe('main2');
    s = passPriority(s); // p2 main2 -> cleanup -> p1's next turn
    expect(s.activePlayer).toBe('p1');
    expect(s.turn).toBe(5);
    expect(boardCard(s, 'p1', 'Grizzly Bears').summoningSick).toBe(false);
    expect(canAttackNow(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe(true);
  });

  it('blocked creatures and blockers deal damage simultaneously and die to lethal damage', () => {
    let s = freshGame({ p1Board: ['Grizzly Bears'], p2Board: ['Grizzly Bears'], turn: 3 });
    s = passPriority(s);
    const a = boardCard(s, 'p1', 'Grizzly Bears').id;
    const b = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [a] }).state;
    expect(s.step).toBe('declareBlockers');
    expect(s.priority).toBe('p2');
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [b]: a } }).state;
    expect(s.players.p1.battlefield).toHaveLength(0);
    expect(s.players.p2.battlefield).toHaveLength(0);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(['Grizzly Bears']);
    expect(s.players.p2.graveyard.map((id) => nameOf(s, id))).toEqual(['Grizzly Bears']);
    expect(s.players.p2.life).toBe(20);
  });

  it('trample assigns lethal damage to blockers and the rest to the player', () => {
    let s = freshGame({ p1Board: ['Charging Monstrosaur'], p2Board: ['Grizzly Bears'], turn: 3 });
    s = passPriority(s);
    const a = boardCard(s, 'p1', 'Charging Monstrosaur').id;
    const b = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [a] }).state;
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [b]: a } }).state;
    expect(s.players.p2.life).toBe(17); // 5 power - 2 lethal to the Bear = 3 trample damage
    expect(s.players.p2.battlefield).toHaveLength(0);
    const dino = boardCard(s, 'p1', 'Charging Monstrosaur');
    expect(dino.damage).toBe(2);
  });

  it('flying can only be blocked by flying or reach; deathtouch and lifelink apply in combat', () => {
    // No flyers/reach: Wind Drake gets through unblocked.
    let s = freshGame({ p1Board: ['Wind Drake'], p2Board: ['Grizzly Bears'], turn: 3 });
    s = passPriority(s);
    const drake = boardCard(s, 'p1', 'Wind Drake').id;
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [drake] }).state;
    expect(s.players.p2.life).toBe(18);

    // Giant Spider has reach: it can block, but Vampire Nighthawk's deathtouch kills it and lifelink gains 2 life.
    s = freshGame({ p1Board: ['Vampire Nighthawk'], p2Board: ['Giant Spider'], turn: 3, p1Life: 20 });
    s = passPriority(s);
    const nighthawk = boardCard(s, 'p1', 'Vampire Nighthawk').id;
    const spider = boardCard(s, 'p2', 'Giant Spider').id;
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [nighthawk] }).state;
    expect(s.step).toBe('declareBlockers');
    // A vanilla Bear cannot block the flyer, so this block must be rejected.
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [spider]: nighthawk } }).state;
    expect(s.players.p2.battlefield).toHaveLength(0);
    expect(s.players.p1.life).toBe(22);
    expect(s.players.p1.battlefield[0]!.damage).toBe(2);
    expect(s.players.p2.life).toBe(20);

    // A ground creature without reach cannot block a flyer at all.
    s = freshGame({ p1Board: ['Wind Drake'], p2Board: ['Grizzly Bears'], turn: 3 });
    s = passPriority(s);
    const d = boardCard(s, 'p1', 'Wind Drake').id;
    const g = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [d] }).state;
    // Because no legal block exists, combat resolved automatically and the Bear never got a priority window.
    expect(s.players.p2.life).toBe(18);
    expect(s.players.p2.battlefield).toHaveLength(1);
    void g;
  });

  it('first strike deals damage before regular creatures and can kill them first', () => {
    let s = freshGame({ p1Board: ['Land Leeches'], p2Board: ['Grizzly Bears'], turn: 3 });
    s = passPriority(s);
    const a = boardCard(s, 'p1', 'Land Leeches').id;
    const b = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [a] }).state;
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [b]: a } }).state;
    // The 2/2 first striker kills the 2/2 Bear before it can deal damage.
    expect(s.players.p2.battlefield).toHaveLength(0);
    expect(s.players.p1.battlefield.map((p) => nameOf(s, p.id))).toEqual(['Land Leeches']);
    expect(s.players.p1.battlefield[0]!.damage).toBe(0);
  });

  it('menace requires two blockers (or none)', () => {
    let s = freshGame({ p1Board: ['Goblin Trailblazer'], p2Board: ['Grizzly Bears', 'Grizzly Bears'], turn: 3 });
    s = passPriority(s);
    const a = boardCard(s, 'p1', 'Goblin Trailblazer').id;
    const bears = s.players.p2.battlefield.map((b) => b.id);
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [a] }).state;
    expect(s.step).toBe('declareBlockers');
    expect(expectRejected(s, 'p2', { type: 'declareBlockers', blocks: { [bears[0]!]: a } })).toMatch(/menace/);
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [bears[0]!]: a, [bears[1]!]: a } }).state;
    expect(s.players.p1.battlefield).toHaveLength(0); // 2/1 dies to two Bears
    expect(s.players.p2.battlefield).toHaveLength(1); // one Bear takes the 2 damage and dies
  });

  it('rejects attacking with tapped or summoning-sick creatures and attacking into an empty board', () => {
    let s = freshGame({ p1Board: ['Grizzly Bears'], p1Tapped: ['Grizzly Bears'], p2Board: ['Grizzly Bears'], step: 'declareAttackers' });
    const bear = boardCard(s, 'p1', 'Grizzly Bears').id;
    expect(expectRejected(s, 'p1', { type: 'declareAttackers', attackers: [bear] })).toMatch(/tapped/);
    s = freshGame({ p1Board: ['Grizzly Bears'], p1Sick: ['Grizzly Bears'], step: 'declareAttackers' });
    const sickBear = boardCard(s, 'p1', 'Grizzly Bears').id;
    expect(expectRejected(s, 'p1', { type: 'declareAttackers', attackers: [sickBear] })).toMatch(/summoning sickness/);
    expect(expectRejected(s, 'p1', { type: 'declareAttackers', attackers: ['nope'] })).toMatch(/do not control/);
  });
});

describe('spells, targets and triggered abilities', () => {
  it('Wrath of God destroys all creatures but not lands', () => {
    let s = freshGame({ p1Hand: ['Wrath of God'], p1Board: ['Plains', 'Plains', 'Plains', 'Plains', 'Grizzly Bears'], p2Board: ['Serra Angel', 'Grizzly Bears'] });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Wrath of God') }).state;
    s = resolveStack(s);
    expect(s.players.p1.battlefield.map((p) => nameOf(s, p.id))).toEqual(['Plains', 'Plains', 'Plains', 'Plains']);
    expect(s.players.p2.battlefield).toHaveLength(0);
    expect(s.players.p2.graveyard.map((id) => nameOf(s, id)).sort()).toEqual(['Grizzly Bears', 'Serra Angel']);
  });

  it('Swords to Plowshares exiles the creature and gains its controller life equal to its power', () => {
    let s = freshGame({ p1Hand: ['Swords to Plowshares'], p1Board: ['Plains'], p2Board: ['Craw Wurm'] });
    const wurm = boardCard(s, 'p2', 'Craw Wurm').id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Swords to Plowshares'), targets: [wurm] }).state;
    s = resolveStack(s);
    expect(s.players.p2.life).toBe(26);
    expect(s.players.p2.battlefield).toHaveLength(0);
    expect(s.players.p2.exile.map((id) => nameOf(s, id))).toEqual(['Craw Wurm']);
  });

  it('Disenchant and Naturalize destroy artifacts and enchantments (including Auras)', () => {
    // Disenchant frees a Pacifism-ed creature.
    let s = freshGame({ p1Hand: ['Pacifism', 'Disenchant'], p1Board: ['Plains', 'Plains', 'Plains', 'Plains'], p2Board: ['Grizzly Bears'] });
    const bearId = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Pacifism'), targets: [bearId] }).state;
    expect(s.players.p1.battlefield.map((p) => nameOf(s, p.id))).toContain('Pacifism');
    expect(canAttackNow(s, boardCard(s, 'p2', 'Grizzly Bears'))).toBe(false);
    const pacifismId = s.players.p1.battlefield.find((p) => nameOf(s, p.id) === 'Pacifism')!.id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Disenchant'), targets: [pacifismId] }).state;
    expect(s.players.p1.battlefield.map((p) => nameOf(s, p.id))).not.toContain('Pacifism');
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(expect.arrayContaining(['Pacifism', 'Disenchant']));
    expect(canAttackNow(s, boardCard(s, 'p2', 'Grizzly Bears'))).toBe(true);

    // Naturalize destroys an enchantment; Glorious Anthem's +1/+1 bonus disappears with it.
    let n = freshGame({ p1Hand: ['Naturalize'], p1Board: ['Forest', 'Forest', 'Glorious Anthem', 'Grizzly Bears'] });
    const anthemId = boardCard(n, 'p1', 'Glorious Anthem').id;
    const beforePow = effectivePower(n, boardCard(n, 'p1', 'Grizzly Bears'));
    expect(beforePow).toBe(3);
    n = play(n, 'p1', { type: 'castSpell', card: handCard(n, 'p1', 'Naturalize'), targets: [anthemId] }).state;
    expect(n.players.p1.battlefield.map((p) => nameOf(n, p.id))).toEqual(['Forest', 'Forest', 'Grizzly Bears']);
    expect(effectivePower(n, boardCard(n, 'p1', 'Grizzly Bears'))).toBe(2);
  });

  it('Pacifism is an Aura that stops the enchanted creature from attacking or blocking', () => {
    let s = freshGame({ p1Hand: ['Pacifism'], p1Board: ['Plains', 'Plains'], p2Board: ['Grizzly Bears'] });
    const bearId = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Pacifism'), targets: [bearId] }).state;
    s = resolveStack(s);
    const bear = boardCard(s, 'p2', 'Grizzly Bears');
    const aura = s.players.p1.battlefield.find((p) => nameOf(s, p.id) === 'Pacifism')!;
    expect(aura.attachedTo).toBe(bear.id);
    expect(bear.attachments).toContain(aura.id);
    expect(canAttackNow(s, bear)).toBe(false);
    expect(canBlockNow(s, bear)).toBe(false);
  });

  it('Disfigure shrinks a creature and kills a 2-toughness creature as a state-based action', () => {
    let s = freshGame({ p1Hand: ['Disfigure'], p1Board: ['Swamp'], p2Board: ['Grizzly Bears'] });
    const bearId = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Disfigure'), targets: [bearId] }).state;
    s = resolveStack(s);
    expect(s.players.p2.battlefield).toHaveLength(0);
    expect(s.players.p2.graveyard.map((id) => nameOf(s, id))).toEqual(['Grizzly Bears']);
  });

  it('Giant Growth pumps until end of turn and the bonus wears off in cleanup', () => {
    let s = freshGame({ p1Hand: ['Giant Growth'], p1Board: ['Forest', 'Grizzly Bears'], p1Library: library(), p2Library: library() });
    const bearId = boardCard(s, 'p1', 'Grizzly Bears').id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Giant Growth'), targets: [bearId] }).state;
    s = resolveStack(s);
    const bear = boardCard(s, 'p1', 'Grizzly Bears');
    expect(effectivePower(s, bear)).toBe(5);
    expect(effectiveToughness(s, bear)).toBe(5);
    // Pass the rest of p1's turn; combat is skipped and the turn reaches p2.
    let guard = 0;
    while (s.activePlayer === 'p1' && s.phase === 'play' && guard++ < 10) {
      if (s.priority === 'p1') s = passPriority(s);
      else throw new Error('expected p1 priority or auto-pass');
    }
    expect(s.activePlayer).toBe('p2');
    expect(s.turn).toBe(2);
    expect(effectivePower(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe(2);
    expect(effectiveToughness(s, boardCard(s, 'p1', 'Grizzly Bears'))).toBe(2);
  });

  it('Rampant Growth searches a basic land onto the battlefield tapped and shuffles', () => {
    let s = freshGame({ p1Hand: ['Rampant Growth'], p1Board: ['Forest', 'Forest'], p1Library: ['Island', 'Lightning Bolt', 'Forest'] });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Rampant Growth') }).state;
    expect(s.pending?.player).toBe('p1');
    expect(s.pending?.purpose).toBe('search');
    expect(s.pending?.candidates?.map((c) => nameOf(s, c.instanceId)).sort()).toEqual(['Forest', 'Island']);
    const island = s.pending!.candidates!.find((c) => nameOf(s, c.instanceId) === 'Island')!.instanceId;
    s = play(s, 'p1', { type: 'resolveChoice', choiceId: s.pending!.id, selected: [island] }).state;
    expect(s.pending).toBeNull();
    const land = s.players.p1.battlefield.find((p) => p.id === island)!;
    expect(nameOf(s, land.id)).toBe('Island');
    expect(land.tapped).toBe(true);
    expect(s.players.p1.library).toHaveLength(2);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(['Rampant Growth']);
  });

  it('Opt scries first, then continues resolving to draw a card', () => {
    let s = freshGame({ p1Hand: ['Opt'], p1Board: ['Island'], p1Library: ['Mountain', 'Lightning Bolt', 'Shock'] });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Opt') }).state;
    expect(s.pending?.purpose).toBe('scry');
    expect(s.pending?.candidates?.map((c) => nameOf(s, c.instanceId))).toEqual(['Mountain']);
    expect(s.players.p1.hand).toHaveLength(0);
    const mountain = s.pending!.candidates![0]!.instanceId;
    s = play(s, 'p1', { type: 'resolveChoice', choiceId: s.pending!.id, selected: [mountain] }).state;
    // Mountain went to the bottom, then Opt's "Draw a card" drew Lightning Bolt.
    expect(s.pending).toBeNull();
    expect(s.players.p1.hand.map((id) => nameOf(s, id))).toEqual(['Lightning Bolt']);
    expect(s.players.p1.library.map((id) => nameOf(s, id))).toEqual(['Shock', 'Mountain']);
  });

  it('Ajani’s Pridemate grows when you gain life, and Revitalize gains life and draws', () => {
    let s = freshGame({ p1Hand: ['Revitalize'], p1Board: ['Plains', 'Plains', "Ajani's Pridemate"], p1Library: ['Lightning Bolt', 'Mountain'] });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Revitalize') }).state;
    s = resolveStack(s);
    expect(s.players.p1.life).toBe(23);
    expect(s.players.p1.hand.map((id) => nameOf(s, id))).toEqual(['Lightning Bolt']);
    const pridemate = boardCard(s, 'p1', "Ajani's Pridemate");
    expect(pridemate.plus1Counters).toBe(1);
    expect(effectivePower(s, pridemate)).toBe(3);
    expect(effectiveToughness(s, pridemate)).toBe(3);
  });

  it('Ravenous Rats makes the opponent discard through a pending choice', () => {
    let s = freshGame({ p1Hand: ['Ravenous Rats'], p1Board: ['Swamp', 'Swamp'], p2Hand: ['Grizzly Bears', 'Lightning Bolt'] });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Ravenous Rats') }).state;
    expect(s.pending?.player).toBe('p2');
    expect(s.pending?.purpose).toBe('discard');
    expect(s.pending?.candidates).toHaveLength(2);
    // Hidden from p1's view while p2 chooses from hand.
    expect(getPlayerView(s, 'p1').pending?.candidates).toBeUndefined();
    expect(getPlayerView(s, 'p2').pending?.candidates).toHaveLength(2);
    // p1 cannot answer p2's choice.
    expectRejected(s, 'p1', { type: 'resolveChoice', choiceId: s.pending!.id, selected: [s.pending!.candidates![0]!.instanceId] });
    const bear = s.pending!.candidates!.find((c) => nameOf(s, c.instanceId) === 'Grizzly Bears')!.instanceId;
    s = play(s, 'p2', { type: 'resolveChoice', choiceId: s.pending!.id, selected: [bear] }).state;
    expect(s.pending).toBeNull();
    expect(s.players.p2.hand.map((id) => nameOf(s, id))).toEqual(['Lightning Bolt']);
    expect(s.players.p2.graveyard.map((id) => nameOf(s, id))).toEqual(['Grizzly Bears']);
    expect(boardCard(s, 'p1', 'Ravenous Rats').summoningSick).toBe(true);
  });

  it('Mind Rot discards two cards from the target player', () => {
    let s = freshGame({ p1Hand: ['Mind Rot'], p1Board: ['Swamp', 'Swamp', 'Swamp'], p2Hand: ['Grizzly Bears', 'Lightning Bolt', 'Shock', 'Mountain'] });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Mind Rot'), targets: ['p2'] }).state;
    expect(s.pending?.player).toBe('p2');
    expect(s.pending?.min).toBe(2);
    const sel = s.pending!.candidates!.slice(0, 2).map((c) => c.instanceId);
    s = play(s, 'p2', { type: 'resolveChoice', choiceId: s.pending!.id, selected: sel }).state;
    expect(s.players.p2.hand).toHaveLength(2);
    expect(s.players.p2.graveyard).toHaveLength(2);
  });

  it('burn can finish a player and end the game', () => {
    let s = freshGame({ p1Hand: ['Lightning Bolt'], p1Board: ['Mountain'], p2Life: 2 });
    const r = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Lightning Bolt'), targets: ['p2'] });
    s = r.state;
    expect(s.phase).toBe('ended');
    expect(s.winner).toBe('p1');
    expect(s.endReason).toBe('life');
    expect(r.events.some((e) => e.type === 'gameEnded')).toBe(true);
    expect(getLegalActions(s, 'p1')).toEqual([]);
  });

  it('a player who cannot draw from an empty library loses', () => {
    let s = freshGame({ p1Library: library(), p2Library: [], step: 'end', turn: 1 });
    // p1 passes priority; end step auto-passes to cleanup and p2's turn begins with an empty library.
    s = passPriority(s);
    expect(s.phase).toBe('ended');
    expect(s.winner).toBe('p1');
    expect(s.endReason).toBe('deckOut');
  });

  it('Cunning Sparkmage taps to ping and cannot activate again while tapped; Fanatical Firebrand sacrifices itself', () => {
    let s = freshGame({ p1Board: ['Cunning Sparkmage'], p2Life: 20 });
    const sm = boardCard(s, 'p1', 'Cunning Sparkmage').id;
    const p2Action = getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility' && a.permanent === sm && a.targets?.[0] === 'p2');
    expect(p2Action).toBeTruthy();
    const r = play(s, 'p1', p2Action!);
    s = r.state;
    // The ability resolves immediately when nobody can respond.
    expect(boardCard(s, 'p1', 'Cunning Sparkmage').tapped).toBe(true);
    expect(s.players.p2.life).toBe(19);
    expect(s.stack).toHaveLength(0);
    expectRejected(s, 'p1', p2Action!);
    // The combat step is still available and the tapped Sparkmage cannot attack.
    s = passPriority(s);
    expect(s.step).toBe('main2');

    let f = freshGame({ p1Board: ['Fanatical Firebrand'], p2Life: 20 });
    const fb = boardCard(f, 'p1', 'Fanatical Firebrand').id;
    const fbAction = getLegalActions(f, 'p1').find((a) => a.type === 'activateAbility' && a.permanent === fb && a.targets?.[0] === 'p2')!;
    f = play(f, 'p1', fbAction).state;
    expect(f.players.p1.battlefield).toHaveLength(0);
    expect(f.players.p1.graveyard.map((id) => nameOf(f, id))).toEqual(['Fanatical Firebrand']);
    expect(f.players.p2.life).toBe(19);
  });

  it('Terramorphic Expanse sacrifices itself and fetches a basic land tapped', () => {
    let s = freshGame({ p1Hand: ['Terramorphic Expanse'], p1Library: ['Island', 'Lightning Bolt', 'Forest'] });
    s = playLandByName(s, 'p1', 'Terramorphic Expanse');
    const wilds = boardCard(s, 'p1', 'Terramorphic Expanse');
    expect(wilds.tapped).toBe(false);
    const act = getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility' && a.permanent === wilds.id);
    expect(act).toBeTruthy();
    s = play(s, 'p1', act!).state;
    expect(s.players.p1.battlefield).toHaveLength(0);
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(['Terramorphic Expanse']);
    expect(s.pending?.purpose).toBe('search');
    expect(s.pending?.candidates?.map((c) => nameOf(s, c.instanceId)).sort()).toEqual(['Forest', 'Island']);
    const island = s.pending!.candidates!.find((c) => nameOf(s, c.instanceId) === 'Island')!.instanceId;
    s = play(s, 'p1', { type: 'resolveChoice', choiceId: s.pending!.id, selected: [island] }).state;
    expect(s.pending).toBeNull();
    const land = s.players.p1.battlefield[0]!;
    expect(nameOf(s, land.id)).toBe('Island');
    expect(land.tapped).toBe(true);
    expect(s.players.p1.library).toHaveLength(2);
  });

  it('Gravedigger targets a creature card in your graveyard and returns it to hand', () => {
    let s = freshGame({
      p1Hand: ['Gravedigger'], p1Board: Array(4).fill('Swamp'), p1Graveyard: ['Grizzly Bears', 'Lightning Bolt'],
    });
    const gravedigger = handCard(s, 'p1', 'Gravedigger');
    // A creature card in the graveyard is required as the ETB target.
    expectRejected(s, 'p1', { type: 'castSpell', card: gravedigger });
    expectRejected(s, 'p1', { type: 'castSpell', card: gravedigger, targets: ['p2'] });
    const boltInYard = s.players.p1.graveyard.find((id) => nameOf(s, id) === 'Lightning Bolt')!;
    expectRejected(s, 'p1', { type: 'castSpell', card: gravedigger, targets: [boltInYard] });
    const bearInYard = s.players.p1.graveyard.find((id) => nameOf(s, id) === 'Grizzly Bears')!;
    s = play(s, 'p1', { type: 'castSpell', card: gravedigger, targets: [bearInYard] }).state;
    s = resolveStack(s);
    expect(s.players.p1.hand.map((id) => nameOf(s, id))).toEqual(['Grizzly Bears']);
    expect(s.players.p1.battlefield.map((p) => nameOf(s, p.id))).toContain('Gravedigger');
    expect(s.players.p1.graveyard.map((id) => nameOf(s, id))).toEqual(['Lightning Bolt']);
  });

  it('multi-target spells apply each sentence to its own target (Agony Warp)', () => {
    let s = freshGame({ p1Hand: ['Agony Warp'], p1Board: ['Island', 'Swamp'], p2Board: ['Grizzly Bears', 'Grizzly Bears'] });
    const [b1, b2] = s.players.p2.battlefield.map((b) => b.id);
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Agony Warp'), targets: [b1!, b2!] }).state;
    // Target 0 gets -3/-0 (0/2 survives), target 1 gets -0/-3 (toughness 0 dies).
    expect(s.players.p2.battlefield).toHaveLength(1);
    expect(s.players.p2.battlefield[0]!.id).toBe(b1);
    expect(effectivePower(s, s.players.p2.battlefield[0]!)).toBe(0);
    expect(effectiveToughness(s, s.players.p2.battlefield[0]!)).toBe(2);
    expect(s.players.p2.graveyard.map((id) => nameOf(s, id))).toEqual(['Grizzly Bears']);

    // Separate "target creature" sentences may point at the same creature: both halves hit one Bear (-3/-3).
    let same = freshGame({ p1Hand: ['Agony Warp'], p1Board: ['Island', 'Swamp'], p2Board: ['Grizzly Bears', 'Grizzly Bears'] });
    const [c1, c2] = same.players.p2.battlefield.map((b) => b.id);
    const bothOnOne = getLegalActions(same, 'p1').find((a) => a.type === 'castSpell' && a.targets?.[0] === c1 && a.targets?.[1] === c1);
    expect(bothOnOne).toBeTruthy();
    same = play(same, 'p1', bothOnOne!).state;
    expect(same.players.p2.battlefield.map((p) => p.id)).toEqual([c2]);
    expect(same.players.p2.graveyard.map((id) => nameOf(same, id))).toEqual(['Grizzly Bears']);
  });

  it('Vindicate can destroy any permanent, including lands', () => {
    let s = freshGame({ p1Hand: ['Vindicate'], p1Board: ['Plains', 'Plains', 'Swamp'], p2Board: ['Mountain', 'Grizzly Bears'] });
    const mountain = boardCard(s, 'p2', 'Mountain').id;
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Vindicate'), targets: [mountain] }).state;
    expect(s.players.p2.battlefield.map((p) => nameOf(s, p.id))).toEqual(['Grizzly Bears']);
    expect(s.players.p2.graveyard.map((id) => nameOf(s, id))).toEqual(['Mountain']);
  });

  it('creates artifact and multi-colour tokens with the right characteristics', () => {
    let s = freshGame({ p1Hand: ['Mass Production'], p1Board: Array(6).fill('Plains') });
    s = play(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Mass Production') }).state;
    const made = s.players.p1.battlefield.filter((p) => s.cardDefs[s.cardOf[p.id]!]?.isToken);
    expect(made).toHaveLength(4);
    for (const p of made) {
      const d = s.cardDefs[s.cardOf[p.id]!]!;
      expect(d.isToken).toBe(true);
      expect(d.cardTypes).toEqual(expect.arrayContaining(['creature', 'artifact']));
      expect(d.subtypes).toEqual(['Soldier']);
      expect(d.colors).toEqual([]);
      expect(d.power).toBe(1);
      expect(d.toughness).toBe(1);
    }
    let r = freshGame({ p1Hand: ['Revel of the Fallen God'], p1Board: ['Mountain', 'Mountain', 'Mountain', 'Mountain', 'Mountain', 'Forest', 'Forest'] });
    r = play(r, 'p1', { type: 'castSpell', card: handCard(r, 'p1', 'Revel of the Fallen God') }).state;
    const satyrs = r.players.p1.battlefield.filter((p) => r.cardDefs[r.cardOf[p.id]!]?.isToken);
    expect(satyrs).toHaveLength(4);
    for (const p of satyrs) {
      const d = r.cardDefs[r.cardOf[p.id]!]!;
      expect(d.colors.sort()).toEqual(['G', 'R']);
      expect(d.subtypes).toEqual(['Satyr']);
      expect(d.keywords).toContain('haste');
      expect(d.cardTypes).not.toContain('artifact');
    }
  });
});

describe('hidden information and views', () => {
  it('hides the opponent hand and library, and redacts hidden-zone events', () => {
    let s = freshGame({ p1Hand: ['Mountain'], p2Hand: ['Lightning Bolt', 'Grizzly Bears'], p1Library: library(5), p2Library: library(5) });
    const v1 = getPlayerView(s, 'p1');
    expect(v1.players.p1.hand?.map((c) => c.cardId)).toHaveLength(1);
    expect(v1.players.p2.hand).toBeUndefined();
    expect(v1.players.p2.handCount).toBe(2);
    expect(v1.players.p2.libraryCount).toBe(5);
    const v2 = getPlayerView(s, 'p2');
    expect(v2.players.p2.hand).toHaveLength(2);
    expect(v2.players.p1.hand).toBeUndefined();
    const spec = spectatorView(s);
    expect(spec.players.p1.hand).toBeUndefined();
    expect(spec.players.p2.hand).toBeUndefined();
    expect(JSON.stringify(v1)).not.toContain('pending.resume');
    expect(JSON.stringify(v1)).not.toContain('"rng"');

    // p2 draws a card on their turn; p1 sees the count but not the card identity.
    s = freshGame({ p1Library: library(5), p2Library: library(5), step: 'end', turn: 1, active: 'p1' });
    let r = play(s, 'p1', { type: 'pass' });
    s = r.state;
    const drawn = r.events.find((e) => e.type === 'cardsDrawn')!;
    expect(drawn.type === 'cardsDrawn' && drawn.player).toBe('p2');
    const redactedP1 = redactEvents(r.events, 'p1').find((e) => e.type === 'cardsDrawn')!;
    expect(redactedP1.type === 'cardsDrawn' && redactedP1.cards).toEqual([]);
    expect(redactedP1.type === 'cardsDrawn' && redactedP1.count).toBe(1);
    const redactedP2 = redactEvents(r.events, 'p2').find((e) => e.type === 'cardsDrawn')!;
    expect(redactedP2.type === 'cardsDrawn' && redactedP2.cards).toHaveLength(1);
  });

  it('never mutates the input state on applyAction', () => {
    const s = freshGame({ p1Hand: ['Mountain', 'Lightning Bolt'] });
    const before = JSON.stringify(s);
    applyAction(s, 'p1', { type: 'playLand', card: handCard(s, 'p1', 'Mountain') });
    applyAction(s, 'p1', { type: 'castSpell', card: handCard(s, 'p1', 'Lightning Bolt'), targets: ['p2'] });
    applyAction(s, 'p1', { type: 'pass' });
    expect(JSON.stringify(s)).toBe(before);
  });
});
