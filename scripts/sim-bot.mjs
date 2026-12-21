// Quick self-play simulation for debugging: node scripts/sim-bot.mjs [games] [difficulty]
import { applyAction, createGame, getPlayerView } from '../packages/engine/dist/index.js';
import { ALL_CARDS, STARTER_DECKS, chooseBotAction } from '../packages/cards/dist/index.js';

const games = Number(process.argv[2] ?? 3);
const difficulty = process.argv[3] ?? 'normal';
const verbose = process.argv.includes('--verbose');
let failures = 0;
const results = [];

for (let g = 0; g < games; g++) {
  const d1 = STARTER_DECKS[g % STARTER_DECKS.length];
  const d2 = STARTER_DECKS[(g + 1 + Math.floor(g / STARTER_DECKS.length)) % STARTER_DECKS.length];
  let r = createGame({ cards: ALL_CARDS }, { p1: d1.cards, p2: d2.cards }, 1000 + g * 777);
  let state = r.state;
  const history = [];
  let steps = 0;
  let error = null;
  while (state.phase !== 'ended' && steps < 12000) {
    const actor = state.pending ? state.pending.player
      : state.phase === 'setup' ? (!state.mulligan.p1.kept ? 'p1' : !state.mulligan.p2.kept ? 'p2' : null)
      : state.priority;
    if (!actor) { error = 'no actor (stalled state)'; break; }
    const action = chooseBotAction(state, actor, difficulty);
    if (!action) { error = `bot returned null for ${actor} (phase=${state.phase}, step=${state.step}, pending=${state.pending?.purpose})`; break; }
    const res = applyAction(state, actor, action);
    if (!res.ok) {
      error = `illegal bot action ${JSON.stringify(action)} by ${actor}: ${res.error} | phase=${state.phase} step=${state.step} turn=${state.turn} stack=${JSON.stringify(state.stack)} pending=${JSON.stringify(state.pending?.purpose)}`;
      break;
    }
    if (verbose) history.push({ actor, action, turn: state.turn, step: state.step });
    state = res.state;
    steps++;
  }
  if (state.phase !== 'ended' && !error) error = `game did not finish in ${steps} steps (turn ${state.turn})`;
  if (error) {
    failures++;
    console.error(`Game ${g} (${d1.id} vs ${d2.id}) FAILED after ${steps} steps, turn ${state.turn}: ${error}`);
    for (const p of ['p1', 'p2']) {
      const v = getPlayerView(state, p);
      console.error(p, 'life', v.players[p].life, 'hand', v.players[p].handCount, 'lib', v.players[p].libraryCount,
        'bf', v.players[p].battlefield.map((b) => `${v.defs[b.cardId]?.name ?? b.cardId}(${b.power}/${b.toughness}${b.tapped ? ',T' : ''})`).join(', '));
    }
    if (verbose) console.error(history.slice(-15));
    if (failures >= 2) break;
  } else {
    results.push({ g, d1: d1.id, d2: d2.id, winner: state.winner, reason: state.endReason, turns: state.turn, steps });
    console.log(`Game ${g} (${d1.id} vs ${d2.id}): ${state.winner} wins by ${state.endReason} on turn ${state.turn} (${steps} actions)`);
  }
}
console.log(failures ? `FAILURES: ${failures}` : `All ${games} games completed`);
process.exit(failures ? 1 : 0);
