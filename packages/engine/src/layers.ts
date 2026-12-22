// Continuous effects that change what permanents are: types, colours, abilities and base power and toughness, plus the
// choices made as a permanent entered. The changed definitions are kept in `state.derived`, which `defOf` reads, so every
// rule that looks at a permanent's definition sees them. Nothing is stored while no such effect is in play.
import { joinMana } from './r2-mana.js';
import type { CardDef, CardType, ChangeStatic, Color, GameState, Keyword, Permanent, StaticEffect } from './types.js';
import { CREATURE_TYPES } from './creature-types.js';
import { checkCond, defOf, evalAmt, findPermanent, parseQuery, perContext, permMatches } from './core.js';
import { spliceHands } from './r2-amounts.js';

const FOREVER = 1e15;
const BASIC_MANA: Record<string, Color> = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };

/** Advance and return the clock that orders continuous effects. */
export function nextStamp(state: GameState): number {
  state.clock = (state.clock ?? 0) + 1;
  return state.clock;
}

const changing = new WeakMap<CardDef, boolean>();
function hasChanges(def: CardDef): boolean {
  if (!def.static) return false;
  let v = changing.get(def);
  if (v === undefined) {
    v = def.static.some((x) => x.kind === 'change');
    changing.set(def, v);
  }
  return v;
}

const substituted = new Map<string, CardDef>();
/** The definition with "$color", "$type"... replaced by what was chosen. */
function withChoices(def: CardDef, chosen: NonNullable<Permanent['chosen']>): CardDef {
  const key = `${def.id}|${JSON.stringify(chosen)}`;
  let out = substituted.get(key);
  if (!out) {
    out = JSON.parse(substitute(JSON.stringify(def), chosen)) as CardDef;
    if (substituted.size > 2000) substituted.clear();
    substituted.set(key, out);
  }
  return out;
}

export function substitute(json: string, chosen: NonNullable<Permanent['chosen']>): string {
  for (const [k, v] of Object.entries(chosen)) json = json.replaceAll(`$${k}`, v!);
  return json;
}

const opIds = new WeakMap<ChangeStatic, number>();
let nextOp = 1;
function opId(st: ChangeStatic): number {
  let n = opIds.get(st);
  if (n === undefined) opIds.set(st, n = nextOp++);
  return n;
}

const interned = new Map<string, CardDef>();

interface Op { st: ChangeStatic; src: Permanent; stamp: number; targets?: Permanent[]; key?: string }
const STAGES = ['types', 'colors', 'abilities', 'size'] as const;
type Stage = (typeof STAGES)[number];

function inStage(st: ChangeStatic, stage: Stage): boolean {
  switch (stage) {
    case 'types': return !!(st.types || st.addTypes || st.notTypes || st.subs || st.addSubs || st.addSups || st.everyCreatureType);
    case 'colors': return !!(st.colors || st.addColors);
    case 'abilities': return !!(st.lose || st.mana || st.activated || st.triggers || st.statics || st.addToxic);
    case 'size': return st.power !== undefined || st.toughness !== undefined;
  }
}

/** Recompute the definitions changed by continuous effects. Cheap when there are none. */
export function refreshDerived(state: GameState): void {
  const all: Permanent[] = [];
  let any = false;
  for (const p of ['p1', 'p2'] as const) for (const perm of state.players[p].battlefield) {
    all.push(perm);
    if (perm.chosen || perm.changes || hasChanges(state.cardDefs[state.cardOf[perm.id]!]!)) any = true;
  }
  for (const p of ['p1', 'p2'] as const) if (state.players[p].emblems?.some((x) => hasChanges(state.cardDefs[state.cardOf[x.id]!]!))) any = true;
  const spliced = spliceHands(state);
  if (!any) {
    if (spliced) state.derived = spliced; else if (state.derived) delete state.derived;
    return;
  }
  const now: Record<string, CardDef> = spliced ?? {};
  state.derived = now;
  const ops: Op[] = [];
  for (const perm of all) {
    if (perm.chosen) now[perm.id] = withChoices(state.cardDefs[state.cardOf[perm.id]!]!, perm.chosen);
    for (const st of defOf(state, perm.id).static ?? []) if (st.kind === 'change') ops.push({ st, src: perm, stamp: perm.stamp ?? 0 });
    for (const x of perm.changes ?? []) ops.push({ st: x.st, src: perm, stamp: x.stamp, targets: [perm], key: JSON.stringify(x.st) });
  }
  for (const p of ['p1', 'p2'] as const) for (const x of state.players[p].emblems ?? []) for (const st of defOf(state, x.id).static ?? []) if (st.kind === 'change') ops.push({ st, src: x, stamp: x.stamp ?? 0 });
  if (ops.length === 0) return;
  ops.sort((a, b) => a.stamp - b.stamp);
  const keys = new Map<string, string>();
  for (const stage of STAGES) for (const op of ops) {
    const { st, src } = op;
    if (!inStage(st, stage)) continue;
    if (!op.targets) {
      const ctx = { controller: src.controller, sourceId: src.id };
      // An effect whose ability was lost before it started to apply does nothing.
      if (!defOf(state, src.id).static?.includes(st) || !checkCond(state, st.if, ctx, true)) op.targets = [];
      else if (st.to === 'self') op.targets = [src];
      else if (st.to === 'attached') op.targets = all.filter((x) => x.id === src.attachedTo);
      else { const q = parseQuery(st.to); op.targets = all.filter((x) => permMatches(state, x, q, src.controller, src.id, true)); }
    }
    for (const perm of op.targets) {
      let key = keys.get(perm.id);
      if (key === undefined) {
        key = `${state.cardOf[perm.id]}|${perm.chosen ? JSON.stringify(perm.chosen) : ''}${perm.animatedAt ? `~${perm.animatedAt}` : ''}`;
        now[perm.id] = { ...defOf(state, perm.id) };
      }
      const size = stage === 'size' && st.per ? evalAmt(state, st.per, perContext(st.to, st.per, { controller: src.controller, sourceId: src.id }, perm), true) : 1;
      keys.set(perm.id, `${key}|${op.key ?? opId(st)}${stage[0]}${stage === 'size' ? size : ''}${st.named ? `#${src.id}` : ''}${st.lose ? `@${op.stamp}` : ''}`);
      applyStage(now[perm.id]!, op, stage, perm, size);
    }
  }
  for (const [id, key] of keys) {
    const known = interned.get(key);
    if (known) now[id] = known;
    else {
      if (interned.size > 4000) interned.clear();
      interned.set(key, now[id]!);
    }
  }
}

const cap = (t: string): string => t[0]!.toUpperCase() + t.slice(1);
const union = <T>(a: readonly T[], b: readonly T[] | undefined): T[] => (b ? [...new Set([...a, ...b])] : [...a]);

function applyStage(def: CardDef, { st: plain, stamp, src }: Op, stage: Stage, perm: Permanent, size: number): void {
  const st = plain.named && stage === 'abilities' ? JSON.parse(JSON.stringify(plain).replaceAll('$by', src.id)) as ChangeStatic : plain;
  if (stage === 'types') {
    if (st.types) def.cardTypes = [...st.types];
    def.cardTypes = union(def.cardTypes, st.addTypes).filter((t) => !st.notTypes?.includes(t)) as CardType[];
    if (st.notTypes?.includes('creature')) def.subtypes = def.subtypes.filter((x) => !CREATURE_TYPES.includes(x));
    if (st.subs) {
      // Without new card types, only subtypes of the same sort are replaced.
      const lands = st.subs.length > 0 && st.subs.every((x) => BASIC_MANA[x]);
      const kept = st.types ? [] : def.subtypes.filter((x) => CREATURE_TYPES.includes(x) === lands);
      def.subtypes = [...kept, ...st.subs];
      // A land set to basic types has the mana abilities of those types and no others.
      if (def.cardTypes.includes('land') && st.subs.every((x) => BASIC_MANA[x])) {
        loseAbilities(def, stamp);
        def.mana = { colors: st.subs.map((x) => BASIC_MANA[x]!) };
      }
    }
    if (st.addSubs) {
      def.subtypes = union(def.subtypes, st.addSubs);
      for (const x of st.addSubs) if (BASIC_MANA[x] && def.cardTypes.includes('land')) addMana(def, [BASIC_MANA[x]!]);
    }
    if (st.addSups) def.supertypes = union(def.supertypes, st.addSups);
    if (st.everyCreatureType) def.keywords = union(def.keywords, ['changeling']);
    if (def.cardTypes.includes('creature')) { def.power ??= 0; def.toughness ??= 0; }
    def.typeLine = `${[...def.supertypes, ...def.cardTypes].map(cap).join(' ')}${def.subtypes.length ? ` — ${def.subtypes.join(' ')}` : ''}`;
  } else if (stage === 'colors') {
    def.colors = union(st.colors ?? def.colors, st.addColors);
  } else if (stage === 'abilities') {
    if (st.lose === 'all') loseAbilities(def, stamp);
    else if (st.lose) {
      const { lose } = st;
      def.keywords = def.keywords.filter((k) => !lose.includes(k));
      def.lost = [...(def.lost ?? []), { k: lose, at: st.forever ? FOREVER : stamp }];
    }
    if (st.mana) {
      if (!def.mana) def.mana = st.mana;
      else if (joinMana(def.mana, st.mana)) def.mana = joinMana(def.mana, st.mana)!;
      else {
        // Two mana abilities that can't be merged: the granted one is used by hand.
        const { colors, units, sacrifice } = st.mana;
        const ways = units ? [units] : (colors.includes('any') ? (['W', 'U', 'B', 'R', 'G'] as const) : colors as Color[]).map((c) => [c]);
        def.activated = [...(def.activated ?? []), ...ways.map((mana) => ({ name: `Add ${mana.map((c) => `{${c}}`).join('')}`, cost: { tap: true, ...(sacrifice ? { sacrifice } : {}) }, effects: [{ kind: 'addMana' as const, mana }] }))];
      }
    }
    if (st.activated) def.activated = [...(def.activated ?? []), ...st.activated];
    if (st.triggers) def.triggers = [...(def.triggers ?? []), ...st.triggers];
    if (st.toxic) def.toxic = (def.toxic ?? 0) + st.toxic;
    if (st.statics) def.static = [...(def.static ?? []), ...st.statics];
    if (st.addToxic) def.toxic = (def.toxic ?? 0) + st.addToxic;
    if (st.text) def.oracleText = `${def.oracleText}${def.oracleText ? '\n' : ''}${st.text}`;
  } else {
    // A later "becomes a 4/4" wins over an older effect that sets the size.
    if ((perm.animatedAt ?? -1) > (stamp)) return;
    if (st.power !== undefined) def.power = st.power * size;
    if (st.toughness !== undefined) def.toughness = st.toughness * size;
    def.static = def.static?.filter((x: StaticEffect) => !(x.kind === 'bonus' && x.cda));
  }
}

function addMana(def: CardDef, colors: readonly (Color | 'C' | 'any')[]): void {
  const joined = def.mana ? joinMana(def.mana, { colors: [...colors] }) : { colors: [...colors] };
  if (!joined) {
    def.activated = [...(def.activated ?? []), ...colors.filter((c): c is Color | 'C' => c !== 'any').map((c) => ({ name: `Add {${c}}`, cost: { tap: true }, effects: [{ kind: 'addMana' as const, mana: [c] }] }))];
  } else def.mana = joined;
}

function loseAbilities(def: CardDef, at: number): void {
  def.keywords = [];
  def.oracleText = '';
  def.lostAt = at;
  for (const k of ['mana', 'activated', 'triggers', 'static', 'etb', 'dies', 'attackTrigger', 'spellCastTrigger', 'lifeGainTrigger', 'landfallTrigger', 'blockLimit', 'toxic', 'ward', 'spellEffects'] as const) delete def[k];
}

/** Can a keyword that something with this timestamp grants still be had? */
export function keepsKeyword(def: CardDef, k: Keyword, stamp: number): boolean {
  if (def.lostAt !== undefined && stamp < def.lostAt) return false;
  return !def.lost?.some((l) => stamp < l.at && l.k.includes(k));
}

/** The definition of a permanent as it is, or as it last was on the battlefield. */
export function lastDef(state: GameState, id: string): CardDef {
  const left = state.derived?.[id] || findPermanent(state, id) ? undefined : state.left?.[id];
  return left?.def ?? state.cardDefs[left?.card ?? ''] ?? defOf(state, id);
}
