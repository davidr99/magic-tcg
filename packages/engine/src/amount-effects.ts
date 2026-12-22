// Effects about counters, tokens and paying X: proliferate, populate, amass, bolster, explore, connive and friends.
import type { AfterEffect, CardDef, Color, Cond, DamageKind, Effect, EffectCtx, GameEvent, GameState, Permanent, PendingChoice, PlayerId } from './types.js';
import { canPayMana, costWithX, defOf, effectiveToughness, evalAmt, findPermanent, hasSubtype, opponentOf } from './core.js';
import { MARKERS, changeCounters, countersOn, putCounters } from './amounts.js';
import { lastDef } from './layers.js';
import { keywordEvent } from './r2-amounts.js';
import { counterCount, graveyardOf } from './replace.js';
import { applyRulesEffect, finishRulesChoice } from './r2-rules.js';
import {
  copyToken, createToken, damagePermanent, damagePlayer, drawCards, moveSelectedFromHandToGraveyard, movePermToZone, payManaCost,
  putCardOntoBattlefield, refs, requestChoice, resolvePermanentTargets, resolvePlayerTargets,
} from './effects.js';

import { MORE_ROLES } from './r2-tokens.js';

interface Run { remaining: Effect[]; after: AfterEffect; stackKind: DamageKind }
const COPY_ONCE = { kind: 'copyToken', of: 'self', count: 1 } as const;

const times = (state: GameState, ctx: EffectCtx, e: { count: number; per?: Parameters<typeof evalAmt>[1] }): number => Math.max(0, e.count * evalAmt(state, e.per, ctx));
const mine = (state: GameState, p: PlayerId, ok: (d: CardDef, x: Permanent) => boolean): Permanent[] => state.players[p].battlefield.filter((x) => ok(defOf(state, x.id), x));
const isCreature = (d: CardDef): boolean => d.cardTypes.includes('creature');

/** Every kind of counter on a permanent, as [name, number]. */
function bag(perm: Permanent): [string, number][] {
  const out: [string, number][] = Object.entries(perm.counters ?? {}).filter(([k, n]) => n > 0 && !MARKERS.has(k));
  if (perm.plus1Counters) out.push([perm.plus1Counters > 0 ? '+1' : '-1', Math.abs(perm.plus1Counters)]);
  return out;
}

/** Give a permanent a changed definition that has one more creature type. */
function addSubtype(state: GameState, perm: Permanent, subtype: string): void {
  const base = state.cardOf[perm.id]!;
  const def = state.cardDefs[base]!;
  if (def.subtypes.includes(subtype)) return;
  const id = `${base}+${subtype}`;
  state.cardDefs[id] ??= { ...def, id, art: def.art ?? base, subtypes: [subtype, ...def.subtypes] };
  state.cardOf[perm.id] = id;
}

function amassOn(state: GameState, perm: Permanent, subtype: string, n: number, events: GameEvent[]): void {
  putCounters(state, perm, '+1', n, events);
  addSubtype(state, perm, subtype);
}

const INCUBATOR: CardDef = {
  id: 'token:Incubator', name: 'Incubator Token', manaCost: null, manaValue: 0, colors: [], typeLine: 'Token Artifact - Incubator', cardTypes: ['artifact'], supertypes: [],
  subtypes: ['Incubator'], keywords: [], oracleText: '{2}: Transform this artifact.', isToken: true, tokenColors: [],
  activated: [{ name: 'Transform this artifact', cost: { mana: '{2}' }, effects: [{ kind: 'become', def: 'phyrexian' }] }],
};
const PHYREXIAN: CardDef = {
  id: 'token:Phyrexian', name: 'Phyrexian Token', manaCost: null, manaValue: 0, colors: [], typeLine: 'Token Artifact Creature - Phyrexian', cardTypes: ['artifact', 'creature'],
  supertypes: [], subtypes: ['Phyrexian'], power: 0, toughness: 0, keywords: [], oracleText: '', isToken: true, tokenColors: [],
};

/** An Incubator token has a Phyrexian on its other side. False when this is no such token. */
export function turnIncubator(state: GameState, perm: Permanent): boolean {
  const def = state.cardOf[perm.id];
  if (!perm.isToken || (def !== INCUBATOR.id && def !== PHYREXIAN.id)) return false;
  const to = def === INCUBATOR.id ? PHYREXIAN : INCUBATOR;
  state.cardDefs[to.id] ??= to;
  state.cardOf[perm.id] = to.id;
  return true;
}

/** Aura tokens made by name. */
export const ROLES: Record<string, Partial<CardDef>> = {
  Monster: { colors: ['R', 'G'], oracleText: 'Enchanted creature gets +1/+1 and has trample.', static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1, keywords: ['trample'] }] },
  Sorcerer: {
    colors: ['U', 'R'], oracleText: 'Enchanted creature gets +1/+1 and has "Whenever this creature attacks, scry 1."', static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1 }],
    triggers: [{ on: 'attacks', who: 'attachedTo', text: 'Scry 1', effects: [{ kind: 'scry', player: 'controllerOfSubject', count: 1 }] }],
  },
  Wicked: {
    colors: ['B'], oracleText: 'Enchanted creature gets +1/+1.\nWhen this token is put into a graveyard, each opponent loses 1 life.', static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1 }],
    triggers: [{ on: 'toGraveyard', who: 'self', text: 'Each opponent loses 1 life', effects: [{ kind: 'loseLife', player: 'eachOpponent', amount: 1 }] }],
  },
};

function makeRole(state: GameState, controller: PlayerId, role: string, host: Permanent, events: GameEvent[]): void {
  const spec = ROLES[role] ?? MORE_ROLES[role];
  if (!spec) return;
  const defId = `token:role:${role}`;
  // Role tokens are colorless (rule 111.10).
  const colors: Color[] = [];
  state.cardDefs[defId] ??= {
    id: defId, name: `${role} Role Token`, manaCost: null, manaValue: 0, typeLine: 'Token Enchantment - Aura Role', cardTypes: ['enchantment'], supertypes: [],
    subtypes: ['Aura', 'Role'], keywords: [], oracleText: '', isToken: true, tokenColors: spec.colors ?? [], ...spec, colors,
  };
  // A creature keeps only the newest Role from each player.
  const old = host.attachments.filter((id) => { const x = findPermanent(state, id)?.perm; return !!x && x.controller === controller && defOf(state, id).subtypes.includes('Role'); });
  const id = `k${state.nextInstance++}`;
  state.cardOf[id] = defId;
  putCardOntoBattlefield(state, id, controller, { events, auraTarget: host.id, reason: 'token' });
  events.push({ type: 'tokenCreated', player: controller, permanentId: id, card: defId });
  for (const x of old) movePermToZone(state, x, 'graveyard', events, { reason: 'aura' });
}

/** Run one of these effects. A choice may be left pending; `run` says how to go on afterwards. */
export function applyAmountEffect(state: GameState, ctx: EffectCtx, e: Effect, events: GameEvent[], run: Run): void {
  const you = ctx.controller;
  const targets = (t: string): Permanent[] => resolvePermanentTargets(state, ctx, t);
  const ask = (opts: Omit<Parameters<typeof requestChoice>[2], 'resume'>, effect: PendingChoice['resume']['effect'], remaining = run.remaining): void => {
    requestChoice(state, events, { ...opts, resume: { effect, ctx, remaining, after: run.after } });
  };
  switch (e.kind) {
    case 'takeControl': case 'ownersControl': case 'exchangeControl': case 'whileHeld': case 'goad': case 'phaseOut': case 'phaseSwap': case 'extraPhases':
    case 'skipNext': case 'winGame': case 'lifeSwap': case 'becomeBlocked': case 'moveAttachment': case 'mustBlockIt': case 'tapAnyNumber': case 'doubleSize': case 'changeWhile': case 'swapSizes': case 'tapSwap':
    case 'swapSides': case 'startingLife':
      applyRulesEffect(state, ctx, e, events, run);
      break;
    case 'doubleCounters':
      for (const perm of targets(e.target)) {
        for (const [name, n] of e.name === 'any' ? bag(perm) : [[e.name ?? '+1', countersOn(perm, e.name ?? '+1')] as [string, number]]) putCounters(state, perm, name, n, events);
      }
      break;
    case 'moveCounters': {
      const to = targets(e.to)[0];
      const id = e.from === 'self' ? ctx.sourceId : e.from === 'subject' ? ctx.subject : undefined;
      const from = targets(e.from)[0] ?? (id ? state.left?.[id]?.perm : undefined);
      if (!to || !from || to.id === from.id) break;
      for (const [name, have] of e.name === 'any' ? bag(from) : [[e.name ?? '+1', countersOn(from, e.name ?? '+1')] as [string, number]]) {
        const n = Math.min(have, e.count ?? have);
        putCounters(state, to, name, n, events);
        if (findPermanent(state, from.id)) changeCounters(from, name, -n);
      }
      break;
    }
    case 'removeCounters':
      for (const perm of targets(e.target)) for (const [name, n] of e.name === 'any' ? bag(perm) : [[e.name, countersOn(perm, e.name)] as [string, number]]) {
        changeCounters(perm, name, -n);
        if (n > 0) (ctx.done ??= {}).counters = (ctx.done.counters ?? 0) + n;
      }
      break;
    case 'playerCounters':
      for (const p of resolvePlayerTargets(state, ctx, e.player)) state.players[p][e.name] = (state.players[p][e.name] ?? 0) + times(state, ctx, e);
      break;
    case 'proliferate': {
      keywordEvent(events, you, 'proliferate');
      // Players with counters are asked about after the permanents.
      const people = ([opponentOf(you), you] as PlayerId[]).flatMap((p): Effect[] => {
        const out: Effect[] = [];
        const word = p === you ? 'yourself' : 'your opponent';
        const player = p === you ? 'you' : 'opponent';
        const ps = state.players[p];
        const kinds = [ps.poison ? 'poison' : '', ps.energy ? 'energy' : '', ps.experience ? 'experience' : ''].filter(Boolean);
        if (kinds.length) out.push({ kind: 'may', prompt: `Proliferate: give ${word} another counter of each kind already there (${kinds.join(', ')})?`, effects: kinds.map((k): Effect => (k === 'energy' ? { kind: 'energy', count: 1, ...(p === you ? {} : { player: 'opponent' as const }) } : { kind: 'playerCounters', player, name: k as 'poison', count: 1 })) });
        return out;
      });
      const perms = [...state.players[you].battlefield, ...state.players[opponentOf(you)].battlefield].filter((x) => bag(x).length > 0);
      run.remaining.unshift(...people);
      if (perms.length) {
        ask({ player: you, kind: 'cards', purpose: 'proliferate', zone: 'battlefield', prompt: 'Proliferate: choose any number of permanents to get another counter of each kind already there.', candidates: refs(state, perms.map((x) => x.id)), min: 0, max: perms.length },
          { kind: 'proliferate', player: you });
      }
      break;
    }
    case 'populate': {
      const mineTokens = mine(state, you, (d, x) => isCreature(d) && !!x.isToken);
      if (e.how) ctx.mem = [];
      if (mineTokens.length === 1) copyToken(state, ctx, you, mineTokens[0], state.cardOf[mineTokens[0]!.id]!, { ...COPY_ONCE, ...e.how }, events);
      else if (mineTokens.length > 1) {
        ask({ player: you, kind: 'cards', purpose: 'populate', zone: 'battlefield', prompt: 'Populate: choose a creature token to copy.', candidates: refs(state, mineTokens.map((x) => x.id)), min: 1, max: 1 }, { kind: 'populate', player: you, ...(e.how ? { how: e.how } : {}) });
      }
      break;
    }
    case 'amass': {
      const n = times(state, ctx, e);
      if (!mine(state, you, (d) => isCreature(d) && hasSubtype(d, 'Army')).length) createToken(state, you, { count: 1, power: 0, toughness: 0, colors: ['B'], subtypes: [e.subtype, 'Army'] }, events);
      const armies = mine(state, you, (d) => isCreature(d) && hasSubtype(d, 'Army'));
      if (armies.length === 1) amassOn(state, armies[0]!, e.subtype, n, events);
      else ask({ player: you, kind: 'cards', purpose: 'bolster', zone: 'battlefield', prompt: `Amass: choose an Army to get ${n} +1/+1 counters.`, candidates: refs(state, armies.map((x) => x.id)), min: 1, max: 1 }, { kind: 'bolster', player: you, count: n, subtype: e.subtype });
      break;
    }
    case 'bolster': {
      const n = times(state, ctx, e);
      const all = mine(state, you, isCreature);
      const least = Math.min(...all.map((x) => effectiveToughness(state, x)));
      const low = all.filter((x) => effectiveToughness(state, x) === least);
      if (low.length === 1) putCounters(state, low[0]!, '+1', n, events);
      else if (low.length > 1 && n > 0) ask({ player: you, kind: 'cards', purpose: 'bolster', zone: 'battlefield', prompt: `Bolster ${n}: choose one of your creatures with the least toughness.`, candidates: refs(state, low.map((x) => x.id)), min: 1, max: 1 }, { kind: 'bolster', player: you, count: n });
      break;
    }
    case 'explore': {
      const [perm, ...others] = targets(e.target);
      // A creature that is gone still explores, but gets no counter.
      const gone = e.target === 'self' ? ctx.sourceId : e.target === 'subject' ? ctx.subject : undefined;
      const p = perm?.controller ?? (gone ? state.left?.[gone]?.controller : undefined);
      if (others.length) return;
      if (!p) break;
      const ps = state.players[p];
      const card = ps.library[0];
      events.push({ type: 'explored', player: p, permanentId: perm?.id ?? gone! });
      if (!card) { if (perm) putCounters(state, perm, '+1', 1, events); break; }
      if (defOf(state, card).cardTypes.includes('land')) {
        ps.library.shift();
        ps.hand.push(card);
        events.push({ type: 'cardsMoved', player: p, cards: [state.cardOf[card] ?? card], from: 'library', to: 'hand', count: 1 });
        break;
      }
      if (perm) putCounters(state, perm, '+1', 1, events);
      ask({ player: p, kind: 'yesNo', purpose: 'explore', prompt: `Explore: you revealed ${defOf(state, card).name}. Put it into your graveyard (otherwise it stays on top of your library)?` }, { kind: 'exploreBin', player: p, card });
      break;
    }
    case 'connive': {
      const perm = targets(e.target)[0];
      const id = perm?.id ?? (e.target === 'self' ? ctx.sourceId : e.target === 'subject' ? ctx.subject : undefined);
      const p = perm?.controller ?? (id ? state.left?.[id]?.controller : undefined);
      if (!p || !id) break;
      const want = times(state, ctx, e);
      drawCards(state, p, want, events);
      const hand = state.players[p].hand;
      const n = Math.min(want, hand.length);
      if (n > 0) ask({ player: p, kind: 'cards', purpose: 'discard', zone: 'hand', prompt: `Connive: discard ${n === 1 ? 'a card' : `${n} cards`}. It gets a +1/+1 counter for each nonland card discarded.`, candidates: refs(state, hand), min: n, max: n }, { kind: 'connive', player: p, count: n, perm: id });
      break;
    }
    case 'incubate': {
      state.cardDefs[INCUBATOR.id] ??= INCUBATOR;
      const id = `k${state.nextInstance++}`;
      state.cardOf[id] = INCUBATOR.id;
      const perm = putCardOntoBattlefield(state, id, you, { events, reason: 'token' });
      putCounters(state, perm, '+1', times(state, ctx, e), events);
      events.push({ type: 'tokenCreated', player: you, permanentId: id, card: INCUBATOR.id });
      break;
    }
    case 'become': {
      const perm = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
      if (!perm) break;
      state.cardDefs[PHYREXIAN.id] ??= PHYREXIAN;
      state.cardOf[perm.id] = PHYREXIAN.id;
      break;
    }
    case 'divide': {
      const share = new Map<string, number>();
      for (const t of e.targets) {
        const id = ctx.targets[Number(t.slice(6))];
        if (id) share.set(id, (share.get(id) ?? 0) + 1);
      }
      const source = ctx.sourceId ?? null;
      const by = ctx.sourceId ? lastDef(state, ctx.sourceId) : ctx.card ? state.cardDefs[ctx.spellDef ?? ''] ?? defOf(state, ctx.card) : undefined;
      for (const [id, n] of share) {
        const perm = findPermanent(state, id)?.perm;
        if (e.what === 'counters') { if (perm) putCounters(state, perm, e.name ?? '+1', n, events); } else if (id === 'p1' || id === 'p2') damagePlayer(state, id, n, source, you, run.stackKind, events, by);
        else if (perm) damagePermanent(state, perm, n, source, you, run.stackKind, events, by?.colors ?? [], by);
      }
      break;
    }
    case 'switchPT':
      for (const perm of targets(e.target)) (perm.modifiers ??= []).push({ power: 0, toughness: 0, switched: true, expires: 'endOfTurn' });
      break;
    case 'basePT': {
      const n = evalAmt(state, e.per, ctx);
      for (const perm of targets(e.target)) (perm.modifiers ??= []).push({ power: 0, toughness: 0, ...(e.power !== undefined ? { basePower: e.power * n } : {}), ...(e.toughness !== undefined ? { baseToughness: e.toughness * n } : {}), expires: 'endOfTurn' });
      break;
    }
    case 'roleToken':
      for (const host of targets(e.target)) if (isCreature(defOf(state, host.id))) makeRole(state, you, e.role, host, events);
      break;
    case 'payX': {
      let most = 0;
      if (e.energy) most = Math.min(99, state.players[you].energy ?? 0);
      else while (most < 40 && canPayMana(state, you, costWithX(e.cost, most + 1))) most++;
      if (most === 0) break;
      ask({ player: you, kind: 'option', purpose: 'payX', prompt: e.prompt, options: ["Don't pay", ...Array.from({ length: most }, (_, i) => `X = ${i + 1}`)] }, { kind: 'payX', player: you, cost: e.cost, effects: e.effects, ...(e.energy ? { energy: true } : {}) });
      break;
    }
    default: break;
  }
}

/** Finish the choices these effects ask for. Returns effects to run next. */
export function finishAmountChoice(state: GameState, pending: PendingChoice, answer: { selected: string[]; yes: boolean; option: number }, events: GameEvent[]): Effect[] {
  const effect = pending.resume.effect;
  const ctx = pending.resume.ctx;
  const chosen = answer.selected.map((id) => findPermanent(state, id)?.perm).filter((x): x is Permanent => !!x);
  switch (effect.kind) {
    case 'rulesPick': finishRulesChoice(state, pending, answer.selected, events); break;
    case 'proliferate':
      for (const perm of chosen) for (const [name] of bag(perm)) putCounters(state, perm, name, 1, events);
      break;
    case 'populate':
      if (effect.how) ctx.mem = [];
      for (const perm of chosen) copyToken(state, ctx, effect.player, perm, state.cardOf[perm.id]!, { ...COPY_ONCE, ...effect.how }, events);
      break;
    case 'bolster':
      for (const perm of chosen) if (effect.subtype) amassOn(state, perm, effect.subtype, effect.count, events); else putCounters(state, perm, '+1', effect.count, events);
      break;
    case 'exploreBin': {
      const ps = state.players[effect.player];
      if (!answer.yes || ps.library[0] !== effect.card) break;
      ps.library.shift();
      graveyardOf(state, effect.player, effect.card).push(effect.card);
      events.push({ type: 'cardsMoved', player: effect.player, cards: [state.cardOf[effect.card] ?? effect.card], from: 'library', to: 'graveyard', count: 1 });
      break;
    }
    case 'connive': {
      const spells = answer.selected.filter((id) => !defOf(state, id).cardTypes.includes('land')).length;
      moveSelectedFromHandToGraveyard(state, effect.player, answer.selected, events);
      const perm = findPermanent(state, effect.perm)?.perm;
      if (perm) putCounters(state, perm, '+1', spells, events);
      break;
    }
    case 'payX':
      if (answer.option <= 0) break;
      if (effect.energy) state.players[effect.player].energy = Math.max(0, (state.players[effect.player].energy ?? 0) - answer.option);
      else if (!payManaCost(state, effect.player, costWithX(effect.cost, answer.option), events)) break;
      ctx.x = answer.option;
      return effect.effects;
    default: break;
  }
  return [];
}

/** Cumulative upkeep becomes an optional payment that depends on the number of age counters. */
export function cumulativeUpkeep(state: GameState, ctx: EffectCtx, e: Extract<Effect, { kind: 'cumulative' }>): Effect[] {
  const perm = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
  if (!perm) return [];
  changeCounters(perm, 'age', counterCount(state, perm, 1, true));
  const n = countersOn(perm, 'age');
  const lose: Effect[] = [{ kind: 'sacrifice', target: 'self' }];
  const name = defOf(state, perm.id).name;
  if (e.pay) {
    const { sac, discard, energy } = e.pay;
    const pay = sac ? { sac: { ...sac, count: sac.count * n } } : discard ? { discard: { ...discard, count: discard.count * n } } : energy ? { energy: energy * n } : e.pay;
    return [{ kind: 'unless', who: 'you', pay, prompt: `Cumulative upkeep for ${name}: ${e.text ?? 'pay'}${n > 1 ? ` (${n} times)` : ''}?`, effects: lose }];
  }
  if (e.does) return [{ kind: 'may', prompt: `Cumulative upkeep for ${name}: ${e.text ?? 'keep it'}${n > 1 ? ` (${n} times)` : ''}?`, effects: Array.from({ length: n }, () => e.does!).flat(), otherwise: lose }];
  if (e.cost && e.life) {
    if (state.players[ctx.controller].life < e.life * n) return lose;
    return [{ kind: 'may', prompt: `Cumulative upkeep: pay ${e.cost.repeat(n)} and ${e.life * n} life to keep ${name}?`, cost: e.cost.repeat(n), effects: [{ kind: 'loseLife', player: 'you', amount: e.life * n }], otherwise: lose }];
  }
  if (e.cost) return [{ kind: 'may', prompt: `Cumulative upkeep: pay ${e.cost.repeat(n)} to keep ${name}?`, cost: e.cost.repeat(n), effects: [], otherwise: lose }];
  const life = (e.life ?? 0) * n;
  if (state.players[ctx.controller].life < life) return lose;
  return [{ kind: 'may', prompt: `Cumulative upkeep: pay ${life} life to keep ${name}?`, effects: [{ kind: 'loseLife', player: 'you', amount: life }], otherwise: lose }];
}
