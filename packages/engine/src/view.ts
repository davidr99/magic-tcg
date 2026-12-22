// Player views and event redaction. Everything sent to a client goes through here.
import { HIDDEN_CARD } from './castways.js';
import type {
  AsideKind, CardDef, CardRef, Color, GameEvent, GameState, Keyword, PendingChoice, PlayerId, Step,
} from './types.js';
import {
  canAttackNow, canBlockNow, defOf, effectivePower, effectiveToughness, keywordsOf, opponentOf,
} from './core.js';
import { blockerBlockReason } from './legal.js';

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
  power: number;
  toughness: number;
  keywords: Keyword[];
  attachedTo?: string;
  attachments: string[];
  isToken: boolean;
  canAttack: boolean;
  canBlock: boolean;
  faceDown?: boolean;
  /** What your own face-down permanent really is; never sent to the opponent. */
  trueCard?: string;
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
  landsPlayedThisTurn: number;
  /** Unspent mana. */
  mana?: string[];
  poison?: number;
  energy?: number;
  monarch?: boolean;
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
  blocks: Record<string, string>;
  blocksDeclared: boolean;
  damageDone: boolean;
  /** While blockers are being declared: what each creature may block. */
  canBlock?: Record<string, string[]>;
}

export type ChoiceView = Omit<PendingChoice, 'resume'>;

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
  winner: PlayerId | null;
  endReason: GameState['endReason'];
  /** Definitions for cards referenced by this view (including tokens). */
  defs: Record<string, CardDef>;
  lifeTotals: Record<PlayerId, number>;
}

function cardRef(state: GameState, id: string): CardRef {
  return { instanceId: id, cardId: state.cardOf[id] ?? '' };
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

export function getPlayerView(state: GameState, viewer: PlayerId | null): PlayerView {
  const sideFor = (p: PlayerId): PlayerSideView => {
    const ps = state.players[p];
    const visibleDefs = new Set<string>();
    const side: PlayerSideView = {
      life: ps.life,
      ...(viewer === p ? { hand: ps.hand.map((id) => cardRef(state, id)) } : {}),
      handCount: ps.hand.length,
      libraryCount: ps.library.length,
      graveyard: ps.graveyard.map((id) => cardRef(state, id)),
      exile: ps.exile.map((id) => (ps.aside?.[id]?.how === 'foretold' && viewer !== p ? { instanceId: id, cardId: HIDDEN_CARD.id } : cardRef(state, id))),
      battlefield: ps.battlefield.map((perm) => {
        const def = defOf(state, perm.id);
        visibleDefs.add(def.id);
        return {
          id: perm.id, cardId: def.id, owner: perm.owner, controller: perm.controller,
          tapped: perm.tapped, summoningSick: perm.summoningSick, enteredTurn: perm.enteredTurn,
          damage: perm.damage, plus1Counters: perm.plus1Counters, ...(perm.counters ? { counters: { ...perm.counters } } : {}),
          power: effectivePower(state, perm), toughness: effectiveToughness(state, perm),
          keywords: [...keywordsOf(state, perm)],
          ...(perm.attachedTo ? { attachedTo: perm.attachedTo } : {}),
          attachments: [...perm.attachments], isToken: !!perm.isToken,
          canAttack: canAttackNow(state, perm), canBlock: canBlockNow(state, perm),
          ...(perm.faceDown ? { faceDown: true } : {}), ...(perm.faceDown && perm.trueCard && viewer === perm.controller ? { trueCard: perm.trueCard } : {}),
        };
      }),
      landsPlayedThisTurn: ps.landsPlayedThisTurn,
      ...(ps.mana?.length ? { mana: [...ps.mana] } : {}), ...(ps.poison ? { poison: ps.poison } : {}), ...(ps.energy ? { energy: ps.energy } : {}),
      ...(state.monarch === p ? { monarch: true } : {}), ...(ps.playable?.length ? { playable: ps.playable.map((x) => x.id).filter((id) => ps.exile.includes(id)) } : {}),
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
    const { resume: _resume, ...rest } = state.pending;
    const hideCandidates = isHiddenZone(state.pending.zone) && state.pending.player !== viewer;
    if (hideCandidates) {
      const { candidates: _c, ...withoutCandidates } = rest;
      return withoutCandidates;
    }
    return rest;
  })() : null;

  const players = { p1: sideFor('p1'), p2: sideFor('p2') };
  const combat: CombatView | null = state.combat ? {
    attackers: [...state.combat.attackers], blocks: { ...state.combat.blocks },
    blocksDeclared: !!state.combat.blocksDeclared, damageDone: !!state.combat.damageDone,
    ...(state.step === 'declareBlockers' && !state.combat.blocksDeclared ? { canBlock: legalBlocks(state) } : {}),
  } : null;

  // Only include definitions for cards visible to this viewer, plus token definitions.
  const visibleCardIds = new Set<string>();
  for (const p of ['p1', 'p2'] as const) {
    const side = players[p];
    for (const c of [...side.battlefield.map((b) => b.cardId), ...side.graveyard.map((c) => c.cardId), ...side.exile.map((c) => c.cardId)]) visibleCardIds.add(c);
  }
  for (const c of players[viewer ?? 'p1'].hand ?? []) visibleCardIds.add(c.cardId);
  for (const s of stack) visibleCardIds.add(s.cardId);
  for (const c of [...stack, ...players.p1.battlefield, ...players.p2.battlefield]) if (c.trueCard) visibleCardIds.add(c.trueCard);
  if (pending && !(isHiddenZone(pending.zone) && pending.player !== viewer)) {
    for (const c of pending.candidates ?? []) visibleCardIds.add(c.cardId);
  }
  const defs: Record<string, CardDef> = {};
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
          if (e.to === 'hand' || e.to === 'library') return { ...e, cards: [] };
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
