// Readable names for keywords, including the ones that carry a parameter ("pro:{...}", "minBlockers:3").
import { KEYWORD_LABELS } from './cards';

const COLOUR: Record<string, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
const EXTRA: Record<string, string> = {
  ignoresDefender: 'Can attack despite defender', untapsEachTurn: 'Untaps in every untap step', noActivate: "Abilities can't be activated",
  cantCrew: "Can't crew Vehicles",
  noActivateNonMana: "Non-mana abilities can't be activated", cantAttackAlone: "Can't attack alone", cantBlockAlone: "Can't block alone",
  mustBlock: 'Blocks each combat if able', mustBeBlocked: 'Must be blocked if able', lure: 'All creatures able to block it do so',
  assignsToughness: 'Assigns damage equal to its toughness', umbraArmor: 'Umbra armour', exileIfDies: 'Exiled if it would die',
  mayStayTapped: 'May stay tapped', phasing: 'Phasing', banding: 'Banding', attacksAlone: 'Can only attack alone', cantRegen: "Can't be regenerated", noSpells: "Can't be the target of spells",
  attacksPlayer: 'Attacks the player if able', cantSacrifice: "Can't be sacrificed",
};

interface Q { t?: string[]; nt?: string[]; all?: string[]; st?: string[]; nst?: string[]; c?: string[]; nc?: string[]; mc?: boolean; mono?: boolean; k?: string; nk?: string; [key: string]: unknown }

/** A few words for a card query: "black creatures", "creatures with flying". */
function things(text: string): string {
  let q: Q;
  try { q = JSON.parse(text) as Q; } catch { return 'some cards'; }
  const known = new Set(['t', 'nt', 'all', 'st', 'c', 'nc', 'mc', 'mono', 'k', 'nk']);
  if (Object.keys(q).some((key) => !known.has(key))) return 'some creatures';
  const words = [
    ...(q.nc ?? []).map((c) => `non${COLOUR[c] ?? c}`), ...(q.nt ?? []).map((t) => `non${t}`), (q.c ?? []).map((c) => COLOUR[c] ?? c).join(' or '),
    q.mc ? 'multicoloured' : '', q.mono ? 'monocoloured' : '', (q.st ?? []).join(' or '), (q.all ?? []).join(' '), (q.t ?? []).map((t) => `${t}s`).join(' or '),
  ].filter(Boolean);
  if (!q.t && !q.st) words.push('sources');
  const label = (k: string): string => (KEYWORD_LABELS[k] ?? k).toLowerCase();
  return words.join(' ') + (q.k ? ` with ${label(q.k)}` : '') + (q.nk ? ` without ${label(q.nk)}` : '');
}

export function keywordLabel(k: string): string {
  const plain = KEYWORD_LABELS[k] ?? EXTRA[k];
  if (plain) return plain;
  const at = k.indexOf(':');
  if (at < 0) return k;
  const rest = k.slice(at + 1);
  switch (k.slice(0, at)) {
    case 'ward': return `Ward ${rest}`;
    case 'minBlockers': return `Blocked only by ${rest} or more creatures`;
    case 'maxBlockers': return `Blocked by at most ${rest} creature${rest === '1' ? '' : 's'}`;
    case 'pro': return `Protection from ${things(rest)}`;
    case 'hexfrom': return `Hexproof from ${things(rest)}`;
    case 'shroudfrom': return `Can't be the target of ${things(rest)}`;
    case 'cantBlock': return `Can't block ${things(rest)}`;
    case 'notBy': return `Can't be blocked by ${things(rest)}`;
    case 'onlyBy': return `Blocked only by ${things(rest)}`;
    case 'walk': return `Landwalk (${things(rest)})`;
    case 'moreBlocks': return Number(rest) > 50 ? 'Can block any number of creatures' : `Can block ${rest} additional creature${rest === '1' ? '' : 's'}`;
    case 'goaded': return 'Goaded';
    case 'attackWith': return 'Attacks only together with others';
    case 'blockWith': return 'Blocks only together with others';
    case 'lureBy': return `Blocked by ${things(rest)} if able`;
    case 'helps': return `Counts for more when it crews, saddles or stations (${rest.split('=')[0]!.replaceAll('+', ', ')})`;
    default: return k;
  }
}

const SHORT: Record<string, string> = {
  pro: 'Pro', hexfrom: 'Hex from', shroudfrom: 'Shroud from', cantBlock: "Can't block some", notBy: 'Evasive', onlyBy: 'Evasive', minBlockers: 'Evasive', maxBlockers: 'One blocker', walk: 'Landwalk', helps: 'Helper',
};

/** The same for the small badge on a card. */
export function keywordShort(k: string): string {
  const at = k.indexOf(':');
  if (at < 0) return EXTRA[k] ?? k;
  return SHORT[k.slice(0, at)] ?? keywordLabel(k);
}
