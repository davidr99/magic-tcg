// Which permanents automatic payment taps: those that the player's other cards and abilities can do without.
// Whether something can be paid at all is up to `planMana` in core.ts; this only chooses between ways to pay.
import type { CardDef, Color2, GameState, ManaColor, PlayerId } from './types.js';
import {
  adjustCost, costWithX, defOf, isInstantSpeed, manaSources, manaValueOfCost, parseManaCost, planMana, unitCanPay, type ManaPlan, type Pip,
} from './core.js';
import { isManaAbility } from './legal.js';
import { spendingNow, wanted, wildMana } from './r2-mana.js';

type Help = 'convoke' | 'improvise' | 'waterbend';
/** One mana of a cost: a symbol, or `*` for any mana. */
type Slot = Pip | '*';

interface Source {
  id: string;
  units: { colors: readonly ManaColor[]; limited: boolean; snow: boolean }[];
  /** Sources that are the same in everything that matters here have the same kind. */
  kind: string;
  /** Is used up when it is tapped. */
  once: boolean;
  /** How much the player would rather keep it, the most important first. */
  keep: number[];
}

/** Something the player may still want to pay for afterwards. `needs` is a permanent that has to stay untapped for it. */
interface Later { slots: Slot[]; needs?: string }

/** How many other things are looked at. */
const MOST_LATER = 6;

function slotsOf(cost: string): Slot[] | null {
  const parsed = parseManaCost(cost);
  if (!parsed.valid) return null;
  // The colour is the cheaper half of {2/W}.
  return [...parsed.pips.map((p) => (p[0] === '2' ? p[2] as Pip : p)), ...Array<Slot>(parsed.generic).fill('*')];
}

/** Can the player still cast this before their lands untap? */
function inTime(state: GameState, player: PlayerId, def: CardDef): boolean {
  return isInstantSpeed(def) || (state.activePlayer === player && state.step !== 'end');
}

/** What the player could want to pay for next: the other cards in hand, then abilities that need a colour or one of the sources. */
function laterCosts(state: GameState, player: PlayerId, sources: readonly Source[], most: number): { cards: Later[]; abilities: Later[] } {
  const paying = spendingNow()?.id;
  const cards: { value: number; later: Later }[] = [];
  const seen = new Set<string>();
  for (const id of state.players[player].hand) {
    const def = defOf(state, id);
    if (id === paying || !def.manaCost || !inTime(state, player, def)) continue;
    const cost = adjustCost(state, player, id, costWithX(def.manaCost, 1));
    const slots = slotsOf(cost);
    if (slots?.length && slots.length <= most) cards.push({ value: manaValueOfCost(cost), later: { slots } });
  }
  cards.sort((a, b) => b.value - a.value);
  const abilities: Later[] = [];
  for (const perm of state.players[player].battlefield) {
    for (const a of defOf(state, perm.id).activated ?? []) {
      if (a.zone || isManaAbility(a) || (perm.tapped && a.cost.tap)) continue;
      const slots = slotsOf(costWithX(a.cost.mana, 1));
      const needs = a.cost.tap && sources.some((s) => s.id === perm.id) ? perm.id : undefined;
      if (!slots || slots.length > most || (!needs && slots.every((x) => x === '*'))) continue;
      const key = `${slots.join()} ${needs ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      abilities.push({ slots, ...(needs ? { needs } : {}) });
    }
  }
  return { cards: cards.map((c) => c.later), abilities };
}

/**
 * Can `now` be paid from unspent mana and the sources in `use`, with enough mana left for `later`? Every mana is
 * given to one slot; a slot that finds all its mana taken makes the slots before it look for other mana.
 */
function covers(sources: readonly Source[], pool: readonly Color2[], wild: ReturnType<typeof wildMana>, use: ReadonlySet<string>, now: readonly Slot[], later?: Later): boolean {
  const units: { colors: readonly ManaColor[]; now: boolean; later: boolean; snow: boolean }[] = pool.map((c) => ({ colors: [c], now: true, later: true, snow: false }));
  for (const s of sources) {
    // A land that has to stay untapped pays for neither.
    if (s.id === later?.needs) continue;
    for (const u of s.units) units.push({ colors: u.colors, now: use.has(s.id), later: !u.limited, snow: u.snow });
  }
  const slots = [...now, ...(later?.slots ?? [])];
  if (units.length < slots.length) return false;
  const takenBy = new Array<number>(units.length).fill(-1);
  const place = (slot: number, tried: boolean[]): boolean => {
    const wants = slots[slot]!;
    for (let u = 0; u < units.length; u++) {
      const unit = units[u]!;
      if (tried[u] || !(slot < now.length ? unit.now : unit.later)) continue;
      if (wants !== '*' && !(wants === 'S' ? unit.snow : unitCanPay(unit.colors, wants, undefined, wild))) continue;
      tried[u] = true;
      if (takenBy[u]! < 0 || place(takenBy[u]!, tried)) { takenBy[u] = slot; return true; }
    }
    return false;
  };
  return slots.every((_, i) => place(i, []));
}

/** The permanents to leave alone while paying `cost`, or null when it does not matter or is hard to tell. */
function toKeep(state: GameState, player: PlayerId, cost: string, exclude: readonly string[]): string[] | null {
  const now = slotsOf(cost);
  if (!now?.length || cost.includes('{2/')) return null;
  const { mana: pool = [], tiedMana } = state.players[player];
  if (tiedMana?.length || pool.length >= now.length) return null;
  const want = wanted(state, player);
  const sources = manaSources(state, player, exclude).map((s, at): Source => {
    const def = defOf(state, s.perm.id);
    // Several ways to tap it count as one that can do all of it.
    const units = s.ways[0]!.map((u, i) => ({ colors: s.ways.length > 1 ? [...new Set(s.ways.flatMap((w) => w[i]?.colors ?? []))] : u.colors, limited: !!u.only, snow: !!u.kinds?.includes('snow') }));
    const colors = [...new Set(units.flatMap((u) => u.colors))].filter((c) => c !== 'C');
    const useful = colors.includes('any') ? Object.keys(want) : colors.filter((c) => want[c]);
    const creature = def.cardTypes.includes('creature');
    const others = !!def.activated?.some((a) => !a.zone && !isManaAbility(a));
    const keep = [
      // Mana that can be spent on little else goes first, and creatures have more to do than give mana.
      units.some((u) => u.limited) ? 0 : 1, creature ? 1 : 0,
      // Rather no mana left over.
      units.length > now.length - pool.length ? 1 : 0,
      useful.length, colors.includes('any') ? 5 : colors.length, useful.reduce((n, c) => n + (want[c] ?? 0), 0), others ? 1 : 0, at,
    ];
    return { id: s.perm.id, units, once: !!def.mana?.sacrifice, keep, kind: `${JSON.stringify(units)}${keep.slice(0, -1).join()}${!!def.mana?.sacrifice}${others ? s.perm.id : ''}` };
  });
  if (new Set(sources.map((s) => s.kind)).size < 2) return null;
  const wild = wildMana(state, player);
  const size = (ids: ReadonlySet<string>): number => sources.reduce((n, s) => n + (ids.has(s.id) ? s.units.length : 0), pool.length);
  const works = (use: ReadonlySet<string>, later?: Later): boolean => covers(sources, pool, wild, use, now, later);
  const all = new Set(sources.map((s) => s.id));
  if (!works(all)) return null;
  /** Leaves alone as many of these as possible, the first ones first. */
  const spare = (use: Set<string>, list: readonly Source[], laters: readonly Later[]): void => {
    const needed = new Set<string>();
    for (const s of list) {
      if (!use.has(s.id) || needed.has(s.kind)) continue;
      use.delete(s.id);
      if (laters.length ? laters.every((l) => works(use, l)) : works(use)) continue;
      use.add(s.id);
      needed.add(s.kind);
    }
  };
  const byWorth = [...sources].sort((a, b) => { const i = a.keep.findIndex((x, k) => x !== b.keep[k]); return i < 0 ? 0 : b.keep[i]! - a.keep[i]!; });
  // Treasures and the like are for when nothing else will do.
  spare(all, byWorth.filter((s) => s.once), []);

  const { cards, abilities } = laterCosts(state, player, sources, size(new Set(sources.map((s) => s.id))) - now.length);
  /** The best way to pay with some of `from`: what it taps, how much else that leaves possible, and how much mana is left over. */
  const choose = (from: ReadonlySet<string>): { use: Set<string>; kept: number; over: number } => {
    const use = new Set(from);
    // First as many of the other cards as can be cast together, then each of the rest on its own.
    const together: Slot[] = [];
    const alone: Later[] = [];
    for (const c of cards) {
      if (works(use, { slots: [...together, ...c.slots] })) together.push(...c.slots);
      else alone.push(c);
    }
    const laters = [...(together.length ? [{ slots: together }] : []), ...[...alone, ...abilities].filter((l) => works(use, l))].slice(0, MOST_LATER);
    const wishes = [...laters];
    // When not everything can stay possible, the last ones are given up first.
    for (; size(use) > now.length; laters.pop()) {
      spare(use, byWorth, laters);
      if (!laters.length) break;
    }
    const worth = (l: Later): number => (l.slots === together ? 100 * together.length : 1);
    return { use, kept: wishes.reduce((n, l) => n + (works(use, l) ? worth(l) : 0), 0), over: size(use) - now.length };
  };
  let best = choose(all);
  // Rather not half of a Sol Ring, if the same can stay possible without it.
  for (const s of byWorth) {
    if (best.over <= 0) break;
    if (s.units.length < 2 || !best.use.has(s.id)) continue;
    const without = new Set(all);
    without.delete(s.id);
    if (!works(without)) continue;
    const other = choose(without);
    if (other.kept >= best.kept && other.over < best.over) best = other;
  }
  return sources.filter((s) => !best.use.has(s.id)).map((s) => s.id);
}

/** The way to pay `cost` that automatic payment uses, or null when it cannot be paid. */
export function choosePayment(state: GameState, player: PlayerId, cost: string, exclude: readonly string[] = [], help?: Help): ManaPlan | null {
  const keep = toKeep(state, player, cost, exclude);
  return (keep?.length ? planMana(state, player, cost, [...exclude, ...keep], help) : null) ?? planMana(state, player, cost, exclude, help);
}
