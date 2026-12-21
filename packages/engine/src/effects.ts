// Effect interpreter, pending choices, state-based actions and shared mutations.
import type {
  Action, AfterEffect, CardDef, CardRef, Color, DamageKind, Effect, EffectCtx, EffectTarget, GameEvent,
  GameState, Keyword, PendingChoice, Permanent, PlayerId, TargetKind,
} from './types.js';
import {
  MAX_HAND_SIZE, canPayMana, cardColors, cardNameOf, defOf, effectivePower, effectiveToughness,
  findManaPayment, findPermanent, findStackItem, hasKeyword, isBasicLand, isCreatureCard, isTokenId,
  keywordsOf, opponentOf, staticBonuses, targetLabel,
} from './core.js';
import { nextRandom, shuffle } from './rng.js';

function emit(events: GameEvent[], e: GameEvent): void {
  events.push(e);
}

// ---------------------------------------------------------------------------
// Mana payment
// ---------------------------------------------------------------------------

export function payManaCost(state: GameState, player: PlayerId, cost: string, events: GameEvent[], exclude: readonly string[] = []): boolean {
  const sources = findManaPayment(state, player, cost, exclude);
  if (!sources) return false;
  for (const id of sources) {
    const found = findPermanent(state, id);
    if (found) found.perm.tapped = true;
  }
  emit(events, { type: 'manaPaid', player, cost, sources });
  return true;
}

// ---------------------------------------------------------------------------
// Drawing, life and damage
// ---------------------------------------------------------------------------

export function drawCards(state: GameState, player: PlayerId, count: number, events: GameEvent[]): string[] {
  const ps = state.players[player];
  const drawn: string[] = [];
  for (let i = 0; i < count; i++) {
    if (ps.library.length === 0) {
      ps.deckOut = true;
      break;
    }
    const id = ps.library.shift()!;
    ps.hand.push(id);
    drawn.push(id);
  }
  // Events carry card definitions (not instance ids) so clients can name the cards the viewer drew;
  // redactEvents strips them for the opponent.
  if (drawn.length > 0) emit(events, { type: 'cardsDrawn', player, cards: drawn.map((id) => state.cardOf[id] ?? id), count: drawn.length });
  return drawn;
}

export function gainLife(state: GameState, player: PlayerId, amount: number, events: GameEvent[]): void {
  if (amount <= 0) return;
  const ps = state.players[player];
  ps.life += amount;
  emit(events, { type: 'lifeGained', player, amount, total: ps.life });
  // "Whenever you gain life" triggers.
  if (!state.pending && state.phase === 'play') {
    for (const perm of [...ps.battlefield]) {
      if (!findPermanent(state, perm.id)) continue;
      const def = defOf(state, perm.id);
      if (def.lifeGainTrigger?.length) {
        runEffects(state, { controller: player, sourceId: perm.id, targets: [] }, def.lifeGainTrigger, 'none', events);
        if (state.pending) break;
      }
    }
  }
}

export function loseLife(state: GameState, player: PlayerId, amount: number, events: GameEvent[]): void {
  if (amount <= 0) return;
  const ps = state.players[player];
  ps.life -= amount;
  emit(events, { type: 'lifeLost', player, amount, total: ps.life });
}

/** Deal damage to a permanent from a source (usually a creature, for lifelink/deathtouch). */
export function damagePermanent(
  state: GameState, perm: Permanent, amount: number, sourceId: string | null, controller: PlayerId | undefined,
  kind: DamageKind, events: GameEvent[],
): void {
  if (amount <= 0) return;
  if (!findPermanent(state, perm.id)) return;
  perm.damage += amount;
  const src = sourceId ? findPermanent(state, sourceId)?.perm : undefined;
  if (src) {
    const kws = keywordsOf(state, src);
    if (kws.has('deathtouch')) perm.deathtouchDamage = true;
  }
  emit(events, { type: 'damageDealt', target: perm.id, source: sourceId, amount, kind, ...(controller ? { controller } : {}) });
  if (src && controller) {
    const kws = keywordsOf(state, src);
    if (kws.has('lifelink') && amount > 0) gainLife(state, src.controller, amount, events);
  }
}

export function damagePlayer(
  state: GameState, target: PlayerId, amount: number, sourceId: string | null, controller: PlayerId | undefined,
  kind: DamageKind, events: GameEvent[],
): void {
  if (amount <= 0) return;
  state.players[target].life -= amount;
  emit(events, { type: 'damageDealt', target, source: sourceId, amount, kind, ...(controller ? { controller } : {}) });
  const src = sourceId ? findPermanent(state, sourceId)?.perm : undefined;
  if (src && controller) {
    const kws = keywordsOf(state, src);
    if (kws.has('lifelink')) gainLife(state, src.controller, amount, events);
  }
}

// ---------------------------------------------------------------------------
// Zone movement
// ---------------------------------------------------------------------------

export interface MoveResult {
  perm: Permanent;
  owner: PlayerId;
  controller: PlayerId;
  def: CardDef;
  wasToken: boolean;
}

/** Remove a permanent from the battlefield and send it to another zone. */
export function movePermToZone(
  state: GameState,
  permanentId: string,
  to: 'graveyard' | 'exile' | 'hand' | 'library' | 'battlefield',
  events: GameEvent[],
  opts: { reason?: string; toTop?: boolean; silent?: boolean } = {},
): MoveResult | null {
  const found = findPermanent(state, permanentId);
  if (!found) return null;
  const { perm, player } = found;
  const def = defOf(state, perm.id);
  const ps = state.players[player];
  const idx = ps.battlefield.findIndex((x) => x.id === perm.id);
  if (idx >= 0) ps.battlefield.splice(idx, 1);
  // Detach this aura from its target.
  if (perm.attachedTo) {
    const target = findPermanent(state, perm.attachedTo)?.perm;
    if (target) target.attachments = target.attachments.filter((x) => x !== perm.id);
  }
  // Auras attached to this permanent become unattached (SBA sends them to the graveyard).
  for (const aid of perm.attachments) {
    const a = findPermanent(state, aid)?.perm;
    if (a) a.attachedTo = undefined;
  }
  const wasToken = !!perm.isToken || isTokenId(state, perm.id);
  const owner = perm.owner;
  const dest = to === 'battlefield' ? 'graveyard' : to;
  if (!wasToken) {
    if (dest === 'graveyard') state.players[owner].graveyard.push(perm.id);
    else if (dest === 'exile') state.players[owner].exile.push(perm.id);
    else if (dest === 'hand') state.players[owner].hand.push(perm.id);
    else if (dest === 'library') {
      if (opts.toTop) state.players[owner].library.unshift(perm.id);
      else state.players[owner].library.push(perm.id);
    }
  }
  if (!opts.silent) {
    emit(events, {
      type: 'permanentLeft', owner, controller: perm.controller, card: def.id, permanentId: perm.id,
      to: dest, token: wasToken, reason: opts.reason ?? 'effect',
    });
  }
  return { perm, owner, controller: perm.controller, def, wasToken };
}

/** Put a card instance from a non-battlefield zone onto the battlefield. */
export function putCardOntoBattlefield(
  state: GameState, instanceId: string, controller: PlayerId,
  opts: { tapped?: boolean; isTokenDef?: boolean; auraTarget?: string; events?: GameEvent[]; reason?: string; runEtb?: boolean } = {},
): Permanent {
  const def = defOf(state, instanceId);
  const events = opts.events ?? [];
  const perm: Permanent = {
    id: instanceId,
    owner: controller,
    controller,
    tapped: !!opts.tapped || !!def.entersTapped,
    summoningSick: true,
    enteredTurn: state.turn,
    damage: 0,
    plus1Counters: 0,
    attachments: [],
    isToken: !!def.isToken,
  };
  if (opts.auraTarget) {
    const target = findPermanent(state, opts.auraTarget)?.perm;
    if (!target) return perm;
    perm.attachedTo = target.id;
    target.attachments.push(perm.id);
  }
  state.players[controller].battlefield.push(perm);
  emit(events, { type: 'permanentEntered', player: controller, card: def.id, permanentId: perm.id, token: !!def.isToken, tapped: perm.tapped });
  if (opts.auraTarget) emit(events, { type: 'permanentAttached', card: def.id, permanentId: perm.id, target: opts.auraTarget });
  if (def.cardTypes.includes('land') && opts.runEtb !== false) triggerLandfall(state, controller, perm.id, events);
  if (opts.runEtb !== false && def.etb?.length && !state.pending) {
    runEffects(state, { controller, sourceId: perm.id, targets: [] }, def.etb, 'none', events);
  }
  return perm;
}

/** Create a token permanent on the battlefield. */
export function createToken(
  state: GameState, controller: PlayerId, spec: { count: number; power: number; toughness: number; colors: Color[]; subtypes: string[]; name?: string; keywords?: Keyword[]; artifact?: boolean },
  events: GameEvent[],
): void {
  const subtypeLabel = spec.subtypes.length ? spec.subtypes.join(' ') : 'Creature';
  const artifact = !!spec.artifact;
  const defId = `token:${artifact ? 'artifact:' : ''}${spec.name ?? subtypeLabel}:${spec.power}:${spec.toughness}:${spec.colors.join('')}:${(spec.keywords ?? []).join(',')}`;
  if (!state.cardDefs[defId]) {
    const def: CardDef = {
      id: defId,
      name: spec.name ?? `${subtypeLabel} Token`,
      manaCost: null, manaValue: 0, colors: spec.colors,
      typeLine: `Token ${artifact ? 'Artifact ' : ''}Creature - ${subtypeLabel}`,
      cardTypes: artifact ? ['creature', 'artifact'] : ['creature'], supertypes: [], subtypes: spec.subtypes,
      power: spec.power, toughness: spec.toughness,
      keywords: spec.keywords ?? [], oracleText: '', isToken: true, tokenColors: spec.colors,
    };
    state.cardDefs[defId] = def;
  }
  for (let i = 0; i < spec.count; i++) {
    const id = `k${state.nextInstance++}`;
    state.cardOf[id] = defId;
    const perm: Permanent = {
      id, owner: controller, controller, tapped: false, summoningSick: true, enteredTurn: state.turn,
      damage: 0, plus1Counters: 0, attachments: [], isToken: true,
    };
    state.players[controller].battlefield.push(perm);
    emit(events, { type: 'permanentEntered', player: controller, card: defId, permanentId: id, token: true, tapped: false });
    emit(events, { type: 'tokenCreated', player: controller, permanentId: id, card: defId });
  }
}

function triggerLandfall(state: GameState, player: PlayerId, landId: string, events: GameEvent[]): void {
  if (state.phase !== 'play' || state.pending) return;
  for (const perm of [...state.players[player].battlefield]) {
    if (!findPermanent(state, perm.id)) continue;
    const def = defOf(state, perm.id);
    if (def.landfallTrigger?.length) {
      runEffects(state, { controller: player, sourceId: perm.id, targets: [] }, def.landfallTrigger, 'none', events);
      if (state.pending) break;
    }
  }
}

// ---------------------------------------------------------------------------
// Target resolution helpers
// ---------------------------------------------------------------------------

function targetAt(ctx: EffectCtx, idx: number): string | undefined {
  return ctx.targets[idx];
}

function resolvePlayerTargets(state: GameState, ctx: EffectCtx, target: EffectTarget): PlayerId[] {
  const opp = opponentOf(ctx.controller);
  switch (target) {
    case 'you':
    case 'self':
      return [ctx.controller];
    case 'opponent':
    case 'eachOpponent':
      return [opp];
    case 'eachPlayer':
      return ['p1', 'p2'];
    case 'triggerPlayer':
      return [ctx.controller];
    case 'chosen0':
    case 'chosen1':
    case 'chosen2': {
      const ref = targetAt(ctx, target === 'chosen0' ? 0 : target === 'chosen1' ? 1 : 2);
      return ref === 'p1' || ref === 'p2' ? [ref] : [];
    }
    default:
      return [];
  }
}

function resolvePermanentTargets(state: GameState, ctx: EffectCtx, target: string): Permanent[] {
  const out: Permanent[] = [];
  const add = (id: string | undefined) => {
    if (!id) return;
    const p = findPermanent(state, id)?.perm;
    if (p && !out.includes(p)) out.push(p);
  };
  const all = (): Permanent[] => [...state.players.p1.battlefield, ...state.players.p2.battlefield];
  const opp = opponentOf(ctx.controller);
  switch (target) {
    case 'chosen0': add(targetAt(ctx, 0)); break;
    case 'chosen1': add(targetAt(ctx, 1)); break;
    case 'chosen2': add(targetAt(ctx, 2)); break;
    case 'self':
    case 'triggerCreature':
      add(ctx.sourceId);
      break;
    case 'allCreatures':
      for (const p of all()) if (isCreaturePerm(state, p)) out.push(p);
      break;
    case 'allOtherCreatures':
      for (const p of all()) if (isCreaturePerm(state, p) && p.id !== ctx.sourceId) out.push(p);
      break;
    case 'creaturesYouControl':
      for (const p of state.players[ctx.controller].battlefield) if (isCreaturePerm(state, p)) out.push(p);
      break;
    case 'otherCreaturesYouControl':
      for (const p of state.players[ctx.controller].battlefield) if (isCreaturePerm(state, p) && p.id !== ctx.sourceId) out.push(p);
      break;
    case 'opponentsCreatures':
      for (const p of state.players[opp].battlefield) if (isCreaturePerm(state, p)) out.push(p);
      break;
    case 'allArtifacts':
      for (const p of all()) if (defOf(state, p.id).cardTypes.includes('artifact')) out.push(p);
      break;
    case 'allEnchantments':
      for (const p of all()) if (defOf(state, p.id).cardTypes.includes('enchantment')) out.push(p);
      break;
    case 'allNonlandPermanents':
      for (const p of all()) if (!defOf(state, p.id).cardTypes.includes('land')) out.push(p);
      break;
    default:
      break;
  }
  return out;
}

function isCreaturePerm(state: GameState, p: Permanent): boolean {
  return defOf(state, p.id).cardTypes.includes('creature');
}

function addPump(perm: Permanent, power: number, toughness: number, keywords: Keyword[] | undefined, sourceId?: string): void {
  if (!perm.modifiers) perm.modifiers = [];
  perm.modifiers.push({ power, toughness, ...(keywords?.length ? { keywords } : {}), expires: 'endOfTurn', ...(sourceId ? { sourceId } : {}) });
}

// ---------------------------------------------------------------------------
// Immediate effects
// ---------------------------------------------------------------------------

function applyImmediateEffect(
  state: GameState, ctx: EffectCtx, e: Exclude<Effect, { kind: 'discard' | 'scry' | 'searchLand' }>,
  events: GameEvent[], stackKind: DamageKind, remaining: Effect[] = [], after: AfterEffect = 'none',
): void {
  const opp = opponentOf(ctx.controller);
  switch (e.kind) {
    case 'damage': {
      const amount = Math.max(0, e.amount);
      const t = e.target;
      if (t === 'chosen0' || t === 'chosen1') {
        const ref = targetAt(ctx, t === 'chosen0' ? 0 : 1);
        if (!ref) break;
        if (ref === 'p1' || ref === 'p2') damagePlayer(state, ref, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
        else {
          const perm = findPermanent(state, ref)?.perm;
          if (perm) damagePermanent(state, perm, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
        }
      } else if (t === 'self' || t === 'triggerCreature') {
        const perm = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
        if (perm) damagePermanent(state, perm, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
      } else if (t === 'opponent') {
        damagePlayer(state, opp, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
      } else if (t === 'eachOpponent') {
        damagePlayer(state, opp, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
      } else if (t === 'eachPlayer') {
        // In two-player Magic, "each player" includes both players; the controller is also dealt damage.
        damagePlayer(state, ctx.controller, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
        damagePlayer(state, opp, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
      } else if (t === 'allCreatures' || t === 'eachCreature') {
        for (const p of [...state.players.p1.battlefield, ...state.players.p2.battlefield]) {
          if (isCreaturePerm(state, p)) damagePermanent(state, p, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
        }
      } else if (t === 'opponentsCreatures') {
        for (const p of [...state.players[opp].battlefield]) {
          if (isCreaturePerm(state, p)) damagePermanent(state, p, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
        }
      } else if (t === 'creaturesYouControl') {
        for (const p of [...state.players[ctx.controller].battlefield]) {
          if (isCreaturePerm(state, p)) damagePermanent(state, p, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
        }
      } else if (t === 'allOtherCreatures') {
        for (const p of [...state.players.p1.battlefield, ...state.players.p2.battlefield]) {
          if (isCreaturePerm(state, p) && p.id !== ctx.sourceId) damagePermanent(state, p, amount, ctx.sourceId ?? null, ctx.controller, stackKind, events);
        }
      }
      break;
    }
    case 'destroy': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        if (hasKeyword(state, perm, 'indestructible')) continue;
        perm.markedDestroyed = true;
      }
      break;
    }
    case 'exile': {
      const perms = resolvePermanentTargets(state, ctx, e.target);
      for (const perm of perms) {
        if (e.controllerGainsLife) {
          const gain = effectivePower(state, perm);
          gainLife(state, perm.controller, gain, events);
        }
        movePermToZone(state, perm.id, 'exile', events, { reason: 'exile' });
      }
      break;
    }
    case 'returnToHand': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        movePermToZone(state, perm.id, 'hand', events, { reason: 'returnToHand' });
      }
      break;
    }
    case 'pump': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        addPump(perm, e.power, e.toughness, e.keywords, ctx.sourceId);
      }
      break;
    }
    case 'tap': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) perm.tapped = true;
      break;
    }
    case 'untap': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) perm.tapped = false;
      break;
    }
    case 'addCounters': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) perm.plus1Counters += e.count;
      break;
    }
    case 'fight': {
      const a = findPermanent(state, targetAt(ctx, e.a === 'chosen0' ? 0 : 1) ?? '')?.perm;
      const b = findPermanent(state, targetAt(ctx, e.b === 'chosen0' ? 0 : 1) ?? '')?.perm;
      if (!a || !b || a.id === b.id) break;
      const pa = effectivePower(state, a);
      const pb = effectivePower(state, b);
      const aKws = keywordsOf(state, a);
      const bKws = keywordsOf(state, b);
      // Simultaneous damage; use current power before any state-based actions. A creature with
      // 0 power deals no damage (so its deathtouch/lifelink do nothing).
      if (pb > 0) {
        a.damage += pb;
        if (bKws.has('deathtouch')) a.deathtouchDamage = true;
        emit(events, { type: 'damageDealt', target: a.id, source: b.id, amount: pb, kind: 'fight', controller: b.controller });
      }
      if (pa > 0) {
        b.damage += pa;
        if (aKws.has('deathtouch')) b.deathtouchDamage = true;
        emit(events, { type: 'damageDealt', target: b.id, source: a.id, amount: pa, kind: 'fight', controller: a.controller });
      }
      if (aKws.has('lifelink') && pa > 0) gainLife(state, a.controller, pa, events);
      if (bKws.has('lifelink') && pb > 0) gainLife(state, b.controller, pb, events);
      break;
    }
    case 'draw': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) drawCards(state, p, e.count, events);
      break;
    }
    case 'gainLife': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) gainLife(state, p, e.amount, events);
      break;
    }
    case 'loseLife': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) loseLife(state, p, e.amount, events);
      break;
    }
    case 'mill': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) {
        const ps = state.players[p];
        const n = Math.min(e.count, ps.library.length);
        const moved = ps.library.splice(0, n);
        ps.graveyard.push(...moved);
        if (moved.length) emit(events, { type: 'cardsMoved', player: p, cards: moved.map((id) => state.cardOf[id] ?? id), from: 'library', to: 'graveyard', count: moved.length });
      }
      break;
    }
    case 'createTokens': {
      createToken(state, ctx.controller, e, events);
      break;
    }
    case 'counterSpell': {
      counterStackItem(state, ctx.targets[0], events);
      break;
    }
    case 'counterUnlessPay': {
      const targetId = ctx.targets[0];
      const item = targetId ? findStackItem(state, targetId) : undefined;
      if (!item) break;
      const spellController = item.controller;
      const parsedCost = `{${e.amount}}`;
      if (!canPayMana(state, spellController, parsedCost)) {
        counterStackItem(state, targetId, events);
        break;
      }
      // Pause and ask the spell's controller whether to pay.
      requestChoice(state, events, {
        player: spellController, kind: 'yesNo', purpose: 'counterUnlessPay',
        prompt: `Pay {${e.amount}} to stop your ${item.kind === 'spell' ? cardNameOf(state, item.card) : 'ability'} from being countered?`,
        resume: {
          effect: { kind: 'counterUnlessPay', player: spellController, spellId: targetId!, amount: e.amount, cost: parsedCost },
          ctx, remaining, after,
        },
      });
      break;
    }
    case 'returnFromGraveyardToHand': {
      const id = ctx.targets[0];
      if (!id) break;
      const ps = state.players[ctx.controller];
      const idx = ps.graveyard.indexOf(id);
      if (idx < 0) break;
      ps.graveyard.splice(idx, 1);
      ps.hand.push(id);
      emit(events, { type: 'cardsMoved', player: ctx.controller, cards: [state.cardOf[id] ?? id], from: 'graveyard', to: 'hand', count: 1 });
      break;
    }
    case 'noop':
      break;
    default:
      break;
  }
}

export function counterStackItem(state: GameState, stackId: string | undefined, events: GameEvent[]): boolean {
  if (!stackId) return false;
  const idx = state.stack.findIndex((x) => x.id === stackId);
  if (idx < 0) return false;
  const item = state.stack[idx]!;
  state.stack.splice(idx, 1);
  if (item.kind === 'spell') {
    const owner = state.players[item.controller];
    owner.graveyard.push(item.card);
    emit(events, { type: 'spellCountered', player: item.controller, card: defOf(state, item.card).id, by: 'countermagic' });
  } else {
    emit(events, { type: 'spellCountered', player: item.controller, card: defOf(state, item.card).id, by: 'countermagic' });
  }
  return true;
}

// ---------------------------------------------------------------------------
// Choices and the effect loop
// ---------------------------------------------------------------------------

function requestChoice(
  state: GameState, events: GameEvent[],
  opts: {
    player: PlayerId; kind: PendingChoice['kind']; purpose: string; prompt: string; zone?: PendingChoice['zone'];
    candidates?: CardRef[]; min?: number; max?: number; options?: string[]; resume: PendingChoice['resume'];
  },
): void {
  const id = `c${state.nextChoiceId++}`;
  const pending: PendingChoice = {
    id, player: opts.player, kind: opts.kind, purpose: opts.purpose, prompt: opts.prompt,
    ...(opts.zone ? { zone: opts.zone } : {}), ...(opts.candidates ? { candidates: opts.candidates } : {}),
    ...(opts.min !== undefined ? { min: opts.min } : {}), ...(opts.max !== undefined ? { max: opts.max } : {}),
    ...(opts.options ? { options: opts.options } : {}), resume: opts.resume,
  };
  state.pending = pending;
  emit(events, { type: 'choiceRequested', player: opts.player, choiceId: id, purpose: opts.purpose });
}

function handCandidates(state: GameState, player: PlayerId): CardRef[] {
  return state.players[player].hand.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' }));
}

/**
 * Run a list of effects in order. Returns null if a pending choice interrupted
 * resolution, otherwise the `after` marker so the caller can finish the action.
 */
export function runEffects(
  state: GameState, ctx: EffectCtx, effects: Effect[], after: AfterEffect, events: GameEvent[], stackKind: DamageKind = 'spell',
): AfterEffect | null {
  for (let i = 0; i < effects.length; i++) {
    if (state.phase === 'ended' || state.pending) return null;
    const e = effects[i]!;
    const remaining = effects.slice(i + 1);
    switch (e.kind) {
      case 'discard': {
        const players = resolvePlayerTargets(state, ctx, e.player);
        const player = players[0];
        if (!player) break;
        const hand = state.players[player].hand;
        if (hand.length === 0) break;
        const n = Math.min(e.count, hand.length);
        requestChoice(state, events, {
          player, kind: 'cards', purpose: 'discard', prompt: `Discard ${n} card${n === 1 ? '' : 's'}.`, zone: 'hand',
          candidates: handCandidates(state, player), min: n, max: n,
          resume: { effect: { kind: 'discard', player, count: n }, ctx, remaining, after },
        });
        return null;
      }
      case 'scry': {
        const players = resolvePlayerTargets(state, ctx, e.player);
        const player = players[0];
        if (!player) break;
        const lib = state.players[player].library;
        const n = Math.min(e.count, lib.length);
        if (n <= 0) break;
        const candidates: CardRef[] = lib.slice(0, n).map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' }));
        requestChoice(state, events, {
          player, kind: 'cards', purpose: 'scry', zone: 'library',
          prompt: `Scry ${n}: choose any number of the top ${n} card${n === 1 ? '' : 's'} to put on the bottom of your library.`,
          candidates, min: 0, max: n,
          resume: { effect: { kind: 'scry', player, count: n }, ctx, remaining, after },
        });
        return null;
      }
      case 'searchLand': {
        const player = ctx.controller;
        const lib = state.players[player].library;
        const lands = lib.filter((id) => isBasicLand(defOf(state, id)));
        if (lands.length === 0) {
          state.players[player].library = shuffle(lib, state);
          emit(events, { type: 'libraryShuffled', player });
          break;
        }
        const n = Math.min(e.count, lands.length);
        requestChoice(state, events, {
          player, kind: 'cards', purpose: 'search', zone: 'library',
          prompt: e.count > 1 ? `Search your library for up to ${n} basic land cards.` : 'Search your library for a basic land card.',
          candidates: lands.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' })), min: n, max: n,
          resume: { effect: { kind: 'searchLand', player, count: n, tapped: e.tapped, ...(e.oneToHand ? { oneToHand: true } : {}) }, ctx, remaining, after },
        });
        return null;
      }
      default: {
        applyImmediateEffect(state, ctx, e, events, stackKind, remaining, after);
        if (state.pending) return null;
        break;
      }
    }
  }
  if (after === 'finishResolution') {
    // The caller (flow or action dispatcher) runs state-based actions and priority after it regains control.
    return 'finishResolution';
  }
  return after;
}

// ---------------------------------------------------------------------------
// Resolving pending choices
// ---------------------------------------------------------------------------

function moveSelectedFromHandToGraveyard(state: GameState, player: PlayerId, selected: string[], events: GameEvent[]): void {
  const ps = state.players[player];
  for (const id of selected) {
    const idx = ps.hand.indexOf(id);
    if (idx < 0) continue;
    ps.hand.splice(idx, 1);
    ps.graveyard.push(id);
    emit(events, { type: 'cardDiscarded', player, card: state.cardOf[id] ?? id });
  }
}

/** Complete the currently pending choice. Throws an Error with a readable message on invalid input. */
export function completePendingEffect(state: GameState, action: Extract<Action, { type: 'resolveChoice' }>, events: GameEvent[]): AfterEffect | null {
  const pending = state.pending;
  if (!pending) throw new Error('There is no pending choice');
  if (action.choiceId !== pending.id) throw new Error('That choice is no longer pending');
  const resume = pending.resume;
  const ctx = resume.ctx;
  const effect = resume.effect;

  if (pending.kind === 'cards') {
    const selected = action.selected ?? [];
    if (!Array.isArray(selected) || selected.some((x) => typeof x !== 'string')) throw new Error('Invalid selection');
    const unique = [...new Set(selected)];
    if (unique.length !== selected.length) throw new Error('A card can only be selected once');
    const min = pending.min ?? 0;
    const max = pending.max ?? (pending.candidates?.length ?? 0);
    if (selected.length < min || selected.length > max) throw new Error(`Select ${min === max ? min : `${min}-${max}`} card${max === 1 ? '' : 's'}`);
    const candidateIds = new Set((pending.candidates ?? []).map((c) => c.instanceId));
    if (selected.some((id) => !candidateIds.has(id))) throw new Error('Selected a card that is not a valid option');

    if (effect.kind === 'discard' || effect.kind === 'cleanupDiscard') {
      const ps = state.players[effect.player];
      // Selected cards must still be in hand.
      if (selected.some((id) => !ps.hand.includes(id))) throw new Error('Selected a card that is not in hand');
      moveSelectedFromHandToGraveyard(state, effect.player, selected, events);
    } else if (effect.kind === 'scry') {
      const ps = state.players[effect.player];
      const top = ps.library.slice(0, effect.count);
      const topSet = new Set(top);
      if (selected.some((id) => !topSet.has(id))) throw new Error('Selected a card that is not on top of your library');
      const rest = top.filter((id) => !selected.includes(id));
      // Keep selected order for the bottom, preserving top order otherwise.
      const bottom = selected.filter((id) => topSet.has(id));
      ps.library = [...rest, ...ps.library.slice(effect.count), ...bottom];
      emit(events, { type: 'scryed', player: effect.player, count: effect.count });
    } else if (effect.kind === 'searchLand') {
      const ps = state.players[effect.player];
      // In order selected: first to battlefield (tapped), extras to hand when oneToHand.
      let first = true;
      for (const id of selected) {
        const idx = ps.library.indexOf(id);
        if (idx < 0) continue;
        ps.library.splice(idx, 1);
        if (effect.oneToHand && !first) {
          ps.hand.push(id);
          emit(events, { type: 'searched', player: effect.player, card: state.cardOf[id] ?? '', to: 'hand' });
        } else {
          const perm = putCardOntoBattlefield(state, id, effect.player, { tapped: effect.tapped, events, reason: 'search' });
          emit(events, { type: 'searched', player: effect.player, card: state.cardOf[id] ?? '', to: 'battlefield' });
          void perm;
        }
        first = false;
      }
      ps.library = shuffle(ps.library, state);
      emit(events, { type: 'libraryShuffled', player: effect.player });
    } else if (effect.kind === 'mulliganBottom') {
      const ps = state.players[effect.player];
      for (const id of selected) {
        const idx = ps.hand.indexOf(id);
        if (idx < 0) continue;
        ps.hand.splice(idx, 1);
        ps.library.push(id);
      }
      if (selected.length) emit(events, { type: 'cardsMoved', player: effect.player, cards: selected.map((id) => state.cardOf[id] ?? id), from: 'hand', to: 'library', count: selected.length });
    }
  } else if (pending.kind === 'yesNo') {
    const yes = action.yes === true;
    if (action.yes !== undefined && typeof action.yes !== 'boolean') throw new Error('Invalid answer');
    if (effect.kind === 'counterUnlessPay') {
      if (yes && payManaCost(state, effect.player, effect.cost, events)) {
        // The spell's controller paid; the counterspell does nothing.
      } else {
        counterStackItem(state, effect.spellId, events);
      }
    }
  } else if (pending.kind === 'option') {
    const option = action.option;
    if (typeof option !== 'number' || !Number.isInteger(option) || option < 0 || option >= (pending.options?.length ?? 0)) {
      throw new Error('Choose one of the listed options');
    }
  }

  state.pending = null;
  emit(events, { type: 'choiceResolved', player: pending.player, choiceId: pending.id });
  // Execute the rest of the interrupted effect list.
  if (resume.remaining.length === 0) return resume.after;
  return runEffects(state, ctx, resume.remaining, resume.after, events, 'spell');
}

/** Build a legal resolveChoice action for a pending "yes/no" prompt (helper for tests/UI). */
export function yesNoAction(choiceId: string, yes: boolean): Action {
  return { type: 'resolveChoice', choiceId, yes };
}

// ---------------------------------------------------------------------------
// State-based actions
// ---------------------------------------------------------------------------

interface DiedInfo {
  cardId: string;
  controller: PlayerId;
  permId: string;
  def: CardDef;
}

export function checkStateBasedActions(state: GameState, events: GameEvent[]): void {
  if (state.phase !== 'play') return;
  let guard = 0;
  while (guard++ < 60 && state.phase === 'play') {
    // Player loss conditions.
    const lost: PlayerId[] = [];
    for (const p of ['p1', 'p2'] as const) {
      if (state.players[p].life <= 0 || state.players[p].deckOut) lost.push(p);
    }
    if (lost.length > 0) {
      let winner: PlayerId;
      if (lost.length === 2) winner = opponentOf(state.activePlayer);
      else winner = opponentOf(lost[0]!);
      const reason = state.players[lost[0]!].deckOut && state.players[lost[0]!].life > 0 ? 'deckOut' : 'life';
      endGame(state, winner, reason, events);
      return;
    }

    let changed = false;
    const died: DiedInfo[] = [];

    // Creatures with lethal damage, toughness 0, or destroyed effects — and any other
    // permanent (land, artifact, enchantment) marked by a destroy effect.
    for (const p of ['p1', 'p2'] as const) {
      for (const perm of [...state.players[p].battlefield]) {
        if (!findPermanent(state, perm.id)) continue;
        const def = defOf(state, perm.id);
        const kws = keywordsOf(state, perm);
        const destroyed = !!perm.markedDestroyed;
        const isCreature = def.cardTypes.includes('creature');
        if (!isCreature) {
          if (destroyed) {
            if (kws.has('indestructible')) {
              perm.markedDestroyed = false;
            } else {
              movePermToZone(state, perm.id, 'graveyard', events, { reason: 'destroy' });
              changed = true;
            }
          }
          continue;
        }
        const tough = effectiveToughness(state, perm);
        const lethalDamage = perm.damage >= tough || (tough <= 0 && perm.damage >= 0) || (!!perm.deathtouchDamage && perm.damage > 0);
        if (kws.has('indestructible') && tough > 0) {
          if (destroyed) perm.markedDestroyed = false;
          continue;
        }
        if (lethalDamage || destroyed) {
          const reason: 'damage' | 'destroy' | 'toughness' = destroyed && !(perm.damage >= tough) ? 'destroy' : (tough <= 0 ? 'toughness' : 'damage');
          const moved = movePermToZone(state, perm.id, 'graveyard', events, { reason });
          if (moved) {
            emit(events, { type: 'creatureDestroyed', permanentId: perm.id, card: def.id, controller: perm.controller, reason });
            if (def.dies?.length) died.push({ cardId: def.id, controller: perm.controller, permId: perm.id, def });
          }
          changed = true;
        }
      }
    }

    // Auras attached to nothing / to an illegal object go to the graveyard.
    for (const p of ['p1', 'p2'] as const) {
      for (const perm of [...state.players[p].battlefield]) {
        if (!findPermanent(state, perm.id)) continue;
        const def = defOf(state, perm.id);
        const isAura = def.subtypes.some((s) => s.toLowerCase() === 'aura') || (def.cardTypes.includes('enchantment') && def.static?.some((s) => s.kind === 'attachedPump' || s.kind === 'attachedCantAttackOrBlock'));
        if (!isAura) continue;
        const valid = !!perm.attachedTo && !!findPermanent(state, perm.attachedTo);
        if (!valid) {
          movePermToZone(state, perm.id, 'graveyard', events, { reason: 'aura' });
          changed = true;
        }
      }
    }

    // Run dies triggers once after the board has settled for this pass.
    for (const d of died) {
      if (state.phase !== 'play' || state.pending) break;
      runDiesTrigger(state, d.controller, d.permId, d.def, events);
    }

    if (!changed) break;
    if (state.pending) break;
  }
}

/** Run a creature's "when this creature dies" trigger (after it has been put into a graveyard). */
export function runDiesTrigger(state: GameState, controller: PlayerId, permId: string, def: CardDef, events: GameEvent[]): void {
  if (!def.dies?.length || state.phase !== 'play' || state.pending) return;
  runEffects(state, { controller, sourceId: permId, targets: [] }, def.dies, 'none', events, 'ability');
}

export function endGame(state: GameState, winner: PlayerId, reason: GameState['endReason'], events: GameEvent[]): void {
  if (state.phase === 'ended') return;
  state.phase = 'ended';
  state.winner = winner;
  state.endReason = reason;
  state.priority = null;
  state.pending = null;
  emit(events, { type: 'gameEnded', winner, reason: reason ?? 'life' });
}

/** Ask a player who kept a mulligan hand to put `count` cards on the bottom of their library. */
export function requestMulliganBottom(state: GameState, player: PlayerId, count: number, events: GameEvent[]): void {
  requestChoice(state, events, {
    player, kind: 'cards', purpose: 'mulliganBottom', zone: 'hand',
    prompt: `London mulligan: put ${count} card${count === 1 ? '' : 's'} from your hand on the bottom of your library.`,
    candidates: handCandidates(state, player), min: count, max: count,
    resume: {
      effect: { kind: 'mulliganBottom', player, count },
      ctx: { controller: player, targets: [] }, remaining: [], after: 'finishMulligan',
    },
  });
}

/** Discard down to the maximum hand size at cleanup (returns true if a choice was created). */
export function cleanupDiscard(state: GameState, player: PlayerId, events: GameEvent[]): boolean {
  const hand = state.players[player].hand;
  const excess = hand.length - MAX_HAND_SIZE;
  if (excess <= 0) return false;
  const candidates = handCandidates(state, player);
  requestChoice(state, events, {
    player, kind: 'cards', purpose: 'cleanupDiscard', zone: 'hand',
    prompt: `Discard ${excess} card${excess === 1 ? '' : 's'} down to ${MAX_HAND_SIZE}.`,
    candidates, min: excess, max: excess,
    resume: { effect: { kind: 'cleanupDiscard', player, count: excess }, ctx: { controller: player, targets: [] }, remaining: [], after: 'finishCleanup' },
  });
  return true;
}

/** Clear marked damage and temporary modifiers at end of turn. */
export function clearEndOfTurnEffects(state: GameState): void {
  for (const p of ['p1', 'p2'] as const) {
    for (const perm of state.players[p].battlefield) {
      perm.damage = 0;
      perm.deathtouchDamage = false;
      perm.markedDestroyed = false;
      if (perm.modifiers?.length) {
        perm.modifiers = perm.modifiers.filter((m) => m.expires !== 'endOfTurn');
        if (perm.modifiers.length === 0) delete perm.modifiers;
      }
      delete perm.abilityUses;
    }
  }
}

/** Discard N cards at random (used by the computer / tests when a random discard is needed). */
export function randomDiscard(state: GameState, player: PlayerId, count: number, events: GameEvent[]): void {
  const ps = state.players[player];
  const n = Math.min(count, ps.hand.length);
  for (let i = 0; i < n; i++) {
    const idx = Math.floor(nextRandom(state) * ps.hand.length);
    const id = ps.hand.splice(idx, 1)[0]!;
    ps.graveyard.push(id);
    emit(events, { type: 'cardDiscarded', player, card: state.cardOf[id] ?? id });
  }
}
