// What the band between the players says: the turn, its meter, the tip and the compass.
import type { PlayerId, PlayerView, StackItemView } from '@magic-tcg/engine';
import { getDef } from './cards';

export interface TurnStep { key: string; name: string; phase: number; mine: string; theirs: string }

const step = (key: string, name: string, phase: number, mine: string, theirs = mine): TurnStep => ({ key, name, phase, mine, theirs });

/** A whole turn. Nobody can act in the untap and cleanup steps, so the meter sweeps past those. */
export const TURN_STEPS: readonly TurnStep[] = [
  step('untap', 'untap step', 0, 'Your cards untap.', 'Their cards untap.'),
  step('upkeep', 'upkeep', 0, '"At the beginning of your upkeep" abilities happen now.', 'Their upkeep abilities happen now.'),
  step('draw', 'draw step', 0, 'You draw a card.', 'They draw a card.'),
  step('main1', 'first main phase', 1, 'Play a land or cast cards from your hand.', 'They can play a land and cast spells.'),
  step('beginCombat', 'beginning of combat', 2, 'Last chance to act before you choose attackers.', 'Last chance to act before they choose attackers.'),
  step('declareAttackers', 'declare attackers step', 2, 'You choose which creatures attack.', 'They choose which creatures attack.'),
  step('declareBlockers', 'declare blockers step', 2, 'They choose their blockers.', 'You choose your blockers.'),
  step('combatDamage', 'combat damage step', 2, 'Creatures deal their damage.'),
  step('endCombat', 'end of combat', 2, 'Combat is ending.'),
  step('main2', 'second main phase', 3, 'Anything you held back can still be cast.', 'They can cast more spells.'),
  step('end', 'end step', 4, '"At the beginning of the end step" abilities happen now.', 'Last chance to act before the next turn.'),
  step('cleanup', 'cleanup step', 4, 'You discard down to your hand limit.', 'They discard down to their hand limit.'),
];
/** How wide each phase is on the meter. Combat has the most steps. */
export const PHASE_WIDTHS: readonly number[] = [3, 3, 6, 3, 2];

const at = (key: string) => TURN_STEPS.findIndex((x) => x.key === key);

/** Where the turn is, as a place in TURN_STEPS; -1 outside of play. */
export function stepIndex(v: PlayerView): number {
  if (v.phase !== 'play') return -1;
  return at(v.pending?.purpose === 'cleanupDiscard' ? 'cleanup' : v.step);
}

/** The turn in words, in three parts: only the middle one, whose turn it is, may be shortened to fit. */
export function turnText(v: PlayerView, me: PlayerId, opponent: string): [string, string, string] {
  if (v.phase === 'setup') return ['Before the first turn', '', ''];
  if (v.phase === 'ended') return ['Game over', '', ''];
  return [`Turn ${v.turn}, `, v.activePlayer === me ? 'your' : `${opponent}'s`, ` ${TURN_STEPS[stepIndex(v)]?.name ?? v.step}`];
}

/** What the player has picked on the board but not confirmed yet, and what the board knows about it. */
export interface Picks {
  /** Being asked for a target: what to click. */
  aiming?: string;
  /** Choosing attackers, and how many so far. */
  attackers?: number;
  /** There is a planeswalker they could attack instead of the player. */
  otherTargets?: boolean;
  /** Choosing blockers: pairs so far, a creature waiting for its attacker, whether they are allowed, and whether some are required. */
  blocks?: { pairs: number; blocker: boolean; allowed: boolean; required: boolean };
  /** The player put away a choice that is still open. */
  choiceHidden?: boolean;
  /** Paying by hand for something they picked: its name, what it costs, whether other cards can pay the rest, and whether it can only be paid after untapping something, or not at all. */
  paying?: { name: string; cost: string; helped: boolean; stuck?: 'untap' | 'lost' };
  /** Mana was tapped for by hand and can still be spent. */
  manaReady?: boolean;
  canPlayLand?: boolean;
}

export interface Tip { /** Shown as mana symbols in front of the text. */ cost?: string; text: string; go: boolean }

/** An ability is named after what it does, so its card is named instead. */
const sourceName = (x: StackItemView, v: PlayerView) => (x.kind === 'ability' ? getDef(x.cardId, v.defs)?.name ?? x.name : x.name);

const mayAct = (v: PlayerView, me: PlayerId) => v.phase === 'play' && !v.pending && v.priority === me;

/** The line under the meter: what to do now, or what this step is for. */
/** A choice that also takes mana the player has not tapped for yet. */
const payFirst = (text: string, short: boolean): string => (short ? `${text}${/[.?!]$/.test(text) ? '' : '.'} Tap for the mana first.` : text);

export function tipFor(v: PlayerView, me: PlayerId, opponent: string, picks: Picks): Tip {
  if (v.phase === 'ended') return { text: '', go: false };
  if (v.pending) return v.pending.player === me ? { text: payFirst(picks.aiming ?? v.pending.prompt, !!v.pending.pays?.short), go: true } : { text: `${opponent} is choosing.`, go: false };
  if (v.phase === 'setup') return { text: 'Both players choose their opening hand.', go: false };
  if (picks.aiming) return { text: picks.aiming, go: true };
  if (picks.paying) {
    const { name, cost, helped, stuck } = picks.paying;
    return { cost, go: true, text: stuck ? `What is left cannot pay for ${name}.${stuck === 'untap' ? ' Click a tapped land to take it back.' : ''}` : helped ? `Tap for ${name}, or press the compass: other cards pay the rest.` : `Tap your lands to pay for ${name}.` };
  }
  const go = mayAct(v, me);
  if (picks.attackers) return { text: picks.otherTargets ? 'Click what they attack: a planeswalker or the life total.' : 'Click another creature to add it, or press the compass to attack.', go };
  if (picks.blocks && (picks.blocks.pairs || picks.blocks.blocker)) {
    const { blocker, allowed } = picks.blocks;
    return { text: blocker ? 'Now click the attacker it should block.' : allowed ? 'Click another creature to add a block, or press the compass.' : 'An attacker with menace needs two blockers, or none.', go };
  }
  const top = v.stack.at(-1);
  if (top) {
    return { text: go ? `Respond to ${sourceName(top, v)}, or press the compass to resolve it.` : `${sourceName(top, v)} is on the stack.`, go };
  }
  if (go && picks.manaReady) return { text: 'Mana ready: spend it before this step ends.', go };
  if (picks.attackers === 0) return { text: 'Click the creatures that should attack.', go };
  if (picks.blocks) return { text: picks.blocks.required ? 'A creature has to block. Click it, then its attacker.' : 'Click one of your creatures, then the attacker it should block.', go };
  const now = TURN_STEPS[stepIndex(v)];
  if (!now) return { text: '', go };
  if (v.combat && now.key === 'declareAttackers') return { text: 'Attackers are set. Last chance to act before blocks.', go };
  if (v.combat?.blocksDeclared && now.key === 'declareBlockers') return { text: 'Blockers are set. Last chance to act before damage.', go };
  if (v.activePlayer !== me) return { text: go ? `${now.theirs} You can respond.` : now.theirs, go };
  if (now.key === 'main1' && go && !picks.canPlayLand) return { text: 'Cast cards from your hand, or press the compass to move on.', go };
  return { text: now.mine, go };
}

export interface Compass {
  label: string;
  detail: string;
  /** What pressing it does; without it the compass cannot be pressed. */
  does?: 'pass' | 'attack' | 'block' | 'fillBlocks' | 'openChoice' | 'pay';
  /** Who the needle points at. */
  toward: 'me' | 'opponent' | 'nobody';
}

/** The compass points at whoever has to act. Pressing it does the usual next thing. */
export function compassFor(v: PlayerView, me: PlayerId, opponent: string, picks: Picks): Compass {
  if (v.phase === 'ended') return { label: 'Game over', detail: '', toward: 'nobody' };
  if (v.pending) {
    if (v.pending.player !== me) return { label: 'Waiting', detail: `${opponent} is choosing`, toward: 'opponent' };
    if (picks.choiceHidden && picks.aiming) return { label: 'Pick a target', detail: 'Or open the list', does: 'openChoice', toward: 'me' };
    return picks.choiceHidden ? { label: 'Your choice', detail: v.pending.pays && v.pending.kind === 'yesNo' ? 'Pay or not' : 'Open it again', does: 'openChoice', toward: 'me' } : { label: 'Your choice', detail: '', toward: 'me' };
  }
  if (v.phase === 'setup') return { label: 'Setup', detail: '', toward: 'nobody' };
  if (!mayAct(v, me)) return v.priority ? { label: 'Waiting', detail: `${opponent} has priority`, toward: 'opponent' } : { label: 'Waiting', detail: '', toward: 'nobody' };
  if (picks.aiming) return { label: 'Pick a target', detail: 'On the board', toward: 'me' };
  if (picks.paying) return picks.paying.helped ? { label: 'Pay now', detail: 'Cards pay the rest', does: 'pay', toward: 'me' } : { label: 'Pay', detail: 'Tap your lands', toward: 'me' };
  if (picks.attackers) return { label: `Attack with ${picks.attackers}`, detail: 'Confirm your attackers', does: 'attack', toward: 'me' };
  if (picks.blocks?.pairs) return { label: `Block with ${picks.blocks.pairs}`, detail: picks.blocks.allowed ? 'Confirm your blocks' : 'Not allowed yet', ...(picks.blocks.allowed ? { does: 'block' as const } : {}), toward: 'me' };
  const top = v.stack.at(-1);
  if (top) return { label: 'Resolve', detail: sourceName(top, v), does: 'pass', toward: 'me' };
  if (picks.attackers === 0) return { label: 'No attack', detail: 'Skip combat', does: 'pass', toward: 'me' };
  if (picks.blocks) return picks.blocks.required ? { label: 'Must block', detail: 'Fill in required blocks', does: 'fillBlocks', toward: 'me' } : { label: 'No blocks', detail: 'Take the damage', does: 'pass', toward: 'me' };
  if (v.activePlayer === me && v.step === 'main1') return { label: 'To combat', detail: 'End this phase', does: 'pass', toward: 'me' };
  if (v.activePlayer === me && v.step === 'main2') return { label: 'End turn', detail: 'End this phase', does: 'pass', toward: 'me' };
  const next = TURN_STEPS[stepIndex(v) + 1];
  const whose = next?.phase === 2 ? 'the' : v.activePlayer === me ? 'your' : 'their';
  return { label: 'Pass', detail: !next || next.key === 'cleanup' ? 'To the next turn' : `To ${whose} ${next.name}`, does: 'pass', toward: 'me' };
}
