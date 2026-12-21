// Fuzz test: random playable decks drafted from the whole playable pool fight each other via the bot.
// Usage: node scripts/fuzz-bot.mjs [games] [difficulty]
import { applyAction, createGame, getPlayerView } from '../packages/engine/dist/index.js';
import { ALL_CARDS, BASIC_LAND_IDS, CARDS_BY_ID, chooseBotAction } from '../packages/cards/dist/index.js';

const games = Number(process.argv[2] ?? 12);
const difficulty = process.argv[3] ?? 'normal';
let seed = 987654321;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

function randomDeck() {
  const colors = ['W', 'U', 'B', 'R', 'G'].filter(() => rnd() < 0.65);
  if (colors.length === 0) colors.push('W');
  const pool = ALL_CARDS.filter((c) => {
    if (!c.autoConverted) return false;
    if (c.cardTypes.includes('land')) return false;
    if (c.manaValue > 5) return false;
    return c.colors.every((col) => colors.includes(col));
  });
  const counts = new Map();
  const cards = [];
  const basicColors = colors.length > 2 ? colors.slice(0, 2) : colors;
  const landCount = 24;
  for (let i = 0; i < landCount; i++) cards.push(BASIC_LAND_IDS[basicColors[i % basicColors.length]]);
  let guard = 0;
  while (cards.length < 60 && guard++ < 10000) {
    const c = pool[Math.floor(rnd() * pool.length)];
    if (!c) break;
    const n = counts.get(c.id) ?? 0;
    if (n >= 4) continue;
    counts.set(c.id, n + 1);
    cards.push(c.id);
  }
  while (cards.length < 60) cards.push(BASIC_LAND_IDS[basicColors[0]]);
  return { colors, cards, names: [...counts.keys()].map((id) => CARDS_BY_ID[id].name) };
}

function actorOf(g) {
  if (g.phase === 'ended') return null;
  if (g.pending) return g.pending.player;
  if (g.phase === 'setup') return !g.mulligan.p1.kept ? 'p1' : !g.mulligan.p2.kept ? 'p2' : null;
  return g.priority;
}

let failures = 0;
for (let g = 0; g < games; g++) {
  const d1 = randomDeck();
  const d2 = randomDeck();
  const created = createGame({ cards: ALL_CARDS }, { p1: d1.cards, p2: d2.cards }, 7000 + g * 131);
  let state = created.state;
  let steps = 0;
  let error = null;
  const recent = [];
  while (state.phase !== 'ended' && steps < 20000) {
    const actor = actorOf(state);
    if (!actor) { error = 'no actor'; break; }
    const action = chooseBotAction(state, actor, difficulty);
    if (!action) { error = `null action for ${actor} (${state.phase}/${state.step}/${state.pending?.purpose})`; break; }
    const res = applyAction(state, actor, action);
    if (!res.ok) { error = `illegal ${JSON.stringify(action)} by ${actor} at turn ${state.turn}/${state.step}: ${res.error}\nrecent: ${recent.slice(-12).join(' | ')}`; break; }
    recent.push(`${actor}:${action.type}${action.card ? `(${CARDS_BY_ID[state.cardOf[action.card]]?.name ?? action.card})` : ''}`);
    state = res.state;
    steps++;
  }
  if (!error && state.phase !== 'ended') error = `unfinished after ${steps} steps (turn ${state.turn})`;
  if (error) {
    failures++;
    console.error(`Game ${g} FAILED (${d1.colors.join('')} vs ${d2.colors.join('')}): ${error}`);
    console.error('p1 deck:', d1.names.join(', '));
    console.error('p2 deck:', d2.names.join(', '));
    for (const p of ['p1', 'p2']) {
      const v = getPlayerView(state, p);
      console.error(p, 'life', v.players[p].life, 'hand', v.players[p].handCount, 'lib', v.players[p].libraryCount, 'bf', v.players[p].battlefield.map((b) => `${v.defs[b.cardId]?.name ?? b.cardId}`).join(', '));
    }
    if (failures >= 3) break;
  } else {
    console.log(`Game ${g} (${d1.colors.join('')} vs ${d2.colors.join('')}): ${state.winner} wins by ${state.endReason} on turn ${state.turn} (${steps} actions)`);
  }
}
console.log(failures ? `FAILURES: ${failures}` : `All ${games} random-deck games completed`);
process.exit(failures ? 1 : 0);
