// Player views and event redaction. Everything sent to a client goes through here.
import { HIDDEN_CARD } from './castways.js';
import type {
  AsideKind, CardDef, CardRef, Color, GameEvent, GameState, Keyword, PendingChoice, Permanent, PlayerId, Step, TiedMana, ToPay,
} from './types.js';
import {
  canAttackNow, canBlockNow, canPayMana, defOf, effectivePower, effectiveToughness, hasX, keywordsOf, opponentOf,
} from './core.js';
import { fromPool, manaAsked, paysChoice } from './by-hand.js';
import { requiredBlockers } from './blocking.js';
import { describeChosen } from './entry.js';
import { blockerBlockReason } from './legal.js';
import { loyaltyOf } from './walkers.js';
import { blocksAllowed } from './r2-rules.js';
import { DUNGEONS } from './dungeons.js';
import { seesFace } from './r2-amounts.js';

export interface PermanentView {
  id: string;
  cardId: string;
  owner: PlayerId;
  controller: PlayerId;
  tapped: boolean;
  summoningSick: boolean;
  enteredTurn: number;
  damage: number;
  plus1Counters: number;
  counters?: Record<string, number>;
  /** Planeswalkers only. */
  loyalty?: number;
  /** Class level, solved, prepared. */
  marks?: Record<string, number>;
  power: number;
  toughness: number;
  keywords: Keyword[];
  attachedTo?: string;
  attachments: string[];
  isToken: boolean;
  canAttack: boolean;
  canBlock: boolean;
  /** Saddled this turn; its controller's Ring-bearer. */
  saddled?: boolean;
  bearer?: boolean;
  /** What was chosen as it entered: a colour, a creature type... */
  chosen?: string[];
  faceDown?: boolean;
  /** What your own face-down permanent really is; never sent to the opponent. */
  trueCard?: string;
  /** Stands for everything else that sets it apart, such as a regeneration shield. Otherwise equal permanents with the same traits are interchangeable. */
  traits?: string;
  /** Cards in exile that go with it: exiled until it leaves, or "exiled with" it. Not those that wait there to be cast later (see `aside`). */
  holds?: CardRef[];
}

export interface PlayerSideView {
  life: number;
  /** Present only for the viewer's own hand. */
  hand?: CardRef[];
  handCount: number;
  libraryCount: number;
  graveyard: CardRef[];
  exile: CardRef[];
  battlefield: PermanentView[];
  emblems?: { id: string; cardId: string; text: string }[];
  /** Permanents that are phased out. */
  phased?: CardRef[];
  landsPlayedThisTurn: number;
  /** Unspent mana. */
  mana?: string[];
  poison?: number;
  energy?: number;
  experience?: number;
  /** Automatic payment is off. Only for the player themself. */
  paysByHand?: boolean;
  /** Unspent mana that can only be spent in some ways, lasts or does something when spent. */
  tiedMana?: string[];
  /** Speed (1 to 4, for some more); how often the Ring has tempted them. */
  speed?: number;
  ring?: number;
  monarch?: boolean;
  /** The top card of the library, when it is revealed or this viewer may look at it. */
  top?: CardRef;
  dungeon?: { name: string; room: string };
  initiative?: boolean;
  /** Exiled cards this player may play right now. */
  playable?: string[];
  /** Exiled cards set aside to be cast later, with time counters if suspended. */
  aside?: Record<string, { how: AsideKind; time?: number }>;
  mulligans: number;
}

export interface StackItemView {
  id: string;
  kind: 'spell' | 'ability';
  /** Card instance id (for spells) or source permanent id (for abilities). */
  instanceId: string;
  cardId: string;
  controller: PlayerId;
  name: string;
  targets: string[];
  abilityIndex?: number;
  /** What your own face-down spell really is. */
  trueCard?: string;
}

export interface CombatView {
  attackers: string[];
  /** Attackers attacking a planeswalker, and which one. */
  targets?: Record<string, string>;
  blocks: Record<string, string>;
  blocksDeclared: boolean;
  damageDone: boolean;
  /** While blockers are being declared: what each creature may block. */
  canBlock?: Record<string, string[]>;
  /** Creatures that can block more than one attacker, and how many. */
  blockLimits?: Record<string, number>;
  /** Blocks the defending player has to make, at least. */
  mustBlock?: Record<string, string>;
}

export type ChoiceView = Omit<PendingChoice, 'resume'> & { /** For a player who pays by hand: the mana this is about, which they can tap for now. */ pays?: ToPay };

export interface PlayerView {
  viewer: PlayerId | null;
  phase: GameState['phase'];
  turn: number;
  turnLimit: number;
  activePlayer: PlayerId;
  firstPlayer: PlayerId;
  priority: PlayerId | null;
  step: Step;
  stack: StackItemView[];
  combat: CombatView | null;
  players: Record<PlayerId, PlayerSideView>;
  pending: ChoiceView | null;
  day?: 'day' | 'night';
  winner: PlayerId | null;
  endReason: GameState['endReason'];
  /** Definitions for cards referenced by this view (including tokens). */
  defs: Record<string, CardDef>;
  lifeTotals: Record<PlayerId, number>;
}

const shortHash = (text: string): string => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

/** Left out of a permanent's traits: what the view shows anyway, the engine's own bookkeeping, and history that changes nothing about how it plays from now on. */
const NO_TRAIT = new Set<keyof Permanent>([
  'id', 'owner', 'controller', 'tapped', 'summoningSick', 'enteredTurn', 'damage', 'plus1Counters', 'counters', 'attachments', 'attachedTo', 'isToken', 'marks', 'chosen', 'faceDown', 'trueCard', 'bearer', 'saddled',
  'stamp', 'animatedAt', 'deathtouchDamage', 'markedDestroyed', 'turned', 'seenBy', 'helpedBy',
  'attackedTurn', 'lastAttack', 'fought', 'dealt', 'wasCast', 'spent', 'spentKinds', 'from',
]);
/** What sets a permanent apart besides what the view shows; undefined for an ordinary one. */
function traitsOf(state: GameState, perm: Permanent): string | undefined {
  // Any two face-down cards may be different ones, and nothing about them may leak.
  if (perm.faceDown) return undefined;
  const inExile = (id: string) => state.players.p1.exile.includes(id) || state.players.p2.exile.includes(id);
  // What it holds, or is bound to, is its own.
  if (perm.exiledUntilLeaves?.length || perm.handUntilLeaves?.length || perm.paired || perm.heldBy || state.linked?.[perm.id]?.some(inExile)) return `only ${perm.id}`;
  const own = (Object.entries(perm) as [keyof Permanent, unknown][]).filter(([k, x]) => !NO_TRAIT.has(k) && x && !(Array.isArray(x) && x.length === 0)).sort(([a], [b]) => (a < b ? -1 : 1));
  const about = [
    ...(state.watched ?? []).filter((w) => w.ids.includes(perm.id)).map((w) => [w.ev, w.text]),
    ...(state.delayed ?? []).filter((d) => d.subject === perm.id || d.targets.includes(perm.id) || d.mem?.includes(perm.id)).map((d) => [d.at, d.effects]),
  ];
  if (!own.length && !about.length) return undefined;
  // Which spell caused a change, and when, makes no difference.
  return shortHash(JSON.stringify([own, about], (k, x: unknown) => (k === 'stamp' || k === 'sourceId' ? undefined : x)));
}

const shown = new WeakMap<CardDef, CardDef>();
/** A changed definition under an id of its own, so clients can tell it from the printed card. */
function shownDef(state: GameState, id: string): CardDef {
  const def = defOf(state, id);
  const base = state.cardDefs[state.cardOf[id]!]!;
  if (def === base) return def;
  let out = shown.get(def);
  if (!out) {
    const text = JSON.stringify(def);
    if (text === JSON.stringify(base)) out = base;
    else {
      out = { ...def, id: `${def.id}^${shortHash(text)}`, art: def.art ?? def.id };
    }
    shown.set(def, out);
  }
  return out;
}

function cardRef(state: GameState, id: string): CardRef {
  return { instanceId: id, cardId: state.cardOf[id] ?? '' };
}

/** A card in exile; one that lies face down is unknown to most. */
function exiledRef(state: GameState, id: string, viewer: PlayerId | null): CardRef {
  const owner: PlayerId = state.players.p1.exile.includes(id) ? 'p1' : 'p2';
  const secret = (state.players[owner].aside?.[id]?.how === 'foretold' && viewer !== owner) || (state.veiled?.[id] && state.veiled[id] !== viewer) || (state.downExile?.[id] !== undefined && state.downExile[id] !== viewer);
  return secret ? { instanceId: id, cardId: HIDDEN_CARD.id } : cardRef(state, id);
}

/** The cards in exile that go with a permanent. */
function heldCards(state: GameState, perm: Permanent, viewer: PlayerId | null): CardRef[] {
  const ids = new Set([...(perm.exiledUntilLeaves ?? []), ...(perm.handUntilLeaves ?? []), ...(state.linked?.[perm.id] ?? [])]);
  return [...ids].filter((id) => (['p1', 'p2'] as const).some((p) => state.players[p].exile.includes(id) && !state.players[p].aside?.[id])).map((id) => exiledRef(state, id, viewer));
}

/** May `viewer` see the top card of this player's library? */
function topVisible(state: GameState, p: PlayerId, viewer: PlayerId | null): boolean {
  if (state.players[p].library.length === 0) return false;
  return state.players[p].battlefield.some((x) => defOf(state, x.id).static?.some((s) => s.kind === 'topCard' && (s.who !== 'you' || p === viewer)))
    || state.players[opponentOf(p)].battlefield.some((x) => defOf(state, x.id).static?.some((s) => s.kind === 'topCard' && s.who === 'each'));
}

/** May everyone see this player's hand? */
function handVisible(state: GameState, p: PlayerId): boolean {
  return (['p1', 'p2'] as const).some((q) => state.players[q].battlefield.some((x) => defOf(state, x.id).static?.some((s) => s.kind === 'openHand' && (s.who === 'all' || (s.who === 'you') === (q === p)))));
}

function isHiddenZone(zone: string | undefined): boolean {
  return zone === 'hand' || zone === 'library';
}

function legalBlocks(state: GameState): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const b of state.players[opponentOf(state.activePlayer)].battlefield) {
    const can = (state.combat?.attackers ?? []).filter((a) => blockerBlockReason(state, b.id, a) === null);
    if (can.length) out[b.id] = can;
  }
  return out;
}

function blockLimits(state: GameState): { blockLimits?: Record<string, number> } {
  const many = state.players[opponentOf(state.activePlayer)].battlefield.map((b) => [b.id, blocksAllowed(state, b)] as const).filter(([, n]) => n > 1);
  return many.length ? { blockLimits: Object.fromEntries(many) } : {};
}

/** Mana that only remembers where it came from (a Treasure, a snow land) is spent like any other. */
const isPlain = (m: TiedMana): boolean => !m.only && !m.rider && !m.keep;

export function getPlayerView(state: GameState, viewer: PlayerId | null): PlayerView {
  const changed: Record<string, CardDef> = {};
  const sideFor = (p: PlayerId): PlayerSideView => {
    const ps = state.players[p];
    const visibleDefs = new Set<string>();
    const side: PlayerSideView = {
      life: ps.life,
      ...(viewer === p || handVisible(state, p) ? { hand: ps.hand.map((id) => cardRef(state, id)) } : {}),
      handCount: ps.hand.length,
      libraryCount: ps.library.length,
      graveyard: ps.graveyard.map((id) => cardRef(state, id)),
      exile: ps.exile.map((id) => exiledRef(state, id, viewer)),
      battlefield: ps.battlefield.map((perm) => {
        const def = shownDef(state, perm.id);
        visibleDefs.add(def.id);
        if (!state.cardDefs[def.id]) changed[def.id] = def;
        const traits = traitsOf(state, perm);
        const holds = heldCards(state, perm, viewer);
        return {
          id: perm.id, cardId: def.id, owner: perm.owner, controller: perm.controller,
          tapped: perm.tapped, summoningSick: perm.summoningSick, enteredTurn: perm.enteredTurn,
          damage: perm.damage, plus1Counters: perm.plus1Counters, ...(perm.counters ? { counters: { ...perm.counters } } : {}), ...(perm.marks ? { marks: { ...perm.marks } } : {}),
          ...(def.cardTypes.includes('planeswalker') ? { loyalty: loyaltyOf(state, perm) } : {}),
          power: effectivePower(state, perm), toughness: effectiveToughness(state, perm),
          keywords: [...keywordsOf(state, perm)],
          ...(perm.attachedTo ? { attachedTo: perm.attachedTo } : {}),
          attachments: [...perm.attachments], isToken: !!perm.isToken,
          canAttack: canAttackNow(state, perm), canBlock: canBlockNow(state, perm),
          ...(perm.saddled === state.turn ? { saddled: true } : {}), ...(perm.bearer ? { bearer: true } : {}),
          ...(perm.chosen ? { chosen: Object.entries(perm.chosen).map(([c, v]) => describeChosen(c, v!)) } : {}),
          ...(perm.faceDown ? { faceDown: true } : {}), ...(perm.faceDown && perm.trueCard && viewer && seesFace(state, viewer, perm) ? { trueCard: perm.trueCard } : {}),
          ...(traits ? { traits } : {}), ...(holds.length ? { holds } : {}),
        };
      }),
      ...(ps.emblems?.length ? { emblems: ps.emblems.map((x) => ({ id: x.id, cardId: state.cardOf[x.id] ?? '', text: defOf(state, x.id).oracleText })) } : {}),
      ...(ps.phased?.length ? { phased: ps.phased.map((x) => cardRef(state, x.id)) } : {}),
      landsPlayedThisTurn: ps.landsPlayedThisTurn,
      ...(ps.mana?.length || ps.tiedMana?.some(isPlain) ? { mana: [...(ps.mana ?? []), ...(ps.tiedMana ?? []).filter(isPlain).map((m) => m.c)] } : {}), ...(ps.poison ? { poison: ps.poison } : {}), ...(ps.energy ? { energy: ps.energy } : {}),
      ...(ps.experience ? { experience: ps.experience } : {}), ...(ps.paysByHand && viewer === p ? { paysByHand: true } : {}),
      ...(ps.tiedMana?.some((m) => !isPlain(m)) ? { tiedMana: ps.tiedMana.filter((m) => !isPlain(m)).map((m) => m.c) } : {}), ...(ps.speed ? { speed: ps.speed } : {}), ...(ps.ring ? { ring: ps.ring } : {}),
      ...(state.monarch === p ? { monarch: true } : {}), ...(ps.playable?.length ? { playable: ps.playable.map((x) => x.id).filter((id) => state.players.p1.exile.includes(id) || state.players.p2.exile.includes(id)) } : {}),
      ...(topVisible(state, p, viewer) ? { top: cardRef(state, ps.library[0]!) } : {}),
      ...(ps.dungeon ? { dungeon: { name: ps.dungeon.id, room: DUNGEONS[ps.dungeon.id]?.[ps.dungeon.room]?.name ?? '' } } : {}), ...(state.initiative === p ? { initiative: true } : {}),
      ...(ps.aside && Object.keys(ps.aside).some((id) => ps.exile.includes(id)) ? { aside: Object.fromEntries(Object.entries(ps.aside).filter(([id]) => ps.exile.includes(id)).map(([id, a]) => [id, { how: a.how, ...(a.time !== undefined ? { time: a.time } : {}) }])) } : {}),
      mulligans: state.mulligan[p].count,
    };
    return side;
  };

  const stack: StackItemView[] = state.stack.map((item) => {
    const def = defOf(state, item.card);
    return {
      id: item.id, kind: item.kind, instanceId: item.card, cardId: def.id, controller: item.controller,
      name: item.kind === 'spell' ? def.name : (item.abilityName || def.name), targets: [...item.targets],
      ...(item.abilityIndex !== undefined ? { abilityIndex: item.abilityIndex } : {}),
      ...(item.trueCard && def.id.startsWith('facedown') && viewer === item.controller ? { trueCard: item.trueCard } : {}),
    };
  });

  const pending: ChoiceView | null = state.pending ? (() => {
    const { resume: _resume, aims, ...shown } = state.pending;
    // Only whoever chooses clicks the targets.
    const cost = viewer && paysChoice(state, viewer) ? manaAsked(state.pending) : undefined;
    const short = !!cost && !hasX(cost) && !fromPool(viewer!, true, () => canPayMana(state, viewer!, cost)).out;
    const rest = { ...shown, ...(aims && state.pending.player === viewer ? { aims } : {}), ...(cost !== undefined ? { pays: { cost, ...(short ? { short: true as const } : {}) } } : {}) };
    const hideCandidates = isHiddenZone(state.pending.zone) && state.pending.player !== viewer;
    if (hideCandidates) {
      // The prompt can name the hidden cards too.
      const { candidates: _c, ...withoutCandidates } = rest;
      return { ...withoutCandidates, prompt: 'Your opponent is choosing cards.' };
    }
    return rest;
  })() : null;

  const players = { p1: sideFor('p1'), p2: sideFor('p2') };
  const combat: CombatView | null = state.combat ? {
    attackers: [...state.combat.attackers], ...(state.combat.targets ? { targets: { ...state.combat.targets } } : {}), blocks: { ...state.combat.blocks },
    blocksDeclared: !!state.combat.blocksDeclared, damageDone: !!state.combat.damageDone,
    ...(state.step === 'declareBlockers' && !state.combat.blocksDeclared ? { canBlock: legalBlocks(state), ...blockLimits(state), ...requiredBlockers(state) } : {}),
  } : null;

  // Only include definitions for cards visible to this viewer, plus token definitions.
  const visibleCardIds = new Set<string>();
  for (const p of ['p1', 'p2'] as const) {
    const side = players[p];
    for (const c of [...side.battlefield.map((b) => b.cardId), ...(side.phased ?? []).map((c) => c.cardId), ...side.graveyard.map((c) => c.cardId), ...side.exile.map((c) => c.cardId), ...(side.emblems ?? []).map((c) => c.cardId), ...(side.top ? [side.top.cardId] : [])]) visibleCardIds.add(c);
  }
  for (const c of [...(players.p1.hand ?? []), ...(players.p2.hand ?? [])]) visibleCardIds.add(c.cardId);
  for (const s of stack) visibleCardIds.add(s.cardId);
  for (const c of [...stack, ...players.p1.battlefield, ...players.p2.battlefield]) if (c.trueCard) visibleCardIds.add(c.trueCard);
  if (pending && !(isHiddenZone(pending.zone) && pending.player !== viewer)) {
    for (const c of pending.candidates ?? []) visibleCardIds.add(c.cardId);
  }
  const defs: Record<string, CardDef> = { ...changed };
  for (const [id, def] of Object.entries(state.cardDefs)) {
    if ((def.isToken || def.art) && visibleCardIds.has(id)) defs[id] = def;
  }
  // Non-token playable definitions are also bundled in the client catalogue, but include
  // visible ones for tests and generic consumers.
  for (const id of visibleCardIds) {
    if (state.cardDefs[id]) defs[id] = state.cardDefs[id]!;
    else if (id === HIDDEN_CARD.id) defs[id] = HIDDEN_CARD;
  }

  return {
    viewer, phase: state.phase, turn: state.turn, turnLimit: state.turnLimit,
    activePlayer: state.activePlayer, firstPlayer: state.firstPlayer, priority: state.priority, step: state.step,
    ...(state.day ? { day: state.day } : {}),
    stack, combat, players, pending, winner: state.winner, endReason: state.endReason, defs,
    lifeTotals: { p1: state.players.p1.life, p2: state.players.p2.life },
  };
}

/** Remove hidden information from a batch of events before sending it to `viewer`. */
export function redactEvents(events: GameEvent[], viewer: PlayerId | null): GameEvent[] {
  return events.map((e): GameEvent => {
    switch (e.type) {
      case 'cardsDrawn':
        if (e.player !== viewer) return { ...e, cards: [] };
        return e;
      case 'cardsMoved':
        if (e.player !== viewer) {
          // Moving cards into a hidden zone hides their identities from the opponent.
          if (e.to === 'hand' || e.to === 'library' || e.faceDown) return { ...e, cards: [] };
        }
        return e;
      case 'setAside':
        if (e.how === 'foretold' && e.player !== viewer) return { ...e, card: '' };
        return e;
      case 'searched':
        if (e.to === 'hand' && e.player !== viewer) return { ...e, card: '' };
        return e;
      default:
        return e;
    }
  });
}

/** Public info helper for spectator views. */
export function spectatorView(state: GameState): PlayerView {
  return getPlayerView(state, null);
}

/** Names of hidden zones for tests. */
export const HIDDEN_ZONES = ['hand', 'library'] as const;

/** Colour list helper (re-exported for callers that build CardDefs). */
export function emptyColors(): Color[] {
  return [];
}

export function sideOf(view: PlayerView, p: PlayerId): PlayerSideView {
  return view.players[p];
}

export function isMyPriority(view: PlayerView, p: PlayerId): boolean {
  return view.priority === p && !view.pending && view.phase === 'play';
}

export function opponentSide(view: PlayerView, p: PlayerId): PlayerSideView {
  return view.players[opponentOf(p)];
}
