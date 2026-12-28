// The player's own arrangement of the wide board, kept in this browser.
import { ALL_CARDS } from '@magic-tcg/cards';
import { CREATURE_TYPES, type CardDef } from '@magic-tcg/engine';
import { DEFAULT_LAYOUT, MANA_ROCK, ZONES, type BoardLayout, type Rule, type Sort, type Zone } from './layout';

export interface LayoutSettings {
  mine: BoardLayout;
  /** The opponent's side, or null to arrange it like the player's own. */
  theirs: BoardLayout | null;
}
export const DEFAULT_SETTINGS: LayoutSettings = { mine: DEFAULT_LAYOUT, theirs: null };

/** Rules that always exist, so that every card has one. Those for subtypes are the player's own. */
export const RULE_NAMES: Record<string, string> = {
  creature: 'Creatures', planeswalker: 'Planeswalkers', land: 'Lands', artifact: 'Artifacts', enchantment: 'Enchantments',
  suspended: 'Suspended cards', foretold: 'Foretold cards', plotted: 'Plotted cards', warped: 'Warped cards', rebound: 'Rebounding cards',
};
export const ruleName = (match: string): string => RULE_NAMES[match] ?? (match === MANA_ROCK ? 'Mana rocks' : match);
export const SORT_NAMES: Record<Sort, string> = {
  type: 'Type, as ordered above', subtype: 'Subtype', color: 'Color', value: 'Mana value', name: 'Name', played: 'Order played',
};

const MOST_RULES = 60;
const isZone = (x: unknown): x is Zone => ZONES.some((z) => z === x);
const record = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' ? x as Record<string, unknown> : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** Makes a complete layout out of whatever was saved. */
function readBoard(saved: unknown): BoardLayout {
  const { rules, sorts, extras } = record(saved);
  const kept: Rule[] = [];
  for (const x of list(rules)) {
    const { match, zone } = record(x);
    if (typeof match !== 'string' || !isZone(zone) || kept.length >= MOST_RULES || kept.some((r) => r.match.toLowerCase() === match.toLowerCase())) continue;
    // Subtypes start with a capital letter; anything else has to be known.
    if (Object.hasOwn(RULE_NAMES, match) || match === MANA_ROCK || /^[A-Z].{0,39}$/.test(match)) kept.push({ match, zone });
  }
  const order = [...new Set(list(sorts).filter((x): x is Sort => DEFAULT_LAYOUT.sorts.some((s) => s === x)))];
  return {
    rules: [...kept, ...DEFAULT_LAYOUT.rules.filter((r) => !kept.some((x) => x.match === r.match))],
    sorts: [...order, ...DEFAULT_LAYOUT.sorts.filter((x) => !order.includes(x))],
    extras: isZone(extras) ? extras : DEFAULT_LAYOUT.extras,
  };
}

export function readSettings(saved: unknown): LayoutSettings {
  const { mine, theirs } = record(saved);
  return { mine: readBoard(mine), theirs: theirs ? readBoard(theirs) : null };
}

const LAYOUT_KEY = 'mtg.layout';

export function loadSettings(): LayoutSettings {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    return raw ? readSettings(JSON.parse(raw)) : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** False when the browser does not allow it, as in some private windows. */
export function saveSettings(settings: LayoutSettings): boolean {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

/** The list with one entry taken out and put back elsewhere. */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const out = [...items];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

/** Subtypes that only tokens have. */
const TOKEN_SUBTYPES = ['Blood', 'Gold', 'Incubator', 'Junk', 'Lander', 'Map', 'Mutagen', 'Powerstone', 'Role', 'Shard'];
let subtypes: string[] | undefined;
/** Every subtype a rule can be made for, in alphabetical order. */
export function knownSubtypes(): string[] {
  const permanent = (c: CardDef) => c.cardTypes.some((t) => t !== 'instant' && t !== 'sorcery');
  return (subtypes ??= [...new Set([...CREATURE_TYPES, ...TOKEN_SUBTYPES, ...ALL_CARDS.filter(permanent).flatMap((c) => c.subtypes)])].sort((a, b) => a.localeCompare(b)));
}

/** What a player means by "goblins" or "mana rock"; undefined when there is no such thing. */
export function findMatch(text: string): string | undefined {
  const typed = text.trim().toLowerCase().replace(/\s+/g, ' ').replaceAll('\u2019', "'");
  const names = [...Object.keys(RULE_NAMES), MANA_ROCK, ...knownSubtypes()];
  const byName = Object.entries(RULE_NAMES).find(([, name]) => name.toLowerCase() === typed)?.[0];
  for (const word of [typed, typed.replace(/s$/, ''), typed.replace(/es$/, ''), typed.replace(/ves$/, 'f'), typed.replace(/ies$/, 'y')]) {
    const found = names.find((x) => x.toLowerCase() === word);
    if (found) return found;
  }
  return byName;
}
