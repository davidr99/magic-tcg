// Mana with strings attached: what it may be spent on, what happens when it is, mana that lasts, extra mana from
// tapping lands, and which mana each source can give right now. Payment itself is `planMana` in core.ts.
import type {
  ActivatedAbility, CardDef, Color, Color2, Effect, EffectCtx, GameEvent, GameState, ManaColor, ManaLimit, ManaProduction, ManaPurpose, ManaRider, Permanent, PlayerId, StackItem, StaticEffect, TiedMana, Zone,
} from './types.js';
import { cardInZoneMatches, checkCond, defOf, evalAmt, findPermanent, hasSubtype, opponentOf, parseManaCost, parseQuery, permMatches } from './core.js';
import { abilityHolders } from './walkers.js';

const ALL: Color[] = ['W', 'U', 'B', 'R', 'G'];

// ---------------------------------------------------------------------------
// What mana is being spent on
// ---------------------------------------------------------------------------

/** What is being paid for right now; restricted mana can only be used when this allows it. */
export interface Spending {
  kind: 'spell' | 'ability' | 'faceUp' | 'foretell' | 'suspend' | 'plot' | 'cumulative' | 'unlock' | 'level';
  player?: PlayerId;
  def: CardDef;
  /** The source of an ability. */
  id?: string;
  ability?: ActivatedAbility;
  from?: Zone;
  owner?: PlayerId;
  kicked?: boolean;
  flashback?: boolean;
  faceDown?: boolean;
  way?: string;
  /** How many spells the player cast before this one this turn. */
  before?: number;
  /** The printed cost being paid, for "costs that contain {X}". */
  cost?: string;
}

let current: Spending | null = null;
/** Runs `fn` while mana is being spent on `what`. */
export function spendingOn<T>(what: Spending | null, fn: () => T): T {
  const outer = current;
  current = what;
  try { return fn(); } finally { current = outer; }
}
/** Adds to what is known about the spell being paid for. */
export function spendingHow(how: Partial<Spending>): void {
  if (current) Object.assign(current, how);
}
export const spendingNow = (): Spending | null => current;

export function spellSpending(state: GameState, player: PlayerId, id: string, def: CardDef = defOf(state, id)): Spending {
  const zones = ['hand', 'graveyard', 'exile', 'library'] as const;
  for (const owner of [player, opponentOf(player)]) for (const from of zones) {
    if (from === 'library' ? state.players[owner].library[0] === id : state.players[owner][from].includes(id)) return { kind: 'spell', player, def, id, from, owner, before: state.turnFacts?.cast?.[player] ?? 0 };
  }
  return { kind: 'spell', player, def, id, owner: player, before: state.turnFacts?.cast?.[player] ?? 0 };
}

function serves(p: ManaPurpose, on: Spending): boolean {
  if (p.special) return p.special.includes(on.kind as (typeof p.special)[number]);
  if (p.symbol) return `${on.cost ?? ''}${on.ability?.cost.mana ?? ''}${on.kind === 'spell' ? on.def.manaCost ?? '' : ''}`.includes(p.symbol);
  if (p.ability !== undefined) {
    if (on.kind !== 'ability' && on.kind !== 'unlock' && on.kind !== 'level') return false;
    if (p.named && !(on.ability?.name ?? '').toLowerCase().startsWith(p.named)) return false;
    return matchesSource(on.def, p.ability);
  }
  if (on.kind !== 'spell' || p.spell === undefined) return false;
  const def = on.def;
  if (on.faceDown) { if (p.way !== 'faceDown' && /"(?:st|sup|c|mc|mvmin|nm|name)":/.test(p.spell)) return false; } else if (!cardInZoneMatches(def, parseQuery(p.spell))) return false;
  if (p.named && on.way?.toLowerCase() !== p.named) return false;
  if (p.x && !def.manaCost?.includes('{X}')) return false;
  if (p.noX && def.manaCost?.includes('{X}')) return false;
  if (p.plain && def.oracleText.trim() !== '') return false;
  if (p.colors !== undefined && def.colors.length !== p.colors) return false;
  switch (p.way) {
    case undefined: return true;
    case 'graveyard': case 'exile': case 'hand': return on.from === p.way;
    case 'notHand': return on.from !== 'hand';
    case 'kicked': return !!on.kicked;
    case 'flashback': return !!def.cast?.flashback && on.from === 'graveyard';
    case 'faceDown': return !!on.faceDown;
    case 'notOwned': return on.owner !== on.player;
    case 'second': return on.before === 1;
  }
}
const matchesSource = (def: CardDef, q: string): boolean => cardInZoneMatches(def, parseQuery(q));

let filling = false;
/** Runs `fn` while mana is made for the pool: what it may be spent on is checked once it is spent. */
export function fillingPool<T>(fn: () => T): T {
  const outer = filling;
  filling = true;
  try { return fn(); } finally { filling = outer; }
}

export function maySpend(limit: ManaLimit | undefined): boolean {
  if (!limit || filling) return true;
  if (!current) return !limit.for;
  const on = current;
  if (limit.not?.some((p) => serves(p, on))) return false;
  return !limit.for || limit.for.some((p) => serves(p, on));
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

/** One mana a source (or the pool) can give. Units of one `same` group give the same colour. */
export interface ManaUnit {
  colors: ManaColor[];
  same?: string;
  only?: ManaLimit;
  rider?: { colors: ManaColor[]; r: ManaRider }[];
  /** Tags of where it came from: snow, Treasure, Cave. */
  kinds?: string[];
  keep?: boolean;
}

type TapMana = Extract<StaticEffect, { kind: 'tapMana' }>;
const tapStatics = new WeakMap<CardDef, TapMana[] | null>();
function tapManaOf(def: CardDef): TapMana[] | null {
  let v = tapStatics.get(def);
  if (v === undefined) {
    const list = (def.static ?? []).filter((s): s is TapMana => s.kind === 'tapMana');
    tapStatics.set(def, v = list.length ? list : null);
  }
  return v;
}
/** Effects that make tapping permanents of `player` for mana give more. */
export function tapBonuses(state: GameState, player: PlayerId): { st: TapMana; source: Permanent }[] {
  const out: { st: TapMana; source: Permanent }[] = [];
  for (const p of ['p1', 'p2'] as const) for (const source of abilityHolders(state, p)) {
    for (const st of tapManaOf(defOf(state, source.id)) ?? []) {
      if (st.to !== 'attached' && st.who !== 'any' && (st.who === 'you') !== (p === player)) continue;
      if (checkCond(state, st.if, { controller: p, sourceId: source.id })) out.push({ st, source });
    }
  }
  return out;
}

/** Colours the lands of some players could produce. */
function couldProduce(state: GameState, player: PlayerId, m: NonNullable<ManaProduction['from']>, self: string): ManaColor[] {
  const out = new Set<ManaColor>();
  if (m.zone) {
    const ids = m.zone === 'linked' ? state.linked?.[self] ?? [] : state.players[player].graveyard;
    for (const id of ids) if (state.cardOf[id] && cardInZoneMatches(defOf(state, id), parseQuery(m.q ?? 'q:{}'))) for (const c of defOf(state, id).colors) out.add(c);
    return [...out];
  }
  const who = m.who === 'you' ? [player] : m.who === 'opp' ? [opponentOf(player)] : (['p1', 'p2'] as const);
  for (const p of who) for (const perm of state.players[p].battlefield) {
    const def = defOf(state, perm.id);
    if (!(m.attached ? findPermanent(state, self)?.perm.attachedTo === perm.id : permMatches(state, perm, parseQuery(m.q ?? 'q:{"t":["land"]}'), player, self))) continue;
    if (m.ofColors) { for (const c of def.colors) out.add(c); continue; }
    for (const way of def.mana ? [def.mana, ...(def.mana.more ?? [])] : []) if (!way.from) for (const c of way.colors) if (c === 'any') ALL.forEach((x) => out.add(x)); else out.add(c);
    for (const a of def.activated ?? []) for (const e of a.effects) if (e.kind === 'addMana') for (const c of e.mana) out.add(c); else if (e.kind === 'manaChoice' && !e.m.from) for (const c of e.m.colors) if (c === 'any') ALL.forEach((x) => out.add(x)); else out.add(c);
  }
  if (m.colorsOnly) out.delete('C');
  return [...out];
}

const tagged = (def: CardDef): string[] | undefined => {
  const out: string[] = [];
  if (def.supertypes.includes('snow')) out.push('snow');
  for (const t of ['Treasure', 'Cave', 'Desert']) if (hasSubtype(def, t)) out.push(t);
  return out.length ? out : undefined;
};
export const manaTags = tagged;

/** The mana units each usable way of tapping this permanent gives, best first. */
export function sourceWays(state: GameState, player: PlayerId, perm: Permanent, def: CardDef, bonuses: readonly { st: TapMana; source: Permanent }[]): ManaUnit[][] {
  const m = def.mana!;
  if (!m.more && !m.only && !m.rider && !m.per && !m.if && !m.from && !m.each && !m.same && !m.count && !bonuses.length && !def.supertypes.includes('snow') && !m.sacrifice) {
    return [m.units ? m.units.map((u) => ({ colors: [u] })) : [{ colors: m.colors }]];
  }
  const ctx = { controller: player, sourceId: perm.id };
  const kinds = tagged(def);
  const single: ManaUnit = { colors: [], ...(kinds ? { kinds } : {}) };
  const ways: ManaUnit[][] = [];
  for (const way of [m, ...(m.more ?? [])]) {
    if (!checkCond(state, way.if, ctx) || !maySpend(way.only)) continue;
    const n = way.per ? evalAmt(state, way.per, ctx) : 1;
    const colors = way.from ? couldProduce(state, player, way.from, perm.id) : way.colors;
    if (!colors.length && !way.units) continue;
    if (way.from?.every) { ways.push(colors.map((c) => ({ colors: [c], ...(way.only ? { only: way.only } : {}), ...(kinds ? { kinds } : {}) }))); continue; }
    const one: ManaUnit = { colors: [...colors], ...(way.only ? { only: way.only } : {}), ...(way.rider ? { rider: [{ colors: [...colors], r: way.rider }] } : {}), ...(kinds ? { kinds } : {}) };
    const units: ManaUnit[] = [];
    for (let i = 0; i < n; i++) {
      if (way.units) units.push(...way.units.map((u) => ({ ...one, colors: [u] })));
      else for (let k = 0; k < (way.count ?? 1); k++) units.push(way.each ? { ...one } : { ...one, ...(n * (way.count ?? 1) > 1 ? { same: 'a' } : {}) });
    }
    if (units.length === 0) continue;
    if (units.length > 1 || way.only || way.rider) { ways.push(units); if (units.length > 1) continue; }
    // One mana each: together they offer every colour.
    if (!way.only && !way.rider) for (const c of colors) if (!single.colors.includes(c)) single.colors.push(c);
  }
  if (single.colors.length) ways.push([single]);
  ways.sort((a, b) => b.length - a.length);
  if (!bonuses.length) return ways;
  const wanted = [...new Set(bonuses.flatMap((b) => (b.st.whenMade && b.st.whenMade !== 'any' ? [b.st.whenMade] : [])))];
  return (wanted.length ? ways.flatMap((units) => decided(units, wanted)) : ways).map((units) => withBonuses(state, player, perm, units, bonuses));
}

/** Ways in which it is settled whether mana of the colours that matter is made. */
function decided(units: ManaUnit[], wanted: Color2[]): ManaUnit[][] {
  const open = units.findIndex((u) => u.colors.length > 1 || u.colors[0] === 'any');
  if (open < 0) return [units];
  const u = units[open]!;
  const all = (u.colors.includes('any') ? [...ALL, ...(u.colors.includes('C') ? ['C' as const] : [])] : u.colors) as Color2[];
  const fix = (colors: Color2[]): ManaUnit[] => units.map((x) => (x === u || (u.same && x.same === u.same) ? { ...x, colors } : x));
  const rest = all.filter((c) => !wanted.includes(c));
  const out = all.filter((c) => wanted.includes(c)).flatMap((c) => (units.length > 1 && !u.same ? [fix([c])] : decided(fix([c]), wanted)));
  // More than one mana of free colours: only the first is settled, the others stay free.
  return [...out, ...(rest.length ? [fix(rest)] : [])];
}

function withBonuses(state: GameState, player: PlayerId, perm: Permanent, units: ManaUnit[], bonuses: readonly { st: TapMana; source: Permanent }[]): ManaUnit[] {
  let out = units;
  const made = units;
  for (const { st, source } of bonuses) {
    if (st.to === 'attached' ? source.attachedTo !== perm.id : !permMatches(state, perm, parseQuery(st.to), source.controller, source.id)) continue;
    if (st.whenMade && !made.some((u) => u.colors.length === 1 && u.colors[0] === st.whenMade)) continue;
    const ctx = { controller: source.controller, sourceId: source.id };
    if (st.times) {
      const group = (u: ManaUnit, i: number): ManaUnit => (u.colors.length > 1 || u.colors[0] === 'any' ? { ...u, same: `${u.same ?? `d${i}`}` } : u);
      const base = out.map(group);
      out = base.flatMap((u) => Array.from({ length: st.times! }, () => ({ ...u })));
      continue;
    }
    const n = st.per ? evalAmt(state, st.per, ctx) : 1;
    for (let i = 0; i < n; i++) {
      if (st.sameType) {
        // One mana of a type the land just produced.
        if (made.length === 1 || made.every((u) => u.same && u.same === made[0]!.same)) {
          out = out.map((u) => (made.includes(u) || u.same === 'a' || u.same === 't' ? { ...u, same: u.same ?? 't' } : u));
          out = [...out, { colors: made[0]!.colors, same: made[0]!.same ?? 't' }];
        } else out = [...out, { colors: [...new Set(made.flatMap((u) => u.colors))] }];
      } else {
        const extra: ManaUnit[] = st.units ? st.units.map((u) => ({ colors: [u] })) : Array.from({ length: st.count ?? 1 }, () => ({ colors: st.colors ?? (['any'] as ManaColor[]), ...((st.count ?? 1) > 1 && !st.each ? { same: `x${source.id}` } : {}) }));
        out = [...out, ...extra];
      }
    }
  }
  return out;
}

/** Tapping for mana by hand: what else is added. */
export function extraFromTap(state: GameState, player: PlayerId, perm: Permanent, made: readonly Color2[]): Color2[] {
  const bonuses = tapBonuses(state, player);
  if (!bonuses.length || !made.length) return [];
  const units = made.map((c): ManaUnit => ({ colors: [c] }));
  const all = withBonuses(state, player, perm, units, bonuses);
  return all.slice(units.length).map((u) => settleColor(state, player, u.colors));
}

/** How often the player's other cards ask for each colour. */
export function wanted(state: GameState, player: PlayerId): Record<string, number> {
  const want: Record<string, number> = {};
  const count = (cost: string | null | undefined): void => { for (const p of parseManaCost(cost?.replaceAll('{X}', '')).pips) for (const c of p.split('/')) want[c] = (want[c] ?? 0) + 1; };
  for (const id of state.players[player].hand) if (id !== current?.id) count(defOf(state, id).manaCost);
  for (const x of state.players[player].battlefield) for (const a of defOf(state, x.id).activated ?? []) count(a.cost.mana);
  return want;
}

/** Unspent mana in the order in which it should pay for generic costs: colourless, then the colours needed least. */
export function spendOrder(state: GameState, player: PlayerId, pool: readonly Color2[]): readonly Color2[] {
  if (pool.every((c) => c === pool[0])) return pool;
  const want = wanted(state, player);
  const rank = (c: Color2): number => (c === 'C' ? -1 : want[c] ?? 0);
  return [...pool].sort((a, b) => rank(a) - rank(b));
}

/** Which colour to give mana that is not needed right away: what the player's hand asks for most. */
export function settleColor(state: GameState, player: PlayerId, colors: readonly ManaColor[]): Color2 {
  const list: Color2[] = colors.includes('any') ? ALL : colors as Color2[];
  if (list.length === 1) return list[0]!;
  const want = wanted(state, player);
  return [...list].sort((a, b) => (want[b] ?? 0) - (want[a] ?? 0))[0]!;
}

const manaWatch = new WeakMap<CardDef, boolean>();
/** Does anything in play trigger when something is tapped for mana? */
export function watchesMana(state: GameState): boolean {
  for (const p of ['p1', 'p2'] as const) for (const x of abilityHolders(state, p)) {
    const def = defOf(state, x.id);
    let v = manaWatch.get(def);
    if (v === undefined) manaWatch.set(def, v = !!def.triggers?.some((t) => t.on === 'tapsForMana'));
    if (v) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Mana as though it were another colour
// ---------------------------------------------------------------------------

type AnyMana = Extract<StaticEffect, { kind: 'manaAsAny' }>;
const anyStatics = new WeakMap<CardDef, AnyMana[] | null>();
/** Colours that currently count as any colour ('all' = every kind of mana does). */
export function wildMana(state: GameState, player: PlayerId): ReadonlySet<Color2> | 'all' | null {
  let out: Set<Color2> | null = null;
  for (const p of ['p1', 'p2'] as const) for (const source of abilityHolders(state, p)) {
    const def = defOf(state, source.id);
    let list = anyStatics.get(def);
    if (list === undefined) {
      const found = (def.static ?? []).filter((s): s is AnyMana => s.kind === 'manaAsAny');
      anyStatics.set(def, list = found.length ? found : null);
    }
    for (const st of list ?? []) {
      if (st.who !== 'any' && p !== player) continue;
      if (st.mine && current?.id !== source.id) continue;
      if (st.for && !maySpend({ for: st.for })) continue;
      if (!checkCond(state, st.if, { controller: p, sourceId: source.id })) continue;
      if (!st.from) return 'all';
      out ??= new Set();
      for (const c of st.from) out.add(c);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The pool
// ---------------------------------------------------------------------------

export function setTied(state: GameState, player: PlayerId, tied: TiedMana[]): void {
  if (tied.length) state.players[player].tiedMana = tied;
  else delete state.players[player].tiedMana;
}

export function addTied(state: GameState, player: PlayerId, list: TiedMana[]): void {
  if (list.length) setTied(state, player, [...(state.players[player].tiedMana ?? []), ...list]);
}

/** A step ends: unspent mana is lost, unless something keeps it or turns it into another colour. */
export function emptyPools(state: GameState, turnEnds = false): void {
  for (const p of ['p1', 'p2'] as const) {
    const ps = state.players[p];
    if (!ps.mana && !ps.tiedMana) continue;
    const all: TiedMana[] = [...(ps.mana ?? []).map((c) => ({ c })), ...(ps.tiedMana ?? [])];
    const keeps = (['p1', 'p2'] as const).flatMap((q) => abilityHolders(state, q).flatMap((x) => (defOf(state, x.id).static ?? []).filter((s): s is Extract<StaticEffect, { kind: 'keepMana' }> => s.kind === 'keepMana' && (s.who === 'any' || (s.who === 'you') === (q === p)) && checkCond(state, s.if, { controller: q, sourceId: x.id }))));
    const left: TiedMana[] = [];
    for (const m of all) {
      if (m.keep && !turnEnds) { left.push(m); continue; }
      const k = keeps.find((s) => !s.from || s.from.includes(m.c));
      if (k) left.push({ ...m, ...(k.become ? { c: k.become } : {}) });
    }
    delete ps.mana;
    const plain = left.filter((m) => !m.only && !m.keep && !m.rider && !m.kinds).map((m) => m.c);
    if (plain.length) ps.mana = plain;
    setTied(state, p, left.filter((m) => m.only || m.keep || m.rider || m.kinds));
  }
}

// ---------------------------------------------------------------------------
// After paying
// ---------------------------------------------------------------------------

/** What the last payment was made with, until the spell or ability it paid for is on the stack. */
let lastPaid: { riders: { r: ManaRider; source: string }[]; kinds: string[]; spent: string } | null = null;
export function notePaid(what: typeof lastPaid): void { lastPaid = what; }
/** The mana of the last payment, one letter each. */
export const spentLast = (): string => lastPaid?.spent ?? '';

/** Tell a spell or ability what its mana was, and let that mana's "when you spend this mana" abilities trigger. */
export function settlePaid(state: GameState, item: StackItem, _events: GameEvent[]): void {
  const paid = lastPaid;
  lastPaid = null;
  if (!paid) return;
  if (paid.spent && item.kind === 'spell') item.spent ??= paid.spent;
  if (paid.kinds.length) item.spentKinds = paid.kinds;
  const seen = new Set<string>();
  for (const { r, source } of paid.riders) {
    // Several mana from one source are one "this mana".
    const key = `${source}${JSON.stringify(r)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (r.for && !maySpend({ for: r.for })) continue;
    if (r.uncounterable) item.uncounterable = true;
    if (r.enters) item.entersWith = [...(item.entersWith ?? []), r.enters];
    if (!r.effects) continue;
    (state.triggerQueue ??= []).push({
      controller: item.controller, source, text: r.text ?? 'When you spend this mana', targets: r.targets ?? [], chosen: [], effects: r.effects,
      subject: item.kind === 'spell' ? item.card : item.id, subjectPlayer: item.controller, spell: { ...item, targets: [...item.targets] },
    });
  }
}

// ---------------------------------------------------------------------------
// Several mana abilities, and mana whose colours are chosen by hand
// ---------------------------------------------------------------------------

/** Mana abilities that are no more than "{T}: Add one of these colours". */
const simple = (m: ManaProduction): boolean => Object.keys(m).every((k) => k === 'colors' || (k === 'sacrifice' && !m.sacrifice));

/** One mana source with the mana abilities of both, or null when they use the permanent up differently. */
export function joinMana(a: ManaProduction, b: ManaProduction): ManaProduction | null {
  if (!!a.sacrifice !== !!b.sacrifice) return null;
  if (simple(a) && simple(b)) return { ...a, colors: [...new Set([...a.colors, ...b.colors])] };
  const { more, ...rest } = b;
  return { ...a, more: [...(a.more ?? []), rest, ...(more ?? [])] };
}

/** Choose the colours of mana one step at a time: a colour, or how much of the first one. */
export function manaChoice(state: GameState, ctx: EffectCtx, e: Extract<Effect, { kind: 'manaChoice' }>): Effect[] {
  const { m, ...rest } = e;
  const all = m.from ? couldProduce(state, ctx.controller, m.from, ctx.sourceId ?? '') : m.colors;
  const colors = (all.includes('any') ? [...ALL, ...(all.includes('C') ? ['C' as const] : [])] : all) as Color2[];
  const n = (m.per ? evalAmt(state, m.per, ctx) : 1) * (m.count ?? 1);
  if (!colors.length || n <= 0) return [];
  if (m.from?.every) return [{ kind: 'addMana', mana: colors, ...(m.only ? { only: m.only } : {}), ...(e.keep ? { keep: true } : {}) }];
  const add = (c: Color2, count: number): Effect[] => (count > 0 ? [{ kind: 'addMana', mana: Array<Color2>(count).fill(c), ...(m.only ? { only: m.only } : {}), ...(m.rider ? { rider: m.rider } : {}), ...(e.keep ? { keep: true } : {}), ...(e.player ? { player: e.player } : {}) }] : []);
  const [first, ...others] = colors;
  if (!others.length) return add(first!, n);
  if (!m.each || n === 1) return [{ kind: 'choose', ...(e.player ? { who: e.player } : {}), prompt: `Add ${n === 1 ? 'one mana' : `${n} mana`} of which colour?`, options: colors.map((c) => ({ text: `{${c}}`.repeat(Math.min(n, 5)) + (n > 5 ? ` (${n})` : ''), effects: add(c, n) })) }];
  const { from: _from, per: _per, ...plain } = m;
  return [{
    kind: 'choose', prompt: `Add ${n} mana in any combination of ${colors.map((c) => `{${c}}`).join(' ')}: how much {${first}}?`,
    options: Array.from({ length: n + 1 }, (_, i) => ({ text: String(n - i), effects: [...add(first!, n - i), ...(i > 0 ? [{ ...rest, m: { ...plain, colors: others, count: i } } as Effect] : [])] })),
  }];
}

/** Loyalty a planeswalker enters without because life was paid for its Phyrexian mana. */
export function compleated(def: CardDef, used: readonly string[] | undefined): number {
  if (!def.compleated) return 0;
  const paid = used?.map((n) => /^Pay (\d+) life$/.exec(n)?.[1]).find(Boolean);
  return Number(paid ?? 0);
}

/** How long something the spent mana gave lasts. */
export function untilWhen(perm: Permanent, until?: 'endOfTurn' | 'yourNextTurn'): { expires: 'endOfTurn' | 'permanent' | 'nextTurn'; by?: PlayerId } {
  return until === 'yourNextTurn' ? { expires: 'nextTurn', by: perm.controller } : { expires: until ?? 'permanent' };
}
