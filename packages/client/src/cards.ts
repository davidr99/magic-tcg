// Card lookup and presentation helpers for the Magic TCG client.
import {
  CARDS_BY_ID, CATALOGUE, CATALOGUE_BY_ID, CATALOGUE_SETS, LOCAL_IMAGE_ID_SET, RARITY_LABELS, STARTER_DECKS,
  catalogueImageId, catalogueImageUrl, catalogueKindByIndex, catalogueKindLabel, catalogueSetName, localCardImagePath,
  type CardDef, type CatalogueEntry, type CatalogueKind, type StarterDeck,
} from '@magic-tcg/cards';

export { STARTER_DECKS, CATALOGUE, CATALOGUE_BY_ID, CATALOGUE_SETS, catalogueImageUrl, catalogueImageId, catalogueKindByIndex, catalogueKindLabel, catalogueSetName };
export type { CardDef, CatalogueEntry, CatalogueKind, StarterDeck };

export function assetUrl(path: string): string {
  try {
    return new URL(path, document.baseURI).href;
  } catch {
    return path;
  }
}

export const CARD_BACK_URL = 'mtg/card-back.svg';

let serverProxyKnown: boolean | null = null;

/** True when the page was served by the Node game server (which offers a same-origin /img/<id> proxy). */
export function hasServerProxy(): boolean {
  if (serverProxyKnown === null) {
    try {
      serverProxyKnown = typeof document !== 'undefined' && !!document.querySelector('meta[name="mtg-server"]');
    } catch {
      serverProxyKnown = false;
    }
  }
  return serverProxyKnown;
}

/** Picture ids ending in this are the other side of a double-faced card. */
const BACK = '#back';
const frontOf = (cardId: string): string => cardId.replace(BACK, '');

/** Canonical image for a card: bundled local art for curated cards, then proxy or Scryfall CDN. */
export function cardImageUrl(cardId: string | undefined): string {
  if (!cardId) return '';
  if (cardId.endsWith(BACK)) return hasServerProxy() ? cardProxyImageUrl(cardId) : cardFallbackImageUrl(cardId);
  if (LOCAL_IMAGE_ID_SET.has(cardId)) return assetUrl(localCardImagePath(cardId));
  const entry = CATALOGUE_BY_ID[cardId];
  if (!entry || !cardImageId(entry)) return '';
  if (hasServerProxy()) return assetUrl(`img/${cardId}`);
  return catalogueImageUrl(entry, 'normal');
}

export function cardSmallImageUrl(cardId: string | undefined): string {
  if (!cardId) return '';
  if (LOCAL_IMAGE_ID_SET.has(cardId)) return assetUrl(localCardImagePath(cardId));
  const entry = CATALOGUE_BY_ID[cardId];
  return entry ? catalogueImageUrl(entry, 'small') : '';
}

export function cardFallbackImageUrl(cardId: string | undefined): string {
  if (!cardId) return '';
  const entry = CATALOGUE_BY_ID[frontOf(cardId)];
  if (entry && cardImageId(entry)) return catalogueImageUrl(entry, 'normal').replace('/front/', cardId.endsWith(BACK) ? '/back/' : '/front/');
  return '';
}

/** Same-origin image proxy offered by the Node server when the Scryfall CDN is unreachable from the browser. */
export function cardProxyImageUrl(cardId: string | undefined): string {
  if (!cardId) return '';
  const entry = CATALOGUE_BY_ID[frontOf(cardId)];
  if (!entry || !cardImageId(entry)) return '';
  return assetUrl(`img/${cardId.replace(BACK, '-back')}`);
}

/** Whether an error handler should try the same-origin proxy next (only for catalogue cards with a proxied image). */
export function cardProxyAvailable(cardId: string | undefined): boolean {
  const entry = cardId ? CATALOGUE_BY_ID[frontOf(cardId)] : undefined;
  return !!entry && !!cardImageId(entry);
}

function cardImageId(entry: CatalogueEntry): string {
  return catalogueImageId(entry);
}

export function getDef(cardId: string | undefined, extra?: Record<string, CardDef>): CardDef | undefined {
  if (!cardId) return undefined;
  return CARDS_BY_ID[cardId] ?? extra?.[cardId] ?? faceDefinition(cardId);
}

/** Other faces have ids like "<card id>#1". */
function faceDefinition(cardId: string): CardDef | undefined {
  const at = cardId.lastIndexOf('#');
  return at > 0 ? CARDS_BY_ID[cardId.slice(0, at)]?.faces?.[Number(cardId.slice(at + 1)) - 1] : undefined;
}

/** The other parts of a card worth showing next to this one (split cards and levels already show theirs in their text). */
export function otherParts(def: CardDef | undefined, extra?: Record<string, CardDef>): CardDef[] {
  if (!def) return [];
  const base = def.faceOf ? getDef(def.faceOf, extra) : def;
  if (!base?.faces || base.split || base.stages || base.faces[0]?.way === 'Prototype') return [];
  return def.faceOf ? [base] : base.faces;
}

/** Card whose picture stands for this one (copies and temporarily changed cards show the original's). */
export function pictureId(cardId: string, extra?: Record<string, CardDef>): string {
  return getDef(cardId, extra)?.art ?? cardId;
}

export function getCatalogueEntry(cardId: string | undefined): CatalogueEntry | undefined {
  return cardId ? CATALOGUE_BY_ID[cardId] : undefined;
}

/** Copies ("copy:<card>") and temporarily changed cards ("<card>~Bestow") are called what the card is called. */
function copiedName(cardId: string, extra?: Record<string, CardDef>): string | undefined {
  const own = cardId.replace(/^copy:/, '').replace(/~.*$/, '');
  return own === cardId ? undefined : getDef(own, extra)?.name;
}

export function cardName(cardId: string | undefined, extra?: Record<string, CardDef>): string {
  if (!cardId) return 'a card';
  if (cardId.startsWith('facedown')) return cardId === 'facedown:card' ? 'a face-down card' : 'a face-down creature';
  return getDef(cardId, extra)?.name ?? getCatalogueEntry(cardId)?.[1] ?? copiedName(cardId, extra) ?? 'Unknown card';
}

export function rarityLabel(entry: CatalogueEntry): string {
  return RARITY_LABELS[entry[3]] ?? 'Common';
}

export const COLOR_NAMES: Record<string, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };

export function colorsOfDef(def: CardDef | undefined): string[] {
  if (!def) return [];
  if (def.colors.length) return def.colors;
  // Colourless cards with coloured mana symbols in their cost (e.g. artifacts) are not coloured in Magic.
  return [];
}

/** CSS modifier for a card frame based on its colours. */
export function colorClass(colors: string[] | undefined, typeLine?: string): string {
  const cs = colors ?? [];
  if (cs.length === 0) {
    if (typeLine && /Land/i.test(typeLine)) return 'c-land';
    return 'c-artifact';
  }
  if (cs.length > 1) return 'c-gold';
  return `c-${cs[0]!.toLowerCase()}`;
}

/** Split a mana cost into symbol tokens (e.g. "{2}{R}{R}" -> ["2","R","R"]). */
export function manaSymbols(cost: string | null | undefined): string[] {
  if (!cost) return [];
  return [...cost.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!.toUpperCase());
}

export function splitTypeLine(typeLine: string): { types: string; subtypes: string } {
  const parts = typeLine.split(/\s+[—–-]\s+/);
  return { types: parts[0] ?? typeLine, subtypes: parts[1] ?? '' };
}

export function typeLineLabel(entry: CatalogueEntry): string {
  return entry[6] || catalogueKindLabel(catalogueKindByIndex(entry[4]));
}

/** Group a deck list (expanded ids) into rows sorted by type then name. */
export function deckSummary(cards: string[]): { id: string; name: string; count: number; group: string; manaValue: number }[] {
  const counts = new Map<string, number>();
  for (const c of cards) counts.set(c, (counts.get(c) ?? 0) + 1);
  const rows = [...counts].map(([id, count]) => {
    const def = CARDS_BY_ID[id];
    const entry = CATALOGUE_BY_ID[id];
    const type = def?.typeLine ?? entry?.[6] ?? '';
    const mv = def?.manaValue ?? 0;
    const group = /Land/i.test(type) ? 'Lands' : /Creature/i.test(type) ? 'Creatures' : /Planeswalker/i.test(type) ? 'Planeswalkers' : /Instant|Sorcery/i.test(type) ? 'Instants & Sorceries' : 'Artifacts & Enchantments';
    return { id, name: def?.name ?? entry?.[1] ?? 'Unknown card', count, group, manaValue: mv };
  });
  const order = ['Creatures', 'Instants & Sorceries', 'Artifacts & Enchantments', 'Planeswalkers', 'Lands'];
  return rows.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.manaValue - b.manaValue || a.name.localeCompare(b.name));
}

export const KEYWORD_LABELS: Record<string, string> = {
  flying: 'Flying', reach: 'Reach', vigilance: 'Vigilance', haste: 'Haste', trample: 'Trample',
  firstStrike: 'First strike', doubleStrike: 'Double strike', deathtouch: 'Deathtouch', lifelink: 'Lifelink',
  hexproof: 'Hexproof', shroud: 'Shroud', defender: 'Defender', menace: 'Menace', flash: 'Flash',
  indestructible: 'Indestructible', prowess: 'Prowess', unblockable: "Can't be blocked", cantBlock: "Can't block",
  cantAttack: "Can't attack", mustAttack: 'Attacks each combat if able', doesntUntap: "Doesn't untap", blocksOnlyFlying: 'Can block only fliers',
  unharmed: 'Damage to it is prevented', harmless: 'Damage it would deal is prevented',
  uncounterable: "Can't be countered", fear: 'Fear', intimidate: 'Intimidate', shadow: 'Shadow', horsemanship: 'Horsemanship', skulk: 'Skulk',
  changeling: 'Changeling', infect: 'Infect', wither: 'Wither', plainswalk: 'Plainswalk', islandwalk: 'Islandwalk', swampwalk: 'Swampwalk',
  mountainwalk: 'Mountainwalk', forestwalk: 'Forestwalk', proW: 'Protection from white', proU: 'Protection from blue',
  proB: 'Protection from black', proR: 'Protection from red', proG: 'Protection from green',
  noCombatDamage: 'Deals no combat damage', mustBlock: 'Blocks if able', mustBeBlocked: 'Must be blocked if able', lure: 'All creatures able to block it do so',
  flanking: 'Flanking', cantAttackAlone: "Can't attack alone", cantBlockAlone: "Can't block alone",
};

export const STEP_LABELS: Record<string, string> = {
  upkeep: 'Upkeep',
  draw: 'Draw step',
  main1: 'First main phase',
  beginCombat: 'Beginning of combat',
  declareAttackers: 'Declare attackers',
  declareBlockers: 'Declare blockers',
  combatDamage: 'Combat damage',
  endCombat: 'End of combat',
  main2: 'Second main phase',
  end: 'End step',
};
