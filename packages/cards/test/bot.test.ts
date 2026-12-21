import { describe, expect, it } from 'vitest';
import { applyAction, createGame, type GameState, type PlayerId } from '@magic-tcg/engine';
import { ALL_CARDS, STARTER_DECKS, chooseBotAction, type BotDifficulty } from '../src/index.js';

function actorOf(g: GameState): PlayerId | null {
  if (g.phase === 'ended') return null;
  if (g.pending) return g.pending.player;
  if (g.phase === 'setup') return !g.mulligan.p1.kept ? 'p1' : !g.mulligan.p2.kept ? 'p2' : null;
  return g.priority;
}

interface SimResult {
  winner: PlayerId | null;
  reason: string | null;
  turns: number;
  actions: number;
  log: string[];
}

function simulate(d1: typeof STARTER_DECKS[number], d2: typeof STARTER_DECKS[number], difficulty: BotDifficulty, seed: number): SimResult {
  const created = createGame({ cards: ALL_CARDS }, { p1: d1.cards, p2: d2.cards }, seed);
  let state = created.state;
  let actions = 0;
  const log: string[] = [];
  while (state.phase !== 'ended' && actions < 15000) {
    const actor = actorOf(state);
    expect(actor, `actor missing on turn ${state.turn} step ${state.step}`).not.toBeNull();
    const action = chooseBotAction(state, actor!, difficulty);
    expect(action, `bot returned null for ${actor} in ${state.phase}/${state.step} (pending=${state.pending?.purpose ?? 'none'})`).not.toBeNull();
    const res = applyAction(state, actor!, action!);
    if (!res.ok) {
      throw new Error(`Illegal bot action for ${actor} (${difficulty}) at turn ${state.turn}/${state.step}: ${JSON.stringify(action)} -> ${res.error}\nRecent: ${log.slice(-8).join(' | ')}`);
    }
    log.push(`${actor}:${action!.type}${'card' in action! ? `(${action!.card})` : ''}`);
    state = res.state;
    actions++;
  }
  return { winner: state.winner, reason: state.endReason, turns: state.turn, actions, log };
}

describe('computer opponent self-play', () => {
  for (const difficulty of ['easy', 'normal', 'hard'] as BotDifficulty[]) {
    it(`plays complete, legal games on ${difficulty}`, () => {
      const matchups: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 0]];
      for (let i = 0; i < matchups.length; i++) {
        const [a, b] = matchups[i]!;
        const d1 = STARTER_DECKS[a]!;
        const d2 = STARTER_DECKS[b]!;
        const result = simulate(d1, d2, difficulty, 4000 + i * 1013 + difficulty.length * 7);
        expect(result.winner, `${d1.name} vs ${d2.name} on ${difficulty}`).toMatch(/^p[12]$/);
        expect(result.reason, `${d1.name} vs ${d2.name} on ${difficulty}`).toMatch(/^(life|deckOut|concede|turnLimit)$/);
        expect(result.turns, `${d1.name} vs ${d2.name} on ${difficulty}`).toBeLessThanOrEqual(80);
        expect(result.actions).toBeLessThan(15000);
      }
    });
  }

  it('mulligans sensible hands during setup and never returns null while a choice is pending', () => {
    // A hand with zero lands should be mulliganed by normal/hard; the simulation covers pending answers.
    let created = createGame({ cards: ALL_CARDS }, { p1: STARTER_DECKS[0]!.cards, p2: STARTER_DECKS[1]!.cards }, 31337);
    let s = created.state;
    // Both players may answer their opening hand in any order; the actor always gets a legal decision.
    expect(chooseBotAction(s, 'p1', 'normal')).not.toBeNull();
    // Drive setup until both have decided; every decision must be legal and non-null for the actor.
    let guard = 0;
    while (s.phase === 'setup' && guard++ < 18) {
      const actor = actorOf(s)!;
      const action = chooseBotAction(s, actor, 'normal');
      expect(action).not.toBeNull();
      const r = applyAction(s, actor, action!);
      expect(r.ok, r.ok ? '' : r.error).toBe(true);
      if (r.ok) s = r.state;
    }
    expect(guard).toBeLessThan(18); // setup finished (no infinite mulligan loop)
  });
});
