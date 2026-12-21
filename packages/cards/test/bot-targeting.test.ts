// The computer opponent should aim cards sensibly: buffs on its own creatures, removal and
// Pacifism on the opponent's, card draw on itself, and no suicide attacks.
import { describe, expect, it } from 'vitest';
import { createGame, type Action, type GameState, type PlayerId } from '@magic-tcg/engine';
import { ALL_CARDS, CARDS_BY_ID, CURATED_IDS, chooseBotAction } from '../src/index.js';

const ID_BY_NAME: Record<string, string> = Object.fromEntries(ALL_CARDS.map((c) => [c.name, c.id]));

function board(opts: { p1Hand?: string[]; p1Board?: string[]; p2Board?: string[]; step?: GameState['step']; p2Life?: number }): GameState {
  const m = Array(60).fill(CURATED_IDS['Mountain']!);
  const { state: s } = createGame({ cards: ALL_CARDS, skipDeckValidation: true, skipMulligans: true, firstPlayer: 'p1' }, [m, m], 99);
  s.turn = 3;
  s.activePlayer = 'p1';
  s.priority = 'p1';
  s.step = opts.step ?? 'main1';
  s.stack = [];
  s.combat = null;
  s.pending = null;
  for (const p of ['p1', 'p2'] as const) {
    s.players[p].hand = [];
    s.players[p].battlefield = [];
    s.players[p].landsPlayedThisTurn = 1;
  }
  if (opts.p2Life) s.players.p2.life = opts.p2Life;
  const add = (name: string): string => {
    const id = ID_BY_NAME[name]!;
    s.cardDefs[id] = CARDS_BY_ID[id]!;
    const inst = `c${s.nextInstance++}`;
    s.cardOf[inst] = id;
    return inst;
  };
  for (const n of opts.p1Hand ?? []) s.players.p1.hand.push(add(n));
  const put = (p: PlayerId, n: string) => s.players[p].battlefield.push({
    id: add(n), owner: p, controller: p, tapped: false, summoningSick: false, enteredTurn: 1, damage: 0, plus1Counters: 0, attachments: [],
  });
  for (const n of opts.p1Board ?? []) put('p1', n);
  for (const n of opts.p2Board ?? []) put('p2', n);
  return s;
}

const nameAt = (s: GameState, id: string | undefined) => (id ? CARDS_BY_ID[s.cardOf[id] ?? '']?.name : undefined);
const ownerOf = (s: GameState, id: string | undefined) =>
  s.players.p1.battlefield.some((p) => p.id === id) ? 'p1' : s.players.p2.battlefield.some((p) => p.id === id) ? 'p2' : id;

describe('bot targeting', () => {
  it('puts a beneficial Aura on its own creature', () => {
    const s = board({ p1Hand: ['Holy Strength'], p1Board: ['Plains', 'Grizzly Bears'], p2Board: ['Hill Giant'] });
    const a = chooseBotAction(s, 'p1', 'normal') as Extract<Action, { type: 'castSpell' }>;
    expect(a.type).toBe('castSpell');
    expect(ownerOf(s, a.targets?.[0])).toBe('p1');
  });

  it('puts Pacifism on the opponent’s creature', () => {
    const s = board({ p1Hand: ['Pacifism'], p1Board: ['Plains', 'Plains', 'Grizzly Bears'], p2Board: ['Hill Giant'] });
    const a = chooseBotAction(s, 'p1', 'normal') as Extract<Action, { type: 'castSpell' }>;
    expect(a.type).toBe('castSpell');
    expect(nameAt(s, a.targets?.[0])).toBe('Hill Giant');
  });

  it('uses Disfigure as removal on an opposing creature it kills, never on its own', () => {
    const s = board({ p1Hand: ['Disfigure'], p1Board: ['Swamp', 'Grizzly Bears'], p2Board: ['Grizzly Bears'] });
    const a = chooseBotAction(s, 'p1', 'normal') as Extract<Action, { type: 'castSpell' }>;
    expect(a.type).toBe('castSpell');
    expect(ownerOf(s, a.targets?.[0])).toBe('p2');
  });

  it('casts Sign in Blood on itself', () => {
    const s = board({ p1Hand: ['Sign in Blood'], p1Board: ['Swamp', 'Swamp'] });
    const a = chooseBotAction(s, 'p1', 'normal') as Extract<Action, { type: 'castSpell' }>;
    expect(a.type).toBe('castSpell');
    expect(a.targets).toEqual(['p1']);
  });

  it('does not attack a 2/2 into an untapped 3/3 blocker, but alpha-strikes for lethal', () => {
    let s = board({ p1Board: ['Grizzly Bears'], p2Board: ['Hill Giant'], step: 'declareAttackers' });
    expect(chooseBotAction(s, 'p1', 'normal')).toEqual({ type: 'pass' });
    s = board({ p1Board: ['Grizzly Bears'], p2Board: ['Hill Giant'], step: 'declareAttackers', p2Life: 2 });
    expect(chooseBotAction(s, 'p1', 'normal')?.type).toBe('declareAttackers');
  });
});
