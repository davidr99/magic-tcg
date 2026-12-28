// Cards in exile that go with a permanent: what the view says about them, and when that ends.
import { describe, expect, it } from 'vitest';
import { getLegalActions, getPlayerView, type GameState, type PlayerId } from '../src/index.js';
import { boardCard, freshGame, handCard, passPriority, play, resolveStack } from './scenario.js';

const LIBRARY = Array<string>(20).fill('Forest');
const lands = (n: number, name: string) => Array<string>(n).fill(name);
const game = (o: Parameters<typeof freshGame>[0]): GameState => freshGame({ p1Library: LIBRARY, p2Library: LIBRARY, ...o });
const name = (s: GameState, id: string) => s.cardDefs[s.cardOf[id]!]!.name;
/** What each permanent of p1 holds, as `viewer` sees it. */
const holds = (s: GameState, viewer: PlayerId | null = 'p2') => {
  const v = getPlayerView(s, viewer);
  return Object.fromEntries(v.players.p1.battlefield.filter((x) => x.holds).map((x) => [name(s, x.id), x.holds!.map((c) => v.defs[c.cardId]?.name)]));
};
/** Casts a card, from the hand or from exile, and lets it and what it triggers resolve. */
function cast(s: GameState, card: string, target?: string): GameState {
  const a = getLegalActions(s, 'p1').find((x) => x.type === 'castSpell' && x.card === card && (!target || x.targets?.[0] === target));
  if (!a) throw new Error(`cannot cast ${name(s, card)}`);
  return settle(play(s, 'p1', a).state);
}
/** Picks an option by its number, or cards. */
function answer(s: GameState, choice: number | string[]): GameState {
  const { id, player } = s.pending!;
  return play(s, player, { type: 'resolveChoice', choiceId: id, ...(typeof choice === 'number' ? { option: choice } : { selected: choice }) }).state;
}
function settle(state: GameState): GameState {
  let s = state;
  for (let i = 0; i < 20 && (s.pending || s.stack.length); i++) {
    if (!s.pending) { s = resolveStack(s); continue; }
    s = answer(s, s.pending.candidates!.slice(0, s.pending.min || 1).map((c) => c.instanceId));
  }
  return s;
}

describe('cards held in exile', () => {
  it('go with the permanent that exiled them until it leaves', () => {
    let s = game({ p1Hand: ['Banisher Priest', 'Murder'], p1Board: [...lands(3, 'Plains'), ...lands(3, 'Swamp')], p2Board: ['Serra Angel'] });
    expect(holds(s)).toEqual({});
    s = cast(s, handCard(s, 'p1', 'Banisher Priest'));
    expect(holds(s)).toEqual({ 'Banisher Priest': ['Serra Angel'] });
    expect(holds(s, 'p1')).toEqual(holds(s));
    s = cast(s, handCard(s, 'p1', 'Murder'), boardCard(s, 'p1', 'Banisher Priest').id);
    expect(holds(s)).toEqual({});
    expect(boardCard(s, 'p2', 'Serra Angel')).toBeTruthy();
  });

  it('are also told for Oblivion Ring and for a card taken from the hand', () => {
    let s = game({ p1Hand: ['Oblivion Ring'], p1Board: lands(3, 'Plains'), p2Board: ['Serra Angel'] });
    s = cast(s, handCard(s, 'p1', 'Oblivion Ring'));
    expect(holds(s)).toEqual({ 'Oblivion Ring': ['Serra Angel'] });
    s = game({ p1Board: ['Kitesail Freebooter'], p2Exile: ['Shock'] });
    boardCard(s, 'p1', 'Kitesail Freebooter').handUntilLeaves = [s.players.p2.exile[0]!];
    expect(holds(s)).toEqual({ 'Kitesail Freebooter': ['Shock'] });
  });

  it('stay secret while they lie face down', () => {
    const s = game({ p1Board: ['Windbrisk Heights'], p1Exile: ['Shivan Dragon'] });
    const card = s.players.p1.exile[0]!;
    s.linked = { [s.players.p1.battlefield[0]!.id]: [card] };
    s.veiled = { [card]: 'p1' };
    expect(holds(s, 'p1')).toEqual({ 'Windbrisk Heights': ['Shivan Dragon'] });
    for (const viewer of ['p2', null] as const) {
      expect(holds(s, viewer)['Windbrisk Heights']).toHaveLength(1);
      expect(JSON.stringify(getPlayerView(s, viewer))).not.toContain('Shivan');
    }
  });

  it('are not told twice when they wait to be cast later', () => {
    const s = game({ p1Board: ['Oblivion Ring'], p1Exile: ['Rift Bolt'] });
    const card = s.players.p1.exile[0]!;
    s.linked = { [s.players.p1.battlefield[0]!.id]: [card] };
    s.players.p1.aside = { [card]: { how: 'suspended', time: 1 } as never };
    expect(holds(s)).toEqual({});
  });

  it('are no longer held once they were cast, even if they are exiled again', () => {
    let s = game({ p1Hand: ['Hostage Taker', 'Swords to Plowshares', 'Murder'], p1Board: [...lands(4, 'Island'), ...lands(7, 'Swamp'), 'Plains'], p2Board: ['Grizzly Bears'] });
    s = cast(s, handCard(s, 'p1', 'Hostage Taker'));
    expect(holds(s)).toEqual({ 'Hostage Taker': ['Grizzly Bears'] });
    const bears = s.players.p2.exile[0]!;
    s = cast(s, bears);
    expect(boardCard(s, 'p1', 'Grizzly Bears').id).toBe(bears);
    s = cast(s, handCard(s, 'p1', 'Swords to Plowshares'), bears);
    expect(s.players.p2.exile).toContain(bears);
    expect(holds(s)).toEqual({});
    s = cast(s, handCard(s, 'p1', 'Murder'), boardCard(s, 'p1', 'Hostage Taker').id);
    expect(s.players.p2.exile).toContain(bears);
    expect(s.players.p2.battlefield).toEqual([]);
  });
});

describe('cards that come back from exile', () => {
  /** p2 has a Banisher Priest for each of these cards of p1, and has exiled them. */
  const exiled = (cards: string[], o: Parameters<typeof freshGame>[0] = {}): GameState => {
    const s = game({ p1Hand: ['Murder', 'Day of Judgment'], p1Board: [...lands(4, 'Plains'), ...lands(3, 'Swamp'), ...(o.p1Board ?? [])], p2Board: [...cards.map(() => 'Banisher Priest'), ...(o.p2Board ?? [])], p1Exile: cards, ...(o.step ? { step: o.step } : {}) });
    s.players.p2.battlefield.slice(0, cards.length).forEach((x, i) => { x.exiledUntilLeaves = [s.players.p1.exile[i]!]; });
    return s;
  };
  const field = (s: GameState, p: PlayerId) => s.players[p].battlefield.map((x) => name(s, x.id)).filter((x) => x !== 'Plains' && x !== 'Swamp');
  /** Casts a spell and stops as soon as somebody has to choose. */
  const until = (s: GameState, card: string, target?: string): GameState => {
    const a = getLegalActions(s, 'p1').find((x) => x.type === 'castSpell' && x.card === handCard(s, 'p1', card) && (!target || x.targets?.[0] === target))!;
    let next = play(s, 'p1', a).state;
    for (let i = 0; i < 10 && next.stack.length && !next.pending; i++) next = passPriority(next);
    return next;
  };
  const kill = (s: GameState) => until(s, 'Murder', boardCard(s, 'p2', 'Banisher Priest').id);
  const asked = (s: GameState) => s.pending && `${s.pending.player}: ${s.pending.prompt}`;

  it('ask what they ask as they enter at once', () => {
    let s = kill(exiled(['Diamond Mare']));
    expect(asked(s)).toBe('p1: Diamond Mare: choose a colour.');
    s = answer(s, 0);
    expect(s.pending).toBeNull();
    expect(boardCard(s, 'p1', 'Diamond Mare').chosen).toEqual({ color: 'W' });
    expect(s.priority).toBe('p1');
  });

  it('are never nowhere: a Clone asks what to copy before anything else happens', () => {
    const s = kill(exiled(['Clone'], { p1Board: ['Serra Angel'] }));
    expect(asked(s)).toBe('p1: Clone may enter as a copy of one of these.');
    const copy = answer(s, [boardCard(s, 'p1', 'Serra Angel').id]);
    expect(field(copy, 'p1')).toEqual(['Serra Angel', 'Serra Angel']);
    // A Clone that copies nothing is a 0/0 and dies.
    const none = answer(s, []);
    expect(field(none, 'p1')).toEqual(['Serra Angel']);
    expect(none.players.p1.graveyard.map((id) => name(none, id))).toContain('Clone');
  });

  it('put an Aura on something, or into the graveyard when there is nothing to enchant', () => {
    let s = kill(exiled(['Pacifism'], { p1Board: ['Serra Angel'], p2Board: ['Grizzly Bears'] }));
    expect(asked(s)).toBe('p1: Choose what Pacifism enchants.');
    const bears = boardCard(s, 'p2', 'Grizzly Bears').id;
    s = answer(s, [bears]);
    expect(boardCard(s, 'p1', 'Pacifism').attachedTo).toBe(bears);
    s = kill(exiled(['Pacifism']));
    expect(s.pending).toBeNull();
    expect(s.players.p1.graveyard.map((id) => name(s, id))).toContain('Pacifism');
  });

  it('ask one after the other when several return together', () => {
    let s = until(exiled(['Diamond Mare', 'Clone', 'Grizzly Bears']), 'Day of Judgment');
    const questions: (string | null)[] = [];
    for (let i = 0; i < 5 && s.pending; i++) {
      questions.push(asked(s));
      s = answer(s, s.pending.kind === 'cards' ? [boardCard(s, 'p1', 'Grizzly Bears').id] : 2);
    }
    expect(questions.sort()).toEqual(['p1: Clone may enter as a copy of one of these.', 'p1: Diamond Mare: choose a colour.']);
    expect(field(s, 'p1').sort()).toEqual(['Diamond Mare', 'Grizzly Bears', 'Grizzly Bears']);
    expect(field(s, 'p2')).toEqual([]);
  });

  it('ask between first-strike damage and the rest', () => {
    let s = exiled(['Diamond Mare'], { p1Board: ['White Knight', 'Grizzly Bears'], step: 'declareAttackers' });
    const [knight, bears] = ['White Knight', 'Grizzly Bears'].map((x) => boardCard(s, 'p1', x).id) as [string, string];
    s = play(s, 'p1', { type: 'declareAttackers', attackers: [knight, bears] }).state;
    for (let i = 0; i < 10 && s.step !== 'declareBlockers'; i++) s = passPriority(s);
    s = play(s, 'p2', { type: 'declareBlockers', blocks: { [boardCard(s, 'p2', 'Banisher Priest').id]: knight } }).state;
    for (let i = 0; i < 10 && !s.pending && s.step !== 'main2'; i++) s = passPriority(s);
    expect(asked(s)).toBe('p1: Diamond Mare: choose a colour.');
    expect(s.players.p2.life).toBe(20);
    s = answer(s, 0);
    expect(s.players.p2.life).toBe(18);
  });
});
