// Tapping permanents for mana by hand. The mana waits in the pool, which pays for things before anything else is tapped.
import type { Action, Color2, GameEvent, GameState, ManaColor, PlayerId, TiedMana } from './types.js';
import { defOf, findPermanent, manaSources } from './core.js';
import { movePermToZone, setPool, tapPerm } from './effects.js';
import { type ManaUnit, addTied, fillingPool, setTied, settleColor, watchesMana } from './r2-mana.js';

const COLORS: Color2[] = ['W', 'U', 'B', 'R', 'G', 'C'];
/** Sources of four or more mana of any colours can give too many mixes to list. */
const MOST_MIXES = 40;

const free = (colors: readonly ManaColor[]): Color2[] =>
  COLORS.filter((c) => colors.includes(c) || (c !== 'C' && colors.includes('any')));
const keyOf = (mana: readonly Color2[]): string => COLORS.map((c) => c.repeat(mana.filter((x) => x === c).length)).join('');

/** Every different mana these units can come out as, one colour for each unit. */
function mixes(state: GameState, player: PlayerId, units: readonly ManaUnit[]): Color2[][] {
  let out: { picked: Color2[]; groups: Record<string, Color2> }[] = [{ picked: [], groups: {} }];
  for (const u of units) {
    const next = new Map<string, (typeof out)[number]>();
    for (const o of out) {
      const settled = u.same ? o.groups[u.same] : undefined;
      for (const c of settled ? [settled] : free(u.colors)) {
        const groups = u.same ? { ...o.groups, [u.same]: c } : o.groups;
        const picked = [...o.picked, c];
        const key = `${keyOf(picked)} ${JSON.stringify(groups)}`;
        if (!next.has(key)) next.set(key, { picked, groups });
      }
    }
    if (next.size > MOST_MIXES) {
      // As much as possible of one colour, the rest as the hand needs it.
      return COLORS.filter((c) => units.some((x) => free(x.colors).includes(c)))
        .map((c) => units.map((x) => (free(x.colors).includes(c) ? c : settleColor(state, player, x.colors))));
    }
    out = [...next.values()];
  }
  return out.map((o) => o.picked);
}

/** What tapping each permanent for mana can give now: the mana, by its letters. */
function choices(state: GameState, player: PlayerId): Map<string, Map<string, { units: ManaUnit[]; picked: Color2[] }>> {
  return fillingPool(() => {
    const out = new Map<string, Map<string, { units: ManaUnit[]; picked: Color2[] }>>();
    for (const source of manaSources(state, player)) {
      const list = new Map<string, { units: ManaUnit[]; picked: Color2[] }>();
      // Of two ways to make the same mana, the one without a restriction.
      const ways = [...source.ways].sort((a, b) => a.filter((u) => u.only).length - b.filter((u) => u.only).length);
      for (const units of ways) for (const picked of mixes(state, player, units)) {
        const key = keyOf(picked);
        if (key && !list.has(key)) list.set(key, { units, picked });
      }
      if (list.size) out.set(source.perm.id, list);
    }
    return out;
  });
}

export function manaActions(state: GameState, player: PlayerId): Action[] {
  const out: Action[] = [];
  for (const [permanent, list] of choices(state, player)) for (const mana of list.keys()) out.push({ type: 'tapForMana', permanent, mana });
  for (const f of state.floated ?? []) if (!f.fixed) out.push({ type: 'untapMana', permanent: f.perm });
  return out;
}

export function tapForMana(state: GameState, player: PlayerId, id: string, mana: string, events: GameEvent[]): boolean {
  const made = choices(state, player).get(id)?.get(mana);
  const perm = findPermanent(state, id)?.perm;
  if (!made || !perm) return false;
  const plain: Color2[] = [];
  const tied: TiedMana[] = [];
  made.units.forEach((u, i) => {
    const c = made.picked[i]!;
    const rider = u.rider?.find((r) => r.colors.includes('any') || r.colors.includes(c))?.r;
    if (!u.only && !rider && !u.kinds && !u.keep) plain.push(c);
    else tied.push({ c, ...(u.only ? { only: u.only } : {}), ...(rider ? { rider, src: id } : {}), ...(u.kinds ? { kinds: u.kinds } : {}), ...(u.keep ? { keep: true } : {}) });
  });
  const used = !!defOf(state, id).mana?.sacrifice;
  tapPerm(state, perm, events);
  if (used) movePermToZone(state, id, 'graveyard', events, { reason: 'sacrifice' });
  if (plain.length) setPool(state, player, [...(state.players[player].mana ?? []), ...plain]);
  addTied(state, player, tied);
  if (watchesMana(state)) events.push({ type: 'tappedForMana', player, permanentId: id });
  (state.floated ??= []).push({ perm: id, mana: plain, tied, ...(used ? { fixed: true } : {}) });
  return true;
}

export function untapMana(state: GameState, player: PlayerId, id: string): boolean {
  const at = state.floated?.findIndex((f) => f.perm === id && !f.fixed) ?? -1;
  const perm = findPermanent(state, id)?.perm;
  if (at < 0 || !perm) return false;
  const [back] = state.floated!.splice(at, 1);
  if (!state.floated!.length) delete state.floated;
  // Nothing was spent since, so all of it is still there.
  const pool = [...(state.players[player].mana ?? [])];
  for (const c of back!.mana) pool.splice(pool.lastIndexOf(c), 1);
  setPool(state, player, pool);
  const tied = [...(state.players[player].tiedMana ?? [])];
  for (const m of back!.tied) tied.splice(tied.findIndex((x) => JSON.stringify(x) === JSON.stringify(m)), 1);
  setTied(state, player, tied);
  perm.tapped = false;
  return true;
}
