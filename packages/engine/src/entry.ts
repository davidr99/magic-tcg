// Choices made as a permanent enters ("choose a creature type", "you may pay 2 life"), and the same choices inside effects.
import type { ChoiceEffect, Color, Effect, EntryChoice, GameEvent, GameState, PlayerId } from './types.js';
import { ALL_COLORS, COLOR_NAMES, cardInZoneMatches, defOf, findPermanent, parseQuery } from './core.js';
import { CREATURE_TYPES } from './creature-types.js';
import { loseLife, requestChoice } from './effects.js';
import { refreshDerived, substitute } from './layers.js';
import { hasRule } from './rules.js';
import { askR2Entry, isR2Entry } from './r2-amounts.js';

const capital = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

/** What can be chosen: internal values with the words shown for them. */
export function choiceValues(_state: GameState, _player: PlayerId, what: EntryChoice): { values: string[]; options: string[]; prompt: string } {
  switch (what.c) {
    case 'color': {
      const values = ALL_COLORS.filter((c) => !what.not?.includes(c));
      return { values, options: values.map((c) => capital(COLOR_NAMES[c])), prompt: 'Choose a colour.' };
    }
    case 'type': { const values = what.only ?? (what.except ? CREATURE_TYPES.filter((t) => !what.except!.includes(t)) : CREATURE_TYPES); return { values, options: values, prompt: 'Choose a creature type.' }; }
    case 'land': { const values = what.only ?? ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']; return { values, options: values, prompt: 'Choose a basic land type.' }; }
    case 'word': return { values: what.list, options: what.list, prompt: 'Choose one.' };
    default: return { values: [], options: [], prompt: '' };
  }
}

/** Ask for the next choice of a permanent that just entered. Returns true while one is pending. */
export function askEntering(state: GameState, events: GameEvent[]): boolean {
  while (state.entering?.length) {
    const { perm: id, what } = state.entering.shift()!;
    if (state.entering.length === 0) delete state.entering;
    const perm = findPermanent(state, id)?.perm;
    if (!perm) continue;
    const player = perm.controller;
    const name = defOf(state, id).name;
    if (isR2Entry(what)) { if (askR2Entry(state, perm, what, events)) return true; continue; }
    const resume = (values: string[]) => ({ effect: { kind: 'entry' as const, player, what, values, perm: id }, ctx: { controller: player, sourceId: id, targets: [] }, remaining: [], after: 'none' as const });
    if (what.c === 'payLife') {
      if (state.players[player].life < what.n || hasRule(state, player, 'lifeLocked')) { perm.tapped = true; continue; }
      requestChoice(state, events, { player, kind: 'yesNo', purpose: 'entry', prompt: `Pay ${what.n} life so that ${name} enters untapped?`, resume: resume([]) });
      return true;
    }
    if (what.c === 'reveal') {
      const q = parseQuery(what.q);
      const ids = state.players[player].hand.filter((x) => cardInZoneMatches(defOf(state, x), q));
      if (ids.length === 0) { perm.tapped = true; continue; }
      requestChoice(state, events, {
        player, kind: 'cards', purpose: 'entryReveal', zone: 'hand', prompt: `Reveal a card so that ${name} enters untapped, or choose none.`,
        candidates: ids.map((x) => ({ instanceId: x, cardId: state.cardOf[x] ?? '' })), min: 0, max: 1, resume: resume([]),
      });
      return true;
    }
    const { values, options, prompt } = choiceValues(state, player, what);
    requestChoice(state, events, { player, kind: 'option', purpose: 'entry', prompt: `${name}: ${prompt[0]!.toLowerCase()}${prompt.slice(1)}`, options, resume: resume(values) });
    return true;
  }
  return false;
}

const KEY = { color: 'color', type: 'type', land: 'land', word: 'word' } as const;

/** Apply the answer to an entering permanent. */
export function resolveEntry(state: GameState, e: Extract<ChoiceEffect, { kind: 'entry' }>, yes: boolean, value: string | undefined, events: GameEvent[]): void {
  const perm = e.perm ? findPermanent(state, e.perm)?.perm : undefined;
  if (!perm) return;
  if (e.what.c === 'payLife') {
    if (yes) loseLife(state, e.player, e.what.n, events);
    else perm.tapped = true;
  } else if (e.what.c === 'reveal') {
    if (yes && value) events.push({ type: 'cardsRevealed', player: e.player, cards: [state.cardOf[value] ?? value] });
    else perm.tapped = true;
  } else if (value !== undefined && !isR2Entry(e.what)) {
    perm.chosen = { ...perm.chosen, [KEY[e.what.c]]: value };
    refreshDerived(state);
    events.push({ type: 'entryChosen', player: e.player, card: state.cardOf[perm.id] ?? '', value: describeChosen(e.what.c, value) });
  }
}

export function describeChosen(c: string, value: string): string {
  return c === 'color' ? COLOR_NAMES[value as Color] : value;
}

/** The effects of a "choose a colour" effect once the choice is known. */
export function withChoice(e: Extract<ChoiceEffect, { kind: 'entry' }>, value: string): Effect[] {
  const what = e.what;
  const { c } = what;
  if (c === 'payLife' || c === 'reveal' || isR2Entry(what)) return [];
  return JSON.parse(substitute(JSON.stringify(e.effects ?? []), { [KEY[what.c as keyof typeof KEY]]: value })) as Effect[];
}
