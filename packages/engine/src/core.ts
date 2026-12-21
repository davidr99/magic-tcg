// Core rules helpers shared by the action handlers, effect interpreter and views.
import type {
  CardDef, CardType, Color, GameState, Keyword, ManaColor, ManaProduction, Permanent, PlayerId, TargetKind,
} from './types.js';

export const ENGINE_VERSION = '1.0.0';
export const DECK_SIZE = 60;
export const MAX_COPIES = 4;
export const STARTING_LIFE = 20;
export const MAX_HAND_SIZE = 7;
export const OPENING_HAND = 7;
export const DEFAULT_TURN_LIMIT = 200;

export const ALL_COLORS: Color[] = ['W', 'U', 'B', 'R', 'G'];
export const COLOR_NAMES: Record<Color, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

export function opponentOf(p: PlayerId): PlayerId {
  return p === 'p1' ? 'p2' : 'p1';
}

export function defOf(state: GameState, instanceId: string): CardDef {
  const cardId = state.cardOf[instanceId];
  const def = cardId ? state.cardDefs[cardId] : undefined;
  if (!def) throw new Error(`Unknown card instance ${instanceId}`);
  return def;
}

export function defOfCard(state: GameState, cardId: string): CardDef | undefined {
  return state.cardDefs[cardId];
}

export function cardNameOf(state: GameState, instanceId: string): string {
  const cardId = state.cardOf[instanceId];
  return (cardId && state.cardDefs[cardId]?.name) || 'Unknown card';
}

export function isCreatureCard(def: CardDef): boolean {
  return def.cardTypes.includes('creature');
}

export function isPermanentCard(def: CardDef): boolean {
  return def.cardTypes.includes('creature') || def.cardTypes.includes('artifact')
    || def.cardTypes.includes('enchantment') || def.cardTypes.includes('land');
}

export function isBasicLand(def: CardDef): boolean {
  return def.cardTypes.includes('land') && def.supertypes.includes('basic');
}

export function isBasicLandType(def: CardDef): boolean {
  return isBasicLand(def) || def.cardTypes.includes('land');
}

export function isInstantSpeed(def: CardDef): boolean {
  return def.cardTypes.includes('instant') || def.keywords.includes('flash');
}

export function findPermanent(state: GameState, permanentId: string): { perm: Permanent; player: PlayerId } | null {
  for (const p of ['p1', 'p2'] as const) {
    const perm = state.players[p].battlefield.find((x) => x.id === permanentId);
    if (perm) return { perm, player: p };
  }
  return null;
}

export function findPermanentAnywhere(state: GameState, id: string): Permanent | undefined {
  return findPermanent(state, id)?.perm;
}

export function findStackItem(state: GameState, id: string) {
  return state.stack.find((x) => x.id === id);
}

// ---------------------------------------------------------------------------
// Mana costs
// ---------------------------------------------------------------------------

export interface ParsedCost {
  /** Coloured pips in order of restrictiveness-independent listing; includes C for colorless. */
  pips: ('W' | 'U' | 'B' | 'R' | 'G' | 'C')[];
  generic: number;
  valid: boolean;
}

export function parseManaCost(cost: string | null | undefined): ParsedCost {
  if (!cost) return { pips: [], generic: 0, valid: true };
  const pips: ('W' | 'U' | 'B' | 'R' | 'G' | 'C')[] = [];
  let generic = 0;
  const re = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(cost))) {
    consumed += m[0].length;
    const sym = m[1]!.toUpperCase();
    if (sym === 'W' || sym === 'U' || sym === 'B' || sym === 'R' || sym === 'G' || sym === 'C') {
      pips.push(sym);
    } else if (/^\d+$/.test(sym)) {
      generic += Number(sym);
    } else if (sym === 'X') {
      return { pips, generic: 0, valid: false };
    } else {
      return { pips, generic, valid: false };
    }
  }
  if (consumed === 0 || consumed !== cost.replace(/\s+/g, '').length) {
    // allow plain strings like "" or "0"
    if (cost.trim() === '') return { pips: [], generic: 0, valid: true };
    return { pips, generic, valid: false };
  }
  return { pips, generic, valid: true };
}

export function manaValueOfCost(cost: string | null | undefined): number {
  const parsed = parseManaCost(cost);
  return parsed.pips.length + parsed.generic;
}

/** Colour identity of a card, from its colour field. */
export function cardColors(def: CardDef): Color[] {
  return def.colors;
}

// ---------------------------------------------------------------------------
// Effective characteristics
// ---------------------------------------------------------------------------

export interface StaticBonus {
  power: number;
  toughness: number;
  keywords: Keyword[];
  cantAttackOrBlock: boolean;
}

/** Bonuses granted to `perm` by auras and anthem-style static abilities on the battlefield. */
export function staticBonuses(state: GameState, perm: Permanent): StaticBonus {
  const out: StaticBonus = { power: 0, toughness: 0, keywords: [], cantAttackOrBlock: false };
  const def = defOf(state, perm.id);
  if (!def.cardTypes.includes('creature')) return out;
  for (const p of ['p1', 'p2'] as const) {
    for (const source of state.players[p].battlefield) {
      const sdef = defOf(state, source.id);
      if (!sdef.static) continue;
      for (const st of sdef.static) {
        if (st.kind === 'attachedPump' || st.kind === 'attachedCantAttackOrBlock') {
          if (source.attachedTo !== perm.id) continue;
          if (st.kind === 'attachedPump') {
            out.power += st.power;
            out.toughness += st.toughness;
            if (st.keywords) out.keywords.push(...st.keywords);
          } else {
            out.cantAttackOrBlock = true;
          }
        } else if (st.kind === 'anthem') {
          if (source.controller !== perm.controller) continue;
          if (st.scope === 'otherCreaturesYouControl' && source.id === perm.id) continue;
          if (st.subtype && !def.subtypes.some((x) => x.toLowerCase() === st.subtype!.toLowerCase())) continue;
          out.power += st.power;
          out.toughness += st.toughness;
          if (st.keywords) out.keywords.push(...st.keywords);
        }
      }
    }
  }
  return out;
}

export function effectivePower(state: GameState, perm: Permanent): number {
  const def = defOf(state, perm.id);
  if (!def.cardTypes.includes('creature')) return 0;
  const bonus = staticBonuses(state, perm);
  let p = (def.power ?? 0) + perm.plus1Counters + bonus.power;
  for (const m of perm.modifiers ?? []) p += m.power;
  return Math.max(0, p);
}

export function effectiveToughness(state: GameState, perm: Permanent): number {
  const def = defOf(state, perm.id);
  if (!def.cardTypes.includes('creature')) return 0;
  const bonus = staticBonuses(state, perm);
  let t = (def.toughness ?? 0) + perm.plus1Counters + bonus.toughness;
  for (const m of perm.modifiers ?? []) t += m.toughness;
  return Math.max(0, t);
}

export function keywordsOf(state: GameState, perm: Permanent): Set<Keyword> {
  const def = defOf(state, perm.id);
  const out = new Set<Keyword>(def.keywords);
  for (const m of perm.modifiers ?? []) for (const k of m.keywords ?? []) out.add(k);
  const bonus = staticBonuses(state, perm);
  for (const k of bonus.keywords) out.add(k);
  return out;
}

export function hasKeyword(state: GameState, perm: Permanent, kw: Keyword): boolean {
  return keywordsOf(state, perm).has(kw);
}

export function isCreaturePerm(state: GameState, perm: Permanent): boolean {
  return defOf(state, perm.id).cardTypes.includes('creature');
}

export function canAttackNow(state: GameState, perm: Permanent): boolean {
  if (!isCreaturePerm(state, perm)) return false;
  if (perm.tapped) return false;
  const kws = keywordsOf(state, perm);
  if (kws.has('defender')) return false;
  const bonus = staticBonuses(state, perm);
  if (bonus.cantAttackOrBlock) return false;
  if (perm.summoningSick && !kws.has('haste')) return false;
  return true;
}

export function canBlockNow(state: GameState, perm: Permanent): boolean {
  if (!isCreaturePerm(state, perm)) return false;
  if (perm.tapped) return false;
  const kws = keywordsOf(state, perm);
  if (kws.has('cantBlock')) return false;
  if (staticBonuses(state, perm).cantAttackOrBlock) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Mana payment (auto-tap)
// ---------------------------------------------------------------------------

interface ManaSourceInfo {
  perm: Permanent;
  colors: ManaColor[];
  isCreature: boolean;
}

export function manaSources(state: GameState, player: PlayerId, exclude: readonly string[] = []): ManaSourceInfo[] {
  const out: ManaSourceInfo[] = [];
  for (const perm of state.players[player].battlefield) {
    if (perm.tapped) continue;
    if (exclude.includes(perm.id)) continue;
    if (perm.attachedTo) continue;
    const def = defOf(state, perm.id);
    if (!def.mana) continue;
    if (def.cardTypes.includes('creature')) {
      if (perm.summoningSick && !hasKeyword(state, perm, 'haste')) continue;
      // Creatures with summoning sickness cannot use {T} mana abilities (already checked above).
    }
    out.push({ perm, colors: def.mana.colors, isCreature: def.cardTypes.includes('creature') });
  }
  // Prefer lands first (tap creatures only when necessary).
  out.sort((a, b) => Number(a.isCreature) - Number(b.isCreature));
  return out;
}

function sourceCanPay(src: ManaSourceInfo, pip: 'W' | 'U' | 'B' | 'R' | 'G' | 'C' | 'generic'): boolean {
  if (pip === 'generic') return true;
  if (pip === 'C') return src.colors.includes('C') || src.colors.includes('any');
  return src.colors.includes(pip) || src.colors.includes('any');
}

/**
 * Find a deterministic set of untapped mana sources that pays `cost`, or null. `exclude` lists
 * permanents that may not be tapped for mana (e.g. the source of an ability with a {T} cost).
 */
export function findManaPayment(state: GameState, player: PlayerId, cost: string | null | undefined, exclude: readonly string[] = []): string[] | null {
  const parsed = parseManaCost(cost);
  if (!parsed.valid) return null;
  const totalPips = parsed.pips.length + parsed.generic;
  if (totalPips === 0) return [];
  const sources = manaSources(state, player, exclude);
  if (sources.length < totalPips) return null;

  // Most restricted coloured pips first.
  const pips = [...parsed.pips].sort((a, b) => {
    const ca = sources.filter((s) => sourceCanPay(s, a)).length;
    const cb = sources.filter((s) => sourceCanPay(s, b)).length;
    return ca - cb;
  });
  const used = new Array<boolean>(sources.length).fill(false);
  const chosen: number[] = [];
  const failed = new Set<string>();

  const assignColored = (i: number): boolean => {
    if (i >= pips.length) return true;
    const key = `${i}:${used.map((u) => (u ? '1' : '0')).join('')}`;
    if (failed.has(key)) return false;
    const pip = pips[i]!;
    for (let s = 0; s < sources.length; s++) {
      if (used[s] || !sourceCanPay(sources[s]!, pip)) continue;
      used[s] = true;
      chosen.push(s);
      if (assignColored(i + 1)) return true;
      chosen.pop();
      used[s] = false;
    }
    failed.add(key);
    return false;
  };

  if (!assignColored(0)) return null;
  // Generic pips may use any remaining source.
  for (let g = 0; g < parsed.generic; g++) {
    let found = -1;
    for (let s = 0; s < sources.length; s++) {
      if (!used[s]) {
        found = s;
        break;
      }
    }
    if (found < 0) return null;
    used[found] = true;
    chosen.push(found);
  }
  return chosen.map((i) => sources[i]!.perm.id);
}

export function canPayMana(state: GameState, player: PlayerId, cost: string | null | undefined, exclude: readonly string[] = []): boolean {
  return findManaPayment(state, player, cost, exclude) !== null;
}

// ---------------------------------------------------------------------------
// Targeting
// ---------------------------------------------------------------------------

function permMatchesKind(state: GameState, perm: Permanent, kind: TargetKind, player: PlayerId, sourceId?: string): boolean {
  const def = defOf(state, perm.id);
  const types = def.cardTypes;
  const isCreature = types.includes('creature');
  const isArt = types.includes('artifact');
  const isEnch = types.includes('enchantment');
  const isLand = types.includes('land');
  const opp = opponentOf(player);
  switch (kind) {
    case 'anyTarget':
      return isCreature;
    case 'creature': return isCreature;
    case 'creatureYouControl': return isCreature && perm.controller === player;
    case 'opponentCreature': return isCreature && perm.controller === opp;
    case 'otherCreature': return isCreature && perm.id !== sourceId;
    case 'nonblackCreature': return isCreature && !def.colors.includes('B');
    case 'nonartifactCreature': return isCreature && !isArt;
    case 'nonartifactNonblackCreature': return isCreature && !isArt && !def.colors.includes('B');
    case 'artifact': return isArt;
    case 'enchantment': return isEnch;
    case 'artifactOrEnchantment': return isArt || isEnch;
    case 'permanent': return true;
    case 'nonlandPermanent': return !isLand;
    case 'nonlandPermanentYouControl': return !isLand && perm.controller === player;
    case 'permanentYouControl': return perm.controller === player;
    case 'land': return isLand;
    default: return false;
  }
}

/** Legal targets for `kind` from `player`'s point of view, in deterministic order. */
export function targetCandidates(state: GameState, player: PlayerId, kind: TargetKind, sourceId?: string): string[] {
  const opp = opponentOf(player);
  const out: string[] = [];
  const canTargetPerm = (perm: Permanent): boolean => {
    const kws = keywordsOf(state, perm);
    if (kws.has('shroud')) return false;
    if (perm.controller !== player && kws.has('hexproof')) return false;
    return true;
  };
  const permKinds: TargetKind[] = [
    'anyTarget', 'creature', 'creatureYouControl', 'opponentCreature', 'otherCreature',
    'nonblackCreature', 'nonartifactCreature', 'nonartifactNonblackCreature',
    'artifact', 'enchantment', 'artifactOrEnchantment', 'permanent', 'nonlandPermanent', 'nonlandPermanentYouControl',
    'permanentYouControl', 'land',
  ];
  if (permKinds.includes(kind)) {
    for (const p of [player, opp]) {
      for (const perm of state.players[p].battlefield) {
        if (permMatchesKind(state, perm, kind, player, sourceId) && canTargetPerm(perm)) out.push(perm.id);
      }
    }
  }
  if (kind === 'anyTarget' || kind === 'player' || kind === 'anyPlayer') {
    out.push(player, opp);
  } else if (kind === 'opponent') {
    out.push(opp);
  } else if (kind === 'spell' || kind === 'creatureSpell' || kind === 'noncreatureSpell') {
    for (const item of state.stack) {
      if (item.kind !== 'spell') continue;
      const def = defOf(state, item.card);
      if (kind === 'spell' || (kind === 'creatureSpell' && def.cardTypes.includes('creature')) || (kind === 'noncreatureSpell' && !def.cardTypes.includes('creature'))) {
        out.push(item.id);
      }
    }
  } else if (kind === 'creatureInYourGraveyard') {
    for (const id of state.players[player].graveyard) if (isCreatureCard(defOf(state, id))) out.push(id);
  } else if (kind === 'instantOrSorceryInYourGraveyard') {
    for (const id of state.players[player].graveyard) {
      const t = defOf(state, id).cardTypes;
      if (t.includes('instant') || t.includes('sorcery')) out.push(id);
    }
  } else if (kind === 'creatureInAnyGraveyard') {
    for (const p of [player, opp]) for (const id of state.players[p].graveyard) if (isCreatureCard(defOf(state, id))) out.push(id);
  }
  return out;
}

export function isLegalTarget(state: GameState, player: PlayerId, kind: TargetKind, targetId: string, sourceId?: string): boolean {
  return targetCandidates(state, player, kind, sourceId).includes(targetId);
}

/** Human-readable label for a target reference (permanent, player or stack item). */
export function targetLabel(state: GameState, targetId: string): string {
  if (targetId === 'p1' || targetId === 'p2') return targetId;
  const stack = findStackItem(state, targetId);
  if (stack) {
    if (stack.kind === 'spell') return cardNameOf(state, stack.card);
    return stack.abilityName || 'ability';
  }
  const found = findPermanent(state, targetId);
  if (found) return defOf(state, found.perm.id).name;
  if (state.cardOf[targetId]) return cardNameOf(state, targetId);
  return targetId;
}

// ---------------------------------------------------------------------------
// Misc helpers
// ---------------------------------------------------------------------------

export function isColor(def: CardDef, color: Color): boolean {
  return def.colors.includes(color);
}

export function cardTypeSet(def: CardDef): Set<CardType> {
  return new Set(def.cardTypes);
}

export function isTokenId(state: GameState, instanceId: string): boolean {
  const cardId = state.cardOf[instanceId];
  return !!cardId && !!state.cardDefs[cardId]?.isToken;
}

export function describeCardTypes(def: CardDef): string {
  return def.typeLine;
}

export function manaProductionLabel(mana: ManaProduction | undefined): string {
  if (!mana) return '';
  return mana.colors.map((c) => (c === 'any' ? 'any colour' : c)).join(' or ');
}

export function colorCode(c: Color | 'C' | 'any'): string {
  return c;
}
