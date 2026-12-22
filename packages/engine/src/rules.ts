// Static abilities that change what players may do, and the parameterised keywords for protection and blocking.
import type { CardDef, Color, GameState, Keyword, ParamKeyword, Permanent, PlayerId, Query, RuleStatic } from './types.js';
import { cardInZoneMatches, checkCond, defOf, evalAmt, findPermanent, parseQuery, permMatches } from './core.js';
import { abilityHolders } from './walkers.js';
import { hostPlayer } from './r2-rules.js';
import { factOf } from './turn-facts.js';

/** Active rules of one kind that apply to `player`. */
export function rulesOn(state: GameState, player: PlayerId, rule: RuleStatic['rule']): { st: RuleStatic; source: Permanent; controller: PlayerId }[] {
  const out: { st: RuleStatic; source: Permanent; controller: PlayerId }[] = [];
  for (const p of ['p1', 'p2'] as const) for (const source of abilityHolders(state, p)) {
    const statics = defOf(state, source.id).static;
    if (!statics) continue;
    for (const st of statics) {
      if (st.kind !== 'rule' || st.rule !== rule) continue;
      if (st.who !== 'any' && (st.who === 'you') !== (p === player)) continue;
      if (st.turn && (st.turn === 'own') !== (state.activePlayer === player)) continue;
      if (st.host && hostPlayer(state, source.id) !== player) continue;
      if (checkCond(state, st.if, { controller: p, sourceId: source.id })) out.push({ st, source, controller: p });
    }
  }
  return out;
}
export const hasRule = (state: GameState, player: PlayerId, rule: RuleStatic['rule']): boolean => rulesOn(state, player, rule).length > 0;

const covers = (st: RuleStatic, def: CardDef): boolean => !st.q || cardInZoneMatches(def, parseQuery(st.q));

/** Why continuous effects stop `player` casting the card, if they do. */
export function castForbidden(state: GameState, player: PlayerId, def: CardDef): string | null {
  if (rulesOn(state, player, 'cantCast').some(({ st }) => covers(st, def))) return 'An effect stops you casting this';
  for (const { st } of rulesOn(state, player, 'maxSpells')) {
    if (!covers(st, def)) continue;
    const q: Query = st.q ? parseQuery(st.q) : {};
    if (factOf(state, q.nt?.[0] === 'creature' ? 'castNoncreature' : q.t?.[0] === 'creature' ? 'castCreature' : 'cast', 'you', player) >= (st.n ?? 1)) return 'An effect limits how many spells you can cast each turn';
  }
  return null;
}

export const castWithFlash = (state: GameState, player: PlayerId, def: CardDef): boolean => rulesOn(state, player, 'flash').some(({ st }) => covers(st, def));
export const cantBeCountered = (state: GameState, player: PlayerId, def: CardDef): boolean => rulesOn(state, player, 'uncounterable').some(({ st }) => covers(st, def));

/** What `attackers` attackers must pay to attack, in generic mana. */
export function attackTax(state: GameState, attacker: PlayerId, attackers: number, ids?: readonly string[], life = false): number {
  if (attackers === 0) return 0;
  let n = 0;
  for (const { st, source, controller } of rulesOn(state, attacker, 'attackTax')) if (!!st.life !== life) continue; else if (st.q) {
    // Only matching creatures have to be paid for.
    const q = parseQuery(st.q);
    for (const id of ids ?? []) { const perm = findPermanent(state, id)?.perm; if (perm && permMatches(state, perm, q, controller, source.id)) n += (st.n ?? 1) * evalAmt(state, st.per, { controller, sourceId: source.id }); }
  } else n += (st.n ?? 1) * evalAmt(state, st.per, { controller, sourceId: source.id }) * attackers;
  return n;
}

/** Maximum hand size, or null for none. */
export function handLimit(state: GameState, player: PlayerId, usual: number): number {
  let n = usual;
  for (const { st } of rulesOn(state, player, 'handSize')) n += st.n ?? 0;
  return Math.max(0, n);
}

// ---------------------------------------------------------------------------
// Keywords with a parameter
// ---------------------------------------------------------------------------

type ParamName = ParamKeyword extends `${infer N}:${string}` ? N : never;

export function paramsOf(keywords: Iterable<Keyword>, name: ParamName): string[] {
  const out: string[] = [];
  const start = `${name}:`;
  for (const k of keywords) if (k.startsWith(start)) out.push(k.slice(start.length));
  return out;
}

const parsed = new Map<string, Query>();
export function paramQuery(text: string): Query {
  let q = parsed.get(text);
  if (!q) parsed.set(text, q = JSON.parse(text) as Query);
  return q;
}

/** Does this keyword set give protection from a source with these characteristics? */
export function protectsFrom(keywords: ReadonlySet<Keyword>, colors: readonly Color[], source: CardDef | undefined): boolean {
  if (colors.some((c) => keywords.has(`pro${c}`))) return true;
  return !!source && paramsOf(keywords, 'pro').some((p) => cardInZoneMatches(source, paramQuery(p)));
}

/** May a source controlled by `player` target something with these keywords? */
export function targetAllowed(keywords: ReadonlySet<Keyword>, own: boolean, colors: readonly Color[], source: CardDef | undefined): boolean {
  if (keywords.has('shroud') || (!own && keywords.has('hexproof'))) return false;
  if (protectsFrom(keywords, colors, source)) return false;
  if (source) {
    if (paramsOf(keywords, 'shroudfrom').some((p) => cardInZoneMatches(source, paramQuery(p)))) return false;
    if (!own && paramsOf(keywords, 'hexfrom').some((p) => cardInZoneMatches(source, paramQuery(p)))) return false;
  }
  return true;
}
