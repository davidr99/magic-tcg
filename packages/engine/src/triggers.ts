// Triggered abilities. Triggers are found by reading the events an action produced, queued, and then
// put on the stack (active player's first), choosing targets as they go.
import type {
  Color, GameEvent, GameState, Permanent, PlayerId, QueuedTrigger, StackItem, TriggerDef, TriggerEvent,
} from './types.js';
import {
  cardInZoneMatches, checkCond, defOf, findPermanent, isQuery, opponentOf, parseQuery, permMatches, targetCandidates,
} from './core.js';
import { drawCards, requestChoice } from './effects.js';
import { abilityHolders } from './walkers.js';
import { asItWas, lastDef } from './multipart.js';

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
  /** Damage dealt to a planeswalker (`player` is its controller). */
  walker?: boolean;
}

function occurrences(state: GameState, e: GameEvent): Occurrence[] {
  switch (e.type) {
    case 'permanentEntered': return [{ on: 'enters', subject: e.permanentId, player: e.player }];
    case 'permanentLeft': {
      const out: Occurrence[] = [{ on: 'leaves', subject: e.permanentId, player: e.controller }];
      if (e.to === 'graveyard') {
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
    case 'blocked': {
      const out: Occurrence[] = Object.keys(e.blocks).map((id) => ({ on: 'blocks', subject: id, player: e.player }));
      for (const id of new Set(Object.values(e.blocks))) out.push({ on: 'becomesBlocked', subject: id, player: opponentOf(e.player) });
      return out;
    }
    case 'damageDealt': {
      if (e.target !== 'p1' && e.target !== 'p2') {
        const player = (findPermanent(state, e.target)?.perm ?? state.left?.[e.target]?.perm)?.controller ?? 'p1';
        const out: Occurrence[] = [{ on: 'dealtDamage', subject: e.target, player, amount: e.amount }];
        if (e.source && defOf(state, e.target).cardTypes.includes('planeswalker')) {
          out.push({ on: 'damagePlayer', subject: e.source, player, amount: e.amount, walker: true });
          if (e.kind === 'combat') out.push({ on: 'combatDamagePlayer', subject: e.source, player, amount: e.amount, walker: true });
        }
        return out;
      }
      if (!e.source) return [];
      const out: Occurrence[] = [{ on: 'damagePlayer', subject: e.source, player: e.target, amount: e.amount }];
      if (e.kind === 'combat') out.push({ on: 'combatDamagePlayer', subject: e.source, player: e.target, amount: e.amount });
      return out;
    }
    case 'stepChanged':
      if (e.step === 'upkeep') return [{ on: 'upkeep', player: e.player }];
      if (e.step === 'end') return [{ on: 'endStep', player: e.player }];
      if (e.step === 'beginCombat') return [{ on: 'beginCombat', player: e.player }];
      if (e.step === 'main1') return [{ on: 'main1', player: e.player }];
      return [];
    case 'spellCast': {
      const item = state.stack.find((x) => x.id === e.stackId);
      const n = (((state.turnFacts ??= {}).cast ??= {})[e.player] ?? 0) + 1;
      state.turnFacts.cast![e.player] = n;
      return [{ on: 'cast', subject: item?.card, player: e.player, nth: n }];
    }
    case 'lifeGained': return [{ on: 'gainLife', player: e.player, amount: e.amount }];
    case 'cardsDrawn': {
      const before = ((state.turnFacts ??= {}).drawn ??= {})[e.player] ?? 0;
      state.turnFacts.drawn![e.player] = before + e.count;
      return Array.from({ length: e.count }, (_, i) => ({ on: 'draw' as const, player: e.player, nth: before + i + 1 }));
    }
    case 'abilityActivated': return e.loyalty ? [{ on: 'loyaltyAbility', subject: e.permanent, player: e.player }] : [];
    case 'cardDiscarded': return [{ on: 'discard', player: e.player }];
    case 'transformed': return [{ on: 'transforms', subject: e.permanentId, player: e.player }];
    case 'dayChanged': return e.from ? [{ on: 'dayChanges', player: state.activePlayer }] : [];
    case 'countReached':
      return Array.from({ length: Math.max(0, e.to - e.from) }, (_, i) => ({ on: e.name === 'lore' ? 'chapter' as const : 'levels' as const, subject: e.permanentId, player: e.player, nth: e.from + i + 1 }));
    case 'doorUnlocked': {
      const door: Occurrence = { on: 'unlocked', subject: e.permanentId, player: e.player, nth: e.door };
      return e.full ? [door, { ...door, nth: 3 }] : [door];
    }
    default: return [];
  }
}

const PLAYER_EVENTS: TriggerEvent[] = ['upkeep', 'endStep', 'beginCombat', 'cast', 'gainLife', 'draw', 'discard', 'youAttack', 'main1', 'dayChanges'];

function matches(state: GameState, t: TriggerDef, source: Permanent, o: Occurrence): boolean {
  if (t.on !== o.on || (t.nth !== undefined && t.nth !== o.nth)) return false;
  if (o.walker && !t.walkers) return false;
  if (t.atPlayer && o.subject && state.combat?.targets?.[o.subject]) return false;
  if (t.attackers && ((o.nth ?? 0) < t.attackers.min || (o.nth ?? 0) > (t.attackers.max ?? Infinity))) return false;
  if (t.chapters && !t.chapters.includes(o.nth ?? 0)) return false;
  if (PLAYER_EVENTS.includes(t.on)) {
    const want = t.player ?? 'you';
    if (want !== 'any' && (o.player === source.controller) !== (want === 'you')) return false;
    if (t.on === 'cast' && t.who && isQuery(t.who)) return !!o.subject && cardInZoneMatches(defOf(state, o.subject), parseQuery(t.who));
    if (t.on === 'cast' && t.who === 'self') return false;
    return true;
  }
  if ((t.on === 'combatDamagePlayer' || t.on === 'damagePlayer') && t.player === 'opp' && o.player === source.controller) return false;
  if (!o.subject) return false;
  const who = t.who ?? 'self';
  if (who === 'self') return o.subject === source.id;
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
    const occs = occurrences(state, e);
    if (occs.length === 0) continue;
    if (e.type === 'stepChanged' && (e.step === 'end' || e.step === 'upkeep') && state.delayed?.length) {
      const now = state.delayed.filter((d) => (d.at === 'upkeep') === (e.step === 'upkeep'));
      for (const d of now) queue(state, { controller: d.controller, source: d.source, text: 'Delayed effect', targets: [], chosen: d.targets, effects: d.effects });
      state.delayed = state.delayed.filter((d) => !now.includes(d));
    }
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
    for (const src of present) {
      const def = lastDef(state, src.id);
      if (!def.triggers) continue;
      def.triggers.forEach((t, idx) => {
        const hits = occs.filter((o) => matches(state, t, src, o));
        for (const o of hits) {
          const ctx = { controller: src.controller, sourceId: src.id, targets: [], ...(o.subject ? { subject: o.subject } : {}), amount: o.amount };
          if (!checkCond(state, t.if, ctx)) continue;
          if (t.once) {
            const uses = (src.abilityUses ??= {});
            if (uses[`t${idx}`]) continue;
            uses[`t${idx}`] = 1;
          }
          queue(state, {
            controller: src.controller, source: src.id, text: t.text ?? `${def.name} trigger`, targets: t.targets ?? [], chosen: [], effects: t.effects,
            ...(t.if ? { if: t.if } : {}), ...(t.upTo ? { upTo: true } : {}), ...(t.modes ? { modes: t.modes } : {}),
            ...(o.subject ? { subject: o.subject } : {}), subjectPlayer: o.player, ...(o.amount !== undefined ? { amount: o.amount } : {}), ...(t.on === 'chapter' ? { chapter: true } : {}),
          });
        }
      });
    }
  }
}

function queue(state: GameState, t: QueuedTrigger): void {
  (state.triggerQueue ??= []).push(t);
}

/** Does anything care about the upkeep of `player`? */
export function hasUpkeepTriggers(state: GameState, player: PlayerId): boolean {
  if (state.delayed?.some((d) => d.at === 'upkeep')) return true;
  return (['p1', 'p2'] as const).some((p) => abilityHolders(state, p).some((x) => defOf(state, x.id).triggers?.some((t) => {
    if (t.on !== 'upkeep') return false;
    const want = t.player ?? 'you';
    return want === 'any' || (player === x.controller) === (want === 'you');
  })));
}

function describeTarget(state: GameState, viewer: PlayerId, id: string): string {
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
  while (q.length > 0) {
    // Active player's triggers go on the stack first, so the other player's resolve first.
    let i = q.findIndex((t) => t.chosen.length > 0 && t.targets.length > 0);
    if (i < 0) i = q.findIndex((t) => t.controller === state.activePlayer);
    if (i < 0) i = 0;
    const t = q[i]!;
    const def = lastDef(state, t.source);
    const colors: readonly Color[] = def.colors;
    if (t.modes) {
      const usable = t.modes.map((m, idx) => ({ m, idx })).filter(({ m }) => (m.targets ?? []).every((k) => targetCandidates(state, t.controller, k, t.source, colors).length > 0));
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
      const kind = t.targets[t.chosen.length]!;
      const ids = targetCandidates(state, t.controller, kind, t.source, colors).filter((id) => !t.chosen.includes(id));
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
    const item: StackItem = {
      id: `s${state.nextStackId++}`, kind: 'ability', controller: t.controller, card: t.source, targets: t.chosen,
      abilityName: `${def.name}: ${t.text}`, effects: t.if ? [{ kind: 'cond', if: t.if, effects: t.effects }] : t.effects, targetKinds: t.targets,
      ...(t.subject ? { subject: t.subject } : {}), ...(t.subjectPlayer ? { subjectPlayer: t.subjectPlayer } : {}),
      ...(t.amount !== undefined ? { amount: t.amount } : {}), ...(t.chapter ? { chapter: true } : {}),
      ...(def.transforms ? { turned: findPermanent(state, t.source)?.perm.turned ?? 0 } : {}),
    };
    state.stack.push(item);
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

/** Ward: counter a spell or ability an opponent aimed at the permanent unless they pay. */
export function triggerWard(state: GameState, item: StackItem): void {
  for (const id of new Set(item.targets)) {
    const perm = findPermanent(state, id)?.perm;
    if (!perm || perm.controller === item.controller) continue;
    const def = defOf(state, id);
    if (!def.ward) continue;
    queue(state, {
      controller: perm.controller, source: id, text: `Ward ${def.ward}`, targets: [], chosen: [item.id],
      effects: [{ kind: 'counterUnlessPay', target: 'chosen0', amount: 0, cost: def.ward }],
    });
  }
}
