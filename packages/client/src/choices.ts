// Turning the flat list of legal actions for one card into steps: first how to use it, then each target.
import type { Action, CardDef } from '@magic-tcg/engine';

export type CardAction = Extract<Action, { type: 'playLand' | 'castSpell' | 'activateAbility' }>;

/** Everything the player may do with one card or permanent, wherever it is. */
export function actionsFor(legal: Action[], id: string): CardAction[] {
  return legal.filter((a): a is CardAction => (a.type === 'playLand' || a.type === 'castSpell') ? a.card === id : a.type === 'activateAbility' && a.permanent === id);
}

/** Identifies a way to use the card, ignoring targets. */
export function wayKey(a: CardAction): string {
  if (a.type === 'playLand') return 'land';
  if (a.type === 'activateAbility') return `ability ${a.ability} ${a.x ?? ''}`;
  return `cast ${a.modes?.join(',') ?? ''} ${a.x ?? ''} ${a.kicked ? 'k' : ''} ${a.flashback ? 'f' : ''}`;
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

const targetsOf = (a: CardAction): string[] => (a.type === 'playLand' ? [] : a.targets ?? []);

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
  if (cost.discardRandom) parts.push(cost.discardRandom === 1 ? 'discard a card at random' : `discard ${cost.discardRandom} cards at random`);
  if (cost.discardSelf) parts.push('discard this');
  if (cost.exileSelf) parts.push('exile this');
  if (cost.returnSelf) parts.push("return this to its owner's hand");
  if (cost.bounce?.exile) parts.push('exile a permanent');
  else if (cost.bounce) parts.push(cost.bounce.count === 1 ? 'return a permanent to hand' : `return ${cost.bounce.count} permanents to hand`);
  if (cost.exileCards) parts.push(cost.exileCards.count === 1 ? 'exile a card from your graveyard' : `exile ${cost.exileCards.count} cards from your graveyard`);
  return parts.join(', ');
}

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
  let how = 'Cast';
  if (a.flashback) how = `Flashback ${c?.flashback ?? ''}`.trim();
  if (a.kicked) how = c?.alt ? `${c.alt.name} ${c.alt.cost}` : c?.buyback ? `Cast with buyback ${c.kicker ?? ''}` : `Cast kicked (+${c?.kicker ?? ''})`;
  const modes = (a.modes ?? []).map((m) => c?.modes?.list[m]?.text ?? `mode ${m + 1}`).join('; ');
  return `${how}${x}${modes ? `: ${modes}` : ''}`;
}
