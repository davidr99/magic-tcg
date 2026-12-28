// Build the Magic TCG catalogue, curated playable cards and auto-converted playable cards
// from the Scryfall oracle-cards bulk file (JSONL gzip).
//
// Usage: node scripts/build-card-data.mjs [path-to-oracle-cards.jsonl.gz]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { makeParser } from './card-parser.mjs';
import { COST } from './parser-r2-mana.mjs';
import { isMultipart, makeMultipart } from './parser-multipart.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'packages', 'cards', 'src');
const DEFAULT_CACHE = path.join(ROOT, 'card-data-cache', 'oracle-cards.jsonl.gz');
const args = process.argv.slice(2);
const oracleArg = args.find((a) => !a.startsWith('--'));
const ORACLE_PATH = oracleArg ? path.resolve(oracleArg) : DEFAULT_CACHE;
if (!fs.existsSync(ORACLE_PATH)) {
  console.error(`Oracle bulk file not found: ${ORACLE_PATH}\nDownload it from https://api.scryfall.com/bulk-data (oracle_cards) into card-data-cache/oracle-cards.jsonl.gz`);
  process.exit(1);
}

const SKIP_LAYOUTS = new Set([
  'token', 'art_series', 'emblem', 'planar', 'scheme', 'vanguard', 'plane', 'phenomenon', 'conspiracy',
  'dungeon', 'double_faced_token', 'reversible_card', 'front_card',
]);
const BASIC_NAMES = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G', Wastes: 'C' };
const BASIC_SET_PREFERENCE = ['fdn', 'msc', 'soc', 'tdc', 'm21', 'm20', 'm19', 'xln', 'dom', 'm10', 'lea'];
const KEYWORD_WORDS = {
  'flying': 'flying', 'vigilance': 'vigilance', 'haste': 'haste', 'trample': 'trample', 'reach': 'reach',
  'first strike': 'firstStrike', 'double strike': 'doubleStrike', 'deathtouch': 'deathtouch', 'lifelink': 'lifelink',
  'hexproof': 'hexproof', 'defender': 'defender', 'menace': 'menace', 'flash': 'flash', 'indestructible': 'indestructible',
  'prowess': 'prowess',
};
const KEYWORD_TEXT = {
  flying: 'Flying', reach: 'Reach', vigilance: 'Vigilance', haste: 'Haste', trample: 'Trample',
  firstStrike: 'First strike', doubleStrike: 'Double strike', deathtouch: 'Deathtouch', lifelink: 'Lifelink',
  hexproof: 'Hexproof', shroud: 'Shroud', defender: 'Defender', menace: 'Menace', flash: 'Flash',
  indestructible: 'Indestructible', prowess: 'Prowess', unblockable: "Can't be blocked", cantBlock: "Can't block",
};
const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COLOR_WORDS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const COLORED_SYMBOL = /^(?:\{[WUBRGC]\})+$/;

function die(msg) { console.error(msg); process.exit(1); }
function parseNumberWord(w) {
  const s = w.toLowerCase();
  if (s in NUMBER_WORDS) return NUMBER_WORDS[s];
  if (/^\d+$/.test(s)) return Number(s);
  return null;
}
function computeManaValue(cost) {
  if (!cost) return 0;
  let mv = 0;
  for (const m of cost.matchAll(/\{([^}]+)\}/g)) {
    const sym = m[1].toUpperCase();
    if (/^\d+$/.test(sym)) mv += Number(sym);
    else if (/^2\//.test(sym)) mv += 2;
    else if (sym !== 'X') mv += 1;
  }
  return mv;
}
function parseTypeLine(tl) {
  const text = (tl || '').trim();
  const [left, right = ''] = text.split(/\s+[—–-]\s+/);
  const words = left.split(/\s+/).filter(Boolean);
  const supertypes = [];
  const cardTypes = [];
  for (const w of words) {
    const lw = w.toLowerCase();
    if (['basic', 'legendary', 'snow', 'world', 'ongoing', 'host', 'elite'].includes(lw)) supertypes.push(lw);
    else if (['land', 'creature', 'artifact', 'enchantment', 'instant', 'sorcery', 'planeswalker', 'battle', 'kindred', 'tribal', 'conspiracy', 'scheme', 'plane', 'phenomenon', 'vanguard', 'dungeon'].includes(lw)) cardTypes.push(lw);
  }
  const subtypes = right.split(/\s+/).filter(Boolean);
  return { supertypes, cardTypes, subtypes };
}
function stripReminder(text) {
  let out = text || '';
  // Remove parenthesised reminder text (repeat to handle rare nested cases).
  for (let i = 0; i < 3; i++) out = out.replace(/\([^()]*\)/g, ' ');
  return out;
}
function nameToSelf(text, name, selfWord) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(escaped, 'g'), selfWord);
}
function cardImageId(c) {
  const url = c.image_uris?.normal ?? c.card_faces?.find((f) => f.image_uris?.normal)?.image_uris?.normal ?? '';
  if (!url) return 'none';
  const m = url.match(/\/([0-9a-f-]{36})\.jpg/i);
  if (!m) return 'none';
  return m[1] === c.id ? '' : m[1];
}
function rarityIndex(r) {
  if (r === 'mythic') return 3;
  if (r === 'rare') return 2;
  if (r === 'uncommon') return 1;
  return 0;
}
function kindIndex(typeLine) {
  const tl = typeLine || '';
  if (/Planeswalker/i.test(tl)) return 4;
  if (/Creature/i.test(tl)) return 0;
  if (/Land/i.test(tl)) return 3;
  if (/Instant|Sorcery/i.test(tl)) return 1;
  if (/Artifact|Enchantment/i.test(tl)) return 2;
  return 5;
}
function cardText(c) {
  if (c.oracle_text) return c.oracle_text;
  if (c.card_faces) {
    const parts = c.card_faces.map((f) => f.oracle_text || '').filter(Boolean);
    if (parts.length) return parts.join('\n//\n');
  }
  return '';
}
function cardManaCost(c) {
  return c.mana_cost || c.card_faces?.[0]?.mana_cost || '';
}
function cardColors(c) {
  return c.colors || c.card_faces?.[0]?.colors || [];
}

async function loadOracle() {
  const cards = [];
  const rl = readline.createInterface({ input: fs.createReadStream(ORACLE_PATH).pipe(zlib.createGunzip()) });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try { cards.push(JSON.parse(line)); } catch { /* ignore bad line */ }
  }
  return cards;
}

function manaColorsFromText(text) {
  let t = text.trim().replace(/\.$/, '').trim().toLowerCase();
  if (!t.startsWith('add ')) return null;
  t = t.slice(4).trim();
  if (t === 'one mana of any color' || t === 'one mana of any type') return ['any'];
  // e.g. "{w}", "{w} or {u}", "{w}, {u}, or {b}", "{c}"
  const parts = t.split(/\s*(?:,|or)\s*/).filter(Boolean);
  const colors = [];
  for (const p of parts) {
    const m = p.match(/^\{([wubrgc])\}$/i);
    if (!m) return null;
    colors.push(m[1].toUpperCase());
  }
  return colors.length ? colors : null;
}

function parseKeywordGain(text) {
  const parts = text.toLowerCase().split(/\s*(?:,| and )\s*/).filter(Boolean);
  const kws = [];
  for (const p of parts) {
    const w = p.trim();
    if (w in KEYWORD_WORDS) kws.push(KEYWORD_WORDS[w]);
    else return null;
  }
  return kws.length ? kws : null;
}

// ---------------------------------------------------------------------------
// Auto-conversion: creatures
// ---------------------------------------------------------------------------

function convertCreature(card, parsed, meta) {
  const power = /^-?\d+$/.test(card.power ?? '') ? Number(card.power) : null;
  const toughness = /^-?\d+$/.test(card.toughness ?? '') ? Number(card.toughness) : null;
  if (power === null || toughness === null) return null;
  if (parsed.cardTypes.includes('land')) return null;
  if (parsed.cardTypes.some((t) => t !== 'creature' && !['artifact', 'enchantment'].includes(t))) return null;

  let raw = stripReminder(cardText(card)).replace(/\r/g, '');
  raw = nameToSelf(raw, card.name, 'this creature');
  raw = raw.replace(/enters the battlefield/gi, 'enters');
  const lines = raw.split('\n').map((l) => l.trim()).filter((l) => l && l !== '.');
  const keywords = new Set();
  let mana = null;
  let entersTapped = false;
  const etb = [];
  const dies = [];
  const attackTrigger = [];

  for (const line0 of lines) {
    const line = line0.replace(/\.$/, '').trim();
    const low = line.toLowerCase();
    // One or more keywords on a line (e.g. "Flying, vigilance" / "Flying, first strike").
    const parts = line.split(/,\s*/).map((p) => p.trim().toLowerCase());
    if (parts.length > 0 && parts.every((p) => p in KEYWORD_WORDS)) {
      for (const p of parts) keywords.add(KEYWORD_WORDS[p]);
      continue;
    }
    // Mana ability.
    const manaMatch = low.match(/^\{t\}: (add .+)$/i);
    if (manaMatch) {
      if (mana) return null;
      const colors = manaColorsFromText(manaMatch[1]);
      if (!colors) return null;
      mana = { colors };
      continue;
    }
    if (/^this creature can't be blocked$/i.test(line)) { keywords.add('unblockable'); continue; }
    if (/^this creature can't block$/i.test(line)) { keywords.add('cantBlock'); continue; }
    if (/^this creature enters tapped$/i.test(line)) { entersTapped = true; continue; }
    let m;
    if ((m = line.match(/^when this creature enters, draw a card$/i))) { etb.push({ kind: 'draw', player: 'you', count: 1 }); continue; }
    if ((m = line.match(/^when this creature enters, you gain (\d+) life$/i))) { etb.push({ kind: 'gainLife', player: 'you', amount: Number(m[1]) }); continue; }
    if ((m = line.match(/^when this creature dies, draw a card$/i))) { dies.push({ kind: 'draw', player: 'you', count: 1 }); continue; }
    if ((m = line.match(/^whenever this creature attacks, it gets \+(\d+)\/\+(\d+) until end of turn$/i))) {
      attackTrigger.push({ kind: 'pump', target: 'self', power: Number(m[1]), toughness: Number(m[2]) });
      continue;
    }
    // Unknown line: not auto-convertible.
    return null;
  }

  const def = {
    ...meta,
    keywords: [...keywords],
    ...(power !== null ? { power, toughness } : {}),
    ...(mana ? { mana } : {}),
    ...(entersTapped ? { entersTapped: true } : {}),
    ...(etb.length ? { etb } : {}),
    ...(dies.length ? { dies } : {}),
    ...(attackTrigger.length ? { attackTrigger } : {}),
    autoConverted: true,
  };
  return def;
}

// ---------------------------------------------------------------------------
// Auto-conversion: spells (instants & sorceries)
// ---------------------------------------------------------------------------

function parseSpellLine(lineRaw) {
  const line = lineRaw.replace(/\.$/, '').trim();
  const low = line.toLowerCase();
  let m;
  // Damage to any target / player / creature / each creature / each opponent.
  if ((m = low.match(/^(?:~ deals?|deal) (\d+) damage to any target$/i))) {
    return { targets: ['anyTarget'], effects: [{ kind: 'damage', target: 'chosen0', amount: Number(m[1]) }] };
  }
  if ((m = low.match(/^(?:~ deals?|deal) (\d+) damage to target creature or player$/i))) {
    return { targets: ['anyTarget'], effects: [{ kind: 'damage', target: 'chosen0', amount: Number(m[1]) }] };
  }
  if ((m = low.match(/^(?:~ deals?|deal) (\d+) damage to target creature$/i))) {
    return { targets: ['creature'], effects: [{ kind: 'damage', target: 'chosen0', amount: Number(m[1]) }] };
  }
  if ((m = low.match(/^(?:~ deals?|deal) (\d+) damage to target (?:player|opponent)$/i))) {
    const isOpp = /target opponent/.test(low);
    return { targets: [isOpp ? 'opponent' : 'player'], effects: [{ kind: 'damage', target: 'chosen0', amount: Number(m[1]) }] };
  }
  if ((m = low.match(/^~ deals (\d+) damage to each creature$/i))) {
    return { targets: [], effects: [{ kind: 'damage', target: 'eachCreature', amount: Number(m[1]) }] };
  }
  if ((m = low.match(/^~ deals (\d+) damage to each opponent$/i))) {
    return { targets: [], effects: [{ kind: 'damage', target: 'eachOpponent', amount: Number(m[1]) }] };
  }
  if ((m = low.match(/^~ deals (\d+) damage to target player$/i))) {
    return { targets: ['player'], effects: [{ kind: 'damage', target: 'chosen0', amount: Number(m[1]) }] };
  }
  // Pump spells.
  if ((m = low.match(/^target creature gets \+(\d+)\/\+(\d+) until end of turn$/i))) {
    return { targets: ['creature'], effects: [{ kind: 'pump', target: 'chosen0', power: Number(m[1]), toughness: Number(m[2]) }] };
  }
  if ((m = low.match(/^target creature gets -(\d+)\/-(\d+) until end of turn$/i))) {
    return { targets: ['creature'], effects: [{ kind: 'pump', target: 'chosen0', power: -Number(m[1]), toughness: -Number(m[2]) }] };
  }
  if ((m = low.match(/^target creature gets \+(\d+)\/\+(\d+) and gains (.+) until end of turn$/i))) {
    const kws = parseKeywordGain(m[3]);
    if (!kws) return null;
    return { targets: ['creature'], effects: [{ kind: 'pump', target: 'chosen0', power: Number(m[1]), toughness: Number(m[2]), keywords: kws }] };
  }
  // Destroy / exile.
  const destroyKinds = [
    [/^destroy target nonartifact,? nonblack creature$/i, 'nonartifactNonblackCreature'],
    [/^destroy target nonblack creature$/i, 'nonblackCreature'],
    [/^destroy target nonartifact creature$/i, 'nonartifactCreature'],
    [/^destroy target creature$/i, 'creature'],
    [/^destroy target artifact or enchantment$/i, 'artifactOrEnchantment'],
    [/^destroy target artifact$/i, 'artifact'],
    [/^destroy target enchantment$/i, 'enchantment'],
    [/^destroy target land$/i, 'land'],
    [/^destroy target permanent$/i, 'permanent'],
  ];
  for (const [re, kind] of destroyKinds) {
    if (re.test(low)) return { targets: [kind], effects: [{ kind: 'destroy', target: 'chosen0' }] };
  }
  const exileKinds = [
    [/^exile target nonblack creature$/i, 'nonblackCreature'],
    [/^exile target creature$/i, 'creature'],
    [/^exile target artifact or enchantment$/i, 'artifactOrEnchantment'],
    [/^exile target artifact$/i, 'artifact'],
    [/^exile target enchantment$/i, 'enchantment'],
  ];
  for (const [re, kind] of exileKinds) {
    if (re.test(low)) return { targets: [kind], effects: [{ kind: 'exile', target: 'chosen0' }] };
  }
  // Counterspells.
  if (/^counter target spell$/i.test(low)) return { targets: ['spell'], effects: [{ kind: 'counterSpell', target: 'chosen0' }] };
  if (/^counter target creature spell$/i.test(low)) return { targets: ['creatureSpell'], effects: [{ kind: 'counterSpell', target: 'chosen0' }] };
  if (/^counter target noncreature spell$/i.test(low)) return { targets: ['noncreatureSpell'], effects: [{ kind: 'counterSpell', target: 'chosen0' }] };
  if ((m = low.match(/^counter target spell unless its controller pays \{(\d+)\}$/i))) {
    return { targets: ['spell'], effects: [{ kind: 'counterUnlessPay', target: 'chosen0', amount: Number(m[1]) }] };
  }
  // Draw.
  if ((m = low.match(/^draw (a|an|one|two|three|four|five|six|seven|\d+) cards?$/i))) {
    const n = parseNumberWord(m[1]);
    if (n === null) return null;
    return { targets: [], effects: [{ kind: 'draw', player: 'you', count: n }] };
  }
  if ((m = low.match(/^target player draws (a|an|one|two|three|four|five|six|seven|\d+) cards?$/i))) {
    const n = parseNumberWord(m[1]);
    if (n === null) return null;
    return { targets: ['player'], effects: [{ kind: 'draw', player: 'chosen0', count: n }] };
  }
  if ((m = low.match(/^target player draws (a|an|one|two|three|four|five|six|seven|\d+) cards? and loses (\d+) life$/i))) {
    const n = parseNumberWord(m[1]);
    if (n === null) return null;
    return { targets: ['player'], effects: [{ kind: 'draw', player: 'chosen0', count: n }, { kind: 'loseLife', player: 'chosen0', amount: Number(m[2]) }] };
  }
  if (/^each player draws a card$/i.test(low)) return { targets: [], effects: [{ kind: 'draw', player: 'eachPlayer', count: 1 }] };
  // Life.
  if ((m = low.match(/^you gain (\d+) life$/i))) return { targets: [], effects: [{ kind: 'gainLife', player: 'you', amount: Number(m[1]) }] };
  if ((m = low.match(/^target player gains (\d+) life$/i))) return { targets: ['player'], effects: [{ kind: 'gainLife', player: 'chosen0', amount: Number(m[1]) }] };
  if ((m = low.match(/^target opponent loses (\d+) life$/i))) return { targets: ['opponent'], effects: [{ kind: 'loseLife', player: 'chosen0', amount: Number(m[1]) }] };
  if ((m = low.match(/^you gain (\d+) life and draw a card$/i))) {
    return { targets: [], effects: [{ kind: 'gainLife', player: 'you', amount: Number(m[1]) }, { kind: 'draw', player: 'you', count: 1 }] };
  }
  // Bounce.
  const bounceKinds = [
    [/^return target creature to its owner's hand$/i, 'creature'],
    [/^return target creature you control to its owner's hand$/i, 'creatureYouControl'],
    [/^return target nonland permanent to its owner's hand$/i, 'nonlandPermanent'],
    [/^return target artifact or enchantment to its owner's hand$/i, 'artifactOrEnchantment'],
  ];
  for (const [re, kind] of bounceKinds) {
    if (re.test(low)) return { targets: [kind], effects: [{ kind: 'returnToHand', target: 'chosen0' }] };
  }
  // Discard.
  if ((m = low.match(/^target (player|opponent) discards (a|an|one|two|three|four|\d+) cards?$/i))) {
    const n = parseNumberWord(m[2]);
    if (n === null) return null;
    const isOpp = m[1].toLowerCase() === 'opponent';
    return { targets: [isOpp ? 'opponent' : 'player'], effects: [{ kind: 'discard', player: 'chosen0', count: n }] };
  }
  // Tap / untap.
  if (/^tap target creature$/i.test(low)) return { targets: ['creature'], effects: [{ kind: 'tap', target: 'chosen0' }] };
  if (/^untap target creature$/i.test(low)) return { targets: ['creature'], effects: [{ kind: 'untap', target: 'chosen0' }] };
  // Scry / mill.
  if ((m = low.match(/^scry (\d+)$/i))) return { targets: [], effects: [{ kind: 'scry', player: 'you', count: Number(m[1]) }] };
  if ((m = low.match(/^scry (\d+), then draw a card$/i))) {
    return { targets: [], effects: [{ kind: 'scry', player: 'you', count: Number(m[1]) }, { kind: 'draw', player: 'you', count: 1 }] };
  }
  if ((m = low.match(/^target (player|opponent) mills (a|an|one|two|three|four|five|\d+) cards?$/i))) {
    const n = parseNumberWord(m[2]);
    if (n === null) return null;
    return { targets: [m[1].toLowerCase() === 'opponent' ? 'opponent' : 'player'], effects: [{ kind: 'mill', player: 'chosen0', count: n }] };
  }
  // Rampant Growth-style land search.
  if (/^search your library for a basic land card, put (?:that card|it) onto the battlefield tapped, then shuffle$/i.test(low)) {
    return { targets: [], effects: [{ kind: 'searchLand', count: 1, tapped: true }] };
  }
  // Token creation: "Create a 1/1 white Soldier creature token." / "Create two 1/1 blue Drake creature tokens with flying."
  // Also handles multi-colour ("red and green Satyr") and artifact tokens ("colorless Servo artifact creature tokens").
  if ((m = line.match(/^create (a|an|one|two|three|four|five|\d+) (\d+)\/(\d+) ((?:white|blue|black|red|green|colorless)(?: and (?:white|blue|black|red|green))?) ([A-Za-z][A-Za-z -]*?) creature tokens?(?: with ([a-z ,]+))?$/i))) {
    const n = parseNumberWord(m[1]);
    if (n === null) return null;
    const colorWords = m[4].toLowerCase().split(/\s+and\s+/).map((w) => w.trim());
    let colors;
    if (colorWords.length === 1 && colorWords[0] === 'colorless') {
      colors = [];
    } else {
      colors = colorWords.map((w) => COLOR_WORDS[w]);
      if (colors.some((c) => !c)) return null;
    }
    const words = m[5].trim().split(/\s+/).filter(Boolean);
    const artifact = words.some((w) => w.toLowerCase() === 'artifact');
    const subtypes = words.filter((w) => w.toLowerCase() !== 'artifact');
    if (subtypes.length === 0 && !artifact) return null;
    let keywords;
    if (m[6]) {
      keywords = parseKeywordGain(m[6]);
      if (!keywords) return null;
    }
    return {
      targets: [],
      effects: [{
        kind: 'createTokens', count: n, power: Number(m[2]), toughness: Number(m[3]), colors, subtypes,
        ...(artifact ? { artifact: true } : {}), ...(keywords ? { keywords } : {}),
      }],
    };
  }
  return null;
}

function convertSpell(card, parsed, meta) {
  if (!(parsed.cardTypes.includes('instant') || parsed.cardTypes.includes('sorcery'))) return null;
  if (parsed.cardTypes.includes('creature')) return null;
  if (parsed.cardTypes.some((t) => !['instant', 'sorcery'].includes(t))) return null;
  let raw = stripReminder(cardText(card)).replace(/\r/g, '');
  raw = nameToSelf(raw, card.name, '~');
  // Handle Swords to Plowshares style two-sentence line.
  const flat = raw.replace(/\s+/g, ' ').trim();
  if (/^exile target creature\. its controller gains life equal to its power\.?$/i.test(flat)) {
    return { ...meta, targets: [{ for: 'spell', kind: 'creature' }], spellEffects: [{ kind: 'exile', target: 'chosen0', controllerGainsLife: true }], autoConverted: true };
  }
  if (/^exile target creature\. its controller gains life equal to its toughness\.?$/i.test(flat)) {
    // Engine's exile-with-life uses power; skip toughness variants.
    return null;
  }
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;
  const effects = [];
  const targets = [];
  for (const line of lines) {
    const res = parseSpellLine(line);
    if (!res) return null;
    if (res.targets.length > 0) {
      // Each targeted sentence gets its own target slot: chosen0, chosen1, chosen2, ...
      const lineEffects = res.targets.length === 1
        ? JSON.parse(JSON.stringify(res.effects).replace(/"chosen0"/g, `"chosen${targets.length}"`))
        : res.effects;
      for (const t of res.targets) targets.push({ for: 'spell', kind: t });
      effects.push(...lineEffects);
    } else {
      effects.push(...res.effects);
    }
  }
  if (!effects.length) return null;
  return {
    ...meta,
    ...(targets.length ? { targets } : {}),
    spellEffects: effects,
    autoConverted: true,
  };
}

// ---------------------------------------------------------------------------
// Auto-conversion: lands
// ---------------------------------------------------------------------------

function convertLand(card, parsed, meta) {
  if (!parsed.cardTypes.includes('land')) return null;
  if (parsed.cardTypes.includes('creature')) return null;
  if (parsed.cardTypes.length !== 1) return null;
  if (meta.manaCost) return null;
  // Basic lands with a supported name.
  if (parsed.supertypes.includes('basic')) {
    const color = BASIC_NAMES[card.name];
    if (!color) return null;
    return { ...meta, mana: { colors: [color] }, autoConverted: true };
  }
  let raw = stripReminder(cardText(card)).replace(/\r/g, '');
  raw = nameToSelf(raw, card.name, 'this land');
  raw = raw.replace(/enters the battlefield/gi, 'enters');
  const lines = raw.split('\n').map((l) => l.trim()).filter((l) => l && l !== '.');
  if (lines.length === 0) return null;
  let entersTapped = false;
  let mana = null;
  const etb = [];
  let activated = null;
  for (const line0 of lines) {
    const line = line0.replace(/\.$/, '').trim();
    const low = line.toLowerCase();
    let m;
    if (/^this land enters tapped$/i.test(line)) { entersTapped = true; continue; }
    if ((m = line.match(/^when this land enters, you gain (\d+) life$/i))) { etb.push({ kind: 'gainLife', player: 'you', amount: Number(m[1]) }); continue; }
    if ((m = low.match(/^\{t\}: (add .+)$/i))) {
      if (mana) return null;
      const colors = manaColorsFromText(m[1]);
      if (!colors) return null;
      mana = { colors };
      continue;
    }
    if (/^\{t\}, sacrifice this land: search your library for a basic land card, put (?:it|that card) onto the battlefield tapped, then shuffle$/i.test(low)) {
      if (activated) return null;
      activated = [{ name: 'Search for a basic land', cost: { tap: true, sacrifice: true }, effects: [{ kind: 'searchLand', count: 1, tapped: true }] }];
      continue;
    }
    return null;
  }
  if (!mana && !activated) return null;
  return {
    ...meta,
    ...(mana ? { mana } : {}),
    ...(entersTapped ? { entersTapped: true } : {}),
    ...(etb.length ? { etb } : {}),
    ...(activated ? { activated } : {}),
    autoConverted: true,
  };
}

// ---------------------------------------------------------------------------
// Main build
// ---------------------------------------------------------------------------

const oracle = await loadOracle();
console.log(`Loaded ${oracle.length} oracle cards`);
/**
 * Only cards of the regular game: known to Vintage or Commander (legal, restricted or banned there). Leaves out
 * Un-set and acorn cards, Arena-only (Alchemy) cards and playtest cards. Do not go by `digital` or `games` alone:
 * they describe the printing Scryfall picked, which for some paper cards is an online one.
 * Cards that were not out yet when the bulk file was downloaded are legal nowhere, so they are let through.
 */
const DATA_DATE = fs.statSync(ORACLE_PATH).mtime.toISOString().slice(0, 10);
function isRegularCard(c) {
  if (['vintage', 'commander'].some((f) => (c.legalities?.[f] ?? 'not_legal') !== 'not_legal')) return true;
  const odd = ['funny', 'alchemy'].includes(c.set_type) || c.border_color === 'silver' || c.security_stamp === 'acorn' || !c.games?.includes('paper');
  return !odd && (c.released_at || '') > DATA_DATE;
}
const deckCards = oracle.filter((c) => !SKIP_LAYOUTS.has(c.layout) && c.lang === 'en');
const filtered = deckCards.filter(isRegularCard);
console.log(`Left out ${deckCards.length - filtered.length} cards that are not part of the regular game`);

// Sets present in the filtered catalogue, sorted by release date ascending.
const setMap = new Map();
for (const c of filtered) {
  if (!setMap.has(c.set)) setMap.set(c.set, { id: c.set, name: c.set_name, code: c.set.toUpperCase(), series: '', releaseDate: c.released_at || '' });
}
const sets = [...setMap.values()].sort((a, b) => a.releaseDate.localeCompare(b.releaseDate) || a.name.localeCompare(b.name));
const setIndex = new Map(sets.map((s, i) => [s.id, i]));

const catalogue = [];
const byId = new Map();
for (const c of filtered) {
  const entry = [
    c.id, c.name, setIndex.get(c.set) ?? 0, rarityIndex(c.rarity), kindIndex(c.type_line), 0,
    c.type_line || '', cardManaCost(c), cardText(c), c.power ?? '', c.toughness ?? '', cardImageId(c),
  ];
  catalogue.push(entry);
  byId.set(c.id, { card: c, entry });
}

// Canonical card for each name (used for curated/deck/auto definitions).
const canonical = new Map();
const byName = new Map();
for (const c of filtered) {
  if (!byName.has(c.name)) byName.set(c.name, []);
  byName.get(c.name).push(c);
}
function preferCard(name, list) {
  const normals = list.filter((c) => c.layout === 'normal' && cardImageId(c) !== 'none');
  const pool = normals.length ? normals : list;
  if (BASIC_NAMES[name]) {
    for (const pref of BASIC_SET_PREFERENCE) {
      const found = pool.find((c) => c.set === pref);
      if (found) return found;
    }
  }
  return [...pool].sort((a, b) => (b.released_at || '').localeCompare(a.released_at || ''))[0];
}
for (const [name, list] of byName) {
  const c = preferCard(name, list);
  canonical.set(name, c);
}

const curatedData = JSON.parse(fs.readFileSync(path.join(SRC_DIR, 'curated-data.json'), 'utf8'));
const curatedNames = new Set(curatedData.cards.map((c) => c.name));
const curatedIds = new Map();

function baseMeta(c, parsed) {
  const cost = cardManaCost(c);
  return {
    id: c.id, name: c.name, manaCost: cost || null, manaValue: computeManaValue(cost),
    colors: [...cardColors(c)], typeLine: c.type_line || '',
    cardTypes: [...parsed.cardTypes], supertypes: [...parsed.supertypes], subtypes: [...parsed.subtypes],
    keywords: [], oracleText: cardText(c), rarity: c.rarity,
    ...(c.power && /^-?\d+$/.test(c.power) ? { power: Number(c.power) } : {}),
    ...(c.toughness && /^-?\d+$/.test(c.toughness) ? { toughness: Number(c.toughness) } : {}),
    ...(c.loyalty && /^(?:\d+|X)$/.test(c.loyalty) ? { loyalty: c.loyalty === 'X' ? 'X' : Number(c.loyalty) } : {}),
  };
}

const curatedCards = [];
for (const spec of curatedData.cards) {
  const c = canonical.get(spec.name);
  if (!c) die(`Curated card not found in Scryfall oracle data: "${spec.name}"`);
  const parsed = parseTypeLine(c.type_line);
  const meta = baseMeta(c, parsed);
  const def = {
    ...meta,
    keywords: spec.keywords ?? [],
    ...(spec.mana ? { mana: spec.mana } : {}),
    ...(spec.entersTapped ? { entersTapped: true } : {}),
    ...(spec.targets ? { targets: spec.targets } : {}),
    ...(spec.spellEffects ? { spellEffects: spec.spellEffects } : {}),
    ...(spec.etb ? { etb: spec.etb } : {}),
    ...(spec.dies ? { dies: spec.dies } : {}),
    ...(spec.attackTrigger ? { attackTrigger: spec.attackTrigger } : {}),
    ...(spec.spellCastTrigger ? { spellCastTrigger: spec.spellCastTrigger } : {}),
    ...(spec.lifeGainTrigger ? { lifeGainTrigger: spec.lifeGainTrigger } : {}),
    ...(spec.landfallTrigger ? { landfallTrigger: spec.landfallTrigger } : {}),
    ...(spec.static ? { static: spec.static } : {}),
    ...(spec.activated ? { activated: spec.activated } : {}),
  };
  curatedCards.push(def);
  curatedIds.set(spec.name, c.id);
  const ref = byId.get(c.id);
  if (ref) ref.entry[5] = 1;
}

// Auto-converted cards from canonical entries not curated by name.
const autoCards = [];
const allSubtypes = new Set();
for (const c of canonical.values()) if (c.layout === 'normal' || isMultipart(c)) for (const f of c.card_faces ?? [c]) for (const st of parseTypeLine(f.type_line).subtypes) allSubtypes.add(st);
const parser = makeParser(allSubtypes);
const multipart = makeMultipart(parser, { parseTypeLine, computeManaValue, stripReminder });
/** "Create a Black Lotus token": the token is another printed card. */
const byLowerName = new Map([...canonical.values()].filter((c) => c.layout === 'normal').map((c) => [c.name.toLowerCase(), c]));
parser.setCards((name) => { const c = byLowerName.get(name); return c ? { card: c, meta: baseMeta(c, parseTypeLine(c.type_line)), text: stripReminder(cardText(c)) } : null; });
/** First line of text that stopped each rejected card, for --rejected. */
const rejectedLines = [];
const autoStats = { parsed: 0, creature: 0, spell: 0, land: 0 };
const autoRejected = { creature: 0, spell: 0, land: 0 };
for (const [name, c] of canonical) {
  if (curatedNames.has(name)) continue;
  if (c.layout !== 'normal' && !isMultipart(c)) { rejectedLines.push([name, '@layout ' + c.layout]); continue; }

  if (isMultipart(c)) {
    const def = multipart.convert(c);
    if (!def) { rejectedLines.push([name, multipart.rejected]); continue; }
    autoStats.multipart = (autoStats.multipart ?? 0) + 1;
    autoCards.push(def);
    byId.get(c.id).entry[5] = 1;
    continue;
  }
  const parsed = parseTypeLine(c.type_line);
  const meta = baseMeta(c, parsed);
  // Mana cost must use only supported symbols (no phyrexian, snow or {2/W} hybrid).
  const cost = meta.manaCost;
  if (cost && !COST.test(cost)) { rejectedLines.push([name, `@cost ${cost}`]); continue; }
  const simpleCost = !cost || /^(?:\{[WUBRGC0-9]+\})+$/.test(cost);
  if (parsed.cardTypes.length === 0) { rejectedLines.push([name, '@no type']); continue; }
  let def = null;
  if (!simpleCost || /\bprowess, prowess\b/i.test(c.oracle_text ?? '')) { /* only the clause parser handles these */ } else if (parsed.cardTypes.includes('creature')) {
    def = convertCreature(c, parsed, meta);
    if (def) autoStats.creature++; else autoRejected.creature++;
  } else if (parsed.cardTypes.includes('instant') || parsed.cardTypes.includes('sorcery')) {
    def = convertSpell(c, parsed, meta);
    if (def) autoStats.spell++; else autoRejected.spell++;
  } else if (parsed.cardTypes.includes('land')) {
    def = convertLand(c, parsed, meta);
    if (def) autoStats.land++; else autoRejected.land++;
  }
  if (!def) {
    def = parser.convert(c, meta, stripReminder(cardText(c)));
    if (def) autoStats.parsed++;
    else rejectedLines.push([name, parser.rejected]);
  }
  if (!def) continue;
  autoCards.push(def);
  const ref = byId.get(c.id);
  if (ref) ref.entry[5] = 1;
}

// Starter decks expanded to card ids.
const starterDecks = [];
for (const d of curatedData.decks) {
  const cards = [];
  for (const [name, count] of Object.entries(d.cards)) {
    const c = canonical.get(name);
    if (!c) die(`Deck card not found in Scryfall oracle data: "${name}"`);
    const entry = byId.get(c.id)?.entry;
    if (!entry || entry[5] !== 1) die(`Deck card "${name}" is not playable`);
    for (let i = 0; i < count; i++) cards.push(c.id);
  }
  if (cards.length !== 60) die(`Starter deck ${d.id} has ${cards.length} cards (need 60)`);
  starterDecks.push({ id: d.id, name: d.name, blurb: d.blurb, accent: d.accent, color: d.color, cards });
}

// Local image manifest: all curated cards (every starter-deck card is either curated or a vanilla auto card;
// include those too so starter decks work offline).
const starterCardIds = new Set(starterDecks.flatMap((d) => d.cards));
const localImageEntries = [];
for (const c of filtered) {
  if (curatedIds.has(c.name) || starterCardIds.has(c.id)) {
    const entry = byId.get(c.id)?.entry;
    if (entry && starterCardIds.has(c.id)) localImageEntries.push({ id: c.id, name: c.name, imageId: entry[11] || c.id });
  }
}
// Dedupe by id.
const seenImages = new Set();
const imageManifest = localImageEntries.filter((e) => (seenImages.has(e.id) ? false : (seenImages.add(e.id), true)));

const localImageIds = imageManifest.map((e) => e.id);

// ---------------------------------------------------------------------------
// Alternate card names for deck-list import, from the Scryfall default_cards bulk file:
// in-universe flavour names on special printings (e.g. "Hang In There" is Ponder).
// ---------------------------------------------------------------------------
const DEFAULT_CARDS_PATH = path.join(path.dirname(ORACLE_PATH), 'default-cards.jsonl.gz');
async function loadAliases() {
  const known = new Set(catalogue.map((e) => e[1]));
  const aliases = new Map();
  if (!fs.existsSync(DEFAULT_CARDS_PATH)) {
    console.warn(`No ${DEFAULT_CARDS_PATH}; alternate card names will not be importable. Download default_cards from https://api.scryfall.com/bulk-data`);
    return aliases;
  }
  const rl = readline.createInterface({ input: fs.createReadStream(DEFAULT_CARDS_PATH).pipe(zlib.createGunzip()) });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let c;
    try { c = JSON.parse(line); } catch { continue; }
    if (!known.has(c.name)) continue;
    const alt = [c.flavor_name, ...(c.card_faces || []).map((f) => f.flavor_name)].filter((n) => n && n !== c.name && !known.has(n));
    for (const n of alt) if (!aliases.has(n)) aliases.set(n, c.name);
  }
  return new Map([...aliases].sort((a, b) => a[0].localeCompare(b[0])));
}
const cardAliases = await loadAliases();

// ---------------------------------------------------------------------------
// Write generated TypeScript files
// ---------------------------------------------------------------------------
function writeGenerated(file, content) {
  fs.writeFileSync(path.join(SRC_DIR, file), content, 'utf8');
  const kb = (Buffer.byteLength(content) / 1024).toFixed(0);
  console.log(`Wrote ${file} (${kb} KB)`);
}

writeGenerated('catalogue.generated.ts',
  `// @generated by scripts/build-card-data.mjs from Scryfall oracle cards. Do not edit by hand.\n` +
  `import type { CatalogueEntry, CatalogueSet } from './catalogue.js';\n\n` +
  `export const CATALOGUE_SETS: CatalogueSet[] = ${JSON.stringify(sets)};\n\n` +
  `export const CATALOGUE: CatalogueEntry[] = ${JSON.stringify(catalogue)};\n`);

writeGenerated('aliases.generated.ts',
  `// @generated by scripts/build-card-data.mjs from Scryfall default cards. Do not edit by hand.\n` +
  `// Alternate printed names (flavour names) mapped to the card's oracle name, for deck-list import.\n` +
  `export const CARD_NAME_ALIASES: Record<string, string> = ${JSON.stringify(Object.fromEntries(cardAliases))};\n`);

// Written as a parsed string: quicker to load, and as a literal it is too big for the type checker.
writeGenerated('auto.generated.ts',
  `// @generated by scripts/build-card-data.mjs. Auto-converted playable cards. Do not edit by hand.\n` +
  `import type { CardDef } from '@magic-tcg/engine';\n\n` +
  `export const AUTO_CARDS = JSON.parse('${JSON.stringify(autoCards).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\u2028\u2029]/g, '')}') as CardDef[];\n`);

const curatedMeta = curatedCards.map((d) => ({
  id: d.id, name: d.name,
  imageId: cardImageId(canonical.get(d.name)) === 'none' ? d.id : (cardImageId(canonical.get(d.name)) || d.id),
}));
writeGenerated('curated.generated.ts',
  `// @generated by scripts/build-card-data.mjs. Curated cards, starter decks and local image ids.\n` +
  `import type { CardDef } from '@magic-tcg/engine';\n` +
  `import type { StarterDeck } from './decks.js';\n\n` +
  `export const CURATED_CARDS = ${JSON.stringify(curatedCards)} as unknown as CardDef[];\n\n` +
  `export const STARTER_DECKS = ${JSON.stringify(starterDecks)} as unknown as StarterDeck[];\n\n` +
  `export const CURATED_IDS: Record<string, string> = ${JSON.stringify(Object.fromEntries(curatedIds))};\n\n` +
  `export const CURATED_IMAGE_INFO: Record<string, { id: string; name: string; imageId: string }> = ${JSON.stringify(Object.fromEntries(curatedMeta.map((m) => [m.id, m]))) };\n\n` +
  `export const LOCAL_IMAGE_IDS: string[] = ${JSON.stringify(localImageIds)};\n`);

fs.writeFileSync(path.join(ROOT, 'scripts', 'curated-image-manifest.json'), JSON.stringify(imageManifest, null, 2) + '\n', 'utf8');

const playableCount = catalogue.filter((e) => e[5] === 1).length;
console.log(JSON.stringify({ catalogueCards: catalogue.length, sets: sets.length, playableCount, aliases: cardAliases.size, curated: curatedCards.length, auto: autoCards.length, autoStats, autoRejected, starterDecks: starterDecks.length, localImages: imageManifest.length }, null, 2));
if (args.includes('--rejected')) {
  const file = path.join(ROOT, 'card-data-cache', 'rejected.json');
  fs.writeFileSync(file, JSON.stringify(rejectedLines));
  console.log(`Rejected cards written to ${file}`);
}
