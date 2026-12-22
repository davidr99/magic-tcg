// Triggered abilities. Triggers are found by reading the events an action produced, queued, and then
// put on the stack (active player's first), choosing targets as they go.
import { asideWakes, castFacts, queueAside, queueOwnCast } from './castways.js';
import type {
  CardDef, Color, GameEvent, GameState, Permanent, PlayerId, QueuedTrigger, StackItem, TriggerDef, TriggerEvent,
} from './types.js';
import {
  cardInZoneMatches, checkCond, defOf, findPermanent, isQuery, manaValueOfCost, keywordsOf, opponentOf, parseQuery, permMatches, targetCandidates,
} from './core.js';
import { drawCards, requestChoice } from './effects.js';
import { abilityHolders } from './walkers.js';
import { asItWas } from './multipart.js';
import { isCrime, momentOf, noteFacts } from './turn-facts.js';
import { lastDef } from './layers.js';
import { paramsOf } from './rules.js';
import { dropWatchers, extraTimes, slotOpen, tied } from './r2-amounts.js';
import { bindRefs, blockerOf, hostPlayer } from './r2-rules.js';
import { watchedLeft } from './r2-tokens.js';

/** How far each event list has been read. */
const cursors = new WeakMap<GameEvent[], number>();

interface Occurrence {
  on: TriggerEvent;
  /** The permanent or card the event is about. */
  subject?: string;
  /** Whose event it is. */
  player: PlayerId;
  amount?: number;
  /** Which draw or spell of the player's turn it is. */
  nth?: number;
  /** A copy of a spell was made; nothing was cast. */
  copied?: boolean;
  /** Damage dealt to a planeswalker (`player` is its controller). */
  walker?: boolean;
  /** The other object of the event (the creature blocked, the target of the damage). */
  other?: string;
  /** The card the event is about, when it is not a permanent. */
  card?: CardDef;
  /** What kind of object did the targeting, or which counters were put. */
  what?: string;
  /** How a spell was cast. */
  how?: { kicked?: boolean; graveyard?: boolean; notHand?: boolean; exile?: boolean; library?: boolean; notOwned?: boolean };
  /** Where it went. */
  to?: 'graveyard' | 'exile' | 'hand' | 'library';
  /** Damage: noncombat, and who controls its source. */
  noncombat?: boolean;
  by?: PlayerId;
  /** The ability on the stack that was activated. */
  item?: string;
}

const isPlayer = (id: string): id is PlayerId => id === 'p1' || id === 'p2';

/** The nth time this happens to the player this turn. */
function countUp(state: GameState, key: string, by = 1): number {
  const n = (((state.turnFacts ??= {}).tally ??= {})[`#${key}`] ?? 0) + by;
  state.turnFacts.tally![`#${key}`] = n;
  return n;
}

/** Permanents (once each) among the targets of a spell or ability, and whether aiming at them is a crime. */
function targeting(state: GameState, player: PlayerId, targets: readonly string[], what: 'spell' | 'ability', card?: CardDef): Occurrence[] {
  const out: Occurrence[] = [...new Set(targets)].filter((id) => findPermanent(state, id)).map((subject) => ({ on: 'targeted', subject, player, what, ...(card ? { card } : {}) }));
  if (isCrime(state, player, targets)) out.push({ on: 'crime', player });
  return out;
}

/** Damage in the same moment that shares a source or a target, added up; null unless event `i` is the first of it. */
function together(events: GameEvent[], i: number, same: (e: Extract<GameEvent, { type: 'damageDealt' }>) => boolean): number | null {
  const [from, to] = momentOf(events, i);
  let sum = 0;
  for (let k = from; k < to; k++) {
    const e = events[k]!;
    if (e.type !== 'damageDealt' || !same(e)) continue;
    if (k < i) return null;
    sum += e.amount;
  }
  return sum;
}

function occurrences(state: GameState, events: GameEvent[], i: number): Occurrence[] {
  const e = events[i]!;
  switch (e.type) {
    case 'permanentEntered': return [{ on: 'enters', subject: e.permanentId, player: e.player }];
    case 'permanentLeft': {
      const out: Occurrence[] = [{ on: 'leaves', subject: e.permanentId, player: e.controller, to: e.to }];
      if (e.to === 'graveyard') {
        if (!e.token) out.push({ on: 'cardToGy', subject: e.permanentId, player: e.owner, card: defOf(state, e.permanentId), what: 'battlefield' });
        out.push({ on: 'toGraveyard', subject: e.permanentId, player: e.controller });
        if ((state.left?.[e.permanentId]?.creature ?? defOf(state, e.permanentId).cardTypes.includes('creature')) || defOf(state, e.permanentId).cardTypes.includes('planeswalker')) out.push({ on: 'dies', subject: e.permanentId, player: e.controller });
        if (e.reason === 'sacrifice') out.push({ on: 'sacrificed', subject: e.permanentId, player: e.controller });
      }
      return out;
    }
    case 'attacked': {
      if (e.attackers.length === 0) return [];
      const out: Occurrence[] = e.attackers.map((id) => ({ on: 'attacks', subject: id, player: e.player }));
      if (e.attackers.length === 1) out.push({ on: 'attacksAlone', subject: e.attackers[0]!, player: e.player });
      out.push({ on: 'youAttack', player: e.player, nth: e.attackers.length });
      return out;
    }
    case 'exerted': return [{ on: 'exerts', subject: e.permanentId, player: e.player }];
    case 'blocked': {
      const out: Occurrence[] = [...new Set(Object.keys(e.blocks).map(blockerOf))].map((id) => ({ on: 'blocks', subject: id, player: e.player }));
      for (const id of new Set(Object.values(e.blocks))) out.push({ on: 'becomesBlocked', subject: id, player: opponentOf(e.player) });
      for (const [key, attacker] of Object.entries(e.blocks)) {
        const blocker = blockerOf(key);
        out.push({ on: 'blocksCreature', subject: blocker, other: attacker, player: e.player });
        out.push({ on: 'blockedBy', subject: attacker, other: blocker, player: opponentOf(e.player) });
      }
      for (const id of state.combat?.attackers ?? []) if (!Object.values(e.blocks).includes(id) && !state.combat?.forced?.includes(id)) out.push({ on: 'unblocked', subject: id, player: opponentOf(e.player) });
      if (out.length) out.push({ on: 'youBlocked', player: e.player });
      return out;
    }
    case 'damageDealt': {
      const out: Occurrence[] = [];
      const combat = e.kind === 'combat';
      const src = e.source ? { subject: e.source } : {};
      if (!isPlayer(e.target)) {
        const player = (findPermanent(state, e.target)?.perm ?? state.left?.[e.target]?.perm)?.controller ?? 'p1';
        const all = together(events, i, (x) => x.target === e.target);
        if (all !== null) out.push({ on: 'dealtDamage', subject: e.target, player, amount: all, noncombat: !combat });
        const fight = combat ? together(events, i, (x) => x.target === e.target && x.kind === 'combat') : null;
        if (fight !== null) out.push({ on: 'dealtCombatDamage', subject: e.target, player, amount: fight });
        if (e.source) {
          out.push({ on: 'damageCreature', ...src, other: e.target, player, amount: e.amount });
          if (combat) out.push({ on: 'combatDamageCreature', ...src, other: e.target, player, amount: e.amount });
          if (lastDef(state, e.target).cardTypes.includes('planeswalker')) {
            out.push({ on: 'damagePlayer', ...src, player, amount: e.amount, walker: true });
            if (combat) out.push({ on: 'combatDamagePlayer', ...src, player, amount: e.amount, walker: true });
          }
        }
      } else {
        const player = e.target;
        if (e.source) {
          out.push({ on: 'damagePlayer', ...src, player, amount: e.amount });
          if (combat) out.push({ on: 'combatDamagePlayer', ...src, player, amount: e.amount });
        }
        // Damage from different sides or of different kinds is told apart; each trigger adds up what it cares about.
        out.push({ on: 'playerDamaged', player, amount: e.amount, noncombat: !combat, ...(e.controller ? { by: e.controller } : {}) });
        const lost = e.poison ? null : together(events, i, (x) => x.target === player && !x.poison);
        if (lost !== null) out.push({ on: 'loseLife', player, amount: lost, nth: countUp(state, `loseLife:${player}`) });
      }
      if (e.source) {
        const player = e.controller ?? 'p1';
        const all = together(events, i, (x) => x.source === e.source);
        if (all !== null) out.push({ on: 'dealsDamage', ...src, player, amount: all });
        const fight = combat ? together(events, i, (x) => x.source === e.source && x.kind === 'combat') : null;
        if (fight !== null) out.push({ on: 'dealsCombatDamage', ...src, player, amount: fight });
      }
      return out;
    }
    case 'stepChanged':
      if (e.step === 'upkeep') return [{ on: 'upkeep', player: e.player }];
      if (e.step === 'end') return [{ on: 'endStep', player: e.player }];
      if (e.step === 'beginCombat') return [{ on: 'beginCombat', player: e.player }];
      if (e.step === 'draw') return [{ on: 'drawStep', player: e.player }];
      if (e.step === 'main1' || e.step === 'main2' || e.step === 'endCombat') return [{ on: e.step, player: e.player }];
      return [];
    case 'tapped': return [{ on: 'taps', subject: e.permanentId, player: e.player }];
    case 'tappedForMana': return [{ on: 'tapsForMana', subject: e.permanentId, player: e.player }];
    case 'untapped': return [{ on: 'untaps', subject: e.permanentId, player: e.player }];
    case 'countersPut': return [{ on: 'countersPut', subject: e.permanentId, player: e.player, amount: e.count, what: e.name ?? '+1', ...(e.by ? { by: e.by } : {}), nth: countUp(state, `counters:${e.permanentId}:${e.name ?? '+1'}`) }];
    case 'scryed': return [{ on: e.surveil ? 'surveil' : 'scry', player: e.player, amount: e.count }];
    case 'lifeLost': return [{ on: 'loseLife', player: e.player, amount: e.amount, nth: countUp(state, `loseLife:${e.player}`) }];
    case 'cardsMoved': return e.to === 'graveyard' ? cardsToGy(state, e.player, e.cards, e.from) : e.from === 'graveyard' ? e.cards.flatMap((c) => (state.cardDefs[c] ? [{ on: 'gyLeave' as const, player: e.player, card: state.cardDefs[c]! }] : [])) : [];
    case 'manaPaid': {
      const n = manaValueOfCost(e.cost) - (e.helped ?? 0);
      const now = n > 0 ? countUp(state, `mana:${e.player}`, n) : 0;
      return Array.from({ length: Math.max(0, n) }, (_, k) => ({ on: 'expend' as const, player: e.player, nth: now - k }));
    }
    case 'abilityActivated': {
      const a = state.cardDefs[e.card]?.activated?.[e.ability];
      const cycled: Occurrence[] = a?.zone === 'hand' && a.cost.discardSelf && /cycling$/i.test(a.name ?? '') ? [{ on: 'cycle', nth: countUp(state, `cycle:${e.player}`), subject: e.permanent, player: e.player, card: state.cardDefs[e.card]! }] : [];
      const used: Occurrence[] = [{ on: 'keywordAction', what: 'activate', subject: e.permanent, player: e.player }];
      return [...cycled, ...used, ...(e.loyalty ? [{ on: 'loyaltyAbility' as const, subject: e.permanent, player: e.player }] : []), { on: 'activates' as const, subject: e.permanent, player: e.player, what: e.name, ...(e.stackId ? { item: e.stackId } : {}) }, ...targeting(state, e.player, e.targets, 'ability')];
    }
    case 'abilityTriggered': return targeting(state, e.player, e.targets, 'ability');
    case 'spellCast': {
      const item = state.stack.find((x) => x.id === e.stackId);
      const n = (((state.turnFacts ??= {}).cast ??= {})[e.player] ?? 0) + 1;
      if (item) { const paid = { s: item.spent ?? '', ...(item.spentKinds ? { kinds: item.spentKinds } : {}) }; Object.assign(state.turnFacts.paidWith ??= {}, { [item.card]: paid, [item.id]: paid }); }
      if (item) queueOwnCast(state, item, (state.turnFacts.cast!.p1 ?? 0) + (state.turnFacts.cast!.p2 ?? 0));
      state.turnFacts.cast![e.player] = n;
      const card = state.cardDefs[e.card];
      return [
        { on: 'cast', subject: item?.card, player: e.player, nth: n, ...(card ? { card } : {}), how: { kicked: !!item?.kicked, graveyard: item?.from === 'graveyard', notHand: !item?.fromHand, exile: item?.from === 'exile', library: item?.from === 'library', notOwned: !!item?.owner && item.owner !== e.player } }, { on: 'castSelf', subject: item?.card, player: e.player },
        ...(item?.from === 'graveyard' && card ? [{ on: 'gyLeave' as const, player: e.player, card }] : []), ...targeting(state, e.player, e.targets, 'spell', card),
      ];
    }
    case 'lifeGained': return [{ on: 'gainLife', player: e.player, amount: e.amount, nth: countUp(state, `gainLife:${e.player}`) }];
    case 'cardsDrawn': {
      const before = ((state.turnFacts ??= {}).drawn ??= {})[e.player] ?? 0;
      state.turnFacts.drawn![e.player] = before + e.count;
      return Array.from({ length: e.count }, (_, i) => ({ on: 'draw' as const, player: e.player, nth: before + i + 1 }));
    }
    case 'cardDiscarded': return [{ on: 'discard', ...(state.cardDefs[e.card] ? { subject: e.card } : {}), player: e.player, ...(state.cardDefs[e.card] ? { card: state.cardDefs[e.card]! } : {}) }, ...cardsToGy(state, e.player, [e.card], 'hand')];
    case 'transformed': return [{ on: 'transforms', subject: e.permanentId, player: e.player }];
    case 'dayChanged': return e.from ? [{ on: 'dayChanges', player: state.activePlayer }] : [];
    case 'countReached':
      return Array.from({ length: Math.max(0, e.to - e.from) }, (_, i) => ({ on: e.name === 'lore' ? 'chapter' as const : 'levels' as const, subject: e.permanentId, player: e.player, nth: e.from + i + 1 }));
    case 'doorUnlocked': {
      const door: Occurrence = { on: 'unlocked', subject: e.permanentId, player: e.player, nth: e.door };
      return e.full ? [door, { ...door, nth: 3 }] : [door];
    }
    case 'permanentAttached': return [{ on: 'keywordAction', what: 'attach', subject: e.permanentId, other: e.target, player: findPermanent(state, e.permanentId)?.perm.controller ?? 'p1' }];
    case 'explored': return [{ on: 'explored', subject: e.permanentId, player: e.player }];
    case 'keywordAction': return [{ on: 'keywordAction', what: e.name, player: e.player, ...(e.permanentId ? { subject: e.permanentId } : {}), ...(e.other ? { other: e.other } : {}), ...(e.amount !== undefined ? { amount: e.amount } : {}) }];
    case 'dungeonDone': return [{ on: 'dungeonDone', player: e.player }];
    case 'speedChanged': return [];
    case 'ringTempted': return [{ on: 'ringTempts', player: e.player, ...(e.bearer ? { subject: e.bearer } : {}) }];
    case 'energyGained': return [{ on: 'getEnergy', player: e.player, amount: e.count }];
    case 'becameReady': return [{ on: e.how === 'crew' ? 'becomesCrewed' : 'becomesSaddled', subject: e.permanentId, player: e.player }];
    case 'helped': return e.how === 'station' ? [] : e.by.map((id) => ({ on: e.how === 'crew' ? 'crews' as const : 'saddles' as const, subject: id, other: e.permanentId, player: e.player }));
    case 'coinFlipped': return e.won ? [{ on: 'coinWon', player: e.player }] : [];
    case 'spellCopied': return [{ on: 'cast', copied: true, subject: state.stack.find((x) => x.id === e.stackId)?.card, player: e.player, ...(state.cardDefs[e.card] ? { card: state.cardDefs[e.card]! } : {}) }];
    case 'becameBlocked': return [{ on: 'becomesBlocked', subject: e.permanentId, player: e.player }];
    case 'tokenCreated': return [{ on: 'tokenMade', subject: e.permanentId, player: e.player, nth: countUp(state, `tokenMade:${e.player}`) }];
    case 'landPlayed': return [{ on: 'landPlayed', subject: e.permanentId, player: e.player, how: { exile: e.from === 'exile', graveyard: e.from === 'graveyard', library: e.from === 'library', notHand: !!e.from } }];
    case 'permanentAttached': return [{ on: 'attached', subject: e.target, other: e.permanentId, player: findPermanent(state, e.permanentId)?.perm.controller ?? 'p1' }];
    case 'spellCountered': return cardsToGy(state, e.player, [e.card], 'stack');
    case 'turnedFaceUp': return [{ on: 'turnedUp', subject: e.permanentId, player: e.player }];
    default: return [];
  }
}

/** Cards (not tokens or copies) put into a graveyard; each one is counted for the turn, lands apart. */
function cardsToGy(state: GameState, player: PlayerId, cards: readonly string[], what: string): Occurrence[] {
  return cards.flatMap((c) => {
    const card = state.cardDefs[c];
    if (!card || card.isToken) return [];
    return [{ on: 'cardToGy' as const, player, card, what, ...(card.cardTypes.includes('land') ? { nth: countUp(state, `landToGy:${player}`) } : {}) }];
  });
}

const PLAYER_EVENTS: TriggerEvent[] = [
  'upkeep', 'endStep', 'beginCombat', 'cast', 'gainLife', 'draw', 'discard', 'youAttack', 'main1', 'dayChanges', 'playerDamaged', 'loseLife', 'scry', 'surveil', 'gyLeave',
  'crime', 'expend', 'youBlocked', 'drawStep', 'main2', 'endCombat', 'cycle', 'coinWon',
  'cardToGy', 'dungeonDone',
  'ringTempts', 'getEnergy',
];
/** Events about a permanent where `player` says who did it (or who was hit). */
const ACTOR_EVENTS: TriggerEvent[] = ['combatDamagePlayer', 'damagePlayer', 'targeted', 'tokenMade', 'activates', 'landPlayed', 'tapsForMana'];
/** Player events that may be about a card matching `who`. */
const CARD_EVENTS: TriggerEvent[] = ['cast', 'discard', 'cycle', 'gyLeave', 'cardToGy'];

function matches(state: GameState, t: TriggerDef, source: Permanent, o: Occurrence): boolean {
  if (t.on !== o.on || (t.nth !== undefined && t.nth !== o.nth)) return false;
  if (t.on === 'keywordAction') {
    if (t.action !== o.what) return false;
    if (t.who && t.player && t.player !== 'any' && (o.player === source.controller) !== (t.player === 'you')) return false;
    if (!t.who) return !t.player || t.player === 'any' || (o.player === source.controller) === (t.player === 'you');
  }
  if (t.dest && !t.dest.includes(o.to!)) return false;
  if (o.walker && !t.walkers) return false;
  if (o.copied && !t.copies) return false;
  if (t.atPlayer && o.subject && state.combat?.targets?.[o.subject]) return false;
  if (t.atPlayer && t.on === 'youAttack' && state.combat && state.combat.attackers.every((id) => state.combat!.targets?.[id])) return false;
  if (t.attackers && ((o.nth ?? 0) < t.attackers.min || (o.nth ?? 0) > (t.attackers.max ?? Infinity))) return false;
  if (t.chapters && !t.chapters.includes(o.nth ?? 0)) return false;
  if (t.how && !o.how?.[t.how]) return false;
  if (t.fromZone && t.fromZone !== o.what) return false;
  if (t.named && !o.what?.startsWith(t.named)) return false;
  if (t.on === 'dealtDamage' && t.noncombat && !o.noncombat) return false;
  if (t.on === 'playerDamaged' && ((t.noncombat && !o.noncombat) || (t.from && (o.by === source.controller) !== (t.from === 'you')))) return false;
  if (PLAYER_EVENTS.includes(t.on)) {
    const want = t.player ?? 'you';
    if (want === 'host' || want === 'rival') {
      const host = hostPlayer(state, source.id);
      if (!host || (host === o.player) !== (want === 'host')) return false;
    } else if (want !== 'any' && (o.player === source.controller) !== (want === 'you')) return false;
    if (CARD_EVENTS.includes(t.on) && t.who && isQuery(t.who)) return !!o.card && cardInZoneMatches(o.card, parseQuery(t.who));
    if (t.who === 'self') return false;
    return true;
  }
  if (ACTOR_EVENTS.includes(t.on) && t.player && t.player !== 'any' && (o.player === source.controller) !== (t.player === 'you')) return false;
  if (t.on === 'targeted' && ((t.by && o.what !== t.by) || (t.spell && (!o.card || !cardInZoneMatches(o.card, parseQuery(t.spell)))))) return false;
  if (t.on === 'countersPut' && ((t.counter ?? '+1') !== o.what || (t.putBy && o.by !== source.controller))) return false;
  if (t.other) {
    const other = o.other ? findPermanent(state, o.other)?.perm ?? state.left?.[o.other]?.perm : undefined;
    if (!other || !permMatches(state, other, parseQuery(t.other), source.controller, source.id)) return false;
  }
  if (!o.subject) return false;
  const who = t.who ?? 'self';
  // A spell's own "when you cast this spell" is queued with the facts of its casting (queueOwnCast).
  if (who === 'self') return t.on !== 'cast' && o.subject === source.id;
  if (who === 'attachedTo') return o.subject === source.attachedTo;
  const perm = findPermanent(state, o.subject)?.perm ?? state.left?.[o.subject]?.perm;
  return !!perm && asItWas(state, perm.id, () => permMatches(state, perm, parseQuery(who), source.controller, source.id));
}

/** Read events not seen yet and queue every ability they trigger. */
export function collectTriggers(state: GameState, events: GameEvent[]): void {
  const from = cursors.get(events) ?? 0;
  if (from >= events.length) return;
  cursors.set(events, events.length);
  if (state.phase !== 'play') return;
  noteFacts(state, events);
  const fired = new Set<string>();
  const enteredAt = new Map<string, number>();
  const leftAt = new Map<string, number>();
  for (let i = from; i < events.length; i++) {
    const e = events[i]!;
    if (e.type === 'permanentEntered' || e.type === 'emblemCreated') enteredAt.set(e.permanentId, i);
    else if (e.type === 'permanentLeft') leftAt.set(e.permanentId, i);
  }
  const end = events.length;
  for (let i = from; i < end; i++) {
    const e = events[i]!;
    if (e.type === 'spellCast' || e.type === 'abilityActivated' || (e.type === 'stepChanged' && state.stack.length === 0)) delete state.chain;
    const occs = occurrences(state, events, i);
    if (e.type === 'permanentLeft' && state.watched) for (const w of watchedLeft(state, e)) queue(state, w);
    if (occs.length === 0) continue;
    if (e.type === 'stepChanged' && (e.step === 'end' || e.step === 'upkeep' || e.step === 'endCombat' || e.step === 'beginCombat' || e.step === 'main1' || e.step === 'main2') && state.delayed?.length) {
      const mine = (d: { controller: PlayerId }): boolean => d.controller === e.player;
      const now = state.delayed.filter((d) => (e.step === 'beginCombat' ? d.at === 'combat' : d.at === 'combat' ? false : e.step === 'upkeep' ? d.at === 'upkeep' || (d.at === 'yourUpkeep' && mine(d)) : e.step === 'main1' || e.step === 'main2' ? mine(d) && (d.at === 'yourMain' || (d.at === 'yourFirstMain' && e.step === 'main1')) : e.step === 'endCombat' ? d.at === 'endCombat' : !d.at || (d.at === 'yourEnd' && mine(d)) || (d.at === 'nextTurnEnd' && mine(d) && state.turn > (d.turn ?? 0))));
      for (const d of now) queueDelayed(state, d);
      state.delayed = state.delayed.filter((d) => !now.includes(d));
    }
    if (e.type === 'stepChanged' && e.step === 'upkeep' && state.initiative === e.player) {
      const mine = state.players[e.player].battlefield[0]?.id ?? state.players[e.player].graveyard[0] ?? state.players[e.player].exile[0] ?? state.players[opponentOf(e.player)].battlefield[0]?.id;
      if (mine) queue(state, { controller: e.player, source: mine, text: 'You have the initiative: venture into the Undercity', targets: [], chosen: [], effects: [{ kind: 'venture', undercity: true }] });
    }
    if (e.type === 'stepChanged' && e.step === 'upkeep') queueAside(state, e.player);
    if (e.type === 'stepChanged' && e.step === 'end' && state.monarch === e.player) {
      const mine = state.players[e.player].battlefield[0]?.id;
      if (mine) queue(state, { controller: e.player, source: mine, text: 'You are the monarch: draw a card', targets: [], chosen: [], effects: [{ kind: 'draw', player: 'you', count: 1 }] });
      else drawCards(state, e.player, 1, events);
    }
    // Permanents on the battlefield when it happened, including ones that left in or after this event.
    const present: Permanent[] = [];
    for (const p of ['p1', 'p2'] as const) for (const x of abilityHolders(state, p)) if ((enteredAt.get(x.id) ?? -1) <= i) present.push(x);
    for (const [id, at] of leftAt) {
      const left = state.left?.[id]?.perm;
      // Creatures dealt lethal damage together leave together, so they see each other die.
      const together = e.type === 'permanentLeft' && at < i && events.slice(at, i).every((x) => x.type === 'permanentLeft' || x.type === 'creatureDestroyed');
      if (left && (at >= i || together) && !findPermanent(state, id) && (enteredAt.get(id) ?? -1) <= i) present.push(left);
    }
    // Cards that watch from the graveyard, and the card a "when you cast / cycle this" event is about.
    const cards = new Map<string, Permanent>();
    const asCard = (id: string, p: PlayerId): Permanent => ({ id, owner: p, controller: p, tapped: false, summoningSick: false, enteredTurn: state.turn, damage: 0, plus1Counters: 0, attachments: [] });
    for (const p of ['p1', 'p2'] as const) for (const id of state.players[p].graveyard) if (defOf(state, id).triggers?.some((t) => t.zone)) cards.set(id, asCard(id, p));
    for (const o of occs) if ((o.on === 'castSelf' || o.on === 'cycle') && o.subject && defOf(state, o.subject).triggers) cards.set(o.subject, asCard(o.subject, o.player));
    for (const src of [...present, ...cards.values()]) {
      const def = lastDef(state, src.id);
      if (!def.triggers) continue;
      const isCard = cards.has(src.id) && !present.includes(src);
      def.triggers.forEach((t, idx) => {
        const own = t.who === 'self' && (t.on === 'castSelf' || t.on === 'cycle');
        if (own ? !isCard : !!t.zone !== isCard) return;
        const hits = occs.filter((o) => (own ? o.on === t.on && o.subject === src.id : matches(state, t, src, o)));
        for (const o of hits) {
          // With `other`, the effects are about the creature on the other side of the event.
          const subject = t.other ? o.other : o.subject;
          let amount = o.amount;
          const ctx = { controller: src.controller, sourceId: src.id, targets: [], ...(subject ? { subject } : {}), subjectPlayer: o.player, amount, ...(o.item ? { mem: [o.item] } : {}) };
          if (!checkCond(state, t.when, ctx) || !checkCond(state, t.if, ctx)) continue;
          if (t.batch) {
            const [from, to] = momentOf(events, i);
            const key = `${src.id}:${idx}:${from}:${PLAYER_EVENTS.includes(t.on) || ACTOR_EVENTS.includes(t.on) ? o.player : ''}`;
            if (fired.has(key)) continue;
            fired.add(key);
            amount = 0;
            for (let k = i; k < to; k++) {
              const same = (k === i ? occs : peek(state, events, k)).filter((x) => x.player === o.player && matches(state, t, src, x));
              amount += t.on === 'playerDamaged' ? same.reduce((n, x) => n + (x.amount ?? 0), 0) : same.length;
            }
          }
          if (t.once) {
            const uses = (src.abilityUses ??= {});
            // One ability with two events ("whenever you scry or surveil") is written as two triggers with the same text.
            const first = def.triggers!.findIndex((x) => x.once && x.text === t.text);
            if (uses[`t${first}`]) continue;
            uses[`t${first}`] = 1;
          }
          if (t.onlyNext) {
            const ps = state.players[src.controller];
            if (!ps.emblems?.includes(src)) continue;
            ps.emblems = ps.emblems.filter((x) => x !== src);
            if (!ps.emblems.length) delete ps.emblems;
          }
          for (let n = (extraTimes(state, src, t.on, o.subject) + 1) * (t.eachCounter ? Math.max(1, o.amount ?? 1) : 1); n > 0; n--) queue(state, {
            controller: src.controller, source: src.id, text: t.text ?? `${def.name} trigger`, targets: t.targets ?? [], chosen: [], effects: t.effects,
            ...(t.if ? { if: t.if } : {}), ...(t.upTo ? { upTo: true } : {}), ...(t.modes ? { modes: t.modes } : {}), ...(t.choose ? { choose: t.choose } : {}),
            ...(t.exert ? { exert: true, modes: [{ text: `Exert ${def.name}: ${t.text ?? ''}`, ...(t.targets ? { targets: t.targets } : {}), effects: t.effects }, { text: 'Do not exert it', effects: [] }] } : {}),
            ...(subject ? { subject } : {}), subjectPlayer: o.player, ...(amount !== undefined ? { amount } : {}), ...(t.on === 'chapter' ? { chapter: true } : {}), ...(o.item ? { mem: [o.item] } : {}),
          });
        }
      });
    }
  }
  queueStateTriggers(state);
  if (leftAt.size) dropWatchers(state);
}

/** "When you control no Islands, ...": goes off when true, unless it is already waiting to resolve. */
function queueStateTriggers(state: GameState): void {
  for (const p of ['p1', 'p2'] as const) for (const src of state.players[p].battlefield) {
    for (const t of defOf(state, src.id).triggers ?? []) {
      if (t.on !== 'state' || ![t.when, t.if].every((c) => checkCond(state, c, { controller: p, sourceId: src.id, targets: [] }))) continue;
      const text = t.text ?? '';
      if (state.triggerQueue?.some((x) => x.source === src.id && x.text === text) || state.stack.some((x) => x.kind === 'ability' && x.card === src.id && x.abilityName?.endsWith(`: ${text}`))) continue;
      queue(state, { controller: p, source: src.id, text, targets: t.targets ?? [], chosen: [], effects: t.effects, ...(t.if ? { if: t.if } : {}) });
    }
  }
}

/** Occurrences of a later event, without counting it. */
function peek(state: GameState, events: GameEvent[], i: number): Occurrence[] {
  const facts = state.turnFacts;
  state.turnFacts = facts ? { ...facts, tally: { ...facts.tally }, drawn: { ...facts.drawn }, cast: { ...facts.cast } } : undefined;
  const out = occurrences(state, events, i);
  if (facts) state.turnFacts = facts; else delete state.turnFacts;
  return out;
}

function queue(state: GameState, t: QueuedTrigger): void {
  (state.triggerQueue ??= []).push(t);
}

/** Put a delayed effect in line for the stack. */
export function queueDelayed(state: GameState, d: NonNullable<GameState['delayed']>[number]): void {
  queue(state, {
    controller: d.controller, source: d.source, text: 'Delayed effect', targets: [], chosen: d.targets, effects: d.effects,
    ...(d.subject ? { subject: d.subject } : {}), ...(d.subjectPlayer ? { subjectPlayer: d.subjectPlayer } : {}), ...(d.mem ? { mem: d.mem } : {}),
  });
}

/** Does anything care about the upkeep of `player`? */
export function hasUpkeepTriggers(state: GameState, player: PlayerId): boolean {
  if (asideWakes(state, player) || state.initiative === player || state.delayed?.some((d) => d.at === 'upkeep' || (d.at === 'yourUpkeep' && d.controller === player))) return true;
  // Abilities that may only be used now also need the stop.
  if (state.players[player].battlefield.some((x) => defOf(state, x.id).activated?.some((a) => JSON.stringify(a.if ?? '').includes('"at":["upkeep"]')))) return true;
  // "Becomes untapped" abilities that triggered in the untap step wait for the upkeep.
  return caresAbout(state, 'upkeep', player) || caresAbout(state, 'untaps', player);
}

/** Is there an ability that triggers on this step of `player`'s turn (or on this event at all)? */
export function caresAbout(state: GameState, on: TriggerEvent, player: PlayerId): boolean {
  const cares = (t: TriggerDef, controller: PlayerId): boolean => {
    if (t.on !== on) return false;
    const want = t.player ?? 'you';
    return !PLAYER_EVENTS.includes(on) || want === 'any' || want === 'host' || want === 'rival' || (player === controller) === (want === 'you');
  };
  return (['p1', 'p2'] as const).some((p) => abilityHolders(state, p).some((x) => defOf(state, x.id).triggers?.some((t) => cares(t, x.controller)))
    || state.players[p].graveyard.some((id) => defOf(state, id).triggers?.some((t) => t.zone && cares(t, p))));
}

/** Triggered abilities one chain may put on the stack; a mandatory loop past this simply stops. */
const MAX_CHAIN = 200;

/** Modes a trigger may still choose. */
function usableModes<T extends { idx: number }>(state: GameState, t: QueuedTrigger, usable: T[]): T[] {
  const used = [...(t.taken ?? []), ...(t.choose?.fresh ? findPermanent(state, t.source)?.perm.usedModes ?? [] : [])];
  return usable.filter((u) => !used.includes(u.idx));
}
export function describeTarget(state: GameState, viewer: PlayerId, id: string): string {
  if (id === 'p1' || id === 'p2') return id === viewer ? 'You' : 'Your opponent';
  const item = state.stack.find((x) => x.id === id);
  if (item) return `${defOf(state, item.card).name} (on the stack)`;
  const perm = findPermanent(state, id)?.perm;
  const name = defOf(state, id).name;
  if (perm) return `${name} (${perm.controller === viewer ? 'yours' : "opponent's"}${perm.tapped ? ', tapped' : ''})`;
  return `${name} (graveyard)`;
}

/**
 * Put queued triggers on the stack. Returns true if anything was put there or a choice is pending
 * (so the caller re-evaluates priority).
 */
export function flushTriggers(state: GameState, events: GameEvent[]): boolean {
  const q = state.triggerQueue;
  if (!q?.length) return false;
  let did = false;
  if ((state.chain ?? 0) >= MAX_CHAIN) {
    q.length = 0;
    return false;
  }
  while (q.length > 0) {
    // Active player's triggers go on the stack first, so the other player's resolve first.
    let i = q.findIndex((t) => (t.chosen.length > 0 && t.targets.length > 0) || (t.taken?.length ?? 0) > 0);
    if (i < 0) i = q.findIndex((t) => t.controller === state.activePlayer);
    if (i < 0) i = 0;
    const t = q[i]!;
    const def = lastDef(state, t.source);
    const colors: readonly Color[] = def.colors;
    if (t.modes) {
      const usable = t.modes.map((m, idx) => ({ m, idx })).filter(({ m }) => (m.targets ?? []).every((k) => (isQuery(k) && parseQuery(k).opt) || targetCandidates(state, t.controller, k, t.source, colors).length > 0));
      const left = usableModes(state, t, usable);
      if (t.choose && left.length === 0 && (t.taken?.length ?? 0) < t.choose.min) { q.splice(i, 1); continue; }
      if (t.choose) {
        const done = (t.taken?.length ?? 0) >= t.choose.min && (t.taken?.length ?? 0) > 0;
        const none = t.choose.min === 0 || done || left.length === 0;
        requestChoice(state, events, {
          player: t.controller, kind: 'option', purpose: 'triggerMode', prompt: `${def.name}: choose ${t.taken?.length ? 'another mode' : 'a mode'}.`,
          options: [...left.map(({ m }) => m.text), ...(none ? ['Nothing more'] : [])],
          resume: { effect: { kind: 'triggerMode', player: t.controller, indices: [...left.map((u) => u.idx), ...(none ? [-1] : [])] }, ctx: { controller: t.controller, targets: [] }, remaining: [], after: 'none' },
        });
        q.splice(i, 1); q.unshift(t);
        return true;
      }
      if (usable.length === 0) { q.splice(i, 1); continue; }
      requestChoice(state, events, {
        player: t.controller, kind: 'option', purpose: 'triggerMode', prompt: `${def.name}: choose one.`,
        options: usable.map(({ m }) => m.text),
        resume: { effect: { kind: 'triggerMode', player: t.controller, indices: usable.map((u) => u.idx) }, ctx: { controller: t.controller, targets: [] }, remaining: [], after: 'none' },
      });
      q.splice(i, 1); q.unshift(t);
      return true;
    }
    if (t.chosen.length < t.targets.length) {
      if (t.targets.some((k) => k.includes('"@'))) t.targets = t.targets.map((k, n) => (n === t.chosen.length ? bindRefs(k, { targets: t.chosen, subject: t.subject, subjectPlayer: t.subjectPlayer, mem: t.mem, paid: t.paid }) : k));
      const kind = t.targets[t.chosen.length]!;
      const ids = !slotOpen(state, t.controller, kind, t.source) ? [] : targetCandidates(state, t.controller, kind, t.source, colors).filter((id) => allowedNext(kind, t.chosen, id) && (!t.chosen[0] || tied(state, kind, t.chosen[0], id)));
      const upTo = t.upTo || (isQuery(kind) && parseQuery(kind).opt);
      if (ids.length === 0) {
        if (!upTo) { q.splice(i, 1); continue; }
        t.chosen.push('');
        continue;
      }
      if (ids.length === 1 && !upTo) { t.chosen.push(ids[0]!); continue; }
      const options = ids.slice(0, 50).map((id) => describeTarget(state, t.controller, id));
      requestChoice(state, events, {
        player: t.controller, kind: 'option', purpose: 'triggerTarget', prompt: `${def.name}: ${t.text}`,
        options: upTo ? [...options.slice(0, 49), 'No target'] : options,
        resume: {
          effect: { kind: 'triggerTarget', player: t.controller, ids: upTo ? [...ids.slice(0, 49), ''] : ids.slice(0, 50) },
          ctx: { controller: t.controller, targets: [] }, remaining: [], after: 'none',
        },
      });
      q.splice(i, 1); q.unshift(t);
      return true;
    }
    q.splice(i, 1);
    if (t.effects.length === 0) continue;
    const item: StackItem = {
      id: `s${state.nextStackId++}`, kind: 'ability', controller: t.controller, card: t.source, targets: t.chosen,
      abilityName: `${def.name}: ${t.text}`, effects: t.if ? [{ kind: 'cond', if: t.if, effects: t.effects }] : t.effects, targetKinds: t.targets,
      ...(t.subject ? { subject: t.subject } : {}), ...(t.subjectPlayer ? { subjectPlayer: t.subjectPlayer } : {}),
      ...(t.amount !== undefined ? { amount: t.amount } : {}), ...(t.chapter ? { chapter: true } : {}),
      ...(def.transforms ? { turned: findPermanent(state, t.source)?.perm.turned ?? 0 } : {}), ...(t.mem ? { mem: t.mem } : {}), ...(t.paid ? { paid: t.paid } : {}), ...(t.spell ? { spell: t.spell, ...castFacts(t.spell) } : {}),
    };
    state.stack.push(item);
    state.chain = (state.chain ?? 0) + 1;
    events.push({ type: 'abilityTriggered', player: t.controller, permanent: t.source, card: def.id, name: item.abilityName!, targets: t.chosen.filter(Boolean) });
    triggerWard(state, item);
    did = true;
  }
  if (did) {
    state.priority = state.activePlayer;
    state.consecutivePasses = 0;
  }
  return did;
}

/** Targets of one trigger differ, except where the text divides something among them. */
function allowedNext(kind: string, chosen: string[], id: string): boolean {
  const rep = isQuery(kind) ? parseQuery(kind).rep : undefined;
  if (!rep) return !chosen.includes(id);
  return chosen.includes(id) || new Set(chosen).size < rep;
}

/** Ward: counter a spell or ability an opponent aimed at the permanent unless they pay. */
export function triggerWard(state: GameState, item: StackItem): void {
  for (const id of new Set(item.targets)) {
    const perm = findPermanent(state, id)?.perm;
    if (!perm || perm.controller === item.controller) continue;
    const def = defOf(state, id);
    for (const pay of def.wardPay ?? []) queue(state, {
      controller: perm.controller, source: id, text: 'Ward', targets: [], chosen: [item.id], subjectPlayer: item.controller,
      effects: [{ kind: 'unless', who: 'triggerPlayer', pay, prompt: `Ward of ${def.name}: pay, or your spell or ability is countered?`, effects: [{ kind: 'counterSpell', target: 'chosen0' }] }],
    });
    for (const cost of [...(def.ward ? [def.ward] : []), ...paramsOf(keywordsOf(state, perm), 'ward')]) queue(state, {
      controller: perm.controller, source: id, text: `Ward ${cost}`, targets: [], chosen: [item.id],
      effects: [{ kind: 'counterUnlessPay', target: 'chosen0', amount: 0, cost }],
    });
  }
}
