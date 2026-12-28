import { describe, expect, it } from 'vitest';
import type { Action } from '@magic-tcg/engine';
import type { ServerMessage } from '@magic-tcg/protocol';
import { LocalGameSession } from '../src/localGame.js';
import { heldAction, holdFor, toPayOf, type Held } from '../src/paying.js';
import { STARTER_DECKS } from '@magic-tcg/cards';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn: () => boolean, timeoutMs = 10_000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}; recent: ${JSON.stringify(lastFew).slice(0, 900)}`);
    await sleep(10);
  }
}
let lastFew: ServerMessage[] = [];

function makeSession(difficulty: 'easy' | 'normal' | 'hard' = 'normal') {
  const messages: ServerMessage[] = [];
  const session = new LocalGameSession(difficulty, {
    deliver: (m) => { messages.push(m); lastFew = messages.slice(-6); },
    seed: () => 1234567,
    botStepMs: 2,
  });
  return { messages, session };
}

function startGame(session: LocalGameSession, messages: ServerMessage[]) {
  session.open('Tester');
  session.send({ type: 'selectDeck', deck: { kind: 'starter', deckId: 'ember-legion' } });
  session.send({ type: 'ready', ready: true });
  return waitUntil(() => messages.some((m) => m.type === 'gameStarted') && messages.some((m) => m.type === 'gameView'), 5000, 'game start');
}

function choiceAction(gv: Extract<ServerMessage, { type: 'gameView' }>, yes = false): Action {
  const ch = gv.pendingChoice!;
  if (ch.kind === 'cards') {
    const cands = ch.candidates ?? [];
    const n = Math.min(cands.length, ch.min ?? 0);
    return { type: 'resolveChoice', choiceId: ch.id, selected: cands.slice(0, n).map((c) => c.instanceId) };
  }
  if (ch.kind === 'yesNo') return { type: 'resolveChoice', choiceId: ch.id, yes };
  return { type: 'resolveChoice', choiceId: ch.id, option: 0 };
}

describe('offline local game session', () => {
  it('starts an offline room, redacts hidden cards, plays a complete game against the bot and supports rematches', async () => {
    const { messages, session } = makeSession('normal');
    await startGame(session, messages);
    const room = messages.filter((m) => m.type === 'roomState').pop()!;
    expect(room.type === 'roomState' && room.room.code).toBe('LOCAL');
    expect(room.type === 'roomState' && room.room.computerSeat).toBe('p2');
    expect(room.type === 'roomState' && room.room.players.find((p) => p.seat === 'p2')?.name).toBe('Arcane AI');
    const started = messages.find((m) => m.type === 'gameStarted');
    expect(started?.type === 'gameStarted' && started.you).toBe('p1');
    let latestView = messages.filter((m) => m.type === 'gameView').pop()!;
    expect(latestView.type).toBe('gameView');
    if (latestView.type !== 'gameView') throw new Error('unreachable');
    expect(latestView.view.players.p2.hand).toBeUndefined();
    expect(latestView.view.players.p2.handCount).toBe(7);
    expect(latestView.view.players.p1.hand).toHaveLength(7);

    // Drive the human seat from only what the client receives: keep the first hand, play a land when possible, then pass.
    let lastActedSeq = -1;
    let kept = false;
    let guard = 0;
    while (!messages.some((m) => m.type === 'gameEnded') && guard++ < 1500) {
      const gv = messages.filter((m) => m.type === 'gameView').pop();
      if (gv && gv.type === 'gameView' && gv.seq !== lastActedSeq) {
        if (gv.view.phase === 'setup') {
          if (gv.pendingChoice) {
            if (gv.pendingChoice.player === 'p1') {
              lastActedSeq = gv.seq;
              const a = choiceAction(gv);
              session.send({ type: 'resolveChoice', choiceId: a.choiceId, ...(a.selected ? { selected: a.selected } : {}), ...(a.yes !== undefined ? { yes: a.yes } : {}) });
            }
          } else if (!kept && gv.legalActions.some((a) => a.type === 'keepHand')) {
            kept = true;
            lastActedSeq = gv.seq;
            session.send({ type: 'gameAction', action: { type: 'keepHand' } });
          }
        } else if (gv.view.phase === 'play') {
          if (gv.pendingChoice) {
            if (gv.pendingChoice.player === 'p1') {
              lastActedSeq = gv.seq;
              const a = choiceAction(gv);
              session.send({ type: 'resolveChoice', choiceId: a.choiceId, ...(a.selected ? { selected: a.selected } : {}), ...(a.yes !== undefined ? { yes: a.yes } : {}) });
            }
          } else if (gv.view.priority === 'p1') {
            lastActedSeq = gv.seq;
            const land = gv.legalActions.find((a): a is Extract<Action, { type: 'playLand' }> => a.type === 'playLand');
            if (land) session.send({ type: 'gameAction', action: land });
            else session.send({ type: 'gameAction', action: { type: 'pass' } });
          }
        }
      }
      await sleep(4);
    }
    expect(guard).toBeLessThan(1500);
    const ended = messages.find((m) => m.type === 'gameEnded');
    expect(ended).toBeTruthy();
    if (ended?.type !== 'gameEnded') throw new Error('unreachable');
    expect(ended.reason).toMatch(/^(life|deckOut)$/);
    expect(ended.matchId).toMatch(/^LOCAL-/);
    expect(ended.youWon).toBe(ended.winner === 'p1');
    await waitUntil(() => messages.filter((m) => m.type === 'roomState').pop()?.room.status === 'finished', 3000, 'finished room state');

    // Rematch starts a fresh game.
    const startsBefore = messages.filter((m) => m.type === 'gameStarted').length;
    session.send({ type: 'rematch' });
    await waitUntil(() => messages.filter((m) => m.type === 'gameStarted').length > startsBefore, 4000, 'rematch gameStarted');
    const latest = messages.filter((m) => m.type === 'gameView').pop();
    expect(latest && latest.type === 'gameView' && ['setup', 'play'].includes(latest.view.phase)).toBe(true);

    // Leaving mid-game forfeits and returns to the home screen.
    if (latest && latest.type === 'gameView' && latest.view.phase === 'setup') {
      session.send({ type: 'gameAction', action: { type: 'keepHand' } });
      await sleep(60);
    }
    const endsBefore = messages.filter((m) => m.type === 'gameEnded').length;
    session.send({ type: 'leaveRoom' });
    expect(messages.some((m) => m.type === 'leftRoom')).toBe(true);
    expect(messages.filter((m) => m.type === 'gameEnded').length).toBeGreaterThan(endsBefore);
    session.dispose();
  });

  it('never taps a land for a player who pays by hand', async () => {
    const { messages, session } = makeSession('easy');
    await startGame(session, messages);
    const send = (action: Action) => session.send({ type: 'gameAction', action });
    let acted = -1, cast = 0, taps = 0, held: Held | null = null;
    const tapped = new Set<string>();
    for (let guard = 0; guard < 1500 && cast < 5 && !messages.some((m) => m.type === 'gameEnded'); guard++, await sleep(4)) {
      const gv = messages.filter((m) => m.type === 'gameView').pop();
      if (gv?.type !== 'gameView' || gv.seq === acted) continue;
      const { view: v, legalActions: legal, pendingChoice } = gv;
      const mine = v.players.p1;
      if (!mine.paysByHand) { acted = gv.seq; send({ type: 'autoPay', on: false }); continue; }
      for (const p of mine.battlefield) if (p.tapped && !p.attacking && v.activePlayer === 'p1' && v.step === 'main1') expect(tapped).toContain(p.id);
      if (pendingChoice) { if (pendingChoice.player === 'p1') { acted = gv.seq; send(choiceAction(gv)); } continue; }
      if (v.phase === 'setup') { if (legal.some((a) => a.type === 'keepHand')) { acted = gv.seq; send({ type: 'keepHand' }); } continue; }
      if (v.priority !== 'p1') continue;
      acted = gv.seq;
      if (v.step === 'untap' || v.step === 'upkeep') tapped.clear();
      const waiting: Action | undefined = held ? heldAction(legal, held) : undefined;
      if (waiting && !toPayOf(waiting)) { held = null; cast++; send(waiting); continue; }
      const spell = v.step === 'main1' && !v.stack.length ? legal.find((a) => a.type === 'castSpell') : undefined;
      if (!waiting && spell?.type === 'castSpell') held = holdFor(spell, toPayOf(spell)?.cost ?? '', '');
      const land = legal.find((a) => a.type === 'playLand');
      const tap = held ? legal.find((a) => a.type === 'tapForMana') : undefined;
      if (land) send(land);
      else if (tap?.type === 'tapForMana') { taps++; tapped.add(tap.permanent); send(tap); }
      else if (held && spell && !toPayOf(spell)) { held = null; cast++; send(spell); }
      else { held = null; send({ type: 'pass' }); }
    }
    expect(cast).toBe(5);
    expect(taps).toBeGreaterThanOrEqual(5);
    expect(messages.filter((m) => m.type === 'error')).toEqual([]);
    session.dispose();
  });

  it('rejects invalid deck selections and unknown starter decks locally', async () => {
    const { messages, session } = makeSession('easy');
    session.open('Tester');
    session.send({ type: 'selectDeck', deck: { kind: 'custom', cards: STARTER_DECKS[0]!.cards.slice(0, 10) } });
    await sleep(10);
    const err = messages.find((m) => m.type === 'error');
    expect(err?.type === 'error' && err.code).toBe('invalidDeck');
    session.send({ type: 'selectDeck', deck: { kind: 'starter', deckId: 'not-a-deck' } });
    await sleep(10);
    const errors = messages.filter((m) => m.type === 'error');
    expect(errors.length).toBeGreaterThanOrEqual(2);
    session.dispose();
  });
});
