// Keyword actions and other rules that belong to no larger family: exploit, enlist, soulbond, devour, tribute, amplify,
// ascend, suspect, earthbend, airbend, phasing, miracle, dredge, split second, abilities that watch one permanent, and
// "triggers an additional time". Everything here is plain state; nothing is stored while no such card is in play.
import type {
  AfterEffect, CardDef, CastExtra, ChoiceEffect, Color2, Cond, StackItem, Effect, EffectCtx, EntryChoice, GameEvent, GameState, ManaColor, Permanent, PlayerId, Query, RuleStatic, R2Effect, R2Op, TargetKind, TriggerDef, TriggerEvent,
} from './types.js';
import { checkCond, defOf, effectivePower, effectiveToughness, evalAmt, findPermanent, hasKeyword, isQuery, keywordsOf, permMatchesKind, opponentOf, parseQuery, permMatches, permsMatching, sumStatic, valueOf } from './core.js';
import { objectId, putCounters } from './amounts.js';
import { FACE_DOWN, turnFaceUp } from './castways.js';
import {
  attachPermanent, drawCards, movePermToZone, putCardOntoBattlefield, refs, requestChoice, resolvePermanentTargets, resolvePlayerTargets, sacrificePermanent, setPool, tapPerm,
} from './effects.js';
import { CREATURE_TYPES } from './creature-types.js';
import { lastDef, refreshDerived } from './layers.js';
import { addNamedCounters, endAnimation } from './walkers.js';
import { graveyardOf } from './replace.js';
import { nextRandom } from './rng.js';
import { hasRule, protectsFrom } from './rules.js';

const PLAYERS = ['p1', 'p2'] as const;
export const R2_EFFECTS = [
  'playMem', 'repeat', 'lifeBecomes', 'growOwn', 'attachTo', 'countUse', 'turnOver', 'chooseNumber',
  'exploit', 'keywordDone', 'gainHonor', 'veil', 'pairUp', 'enlistTap', 'suspect', 'earthbend', 'empowerJace', 'combatMana', 'watchFor', 'airbend', 'phaseOut', 'dredgeDraw', 'endTurn', 'sacrificeAnyNumber',
  'chooseFromSide', 'keepSome',
  'asIf', 'setMe', 'encode', 'paradigm', 'castCopyOf', 'dropCopy', 'lookFaceDown', 'newTargets', 'timeTravel',
] as const;
export const isR2Effect = (e: Effect): e is R2Effect => (R2_EFFECTS as readonly string[]).includes(e.kind);

const isCreature = (state: GameState, p: Permanent): boolean => defOf(state, p.id).cardTypes.includes('creature');
const nameOf = (state: GameState, id: string | undefined): string => (id && state.cardOf[id] ? defOf(state, id).name : 'It');

/** Something with a name was done: exploiting, enlisting, bending... */
export function keywordEvent(events: GameEvent[], player: PlayerId, name: string, permanentId?: string, other?: string, amount?: number): void {
  events.push({ type: 'keywordAction', player, name, ...(permanentId ? { permanentId } : {}), ...(other ? { other } : {}), ...(amount !== undefined ? { amount } : {}) });
}

// ---------------------------------------------------------------------------
// Soulbond
// ---------------------------------------------------------------------------

/** The creature this one is paired with, as long as one player controls both. */
export function partnerOf(state: GameState, perm: Permanent): Permanent | undefined {
  if (!perm.paired) return undefined;
  const other = findPermanent(state, perm.paired)?.perm;
  return other && other.paired === perm.id && other.controller === perm.controller && isCreature(state, other) && isCreature(state, perm) ? other : undefined;
}

const readValue = (state: GameState, x: Permanent, of: 'power' | 'toughness' | 'mv', printed = false): number => valueOf(state, x, of, printed);

/** Fields of a query this file adds. */
export function r2PermMatch(state: GameState, perm: Permanent, q: Query, player: PlayerId, sourceId: string | undefined, printed: boolean): boolean {
  if (q.any && !q.any.some((x) => permMatches(state, perm, x, player, sourceId, printed))) return false;
  if (q.sizemin !== undefined || q.sizemax !== undefined) {
    const n = readValue(state, perm, 'power', printed) + readValue(state, perm, 'toughness', printed);
    if (n < (q.sizemin ?? -Infinity) || n > (q.sizemax ?? Infinity)) return false;
  }
  if (q.kin) {
    const from = sourceId && state.cardOf[sourceId] ? defOf(state, sourceId) : undefined;
    if (!from || !related(from, defOf(state, perm.id), q.kin)) return false;
  }
  if (q.id && !q.id.includes(perm.id)) return false;
  if (q.nid?.includes(perm.id)) return false;
  if (q.hostq) { const host = perm.attachedTo ? findPermanent(state, perm.attachedTo)?.perm : undefined; if (!host || !permMatches(state, host, q.hostq, player, sourceId, printed)) return false; }
  if (q.lim) for (const l of q.lim) {
    const n = evalAmt(state, l.a, { controller: player, ...(sourceId ? { sourceId } : {}) }, printed), v = readValue(state, perm, l.of, printed);
    if ((l.cmp !== 'min' && v > n) || (l.cmp !== 'max' && v < n)) return false;
  }
  if (q.tox && !(defOf(state, perm.id).toxic ?? 0)) return false;
  if (q.dealt && !state.turnFacts?.dealers?.includes(perm.id)) return false;
  if (q.allc !== undefined && (defOf(state, perm.id).colors.length === 5) !== q.allc) return false;
  if (q.uneven && readValue(state, perm, 'power', printed) === readValue(state, perm, 'toughness', printed)) return false;
  if (q.tough && readValue(state, perm, 'toughness', printed) <= readValue(state, perm, 'power', printed)) return false;
  if (q.bpow !== undefined && (defOf(state, perm.id).power ?? 0) !== q.bpow) return false;
  if (q.byme && !(sourceId && state.turnFacts?.hurtBy?.[perm.id]?.includes(sourceId))) return false;
  if (q.peak) {
    const { peak, ...rest } = q;
    const all = PLAYERS.flatMap((p) => state.players[p].battlefield).filter((x) => permMatches(state, x, rest, player, sourceId, printed)).map((x) => readValue(state, x, peak.of, printed));
    if (readValue(state, perm, peak.of, printed) !== (peak.how === 'max' ? Math.max(...all) : Math.min(...all))) return false;
  }
  if (q.susp && !perm.marks?.suspected) return false;
  if (q.pair) {
    const me = sourceId ? findPermanent(state, sourceId)?.perm : undefined;
    const other = me && partnerOf(state, me);
    if (!other || (perm.id !== me.id && perm.id !== other.id)) return false;
  }
  if (q.unpaired && partnerOf(state, perm)) return false;
  return true;
}

function related(a: CardDef, b: CardDef, how: 'type' | 'color' | 'card' | 'name'): boolean {
  if (how === 'name') return a.name === b.name;
  if (how === 'color') return a.colors.some((c) => b.colors.includes(c));
  if (how === 'card') return a.cardTypes.some((t) => b.cardTypes.includes(t));
  const kinds = (d: CardDef): Set<string> => new Set(d.subtypes.filter((s) => CREATURE_TYPES.includes(s)));
  const x = kinds(a), y = kinds(b), ax = a.keywords.includes('changeling'), bx = b.keywords.includes('changeling');
  return (ax && (bx || y.size > 0)) || (bx && x.size > 0) || [...x].some((s) => y.has(s));
}

// ---------------------------------------------------------------------------
// Choices as a permanent enters
// ---------------------------------------------------------------------------

type R2Entry = Extract<EntryChoice, { c: 'devour' | 'amplify' | 'tribute' | 'unleash' | 'readAhead' }>;
export const isR2Entry = (w: EntryChoice): w is R2Entry => ['devour', 'amplify', 'tribute', 'unleash', 'readAhead'].includes(w.c);

/** Ask (or settle at once) one of these choices. True while an answer is awaited. */
export function askR2Entry(state: GameState, perm: Permanent, what: R2Entry, events: GameEvent[]): boolean {
  const me = perm.controller;
  const name = nameOf(state, perm.id);
  const ask = (player: PlayerId, opts: Omit<Parameters<typeof requestChoice>[2], 'resume' | 'player'>): true => {
    requestChoice(state, events, { ...opts, player, resume: { effect: { kind: 'r2', player, op: { op: 'entry', what, perm: perm.id } }, ctx: { controller: me, sourceId: perm.id, targets: [] }, remaining: [], after: 'none' } });
    return true;
  };
  switch (what.c) {
    case 'devour': {
      const ids = permsMatching(state, what.q, me, perm.id).filter((x) => x.controller === me && x.id !== perm.id).map((x) => x.id);
      return ids.length > 0 && ask(me, { kind: 'cards', purpose: 'devour', zone: 'battlefield', prompt: `${name}: sacrifice any number of these. It enters with ${what.n} +1/+1 counters for each.`, candidates: refs(state, ids), min: 0, max: ids.length });
    }
    case 'amplify': {
      const own = defOf(state, perm.id);
      const kinds = own.subtypes;
      const ids = state.players[me].hand.filter((id) => { const d = defOf(state, id); return d.cardTypes.includes('creature') && (d.keywords.includes('changeling') || own.keywords.includes('changeling') || d.subtypes.some((s) => kinds.includes(s))); });
      return ids.length > 0 && ask(me, { kind: 'cards', purpose: 'amplify', zone: 'hand', prompt: `${name}: reveal any number of these cards. It enters with ${what.n} +1/+1 counters for each.`, candidates: refs(state, ids), min: 0, max: ids.length });
    }
    case 'tribute': return ask(opponentOf(me), { kind: 'yesNo', purpose: 'tribute', prompt: `Tribute: put ${what.n} +1/+1 counters on ${name}? If you don't, its ability triggers.` });
    case 'unleash': return ask(me, { kind: 'yesNo', purpose: 'unleash', prompt: `Unleash: have ${name} enter with a +1/+1 counter? It can't block as long as it has one.` });
    case 'readAhead': return ask(me, { kind: 'option', purpose: 'readAhead', prompt: `${name}: choose the chapter to start with. Earlier chapters are skipped.`, options: Array.from({ length: what.last }, (_, i) => `Chapter ${i + 1}`) });
  }
}

function resolveR2Entry(state: GameState, perm: Permanent, what: R2Entry, answer: Answer, events: GameEvent[]): void {
  switch (what.c) {
    case 'devour': {
      const gone = answer.selected.map((id) => findPermanent(state, id)?.perm).filter((x): x is Permanent => !!x);
      for (const x of gone) sacrificePermanent(state, x, events);
      if (gone.length) (perm.counters ??= {}).devoured = gone.length;
      putCounters(state, perm, '+1', gone.length * (what.square ? gone.length : what.n), events);
      return;
    }
    case 'amplify':
      if (answer.selected.length) events.push({ type: 'cardsRevealed', player: perm.controller, cards: answer.selected.map((id) => state.cardOf[id] ?? id) });
      putCounters(state, perm, '+1', answer.selected.length * what.n, events);
      return;
    case 'tribute':
      if (answer.yes) { putCounters(state, perm, '+1', what.n, events); (perm.counters ??= {}).tribute = 1; }
      return;
    case 'unleash':
      if (answer.yes) putCounters(state, perm, '+1', 1, events);
      return;
    case 'readAhead': {
      const n = answer.option + 1;
      (perm.counters ??= {}).lore = n;
      events.push({ type: 'countReached', player: perm.controller, permanentId: perm.id, card: defOf(state, perm.id).id, name: 'lore', from: n - 1, to: n });
    }
  }
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

const JACE: CardDef = {
  id: 'token:Jace', name: 'Jace Token', manaCost: null, manaValue: 0, colors: ['U'], typeLine: 'Token Planeswalker - Jace', cardTypes: ['planeswalker'], supertypes: [], subtypes: ['Jace'],
  keywords: [], oracleText: '−1: Surveil 1.\n−3: Draw a card.', isToken: true, tokenColors: ['U'], loyalty: 0,
  activated: [
    { name: '−1: Surveil 1', cost: { loyalty: -1 }, sorcery: true, effects: [{ kind: 'scry', player: 'you', count: 1, surveil: true }] },
    { name: '−3: Draw a card', cost: { loyalty: -3 }, sorcery: true, effects: [{ kind: 'draw', player: 'you', count: 1 }] },
  ],
};

interface Answer { selected: string[]; yes: boolean; option: number }

/** An emblem-like holder for an ability that watches one permanent ("when that creature dies this turn"). */
function watch(state: GameState, player: PlayerId, perm: Permanent, e: Extract<R2Effect, { kind: 'watchFor' }>, from: string | undefined): void {
  const cardId = `watch:${perm.id}:${from ?? ''}:${e.text}`;
  const q = `q:${JSON.stringify({ id: [perm.id] })}` as const;
  // "Sacrifice this creature" means the permanent whose ability set up the watch.
  const triggers = JSON.parse(JSON.stringify(e.triggers).replaceAll('"target":"self"', `"target":${JSON.stringify(`q:${JSON.stringify({ id: [from ?? ''] })}`)}`)) as TriggerDef[];
  const src = from ? state.cardDefs[state.cardOf[from] ?? ''] : undefined;
  state.cardDefs[cardId] ??= {
    id: cardId, name: src?.name ?? 'Effect', manaCost: null, manaValue: 0, colors: src?.colors ?? [], typeLine: 'Effect', cardTypes: [], supertypes: [], subtypes: [], keywords: [], oracleText: e.text, isToken: true,
    ...(src ? { art: src.art ?? src.id } : {}), triggers: triggers.map((t): TriggerDef => (t.other === 'q:{"id":[]}' ? { ...t, other: q } : { ...t, who: q })),
  };
  const id = `k${state.nextInstance++}`;
  state.cardOf[id] = cardId;
  (state.players[player].emblems ??= []).push({
    id, owner: player, controller: player, tapped: false, summoningSick: false, enteredTurn: state.turn, damage: 0, plus1Counters: 0, attachments: [], watches: perm.id,
    ...(e.until ? { lasting: { card: cardId, until: e.until === 'endOfTurn' ? 'endOfTurn' : player } } : {}),
  });
}

/** Watchers whose permanent has left are done. */
export function dropWatchers(state: GameState): void {
  for (const p of PLAYERS) {
    const ps = state.players[p];
    if (!ps.emblems?.some((x) => x.watches)) continue;
    ps.emblems = ps.emblems.filter((x) => !x.watches || findPermanent(state, x.watches));
    if (!ps.emblems.length) delete ps.emblems;
  }
}

export function runR2Effect(state: GameState, ctx: EffectCtx, e: R2Effect, remaining: Effect[], after: AfterEffect, events: GameEvent[]): Effect[] | null {
  const me = ctx.controller;
  const targets = (t: string): Permanent[] => resolvePermanentTargets(state, ctx, t);
  const ask = (player: PlayerId, op: R2Op, opts: Omit<Parameters<typeof requestChoice>[2], 'resume' | 'player'>): null => {
    requestChoice(state, events, { ...opts, player, resume: { effect: { kind: 'r2', player, op }, ctx, remaining, after } });
    return null;
  };
  switch (e.kind) {
    case 'exploit': {
      const ids = state.players[me].battlefield.filter((x) => isCreature(state, x)).map((x) => x.id);
      if (!ids.length) return [];
      return ask(me, { op: 'exploit' }, { kind: 'cards', purpose: 'exploit', zone: 'battlefield', prompt: `Exploit: you may sacrifice a creature.`, candidates: refs(state, ids), min: 0, max: 1 });
    }
    case 'keywordDone':
      keywordEvent(events, me, e.name, e.of === 'none' ? undefined : ctx.sourceId, undefined, ctx.amount);
      return [];
    case 'gainHonor':
      checkHonors(state, me, [e.name]);
      return [];
    case 'veil': {
      const ids = (ctx.mem ?? []).filter((id) => PLAYERS.some((p) => state.players[p].exile.includes(id)));
      for (const id of ids) (state.veiled ??= {})[id] = me;
      const moved = ids.length ? events.filter((x): x is Extract<GameEvent, { type: 'cardsMoved' }> => x.type === 'cardsMoved' && x.to === 'exile').at(-1) : undefined;
      if (moved) moved.faceDown = true;
      return [];
    }
    case 'pairUp': {
      const self = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
      if (!self || self.controller !== me || !isCreature(state, self) || partnerOf(state, self)) return [];
      const free = state.players[me].battlefield.filter((x) => x.id !== self.id && isCreature(state, x) && !partnerOf(state, x) && (!e.other || x.id === ctx.subject));
      if (!free.length) return [];
      return ask(me, { op: 'pairUp' }, { kind: 'cards', purpose: 'pairUp', zone: 'battlefield', prompt: `Soulbond: you may pair ${nameOf(state, self.id)} with another unpaired creature.`, candidates: refs(state, free.map((x) => x.id)), min: 0, max: 1 });
    }
    case 'enlistTap': {
      const ids = state.players[me].battlefield.filter((x) => x.id !== ctx.sourceId && isCreature(state, x) && !x.tapped && !state.combat?.attackers.includes(x.id) && (!x.summoningSick || hasKeyword(state, x, 'haste'))).map((x) => x.id);
      if (!ids.length) return [];
      return ask(me, { op: 'enlist' }, { kind: 'cards', purpose: 'enlist', zone: 'battlefield', prompt: `Enlist: you may tap a nonattacking creature to add its power to ${nameOf(state, ctx.sourceId)}'s until end of turn.`, candidates: refs(state, ids), min: 0, max: 1 });
    }
    case 'suspect':
      for (const perm of targets(e.target)) {
        if (e.off) { if (perm.marks?.suspected) delete perm.marks.suspected; } else if (isCreature(state, perm)) (perm.marks ??= {}).suspected = 1;
      }
      return [];
    case 'earthbend': {
      const n = Math.max(0, e.count * evalAmt(state, e.per, ctx));
      for (const perm of targets(e.target)) {
        return [
          { kind: 'animate', target: e.target, power: 0, toughness: 0, keywords: ['haste'], duration: 'permanent' },
          { kind: 'addCounters', target: e.target, count: n },
          { kind: 'watchFor', target: e.target, text: `When ${nameOf(state, perm.id)} dies or is exiled, return it to the battlefield tapped.`, triggers: [{ on: 'leaves', dest: ['graveyard', 'exile'], effects: [{ kind: 'place', what: 'subject', to: 'battlefield', how: { tapped: true } }], text: 'Return it to the battlefield tapped' }] },
          { kind: 'keywordDone', name: 'earthbend', of: 'none' },
        ];
      }
      return [];
    }
    case 'empowerJace': {
      const n = Math.max(0, e.count * evalAmt(state, e.per, ctx));
      const own = (): Permanent[] => state.players[me].battlefield.filter((x) => x.isToken && defOf(state, x.id).subtypes.includes('Jace'));
      if (!own().length) {
        state.cardDefs[JACE.id] ??= JACE;
        const id = `k${state.nextInstance++}`;
        state.cardOf[id] = JACE.id;
        putCardOntoBattlefield(state, id, me, { events, reason: 'token' });
        events.push({ type: 'tokenCreated', player: me, permanentId: id, card: JACE.id });
      }
      const all = own();
      if (all.length > 1) return ask(me, { op: 'empower', n }, { kind: 'cards', purpose: 'empower', zone: 'battlefield', prompt: `Empower: choose a Jace token to get ${n} loyalty counters.`, candidates: refs(state, all.map((x) => x.id)), min: 1, max: 1 });
      if (all[0]) putCounters(state, all[0], 'loyalty', n, events);
      keywordEvent(events, me, 'empower');
      return [];
    }
    case 'combatMana': {
      const n = Math.max(0, evalAmt(state, e.per, ctx));
      const units: Color2[] = Array.from({ length: n }, () => e.mana).flat();
      if (!units.length) return [];
      const ps = state.players[me];
      setPool(state, me, [...(ps.mana ?? []), ...units]);
      (ps.manaKept ??= []).push(...units.map((c) => ({ c, until: e.until })));
      return [];
    }
    case 'asIf': {
      const list = resolvePlayerTargets(state, ctx, e.player).sort((a, b) => Number(b === state.activePlayer) - Number(a === state.activePlayer));
      if (!list.length) return [];
      return [...list.flatMap((id): Effect[] => [{ kind: 'setMe', id }, ...e.effects]), { kind: 'setMe', id: me, ...(ctx.mem ? { mem: ctx.mem } : {}) }];
    }
    case 'setMe':
      ctx.controller = e.id;
      if (e.mem) ctx.mem = e.mem; else delete ctx.mem;
      return [];
    case 'encode': case 'paradigm': {
      // The card has just gone to its owner's graveyard; a copy of the spell has none.
      const id = ctx.card;
      const p = id ? PLAYERS.find((x) => state.players[x].graveyard.includes(id)) : undefined;
      const on = e.kind === 'encode' ? ctx.mem?.map((x) => findPermanent(state, x)?.perm).find(Boolean) : undefined;
      if (!id || !p || (e.kind === 'encode' && !on)) return [];
      const ps = state.players[p];
      ps.graveyard.splice(ps.graveyard.lastIndexOf(id), 1);
      ps.exile.push(id);
      const card = state.cardOf[id]!;
      const name = defOf(state, id).name;
      events.push({ type: 'cardsMoved', player: p, cards: [card], from: 'graveyard', to: 'exile', count: 1 });
      if (on) {
        const text = `Whenever it deals combat damage to a player, you may cast a copy of ${name} without paying its mana cost.`;
        watch(state, me, on, { kind: 'watchFor', target: 'mem', text, triggers: [{ on: 'combatDamagePlayer', text, effects: [{ kind: 'asIf', player: 'controllerOfSubject', effects: [{ kind: 'castCopyOf', id }] }] }] }, id);
        return [];
      }
      const text = `At the beginning of each of your first main phases, you may cast a copy of ${name} without paying its mana cost.`;
      if (state.players[me].emblems?.some((x) => defOf(state, x.id).oracleText === text)) return [];
      return [{ kind: 'emblem', text, triggers: [{ on: 'main1', player: 'you', text, effects: [{ kind: 'castCopyOf', id }] }] }];
    }
    case 'castCopyOf': {
      const real = PLAYERS.some((p) => state.players[p].exile.includes(e.id)) ? state.cardOf[e.id] : undefined;
      if (!real) return [];
      const id = `f${state.nextInstance++}`;
      state.cardOf[id] = real;
      state.players[me].exile.push(id);
      return [{ kind: 'castNow', id, cost: '' }, { kind: 'dropCopy', id }];
    }
    case 'newTargets': {
      const id = e.target === 'subject' ? ctx.subject : ctx.targets[0];
      const item = state.stack.find((x) => x.id === id);
      return item?.targets.length ? [{ kind: 'retarget', item: item.id, slot: 0, by: me, ...(e.must ? { must: true } : {}) }] : [];
    }
    case 'lookFaceDown':
      for (const perm of e.target ? targets(e.target) : []) if (perm.faceDown && !perm.seenBy?.includes(me)) (perm.seenBy ??= []).push(me);
      return [];
    case 'timeTravel': {
      const ps = state.players[me];
      const ids = e.ids ?? [...ps.battlefield.filter((x) => (x.counters?.time ?? 0) > 0).map((x) => x.id), ...ps.exile.filter((x) => ps.aside?.[x]?.how === 'suspended')];
      if (!ids[0]) return [];
      const at = findPermanent(state, ids[0])?.perm;
      return ask(me, { op: 'timeTravel', ids }, { kind: 'option', purpose: 'timeTravel', prompt: `Time travel: ${nameOf(state, ids[0])} has ${at ? at.counters?.time ?? 0 : ps.aside?.[ids[0]]?.time ?? 0} time counters.`, options: ['Leave it', 'Add a time counter', 'Remove a time counter'] });
    }
    case 'dropCopy': {
      const at = state.players[me].exile.indexOf(e.id);
      if (at >= 0) { state.players[me].exile.splice(at, 1); delete state.cardOf[e.id]; }
      const item = state.stack.find((x) => x.kind === 'spell' && x.card === e.id);
      if (item) item.copy = true;
      return [];
    }
    case 'watchFor':
      for (const perm of targets(e.target)) watch(state, me, perm, e, ctx.sourceId ?? ctx.card);
      return [];
    case 'airbend': {
      let any = false;
      for (const perm of targets(e.target)) {
        const moved = movePermToZone(state, perm.id, 'exile', events, { reason: 'exile' });
        any = true;
        if (moved && !moved.wasToken && moved.to === 'exile') (state.players[moved.owner].playable ??= []).push({ id: perm.id, until: 1e9, castOnly: true, cost: '{2}' });
      }
      if (any) keywordEvent(events, me, 'airbend');
      return [];
    }
    case 'phaseOut':
      for (const perm of targets(e.target)) phaseOut(state, perm);
      return [];
    case 'dredgeDraw': {
      const p = e.id;
      const ways = dredgers(state, p);
      if (!ways.length) { drawCards(state, p, 1, events, e.step); return []; }
      return ask(p, { op: 'dredge', ids: ways, ...(e.step ? { step: true } : {}) }, {
        kind: 'option', purpose: 'dredge', prompt: 'You would draw a card.', options: ['Draw a card', ...ways.map((id) => `Dredge ${defOf(state, id).dredge}: mill ${defOf(state, id).dredge} and return ${nameOf(state, id)} to hand`)],
      });
    }
    case 'endTurn':
      for (const item of state.stack.splice(0)) {
        if (item.kind !== 'spell' || item.copy) continue;
        state.players[item.owner ?? item.controller].exile.push(item.card);
        events.push({ type: 'cardsMoved', player: item.owner ?? item.controller, cards: [state.cardOf[item.card] ?? item.card], from: 'stack', to: 'exile', count: 1 });
      }
      // The spell that says so is exiled as well.
      if (ctx.card) for (const p of PLAYERS) {
        const at = state.players[p].graveyard.indexOf(ctx.card);
        if (at >= 0) { state.players[p].graveyard.splice(at, 1); state.players[p].exile.push(ctx.card); }
      }
      delete state.triggerQueue;
      state.turnEnding = true;
      return [];
    case 'playMem': {
      const id = (ctx.mem ?? []).find((x) => PLAYERS.some((p) => state.players[p].exile.includes(x)));
      if (!id) return [];
      if (!defOf(state, id).cardTypes.includes('land')) return [{ kind: 'castFree', from: 'mem', count: 1 }];
      if (landBlock(state, me)) return [];
      return ask(me, { op: 'playLand', id }, { kind: 'yesNo', purpose: 'playLand', prompt: `Play ${nameOf(state, id)}?` });
    }
    case 'repeat': {
      const n = Math.min(50, Math.max(0, evalAmt(state, e.times, ctx)));
      return Array.from({ length: n }, () => e.effects).flat();
    }
    case 'lifeBecomes': {
      const all = resolvePlayerTargets(state, ctx, e.player).map((p) => ({ p, n: evalAmt(state, e.a, { ...ctx, subjectPlayer: p }) }));
      return all.map(({ p, n }): Effect => ({ kind: 'setLife', player: p === me ? 'you' : 'opponent', amount: n }));
    }
    case 'growOwn':
      for (const perm of targets(e.target)) {
        const by = e.by ?? 1;
        const power = e.power ? effectivePower(state, perm) * by : 0, toughness = e.toughness ? effectiveToughness(state, perm) * by : 0;
        if (power || toughness) (perm.modifiers ??= []).push({ power, toughness, expires: 'endOfTurn' });
      }
      return [];
    case 'attachTo': {
      const to = targets(e.to)[0];
      if (to) for (const perm of targets(e.what)) if (perm.attachedTo !== to.id && canAttach(state, perm, to)) attachPermanent(state, perm, to, events);
      return [];
    }
    case 'countUse': {
      const uses = ((state.turnFacts ??= {}).uses ??= {});
      const key = `${ctx.sourceId ?? ''}|${e.key}`;
      uses[key] = (uses[key] ?? 0) + 1;
      return [];
    }
    case 'turnOver':
      for (const perm of targets(e.target)) {
        if (!e.up) { turnFaceDown(state, perm); continue; }
        const real = perm.trueCard ? state.cardDefs[perm.trueCard] : undefined;
        // A face-down instant or sorcery card is only revealed.
        if (real && real.cardTypes.some((t) => t === 'instant' || t === 'sorcery')) { events.push({ type: 'cardsRevealed', player: perm.controller, cards: [real.id] }); continue; }
        turnFaceUp(state, perm, events);
      }
      return [];
    case 'chooseNumber':
      return ask(me, { op: 'number', min: e.min, effects: e.effects }, { kind: 'option', purpose: 'number', prompt: e.prompt, options: Array.from({ length: e.max - e.min + 1 }, (_, i) => String(e.min + i)) });
    case 'sacrificeAnyNumber': {
      const p = resolvePlayerTargets(state, ctx, e.player ?? 'you')[0];
      if (!p) return [];
      const ids = permsMatching(state, e.q, p, ctx.sourceId).filter((x) => x.controller === p).map((x) => x.id);
      const max = Math.min(ids.length, e.max ?? ids.length);
      ctx.paid = [];
      if (!max) return e.otherwise ?? [];
      return ask(p, { op: 'sacMany', then: e.then ?? [], otherwise: e.otherwise ?? [], ...(e.power !== undefined ? { power: e.power } : {}) }, { kind: 'cards', purpose: 'sacMany', zone: 'battlefield', prompt: e.prompt, candidates: refs(state, ids), min: 0, max });
    }
    case 'chooseFromSide': {
      const who = resolvePlayerTargets(state, ctx, e.who ?? 'you')[0];
      if (!who) return [];
      const ids = permsMatching(state, e.q, me, ctx.sourceId).filter((x) => !e.side || resolvePlayerTargets(state, ctx, e.side).includes(x.controller)).map((x) => x.id);
      ctx.mem = [];
      if (!ids.length) return [];
      const max = Math.min(ids.length, e.max ?? 1), min = Math.min(ids.length, e.min ?? max);
      if (e.random) { ctx.mem = [ids[Math.floor(nextRandom(state) * ids.length)]!]; return []; }
      if (ids.length === min) { ctx.mem = ids; return []; }
      return ask(who, { op: 'pickMem' }, { kind: 'cards', purpose: 'pick', zone: 'battlefield', prompt: e.prompt, candidates: refs(state, ids), min, max });
    }
    case 'keepSome': {
      const p = resolvePlayerTargets(state, ctx, e.player)[0];
      if (!p) return [];
      const rest = resolvePlayerTargets(state, ctx, e.player).slice(1).map((x): Effect => ({ ...e, player: x === me ? 'you' : 'opponent' }));
      const ids = permsMatching(state, e.q, me, ctx.sourceId).filter((x) => x.controller === p).map((x) => x.id);
      if (e.power !== undefined) {
        const total = ids.reduce((sum, id) => sum + Math.max(0, effectivePower(state, findPermanent(state, id)!.perm)), 0);
        if (total <= e.power) return rest;
        remaining.unshift(...rest);
        return ask(p, { op: 'keep', ids, power: e.power }, { kind: 'cards', purpose: 'keep', zone: 'battlefield', prompt: `Choose creatures to keep with total power ${e.power} or less; you sacrifice the rest.`, candidates: refs(state, ids), min: 0, max: ids.length });
      }
      const n = Math.max(0, e.count * evalAmt(state, e.per, ctx));
      if (ids.length <= n) return rest;
      if (n === 0) { for (const id of ids) { const x = findPermanent(state, id)?.perm; if (x) sacrificePermanent(state, x, events); } return rest; }
      remaining.unshift(...rest);
      return ask(p, { op: 'keep', ids }, { kind: 'cards', purpose: 'keep', zone: 'battlefield', prompt: `Choose ${n} to keep; you sacrifice the rest.`, candidates: refs(state, ids), min: n, max: n });
    }
  }
}

/** Take in an answer; returns effects to run before the rest. */
export function answerR2Choice(state: GameState, ctx: EffectCtx, effect: ChoiceEffect, action: { selected?: string[]; yes?: boolean; option?: number }, events: GameEvent[]): Effect[] {
  if (effect.kind !== 'r2') return [];
  const answer: Answer = { selected: action.selected ?? [], yes: action.yes === true, option: action.option ?? 0 };
  const { op } = effect;
  const perm = (id: string | undefined): Permanent | undefined => (id ? findPermanent(state, id)?.perm : undefined);
  switch (op.op) {
    case 'entry': {
      const x = perm(op.perm);
      if (x && isR2Entry(op.what)) resolveR2Entry(state, x, op.what, answer, events);
      return [];
    }
    case 'number':
      ctx.amount = op.min + answer.option;
      return op.effects;
    case 'playLand': {
      const owner = PLAYERS.find((p) => state.players[p].exile.includes(op.id));
      if (!answer.yes || !owner) return [];
      const { exile } = state.players[owner];
      exile.splice(exile.indexOf(op.id), 1);
      state.players[effect.player].landsPlayedThisTurn++;
      putCardOntoBattlefield(state, op.id, effect.player, { events, reason: 'land', owner });
      return [];
    }
    case 'exploit': {
      const x = perm(answer.selected[0]);
      if (!x) return [];
      ctx.paid = [x.id];
      sacrificePermanent(state, x, events);
      keywordEvent(events, ctx.controller, 'exploit', ctx.sourceId, x.id);
      return [];
    }
    case 'pairUp': {
      const self = perm(ctx.sourceId), x = perm(answer.selected[0]);
      if (!self || !x) return [];
      self.paired = x.id;
      x.paired = self.id;
      refreshDerived(state);
      keywordEvent(events, ctx.controller, 'pair', self.id, x.id);
      return [];
    }
    case 'enlist': {
      const self = perm(ctx.sourceId), x = perm(answer.selected[0]);
      if (!x) return [];
      const n = Math.max(0, effectivePower(state, x));
      tapPerm(state, x, events);
      if (self) (self.modifiers ??= []).push({ power: n, toughness: 0, expires: 'endOfTurn' });
      keywordEvent(events, ctx.controller, 'enlist', ctx.sourceId, x.id);
      return [];
    }
    case 'empower': {
      const x = perm(answer.selected[0]);
      if (x) putCounters(state, x, 'loyalty', op.n, events);
      keywordEvent(events, ctx.controller, 'empower');
      return [];
    }
    case 'dredge': {
      const id = op.ids[answer.option - 1];
      const ps = state.players[effect.player];
      const n = id ? defOf(state, id).dredge ?? 0 : 0;
      if (!id || !ps.graveyard.includes(id) || ps.library.length < n) { drawCards(state, effect.player, 1, events, op.step); return []; }
      const milled = ps.library.splice(0, n);
      for (const c of milled) graveyardOf(state, effect.player, c).push(c);
      events.push({ type: 'cardsMoved', player: effect.player, cards: milled.map((c) => state.cardOf[c] ?? c), from: 'library', to: 'graveyard', count: milled.length });
      ps.graveyard.splice(ps.graveyard.indexOf(id), 1);
      ps.hand.push(id);
      events.push({ type: 'cardsMoved', player: effect.player, cards: [state.cardOf[id] ?? id], from: 'graveyard', to: 'hand', count: 1 });
      return [];
    }
    case 'sacMany': {
      const gone = answer.selected.map(perm).filter((x): x is Permanent => !!x);
      if (op.power !== undefined && gone.reduce((n, x) => n + Math.max(0, effectivePower(state, x)), 0) < op.power) return op.otherwise;
      if (!gone.length) return op.otherwise;
      ctx.paid = gone.map((x) => x.id);
      for (const x of gone) sacrificePermanent(state, x, events);
      return op.then;
    }
    case 'pickMem':
      ctx.mem = answer.selected;
      return [];
    case 'timeTravel': {
      const [id, ...more] = op.ids;
      if (answer.option > 0) {
        const x = perm(id);
        const by = answer.option === 1 ? 1 : -1;
        const aside = state.players[effect.player].aside?.[id!];
        if (x) { if (by > 0) putCounters(state, x, 'time', 1, events); else addNamedCounters(state, x, 'time', -1); } else if (aside) {
          aside.time = Math.max(0, (aside.time ?? 0) + by);
          if (aside.time === 0) { delete state.players[effect.player].aside![id!]; return [{ kind: 'castNow', id: id!, haste: true }, { kind: 'timeTravel', ids: more }]; }
        }
      }
      return [{ kind: 'timeTravel', ids: more }];
    }
    case 'keep':
      if (op.power !== undefined) {
        let left = op.power;
        answer.selected = answer.selected.filter((id) => { const x = perm(id); const v = x ? Math.max(0, effectivePower(state, x)) : 0; if (v > left) return false; left -= v; return true; });
      }
      for (const id of op.ids) if (!answer.selected.includes(id)) { const x = perm(id); if (x) sacrificePermanent(state, x, events); }
      return [];
  }
}

// ---------------------------------------------------------------------------
// Ascend and storied
// ---------------------------------------------------------------------------

const EARNED: Record<string, (state: GameState, p: PlayerId) => boolean> = {
  blessing: (state, p) => state.players[p].battlefield.length >= 10,
  story: (state, p) => state.players[p].battlefield.filter((x) => { const d = defOf(state, x.id); return d.cardTypes.includes('artifact') || d.supertypes.includes('legendary') || d.subtypes.includes('Saga'); }).length >= 3,
};

function checkHonors(state: GameState, p: PlayerId, names: readonly string[]): boolean {
  let got = false;
  for (const name of names) if (!state.players[p].honors?.includes(name) && EARNED[name]?.(state, p)) { (state.players[p].honors ??= []).push(name); got = true; }
  return got;
}

/** Part of the state-based checks: permanents with ascend or storied give their designation as soon as it is earned. */
export function r2StateChecks(state: GameState): boolean {
  let changed = false;
  for (const p of PLAYERS) {
    const names = new Set<string>();
    for (const x of state.players[p].battlefield) { const k = defOf(state, x.id).keywords; if (k.includes('ascend')) names.add('blessing'); if (k.includes('storied')) names.add('story'); }
    if (names.size && checkHonors(state, p, [...names])) changed = true;
  }
  if (state.veiled) {
    for (const id of Object.keys(state.veiled)) if (!PLAYERS.some((p) => state.players[p].exile.includes(id))) delete state.veiled[id];
    if (!Object.keys(state.veiled).length) delete state.veiled;
  }
  if (changed) refreshDerived(state);
  return changed;
}

// ---------------------------------------------------------------------------
// Mana that lasts, split second, extra triggers, miracle, dredge
// ---------------------------------------------------------------------------

/** Empty the mana pools as a step ends, except mana that lasts longer. `leaving`: the step that ends. */
export function emptyPools(state: GameState, leaving: string): void {
  if (leaving === 'main2' || leaving === 'endCombat') for (const p of PLAYERS) {
    const ps = state.players[p];
    if (ps.playable?.some((x) => x.tillEnd) && leaving === 'main2') ps.playable = ps.playable.filter((x) => !x.tillEnd || x.until > state.turn);
  }
  for (const p of PLAYERS) {
    const ps = state.players[p];
    const pool = ps.mana ?? [];
    delete ps.mana;
    if (!ps.manaKept) continue;
    const kept: { c: Color2; until: 'endCombat' | 'turn' }[] = [];
    const left = [...pool];
    for (const m of ps.manaKept) {
      const at = left.indexOf(m.c);
      if (at < 0) continue;
      left.splice(at, 1);
      if (m.until === 'endCombat' && (leaving === 'endCombat' || leaving === 'main2' || leaving === 'end')) continue;
      kept.push(m);
    }
    if (kept.length) { ps.mana = kept.map((m) => m.c); ps.manaKept = kept; } else delete ps.manaKept;
  }
}

/** Cards in hand that could have others from the same hand spliced onto them, with those as optional costs. */
export function spliceHands(state: GameState): Record<string, CardDef> | undefined {
  let out: Record<string, CardDef> | undefined;
  const plain = (id: string): CardDef | undefined => state.cardDefs[state.cardOf[id] ?? ''];
  for (const p of PLAYERS) {
    const { hand } = state.players[p];
    const with_ = hand.filter((id) => plain(id)?.cast?.splice);
    if (!with_.length) continue;
    for (const id of hand) {
      const def = plain(id);
      if (!def || !def.cardTypes.some((t) => t === 'instant' || t === 'sorcery')) continue;
      const extras: CastExtra[] = [];
      for (const other of with_) {
        const from = plain(other)!;
        const s = from.cast!.splice!;
        if (other === id || (s.onto === 'Arcane' && !def.subtypes.includes('Arcane'))) continue;
        const same = extras.filter((x) => x.splice!.card === from.id).length;
        extras.push({ name: `Splice ${from.name}${same ? ` (${same + 1})` : ''}`, ...(s.cost ? { cost: s.cost } : {}), ...(s.pay ? { pay: s.pay } : {}), splice: { card: from.id, ...(from.targets ? { targets: from.targets } : {}), effects: from.spellEffects ?? [] } });
        if (extras.length === 3) break;
      }
      if (extras.length) (out ??= {})[id] = { ...def, cast: { ...def.cast, extras: [...(def.cast?.extras ?? []), ...extras] } };
    }
  }
  return out;
}
export const splicedOn = (def: CardDef, extra: readonly string[] | undefined): NonNullable<CastExtra['splice']>[] => (extra ?? []).flatMap((n) => def.cast?.extras?.find((x) => x.name === n)?.splice ?? []);
/** The spell with the other cards' text added to its own. */
export function splicedDef(def: CardDef, parts: { kinds: TargetKind[]; optional: boolean[]; effects: Effect[] }, added: NonNullable<CastExtra['splice']>[]): CardDef {
  const { modes: _m, extras, ...cast } = def.cast ?? {};
  void _m;
  return {
    ...def, id: `${def.id}+${added.map((s) => s.card).join('+')}`, art: def.art ?? def.id, targets: parts.kinds.map((kind, i) => ({ for: parts.optional[i] ? 'etb' as const : 'spell' as const, kind })), spellEffects: parts.effects,
    cast: { ...cast, ...(extras ? { extras: extras.filter((x) => !x.splice) } : {}) },
  };
}

/** Damage marked on it is not removed as the turn ends. */
export const damageStays = (state: GameState, perm: Permanent): boolean => PLAYERS.some((p) => state.players[p].battlefield.some((x) => (defOf(state, x.id).static ?? []).some((st) => st.kind === 'rule' && st.rule === 'damageStays' && (!st.q || permMatches(state, perm, parseQuery(st.q), p, x.id)))));

/** "If a land is tapped for mana, it produces ... instead": the rules in force. */
export interface ManaSwap { q?: Query; mana: NonNullable<RuleStatic['mana']>; by: PlayerId; src: string; who: RuleStatic['who'] }
export function manaSwaps(state: GameState): ManaSwap[] {
  const out: ManaSwap[] = [];
  for (const p of PLAYERS) for (const at of [...state.players[p].battlefield, ...(state.players[p].emblems ?? [])]) for (const st of defOf(state, at.id).static ?? []) {
    if (st.kind === 'rule' && st.rule === 'manaInstead' && st.mana && checkCond(state, st.if, { controller: p, sourceId: at.id, targets: [] })) out.push({ ...(st.q ? { q: parseQuery(st.q) } : {}), mana: st.mana, by: p, src: at.id, who: st.who });
  }
  return out;
}
/** What a permanent tapped for these units of mana really produces. */
export function swapMana(state: GameState, swaps: readonly ManaSwap[], perm: Permanent, units: readonly ManaColor[][]): ManaColor[][] {
  let out = units.map((u) => [...u]);
  const mine = swaps.filter((s) => (s.who === 'any' || (s.who === 'you') === (s.by === perm.controller)) && (!s.q || permMatches(state, perm, s.q, s.by, s.src)));
  for (const { mana } of mine) if (mana.colors && out.length >= (mana.least ?? 1)) out = (mana.one ? out.slice(0, 1) : out).map(() => [...mana.colors!]);
  for (const { mana } of mine) if (mana.times) out = out.flatMap((u) => Array.from({ length: mana.times! }, () => [...u]));
  return out;
}

/** A spell with split second is waiting to resolve: nothing but mana abilities may be used. */
export const splitSecond = (state: GameState): boolean => state.stack.some((x) => x.kind === 'spell' && defOf(state, x.card).keywords.includes('splitSecond'));

/** How many more times this triggered ability triggers. */
export function extraTimes(state: GameState, source: Permanent, on: TriggerEvent, subject: string | undefined): number {
  let n = 0;
  for (const p of PLAYERS) for (const x of state.players[p].battlefield) for (const st of defOf(state, x.id).static ?? []) {
    if (st.kind !== 'extraTrigger' || p !== source.controller || (st.on && !st.on.includes(on)) || !checkCond(state, st.if, { controller: p, sourceId: x.id, targets: [] })) continue;
    if (st.src && !permMatches(state, source, parseQuery(st.src), p, x.id)) continue;
    if (st.ev) {
      const what = subject ? findPermanent(state, subject)?.perm ?? state.left?.[subject]?.perm : undefined;
      if (!what || !permMatches(state, what, parseQuery(st.ev), p, x.id)) continue;
    }
    n += st.n ?? 1;
  }
  return n;
}

/** Simple "when this enters" abilities run as the permanent enters; the additional times are triggers of their own. */
export function moreEntering(state: GameState, perm: Permanent, def: CardDef): void {
  for (let n = extraTimes(state, perm, 'enters', perm.id); n > 0; n--) (state.triggerQueue ??= []).push({
    controller: perm.controller, source: perm.id, text: `${def.name} enters`, targets: (def.targets ?? []).map((t) => t.kind), chosen: [], effects: def.etb!, subject: perm.id,
  });
}

/** The first card a player draws each turn may have miracle. Called as cards are drawn. */
export function noteFirstDraw(state: GameState, player: PlayerId, drawn: readonly string[]): void {
  if (!drawn.length || state.phase !== 'play') return;
  const facts = (state.turnFacts ??= {});
  if (facts.drewFirst?.includes(player)) return;
  (facts.drewFirst ??= []).push(player);
  const id = drawn[0]!;
  const cost = defOf(state, id).miracle;
  if (cost === undefined) return;
  (state.triggerQueue ??= []).push({ controller: player, source: id, text: `Miracle ${cost}`, targets: [], chosen: [], effects: [{ kind: 'castNow', id, cost }] });
}

function dredgers(state: GameState, p: PlayerId): string[] {
  const ps = state.players[p];
  return ps.graveyard.filter((id) => { const n = defOf(state, id).dredge; return n !== undefined && ps.library.length >= n; });
}

/** Draws by this player that could be replaced by dredging, one at a time; null when there is nothing to ask. */
export function dredgeDraws(state: GameState, p: PlayerId, count: number, step = false): Effect[] | null {
  if (count <= 0 || !state.players[p].graveyard.some((id) => defOf(state, id).dredge !== undefined) || !dredgers(state, p).length) return null;
  return Array.from({ length: Math.min(count, 60) }, () => ({ kind: 'dredgeDraw', id: p, ...(step ? { step: true } : {}) }));
}

// ---------------------------------------------------------------------------
// Phasing
// ---------------------------------------------------------------------------

/** Take a permanent (with everything attached to it) out of the game until its controller's next untap step. */
export function phaseOut(state: GameState, perm: Permanent): void {
  const group: Permanent[] = [];
  const grab = (x: Permanent): void => {
    if (group.includes(x)) return;
    group.push(x);
    for (const id of x.attachments) { const a = findPermanent(state, id)?.perm; if (a) grab(a); }
  };
  grab(perm);
  const owner = perm.controller;
  if (perm.attachedTo) {
    // On its own it stays attached to the same object; that object no longer sees it.
    const host = findPermanent(state, perm.attachedTo)?.perm;
    if (host) host.attachments = host.attachments.filter((x) => x !== perm.id);
  }
  for (const x of group) {
    const list = state.players[x.controller].battlefield;
    list.splice(list.indexOf(x), 1);
    if (state.combat) { state.combat.attackers = state.combat.attackers.filter((id) => id !== x.id); delete state.combat.blocks[x.id]; }
  }
  (state.players[owner].phased ??= []).push(...group.map((x) => ({ perm: x, with: perm.id })));
  refreshDerived(state);
}

/** As the untap step begins: phased-out permanents return, and those with phasing phase out. */
export function phasingStep(state: GameState, player: PlayerId): void {
  const back = state.players[player].phased;
  const leaving = state.players[player].battlefield.filter((x) => hasKeyword(state, x, 'phasing'));
  if (!back && !leaving.length) return;
  delete state.players[player].phased;
  for (const x of leaving) if (findPermanent(state, x.id)) phaseOut(state, x);
  for (const { perm } of back ?? []) {
    if (perm.modifiers) { perm.modifiers = perm.modifiers.filter((m) => m.expires !== 'endOfTurn'); if (!perm.modifiers.length) delete perm.modifiers; }
    delete perm.changes;
    delete perm.regen;
    delete perm.prevent;
    perm.damage = 0;
    delete perm.deathtouchDamage;
    if (perm.controlReturnsTo) { perm.controller = perm.controlReturnsTo; delete perm.controlReturnsTo; }
    if (perm.lasting?.until === 'endOfTurn') delete perm.lasting;
    endAnimation(state, perm);
    state.players[perm.controller].battlefield.push(perm);
  }
  for (const { perm } of back ?? []) if (perm.attachedTo) {
    const host = findPermanent(state, perm.attachedTo)?.perm;
    if (!host) delete perm.attachedTo;
    else if (!host.attachments.includes(perm.id)) host.attachments.push(perm.id);
  }
  refreshDerived(state);
}

/** How much mana was spent on a spell, which may have left the stack. */
export function manaOfSpell(state: GameState, card: string | undefined): number {
  const item = card ? state.stack.find((x) => x.kind === 'spell' && x.card === card) ?? state.goneSpells?.[card] : undefined;
  return item?.spent?.length ?? 0;
}

// ---------------------------------------------------------------------------
// Queries with numbers that are only known later
// ---------------------------------------------------------------------------

const BOUNDS = { power: ['pmin', 'pmax'], toughness: ['tmin', 'tmax'], mv: ['mvmin', 'mvmax'] } as const;

function bound(q: Query, of: 'power' | 'toughness' | 'mv', cmp: 'max' | 'min' | 'eq', n: number): void {
  const [lo, hi] = BOUNDS[of];
  if (cmp !== 'max') q[lo] = Math.max(q[lo] ?? -Infinity, n);
  if (cmp !== 'min') q[hi] = Math.min(q[hi] ?? Infinity, n);
}

/** Does a further target fit the first one ("two target creatures controlled by the same player")? */
export function tied(state: GameState, kind: TargetKind, first: string, id: string): boolean {
  const tie = isQuery(kind) ? parseQuery(kind).tie : undefined;
  if (!tie || !first || !id) return true;
  if (tie === 'ctl') return findPermanent(state, first)?.perm.controller === findPermanent(state, id)?.perm.controller;
  const [a, b] = [defOf(state, first), defOf(state, id)];
  const types = (d: CardDef): readonly string[] => (d.keywords.includes('changeling') ? CREATURE_TYPES : d.subtypes.filter((t) => CREATURE_TYPES.includes(t)));
  const shares = types(a).some((t) => types(b).includes(t));
  return tie === 'type' ? shares : !shares;
}

/** May this player see what a face-down permanent really is? */
export const seesFace = (state: GameState, viewer: PlayerId, perm: Permanent): boolean => viewer === perm.controller || !!perm.seenBy?.includes(viewer) || hasRule(state, viewer, 'seeFaceDown');

/** Is this target slot in use ("up to X target creatures, where X is ...")? */
export function slotOpen(state: GameState, player: PlayerId, kind: TargetKind, sourceId?: string): boolean {
  const slot = isQuery(kind) ? parseQuery(kind).slot : undefined;
  return !slot || evalAmt(state, slot.a, { controller: player, ...(sourceId ? { sourceId } : {}) }) > slot.i;
}

/** Offering: the sacrificed permanent's mana cost comes off; colours that aren't needed come off the generic part. */
export function offeringLeft(cost: string, paid: string): string {
  let generic = 0;
  for (const sign of paid.match(/\{[^}]+\}/g) ?? []) {
    const n = Number(sign.slice(1, -1));
    if (Number.isFinite(n)) generic += n;
    else if (/^\{[WUBRGC]\}$/.test(sign) && cost.includes(sign)) cost = cost.replace(sign, '');
    else if (sign !== '{X}') generic += 1;
  }
  let left = -generic;
  const rest = cost.replace(/\{(\d+)\}/g, (_m, d: string) => { left += Number(d); return ''; });
  return `${left > 0 ? `{${left}}` : ''}${rest}`;
}

export const usesX = (k: TargetKind): boolean => isQuery(k) && (parseQuery(k).xl !== undefined || parseQuery(k).need !== undefined);

/** Targets that depend on the X that was paid: the slots there are and their limits. Null when so many can't be chosen. Without `x`: what is needed at least. */
export function bindX(kinds: readonly TargetKind[], x: number | undefined): TargetKind[] | null {
  if (!kinds.some(usesX)) return [...kinds];
  if (x !== undefined && kinds.some((k) => isQuery(k) && parseQuery(k).need !== undefined) && kinds.filter((k) => isQuery(k) && parseQuery(k).need !== undefined).length < x) return null;
  const out: TargetKind[] = [];
  for (const k of kinds) {
    if (!isQuery(k)) { out.push(k); continue; }
    const { xl, need, ...q } = parseQuery(k);
    if (need !== undefined && need >= (x ?? 1)) continue;
    if (xl && x !== undefined) bound(q, xl.of, xl.cmp, x);
    out.push(`q:${JSON.stringify(q)}`);
  }
  return out;
}

/** Fill in the limits of the groups an effect speaks of. */
export function bindLimits(state: GameState, ctx: EffectCtx, e: Effect): Effect {
  let out: Record<string, unknown> | null = null;
  for (const [key, v] of Object.entries(e)) {
    if (typeof v !== 'string' || !isQuery(v) || !/"(?:lim|like|rest|besides|among)"/.test(v)) continue;
    const { lim, like, rest, besides, among, ...q } = parseQuery(v);
    if (among) q.id = among.map((o) => objectId(state, ctx, o) ?? '').filter(Boolean);
    if (rest) q.nid = [...(q.nid ?? []), ...(ctx.mem ?? [])];
    if (besides) q.nid = [...(q.nid ?? []), objectId(state, ctx, besides) ?? ''];
    if (like) q.any = [likeness(state, ctx, like)];
    for (const l of lim ?? []) bound(q, l.of, l.cmp, evalAmt(state, l.a, ctx));
    (out ??= { ...e })[key] = `q:${JSON.stringify(q)}`;
  }
  return (out ?? e) as Effect;
}

/** What shares its name, a colour, its mana value or a creature type with an object, or is that object. */
function likeness(state: GameState, ctx: EffectCtx, like: NonNullable<Query['like']>): Query {
  const id = like.as === 'paid' ? ctx.paid?.[0] : objectId(state, ctx, like.as);
  if (!id || !state.cardOf[id]) return { id: [] };
  const def = lastDef(state, id);
  const down = !!(findPermanent(state, id)?.perm ?? state.left?.[id]?.perm)?.faceDown;
  const same: Query = like.of === 'name' ? (down ? { id: [] } : { name: [def.name] }) : like.of === 'mv' ? { mvmin: def.manaValue, mvmax: def.manaValue } : like.of === 'color' ? { c: def.colors } : { st: def.keywords.includes('changeling') ? CREATURE_TYPES : def.subtypes.filter((t) => CREATURE_TYPES.includes(t)) };
  if (like.of === 'color' && !def.colors.length) return { id: [id] };
  return { any: [{ id: [id] }, same] };
}

/** Can an Aura or Equipment be attached to it? */
function canAttach(state: GameState, perm: Permanent, to: Permanent): boolean {
  const def = defOf(state, perm.id);
  if (perm.id === to.id || protectsFrom(keywordsOf(state, to), def.colors, def)) return false;
  if (def.subtypes.includes('Equipment')) return isCreature(state, to) && !isCreature(state, perm);
  const kind = def.targets?.find((t) => t.for === 'spell')?.kind;
  return !!kind && permMatchesKind(state, to, kind, perm.controller, perm.id);
}

/** Turn a permanent face down: a 2/2 creature without a name, colours or abilities. */
function turnFaceDown(state: GameState, perm: Permanent): void {
  const def = defOf(state, perm.id);
  if (perm.faceDown || def.transforms || !state.cardOf[perm.id]) return;
  endAnimation(state, perm);
  state.cardDefs[FACE_DOWN.id] ??= FACE_DOWN;
  perm.trueCard = state.cardOf[perm.id]!;
  state.cardOf[perm.id] = FACE_DOWN.id;
  perm.faceDown = 'morph';
  refreshDerived(state);
}

/** Only those with the greatest power or mana value. */
export function topOnly(state: GameState, perms: Permanent[], of: 'power' | 'mv' | undefined): Permanent[] {
  if (!of || !perms.length) return perms;
  const v = (x: Permanent): number => (of === 'power' ? effectivePower(state, x) : defOf(state, x.id).manaValue);
  const most = Math.max(...perms.map(v));
  return perms.filter((x) => v(x) === most);
}

/** The legend rule does not apply to it. */
export function legendOk(state: GameState, perm: Permanent): boolean {
  return PLAYERS.some((p) => state.players[p].battlefield.some((x) => (defOf(state, x.id).static ?? []).some((st) => st.kind === 'rule' && st.rule === 'noLegendRule'
    && checkCond(state, st.if, { controller: p, sourceId: x.id, targets: [] }) && (!st.q || permMatches(state, perm, parseQuery(st.q), p, x.id)))));
}

function landBlock(state: GameState, p: PlayerId): boolean {
  if (state.activePlayer !== p || hasRule(state, p, 'cantPlayLand')) return true;
  return state.players[p].landsPlayedThisTurn >= 1 + sumStatic(state, p, 'extraLand');
}

/** Is this ability on the stack one a query with `ab` may choose? */
export function abilityFits(state: GameState, item: StackItem, q: Query, player: PlayerId): boolean {
  if ((q.ctl === 'you' && item.controller !== player) || (q.ctl === 'opp' && item.controller === player)) return false;
  const activated = item.abilityIndex !== undefined;
  if (q.ab === 'loyalty') return activated && defOf(state, item.card).activated?.[item.abilityIndex!]?.cost.loyalty !== undefined;
  if (q.solo && item.targets.filter(Boolean).length !== 1) return false;
  if ((q.ab === 'activated' && !activated) || (q.ab === 'triggered' && activated)) return false;
  void state;
  return true;
}

export function r2Uses(state: GameState, c: Extract<Cond, { k: 'uses' | 'objFits' }>, ctx: Partial<EffectCtx> & { controller: PlayerId }): boolean {
  if (c.k === 'uses') {
    const n = state.turnFacts?.uses?.[`${ctx.sourceId ?? ''}|${c.key}`] ?? 0;
    return n >= (c.min ?? 0) && n <= (c.max ?? Infinity);
  }
  const id = objectId(state, ctx, c.of);
  const perm = id ? findPermanent(state, id)?.perm : undefined;
  return !!perm && permMatches(state, perm, parseQuery(c.q), ctx.controller, ctx.sourceId);
}

/** Conditions this file adds. */
export function r2Cond(state: GameState, c: { k: 'honor'; name: string } | { k: 'paired' }, controller: PlayerId, sourceId: string | undefined): boolean {
  if (c.k === 'honor') return !!state.players[controller].honors?.includes(c.name);
  const me = sourceId ? findPermanent(state, sourceId)?.perm : undefined;
  return !!me && !!partnerOf(state, me);
}
