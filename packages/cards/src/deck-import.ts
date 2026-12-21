// Deck-list import: turns pasted text from Arena, MTGO, Moxfield, Archidekt, etc. into playable card ids.
import { CARDS_BY_ID } from './cards-by-id.js';
import { CATALOGUE } from './catalogue.generated.js';
import { CARD_NAME_ALIASES } from './aliases.generated.js';

export interface DeckImportProblem {
  /** The name as written in the pasted list. */
  name: string;
  count: number;
  /** 'unplayable': a real Magic card that this game cannot play yet. 'unknown': no card by that name. */
  reason: 'unplayable' | 'unknown';
}

export interface DeckImportResult {
  /** Main-deck card ids, one entry per copy. */
  cards: string[];
  /** Cards that could not be imported, merged by name. */
  problems: DeckImportProblem[];
  /** Cards skipped because they were in a sideboard, maybeboard, token or similar section. */
  skipped: number;
}

/** Fold a card name to a lookup key: no accents, straight quotes, lower case, single spaces. */
export function normalizeCardName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[Ææ]/g, 'ae')
    .replace(/[\u2018\u2019\u02bc`´]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

let playableByName: Map<string, string> | null = null;
let realNames: Map<string, string> | null = null;

/** Normalised playable card name -> card id. */
function playableIndex(): Map<string, string> {
  if (!playableByName) {
    playableByName = new Map();
    for (const d of Object.values(CARDS_BY_ID)) {
      const key = normalizeCardName(d.name);
      if (!playableByName.has(key)) playableByName.set(key, d.id);
    }
  }
  return playableByName;
}

/**
 * Every name a real card can be written under (full name, each face of a split or double-faced card,
 * and alternate printed names from Scryfall) -> normalised oracle name.
 */
function realNameIndex(): Map<string, string> {
  if (!realNames) {
    realNames = new Map();
    for (const e of CATALOGUE) {
      const full = normalizeCardName(e[1]);
      realNames.set(full, full);
      if (full.includes(' // ')) for (const face of full.split(' // ')) if (!realNames.has(face)) realNames.set(face, full);
    }
    for (const [alt, name] of Object.entries(CARD_NAME_ALIASES)) {
      const key = normalizeCardName(alt);
      if (!realNames.has(key)) realNames.set(key, normalizeCardName(name));
    }
  }
  return realNames;
}

/** Resolve a written card name to a playable id, or say whether it is a real card at all. */
function resolveName(written: string): { id?: string; real: boolean } {
  const playable = playableIndex();
  const real = realNameIndex();
  let key = normalizeCardName(written).replace(/\s+\/\s+/g, ' // ');
  const tryKey = (k: string): { id?: string; real: boolean } | null => {
    const direct = playable.get(k);
    if (direct) return { id: direct, real: true };
    const oracle = real.get(k);
    if (oracle) {
      const id = playable.get(oracle) ?? (oracle.includes(' // ') ? playable.get(oracle.split(' // ')[0]!) : undefined);
      return { id, real: true };
    }
    return null;
  };
  const hit = tryKey(key);
  if (hit) return hit;
  // MTG Arena rebalanced cards are exported as "A-Name"; fall back to the paper card.
  if (key.startsWith('a-')) {
    key = key.slice(2);
    const reb = tryKey(key);
    if (reb) return reb;
  }
  // "Front // Back" where only the front face is known, or the other way round.
  if (key.includes(' // ')) for (const face of key.split(' // ')) { const f = tryKey(face); if (f) return f; }
  return { real: false };
}

const MAIN_HEADERS = /^(deck|main ?deck|main ?board|main|commanders?|companions?|creatures?|lands?|spells?|instants?|sorcery|sorceries|artifacts?|enchantments?|planeswalkers?|battles?|other)$/;
const SIDE_HEADERS = /^(side ?board|side|maybe ?board|maybe|considering|tokens?(?: & extras)?|attractions?|stickers?|contraptions?)$/;
const META_LINE = /^(about|name|author|format|description|deck name|title)\b.*$/;

/** Strip export decorations: set codes, collector numbers, foil marks, tags and category notes. */
function cleanName(raw: string): string {
  let s = raw;
  s = s.replace(/\s+\^[^^]*\^/g, ''); // Archidekt colour tags ^Have,#37d67a^
  s = s.replace(/\s+\[[^\]]*\]/g, ''); // [Category] / [SET]
  s = s.replace(/\s+\*[A-Za-z]+\*/g, ''); // *F* *E* foil marks
  s = s.replace(/\s+#\S.*$/, ''); // Moxfield #tags
  s = s.replace(/\s+\([A-Za-z0-9_-]{2,8}\)(\s+[A-Za-z0-9★-]+)?.*$/, ''); // (M11) 149
  s = s.replace(/\s+<[^>]*>/g, ''); // <special> markers
  return s.trim();
}

interface ParsedLine { count: number; name: string; side: boolean }

function parseLine(line: string): ParsedLine | null {
  let s = line.trim();
  let side = false;
  const sb = /^sb:\s*/i.exec(s);
  if (sb) { side = true; s = s.slice(sb[0].length); }
  s = s.replace(/^[-*•]\s+/, ''); // bullet lists
  let count = 1;
  let m = /^(\d+)\s*[xX×]?\s*[,;\t ]\s*(.+)$/.exec(s) ?? /^(\d+)[xX×]\s*(.+)$/.exec(s);
  if (m) {
    count = Number(m[1]);
    s = m[2]!;
  } else if ((m = /^(.+?)\s+[xX×]\s*(\d+)$/.exec(s) ?? /^(.+?)\s+(\d+)[xX×]$/.exec(s))) {
    s = m[1]!;
    count = Number(m[2]);
  }
  const name = cleanName(s).replace(/^"(.*)"$/, '$1');
  if (!name) return null;
  return { count, name, side };
}

/**
 * Parse a pasted deck list. Understands "4 Lightning Bolt", "4x Lightning Bolt", "Lightning Bolt x4",
 * Arena/Moxfield set codes "(M11) 149", "Deck"/"Sideboard" headers, "SB:" lines and MTGO's
 * blank-line-before-sideboard layout. Sideboard cards are left out of the deck.
 */
export function parseDeckList(text: string): DeckImportResult {
  const byName = playableIndex();
  // Blocks separated by blank lines; each line tagged with its section.
  const blocks: { lines: ParsedLine[] }[] = [{ lines: [] }];
  let inSide = false;
  let sawHeader = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      if (blocks[blocks.length - 1]!.lines.length) blocks.push({ lines: [] });
      continue;
    }
    if (line.startsWith('#') || line.startsWith('//')) {
      // Comments are skipped, but "// Sideboard" still opens the sideboard.
      const c = normalizeCardName(line.replace(/^(#+|\/\/+)/, '')).replace(/[\s:]*\(?\d*\)?[\s:]*$/, '');
      if (SIDE_HEADERS.test(c)) { inSide = true; sawHeader = true; }
      else if (MAIN_HEADERS.test(c)) { inSide = false; sawHeader = true; }
      continue;
    }
    const full = normalizeCardName(line);
    if (!/^\d/.test(full) && !byName.has(full) && !realNameIndex().has(full)) {
      // "Sideboard", "Sideboard (15)", "Creatures: 24", "// Sideboard" style headers.
      const head = full.replace(/[\s:]*\(?\d*\)?[\s:]*$/, '');
      if (SIDE_HEADERS.test(head)) { inSide = true; sawHeader = true; continue; }
      if (MAIN_HEADERS.test(head)) { inSide = false; sawHeader = true; continue; }
      if (META_LINE.test(full) && /[:]/.test(full)) continue; // "Name: My Deck"
      if (full === 'about') continue;
    }
    const p = parseLine(line);
    if (!p) continue;
    if (inSide) p.side = true;
    blocks[blocks.length - 1]!.lines.push(p);
  }

  const all = blocks.flatMap((b) => b.lines);
  // MTGO / plain text: the sideboard is the last blank-line-separated block when the list runs past 60.
  const mainTotal = all.filter((l) => !l.side).reduce((n, l) => n + l.count, 0);
  const nonEmpty = blocks.filter((b) => b.lines.length);
  if (!sawHeader && mainTotal > 60 && nonEmpty.length >= 2) {
    const last = nonEmpty[nonEmpty.length - 1]!;
    const lastCount = last.lines.reduce((n, l) => n + l.count, 0);
    if (lastCount <= 15 && mainTotal - lastCount >= 40) for (const l of last.lines) l.side = true;
  }

  const cards: string[] = [];
  const problems = new Map<string, DeckImportProblem>();
  let skipped = 0;
  for (const l of all) {
    const n = Math.max(0, Math.min(l.count, 250));
    if (l.side) { skipped += n; continue; }
    const key = normalizeCardName(l.name);
    const found = CARDS_BY_ID[l.name] ? { id: l.name, real: true } : resolveName(l.name);
    const id = found.id;
    if (id) {
      for (let i = 0; i < n; i++) cards.push(id);
      continue;
    }
    const prev = problems.get(key);
    if (prev) prev.count += n;
    else problems.set(key, { name: l.name, count: n, reason: found.real ? 'unplayable' : 'unknown' });
  }
  return { cards, problems: [...problems.values()], skipped };
}

/** One-line summary of import problems for a toast or inline message. */
export function describeImportProblems(problems: DeckImportProblem[], max = 4): string {
  const parts: string[] = [];
  const unplayable = problems.filter((p) => p.reason === 'unplayable');
  const unknown = problems.filter((p) => p.reason === 'unknown');
  const list = (ps: DeckImportProblem[]) => {
    const shown = ps.slice(0, max).map((p) => p.name).join(', ');
    return ps.length > max ? `${shown} and ${ps.length - max} more` : shown;
  };
  if (unplayable.length) parts.push(`Not playable in this game yet: ${list(unplayable)}`);
  if (unknown.length) parts.push(`Card name not recognised: ${list(unknown)}`);
  return parts.join('. ');
}
