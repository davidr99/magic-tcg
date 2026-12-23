// Every kind of trigger a playable card uses really goes off in a game. The full-pool tests use every card, but a
// trigger that silently does nothing passes them; here each event has a real card and a real action that must set it off.
import { describe, expect, it } from 'vitest';
import { getLegalActions, type Action, type CardDef, type GameEvent, type GameState, type PlayerId, type TriggerDef } from '../src/index.js';
import { ALL_CARDS } from '@magic-tcg/cards';
import { addCustom, boardCard, cardId, freshGame, handCard, play, type ScenarioOptions } from './scenario.js';

const many = (n: number, name: string): string[] => Array<string>(n).fill(name);
const LANDS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].flatMap((x) => many(4, x));
const LIBRARY = many(30, 'Mountain');

/** The event of a trigger; keyword actions are told apart by their name. */
const eventOf = (t: TriggerDef): string => (t.on === 'keywordAction' ? `keywordAction:${t.action}` : t.on);

/** Every triggered ability anywhere in a definition: its own, its faces', and those it hands out. */
function triggersIn(value: unknown, out: TriggerDef[] = []): TriggerDef[] {
  if (!value || typeof value !== 'object') return out;
  if (!Array.isArray(value) && typeof (value as TriggerDef).on === 'string' && Array.isArray((value as TriggerDef).effects)) out.push(value as TriggerDef);
  for (const v of Object.values(value)) triggersIn(v, out);
  return out;
}

/** A game that writes down its events. */
class Table {
  log: GameEvent[] = [];
  constructor(public s: GameState) {}

  do(p: PlayerId, a: Action): this {
    const r = play(this.s, p, a);
    this.s = r.state;
    this.log.push(...r.events);
    return this;
  }
  /** One step: answer a choice (yes, the first option, as many cards as allowed) or pass priority. */
  step(): void {
    const c = this.s.pending;
    if (!c) { this.do(this.s.priority!, { type: 'pass' }); return; }
    const own = c.kind === 'cards' ? { selected: c.candidates!.slice(0, c.max).map((x) => x.instanceId) } : c.kind === 'yesNo' ? { yes: true } : { option: 0 };
    this.do(c.player, { type: 'resolveChoice', choiceId: c.id, ...own });
  }
  settle(): this {
    for (let i = 0; i < 100 && this.s.phase === 'play' && (this.s.pending || this.s.stack.length); i++) this.step();
    return this;
  }
  until(done: (s: GameState) => boolean): this {
    for (let i = 0; i < 300 && !(done(this.s) && !this.s.pending && !this.s.stack.length); i++) {
      if (this.s.phase !== 'play') throw new Error('the game ended');
      this.step();
    }
    if (!done(this.s)) throw new Error('never got there');
    return this;
  }
  act(id: string, at?: string, how: (a: Action) => boolean = () => true, p: PlayerId = 'p1'): this {
    const a = getLegalActions(this.s, p).find((x) => (('card' in x && x.card === id) || ('permanent' in x && x.permanent === id)) && (!at || ('targets' in x && !!x.targets?.includes(at))) && how(x));
    if (!a) throw new Error(`nothing legal to do with ${this.s.cardDefs[this.s.cardOf[id]!]?.name}`);
    return this.do(p, a).settle();
  }
  id(name: string, p: PlayerId = 'p1'): string { return boardCard(this.s, p, name).id; }
  cast(name: string, at?: string, how?: (a: Action) => boolean): this { return this.act(handCard(this.s, 'p1', name), at, how); }
  use(name: string, at?: string): this { return this.act(this.id(name), at, (a) => a.type === 'activateAbility'); }
  attack(...names: string[]): this {
    this.until((s) => s.step === 'declareAttackers' && s.activePlayer === 'p1' && s.priority === 'p1');
    return this.do('p1', { type: 'declareAttackers', attackers: names.map((n) => this.id(n)) }).settle();
  }
  /** p2 blocks p1's only attacker, or does not block. */
  block(blocker?: string): this {
    this.until((s) => s.step === 'declareBlockers' && s.priority === 'p2');
    return this.do('p2', { type: 'declareBlockers', blocks: blocker ? { [this.id(blocker, 'p2')]: this.s.combat!.attackers[0]! } : {} }).settle();
  }
  main2(): this { return this.until((s) => s.step === 'main2'); }
  /** To the main phase `n` turns from now. */
  turns(n: number): this { const t = this.s.turn + n; return this.until((s) => s.turn >= t && s.step === 'main1'); }
}

/** [event, card whose trigger must go off, what is in play and in hand, what happens] */
type Row = [event: string, card: string, setup: ScenarioOptions, run: (t: Table) => unknown];
const you = (...p1Board: string[]): ScenarioOptions => ({ p1Board });
const vs = (p1: string[], p2: string[]): ScenarioOptions => ({ p1Board: p1, p2Board: p2 });
const hand = (p1Hand: string[], ...p1Board: string[]): ScenarioOptions => ({ p1Hand, p1Board });

const ROWS: Row[] = [
  // Combat
  ['attacks', 'Lothlórien Lookout', you('Lothlórien Lookout'), (t) => t.attack('Lothlórien Lookout')],
  ['attacksAlone', 'Rogue Kavu', you('Rogue Kavu'), (t) => t.attack('Rogue Kavu')],
  ['youAttack', 'Razorkin Hordecaller', you('Razorkin Hordecaller'), (t) => t.attack('Razorkin Hordecaller')],
  ['exerts', 'Trueheart Twins', you('Trueheart Twins'), (t) => t.attack('Trueheart Twins')],
  ['keywordAction:enlist', 'Guardian of New Benalia', you('Guardian of New Benalia', 'Grizzly Bears'), (t) => t.attack('Guardian of New Benalia')],
  ['blocks', 'Pride Guardian', vs(['Grizzly Bears'], ['Pride Guardian']), (t) => t.attack('Grizzly Bears').block('Pride Guardian')],
  ['blocksCreature', 'Loyal Sentry', vs(['Grizzly Bears'], ['Loyal Sentry']), (t) => t.attack('Grizzly Bears').block('Loyal Sentry')],
  ['becomesBlocked', 'Sacred Prey', vs(['Sacred Prey'], ['Grizzly Bears']), (t) => t.attack('Sacred Prey').block('Grizzly Bears')],
  ['blockedBy', 'Quagmire Lamprey', vs(['Quagmire Lamprey'], ['Grizzly Bears']), (t) => t.attack('Quagmire Lamprey').block('Grizzly Bears')],
  ['unblocked', 'Murk Dwellers', vs(['Murk Dwellers'], ['Grizzly Bears']), (t) => t.attack('Murk Dwellers').block()],
  // Damage and life
  ['combatDamagePlayer', 'Scroll Thief', you('Scroll Thief'), (t) => t.attack('Scroll Thief').main2()],
  ['damagePlayer', 'Thieving Otter', you('Thieving Otter'), (t) => t.attack('Thieving Otter').main2()],
  ['dealsDamage', 'Zebra Unicorn', you('Zebra Unicorn'), (t) => t.attack('Zebra Unicorn').main2()],
  ['dealsCombatDamage', 'Noble Purpose', you('Noble Purpose', 'Grizzly Bears'), (t) => t.attack('Grizzly Bears').main2()],
  ['combatDamageCreature', 'Voracious Cobra', vs(['Voracious Cobra'], ['Centaur Courser']), (t) => t.attack('Voracious Cobra').block('Centaur Courser').main2()],
  ['damageCreature', 'East-Mark Cavalier', vs(['East-Mark Cavalier'], ['Raging Goblin']), (t) => t.attack('East-Mark Cavalier').block('Raging Goblin').main2()],
  ['dealtCombatDamage', 'Pious Warrior', vs(['Grizzly Bears'], ['Pious Warrior']), (t) => t.attack('Grizzly Bears').block('Pious Warrior').main2()],
  ['dealtDamage', 'Dromad Purebred', hand(['Shock'], 'Dromad Purebred'), (t) => t.cast('Shock', t.id('Dromad Purebred'))],
  ['playerDamaged', 'Wildfire Elemental', hand(['Shock'], 'Wildfire Elemental'), (t) => t.cast('Shock', 'p2')],
  ['loseLife', 'Exquisite Blood', hand(['Shock'], 'Exquisite Blood'), (t) => t.cast('Shock', 'p2')],
  ['gainLife', 'Celestial Unicorn', hand(['Sacred Nectar'], 'Celestial Unicorn'), (t) => t.cast('Sacred Nectar')],
  // Coming, going and changing
  ['enters', 'Rumbling Sentry', hand(['Rumbling Sentry']), (t) => t.cast('Rumbling Sentry')],
  ['dies', 'Tarpan', hand(['Shock'], 'Tarpan'), (t) => t.cast('Shock', t.id('Tarpan'))],
  ['leaves', 'City Pigeon', hand(['Shock'], 'City Pigeon'), (t) => t.cast('Shock', t.id('City Pigeon'))],
  ['toGraveyard', 'Hatching Plans', hand(['Disenchant'], 'Hatching Plans'), (t) => t.cast('Disenchant', t.id('Hatching Plans'))],
  ['cardToGy', 'Profane Memento', { ...hand(['Doom Blade'], 'Profane Memento'), p2Board: ['Grizzly Bears'] }, (t) => t.cast('Doom Blade', t.id('Grizzly Bears', 'p2'))],
  ['gyLeave', 'Spirit Mascot', { ...hand(['Raise Dead'], 'Spirit Mascot'), p1Graveyard: ['Grizzly Bears'] }, (t) => t.cast('Raise Dead')],
  ['sacrificed', 'Mayhem Devil', you('Mayhem Devil', 'Bloodthrone Vampire', 'Grizzly Bears'), (t) => t.use('Bloodthrone Vampire')],
  ['tokenMade', 'Mirkwood Bats', hand(['Raise the Alarm'], 'Mirkwood Bats'), (t) => t.cast('Raise the Alarm')],
  ['landPlayed', 'Pia Nalaar, Consul of Revival', hand(['Reckless Impulse'], 'Pia Nalaar, Consul of Revival'), (t) => t.cast('Reckless Impulse').act(t.s.players.p1.exile[0]!, undefined, (a) => a.type === 'playLand')],
  ['transforms', 'Cult of the Waxing Moon', you('Cult of the Waxing Moon', 'Village Ironsmith'), (t) => t.turns(2)],
  ['turnedUp', 'Aven Farseer', hand(['Battering Craghorn'], 'Aven Farseer'), (t) => {
    // The morph is announced face down: the way of casting it that leaves a face-down permanent.
    const card = handCard(t.s, 'p1', 'Battering Craghorn');
    const down = getLegalActions(t.s, 'p1').filter((a) => a.type === 'castSpell' && a.card === card)
      .map((a) => new Table(t.s).do('p1', a).settle()).find((x) => x.s.players.p1.battlefield.some((y) => y.faceDown))!;
    t.s = down.s;
    t.s.players.p1.battlefield.forEach((x) => { x.tapped = false; });
    t.act(t.s.players.p1.battlefield.find((x) => x.faceDown)!.id, undefined, (a) => a.type === 'special' && a.how === 'faceUp');
  }],
  ['keywordAction:phaseIn', 'Shimmering Efreet', you('Shimmering Efreet'), (t) => t.turns(4)],
  ['taps', 'Vampire Envoy', you('Vampire Envoy'), (t) => t.attack('Vampire Envoy')],
  ['untaps', 'Oreskos Sun Guide', { ...you('Oreskos Sun Guide'), p1Tapped: ['Oreskos Sun Guide'] }, (t) => t.turns(2)],
  ['attached', 'Bramble Elemental', hand(['Rancor'], 'Bramble Elemental'), (t) => t.cast('Rancor', t.id('Bramble Elemental'))],
  ['keywordAction:attach', 'Enormous Energy Blade', you('Enormous Energy Blade', 'Grizzly Bears'), (t) => t.use('Enormous Energy Blade', t.id('Grizzly Bears'))],
  ['countersPut', 'Dusk Legion Duelist', hand(['Battlegrowth'], 'Dusk Legion Duelist'), (t) => t.cast('Battlegrowth', t.id('Dusk Legion Duelist'))],
  ['becomesCrewed', 'Mobilizer Mech', you('Mobilizer Mech', 'Hill Giant'), (t) => t.use('Mobilizer Mech')],
  ['crews', 'Gearshift Ace', you("Smuggler's Copter", 'Gearshift Ace'), (t) => t.use("Smuggler's Copter")],
  ['becomesSaddled', 'Stubborn Burrowfiend', you('Stubborn Burrowfiend', 'Hill Giant'), (t) => t.use('Stubborn Burrowfiend')],
  ['saddles', 'Canyon Vaulter', you('Stubborn Burrowfiend', 'Canyon Vaulter'), (t) => t.use('Stubborn Burrowfiend')],
  ['chapter', 'Year of Hell', hand(['Year of Hell']), (t) => t.cast('Year of Hell')],
  ['levels', 'Warlock Class', you('Warlock Class'), (t) => t.use('Warlock Class')],
  ['unlocked', 'Underwater Tunnel // Slimy Aquarium', hand(['Underwater Tunnel // Slimy Aquarium']), (t) => t.cast('Underwater Tunnel // Slimy Aquarium')],
  // Spells, abilities and cards
  ['cast', 'Contemplation', hand(['Shock'], 'Contemplation'), (t) => t.cast('Shock', 'p2')],
  ['castSelf', 'Surging Sentinels', hand(['Surging Sentinels']), (t) => t.cast('Surging Sentinels')],
  ['expend', 'Wandertale Mentor', hand(['Hill Giant'], 'Wandertale Mentor'), (t) => t.cast('Hill Giant')],
  ['targeted', 'Frost Walker', hand(['Shock'], 'Frost Walker'), (t) => t.cast('Shock', t.id('Frost Walker'))],
  ['crime', 'Hardbristle Bandit', hand(['Shock'], 'Hardbristle Bandit'), (t) => t.cast('Shock', 'p2')],
  ['activates', 'Wizened Mentor', vs(['Prodigal Sorcerer'], ['Wizened Mentor']), (t) => t.use('Prodigal Sorcerer', 'p2')],
  ['keywordAction:activate', 'Crackdown Construct', you('Crackdown Construct', 'Prodigal Sorcerer'), (t) => t.use('Prodigal Sorcerer', 'p2')],
  ['loyaltyAbility', 'Keral Keep Disciples', hand(['Chandra, Novice Pyromancer'], 'Keral Keep Disciples'), (t) => t.cast('Chandra, Novice Pyromancer').use('Chandra, Novice Pyromancer')],
  ['draw', 'Psychic Corrosion', hand(['Divination'], 'Psychic Corrosion'), (t) => t.cast('Divination')],
  ['discard', "Liliana's Caress", { ...hand(['Mind Rot'], "Liliana's Caress"), p2Hand: many(2, 'Mountain') }, (t) => t.cast('Mind Rot', 'p2')],
  ['cycle', 'Stoic Champion', hand(['Barren Moor'], 'Stoic Champion'), (t) => t.act(handCard(t.s, 'p1', 'Barren Moor'), undefined, (a) => a.type === 'activateAbility')],
  ['scry', 'Flamespeaker Adept', hand(['Preordain'], 'Flamespeaker Adept'), (t) => t.cast('Preordain')],
  ['surveil', 'Dimir Spybug', hand(['Consider'], 'Dimir Spybug'), (t) => t.cast('Consider')],
  ['explored', 'Wildgrowth Walker', hand(['Merfolk Branchwalker'], 'Wildgrowth Walker'), (t) => t.cast('Merfolk Branchwalker')],
  ['keywordAction:exploit', "Sidisi's Faithful", hand(["Sidisi's Faithful"], 'Grizzly Bears', 'Hill Giant'), (t) => t.cast("Sidisi's Faithful")],
  ['keywordAction:proliferate', 'Scheming Aspirant', hand(['Contentious Plan'], 'Scheming Aspirant'), (t) => t.cast('Contentious Plan')],
  ['getEnergy', 'Fabrication Module', you('Fabrication Module', 'Grizzly Bears'), (t) => t.use('Fabrication Module')],
  // The turn
  ['upkeep', 'Worry Beads', you('Worry Beads'), (t) => t.turns(1)],
  ['drawStep', 'Kami of the Crescent Moon', you('Kami of the Crescent Moon'), (t) => t.turns(1)],
  ['main1', 'Hulking Raptor', you('Hulking Raptor'), (t) => t.turns(2)],
  ['beginCombat', 'Mindwrack Harpy', you('Mindwrack Harpy'), (t) => t.turns(1)],
  ['endCombat', 'Heat Stroke', you('Heat Stroke', 'Grizzly Bears'), (t) => t.attack('Grizzly Bears').main2()],
  ['main2', 'Cautious Survivor', you('Cautious Survivor'), (t) => t.attack('Cautious Survivor').main2()],
  ['endStep', 'Wilderness Reclamation', you('Wilderness Reclamation'), (t) => t.turns(1)],
  ['dayChanges', 'Firmament Sage', hand(['Firmament Sage']), (t) => t.cast('Firmament Sage').turns(3)],
  // The rest
  ['state', 'Emperor Crocodile', hand(['Emperor Crocodile']), (t) => t.cast('Emperor Crocodile')],
  ['keywordAction:monarch', 'Custodi Lich', hand(['Custodi Lich']), (t) => t.cast('Custodi Lich')],
  ['ringTempts', 'Call of the Ring', you('Call of the Ring', 'Grizzly Bears'), (t) => t.turns(2)],
  ['dungeonDone', 'Dungeon Crawler', { p1Graveyard: ['Dungeon Crawler'] }, (t) => {
    const guide = addCustom(t.s, 'p1', { name: 'Guide', activated: [{ name: 'Venture', cost: { mana: '{0}' }, effects: [{ kind: 'venture' }] }] });
    for (let i = 0; i < 8 && !t.log.some((e) => e.type === 'dungeonDone'); i++) t.act(guide);
  }],
];

describe('every kind of trigger goes off', () => {
  it.each(ROWS)('%s: %s', (event, card, setup, run) => {
    const def: CardDef = ALL_CARDS.find((c) => c.id === cardId(card))!;
    const texts = triggersIn([def.triggers, def.faces]).filter((x) => eventOf(x) === event).map((x) => x.text ?? 'trigger');
    expect(texts.length, `${card} should have a "${event}" trigger`).toBeGreaterThan(0);
    const t = new Table(freshGame({ p1Library: LIBRARY, p2Library: LIBRARY, ...setup, p1Board: [...LANDS, ...(setup.p1Board ?? [])] }));
    run(t);
    // A permanent changed by an effect (a crewed Vehicle) has a definition of its own, named after the card's with "~" added.
    const ids = [def.id, ...(def.faces ?? []).map((f) => f.id)];
    const went = t.log.filter((e): e is Extract<GameEvent, { type: 'abilityTriggered' }> => e.type === 'abilityTriggered' && ids.includes(e.card.replace(/~+$/, ''))).map((e) => e.name);
    expect(went.some((name) => texts.some((x) => name.endsWith(x))), `"${texts.join('" / "')}" did not go off; ${card} triggered: ${went.join(', ') || 'nothing'}`).toBe(true);
  });

  it('no playable card uses a kind of trigger that is not tested above', () => {
    const tested = new Set(ROWS.map((r) => r[0]));
    const missing = new Map<string, string>();
    for (const c of ALL_CARDS) for (const t of triggersIn(c)) if (!tested.has(eventOf(t)) && !missing.has(eventOf(t))) missing.set(eventOf(t), c.name);
    expect([...missing].map(([event, name]) => `${event} (${name})`)).toEqual([]);
  });
});
