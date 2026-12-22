// More kinds of tokens and copies: predefined tokens, tokens that are not creatures, copies of cards that are not on the
// battlefield, effects done once for each of several objects, and copies of abilities.
import type {
  Amt, CardDef, CardType, Cond, CopyExcept, Effect, EffectCtx, EffectTarget, GameEvent, GameState, ObjectsOf, Permanent, PlayerId, Query, QueryKind, QueuedTrigger, StackItem, TokenAbilities,
} from './types.js';
import { cardInZoneMatches, defOf, effectivePower, effectiveToughness, evalAmt, findPermanent, isQuery, parseQuery, permMatches, permsMatching, targetCandidates } from './core.js';
import { lastDef } from './layers.js';
import { asItWas } from './multipart.js';
import { changeControl, resolvePermanentTargets, resolvePlayerTargets } from './effects.js';
import { spellParts } from './legal.js';
import { splitPaid } from './castways.js';
import { putCounters } from './amounts.js';
import { copiedDef, copyableDef, copyOnStack, stackItemFor } from './zones.js';

// ---------------------------------------------------------------------------
// Mana that some spells can't be cast with
// ---------------------------------------------------------------------------

let spellPaid: Pick<CardDef, 'cardTypes'> | undefined;
/** Something that is not an artifact, for spells cast face down. */
export const FACE_DOWN_SPELL: Pick<CardDef, 'cardTypes'> = { cardTypes: ['creature'] };

/** While `run` works out or pays a mana cost, that cost is for casting this spell. */
export function forSpell<T>(def: Pick<CardDef, 'cardTypes'>, run: () => T): T {
  const was = spellPaid;
  spellPaid = def;
  try { return run(); } finally { spellPaid = was; }
}

/** A Powerstone's mana can't be spent to cast a nonartifact spell. */
export const manaBarred = (def: CardDef): boolean => !!def.mana?.artifactOnly && !!spellPaid && !spellPaid.cardTypes.includes('artifact');

// ---------------------------------------------------------------------------
// Predefined tokens
// ---------------------------------------------------------------------------

export const MORE_TOKENS = {
  Powerstone: { oracleText: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.", mana: { colors: ['C'], artifactOnly: true } },
  Vibranium: { oracleText: "Indestructible\n{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.", keywords: ['indestructible'], mana: { colors: ['C'], artifactOnly: true } },
  Heartwood: { oracleText: '{T}: Add {R} or {G}.', colors: ['R', 'G'], tokenColors: ['R', 'G'], mana: { colors: ['R', 'G'] } },
  Shard: {
    typeLine: 'Token Enchantment - Shard', cardTypes: ['enchantment'], oracleText: '{2}, Sacrifice this enchantment: Scry 1, then draw a card.',
    activated: [{ name: 'Scry 1, then draw a card', cost: { mana: '{2}', sacrifice: true }, effects: [{ kind: 'scry', player: 'you', count: 1 }, { kind: 'draw', player: 'you', count: 1 }] }],
  },
  Incubator: { oracleText: '{2}: Transform this artifact.', activated: [{ name: 'Transform this artifact', cost: { mana: '{2}' }, effects: [{ kind: 'become', def: 'phyrexian' }] }] },
} satisfies Record<string, Partial<CardDef>>;

/** Roles beyond the first few. */
export const MORE_ROLES: Record<string, Partial<CardDef>> = {
  Royal: { oracleText: 'Enchanted creature gets +1/+1 and has ward {1}.', static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1, keywords: ['ward:{1}'] }] },
  Cursed: { oracleText: 'Enchanted creature is 1/1.', static: [{ kind: 'change', to: 'attached', power: 1, toughness: 1 }] },
  Virtuous: { oracleText: 'Enchanted creature gets +1/+1 for each enchantment you control.', static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1, per: { n: 'count', q: 'q:{"t":["enchantment"],"ctl":"you"}' } }] },
  'Young Hero': {
    oracleText: 'Enchanted creature has "Whenever this creature attacks, if its toughness is 3 or less, put a +1/+1 counter on it."',
    static: [{
      kind: 'change', to: 'attached', text: 'Whenever this creature attacks, if its toughness is 3 or less, put a +1/+1 counter on it.',
      triggers: [{ on: 'attacks', who: 'self', if: { k: 'is', of: 'self', q: 'q:{"tmax":3}' }, text: 'Put a +1/+1 counter on it', effects: [{ kind: 'addCounters', target: 'self', count: 1 }] }],
    }],
  },
  Huntsman: {
    oracleText: 'Enchanted creature gets +1/+1 and has "{T}: Add {G}."',
    static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1 }, { kind: 'change', to: 'attached', text: '{T}: Add {G}.', mana: { colors: ['G'] } }],
  },
  Chef: {
    oracleText: 'Enchanted creature gets +1/+1 and has "Whenever this creature attacks, create a Food token."',
    static: [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1 }, {
      kind: 'change', to: 'attached', text: 'Whenever this creature attacks, create a Food token.',
      triggers: [{ on: 'attacks', who: 'self', text: 'Create a Food token', effects: [{ kind: 'namedToken', name: 'Food', count: 1 }] }],
    }],
  },
};

// ---------------------------------------------------------------------------
// Objects an ability knows about
// ---------------------------------------------------------------------------

type Ctx = Partial<EffectCtx> & { controller: PlayerId };
const PLAYERS = ['p1', 'p2'] as const;
const isPlayerId = (id: string): id is PlayerId => id === 'p1' || id === 'p2';

/** The ids behind a description, whether or not the objects are still where they were. */
export function objectIds(state: GameState, ctx: Ctx, of: ObjectsOf): string[] {
  switch (of) {
    case 'mem': return ctx.mem ?? [];
    case 'pool': return ctx.pool ?? [];
    case 'gone': return [...new Set(ctx.goneIds ?? [])];
    case 'paid': return ctx.paid ?? [];
    case 'linked': return state.linked?.[ctx.sourceId ?? ''] ?? state.left?.[ctx.sourceId ?? '']?.linked ?? [];
    case 'targets': return (ctx.targets ?? []).filter((x) => x && !isPlayerId(x));
    case 'milled': case 'discarded': case 'exiledCards': return (ctx.movedCards ?? []).filter((x) => x.how === of).map((x) => x.card);
    case 'self': return ctx.sourceId ? [ctx.sourceId] : [];
    case 'subject': return ctx.subject ? [ctx.subject] : [];
    case 'aimed': return [...new Set(state.stack.find((x) => x.kind === 'spell' && x.card === ctx.subject)?.targets ?? state.goneSpells?.[ctx.subject ?? '']?.targets ?? [])].filter((x) => x && !!findPermanent(state, x));
    default: {
      const slot = /^chosen(\d)$/.exec(of);
      if (slot) { const id = ctx.targets?.[Number(slot[1])]; return id && !isPlayerId(id) ? [id] : []; }
      return resolvePermanentTargets(state, { targets: [], ...ctx }, of).map((x) => x.id);
    }
  }
}

/** The same, only those of one player (its controller, or the owner of a card). */
function objectsOf(state: GameState, ctx: Ctx, of: ObjectsOf, who: EffectTarget | undefined): string[] {
  const all = objectIds(state, ctx, of);
  if (!who) return all;
  const whose = resolvePlayerTargets(state, { targets: [], ...ctx }, who);
  if (of === 'milled' || of === 'discarded' || of === 'exiledCards') return (ctx.movedCards ?? []).filter((x) => x.how === of && whose.includes(x.p)).map((x) => x.card);
  return all.filter((id) => whose.includes((findPermanent(state, id)?.perm ?? state.left?.[id]?.perm)?.controller ?? ownerOf(state, id)[0]!));
}

/** Does this object match, as it is or last was on the battlefield, or as a card? */
export function objectMatches(state: GameState, ctx: Ctx, id: string, q: QueryKind | undefined): boolean {
  if (!q) return true;
  const parsed = parseQuery(q);
  const perm = findPermanent(state, id)?.perm ?? state.left?.[id]?.perm;
  if (perm && !parsed.z) return asItWas(state, id, () => permMatches(state, perm, parsed, ctx.controller, ctx.sourceId));
  const def = cardOfId(state, id);
  return !!def && !(def.isToken && !perm) && cardInZoneMatches(def, parsed);
}

/** The card behind an id: a card somewhere, a spell on the stack (also one that has left it), or the name of a card itself. */
function cardOfId(state: GameState, id: string): CardDef | undefined {
  if (state.cardOf[id]) return defOf(state, id);
  const spell = spellOfId(state, id);
  return spell ? state.cardDefs[spell.as ?? ''] ?? defOf(state, spell.card) : state.cardDefs[id];
}
const spellOfId = (state: GameState, id: string): StackItem | undefined => state.stack.find((x) => x.id === id) ?? Object.values(state.goneSpells ?? {}).find((x) => x.id === id);

/** Whose card or permanent this is. */
export function ownerOf(state: GameState, id: string | undefined): PlayerId[] {
  if (!id) return [];
  if (isPlayerId(id)) return [id];
  const perm = findPermanent(state, id)?.perm ?? state.left?.[id]?.perm;
  if (perm) return [perm.owner];
  const spell = spellOfId(state, id);
  if (spell) return [spell.owner ?? spell.controller];
  return PLAYERS.filter((p) => (['graveyard', 'exile', 'hand', 'library'] as const).some((z) => state.players[p][z].includes(id)));
}

function objectValue(state: GameState, id: string, of: 'power' | 'toughness' | 'mv' | 'counters'): number {
  const perm = findPermanent(state, id)?.perm;
  if (perm) return Math.max(0, of === 'mv' ? defOf(state, id).manaValue : of === 'counters' ? perm.plus1Counters : of === 'power' ? effectivePower(state, perm) : effectiveToughness(state, perm));
  const left = state.left?.[id];
  if (left) return Math.max(0, left[of]);
  const def = cardOfId(state, id);
  // The value of X counts while a spell is on the stack.
  const spell = of === 'mv' ? spellOfId(state, id) : undefined;
  if (spell?.x) return (def?.manaValue ?? 0) + spell.x * (def?.manaCost?.split('{X}').length ?? 1) - spell.x;
  return Math.max(0, (of === 'mv' ? def?.manaValue : of === 'counters' ? 0 : def?.[of]) ?? 0);
}

export function objectAmount(state: GameState, a: Extract<Amt, { n: 'objs' | 'log' }>, ctx: Ctx): number {
  if (a.n === 'log') {
    const log = (state.turnFacts?.log ?? []).filter((x) => x.ev === a.ev && (a.who === 'any' || (x.p === ctx.controller) === (a.who === 'you')));
    return log.filter((x) => (findPermanent(state, x.id) || state.left?.[x.id]) && objectMatches(state, ctx, x.id, a.q)).length;
  }
  const ids = objectsOf(state, ctx, a.of, a.whose).filter((id) => objectMatches(state, ctx, id, a.q));
  if (a.types) return new Set(ids.flatMap((id) => cardOfId(state, id)?.cardTypes ?? [])).size;
  if (!a.sum) return ids.length;
  const values = ids.map((id) => objectValue(state, id, a.sum!));
  return a.best ? Math.max(0, ...values) : values.reduce((n, v) => n + v, 0);
}

export function hasStatus(state: GameState, c: Extract<Cond, { k: 'status' }>, ctx: Ctx): boolean {
  const p = c.who === 'you' ? ctx.controller : c.who === 'opp' ? PLAYERS.find((x) => x !== ctx.controller)! : ctx.subjectPlayer;
  if (!p) return false;
  return c.what === 'turn' ? state.activePlayer === p : c.what === 'dungeon' ? !!state.players[p].dungeonsDone : state[c.what] === p;
}

/** What the spell or ability behind a trigger is aimed at. */
export function aimsAt(state: GameState, c: Extract<Cond, { k: 'aims' }>, ctx: Ctx): boolean {
  const item = state.stack.find((x) => (ctx.mem?.[0] && x.id === ctx.mem[0]) || (x.kind === 'spell' && x.card === ctx.subject)) ?? state.goneSpells?.[ctx.subject ?? ''];
  const targets = [...new Set(item?.targets.filter(Boolean) ?? [])];
  if (!targets.length || (c.only && targets.length > 1)) return false;
  return targets.some((t) => {
    if (isPlayerId(t)) return !!c.players || (!!c.you && t === ctx.controller);
    if (c.me) return t === ctx.sourceId;
    return !!c.q && !!findPermanent(state, t) && objectMatches(state, ctx, t, c.q);
  });
}

/** Can an effect that targets abilities on the stack (or spells and abilities) aim at this one? */
export function abilityTargetable(state: GameState, item: StackItem, q: Query): boolean {
  if (item.kind === 'spell') return q.abil === 'spells';
  return q.abil === 'any' || q.abil === 'spells' || (item.abilityIndex !== undefined) === (q.abil === 'activated');
}

// ---------------------------------------------------------------------------
// Copies
// ---------------------------------------------------------------------------

/** What a copy of these objects looks like: the permanent, or the definition of a card or of something that left. */
export function copySources(state: GameState, ctx: Ctx, of: ObjectsOf): { perm?: Permanent; card: string }[] {
  const out: { perm?: Permanent; card: string }[] = [];
  const ids = objectIds(state, ctx, of);
  const live = ids.filter((id) => findPermanent(state, id));
  // "That creature" is the permanent; only when it is gone (or never was one) does the card or the last known one count.
  for (const id of of === 'mem' || isQuery(of) ? (live.length ? live : ids) : ids) {
    const perm = findPermanent(state, id)?.perm;
    const left = state.left?.[id];
    const card = perm ? copyableDef(state, perm) : left ? left.perm.animatedFrom ?? left.card ?? state.cardOf[id] : state.cardOf[id] ?? (state.cardDefs[id] ? id : undefined);
    if (card) out.push({ ...(perm ? { perm } : {}), card });
  }
  return out;
}

/** The definition of a token with the name and text of a printed card. */
export function printedToken(state: GameState, card: CardDef): string {
  const id = `printed:${card.name}`;
  state.cardDefs[id] ??= { ...card, id };
  return id;
}

const KEEP_SHORT = 80;
/** Long lists of changes make for long ids; a hash of them will do. */
export function shortKey(s: string): string {
  if (s.length <= KEEP_SHORT) return s;
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  return `#${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${s.length.toString(36)}`;
}

function joinAbilities(a: TokenAbilities | undefined, b: TokenAbilities | undefined): TokenAbilities {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) {
    const had = out[k];
    if (Array.isArray(v)) out[k] = [...((had as unknown[]) ?? []), ...v];
    else if (k === 'toxic') out[k] = ((had as number) ?? 0) + (v as number);
    else if (k === 'mana' && had) out[k] = { ...(had as object), colors: [...new Set([...(had as { colors: string[] }).colors, ...(v as { colors: string[] }).colors])] };
    else if (k === 'text' && had) out[k] = `${had as string}\n${v as string}`;
    else out[k] = v;
  }
  return out as TokenAbilities;
}

/** Work out the parts of an exception that depend on the game right now. */
export function settleExcept(state: GameState, ctx: Ctx, e: CopyExcept): CopyExcept {
  const { sizes, keep, ...rest } = e;
  const out: CopyExcept = rest;
  if (sizes?.power) out.power = evalAmt(state, sizes.power, ctx);
  if (sizes?.toughness) out.toughness = evalAmt(state, sizes.toughness, ctx);
  if (keep && ctx.sourceId) {
    const def = lastDef(state, ctx.sourceId);
    const triggers = def.triggers?.filter((t) => t.kept === keep) ?? [];
    const activated = def.activated?.filter((t) => t.kept === keep) ?? [];
    out.abilities = joinAbilities(out.abilities, { ...(triggers.length ? { triggers } : {}), ...(activated.length ? { activated } : {}) });
  }
  return out;
}

const SUBTYPES_OF: Partial<Record<CardType, string[]>> = {
  artifact: ['Equipment', 'Vehicle', 'Food', 'Clue', 'Treasure', 'Blood', 'Gold', 'Powerstone', 'Map', 'Fortification', 'Contraption', 'Junk', 'Lander', 'Mutagen', 'Incubator', 'Attraction', 'Spacecraft', 'Bobblehead'],
  enchantment: ['Aura', 'Saga', 'Shrine', 'Curse', 'Class', 'Role', 'Case', 'Room', 'Background', 'Cartouche', 'Rune', 'Shard'],
  land: ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Desert', 'Gate', 'Lair', 'Locus', 'Mine', 'Power-Plant', 'Tower', "Urza's", 'Cave', 'Sphere', 'Town', 'Planet', 'Cloud'],
};
const typeOfSubtype = (sub: string): CardType => (Object.entries(SUBTYPES_OF).find(([, list]) => list!.includes(sub))?.[0] as CardType | undefined) ?? 'creature';

/** The further changes of a "copy, except ..." made to its fresh definition. */
export function moreExcept(def: CardDef, e: CopyExcept): void {
  const kinds = JSON.stringify([def.supertypes, def.cardTypes, def.subtypes]);
  if (e.name) def.name = e.name;
  if (e.addSupers) def.supertypes = [...new Set([...def.supertypes, ...e.addSupers])];
  if (e.onlyTypes) {
    def.subtypes = def.subtypes.filter((x) => e.onlyTypes!.includes(typeOfSubtype(x)) || e.addSubtypes?.includes(x) || e.onlySubtypes?.includes(x));
    def.cardTypes = [...e.onlyTypes];
    if (!e.onlyTypes.includes('creature')) { if (!def.subtypes.includes('Vehicle')) { delete def.power; delete def.toughness; } } else { def.power ??= 0; def.toughness ??= 0; }
  }
  if (e.addColors) def.colors = [...new Set([...def.colors, ...e.addColors])];
  // A size given by the copy effect replaces an ability that would define it.
  if ((e.power !== undefined || e.toughness !== undefined) && def.static) def.static = def.static.filter((x) => !(x.kind === 'bonus' && x.cda && x.to === 'self'));
  if (e.abilities) {
    const { text, ...rest } = joinAbilities({
      ...(def.triggers ? { triggers: def.triggers } : {}), ...(def.activated ? { activated: def.activated } : {}), ...(def.static ? { static: def.static } : {}), keywords: def.keywords,
      ...(def.mana ? { mana: def.mana } : {}), ...(def.toxic ? { toxic: def.toxic } : {}),
    }, e.abilities);
    Object.assign(def, rest);
    if (text) def.oracleText = [def.oracleText, text].filter(Boolean).join('\n');
  }
  if (JSON.stringify([def.supertypes, def.cardTypes, def.subtypes]) !== kinds || e.addTypes || e.addSubtypes || e.onlySubtypes || e.nonlegendary) {
    const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
    def.typeLine = [[...def.supertypes, ...def.cardTypes].map(cap).join(' '), ...(def.subtypes.length ? [def.subtypes.join(' ')] : [])].join(' — ');
  }
}

/** Counters a copy enters with. */
export function copyCounters(state: GameState, perm: Permanent, e: CopyExcept | undefined, mine: boolean, events: GameEvent[]): void {
  for (const c of e?.enterCounters ?? []) {
    if ((c.mine && !mine) || (c.t && !defOf(state, perm.id).cardTypes.some((t) => c.t!.includes(t)))) continue;
    putCounters(state, perm, c.name, c.count, events);
  }
}

/** What a permanent that enters as a copy can choose from. */
export function cloneChoices(state: GameState, q: QueryKind, player: PlayerId, self: string): string[] {
  const parsed = parseQuery(q);
  if (parsed.z !== 'gy') return permsMatching(state, q, player, self).map((x) => x.id);
  return PLAYERS.filter((p) => !parsed.ctl || (p === player) === (parsed.ctl === 'you'))
    .flatMap((p) => state.players[p].graveyard.filter((id) => id !== self && cardInZoneMatches(defOf(state, id), parsed)));
}

// ---------------------------------------------------------------------------
// The effects
// ---------------------------------------------------------------------------

/** Triggers that waited for this permanent to leave. */
export function watchedLeft(state: GameState, e: Extract<GameEvent, { type: 'permanentLeft' }>): QueuedTrigger[] {
  const out: QueuedTrigger[] = [];
  state.watched = state.watched!.filter((w) => w.turn === undefined || w.turn === state.turn).flatMap((w) => {
    if (!w.ids.includes(e.permanentId)) return [w];
    const creature = state.left?.[e.permanentId]?.creature ?? state.cardDefs[e.card]?.cardTypes.includes('creature');
    if (w.ev === 'leaves' || (e.to === 'graveyard' && creature)) {
      out.push({ controller: w.controller, source: w.source, text: w.text, targets: w.targets ?? [], ...(w.upTo ? { upTo: true } : {}), chosen: [], effects: w.effects, subject: e.permanentId, subjectPlayer: e.controller, ...(w.mem ? { mem: w.mem } : {}) });
    }
    const ids = w.ids.filter((id) => id !== e.permanentId);
    return ids.length ? [{ ...w, ids }] : [];
  });
  if (!state.watched.length) delete state.watched;
  return out;
}

/** Run one of this file's effects. Returns the effects to run next, or null if it is not one of them. */
export function r2TokenEffect(state: GameState, ctx: EffectCtx, e: Effect, events: GameEvent[]): Effect[] | null {
  switch (e.kind) {
    case 'perObject': {
      const every = objectsOf(state, ctx, e.of, e.whose);
      const ids = (['milled', 'discarded', 'exiledCards'].includes(e.of) ? every : [...new Set(every)]).filter((id) => objectMatches(state, ctx, id, e.q));
      const was: Effect = { kind: 'setSubject', ...(ctx.subject ? { id: ctx.subject } : {}), ...(e.collect ? { gather: 'end' as const } : {}) };
      if (e.collect) ctx.kept = [];
      if (!ids.length) { if (e.collect) ctx.mem = []; return []; }
      return [...ids.flatMap((id, i): Effect[] => [{ kind: 'setSubject', id, ...(e.collect && i ? { gather: 'more' as const } : {}) }, ...e.effects]), was];
    }
    case 'whenLater': {
      const ids = objectIds(state, ctx, e.of).filter((id) => findPermanent(state, id));
      if (ids.length) {
        (state.watched ??= []).push({
          ids, ev: e.ev, ...(e.targets?.length ? { targets: e.targets } : {}), ...(e.upTo ? { upTo: true } : {}), ...(e.thisTurn ? { turn: state.turn } : {}), text: e.text, controller: ctx.controller, source: ctx.sourceId ?? ctx.card ?? '', effects: e.effects, ...(ctx.mem?.length ? { mem: [...ctx.mem] } : {}),
        });
      }
      return [];
    }
    case 'markOnce': {
      const me = findPermanent(state, ctx.sourceId ?? '')?.perm ?? state.left?.[ctx.sourceId ?? '']?.perm;
      if (me) (me.abilityUses ??= {})[e.key] = (me.abilityUses[e.key] ?? 0) + 1;
      return [];
    }
    case 'setSubject':
      if (e.id) ctx.subject = e.id; else delete ctx.subject;
      if (e.gather) { ctx.kept = [...(ctx.kept ?? []), ...(ctx.mem ?? [])]; ctx.mem = []; }
      if (e.gather === 'end') { ctx.mem = ctx.kept ?? []; delete ctx.kept; }
      return [];
    case 'copyForEach': {
      const item = stackItemFor(state, ctx, e.target);
      const who = e.who ? resolvePlayerTargets(state, ctx, e.who)[0] : ctx.controller;
      if (!item || !who) return [];
      const def = item.kind === 'spell' ? state.cardDefs[item.as ?? ''] ?? defOf(state, item.card) : lastDef(state, item.card);
      const kinds = item.kind === 'spell' ? spellParts(def, item.modes, splitPaid(def, item)).kinds : item.targetKinds ?? def.activated?.[item.abilityIndex ?? -1]?.targets ?? [];
      const slots = item.targets.map((t, i) => (t ? kinds[i] : undefined)).filter((k) => k !== undefined);
      if (!slots.length) return [];
      const could = slots.map((kind) => targetCandidates(state, who, kind, item.kind === 'spell' ? undefined : item.card, def.colors, def));
      const q = parseQuery(e.among);
      for (const id of could[0]!) {
        if (item.targets.includes(id) || !could.every((list) => list.includes(id))) continue;
        const perm = findPermanent(state, id)?.perm;
        if (perm ? !permMatches(state, perm, q, who, ctx.sourceId) : !(e.players && isPlayerId(id))) continue;
        const copy = copyOnStack(state, item, who, undefined, events);
        copy.targets = copy.targets.map((t) => (t ? id : t));
      }
      return [];
    }
    case 'copyCard': {
      const made: string[] = [];
      const n = (e.count ?? 1) * (e.per ? evalAmt(state, e.per, ctx) : 1);
      for (const id of objectIds(state, ctx, e.of).filter((x) => objectMatches(state, ctx, x, e.q))) {
        for (let i = 0; i < n; i++) {
          const copy = `k${state.nextInstance++}`;
          state.cardOf[copy] = copiedDef(state, state.cardOf[id] ?? id, undefined, true);
          state.players[ctx.controller].exile.push(copy);
          made.push(copy);
        }
      }
      ctx.copies = [...(ctx.copies ?? []), ...made];
      ctx.mem = made;
      return [];
    }
    case 'tokensBlock': {
      const attacker = objectIds(state, ctx, e.of)[0];
      const c = state.combat;
      if (!c || c.damageDone || !attacker || !c.attackers.includes(attacker)) return [];
      for (const id of ctx.mem ?? []) if (findPermanent(state, id) && findPermanent(state, id)!.perm.controller !== state.activePlayer) c.blocks[id] = attacker;
      // Nobody else could block: the abilities that watch for blocks see it now.
      if (!c.blocksDeclared) {
        c.blocksDeclared = true;
        events.push({ type: 'blocked', player: state.activePlayer === 'p1' ? 'p2' : 'p1', blocks: { ...c.blocks } });
      }
      return [];
    }
    case 'ownersRegain':
      for (const perm of permsMatching(state, e.q, ctx.controller, ctx.sourceId)) if (perm.controller !== perm.owner) {
        changeControl(state, perm, perm.owner, events);
        delete perm.controlReturnsTo;
      }
      return [];
    case 'dungeonDone':
      events.push({ type: 'dungeonDone', player: ctx.controller });
      return [];
    case 'copyCardCast':
      return (ctx.mem ?? []).map((id): Effect => ({ kind: 'castNow', id, cost: defOf(state, id).manaCost ?? '' }));
    case 'copyCardEnd':
      for (const p of PLAYERS) state.players[p].exile = state.players[p].exile.filter((id) => !ctx.copies?.includes(id));
      delete ctx.copies;
      return [];
    default: return null;
  }
}
