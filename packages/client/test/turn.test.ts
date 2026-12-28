// The band between the players: the meter, the tip and what the compass does.
import { describe, expect, it } from 'vitest';
import type { PlayerView, Step } from '@magic-tcg/engine';
import { STEP_LABELS } from '../src/cards.js';
import { PHASE_WIDTHS, TURN_STEPS, compassFor, stepIndex, tipFor, turnText, type Picks } from '../src/turn.js';

const view = (more: Record<string, unknown> = {}) => ({ phase: 'play', turn: 4, activePlayer: 'p1', priority: 'p1', step: 'main1' as Step, stack: [], pending: null, combat: null, ...more }) as unknown as PlayerView;
const compass = (more: Record<string, unknown> = {}, picks: Picks = {}) => compassFor(view(more), 'p1', 'Ann', picks);
const tip = (more: Record<string, unknown> = {}, picks: Picks = {}) => tipFor(view(more), 'p1', 'Ann', picks);
const bolt = { id: 's', kind: 'spell', instanceId: 'c', cardId: 'x', controller: 'p2', name: 'Shock', targets: [] };

describe('the meter', () => {
  it('has a place for every step of the game, in order', () => {
    const places = Object.keys(STEP_LABELS).map((step) => stepIndex(view({ step })));
    expect(places.every((x) => x > 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });
  it('gives every phase a width and keeps its steps together', () => {
    const phases = TURN_STEPS.map((x) => x.phase);
    expect(phases).toEqual([...phases].sort((a, b) => a - b));
    expect(new Set(phases).size).toBe(PHASE_WIDTHS.length);
  });
  it('shows the discard at the end of a turn as the cleanup step', () => {
    expect(TURN_STEPS[stepIndex(view({ step: 'end', pending: { player: 'p1', purpose: 'cleanupDiscard', prompt: '' } }))]!.key).toBe('cleanup');
    expect(stepIndex(view({ phase: 'setup' }))).toBe(-1);
  });
  it('says whose turn it is', () => {
    expect(turnText(view(), 'p1', 'Ann').join('')).toBe('Turn 4, your first main phase');
    expect(turnText(view({ activePlayer: 'p2', step: 'draw' }), 'p1', 'Ann').join('')).toBe("Turn 4, Ann's draw step");
  });
});

describe('the compass', () => {
  it('points at whoever has to act, and can only be pressed by them', () => {
    expect(compass()).toMatchObject({ label: 'To combat', does: 'pass', toward: 'me' });
    expect(compass({ priority: 'p2' })).toEqual({ label: 'Waiting', detail: 'Ann has priority', toward: 'opponent' });
    expect(compass({ priority: null, pending: { player: 'p2', purpose: 'scry', prompt: '' } })).toEqual({ label: 'Waiting', detail: 'Ann is choosing', toward: 'opponent' });
  });
  it('names the step that comes next', () => {
    expect(compass({ step: 'upkeep' }).detail).toBe('To your draw step');
    expect(compass({ step: 'main1', activePlayer: 'p2' })).toMatchObject({ label: 'Pass', detail: 'To the beginning of combat' });
    expect(compass({ step: 'end', activePlayer: 'p2' }).detail).toBe('To the next turn');
    expect(compass({ step: 'main2' }).label).toBe('End turn');
  });
  it('lets the top of the stack resolve', () => {
    expect(compass({ stack: [bolt] })).toMatchObject({ label: 'Resolve', detail: 'Shock', does: 'pass' });
  });
  it('confirms attackers, or skips combat', () => {
    expect(compass({ step: 'declareAttackers' }, { attackers: 0 })).toMatchObject({ label: 'No attack', does: 'pass' });
    expect(compass({ step: 'declareAttackers' }, { attackers: 2 })).toMatchObject({ label: 'Attack with 2', does: 'attack' });
    // A spell still on the stack resolves first, unless attackers were picked.
    expect(compass({ step: 'declareAttackers', stack: [bolt] }, { attackers: 0 }).label).toBe('Resolve');
    expect(compass({ step: 'declareAttackers', stack: [bolt] }, { attackers: 1 }).does).toBe('attack');
  });
  it('confirms blocks, but not ones that are not allowed', () => {
    const at = { step: 'declareBlockers', activePlayer: 'p2' };
    const blocks = { pairs: 0, blocker: false, allowed: true, required: false };
    expect(compass(at, { blocks })).toMatchObject({ label: 'No blocks', does: 'pass' });
    expect(compass(at, { blocks: { ...blocks, pairs: 1 } })).toMatchObject({ label: 'Block with 1', does: 'block' });
    expect(compass(at, { blocks: { ...blocks, pairs: 1, allowed: false } }).does).toBeUndefined();
    expect(compass(at, { blocks: { ...blocks, required: true } }).does).toBe('fillBlocks');
  });
  it('opens a choice that was put away, and waits while a target is picked', () => {
    const pending = { player: 'p1', purpose: 'scry', prompt: 'Scry 1' };
    expect(compass({ priority: null, pending }, { choiceHidden: true }).does).toBe('openChoice');
    expect(compass({ priority: null, pending }).does).toBeUndefined();
    expect(compass({}, { aiming: 'Shock: click a target.' }).does).toBeUndefined();
    // A target that the game asks for can also be picked from its list.
    expect(compass({ priority: null, pending }, { choiceHidden: true, aiming: 'Exile target creature' })).toMatchObject({ label: 'Pick a target', does: 'openChoice' });
    expect(compass({ priority: null, pending }, { aiming: 'Exile target creature' })).toMatchObject({ label: 'Your choice' });
  });
});

describe('the tip', () => {
  it('explains the step, and says what to do when the player has to act', () => {
    expect(tip({ priority: 'p2', activePlayer: 'p2', step: 'draw' })).toEqual({ text: 'They draw a card.', go: false });
    expect(tip({ activePlayer: 'p2', step: 'end' })).toEqual({ text: 'Last chance to act before the next turn. You can respond.', go: true });
    expect(tip({}, { canPlayLand: true }).text).toContain('Play a land');
    expect(tip().text).not.toContain('land');
    expect(tip({ stack: [bolt] }).text).toBe('Respond to Shock, or press the compass to resolve it.');
    expect(tip({ stack: [{ ...bolt, kind: 'ability', name: 'Remove a time counter' }], defs: { x: { name: 'Rift Bolt' } } }).text).toContain('Respond to Rift Bolt,');
    expect(tip({}, { manaReady: true }).text).toContain('Mana ready');
  });
  it('moves on once attackers and blockers are set', () => {
    const combat = { attackers: ['a'], blocks: {}, blocksDeclared: false, damageDone: false };
    expect(tip({ step: 'declareAttackers', combat }).text).toContain('Attackers are set');
    expect(tip({ step: 'declareBlockers', combat: { ...combat, blocksDeclared: true } }).text).toContain('Blockers are set');
  });
  it('mentions planeswalkers only when there is one to attack', () => {
    expect(tip({ step: 'declareAttackers' }, { attackers: 1 }).text).toContain('Click another creature');
    expect(tip({ step: 'declareAttackers' }, { attackers: 1, otherTargets: true }).text).toContain('planeswalker');
  });
  it('guides a player who pays by hand', () => {
    const paying = { name: 'Murder', cost: '{1}{B}{B}', helped: false };
    expect(tip({}, { paying })).toEqual({ cost: '{1}{B}{B}', text: 'Tap your lands to pay for Murder.', go: true });
    expect(compass({}, { paying })).toEqual({ label: 'Pay', detail: 'Tap your lands', toward: 'me' });
    expect(tip({}, { paying: { ...paying, helped: true } }).text).toContain('other cards pay the rest');
    expect(compass({}, { paying: { ...paying, helped: true } })).toMatchObject({ label: 'Pay now', does: 'pay' });
    expect(tip({}, { paying: { ...paying, stuck: 'untap' } }).text).toBe('What is left cannot pay for Murder. Click a tapped land to take it back.');
    expect(tip({}, { paying: { ...paying, stuck: 'lost' } }).text).toBe('What is left cannot pay for Murder.');
  });
  it('asks for the mana before a payment is agreed to', () => {
    const pending = { player: 'p1', kind: 'yesNo', purpose: 'may', prompt: 'Pay {2}?', pays: { cost: '{2}', short: true } };
    expect(tip({ pending }).text).toBe('Pay {2}? Tap for the mana first.');
    expect(tip({ pending: { ...pending, pays: { cost: '{2}' } } }).text).toBe('Pay {2}?');
    expect(tip({ pending }, { aiming: 'Fiery Temper: choose a target' }).text).toBe('Fiery Temper: choose a target. Tap for the mana first.');
    expect(compass({ pending }, { choiceHidden: true })).toMatchObject({ label: 'Your choice', detail: 'Pay or not', does: 'openChoice' });
  });
  it('explains why a block cannot be confirmed yet', () => {
    expect(tip({ step: 'declareBlockers', activePlayer: 'p2' }, { blocks: { pairs: 1, blocker: false, allowed: false, required: false } }).text).toContain('menace');
  });
});
