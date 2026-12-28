import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMagicServer, type MagicServer } from '../src/server.js';
import { silentLogger } from '../src/util.js';
import { STARTER_DECKS } from '@magic-tcg/cards';
import { TestClient } from './client.js';
import { freshGame, handCard } from '../../engine/test/scenario.js';

let server: MagicServer;
let port = 0;

beforeAll(async () => {
  server = await createMagicServer({ port: 0, host: '127.0.0.1', staticDir: null, logger: silentLogger, botStepMs: 4, graceMs: 60_000 });
  port = server.port;
});

afterAll(async () => {
  await server.close();
});

async function readyUp(c1: TestClient, c2: TestClient, d1: string, d2: string) {
  c1.send({ type: 'selectDeck', deck: { kind: 'starter', deckId: d1 } });
  await c1.waitFor('roomState', (r) => r.room.players.find((p) => p.seat === 'p1')?.deck === d1);
  c2.send({ type: 'selectDeck', deck: { kind: 'starter', deckId: d2 } });
  await c2.waitFor('roomState', (r) => r.room.players.find((p) => p.seat === 'p2')?.deck === d2);
  c1.clear(); c2.clear();
  c1.send({ type: 'ready', ready: true });
  c2.send({ type: 'ready', ready: true });
}

describe('HTTP server', () => {
  it('answers /healthz and serves the API-only message when no client build is configured', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toMatch(/client has not been built/);
  });
});

describe('WebSocket rooms and gameplay', () => {
  it('any option of a long list can be chosen, such as the last creature type', async () => {
    const c1 = await TestClient.hello(port);
    const c2 = await TestClient.hello(port);
    c1.send({ type: 'createRoom', name: 'Ada' });
    const { room } = await c1.waitFor('roomState', () => true);
    c2.send({ type: 'joinRoom', code: room.code, name: 'Bob' });
    await c2.waitFor('roomState', () => true);
    await readyUp(c1, c2, STARTER_DECKS[0]!.id, STARTER_DECKS[1]!.id);
    await c1.waitFor('gameView', () => true);
    const game = freshGame({ p1Hand: ['Adaptive Automaton'], p1Board: ['Forest', 'Forest', 'Forest'] });
    server.hub.rooms.get(room.code)!.game = game;
    c1.clear();
    c1.send({ type: 'gameAction', action: { type: 'castSpell', card: handCard(game, 'p1', 'Adaptive Automaton') } });
    const { pendingChoice } = await c1.waitFor('gameView', (m) => !!m.pendingChoice?.options);
    const options = pendingChoice!.options!;
    expect(options.length).toBeGreaterThan(300);
    c1.clear();
    c1.send({ type: 'resolveChoice', choiceId: pendingChoice!.id, option: options.length - 1 });
    const { view } = await c1.waitFor('gameView', (m) => !m.pendingChoice);
    expect(view.players.p1.battlefield.find((x) => x.chosen)?.chosen).toEqual([options.at(-1)]);
    await c1.close();
    await c2.close();
  });

  it('rejects unknown paths and bad handshakes cleanly', async () => {
    const c = await TestClient.connect(port);
    c.sendRaw('this is not json');
    const err = await c.next('error');
    expect(err.code).toBe('badMessage');
    c.send({ type: 'createRoom', name: 'NoHello' });
    const err2 = await c.next('error');
    expect(err2.code).toBe('badMessage');
    c.send({ type: 'hello', protocolVersion: 999 });
    const err3 = await c.next('error');
    expect(err3.code).toBe('versionMismatch');
    await c.close();
  });

  it('runs a full two-player lobby, redacts views, enforces priority and relays chat', async () => {
    const c1 = await TestClient.hello(port);
    const c2 = await TestClient.hello(port);
    expect(c1.token).toBeTruthy();
    expect(c1.token).not.toBe(c2.token);

    c1.send({ type: 'createRoom', name: 'Alice' });
    const room1 = await c1.next('roomState');
    expect(room1.room.players).toHaveLength(1);
    expect(room1.room.you).toBe('p1');
    const code = room1.room.code;
    expect(code).toMatch(/^[A-Z2-9]{5}$/);

    c2.send({ type: 'joinRoom', code, name: 'Bob' });
    const rs2 = await c2.next('roomState');
    expect(rs2.room.you).toBe('p2');
    expect(rs2.room.players.map((p) => `${p.seat}:${p.name}`)).toEqual(['p1:Alice', 'p2:Bob']);
    const rs1 = await c1.waitFor('roomState', (r) => r.room.players.length === 2);
    expect(rs1.room.you).toBe('p1');

    // Third player is rejected because the room is full.
    const c3 = await TestClient.hello(port);
    c3.send({ type: 'joinRoom', code, name: 'Eve' });
    expect((await c3.next('error')).code).toBe('roomFull');
    await c3.close();

    // Invalid decks are rejected; valid starter decks are accepted.
    c1.send({ type: 'selectDeck', deck: { kind: 'custom', cards: Array(59).fill(STARTER_DECKS[0]!.cards[0]) } });
    expect((await c1.next('error')).code).toBe('invalidDeck');
    await readyUp(c1, c2, 'ember-legion', 'azure-tempest');

    const started1 = await c1.next('gameStarted');
    const started2 = await c2.next('gameStarted');
    expect(started1.opponentName).toBe('Bob');
    expect(started2.opponentName).toBe('Alice');
    expect(started1.firstPlayer).toBe(started2.firstPlayer);

    const gv1 = await c1.next('gameView');
    const gv2 = await c2.next('gameView');
    expect(gv1.view.players.p1.hand).toHaveLength(7);
    expect(gv1.view.players.p2.hand).toBeUndefined();
    expect(gv1.view.players.p2.handCount).toBe(7);
    expect(gv2.view.players.p2.hand).toHaveLength(7);
    expect(gv2.view.players.p1.hand).toBeUndefined();
    expect(gv1.legalActions.map((a) => a.type)).toEqual(expect.arrayContaining(['keepHand', 'mulligan']));
    // The raw server messages must never leak hidden hands, RNG or choice continuations.
    const raw1 = JSON.stringify(gv1);
    expect(raw1).not.toContain('"rng"');
    expect(raw1).not.toContain('resume');

    // Both players keep their opening hands (no mulligans) -> game starts.
    c1.send({ type: 'gameAction', action: { type: 'keepHand' } });
    c2.send({ type: 'gameAction', action: { type: 'keepHand' } });
    const play1 = await c1.waitFor('gameView', (g) => g.view.phase === 'play');
    const play2 = await c2.waitFor('gameView', (g) => g.view.phase === 'play');
    expect(play1.view.activePlayer).toBe(started1.firstPlayer);
    expect(play1.view.turn).toBe(1);
    expect(play1.view.step).toBe('main1');
    const first = started1.firstPlayer;

    // Chat is broadcast to both seats with the sender's name.
    c1.send({ type: 'chat', text: 'Good luck, have fun!' });
    const chat1 = await c1.waitFor('chat', (m) => m.line.from === 'p1' && m.line.text === 'Good luck, have fun!');
    const chat2 = await c2.waitFor('chat', (m) => m.line.from === 'p1' && m.line.text === 'Good luck, have fun!');
    expect(chat1.line.name).toBe('Alice');
    expect(chat2.line.name).toBe('Alice');

    // The non-active seat cannot pass priority.
    const nonActive = first === 'p1' ? c2 : c1;
    const activeClient = first === 'p1' ? c1 : c2;
    const seqBefore = Math.max(...[c1, c2].map((c) => c.latest('gameView')?.seq ?? 0));
    nonActive.send({ type: 'gameAction', action: { type: 'pass' } });
    const illegal = await nonActive.next('error');
    expect(illegal.code).toBe('illegalAction');
    expect(illegal.reason).toMatch(/priority/i);
    // The active player passes their first main phase; with no creatures the game skips to main2.
    activeClient.send({ type: 'gameAction', action: { type: 'pass' } });
    const afterPass = await activeClient.waitFor('gameView', (g) => g.seq > seqBefore);
    expect(afterPass.view.step).toBe('main2');
    expect(afterPass.view.priority).toBe(first);
    // Passing main2 ends the turn; the opponent draws on turn 2.
    const seq2 = afterPass.seq;
    activeClient.send({ type: 'gameAction', action: { type: 'pass' } });
    const nextTurn = await activeClient.waitFor('gameView', (g) => g.seq > seq2);
    expect(nextTurn.view.turn).toBe(2);
    expect(nextTurn.view.activePlayer).not.toBe(first);
    expect(nextTurn.view.priority).toBe(nextTurn.view.activePlayer);
    // Both players now have 8 cards or 7 depending on turn order, but hands stay hidden from the opponent.
    expect(nextTurn.view.players[nextTurn.view.viewer!].hand?.length).toBeGreaterThanOrEqual(7);
    const oppSeat = nextTurn.view.viewer === 'p1' ? 'p2' : 'p1';
    expect(nextTurn.view.players[oppSeat].hand).toBeUndefined();
    expect(nextTurn.view.players[oppSeat].handCount).toBeGreaterThanOrEqual(7);

    // Invalid action types are rejected by the structural validator.
    activeClient.sendRaw(JSON.stringify({ type: 'gameAction', action: { type: 'hackTheGame' } }));
    expect((await activeClient.next('error')).code).toBe('badMessage');

    // A seat can concede; both players learn the winner and a stable match id.
    c1.send({ type: 'concede' });
    const end1 = await c1.waitFor('gameEnded');
    const end2 = await c2.waitFor('gameEnded');
    expect(end1.winner).toBe('p2');
    expect(end2.winner).toBe('p2');
    expect(end1.youWon).toBe(false);
    expect(end2.youWon).toBe(true);
    expect(end1.matchId).toBe(end2.matchId);
    expect(end1.reason).toBe('concede');
    const finished = await c1.waitFor('roomState', (r) => r.room.status === 'finished');
    expect(finished.room.wins).toEqual({ p1: 0, p2: 1 });
    await c1.close();
    await c2.close();
  });

  it('reconnects a dropped player to their seat and reports disconnects to the opponent', async () => {
    const c1 = await TestClient.hello(port);
    const c2 = await TestClient.hello(port);
    c1.send({ type: 'createRoom', name: 'Stay' });
    const room = await c1.next('roomState');
    c2.send({ type: 'joinRoom', code: room.room.code, name: 'Drop' });
    await c2.next('roomState');
    await c1.waitFor('roomState', (r) => r.room.players.length === 2);
    const token = c2.token!;
    await c2.close();
    const away = await c1.waitFor('roomState', (r) => r.room.players.find((p) => p.seat === 'p2')?.connected === false);
    expect(away.room.players.find((p) => p.seat === 'p2')?.connected).toBe(false);
    const c2b = await TestClient.connect(port);
    c2b.send({ type: 'reconnect', sessionToken: token });
    const welcome = await c2b.next('welcome');
    expect(welcome.name).toBe('Drop');
    const back = await c1.waitFor('roomState', (r) => r.room.players.find((p) => p.seat === 'p2')?.connected === true);
    expect(back.room.players.find((p) => p.seat === 'p2')?.connected).toBe(true);
    const rs = await c2b.waitFor('roomState');
    expect(rs.room.you).toBe('p2');
    await c1.close();
    await c2b.close();
  });

  it('runs a single-player room against the computer, awards the win, and supports rematches', async () => {
    const c = await TestClient.hello(port);
    c.send({ type: 'createRoom', name: 'Solo', vsComputer: true, difficulty: 'easy' });
    const room = await c.waitFor('roomState', (r) => r.room.computerSeat === 'p2');
    expect(room.room.computerSeat).toBe('p2');
    expect(room.room.computerDifficulty).toBe('easy');
    const bot = room.room.players.find((p) => p.seat === 'p2')!;
    expect(bot.name).toBe('Arcane AI');
    expect(bot.ready).toBe(true);
    expect(bot.deckValid).toBe(true);

    c.send({ type: 'selectDeck', deck: { kind: 'starter', deckId: 'verdant-tide' } });
    await c.waitFor('roomState', (r) => r.room.players.find((p) => p.seat === 'p1')?.deckValid === true);
    c.send({ type: 'ready', ready: true });
    const started = await c.next('gameStarted');
    expect(started.opponentName).toBe('Arcane AI');
    // The human keeps their opening hand; the computer handles its own setup automatically.
    const firstView = await c.waitFor('gameView');
    c.send({ type: 'gameAction', action: { type: 'keepHand' } });
    // Wait until the game is in progress (the bot may take a moment to keep/mulligan with tiny delays).
    const inPlay = await c.waitFor('gameView', (g) => g.view.phase === 'play', 12_000);
    expect(['p1', 'p2']).toContain(inPlay.view.activePlayer);
    // Verify the human never sees the computer's hand or library order.
    expect(inPlay.view.players.p2.hand).toBeUndefined();
    expect(inPlay.view.players.p1.hand?.length ?? 0).toBeGreaterThanOrEqual(7); // kept 7 (plus a draw if the human went second)
    void firstView;
    // Concede to finish immediately; the computer wins and the room moves to 'finished'.
    c.send({ type: 'concede' });
    const ended = await c.waitFor('gameEnded', () => true, 8000);
    expect(ended.youWon).toBe(false);
    expect(ended.winner).toBe('p2');
    await c.waitFor('roomState', (r) => r.room.status === 'finished');
    // Rematch starts a fresh game against the computer, possibly with a different starter deck.
    c.clear();
    c.send({ type: 'rematch' });
    const restarted = await c.waitFor('gameStarted', () => true, 8000);
    expect(restarted.opponentName).toBe('Arcane AI');
    const nextView = await c.waitFor('gameView', (g) => g.view.phase === 'setup' || g.view.phase === 'play');
    expect(['setup', 'play']).toContain(nextView.view.phase);
    // Leaving the room from a live game forfeits it and releases the seat.
    c.send({ type: 'leaveRoom' });
    await c.next('leftRoom');
    expect(server.hub.rooms.has(room.room.code)).toBe(false);
    await c.close();
  });
});
