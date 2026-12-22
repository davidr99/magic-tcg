// Dungeons: venturing moves a player's marker to the next room, whose ability then triggers.
import type { Effect, GameEvent, GameState, PlayerId, QueryKind, TargetKind } from './types.js';

interface Room { name: string; next: number[]; targets?: TargetKind[]; effects: Effect[]; text: string }

const CREATURE = 'q:{"t":["creature"]}' as QueryKind;
const token = (power: number, toughness: number, colors: ('B' | 'R')[], subtypes: string[], extra: Partial<Extract<Effect, { kind: 'createTokens' }>> = {}): Effect => ({ kind: 'createTokens', count: 1, power, toughness, colors, subtypes, ...extra });
const treasure: Effect = { kind: 'namedToken', name: 'Treasure', count: 1 };
const scry = (count: number): Effect => ({ kind: 'scry', player: 'you', count });
const lose = (amount: number): Effect => ({ kind: 'loseLife', player: 'each', amount });
const SACRIFICE = 'q:{"t":["artifact","creature","land"]}' as QueryKind;

/** Lose life unless the player gives something up. */
const unless = (amount: number, prompt: string, able: QueryKind | 'hand', effects: Effect[]): Effect => ({
  kind: 'eachDoes', player: 'eachPlayer',
  effects: [{
    kind: 'cond',
    if: able === 'hand' ? { k: 'amt', a: { n: 'cardsIn', zone: 'hand', of: 'each' }, min: 1 } : { k: 'amt', a: { n: 'controls', of: 'each', q: able }, min: 1 },
    effects: [{ kind: 'playerMay', who: 'each', prompt, effects, otherwise: [lose(amount)] }], otherwise: [lose(amount)],
  }],
});

export const DUNGEONS: Record<string, Room[]> = {
  'Lost Mine of Phandelver': [
    { name: 'Cave Entrance', next: [1, 2], effects: [scry(1)], text: 'Scry 1' },
    { name: 'Goblin Lair', next: [3, 4], effects: [token(1, 1, ['R'], ['Goblin'])], text: 'Create a 1/1 Goblin' },
    { name: 'Mine Tunnels', next: [4, 5], effects: [treasure], text: 'Create a Treasure' },
    { name: 'Storeroom', next: [6], targets: [CREATURE], effects: [{ kind: 'addCounters', target: 'chosen0', count: 1 }], text: 'Put a +1/+1 counter on target creature' },
    { name: 'Dark Pool', next: [6], effects: [{ kind: 'loseLife', player: 'eachOpponent', amount: 1 }, { kind: 'gainLife', player: 'you', amount: 1 }], text: 'Your opponent loses 1 life and you gain 1 life' },
    { name: 'Fungi Cavern', next: [6], targets: [CREATURE], effects: [{ kind: 'untilNextTurn', target: 'chosen0', power: -4, toughness: 0 }], text: 'Target creature gets -4/-0 until your next turn' },
    { name: 'Temple of Dumathoin', next: [], effects: [{ kind: 'draw', player: 'you', count: 1 }], text: 'Draw a card' },
  ],
  'Dungeon of the Mad Mage': [
    { name: 'Yawning Portal', next: [1], effects: [{ kind: 'gainLife', player: 'you', amount: 1 }], text: 'You gain 1 life' },
    { name: 'Dungeon Level', next: [2, 3], effects: [scry(1)], text: 'Scry 1' },
    { name: 'Goblin Bazaar', next: [4], effects: [treasure], text: 'Create a Treasure' },
    { name: 'Twisted Caverns', next: [4], targets: [CREATURE], effects: [{ kind: 'untilNextTurn', target: 'chosen0', power: 0, toughness: 0, keywords: ['cantAttack'] }], text: "Target creature can't attack until your next turn" },
    { name: 'Lost Level', next: [5, 6], effects: [scry(2)], text: 'Scry 2' },
    { name: 'Runestone Caverns', next: [7], effects: [{ kind: 'gather', from: ['top'], count: 2 }, { kind: 'place', what: 'pool', to: 'exile' }, { kind: 'mayPlay', until: 'always' }], text: 'Exile the top two cards of your library. You may play them' },
    { name: "Muiral's Graveyard", next: [7], effects: [token(1, 1, ['B'], ['Skeleton'], { count: 2 })], text: 'Create two 1/1 Skeletons' },
    { name: 'Deep Mines', next: [8], effects: [scry(3)], text: 'Scry 3' },
    { name: "Mad Wizard's Lair", next: [], effects: [{ kind: 'drawReveal', count: 3 }, { kind: 'castFree', from: 'mem' }], text: 'Draw three cards and reveal them. You may cast one of them without paying its mana cost' },
  ],
  'Tomb of Annihilation': [
    { name: 'Trapped Entry', next: [1, 2], effects: [{ kind: 'loseLife', player: 'eachPlayer', amount: 1 }], text: 'Each player loses 1 life' },
    { name: 'Veils of Fear', next: [3], effects: [unless(2, 'Discard a card? Otherwise you lose 2 life.', 'hand', [{ kind: 'discard', player: 'each', count: 1 }])], text: 'Each player loses 2 life unless they discard a card' },
    {
      name: 'Oubliette', next: [4], effects: [
        { kind: 'discard', player: 'you', count: 1 }, { kind: 'edict', player: 'you', q: 'q:{"t":["artifact"]}', count: 1 },
        { kind: 'edict', player: 'you', q: CREATURE, count: 1 }, { kind: 'edict', player: 'you', q: 'q:{"t":["land"]}', count: 1 },
      ], text: 'Discard a card and sacrifice an artifact, a creature, and a land',
    },
    { name: 'Sandfall Cell', next: [4], effects: [unless(2, 'Sacrifice an artifact, a creature, or a land? Otherwise you lose 2 life.', SACRIFICE, [{ kind: 'edict', player: 'each', q: SACRIFICE, count: 1 }])], text: 'Each player loses 2 life unless they sacrifice an artifact, a creature, or a land' },
    { name: 'Cradle of the Death God', next: [], effects: [token(4, 4, ['B'], ['God', 'Horror'], { name: 'The Atropal', keywords: ['deathtouch'], legendary: true })], text: 'Create The Atropal, a legendary 4/4 with deathtouch' },
  ],
  Undercity: [
    { name: 'Secret Entrance', next: [1, 2], effects: [{ kind: 'search', q: 'q:{"t":["land"],"sup":["basic"]}', count: 1, to: 'hand' }], text: 'Search your library for a basic land card' },
    { name: 'Forge', next: [3, 4], targets: [CREATURE], effects: [{ kind: 'addCounters', target: 'chosen0', count: 2 }], text: 'Put two +1/+1 counters on target creature' },
    { name: 'Lost Well', next: [4, 5], effects: [scry(2)], text: 'Scry 2' },
    { name: 'Trap!', next: [6], targets: ['player'], effects: [{ kind: 'loseLife', player: 'chosen0', amount: 5 }], text: 'Target player loses 5 life' },
    { name: 'Arena', next: [6, 7], targets: [CREATURE], effects: [{ kind: 'untilNextTurn', target: 'chosen0', power: 0, toughness: 0, keywords: ['mustAttack'] }], text: 'Goad target creature' },
    { name: 'Stash', next: [7], effects: [treasure], text: 'Create a Treasure' },
    { name: 'Archives', next: [8], effects: [{ kind: 'draw', player: 'you', count: 1 }], text: 'Draw a card' },
    { name: 'Catacombs', next: [8], effects: [token(4, 1, ['B'], ['Skeleton'], { keywords: ['menace'] })], text: 'Create a 4/1 Skeleton with menace' },
    {
      name: 'Throne of the Dead Three', next: [], effects: [
        { kind: 'gather', from: ['top'], count: 10, reveal: true }, { kind: 'take', q: CREATURE, min: 1, max: 1, to: 'battlefield', how: { counters: 3 } },
        { kind: 'untilNextTurn', target: 'mem', power: 0, toughness: 0, keywords: ['hexproof'] }, { kind: 'shuffle', player: 'you' },
      ], text: 'Reveal the top ten cards of your library. Put a creature card from among them onto the battlefield with three +1/+1 counters and hexproof until your next turn. Then shuffle',
    },
  ],
};

/** Move on to the next room (or start a dungeon) and trigger its ability. */
export function ventureStep(state: GameState, player: PlayerId, undercity: boolean, events: GameEvent[]): Effect[] {
  const ps = state.players[player];
  const enterRoom = (id: string, room: number): Effect => ({ kind: 'enterRoom', dungeon: id, room });
  if (!ps.dungeon) {
    if (undercity) return [enterRoom('Undercity', 0)];
    return [{ kind: 'choose', who: 'you', prompt: 'Venture into which dungeon?', options: Object.keys(DUNGEONS).filter((x) => x !== 'Undercity').map((id) => ({ text: id, effects: [enterRoom(id, 0)] })) }];
  }
  const here = DUNGEONS[ps.dungeon.id]![ps.dungeon.room]!;
  void events;
  return [{ kind: 'choose', who: 'you', prompt: `${ps.dungeon.id}: choose the next room.`, options: here.next.map((r) => ({ text: `${DUNGEONS[ps.dungeon!.id]![r]!.name}: ${DUNGEONS[ps.dungeon!.id]![r]!.text}`, effects: [enterRoom(ps.dungeon!.id, r)] })) }];
}

/** Enter a room: its ability goes to the trigger queue. A finished dungeon is left behind when that ability leaves the stack. */
export function enterRoom(state: GameState, player: PlayerId, source: string, id: string, room: number, events: GameEvent[]): void {
  const ps = state.players[player];
  const r = DUNGEONS[id]![room]!;
  events.push({ type: 'dungeonRoom', player, dungeon: id, room: r.name });
  if (r.next.length) ps.dungeon = { id, room };
  else {
    delete ps.dungeon;
    ps.dungeonsDone = (ps.dungeonsDone ?? 0) + 1;
  }
  (state.triggerQueue ??= []).push({ controller: player, source, text: `${r.name}: ${r.text}`, targets: [...(r.targets ?? [])], chosen: [], effects: r.next.length ? r.effects : [...r.effects, { kind: 'dungeonDone' }] });
}
