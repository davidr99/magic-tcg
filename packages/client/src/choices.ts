// Turning the flat list of legal actions for one card into steps: first how to use it, then each target.
import type { Action, CardDef } from '@magic-tcg/engine';

export type CardAction = Extract<Action, { type: 'playLand' | 'castSpell' | 'activateAbility' | 'special' }>;

/** Everything the player may do with one card or permanent, wherever it is. */
export function actionsFor(legal: Action[], id: string): CardAction[] {
  return legal.filter((a): a is CardAction => (a.type === 'playLand' || a.type === 'castSpell' || a.type === 'special') ? a.card === id : a.type === 'activateAbility' && a.permanent === id);
}

/** Identifies a way to use the card, ignoring targets. */
export function wayKey(a: CardAction): string {
  if (a.type === 'playLand') return 'land';
  if (a.type === 'activateAbility') return `ability ${a.ability} ${a.x ?? ''}`;
  if (a.type === 'special') return `special ${a.how} ${a.x ?? ''} ${a.alt ? 'a' : ''}`;
  return `cast ${a.modes?.join(',') ?? ''} ${a.x ?? ''} ${a.kicked ? 'k' : ''} ${a.flashback ? 'f' : ''} ${a.way ?? ''} ${a.extra?.join(',') ?? ''}`;
}

export function waysOf(actions: CardAction[]): { key: string; actions: CardAction[] }[] {
  const ways = new Map<string, CardAction[]>();
  for (const a of actions) {
    const key = wayKey(a);
    const list = ways.get(key);
    if (list) list.push(a); else ways.set(key, [a]);
  }
  return [...ways].map(([key, list]) => ({ key, actions: list }));
}

const targetsOf = (a: CardAction): string[] => (a.type === 'playLand' || a.type === 'special' ? [] : a.targets ?? []);

/** Actions whose targets start with the ones picked so far ('' = left empty). */
export function matching(actions: CardAction[], picked: string[]): CardAction[] {
  return actions.filter((a) => picked.every((id, i) => (targetsOf(a)[i] ?? '') === id));
}

/** The distinct next targets to pick from; empty when nothing is left to choose. */
export function nextTargets(actions: CardAction[], picked: string[]): string[] {
  const left = matching(actions, picked);
  if (left.length <= 1 && picked.length > 0) return [];
  const next = [...new Set(left.map((a) => targetsOf(a)[picked.length] ?? ''))];
  // Nothing more to pick once only empty places are left (a later place may still need a target).
  return left.every((x) => targetsOf(x).slice(picked.length).every((t) => t === '')) ? [] : next;
}

export function abilityCostText(cost: NonNullable<CardDef['activated']>[number]['cost']): string {
  const parts: string[] = [];
  if (cost.mana) parts.push(cost.mana);
  if (cost.tap) parts.push('tap');
  if (cost.crew !== undefined) parts.push(`tap creatures with total power ${cost.crew}`);
  if (cost.energy) parts.push(`${cost.energy} energy`);
  if (cost.life) parts.push(`${cost.life} life`);
  if (cost.counter) parts.push(`remove ${cost.counter.count} ${cost.counter.name === '+1' ? '+1/+1' : cost.counter.name} counter${cost.counter.count === 1 ? '' : 's'}`);
  if (cost.sacrifice) parts.push('sacrifice this');
  if (cost.sac) parts.push(cost.sac.count === 1 ? 'sacrifice a permanent' : `sacrifice ${cost.sac.count} permanents`);
  if (cost.discard) parts.push(`discard ${cost.discard === 1 ? 'a card' : `${cost.discard} cards`}`);
  if (cost.discardSelf) parts.push('discard this');
  if (cost.exileSelf) parts.push('exile this');
  if (cost.lifeX) parts.push('X life');
  for (const t of cost.take ?? []) parts.push(t.text[0]!.toLowerCase() + t.text.slice(1));
  return parts.join(', ');
}

/** Mana and other costs as text. */
function priceText(mana: string | undefined, pay: NonNullable<CardDef['activated']>[number]['cost'] | undefined): string {
  return [mana, pay ? abilityCostText(pay) : ''].filter(Boolean).join(', ');
}

/** Button text for casting in a named way with optional costs. */
function namedWayLabel(a: Extract<CardAction, { type: 'castSpell' }>, c: CardDef['cast']): string {
  if (a.way === 'Face down') return 'Cast face down as a 2/2 — {3}';
  const way = c?.ways?.find((w) => w.name === a.way);
  const parts: string[] = [];
  if (way) {
    // A way named after its own cost ("Discard a card") need not repeat it.
    const bare = /^(?:Pay|Discard|Sacrifice|Exile|Return|Tap|Reveal|Behold|Collect|Blight|Put)\b/.test(way.name);
    const price = bare || way.plus ? '' : priceText(way.cost, way.pay);
    parts.push(way.aside === 'foretold' ? `Cast foretold — ${price}` : way.aside === 'plotted' ? 'Cast plotted card for free' : way.plus && way.name === 'Flash' ? `Cast now as an instant (+${way.plus})`
      : bare ? `Cast: ${way.name[0]!.toLowerCase()}${way.name.slice(1)}` : `${way.name}${price ? ` — ${price}` : ''}`);
  }
  for (const name of new Set(a.extra ?? [])) {
    const extra = c?.extras?.find((x) => x.name === name);
    const times = a.extra!.filter((x) => x === name).length;
    const label = name.startsWith('Kicker') ? 'kicker' : name.toLowerCase();
    parts.push(`${times > 1 ? `${times}× ` : ''}${label}${extra?.cost || extra?.pay ? ` (${priceText(extra.cost, extra.pay)})` : ''}`);
  }
  if (!way && a.extra?.length) return `Cast with ${parts.join(' and ')}`;
  return parts.join(' with ');
}

const SPECIAL_NAMES = { suspend: 'Suspend', foretell: 'Foretell: exile it face down', plot: 'Plot: exile it, to cast free on a later turn', faceUp: 'Turn face up' } as const;

/** Button text for a way to use the card. */
export function wayLabel(a: CardAction, def: CardDef | undefined): string {
  if (a.type === 'playLand') return 'Play land';
  const x = a.x !== undefined ? ` (X = ${a.x})` : '';
  if (a.type === 'activateAbility') {
    const ability = def?.activated?.[a.ability];
    const cost = ability ? abilityCostText(ability.cost) : '';
    return `${ability?.name || 'Activate ability'}${x}${cost ? ` — ${cost}` : ''}`;
  }
  const c = def?.cast;
  if (a.type === 'special') {
    const price = a.how === 'suspend' ? c?.suspend?.cost : a.how === 'foretell' ? '{2}' : a.how === 'plot' ? c?.plot : a.alt ? def?.manaCost ?? '' : priceText(c?.morph?.cost, c?.morph?.pay);
    return `${SPECIAL_NAMES[a.how]}${x}${price ? ` — ${price}` : ''}`;
  }
  let how = 'Cast';
  if (a.flashback) how = `Flashback ${c?.flashback ?? ''}`.trim();
  if (a.kicked) how = c?.alt ? `${c.alt.name} ${c.alt.cost}` : c?.buyback ? `Cast with buyback ${c.kicker ?? ''}` : `Cast kicked (+${c?.kicker ?? ''})`;
  if (a.way || a.extra?.length) how = `${namedWayLabel(a, c)}${a.kicked ? ', kicked' : ''}`;
  const modes = (a.modes ?? []).map((m) => c?.modes?.list[m]?.text ?? `mode ${m + 1}`).join('; ');
  return `${how}${x}${modes ? `: ${modes}` : ''}`;
}
