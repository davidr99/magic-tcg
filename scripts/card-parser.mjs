// Clause-by-clause rules text parser. Turns oracle text into engine data, and returns null as soon
// as any part of the text is not understood, so a converted card never silently loses an ability.

import { makeWalkerRules, maskQuotes, walkerNames } from './parser-walkers.mjs';

import { multipartClause, multipartCondition, multipartEvent, multipartLine } from './parser-multipart-text.mjs';

import { makeTriggers } from './parser-triggers.mjs';

import { amountsParser } from './parser-amounts.mjs';

import { makeStatics } from './parser-statics.mjs';

import { makeZones } from './parser-zones.mjs';

import { makeWays } from './parser-castways.mjs';
import { makeR2Mana } from './parser-r2-mana.mjs';

import { makeR2 } from './parser-r2-amounts.mjs';
import { makeRules } from './parser-r2-rules.mjs';
import { makeR2Tokens, TOKEN_SUBTYPES } from './parser-r2-tokens.mjs';

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fifteen: 15, twenty: 20 };
const N = '(a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fifteen|twenty|\\d+)';
const num = (w) => (/^\d+$/.test(w) ? Number(w) : NUM[w] ?? null);
const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const TYPES = ['creature', 'artifact', 'enchantment', 'land', 'instant', 'sorcery', 'planeswalker'];
const KEYWORDS = {
  flying: 'flying', vigilance: 'vigilance', haste: 'haste', trample: 'trample', reach: 'reach', 'first strike': 'firstStrike',
  'double strike': 'doubleStrike', deathtouch: 'deathtouch', lifelink: 'lifelink', hexproof: 'hexproof', shroud: 'shroud', defender: 'defender',
  menace: 'menace', flash: 'flash', indestructible: 'indestructible', prowess: 'prowess', fear: 'fear', intimidate: 'intimidate', shadow: 'shadow',
  horsemanship: 'horsemanship', skulk: 'skulk', changeling: 'changeling', infect: 'infect', plainswalk: 'plainswalk', islandwalk: 'islandwalk',
  swampwalk: 'swampwalk', mountainwalk: 'mountainwalk', forestwalk: 'forestwalk', wither: 'wither',
};
// Keywords that work when granted to a permanent already on the battlefield (prowess and the like are read from the printed card).
const GRANTABLE = new Set(Object.keys(KEYWORDS).filter((k) => !['flash', 'prowess', 'changeling'].includes(k)));
const ABILITY_WORDS = 'landfall|raid|morbid|ferocious|constellation|battalion|magecraft|alliance|spell mastery|threshold|metalcraft|hellbent|fateful hour|eerie|enrage|channel|heroic|pack tactics|formidable|lieutenant|undergrowth|coven|flurry|valiant|survival|celebration|revolt|delirium|corrupted|adamant|converge';

const COUNTERS = 'charge|oil|time|age|spore|fade|verse|quest|storage|loyalty|page|study|ice|depletion|arrow|lore|brick|blood|growth|hatchling|ki|mining|velocity|level|omen|night|dream|fuse|gold|shield|tide|wind|wish|doom|infection|strife|treasure|feather|pressure|coin|bait|plot|incarnation|soul|petrification|vitality|divinity|eon|egg|rust|corpse|music|scream|matrix|awakening|credit|foreshadow|landmark|slumber|task|rally|judgment|flood|burden|chorus|film|ingredient|book|point|muster|invitation|bloodline|story|plan|slime|invasion|acorn|fungus|egg|ghostform|charisma|stash|nest|component|unlock';
const query = (o) => `q:${JSON.stringify(o)}`;

/** Build a parser that knows every creature, artifact, land... subtype in the card pool. */
export function makeParser(subtypes) {
  const singular = new Map();
  const irregular = { elves: 'elf', dwarves: 'dwarf', wolves: 'wolf', werewolves: 'werewolf', mice: 'mouse', oxen: 'ox', thieves: 'thief', allies: 'ally', faeries: 'faerie', zombies: 'zombie', sphinxes: 'sphinx', foxes: 'fox', octopuses: 'octopus', plains: 'plains', treefolk: 'treefolk', merfolk: 'merfolk', kithkin: 'kithkin', pegasi: 'pegasus', cyclopes: 'cyclops', homunculi: 'homunculus', sheep: 'sheep', fish: 'fish', eldrazi: 'eldrazi', myr: 'myr', samurai: 'samurai', ninja: 'ninja', phyrexians: 'phyrexian' };
  for (const st of [...subtypes, ...TOKEN_SUBTYPES]) {
    const l = st.toLowerCase();
    if (!/^[a-z'-]+$/.test(l)) continue;
    singular.set(l, st);
    singular.set(l.endsWith('y') && !/[aeiou]y$/.test(l) ? `${l.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(l) ? `${l}es` : `${l}s`, st);
  }
  for (const [pl, sg] of Object.entries(irregular)) if (singular.has(sg)) singular.set(pl, singular.get(sg));
  for (const t of [...TYPES, 'permanent', 'spell', 'card', 'token', 'player']) singular.delete(t);

  const typeWord = (w) => {
    const s = w === 'sorceries' ? 'sorcery' : w.replace(/s$/, '');
    return TYPES.includes(s) ? s : null;
  };

  /** Parse a noun phrase such as "nonblack creature with power 3 or less an opponent controls". */
  function noun(text, opts = {}) {
    // "Target creature and each Aura attached to it" speaks of two groups, not of one that is either.
    if (/ and (?:each|all) .*\battached to (?:it|them)\b/.test(text)) return null;
    return plainNoun(text, opts) ?? rules.noun(text, opts) ?? R2.union(text, opts, plainNoun) ?? r2t.noun(text, opts);
  }
  function plainNoun(text, { zone } = {}) {
    if (zone && /^adventure instant or sorcery (?:spell|card)s?$/i.test(text.trim())) return { st: ['Adventure'], t: ['instant', 'sorcery'], ...(zone === 'stack' ? { z: 'stack' } : {}) };
    { const x = r2.noun(text, zone); if (x !== undefined) return x; }
    const ex = A.noun(text) ?? R2.noun(text);
    if (ex) { const plain = noun(ex.text, { zone }); return plain && { ...plain, ...ex.q }; }
    const start = fixed.noun(text.trim().replace(/\b(creatures?|artifacts?|lands?) and (?:each )?(planeswalkers?)\b/, '$1 or $2').replace(/^((?:[a-z]+s, )+)and ([a-z]+s)\b/, '$1or $2'));
    let s = ` ${start.text} `;
    const { q } = start;
    const take = (re, fn) => { const m = s.match(re); if (!m) return false; if (fn(m) === false) return false; s = s.replace(re, ' '); return true; };
    take(/ (?:you don't control|an opponent controls|your opponents control|that an opponent controls|target opponent controls)(?= )/, (m) => { if (m[0].includes('target')) return false; q.ctl = 'opp'; });
    take(/ (?:you control|under your control)(?= )/, () => { if (q.ctl) return false; q.ctl = 'you'; });
    take(/ on the battlefield(?= )/, () => {});
    take(/ with (power|toughness|mana value|converted mana cost) (\d+) or (less|greater)(?= )/, (m) => { q[`${{ power: 'p', toughness: 't' }[m[1]] ?? 'mv'}${m[3] === 'less' ? 'max' : 'min'}`] = Number(m[2]); });
    take(/ with (?:mana value|converted mana cost) (\d+)(?= )/, (m) => { q.mvmin = q.mvmax = Number(m[1]); });
    take(/ with (?:a|one or more) \+1\/\+1 counters? on (?:it|them)(?= )/, () => { q.ctr = true; });
    take(/ that's (attacking|blocking|tapped) $/, (m) => { q[{ attacking: 'atk', blocking: 'blk', tapped: 'tap' }[m[1]]] = true; });
    take(/ with ([a-z ]+?) (?=$)/, (m) => { if (!GRANTABLE.has(m[1])) return false; q.k = KEYWORDS[m[1]]; });
    take(/ without ([a-z ]+?) (?=$)/, (m) => { if (!GRANTABLE.has(m[1])) return false; q.nk = KEYWORDS[m[1]]; });
    take(/ that player controls(?= )/, () => false);
    if (!zone) take(/ that's (white|blue|black|red|green)(?: (?:or|and\/or) (white|blue|black|red|green))? $/, (m) => { q.c = [COLORS[m[1]], ...(m[2] ? [COLORS[m[2]]] : [])]; });
    s = tx.nounPre(s, q);
    s = s.trim();
    let m;
    if ((m = s.match(/^(?:another|other) /))) { q.oth = true; s = s.slice(m[0].length); }
    if (s.startsWith('attacking or blocking ')) { q.atk = q.blk = true; s = s.slice(22); }
    for (let go = true; go;) {
      go = false;
      const w = s.match(/^([a-z'-]+),? /);
      if (!w) break;
      const word = w[1];
      const adv = () => { s = s.slice(w[0].length); go = true; };
      if (word === 'attacking') { q.atk = true; adv(); } else if (word === 'blocking') { q.blk = true; adv(); } else if (word === 'tapped') { q.tap = true; adv(); } else if (word === 'untapped') { q.tap = false; adv(); } else if (word === 'nontoken') { q.tok = false; adv(); } else if (word === 'face-down' && !zone) { q.fd = true; adv(); } else if (word === 'other') { q.oth = true; adv(); } else if (word === 'colorless') { q.cl = true; adv(); } else if (word === 'multicolored') { q.mc = true; adv(); } else if (word === 'legendary' || word === 'basic' || word === 'snow') { (q.sup ??= []).push(word); adv(); } else if (word === 'nonlegendary' || word === 'nonbasic') { (q.nsup ??= []).push(word.slice(3)); adv(); } else if (word.startsWith('non') && COLORS[word.slice(3)]) { (q.nc ??= []).push(COLORS[word.slice(3)]); adv(); } else if (word.startsWith('non') && TYPES.includes(word.slice(3))) { (q.nt ??= []).push(word.slice(3)); adv(); } else if (word.startsWith('non-') && singular.has(word.slice(4))) { (q.nst ??= []).push(singular.get(word.slice(4))); adv(); } else if (COLORS[word]) {
        const or = s.match(/^([a-z]+) or ([a-z]+) /);
        if (or && COLORS[or[2]]) { q.c = [COLORS[or[1]], COLORS[or[2]]]; s = s.slice(or[0].length); go = true; } else { if (q.c) return null; q.c = [COLORS[word]]; adv(); }
      }
    }
    // Spells and cards outside the battlefield.
    if (zone === 'stack') { if (!/ ?spells?$/.test(s)) return null; s = s.replace(/ ?spells?$/, ''); q.z = 'stack'; }
    if (zone === 'card' || zone === 'gy') { if (!/ ?cards?$/.test(s)) return null; s = s.replace(/ ?cards?$/, ''); if (zone === 'gy') q.z = 'gy'; }
    if (s === '' && zone) return q;
    if (/^tokens?$/.test(s) && !zone) { q.tok = true; return q; }
    if (/ tokens?$/.test(s) && !zone) { q.tok = true; s = s.replace(/ tokens?$/, ''); }
    if (/^permanents?$/.test(s)) {
      if (zone === 'stack') return null;
      if (zone) q.t = ['creature', 'artifact', 'enchantment', 'land', 'planeswalker'];
      return q;
    }
    // Lists: "artifact, creature, or land", "artifact or enchantment"; battles are never in this card pool.
    const parts = s.split(/,? or |, and\/or |, |,? and\/or /).filter((x) => x && !/^(?:battles?|vehicles?)$/.test(x) || x === 'vehicle' || x === 'vehicles');
    if (parts.length > 1 || typeWord(s)) {
      // "Planeswalker or creature with flying": the limit is only meant for the creatures.
      if (parts.length > 1 && ['k', 'nk', 'pmin', 'pmax', 'tmin', 'tmax', 'ctr'].some((x) => q[x] !== undefined)) {
        if (q.ctr || !parts.every((x) => typeWord(x)) || typeWord(parts.at(-1)) !== 'creature') return null;
        q.lc = true;
      }
      if (parts.length > 1 && (q.atk || q.blk) && parts.some((x) => typeWord(x) === 'planeswalker')) return null;
      if (parts.every((x) => typeWord(x))) { q.t = parts.map(typeWord); return q; }
      if (parts.every((x) => singular.has(x))) { q.st = parts.map((x) => singular.get(x)); return q; }
      if (parts.length === 1) s = parts[0]; else return null;
    } else if (parts.length === 1) s = parts[0];
    else return null;
    if (typeWord(s)) { q.t = [typeWord(s)]; return q; }
    const words = s.split(' ');
    if (words.length === 1 && singular.has(s)) { q.st = [singular.get(s)]; return q; }
    if (words.length === 2) {
      const [a, b] = words;
      if (typeWord(a) === a && typeWord(b)) { q.all = [a, typeWord(b)]; return q; }
      if (singular.has(a) && singular.get(a).toLowerCase() === a && typeWord(b)) { q.st = [singular.get(a)]; q.t = [typeWord(b)]; return q; }
    }
    return null;
  }

  /** A number read from the game: "the number of ...", "its power". */
  function amount(text, env) { return plainAmount(text, env) ?? A.amount(text, env) ?? zones.amount(text.trim(), env) ?? r2.amount(text.trim(), env ?? {}) ?? R2.words.amount(text, env) ?? r2t.amount(text.trim(), env); }
  function plainAmount(text, env) {
    const s = text.trim();
    let m;
    const extra = tx.amount(s, env);
    if (extra) return extra;
    { const w = ways.amount(s); if (w) return w; }
    if (/^x$/.test(s)) return env.hasX ? { n: 'x' } : null;
    if ((m = s.match(new RegExp(`^the number of (${COUNTERS}) counters on (?:~|it)$`)))) return env.permanent || env.static ? { n: 'named', name: m[1] } : null;
    if (/^the number of \+1\/\+1 counters on (?:~|it)$/.test(s)) return env.permanent ? { n: 'counters', of: 'self' } : null;
    if (/^the number of cards in your hand$/.test(s)) return { n: 'hand', who: 'you' };
    if ((m = s.match(/^(?:the number of )?(.+) in your graveyard$/))) { const q = noun(m[1], { zone: 'gy' }); return q ? { n: 'count', q: query({ ...q, ctl: 'you' }) } : null; }
    { const x = fixed.amount(s, env); if (x) return x; }
    if ((m = s.match(/^the number of (.+)$/))) { const q = noun(m[1]); return q && !q.oth ? { n: 'count', q: query(q) } : q ? { n: 'count', q: query(q) } : null; }
    if ((m = s.match(/^(~'s|its|that creature's) (power|toughness|mana value)$/))) {
      const that = m[1] === "that creature's";
      const of = m[1] === "~'s" ? 'self' : that ? thatOne(env) : env.it;
      if (env.paidOne === 'sac' && m[1] !== "~'s" && (that ? !of : of === 'paid')) return { n: 'paid', of: m[2] === 'mana value' ? 'mv' : m[2] };
      if (!of || (of !== 'self' && of !== 'subject' && !/^chosen[01]$/.test(of))) return null;
      if (of === 'self' && !env.permanent) return null;
      return { n: m[2] === 'mana value' ? 'mv' : m[2], of };
    }
    return fixed.amount(s, env);
  }
  const each = (text, env = {}) => (/ on it$/.test(text) && env.targets && env.it !== 'self' && (env.it || env.targets.length || !env.permanent) ? null : plainEach(text, env)) ?? A.each(text, env) ?? zones.each(text.trim(), env) ?? r2.each(text.trim(), env) ?? R2.words.each(text, env) ?? r2t.each(text.trim(), env);
  const plainEach = (text, env) => { // "for each creature you control"
    const s = text.trim();
    let m;
    const extra = tx.each(s, env);
    if (extra) return extra;
    { const w = ways.each(s); if (w) return w; }
    if (/^card in your hand$/.test(s)) return { n: 'hand', who: 'you' };
    if ((m = s.match(/^(.+) in your graveyard$/))) { const q = noun(m[1], { zone: 'gy' }); return q ? { n: 'count', q: query({ ...q, ctl: 'you' }) } : null; }
    { const c = s.match(new RegExp(`^(${COUNTERS}) counter on (?:~|it)$`)); if (c) return { n: 'named', name: c[1] }; }
    if (/^\+1\/\+1 counter on (?:~|it)$/.test(s)) return { n: 'counters', of: 'self' };
    { const x = fixed.each(s); if (x) return x; }
    const q = noun(s);
    return q ? { n: 'count', q: query(q) } : null;
  };

  function keywordList(text) {
    const out = [];
    for (const p of fixed.fixFrom(text).split(/,? and |, /)) {
      if (GRANTABLE.has(p.trim())) out.push(KEYWORDS[p.trim()]);
      else if (/^protection from (white|blue|black|red|green)$/.test(p.trim())) out.push(`pro${COLORS[p.trim().slice(16)]}`);
      else { const x = fixed.keyword(p.trim()) ?? rules.grant(p.trim()); if (!x) return null; out.push(...x); }
    }
    return out.length ? out : null;
  }

  function addTarget(env, kind) {
    if (env.targets.length >= 3) return null;
    env.targets.push(kind);
    env.it = `chosen${env.targets.length - 1}`;
    env.itKind = 'perm';
    return env.it;
  }

  /** An object phrase: a new target, a reference to an earlier one, or a group. */
  /** What "that creature" is: never the card itself, unless its own arrival is what happened. */
  const thatOne = (env) => (env.it !== 'self' || env.selfToo ? env.it : env.evIt === 'subject' ? 'subject' : null);

  function obj(text, env, { group = true } = {}) {
    const s = text.trim();
    let m;
    if (/^(?:~|this)$/.test(s)) { if (!env.permanent) return null; env.it = 'self'; env.itKind = 'perm'; return 'self'; }
    if (/^(?:it|that creature|that permanent|that artifact|that land|the creature)$/.test(s)) return env.itKind === 'perm' ? (s === 'it' ? env.it : thatOne(env)) : null;
    if (/^(?:them|they|those creatures|those permanents|those tokens|the tokens|that token|the token|those lands)$/.test(s) && env.it === 'mem') return env.itKind === 'perm' ? 'mem' : null;
    if (/^the tokens?$/.test(s)) return null;
    if (/^(?:enchanted|equipped) (?:creature|permanent|land|artifact)$/.test(s)) { if (!env.permanent) return null; env.it = 'attachedTo'; env.itKind = 'perm'; return 'attachedTo'; }
    if ((m = s.match(/^up to one (other |another )?target (.+)$/)) && (!env.trigger || env.targets.length)) {
      if (m[1] && !env.targets.length && !env.permanent) return null;
      const q = noun(m[2]);
      return q ? addTarget(env, query({ ...q, opt: true, ...(m[1] ? (env.targets.length ? { diff: true } : { oth: true }) : {}) })) : null;
    }
    if ((m = s.match(/^up to one (other |another )?target (.+)$/))) {
      const q = noun((m[1] ? 'other ' : '') + m[2]);
      if (!q) return null;
      env.upTo = true;
      return addTarget(env, query(q));
    }
    if (env.upTo && /target /.test(s)) return null;
    if ((m = s.match(/^(another )?target (.+)$/))) {
      if (m[1] && env.targets.length) {
        const q2 = noun(m[2]);
        return q2 ? addTarget(env, query({ ...q2, diff: true })) : null;
      }
      if (m[1] && !env.permanent) return null;
      const q = noun((m[1] ? 'other ' : '') + m[2]);
      if (!q) return r2.obj(s, env, group);
      // Slots may legally share an object only when the printed text allows it; the same words twice do.
      return addTarget(env, query(q));
    }
    if (group && (m = s.match(/^(?:each|all) (.+)$/))) { const q = noun(m[1]); return q ? query(q) : r2.obj(s, env, group); }
    if (group && /s( |$)/.test(s) && !/^(?:target|each|all|up to|a|an|one|two|three|another) /.test(s)) { const q = noun(s); return q ? query(q) : r2.obj(s, env, group); }
    return r2.obj(s, env, group) ?? R2.obj(s, env);
  }

  /** A player phrase; '' means the implied subject. */
  function player(text, env) {
    const s = text.trim();
    const set = (p) => { env.who = p; return p; };
    if (s === 'you') return 'you';
    if (s === 'each opponent') return set('eachOpponent');
    if (s === 'each player') return set('eachPlayer');
    if (s === "that player or that planeswalker's controller") return env.walkerTarget ?? null;
    if (/^target (?:player|opponent)$/.test(s)) {
      if (env.targets.length >= 3 || env.upTo) return null;
      env.targets.push(s.includes('opponent') ? 'opponent' : 'player');
      env.itKind = 'player';
      return set(`chosen${env.targets.length - 1}`);
    }
    if (s === 'defending player') return env.trigger && env.it === 'self' && ['attacks', 'becomesBlocked', 'attacksAlone'].includes(env.on) ? set('opponent') : null;
    if (s === "that spell's controller") return env.it === 'chosen0' && env.itKind === 'spell' ? set('controllerOf0') : null;
    if (s === 'that player') return env.who ?? (env.trigger ? env.eventPlayer ?? null : null);
    if (/^(?:its|that creature's|that permanent's|that spell's|that land's|that artifact's|that enchantment's) controller$/.test(s)) {
      if (env.it === 'chosen0' || env.it === 'chosen1') return s.includes('spell') ? null : set(`controllerOf${env.it.slice(6)}`);
      if (env.it === 'subject') return set('controllerOfSubject');
      return null;
    }
    return null;
  }

  const plus = (v) => Number(v.replace('+', ''));

  function token(text) {
    const m = text.match(/^(?:(tapped) )?(\d+)\/(\d+) ((?:white|blue|black|red|green|colorless)(?:(?:, | and |, and )(?:white|blue|black|red|green))*) ([a-z' -]+?) creature tokens?(?: with ([a-z, ]+?))?( that's tapped and attacking| that are tapped and attacking)?$/);
    if (!m) return null;
    const colors = m[4] === 'colorless' ? [] : m[4].split(/, and |, | and /).map((c) => COLORS[c]);
    const words = m[5].split(' ');
    const artifact = words.includes('artifact'), enchantment = words.includes('enchantment');
    const sub = words.filter((w) => w !== 'artifact' && w !== 'enchantment');
    if (sub.length === 0 || sub.some((w) => !singular.has(w))) return null;
    const keywords = m[6] ? (m[6] === 'prowess' ? ['prowess'] : keywordList(m[6])) : [];
    if (!keywords) return null;
    return {
      kind: 'createTokens', power: Number(m[2]), toughness: Number(m[3]), colors, subtypes: sub.map((w) => singular.get(w)),
      ...(keywords.length ? { keywords } : {}), ...(artifact ? { artifact: true } : {}), ...(enchantment ? { enchantment: true } : {}),
      ...(m[1] || m[7] ? { tapped: true } : {}), ...(m[7] ? { attacking: true } : {}),
    };
  }

  const ctlFix = (k) => k; // readability marker for queries relative to the controller

  /** "two target creatures" / "up to three target lands": the clause applies to each. */
  function multi(text, env) {
    const m = text.match(/^(.*?)\b(up to |one or )?(two|three) (other )?target (.+?)(?= (?:each )?(?:gets?|gains?|to their|to its|can't|until|from|on|onto)\b|$)(.*)$/);
    if (!m || env.targets.length || env.upTo || /\btarget\b/.test(m[1] + m[6])) return null;
    const n = num(m[3]);
    const gy = m[6].match(/^ from (your|a single|graveyards|a) ?graveyard/);
    if (gy && gy[1] !== 'your') return null;
    const q = gy ? noun(m[5], { zone: 'gy' }) : noun(m[5]);
    if (!q || (m[4] && !env.permanent)) return null;
    const out = [];
    for (let i = 0; i < n; i++) {
      const one = { ...env, targets: [], it: undefined, multi: true };
      const rest = m[6].replace(/^ each /, ' ').replace(/^ get /, ' gets ').replace(/^ gain /, ' gains ').replace("to their owners' hands", "to its owner's hand").replace("to their owner's hand", "to its owner's hand");
      const effs = clause(`${m[1]}target ${m[5]}${rest}`, one);
      if (!effs || one.targets.length !== 1 || !one.targets[0].startsWith('q:')) return null;
      out.push(...JSON.parse(JSON.stringify(effs).replaceAll('chosen0', `chosen${i}`)));
      const kind = JSON.parse(one.targets[0].slice(2));
      env.targets.push(query({ ...kind, ...(m[4] ? { oth: true } : {}), ...(i ? { diff: true } : {}), ...(m[2] && (i || m[2] === 'up to ') ? { opt: true } : {}) }));
    }
    env.it = undefined;
    env.itKind = undefined;
    env.many = true;
    return out;
  }

  // Texts already found unreadable on this card, so that trying every way to split a sentence stays quick.
  const failed = new Set();
  const failKey = (what, text, env) => `${what}|${text}|${JSON.stringify(env)}`;

  /** One clause. Returns effects or null; may add targets to env. */
  function clause(text, env) { return rules.thisCombat(text, clauseOf(text, env)); }
  function clauseOf(text, env) {
    // "That card", or "it" after making several tokens, is what was spoken of before the tokens.
    if (env.made && env.it === 'mem' && (/\bthat card\b/.test(text) || (env.made.many && /\bit\b/.test(text) && !/\b(?:they|them|those)\b/.test(text)))) {
      env.it = env.made.it;
      env.itKind = env.made.itKind;
    }
    const key = failKey('c', text, env);
    if (failed.has(key)) return null;
    const before = snapshot(env);
    rules.at(env);
    const own = walkers.clause(text, env);
    if (own) return walkers.remember(text, own, env);
    restore(env, before);
    if (own !== null) {
      const tries = [() => usual(text, env), () => zones.clause(text, env)];
      const last = () => r2.clause(text, env);
      // Choosing no card is already a way to decline "you may put a card ...".
      if (/^(?:then )?you may /.test(text.trim())) tries.reverse();
      for (const go of [...tries, last, () => r2t.clause(text, env)]) {
        const out = go();
        if (out) return walkers.remember(text, out, env);
        restore(env, before);
      }
      const more = rules.clause(text.trim().replace(/^then /, ''), env);
      if (more) return walkers.remember(text, more, env);
      restore(env, before);
    }
    failed.add(key);
    return null;
  }

  function usual(text, env) {
    const before = snapshot(env);
    text = text.replace(/\beach of (?=(?:up to )?(?:two|three) (?:other )?target )/, '');
    { const w = ways.clause(text.trim().replace(/^then /, ''), env); if (w) return w; restore(env, before); }
    if (/\b(?:two|three) (?:other )?target /.test(text) && !/^you may /.test(text)) {
      const all = multi(text.trim().replace(/^then /, ''), env);
      if (all) return all;
      restore(env, before);
      return A.clause(text.trim().replace(/^then /, ''), env);
    }
    const known = clauseOne(text, env);
    if (known) return known;
    restore(env, before);
    const more = tx.clause(text, env);
    if (more) return more;
    restore(env, before);
    const last = A.clause(text.trim().replace(/^then /, ''), env);
    if (last) return last;
    restore(env, before);
    const r2 = R2.clause(text.trim().replace(/^then /, ''), env);
    if (!r2) restore(env, before);
    return r2;
  }

  function clauseOne(text, env) {
    const s = text.trim().replace(/^then /, '');
    let m;
    const part = multipartClause(s, env, parser.part, { obj, condition, effects });
    if (part) return part;
    if (/[«"]|\bbase (?:power|toughness)\b|\bloses? all abilities\b|\bbecomes? /.test(s)) { const x = fixed.temporary(A.requote(s), env); if (x) return x; }
    // --- wrappers -------------------------------------------------------
    if ((m = s.match(/^until end of turn, (.+)$/)) && !/until end of turn/.test(m[1])) return clause(`${m[1]} until end of turn`, env);
    if ((m = s.match(/^(.+?), where x is (.+)$/))) {
      const inner = { ...env, hasX: true, targets: [...env.targets] };
      const effs = clause(m[1], inner);
      if (!effs) return null;
      const per = amount(m[2], { ...inner, it: env.it ?? inner.it, ...(inner.targets.length > env.targets.length && ((/^that creature's/.test(m[2]) && !/^(?:subject|chosen)/.test(env.it ?? '')) || (/^its /.test(m[2]) && /^(?:up to one )?(?:other |another )?target /.test(m[1]))) ? { it: inner.it } : r2t.isWide() && env.it ? { itKind: env.itKind } : {}), hasX: false });
      if (!per || !r2.readsX(effs, inner.targets.slice(env.targets.length))) return null;
      const done = r2.whereX(effs, per, inner.targets, env.targets.length);
      if (!done) return null;
      Object.assign(env, inner, { hasX: env.hasX });
      return done;
    }
    if ((m = s.match(/^(.+) for each (.+)$/)) && !/^(?:search|look)/.test(s)) {
      const per = each(m[2], env);
      if (!per) return null;
      const effs = clause(m[1], env);
      if (!effs || effs.length !== 1 || effs[0].per || !['damage', 'pump', 'addCounters', 'draw', 'gainLife', 'loseLife', 'mill', 'createTokens', 'namedToken', 'counterUnlessPay', 'addMana', 'named', 'discard', 'edict', 'energy'].includes(effs[0].kind)) return null;
      if (effs[0].keywords && effs[0].kind === 'pump') return null;
      return [{ ...effs[0], per }];
    }
    if ((m = s.match(/^(.+ until end of turn) for each (.+)$/))) return null;
    if ((m = s.match(/^you may pay ((?:\{[^}]+\})+)$/))) return null; // needs its "if you do"
    if ((m = s.match(/^you may (.+)$/))) {
      const effs = clause(m[1], env);
      return effs ? [{ kind: 'may', prompt: sentence(m[1], env), effects: effs }] : null;
    }
    if ((m = s.match(/^exile the top (?:(\w+) cards|card) of your library$/))) return env.impulse && (!m[1] || num(m[1])) ? [{ kind: 'impulse', count: m[1] ? num(m[1]) : 1, ...(env.impulse === 'next' ? { next: true } : {}) }] : null;
    if ((m = s.match(/^gain control of (target .+?)( until end of turn)?$/))) {
      if (!m[2] && env.permanent && !env.trigger) return null;
      const o = obj(m[1], env); return o === 'chosen0' ? [{ kind: 'gainControl', target: 'chosen0', ...(m[2] ? { untilEndOfTurn: true } : {}) }] : null;
    }
    // --- damage ---------------------------------------------------------
    if ((m = s.match(/^(~|it|target .+?|that creature) deals? (?:(x|\d+|twice x) damage|damage equal to (.+?)) to (.+)$/))) {
      const spell = !env.permanent;
      let from;
      let per;
      if (m[1].startsWith('target')) { const o = obj(m[1], env); if (o !== 'chosen0') return null; from = 'chosen0'; } else if (m[1] === '~') { /* the source */ } else if (m[1] === 'it' && !spell && env.it === 'self') { /* the source */ } else if (env.it === 'chosen0' && env.itKind === 'perm') from = 'chosen0'; else return null;
      let n = 1;
      if (m[3]) { per = amount(m[3], env); if (!per) return null; } else if (m[2] === 'x') { if (!env.hasX) return null; per = { n: 'x' }; } else if (m[2] === 'twice x') return null; else n = Number(m[2]);
      const dmg = (target, k = n, p = per) => ({ kind: 'damage', target, amount: k, ...(p ? { per: p } : {}), ...(from ? { from } : {}) });
      const two = m[4].match(/^(.+?) and (\d+) damage to (.+)$/);
      const groups = !from && walkers.damageGroups(m[4]);
      if (groups) return groups.map((g) => dmg(g));
      const whom = (t) => {
        const w = walkers.damageTarget(t, env);
        if (w !== undefined) return w;
        if (/^any target$/.test(t)) return addTarget(env, 'anyTarget');
        if (/^target creature or player$/.test(t)) return addTarget(env, 'anyTarget');
        if (/^target (?:player|opponent)$/.test(t) || /^(?:you|that player|each player|each opponent|its controller|that creature's controller|that (?:land|artifact|enchantment|permanent)'s controller|defending player)$/.test(t)) return player(t, env);
        return obj(t.replace(/^that player or .*$/, ''), env);
      };
      if (two) {
        const a = whom(two[1]); const b = a && whom(two[3]);
        return a && b ? [dmg(a), dmg(b, Number(two[2]), undefined)] : null;
      }
      const both = m[4].match(/^each creature(?: (.+?))? and each (player|opponent)$/);
      if (both) {
        const g = obj(`each creature${both[1] ? ` ${both[1]}` : ''}`, env);
        return g ? [dmg(g), dmg(both[2] === 'player' ? 'eachPlayer' : 'eachOpponent')] : null;
      }
      const t = whom(m[4]);
      return t ? [dmg(t)] : null;
    }
    // --- removal --------------------------------------------------------
    if ((m = s.match(/^destroy (.+)$/))) { const o = obj(m[1], env); return o && o !== 'self' ? [{ kind: 'destroy', target: o }] : null; }
    if ((m = s.match(/^exile target player's graveyard$/))) { env.targets.push('player'); return [{ kind: 'exileGraveyard', player: `chosen${env.targets.length - 1}` }]; }
    if (/^exile all graveyards$|^exile each player's graveyard$/.test(s)) return [{ kind: 'exileGraveyard', player: 'eachPlayer' }];
    if ((m = s.match(/^exile (?:up to one )?target (.+?) from (a|your|an opponent's) graveyard$/))) {
      if (/up to one/.test(s)) return null;
      const q = noun(m[1], { zone: 'gy' });
      if (!q) return null;
      const t = addTarget(env, query({ ...q, ...(m[2] === 'your' ? { ctl: 'you' } : m[2] === 'a' ? {} : { ctl: 'opp' }) }));
      if (!t) return null;
      env.itKind = 'card';
      return [{ kind: 'fromGraveyard', target: t, to: 'exile' }];
    }
    if ((m = s.match(/^exile (.+?)( until ~ leaves the battlefield)?$/))) {
      if (m[2] && !env.permanent) return null;
      const o = obj(m[1], env);
      if (!o) return null;
      if (o === 'self' && env.selfGone) return [{ kind: 'fromGraveyard', target: 'self', to: 'exile' }];
      return [{ kind: 'exile', target: o, ...(m[2] ? { untilLeaves: true } : {}) }];
    }
    // --- returning things ----------------------------------------------
    if ((m = s.match(/^return (.+?) from your graveyard to (your hand|the battlefield)( tapped)?(?: under your control)?$/))) {
      let t;
      if (m[1] === '~') { if (!env.fromGraveyard && !env.selfGone) return null; t = 'self'; } else {
        const tg = m[1].match(/^(another )?target (.+)$/) ?? m[1].match(/^up to one ()target (.+)$/);
        if (!tg) return null;
        const q = noun(tg[2], { zone: 'gy' });
        if (!q) return null;
        t = addTarget(env, query({ ...q, ...(tg[1] ? { oth: true } : {}), ...(/^up to/.test(m[1]) ? { opt: true } : {}), ctl: 'you' }));
        if (!t) return null;
        env.itKind = m[2] === 'the battlefield' ? 'perm' : 'card';
        env.mine = m[2] === 'the battlefield';
      }
      return [{ kind: 'fromGraveyard', target: t, to: m[2] === 'your hand' ? 'hand' : 'battlefield', ...(m[3] ? { tapped: true } : {}) }];
    }
    if ((m = s.match(/^put target (.+?) from (a|your|an opponent's) graveyard onto the battlefield under your control$/))) {
      const q = noun(m[1], { zone: 'gy' });
      if (!q) return null;
      const t = addTarget(env, query({ ...q, ...(m[2] === 'your' ? { ctl: 'you' } : m[2] === 'a' ? {} : { ctl: 'opp' }) }));
      if (!t) return null;
      env.itKind = 'perm';
      env.mine = true;
      return [{ kind: 'fromGraveyard', target: t, to: 'battlefield' }];
    }
    if ((m = s.match(/^put target (.+?) from your graveyard on (top|the bottom) of your library$/))) {
      const q = noun(m[1], { zone: 'gy' });
      const t = q && addTarget(env, query({ ...q, ctl: 'you' }));
      if (!t) return null;
      env.itKind = 'card';
      return [{ kind: 'fromGraveyard', target: t, to: m[2] === 'top' ? 'libraryTop' : 'libraryBottom' }];
    }
    if ((m = s.match(/^return (~|it|that card) to (its owner's hand|your hand|the battlefield)( tapped)?( under its owner's control| under your control)?$/)) && (env.selfGone || (env.subjectGone && m[1] !== '~'))) {
      const target = m[1] === '~' || env.it === 'self' ? 'self' : env.it === 'subject' ? 'subject' : null;
      if (!target || (target === 'self' && !env.selfGone)) return null;
      return [{ kind: 'fromGraveyard', target, to: m[2] === 'the battlefield' ? 'battlefield' : 'hand', ...(m[3] ? { tapped: true } : {}), ...(/owner/.test(m[4] ?? '') ? { ownerControls: true } : {}) }];
    }
    if ((m = s.match(/^return (.+?) to (?:its owner's hand|their owners' hands|their owner's hand)$/))) {
      const o = obj(m[1], env);
      // An Aura is in the graveyard by now when what it enchanted has died.
      return o && !(o === 'self' && env.selfGone) ? [{ kind: 'returnToHand', target: o }, ...(o === 'self' && env.hostGone ? [{ kind: 'fromGraveyard', target: 'self', to: 'hand' }] : [])] : null;
    }
    if ((m = s.match(/^put (.+?) on (?:the )?(top|bottom) of (?:its|their) owner's library$/))) { const o = obj(m[1], env, { group: false }); return o ? [{ kind: 'toLibrary', target: o, ...(m[2] === 'top' ? { top: true } : {}) }] : null; }
    if ((m = s.match(/^(?:its|that .+?'s) owner shuffles it into their library$/))) return env.itKind === 'perm' && env.it ? [{ kind: 'toLibrary', target: env.it, shuffle: true }] : null;
    if ((m = s.match(/^shuffle (.+?) into its owner's library$/))) { const o = obj(m[1], env, { group: false }); return o ? [{ kind: 'toLibrary', target: o, shuffle: true }] : null; }
    // --- pumping --------------------------------------------------------
    if ((m = s.match(/^(?:(.+?) )?gets? ([+-](?:\d+|x))\/([+-](?:\d+|x))(?: and gains? (.+?))? until end of turn$/))) {
      const o = m[1] ? obj(m[1], env) : env.itKind === 'perm' ? env.it : null;
      if (!o) return null;
      const keywords = m[4] ? keywordList(m[4]) : [];
      if (!keywords) return null;
      const isX = /x/.test(m[2]) || /x/.test(m[3]);
      if (isX && (!env.hasX || /[+-][1-9]/.test(m[2] + m[3]))) return null;
      const v = (t) => (/x/.test(t) ? (t[0] === '-' ? -1 : 1) : plus(t));
      return [{ kind: 'pump', target: o, power: v(m[2]) + 0, toughness: v(m[3]) + 0, ...(keywords.length ? { keywords } : {}), ...(isX ? { per: { n: 'x' } } : {}) }];
    }
    if ((m = s.match(/^(?:(.+?) )?gains? (.+?) until end of turn$/)) && !/ life$/.test(m[2])) {
      const keywords = keywordList(m[2]);
      if (!keywords) return null;
      const o = m[1] ? obj(m[1], env) : env.itKind === 'perm' ? env.it : null;
      return o ? [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords }] : null;
    }
    if ((m = s.match(/^(.+?) can't (be blocked|block|attack or block|attack)(?: this turn| until end of turn)$/))) {
      const o = obj(m[1], env);
      const keywords = { 'be blocked': ['unblockable'], block: ['cantBlock'], attack: ['cantAttack'], 'attack or block': ['cantAttack', 'cantBlock'] }[m[2]];
      return o ? [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords }] : null;
    }
    if ((m = s.match(/^(tap|untap) (.+)$/))) { const o = obj(m[2], env); return o ? [{ kind: m[1], target: o }] : null; }
    if ((m = s.match(new RegExp(`^put ${N} ([+-])1/([+-])1 counters? on (.+)$`))) && m[2] === m[3]) { const o = obj(m[4], env); return o ? [{ kind: 'addCounters', target: o, count: num(m[1]) * (m[2] === '-' ? -1 : 1) }] : null; }
    if ((m = s.match(/^put x \+1\/\+1 counters on (.+)$/)) && env.hasX) { const o = obj(m[1], env); return o ? [{ kind: 'addCounters', target: o, count: 1, per: { n: 'x' } }] : null; }
    if ((m = s.match(/^(.+?) fights? (.+)$/))) {
      const a = obj(m[1], env, { group: false });
      const b = a && obj(m[2], env, { group: false });
      return a && b && a !== b && ['self', 'chosen0', 'chosen1'].includes(a) && ['chosen0', 'chosen1'].includes(b) ? [{ kind: 'fight', a, b }] : null;
    }
    if ((m = s.match(/^regenerate (.+)$/))) { const o = obj(m[1], env); return o ? [{ kind: 'regenerate', target: o }] : null; }
    if ((m = s.match(/^attach (?:~|it) to (.+)$/))) { const o = env.equipment && obj(m[1], env, { group: false }); return o === 'chosen0' || o === 'subject' ? [{ kind: 'attach', target: o }] : null; }
    if (/^prevent all combat damage that would be dealt this turn$/.test(s)) return [{ kind: 'fog' }];
    if ((m = s.match(/^prevent the next (\d+|x) damage that would be dealt to (.+?) this turn$/))) {
      if (m[1] === 'x' && !env.hasX) return null;
      const o = m[2] === 'any target' || m[2] === 'target creature or player' ? addTarget(env, 'anyTarget') : m[2] === 'you' ? 'you' : m[2] === 'target player or planeswalker' ? walkers.damageTarget(m[2], env) : /^target player$/.test(m[2]) ? player('target player', env) : obj(m[2], env);
      return o ? [{ kind: 'prevent', target: o, amount: m[1] === 'x' ? 1 : Number(m[1]), ...(m[1] === 'x' ? { per: { n: 'x' } } : {}) }] : null;
    }
    if (/^prevent all combat damage that would be dealt (?:by creatures )?this turn$/.test(s)) return [{ kind: 'fog' }];
    if ((m = s.match(new RegExp(`^put (${N}|x) (${COUNTERS}) counters? on (?:~|it)$`)))) {
      if (!env.permanent || env.selfGone || (/ it$/.test(s) && env.it !== 'self') || (m[1] === 'x' && !env.hasX)) return null;
      return [{ kind: 'named', name: m[3], count: m[1] === 'x' ? 1 : num(m[1]), ...(m[1] === 'x' ? { per: { n: 'x' } } : {}) }];
    }
    if ((m = s.match(new RegExp(`^remove (${N}) (${COUNTERS}) counters? from (?:~|it)$`)))) return env.permanent && (!/ it$/.test(s) || env.it === 'self') ? [{ kind: 'named', name: m[3], count: -num(m[1]) }] : null;
    if ((m = s.match(new RegExp(`^remove (${N}) \\+1/\\+1 counters? from ~$`)))) return env.permanent ? [{ kind: 'addCounters', target: 'self', count: -num(m[1]) }] : null;
    if ((m = s.match(/^you get ((?:\{e\})+)$/))) return [{ kind: 'energy', count: m[1].length / 3 }];
    if (/^you become the monarch$/.test(s)) return [{ kind: 'monarch' }];
    if ((m = s.match(/^draw a card at the beginning of the next turn's upkeep$/))) return [{ kind: 'delay', at: 'upkeep', effects: [{ kind: 'draw', player: 'you', count: 1 }] }];
    if ((m = s.match(/^(sacrifice|exile|return|destroy) (it|~|that creature|that token|the token)(?: to its owner's hand| to your hand)? at (?:the beginning of the next|end of) (?:end step|turn|combat)$/))) {
      if (/combat$/.test(s) || /token/.test(m[2])) return null;
      const o = m[2] === '~' ? 'self' : env.itKind === 'perm' ? env.it : null;
      if (!o || (o === 'self' && !env.permanent) || (o !== 'self' && !/^chosen/.test(o)) || (m[1] === 'sacrifice' && o !== 'self' && !env.mine)) return null;
      const e = { sacrifice: { kind: 'sacrifice', target: o }, exile: { kind: 'exile', target: o }, destroy: { kind: 'destroy', target: o }, return: { kind: 'returnToHand', target: o } }[m[1]];
      return [{ kind: 'delay', effects: [e] }];
    }
    if ((m = s.match(/^(~|it) deals (\d+) damage to (?:its owner|you)$/)) && (m[1] === '~' || env.it === 'self' || !env.it)) return [{ kind: 'damage', target: 'you', amount: Number(m[2]) }];
    if ((m = s.match(/^monstrosity (\d+)$/))) return env.permanent ? [{ kind: 'cond', if: { k: 'counters', name: 'monstrous', max: 0 }, effects: [{ kind: 'addCounters', target: 'self', count: Number(m[1]) }, { kind: 'named', name: 'monstrous', count: 1 }] }] : null;
    if ((m = s.match(/^adapt (\d+)$/))) return env.permanent ? [{ kind: 'cond', if: { k: 'noPlus' }, effects: [{ kind: 'addCounters', target: 'self', count: Number(m[1]) }] }] : null;
    if ((m = s.match(/^(~|target .+?|it|enchanted land) becomes an? (?:(\d+)\/(\d+) )?((?:(?:white|blue|black|red|green|colorless)(?: and |, and |, | ))*)([a-z' -]*?)creature(?: with (.+?))?( until end of turn)$/))) {
      const o = obj(m[1], env, { group: false });
      const words = m[5].trim().split(' ').filter(Boolean);
      const artifact = words.includes('artifact');
      const st = words.filter((w) => w !== 'artifact');
      const keywords = m[6] ? keywordList(m[6]) : [];
      if (!o || !keywords || st.some((w) => !singular.has(w)) || (!m[2] && (o !== 'self' || !env.vehicle))) return null;
      const colors = m[4].trim() === '' ? null : m[4].includes('colorless') ? [] : m[4].split(/ and |, and |, | /).filter(Boolean).map((c) => COLORS[c]);
      return [{ kind: 'animate', target: o, ...(m[2] ? { power: Number(m[2]), toughness: Number(m[3]) } : {}), ...(keywords.length ? { keywords } : {}), ...(st.length ? { subtypes: st.map((w) => singular.get(w)) } : {}), ...(colors ? { colors } : {}), ...(artifact ? { artifact: true } : {}) }];
    }
    if ((m = s.match(new RegExp(`^create (a|two|three) (tapped )?tokens? that(?:'s a copy| are copies|'re copies) of (~|it|target .+?|that creature|enchanted creature|equipped creature)$`)))) {
      const o = obj(m[3], env.selfGone && m[3] === '~' ? { ...env } : env, { group: false });
      return o ? [{ kind: 'copyToken', of: o, count: num(m[1]), ...(m[2] ? { tapped: true } : {}) }] : null;
    }
    if (/^target player takes an extra turn after this one$/.test(s)) { const p = player('target player', env); return p ? [{ kind: 'extraTurn', player: p }] : null; }
    if (/^take an extra turn after this one$/.test(s)) return [{ kind: 'extraTurn' }];
    // --- cards and life -------------------------------------------------
    const P = "(?:(you|each player|each opponent|target player|target opponent|that player|its controller|that creature's controller|that permanent's controller|that (?:land|artifact|enchantment|spell)'s controller|defending player) )?(?:may )?";
    const who = (w, third) => (w ? player(w, env) : third ? env.who ?? null : 'you');
    if (!/ may /.test(` ${s} `)) {
      if ((m = s.match(new RegExp(`^${P}(draws?) (${N}|x|that many) (?:additional )?cards?$`)))) {
        const p = who(m[1], m[2] === 'draws'); if (!p) return null;
        if (m[3] === 'x') return env.hasX ? [{ kind: 'draw', player: p, count: 1, per: { n: 'x' } }] : null;
        if (m[3] === 'that many') return env.eventAmount ? [{ kind: 'draw', player: p, count: 1, per: { n: 'event' } }] : null;
        return [{ kind: 'draw', player: p, count: num(m[3]) }];
      }
      if ((m = s.match(/^(?:you )?draw cards equal to (.+)$/))) { const per = amount(m[1], env); return per ? [{ kind: 'draw', player: 'you', count: 1, per }] : null; }
      if ((m = s.match(new RegExp(`^${P}(discards?) (${N}) cards?( at random)?$`)))) {
        const p = who(m[1], m[2] === 'discards'); return p ? [{ kind: 'discard', player: p, count: num(m[3]), ...(m[5] ? { random: true } : {}) }] : null;
      }
      if ((m = s.match(new RegExp(`^${P}(discards?) (?:their|your) hand$`)))) { const p = who(m[1], m[2] === 'discards'); return p ? [{ kind: 'discard', player: p, count: 99 }] : null; }
      if ((m = s.match(new RegExp(`^${P}(gains?|loses?) (\\d+|x|that much) life$`)))) {
        const p = who(m[1], /s$/.test(m[2])); if (!p) return null;
        const kind = m[2].startsWith('gain') ? 'gainLife' : 'loseLife';
        if (m[3] === 'x') return env.hasX ? [{ kind, player: p, amount: 1, per: { n: 'x' } }] : null;
        if (m[3] === 'that much') return env.eventAmount ? [{ kind, player: p, amount: 1, per: { n: 'event' } }] : null;
        return [{ kind, player: p, amount: Number(m[3]) }];
      }
      if ((m = s.match(new RegExp(`^${P}(gains?|loses?) life equal to (.+)$`)))) {
        const per = amount(m[3], env);
        const p = per && who(m[1], /s$/.test(m[2])); return p ? [{ kind: m[2].startsWith('gain') ? 'gainLife' : 'loseLife', player: p, amount: 1, per }] : null;
      }
      if ((m = s.match(new RegExp(`^${P}(mills?) (${N}|x) cards?$`)))) {
        const p = who(m[1], m[2] === 'mills'); if (!p) return null;
        if (m[3] === 'x') return env.hasX ? [{ kind: 'mill', player: p, count: 1, per: { n: 'x' } }] : null;
        return [{ kind: 'mill', player: p, count: num(m[3]) }];
      }
      if ((m = s.match(new RegExp(`^${P}(sacrifices?) (${N}) (.+?)(?: of their choice| of your choice)?$`))) && !/~/.test(m[5])) {
        const q = noun(m[5]); const p = q && !q.ctl && !q.oth && who(m[1], m[2] === 'sacrifices');
        if (p === 'you' && num(m[3]) === 1) env.paidOne = 'sac';
        return p ? [{ kind: 'edict', player: p, q: query(q), count: num(m[3]) }] : null;
      }
    }
    if (/^sacrifice ~$/.test(s) || (/^sacrifice it$/.test(s) && env.it === 'self')) return env.permanent && !env.selfGone ? [{ kind: 'sacrifice', target: 'self' }] : null;
    if ((m = s.match(/^(scry|surveil) (\d+)$/))) return [{ kind: 'scry', player: 'you', count: Number(m[2]), ...(m[1] === 'surveil' ? { surveil: true } : {}) }];
    if (/^investigate$/.test(s)) return [{ kind: 'namedToken', name: 'Clue', count: 1 }];
    if ((m = s.match(new RegExp(`^create (${N}|x) (tapped )?(treasure|food|clue|blood) tokens?$`)))) {
      const name = m[4][0].toUpperCase() + m[4].slice(1);
      if (m[1] === 'x') return env.hasX ? [{ kind: 'namedToken', name, count: 1, ...(m[3] ? { tapped: true } : {}), per: { n: 'x' } }] : null;
      return [{ kind: 'namedToken', name, count: num(m[1]), ...(m[3] ? { tapped: true } : {}) }];
    }
    if ((m = s.match(new RegExp(`^(?:(its controller|each opponent|target opponent|each player|you) )?creates? (${N}|x) (.+)$`)))) {
      const t = token(m[4]);
      if (!t || (m[2] === 'x' && !env.hasX)) return null;
      const p = m[1] ? player(m[1], env) : 'you';
      if (!p) return null;
      return [{ ...t, count: m[2] === 'x' ? 1 : num(m[2]), ...(m[2] === 'x' ? { per: { n: 'x' } } : {}), ...(p !== 'you' ? { forPlayer: p } : {}) }];
    }
    // --- library --------------------------------------------------------
    if ((m = s.match(new RegExp(`^search your library for (?:up to )?${N} (.+?), (?:reveal (?:it|that card|them|those cards), )?put (?:it|that card|them|those cards) (into your hand|onto the battlefield)( tapped)?, then shuffle$`)))) {
      const revealed = /, reveal /.test(s);
      const q = m[2] === 'card' || m[2] === 'cards' ? {} : noun(m[2], { zone: 'card' });
      if (!q || (m[3] === 'into your hand' && !revealed && Object.keys(q).length)) return null;
      // "It" in what follows is the card found, which the zone patterns keep track of.
      env.it = undefined;
      return [{ kind: 'search', q: query(q), count: num(m[1]), to: m[3] === 'into your hand' ? 'hand' : 'battlefield', ...(m[4] ? { tapped: true } : {}) }];
    }
    if ((m = s.match(/^search your library for a (.+?), (?:reveal it, |reveal that card, )?then shuffle and put (?:it|that card) on top$/))) {
      const q = m[1] === 'card' ? {} : /reveal/.test(s) ? noun(m[1], { zone: 'card' }) : null;
      return q ? [{ kind: 'search', q: query(q), count: 1, to: 'top' }] : null;
    }
    if (/^shuffle(?: your library)?$/.test(s)) return [{ kind: 'shuffle', player: 'you' }];
    // --- counterspells --------------------------------------------------
    if ((m = s.match(/^counter target (.*?spell)(?: unless its controller pays (?:\{(\d+)\}|\{(x)\}))?$/))) {
      if (env.targets.length) return null;
      const q = noun(m[1], { zone: 'stack' });
      if (!q || (m[3] && !env.hasX)) return null;
      env.targets.push(query(q));
      env.it = 'chosen0'; env.itKind = 'spell';
      if (m[2] || m[3]) return [{ kind: 'counterUnlessPay', target: 'chosen0', amount: m[2] ? Number(m[2]) : 1, ...(m[3] ? { per: { n: 'x' } } : {}) }];
      return [{ kind: 'counterSpell', target: 'chosen0' }];
    }
    if (/^add one mana of any color$/.test(s) && env.color) return [{ kind: 'addMana', mana: [env.color] }];
    if ((m = s.match(/^add ((?:\{[wubrgc]\})+)$/))) return env.permanent && !env.trigger && !env.manual ? null : [{ kind: 'addMana', mana: [...m[1].toUpperCase().matchAll(/\{(.)\}/g)].map((x) => x[1]) }];
    return null;
  }

  const sentence = (text, env) => {
    const t = A.unstash(text).replaceAll('~', env.cardName ?? 'this').trim();
    return `${t[0].toUpperCase()}${t.slice(1).replace(/\{([a-z])\}/g, (_m, c) => `{${c.toUpperCase()}}`)}?`;
  };

  const snapshot = (env) => ({ ...env, targets: [...env.targets] });
  const restore = (env, snap) => { for (const k of Object.keys(env)) delete env[k]; Object.assign(env, snapshot(snap)); };

  /** A sentence: one clause, or several joined by "and" / "then". */
  function parseSentence(text, env) {
    // The same words are tried again and again as part of longer ones; remember what did not parse.
    const key = failKey('s', text, env);
    if (failed.has(key)) return null;
    const out = splitSentence(text, env);
    if (!out) failed.add(key);
    return out;
  }
  function splitSentence(text, env) {
    const before = snapshot(env);
    const whole = clause(text, env);
    if (whole) return whole;
    restore(env, before);
    // "You may A and B": the choice covers both halves.
    const may = text.match(/^you may (.+)$/);
    if (may) {
      const inner = parseSentence(may[1], env);
      if (inner) return [{ kind: 'may', prompt: sentence(may[1], env), effects: inner }];
      restore(env, before);
      return null;
    }
    const shared = tx.sentence(text, env);
    if (shared) return shared;
    // A duration at the end covers both halves: "A gets +1/+1 and B gains flying until end of turn" is left alone when ambiguous.
    // "At end of combat, A and B": both halves wait.
    const later = text.match(/^at (?:end of combat|the beginning of [^,]+), /)?.[0] ?? '';
    for (const sep of [', then ', ', and ', ' and ', ', ']) {
      let at = text.indexOf(sep, later.length);
      while (at > 0) {
        const left = parseSentence(text.slice(0, at), env);
        if (left) env.prior = [...(env.prior ?? []), ...left];
        const right = left && parseSentence(later + text.slice(at + sep.length), env);
        if (right) return [...left, ...right];
        restore(env, before);
        at = text.indexOf(sep, at + 1);
      }
    }
    return null;
  }

  function condition(text, env) { return plainCondition(text, env) ?? A.condition(text.trim(), env) ?? zones.condition(text.trim(), env ?? {}) ?? r2.condition(text.trim(), env ?? {}) ?? rules.condition(text.trim(), env) ?? R2.words.condition(text, env ?? {}) ?? r2t.condition(text.trim(), env ?? {}); }
  function plainCondition(text, env) {
    return conditionOne(text, env) ?? tx.condition(text, env);
  }

  function conditionOne(text, env) {
    const s = text.trim();
    let m;
    { const w = ways.condition(s, env); if (w) return w; }
    if (/^(?:~|it) was kicked$/.test(s)) return { k: 'kicked' };
    { const part = multipartCondition(s, { noun, query, num }); if (part) return part; }
    if (/^~ is attacking$/.test(s)) return { k: 'attacking' };
    if ((m = s.match(/^an opponent has (\d+) or less life$/))) return { k: 'oppLife', max: Number(m[1]) };
    if (/^you attacked this turn$/.test(s)) return { k: 'attacked' };
    if (/^a creature died this turn$/.test(s)) return { k: 'died' };
    if (/^it's your turn$/.test(s)) return { k: 'yourTurn' };
    if (/^it's not your turn$/.test(s)) return { k: 'not', c: { k: 'yourTurn' } };
    if (/^you're the monarch$/.test(s)) return { k: 'monarch' };
    if (/^an opponent was dealt damage this turn$/.test(s)) return { k: 'oppDamaged' };
    if ((m = s.match(new RegExp(`^(?:there are|~ has|it has) ${N} or more (${COUNTERS}) counters on (?:it|~)$`))) || (m = s.match(new RegExp(`^(?:~|it) has ${N} or more (${COUNTERS}) counters on it$`)))) return { k: 'counters', name: m[2], min: num(m[1]) };
    if ((m = s.match(new RegExp(`^(?:~|it) has an? (${COUNTERS}) counter on it$`)))) return { k: 'counters', name: m[1], min: 1 };
    if ((m = s.match(new RegExp(`^(?:~|it) has no (${COUNTERS}) counters on it$`))) || (m = s.match(new RegExp(`^there are no (${COUNTERS}) counters on (?:~|it)$`)))) return { k: 'counters', name: m[1], max: 0 };
    if ((m = s.match(/^you control (.+?) and (an? .+)$/)) && /^an? /.test(m[1])) { const a = condition(`you control ${m[1]}`, env); const b = condition(`you control ${m[2]}`, env); return a && b ? { k: 'and', all: [a, b] } : null; }
    if ((m = s.match(new RegExp(`^you control ${N} or fewer (.+)$`)))) { const q = noun(m[2]); return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), max: num(m[1]) } : null; }
    if ((m = s.match(new RegExp(`^(?:you control )?your opponents control ${N} or more (.+)$`))) || (m = s.match(new RegExp(`^an opponent controls ${N} or more (.+)$`)))) { const q = noun(m[2]); return q ? { k: 'count', q: query({ ...q, ctl: 'opp' }), min: num(m[1]) } : null; }
    if (/^you have no cards in hand$/.test(s)) return { k: 'hand', max: 0 };
    if ((m = s.match(/^you have (\d+) or (more|less) life$/))) return { k: 'life', [m[2] === 'more' ? 'min' : 'max']: Number(m[1]) };
    if ((m = s.match(/^there are (\w+) or more cards in your graveyard$/)) && num(m[1])) return { k: 'count', q: query({ z: 'gy', ctl: 'you' }), min: num(m[1]) };
    if ((m = s.match(new RegExp(`^you control ${N} or more (.+)$`)))) { const q = noun(m[2]); return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: num(m[1]) } : null; }
    if ((m = s.match(/^you control no (.+)$/))) { const q = noun(m[1]); return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), max: 0 } : null; }
    if ((m = s.match(/^you control (an?|another) (.+)$/))) { const q = noun((m[1] === 'another' ? 'other ' : '') + m[2]); return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: 1 } : null; }
    if ((m = s.match(/^an opponent controls an? (.+)$/))) { const q = noun(m[1]); return q ? { k: 'count', q: query({ ...q, ctl: 'opp' }), min: 1 } : null; }
    return fixed.condition(s, env);
  }

  /** A whole effect: sentences, with the few patterns that span more than one. */
  function effects(text, env) {
    const table = zones.table(text, env);
    if (table !== undefined) return table;
    const before = snapshot(env);
    for (const zoned of [false, true]) { const e = effectsOne(text, env, zoned); if (e) return e; restore(env, before); }
    const more = r2.effects(text, env);
    if (more) return more;
    restore(env, before);
    const last = rules.effects(text, env);
    if (last) return last;
    restore(env, before);
    const mana = R2.effects(text, env);
    if (mana) return mana;
    restore(env, before);
    const wide = r2t.effects(walkers.normalize(A.stash(text.trim()).replace(/\.$/, '')), env);
    if (wide) return wide;
    restore(env, before);
    return null;
  }
  /** `zoned`: read with the zone patterns first, instead of the fixed patterns below. */
  function effectsOne(text, env, zoned) {
    let s = walkers.normalize(A.stash(text.trim()).replace(/\.$/, ''));
    const whole = s;
    if (zoned) s = '';
    let m;
    const paid = !zoned && A.effects(s, env);
    if (paid) return paid;
    const earlier = env.prior ?? [];
    const out = [];
    const before = snapshot(env);
    const special = !zoned && tx.effects(s, env);
    if (special) return special;
    restore(env, before);
    const chosen = !zoned && fixed.choice(s, env);
    if (chosen) return chosen;
    const rest = (t) => { if (!t) return true; const e = effects(t, env); if (!e) return false; out.push(...e); return true; };
    const looked = !zoned && walkers.look(s);
    if (looked) { out.push(looked.effect); return rest(looked.rest) ? out : null; }
    if (!zoned) { const snap = snapshot(env); const w = ways.effects(s, env); if (w) return w; restore(env, snap); }
    // Look at the top cards.
    if ((m = s.match(new RegExp(`^look at the top ${N} cards of your library\\. put ${N} of (?:them|those cards) into your hand and the (?:rest|other) (on the bottom of your library(?: in (?:any|a random) order)?|into your graveyard)(?:\\. (.+))?$`)))) {
      out.push({ kind: 'dig', count: num(m[1]), take: num(m[2]), rest: m[3].startsWith('into') ? 'graveyard' : 'bottom' });
      return rest(m[4]) ? out : null;
    }
    if ((m = s.match(new RegExp(`^(look at|reveal) the top ${N} cards of your library\\. you may (reveal|put) (?:an?|up to one) (.+? card) from among them (?:and put it )?into your hand\\. put the rest (on the bottom of your library(?: in (?:any|a random) order)?|into your graveyard)(?:\\. (.+))?$`)))) {
      const q = noun(m[4], { zone: 'card' });
      if (!q) return null;
      const reveal = m[1] === 'reveal' ? 'all' : m[3] === 'reveal' ? 'taken' : undefined;
      out.push({ kind: 'dig', count: num(m[2]), take: 1, q: query(q), optional: true, rest: m[5].startsWith('into') ? 'graveyard' : 'bottom', ...(reveal ? { reveal } : {}) });
      return rest(m[6]) ? out : null;
    }
    if ((m = s.match(/^(.*?)(exile the top (?:\w+ cards|card) of your library)\. (?:until (end of turn|the end of your next turn), you may play (?:that card|those cards|them|it)|you may play (?:that card|those cards|them|it) (this turn|until the end of your next turn|until end of turn))$/))) {
      const e2 = { ...env, impulse: /next/.test(m[3] ?? m[4]) ? 'next' : 'turn' };
      const body = effects(m[1] + m[2], e2);
      if (body && JSON.stringify(body).includes('"kind":"impulse"')) { env.targets = e2.targets; return body; }
    }
    if ((m = s.match(/^you may (sacrifice (?:an?|another) .+?|pay \d+ life|pay (?:\{e\})+)\. (?:if|when) you do, (.+)$/))) {
      const life = m[1].match(/^pay (\d+) life$/);
      const en = m[1].match(/^pay ((?:\{e\})+)$/);
      let cond;
      let first;
      if (life) { cond = { k: 'life', min: Number(life[1]) }; first = [{ kind: 'loseLife', player: 'you', amount: Number(life[1]) }]; } else if (en) { cond = { k: 'energy', min: en[1].length / 3 }; first = [{ kind: 'energy', count: -en[1].length / 3 }]; } else {
        const q = noun(m[1].replace(/^sacrifice /, '').replace(/^an? /, '').replace(/^another /, 'other '));
        if (!q) return null;
        cond = { k: 'count', q: query({ ...q, ctl: 'you' }), min: 1 };
        first = [{ kind: 'edict', player: 'you', q: query(q), count: 1 }];
      }
      const then = effects(m[2], env);
      return then ? [{ kind: 'cond', if: cond, effects: [{ kind: 'may', prompt: sentence(`${m[1]}: ${m[2]}`, env), effects: [...first, ...then] }] }] : null;
    }
    if ((m = s.match(/^untap (target .+?) and gain control of it until end of turn\. (.+)$/))) return effects(`gain control of ${m[1]} until end of turn. untap that creature. ${m[2]}`, env);
    // "You may pay/sacrifice/discard X. If you do, Y."
    if ((m = s.match(/^you may (pay (?:\{[^}]+\})+|sacrifice ~|discard a card)\. if you do, (.+)$/)) || (m = s.match(/^you may (pay (?:\{[^}]+\})+)\. when you do, (.+)$/) && null)) {
      const cost = m[1].match(/^pay ((?:\{[^}]+\})+)$/);
      if (cost && !/^(?:\{(?:[wubrgc]|\d+|[wubrg]\/[wubrg])\})+$/.test(cost[1])) return null;
      const first = cost ? [] : clause(m[1], env);
      const then = first && effects(m[2], env);
      if (!then) return null;
      const may = { kind: 'may', prompt: sentence(`${m[1]}: ${m[2]}`, env), ...(cost ? { cost: cost[1].toUpperCase() } : {}), effects: [...first, ...then] };
      return m[1] === 'discard a card' ? [{ kind: 'cond', if: { k: 'not', c: { k: 'hand', max: 0 } }, effects: [may] }] : [may];
    }
    if ((m = s.match(/^you may ([^.]+)\. if you do, (.+)$/))) {
      const slots = env.targets.length;
      const first = clause(m[1], env);
      const sure = ['draw', 'mill', 'loseLife', 'damage', 'addCounters', 'createTokens', 'namedToken', 'sacrifice'];
      if (!first || env.targets.length !== slots || !first.every((e) => sure.includes(e.kind) && !(e.count < 0))) return null;
      const then = effects(m[2], env);
      return then ? [{ kind: 'may', prompt: sentence(`${m[1]}: ${m[2]}`, env), effects: [...first, ...then] }] : null;
    }
    if ((m = s.match(/^sacrifice ~ unless you pay ((?:\{(?:[wubrgc]|\d+)\})+)$/)) && env.permanent) {
      return [{ kind: 'may', prompt: sentence(`pay ${m[1]} to keep ~`, env), cost: m[1].toUpperCase(), effects: [], otherwise: [{ kind: 'sacrifice', target: 'self' }] }];
    }
    if ((m = s.match(/^(target (?:opponent|player)) reveals their hand\. you choose (?:an? )?(.+?) from it\. (that player discards that card|exile that card)(?:\. (.+))?$/))) {
      const q = m[2] === 'card' ? {} : noun(m[2], { zone: 'card' });
      const p = q && player(m[1], env);
      if (!p) return null;
      out.push({ kind: 'handPick', player: p, ...(Object.keys(q).length ? { q: query(q) } : {}), ...(m[3].startsWith('exile') ? { exile: true } : {}) });
      return rest(m[4]) ? out : null;
    }
    const list = whole.split(/\.\s+/);
    let skip = 0;
    const cantTrip = (line) => env.many && /\b(?:it|that creature|they|them|those creatures)\b/.test(line);
    for (const [at, line] of list.entries()) {
      if (skip > 0) { skip--; continue; }
      if (r2t.isWide()) {
        env.prior = [...earlier, ...out];
        const n = r2t.first(list.slice(at), out, env);
        if (n) { skip = n - 1; continue; }
      }
      // "You may ... If you do, ..." after other sentences.
      if (zoned && at > 0 && /^(?:then )?you may /.test(line) && /^(?:if|when) you do, /.test(list[at + 1] ?? '')) return rest(list.slice(at).join('. ').replace(/^then /, '')) ? out : null;
      const z = zoned && zones.multi(list.slice(at), env, out);
      if (z) { out.push(...z.effects); skip = z.used - 1; continue; }
      const prev = out[out.length - 1];
      if (/^(?:those creatures|they|those permanents) don't untap during their controllers?'?s? next untap steps?$/.test(line)) { if (env.many && out.length && out.every((e) => e.kind === 'tap')) { for (const e of out) e.stun = true; continue; } }
      if (fixed.follows(line, prev, out, env)) continue;
      if (R2.follow(line, prev, env, { cardName: env.cardName, quotes: env.quotes })) continue;
      if (cantTrip(line)) return null;
      if (A.follow(line, prev, env, out, list.indexOf(line))) continue;
      env.prior = [...earlier, ...out];
      let k;
      if (/^(?:it|that creature|they|a creature destroyed this way|that permanent|creatures destroyed this way) can't be regenerated$/.test(line)) { if (prev?.kind !== 'destroy') return null; prev.noRegen = true; if (/^they /.test(line)) for (const e of out) if (e.kind === 'destroy') e.noRegen = true; continue; }
      if (/^(?:it's|they're|that land is|it is) still (?:a |an )?(?:lands?|artifacts?|enchantments?)$/.test(line)) { if (prev?.kind !== 'animate') return null; continue; }
      if (walkers.follow(line, prev)) continue;
      if (prev?.kind === 'copyToken') {
        if (/^(?:that token|it|the token) gains haste$/.test(line)) { prev.haste = true; continue; }
        if (/^(?:exile|sacrifice) (?:that token|it|the token|those tokens|them) at the beginning of the next end step$/.test(line)) { if (/^sac/.test(line)) prev.atEnd = 'sacrifice'; else prev.exileAtEnd = true; continue; }
      }
      if (/^if that spell is countered this way, exile it instead of putting it into its owner's graveyard$/.test(line)) { if (prev?.kind !== 'counterSpell') return null; prev.exile = true; continue; }
      if (/^(?:it|that creature|that permanent) doesn't untap during its controller's next untap step$/.test(line) && prev?.kind === 'tap' && /^chosen/.test(prev.target)) { prev.stun = true; continue; }
      if ((k = line.match(/^if (.+?), create (\w+) of those tokens instead$/)) && (prev?.kind === 'createTokens' || prev?.kind === 'namedToken') && !prev.per && out.length === 1) {
        const c = condition(k[1], env);
        if (!c || !num(k[2])) return null;
        out[0] = { kind: 'cond', if: c, effects: [{ ...prev, count: num(k[2]) }], otherwise: [prev] };
        continue;
      }
      // "If it was kicked, it deals 4 damage instead": the later sentence replaces the previous effect.
      if (((k = line.match(/^if (.+?), (?:it|~) deals (\d+) damage(?: to [a-z ]+)? instead$/)) || (k = line.match(/^if (.+?), instead (?:it|~) deals (\d+) damage(?: to [a-z ]+)?$/))) && prev?.kind === 'damage' && !prev.per && list.indexOf(line) === out.length) {
        const c = condition(k[1], env);
        if (!c) return null;
        out[out.length - 1] = { kind: 'cond', if: c, effects: [{ ...prev, amount: Number(k[2]) }], otherwise: [prev] };
        continue;
      }
      const took = r2t.follow(list.slice(at), prev, out, env);
      if (took) { skip = took - 1; continue; }
      if ((k = line.match(/^if (.+?), (?!instead)(.+)$/)) && !/ instead\b/.test(line)) {
        const c = condition(k[1], env);
        const before = env.targets.length;
        const e = c && effects(k[2], env);
        if (!e || env.targets.length !== before) return null;
        out.push({ kind: 'cond', if: c, effects: e });
        continue;
      }
      const e = parseSentence(line, env);
      if (!e) {
        const more = rules.follow(list.slice(at), env, out);
        if (more) { out.push(...more.effects); skip = more.used - 1; continue; }
      }
      if (!e) parser.stuckAt = line;
      if (!e) return zoned && at > 0 && rest(list.slice(at).join('. ')) ? out : null;
      out.push(...e);
    }
    return out.length ? out : null;
  }

  // -------------------------------------------------------------------------
  // Triggers
  // -------------------------------------------------------------------------
  /** Returns the engine events a trigger phrase stands for, plus how pronouns resolve. */
  function eventOf(text) { return eventOne(text) ?? zones.eventOf(text.trim()) ?? r2.event(text.trim()) ?? R2.event(text.trim()) ?? tx.event(text.trim()) ?? r2t.eventOf(text.trim()); }
  function eventOne(text) {
    if (/ damage to a player or planeswalker$/.test(text.trim())) return eventOf(text.trim().replace(/ or planeswalker$/, ''))?.map((ev) => ({ ...ev, walkers: true })) ?? null;
    { const w = walkers.event(text.trim()); if (w) return w; }
    if (/^a creature attacks you$/.test(text.trim())) return [{ on: 'attacks', who: query({ t: ['creature'], ctl: 'opp' }), it: 'subject', atPlayer: true }];
    if (/^a creature attacks you or a planeswalker you control$/.test(text.trim())) return [{ on: 'attacks', who: query({ t: ['creature'], ctl: 'opp' }), it: 'subject' }];
    const part = multipartEvent(text.trim(), parser.part, { noun, query, eventOf, num });
    if (part) return part;
    const s = text.trim().replace(/^~ and at least two other creatures attack$/, '~ attacks with two others');
    let m;
    { const w = ways.event(s); if (w) return w; }
    const self = (on, extra = {}) => ({ on, who: 'self', it: 'self', ...extra });
    const gone = { selfGone: true };
    const SELF = {
      '~ enters': [self('enters')], '~ dies': [self('dies', gone)], '~ attacks': [self('attacks')], '~ blocks': [self('blocks')], '~ becomes blocked': [self('becomesBlocked')],
      '~ enters or attacks': [self('enters'), self('attacks')], '~ enters or dies': [self('enters'), self('dies', gone)], '~ attacks or blocks': [self('attacks'), self('blocks')],
      '~ blocks or becomes blocked': [self('blocks'), self('becomesBlocked')], '~ leaves the battlefield': [self('leaves', { left: true })],
      '~ is put into a graveyard from the battlefield': [self('toGraveyard', gone)], '~ is dealt damage': [self('dealtDamage', { eventAmount: true })], '~ attacks alone': [self('attacksAlone')],
      '~ deals combat damage to a player': [self('combatDamagePlayer', { eventPlayer: 'triggerPlayer', eventAmount: true })], '~ deals combat damage to an opponent': [self('combatDamagePlayer', { player: 'opp', eventPlayer: 'triggerPlayer', eventAmount: true })],
      '~ deals damage to a player': [self('damagePlayer', { eventPlayer: 'triggerPlayer', eventAmount: true })], '~ deals damage to an opponent': [self('damagePlayer', { player: 'opp', eventPlayer: 'triggerPlayer', eventAmount: true })],
    };
    if (SELF[s]) return SELF[s];
    if (s === '~ attacks with two others') return [self('attacks', { def: { when: { k: 'count', q: query({ t: ['creature'], atk: true, ctl: 'you' }), min: 3 } } })];
    if ((m = s.match(/^(?:enchanted|equipped) creature (attacks|dies|blocks|becomes blocked|deals combat damage to a player|is dealt damage)$/))) {
      const on = { attacks: 'attacks', dies: 'dies', blocks: 'blocks', 'becomes blocked': 'becomesBlocked', 'deals combat damage to a player': 'combatDamagePlayer', 'is dealt damage': 'dealtDamage' }[m[1]];
      return [{ on, who: 'attachedTo', it: 'subject', ...(on === 'dies' ? { subjectGone: true } : {}), ...(on === 'combatDamagePlayer' ? { eventPlayer: 'triggerPlayer', eventAmount: true } : on === 'dealtDamage' ? { eventAmount: true } : {}) }];
    }
    if ((m = s.match(/^(~ or )?(an?|another) (.+?) (enters|dies|attacks|blocks|becomes blocked|deals combat damage to a player|deals combat damage to an opponent)( under your control)?$/))) {
      const q = noun((m[2] === 'another' ? 'other ' : '') + m[3] + (m[5] ?? ''));
      if (!q || (m[1] && m[2] !== 'another')) return null;
      const on = { enters: 'enters', dies: 'dies', attacks: 'attacks', blocks: 'blocks', 'becomes blocked': 'becomesBlocked' }[m[4]] ?? 'combatDamagePlayer';
      const extra = on === 'dies' ? { subjectGone: true } : on === 'combatDamagePlayer' ? { eventPlayer: 'triggerPlayer', eventAmount: true } : {};
      const other = { on, who: query(q), it: 'subject', ...extra };
      return m[1] ? [self(on, on === 'dies' ? gone : extra), other] : [other];
    }
    if ((m = s.match(/^a creature you control attacks alone$/))) return [{ on: 'attacksAlone', who: query({ t: ['creature'], ctl: 'you' }), it: 'subject' }];
    if (/^you attack(?: with one or more creatures)?$/.test(s)) return [{ on: 'youAttack' }];
    if ((m = s.match(/^you cast your (second|third) spell each turn$/))) return [{ on: 'cast', player: 'you', nth: m[1] === 'second' ? 2 : 3 }];
    if ((m = s.match(/^you draw your (second|third) card each turn$/))) return [{ on: 'draw', player: 'you', nth: m[1] === 'second' ? 2 : 3 }];
    if ((m = s.match(/^(you|an opponent|a player) casts? (.+)$/))) {
      const p = { you: 'you', 'an opponent': 'opp', 'a player': 'any' }[m[1]];
      if (m[2] === 'a spell') return [{ on: 'cast', player: p, eventPlayer: 'triggerPlayer' }];
      const q = noun(m[2].replace(/^an? /, ''), { zone: 'stack' });
      if (!q || !/^an? /.test(m[2])) return null;
      delete q.z;
      return [{ on: 'cast', player: p, who: query(q), eventPlayer: 'triggerPlayer', ...(q.xcost ? { env: { xSpell: true } } : {}) }];
    }
    if ((m = s.match(/^(?:a|one or more) (.+?) you control (?:die|enter)s?$/)) && /^one or more/.test(s)) return null;
    if (/^you gain life$/.test(s)) return [{ on: 'gainLife', eventAmount: true }];
    if ((m = s.match(/^(you|an opponent|a player) (draw|discard)s? a card$/))) return [{ on: m[2], player: { you: 'you', 'an opponent': 'opp', 'a player': 'any' }[m[1]], eventPlayer: 'triggerPlayer' }];
    if ((m = s.match(/^you sacrifice (an?|another) (.+)$/))) { const q = noun((m[1] === 'another' ? 'other ' : '') + m[2]); return q ? [{ on: 'sacrificed', who: query({ ...q, ctl: 'you' }), it: 'subject', subjectGone: true }] : null; }
    if ((m = s.match(/^the beginning of (.+)$/))) {
      const at = {
        'your upkeep': ['upkeep', 'you'], 'each upkeep': ['upkeep', 'any'], "each player's upkeep": ['upkeep', 'any'], "each opponent's upkeep": ['upkeep', 'opp'],
        'your end step': ['endStep', 'you'], 'each end step': ['endStep', 'any'], 'the end step': ['endStep', 'any'], "each opponent's end step": ['endStep', 'opp'],
        'combat on your turn': ['beginCombat', 'you'], 'each combat': ['beginCombat', 'any'],
      }[m[1]];
      return at ? [{ on: at[0], player: at[1], eventPlayer: 'triggerPlayer', it: 'self' }] : null;
    }
    return null;
  }

  function envFor(ev, base) {
    return {
      targets: [], trigger: true, permanent: !ev.onStack, ...(ev.onStack ? { onStack: true } : {}), it: ev.it, itKind: ev.it ? 'perm' : undefined, cardName: base.cardName, quotes: base.quotes, equipment: base.equipment, vehicle: base.vehicle, hasX: base.hasX && (ev.on === 'enters' || !!ev.onStack) && ev.who === 'self',
      eventPlayer: ev.eventPlayer, eventAmount: ev.eventAmount, selfGone: ev.selfGone || ev.left, subjectGone: ev.subjectGone, pair: ev.pair, ...(ev.spell && ev.on === 'cast' ? { it: 'subject', itKind: 'spell' } : {}), ...ev.env, hostGone: ev.who === 'attachedTo' && ev.on === 'dies',
      on: ev.on, evIt: ev.it, selfToo: ev.selfToo, left: ev.left, subjectMine: /"ctl":"you"/.test(ev.who ?? ''),
    };
  }

  const pretty = (text, base) => { const t = A.unstash(text).replaceAll('~', base.cardName).replace(/\{([a-z\d/]+)\}/g, (x) => x.toUpperCase()); return t[0].toUpperCase() + t.slice(1); };

  function trigger(line, bullets, base) {
    const m = line.match(/^(?:when|whenever|at) (.+)$/);
    if (!m) return null;
    let once = false;
    let body = m[1].replace(/\.$/, '');
    if (/\. this ability triggers only once each turn$/.test(body)) { once = true; body = body.replace(/\. this ability triggers only once each turn$/, ''); }
    // The event may itself contain commas, so try each one.
    for (let at = body.indexOf(', '); at > 0; at = body.indexOf(', ', at + 1)) {
      const evs = eventOf(body.slice(0, at)) ?? tx.event(body.slice(0, at)) ?? rules.event(body.slice(0, at), base);
      if (!evs) continue;
      // "Defending player" is the opponent only when it is surely our own creature that attacks.
      if (/defending player/.test(body) && evs.some((ev) => ev.on !== 'youAttack' && ev.who !== 'self' && !(ev.who === 'attachedTo' && base.equipment) && !/"ctl":"you"/.test(ev.who ?? ''))) return null;
      let text = body.slice(at + 2);
      const out = [];
      // "Whenever ~ or another creature enters": here "that creature" may be the card itself.
      if (evs.some((ev) => ev.who !== 'self')) for (const ev of evs) if (ev.who === 'self') ev.selfToo = true;
      for (const ev of evs) {
        let cond;
        let t = tx.body(text, ev);
        const env = envFor(ev, base);
        if (ev.cond) cond = ev.cond;
        const c = /^if /.test(t) && tx.ifClause(t, env);
        if (c === null) return null;
        if (c) { cond = cond ? { k: 'and', all: [cond, c[0]] } : c[0]; t = c[1]; }
        const def = { on: ev.on, ...(ev.who ? { who: ev.who } : {}), ...(ev.player ? { player: ev.player } : {}), ...(ev.nth ? { nth: ev.nth } : {}), ...(ev.walkers ? { walkers: true } : {}), ...(ev.atPlayer ? { atPlayer: true } : {}), ...(ev.chapters ? { chapters: ev.chapters } : {}), ...(ev.attackers ? { attackers: ev.attackers } : {}), ...(cond ? { if: cond } : {}), ...(once || ev.once ? { once: true } : {}), ...ev.def, text: pretty(text.endsWith(t) ? t : text, base) };
        if (/^choose (?:one|up to one|any number) —$/.test(t)) {
          const modes = tx.modes(t, bullets.map((b) => modeOf(tx.body(b, ev), () => envFor(ev, base), base)));
          if (!modes?.length || modes.some((x) => !x)) return null;
          out.push({ ...def, text: 'Choose one', effects: [], modes });
          continue;
        }
        const several = bullets.length ? A.choose(t, bullets.length) : null;
        if (several && !several.repeat && !several.kickedMax) {
          const modes = bullets.map((b) => modeOf(tx.body(b, ev), () => envFor(ev, base), base));
          if (modes.some((x) => !x) || modes.length < several.min) return null;
          out.push({ ...def, text: pretty(t.replace(/ —$/, ''), base), effects: [], modes, choose: several });
          continue;
        }
        if (bullets.length) return null;
        let effs = effects(t, env);
        if (!effs && /~ from your graveyard|~ is in your graveyard/.test(text) && ev.who !== 'self') {
          // It works while the card is in the graveyard.
          for (const k of Object.keys(env)) delete env[k];
          Object.assign(env, envFor(ev, base), { permanent: false, fromGraveyard: true }, ev.it === 'self' ? { it: undefined, itKind: undefined } : {});
          effs = effects(t, env);
          def.zone = 'graveyard';
        }
        if (!effs) return null;
        out.push({ ...def, ...(env.targets.length ? { targets: env.targets } : {}), ...(env.upTo ? { upTo: true } : {}), effects: effs });
      }
      return out;
    }
    return null;
  }

  function modeOf(text, mkEnv, base) {
    // Named modes ("Hire a Crew — Create ...") keep their name.
    const t = text.replace(/^[a-z' ,!-]+ — /, '');
    const env = mkEnv();
    const effs = effects(t, env);
    return effs && !env.upTo ? { text: pretty(t.replace(/\.$/, ''), base), ...(env.targets.length ? { targets: env.targets } : {}), effects: effs } : null;
  }

  // -------------------------------------------------------------------------
  // Activated abilities
  // -------------------------------------------------------------------------
  const MANA = /^(?:\{(?:[wubrgcxs]|\d+|[wubrg]\/[wubrg])\})+$/;

  function costOf(text) {
    const cost = {};
    let zone;
    for (const p of text.split(/, /)) {
      let m;
      if (MANA.test(p)) { if (cost.mana !== undefined) return null; cost.mana = p.toUpperCase(); } else if (p === '{t}') cost.tap = true; else if (p === 'sacrifice ~') cost.sacrifice = true; else if ((m = p.match(/^pay (\d+) life$/))) cost.life = Number(m[1]); else if ((m = p.match(/^pay ((?:\{e\})+)$/))) cost.energy = m[1].length / 3; else if ((m = p.match(new RegExp(`^remove ${N} (${COUNTERS}|\\+1/\\+1) counters? from ~$`)))) { if (cost.counter) return null; cost.counter = { name: m[2] === '+1/+1' ? '+1' : m[2], count: num(m[1]) }; } else if (p === 'discard ~') { cost.discardSelf = true; zone = 'hand'; } else if (p === 'exile ~ from your graveyard') { cost.exileSelf = true; zone = 'graveyard'; } else if ((m = p.match(new RegExp(`^discard ${N} cards?$`)))) { if (cost.sac) return null; cost.discard = num(m[1]); } else if ((m = p.match(new RegExp(`^sacrifice (another|${N}) (.+)$`)))) {
        const q = noun((m[1] === 'another' ? 'other ' : '') + m[3]);
        if (!q || cost.discard || cost.sac) return null;
        cost.sac = { q: query({ ...q, ctl: 'you' }), count: m[1] === 'another' ? 1 : num(m[2]) };
      } else if (!A.cost(p, cost) && !zones.costPart(p, cost) && !r2.cost(p, cost) && !rules.cost(p, cost) && !R2.cost(p, cost) && !r2t.cost(p, cost)) return null;
    }
    if (cost.fromHand) { delete cost.fromHand; zone = 'hand'; }
    if (['sac', 'discard', 'tapOther', 'bounce', 'exileGy', 'counterFrom', 'crew', 'take'].filter((k) => cost[k]).length > 1) return null;
    return { cost, zone };
  }

  function manaOf(text) {
    let m;
    if (/^add one mana of any color$/.test(text)) return { colors: ['any'] };
    if ((m = text.match(/^add ((?:\{[wubrgc]\})+)$/))) {
      const u = [...m[1].toUpperCase().matchAll(/\{(.)\}/g)].map((x) => x[1]);
      return u.length === 1 ? { colors: u } : { colors: [...new Set(u)], units: u };
    }
    if ((m = text.match(/^add (\{[wubrgc]\}(?:, \{[wubrgc]\})*,? or \{[wubrgc]\})$/))) return { colors: [...m[1].toUpperCase().matchAll(/\{(.)\}/g)].map((x) => x[1]) };
    return fixed.mana(text);
  }

  function activated(line, base) { return activatedOne(line, base) ?? activatedOne(line, base, true); }
  function activatedOne(line, base, late) {
    let ahead;
    [line, ahead] = A.prefix(line);
    const at = line.indexOf(': ');
    if (at < 0 || /["“]/.test(line.slice(0, at))) return null;
    let body = A.stash(line.slice(at + 2)).replace(/\.$/, '');
    const price = late ? R2.abilityPrice(body) : null;
    if (price) body = price.body;
    const c = costOf(line.slice(0, at).replace(/^channel — /, ''));
    if (!c) return null;
    const flags = {};
    let m;
    const limits = [[body, ahead], A.limits(body)];
    if (!limits[1]) return null;
    body = limits[1][0];
    while ((m = body.match(/\. activate (?:this ability )?only (as a sorcery|once each turn)(?: and only once each turn)?$/))) {
      if (m[1] === 'as a sorcery') flags.sorcery = true;
      if (/once each turn$/.test(m[0])) flags.once = true;
      body = body.slice(0, m.index);
    }
    if ((m = body.match(/\. activate only (?:if (.+)|(during your turn)(, before attackers are declared)?)$/)) && !/ and only /.test(m[0])) {
      const cnd = m[3] ? { k: 'beforeAttack' } : m[2] ? { k: 'yourTurn' } : condition(m[1], {});
      if (!cnd || /kicked/.test(JSON.stringify(cnd))) return null;
      flags.if = cnd;
      body = body.slice(0, m.index);
    }
    if (r2t.isWide() && !flags.if && (m = body.match(/\. activate only during your turn and only if (.+)$/))) {
      const cnd = condition(m[1], {});
      if (!cnd || /kicked/.test(JSON.stringify(cnd))) return null;
      flags.if = { k: 'and', all: [{ k: 'yourTurn' }, cnd] };
      body = body.slice(0, m.index);
    }
    { const x = r2t.xIs(body); if (x) { flags.xIs = x[1]; body = x[0]; } }
    limits.push(A.limits(body));
    if (!limits[2]) return null;
    body = limits[2][0];
    const ifs = [...limits.map((l) => l[1].if), flags.if].filter(Boolean);
    for (const [, f] of limits) Object.assign(flags, f);
    if (ifs.length) flags.if = ifs.length > 1 ? { k: 'and', all: ifs } : ifs[0];
    if (flags.any && Object.keys(c.cost).some((k) => !['mana', 'life', 'energy', 'discard', 'discardQ', 'sac'].includes(k))) return null;
    if (c.cost.counterX && /X/.test(c.cost.mana ?? '')) return null;
    if (c.zone && (flags.once || flags.times || flags.onceEver || ['counter', 'counterX', 'addCounter', 'bounceSelf', 'exileHere', 'sacrifice'].some((k) => c.cost[k]))) return null;
    if (!c.zone && /^return ~ from your graveyard to /.test(body) && !c.cost.tap && !c.cost.sacrifice) c.zone = 'graveyard';
    if (price) Object.assign(flags, price.flags);
    if (late && !price) return /\badds? |unspent mana/.test(body) ? R2.mana(body, c, flags, base) : null;
    const mana = manaOf(body);
    if (/^add /.test(body) && !mana && !c.zone && !flags.sorcery && !flags.any) {
      const [first, ...tail] = body.split('. ');
      const env = { targets: [], permanent: true, manual: true, cardName: base.cardName, it: 'self', itKind: 'perm', selfGone: !!c.cost.sacrifice, hasX: /X/.test(c.cost.mana ?? '') || !!c.cost.counterX };
      const sets = A.mana(first, env);
      const more = sets && tail.length ? effects(tail.join('. '), env) : [];
      if (sets?.length > 1 && (flags.once || flags.times || flags.onceEver)) return null;
      if (sets && more && !env.targets.length && (!env.hasX || JSON.stringify(sets).includes('{"n":"x"}'))) return { abilities: sets.map((e) => ({ name: sets.length > 1 ? `Add ${e[0].mana.map((x) => `{${x}}`).join('')}${e[0].per ? ' for each' : ''}` : pretty(first, base), cost: c.cost, effects: [...e, ...more], ...flags })) };
      if (sets) return null;
    }
    if (/^add /.test(body) && (!mana || Object.keys(c.cost).sort().join() !== 'tap') && !(mana && !mana.units && Object.keys(c.cost).sort().join() === 'sacrifice,tap')) {
      // Mana with another cost or a side effect: used by hand, one ability per colour.
      if (c.zone || Object.keys(flags).some((k) => k !== 'once' && k !== 'if')) return null;
      const [first, ...tail] = body.split('. ');
      const what = manaOf(first);
      if (!what) return null;
      if (flags.once && !what.units && (what.colors.length > 1 || what.colors[0] === 'any')) return null;
      const units = what.units ? [what.units] : (what.colors[0] === 'any' ? ['W', 'U', 'B', 'R', 'G'] : what.colors).map((x) => [x]);
      const env = { targets: [], permanent: true, cardName: base.cardName, it: 'self', itKind: 'perm', selfGone: !!c.cost.sacrifice };
      const more = tail.length ? effects(tail.join('. '), env) : [];
      if (!more || env.targets.length) return null;
      return { abilities: units.map((u) => ({ name: `Add ${u.map((x) => `{${x}}`).join('')}`, cost: c.cost, effects: [{ kind: 'addMana', mana: u }, ...more], ...flags })) };
    }
    if (mana) {
      const keys = Object.keys(c.cost).sort().join();
      if (Object.keys(flags).length || c.zone) return null;
      if (keys === 'tap') return { mana };
      if (keys === 'sacrifice,tap' && !mana.units) return { mana: { ...mana, sacrifice: true } };
      return null;
    }
    if (c.cost.tap && c.zone) return null;
    const env = { targets: [], permanent: !c.zone, cardName: base.cardName, equipment: base.equipment, vehicle: base.vehicle, hasX: /X/.test(c.cost.mana ?? '') || !!c.cost.counterX, paidOne: c.cost.sac?.count === 1 ? 'sac' : c.cost.tapOther?.count === 1 ? 'tap' : undefined, ...(c.cost.exileGy?.count === 1 ? { paidCard: true } : {}), ...(c.cost.discard === 1 ? { paidDiscard: true } : {}), it: c.zone ? undefined : 'self', itKind: c.zone ? undefined : 'perm', selfGone: !!(c.cost.sacrifice || c.cost.exileHere || c.cost.bounceSelf), fromGraveyard: c.zone === 'graveyard' };
    const effs = effects(body, env);
    if (!effs || env.upTo) return null;
    if (env.hasX && !flags.xIs && !r2.readsX(effs, env.targets) && !readsXv([effs, env.targets])) return null;
    // Damage from a card that is not on the battlefield still names its source; abilities returning it must not have moved it first.
    if ((c.cost.exileHere || c.cost.bounceSelf) && /"(?:target|what)":"self"/.test(JSON.stringify(effs))) return null;
    return { ability: { name: pretty(body, base), cost: c.cost, ...(env.targets.length ? { targets: env.targets } : {}), effects: effs, ...flags, ...(c.zone ? { zone: c.zone } : {}) } };
  }

  // -------------------------------------------------------------------------
  // Static abilities
  // -------------------------------------------------------------------------
  function statics(line, base) {
    let s = line.replace(/\.$/, '');
    let m;
    let cond;
    if ((m = s.match(/^during your turn, (.+)$/))) { cond = { k: 'yourTurn' }; s = m[1]; } else if ((m = s.match(/^during turns other than yours, (.+)$/))) { cond = { k: 'not', c: { k: 'yourTurn' } }; s = m[1]; } else if ((m = s.match(/^as long as (.+?), (.+)$/))) { cond = condition(m[1], {}); if (!cond) return null; s = m[2]; } else if ((m = s.match(/^(.+) as long as (.+)$/))) { if (!m[1].startsWith('~') && /^(?:its?|they|their)\b/.test(m[2])) return null; cond = condition(m[2], {}); if (!cond) return null; s = m[1]; }
    if (cond && /kicked|died|attacked|inGraveyard/.test(JSON.stringify(cond))) return null;
    if ((m = s.match(/^(.+?) spells (you cast|your opponents cast|cast)? ?cost \{(\d+)\} (less|more) to cast$/)) || (m = s.match(/^()spells (you cast|your opponents cast) cost \{(\d+)\} (less|more) to cast$/))) {
      const q = m[1] === '' || m[1] === 'all' ? {} : noun(`${m[1].replace(/ and /, ' or ')} spells`, { zone: 'stack' });
      if (!q) return null;
      delete q.z;
      return [{ kind: 'costLess', q: query(q), n: Number(m[3]) * (m[4] === 'less' ? 1 : -1), who: m[2] === 'you cast' ? 'you' : m[2] === 'your opponents cast' ? 'opp' : 'any', ...(cond ? { if: cond } : {}) }];
    }
    if (!cond && /^you may play an additional land on each of your turns$/.test(s)) return [{ kind: 'extraLand', n: 1 }];
    if (!cond && /^you have no maximum hand size$/.test(s)) return [{ kind: 'noMaxHand' }];
    if (!cond && base.attaches && !base.equipment && /^you control enchanted (?:creature|permanent|artifact|land)$/.test(s)) return [{ kind: 'control' }];
    const out = (o) => [{ kind: 'bonus', power: 0, toughness: 0, ...o, ...(cond ? { if: cond } : {}) }];
    const subject = (t) => {
      if (t === '~' || t === 'it') return base.creature ? 'self' : null;
      if (/^(?:enchanted|equipped) (?:creature|permanent|land|artifact)$/.test(t)) return base.attaches ? 'attached' : null;
      if (/^(?:each|all) /.test(t)) t = t.replace(/^(?:each|all) /, '');
      else if (!/s( |$)/.test(t)) return null;
      const q = noun(t);
      return q ? query(q) : null;
    };
    const flags = { "can't attack or block": ['cantAttack', 'cantBlock'], "can't attack": ['cantAttack'], "can't block": ['cantBlock'], "can't be blocked": ['unblockable'], "doesn't untap during its controller's untap step": ['doesntUntap'], 'attacks each combat if able': ['mustAttack'] };
    if ((m = s.match(/^~'s power and toughness are each equal to (.+)$/)) && !cond) { const per = amount(m[1], {}); return per && per.n !== 'x' ? out({ to: 'self', power: 1, toughness: 1, per, cda: true }) : null; }
    if ((m = s.match(/^~'s power is equal to (.+)$/)) && !cond) { const per = amount(m[1], {}); return per ? out({ to: 'self', power: 1, per, cda: true }) : null; }
    if ((m = s.match(/^~'s toughness is equal to (.+)$/)) && !cond) { const per = amount(m[1], {}); return per ? out({ to: 'self', toughness: 1, per }) : null; }
    if ((m = s.match(/^(.+?) gets? ([+-])(x|0)\/([+-])(x|0)(?: and (?:has|have) (.+?))?, where x is (.+)$/)) || (m = s.match(/^(.+?) gets? ([+-])(\d+)\/([+-])(\d+) for each (.+) and (?:has|have) (.+)$/))) {
      const isX = / where x is /.test(s);
      const to = subject(m[1]);
      const per = to && (isX ? amount(m[7], {}) : each(m[6], {}));
      const words = isX ? m[6] : m[7];
      const keywords = words ? keywordList(words) : [];
      const v = (sign, t) => (sign === '-' ? -1 : 1) * (t === 'x' ? 1 : Number(t)) || 0;
      if (!per || !keywords) return null;
      return [...out({ to, power: v(m[2], m[3]), toughness: v(m[4], m[5]), per }), ...(keywords.length ? out({ to, keywords }) : [])];
    }
    if ((m = s.match(/^(.+?) gets? ([+-]\d+)\/([+-]\d+) for each (.+)$/))) {
      const to = subject(m[1]); const per = to && !(to !== 'self' && / it$/.test(m[4])) && each(m[4]);
      return per ? out({ to, power: plus(m[2]), toughness: plus(m[3]), per }) : null;
    }
    if ((m = s.match(/^(.+?) gets? ([+-]\d+)\/([+-]\d+)(?:(?:,? and|,) (?:has|have) (.+?))?(?:,? and ((?:can't|doesn't|attacks) .+))?$/))) {
      const to = subject(m[1]);
      const keywords = m[4] ? keywordList(m[4]) : [];
      if (!to || !keywords || (m[5] && !flags[m[5]])) return null;
      const all = [...keywords, ...(m[5] ? flags[m[5]] : [])];
      return out({ to, power: plus(m[2]), toughness: plus(m[3]), ...(all.length ? { keywords: all } : {}) });
    }
    if ((m = s.match(/^(.+?) (?:has|have) (.+)$/))) { const to = subject(m[1]); const keywords = to && keywordList(m[2]); return keywords ? out({ to, keywords }) : null; }
    for (const [words, keywords] of Object.entries(flags)) {
      if (!s.endsWith(` ${words}`)) continue;
      const to = subject(s.slice(0, -words.length - 1));
      return to ? out({ to, keywords }) : null;
    }
    return zones.statics(s, cond, base) ?? r2.statics(s, cond, base);
  }

  // -------------------------------------------------------------------------
  // Whole cards
  // -------------------------------------------------------------------------
  /** Keyword abilities that take a parameter or stand for a longer ability. */
  function keywordAbility(p, def, base) {
    let m;
    const trig = (t) => { (def.triggers ??= []).push(t); return true; };
    if (KEYWORDS[p]) { def.keywords.push(KEYWORDS[p]); return true; }
    if (multipartLine(p, def, parser.part, { noun, query })) return true;
    if (ways.keyword(p, def, base)) return true;
    if (/^(?:devoid|partner|this spell can't be countered|~ can't be countered)$/.test(p)) { if (/counter/.test(p)) def.keywords.push('uncounterable'); return true; }
    if ((m = p.match(/^protection from ((?:white|blue|black|red|green)(?:(?:,? and from |, from )(?:white|blue|black|red|green))*)$/))) { for (const c of m[1].split(/,? and from |, from /)) def.keywords.push(`pro${COLORS[c]}`); return true; }
    if (p === 'protection from all colors') { def.keywords.push('proW', 'proU', 'proB', 'proR', 'proG'); return true; }
    if ((m = p.match(/^ward ((?:\{(?:\d+|[wubrg])\})+)$/))) { def.ward = m[1].toUpperCase(); return true; }
    if ((m = p.match(/^(cycling|basic landcycling|plainscycling|islandcycling|swampcycling|mountaincycling|forestcycling) ((?:\{(?:\d+|[wubrg])\})+)$/))) {
      const land = m[1] === 'basic landcycling' ? { t: ['land'], sup: ['basic'] } : { st: [m[1][0].toUpperCase() + m[1].slice(1).replace('cycling', '')] };
      (def.activated ??= []).push({
        name: m[1][0].toUpperCase() + m[1].slice(1), cost: { mana: m[2].toUpperCase(), discardSelf: true }, zone: 'hand',
        effects: m[1] === 'cycling' ? [{ kind: 'draw', player: 'you', count: 1 }] : [{ kind: 'search', q: query(land), count: 1, to: 'hand' }],
      });
      return true;
    }
    if ((m = p.match(/^flashback ((?:\{(?:\d+|[wubrgx])\})+)$/)) && base.spell) { (def.cast ??= {}).flashback = m[1].toUpperCase(); return true; }
    if ((m = p.match(/^kicker ((?:\{(?:\d+|[wubrg])\})+)$/))) { (def.cast ??= {}).kicker = m[1].toUpperCase(); return true; }
    if ((m = p.match(/^equip ((?:\{(?:\d+|[wubrg])\})+)$/)) && base.equipment) {
      (def.activated ??= []).push({ name: 'Equip', cost: { mana: m[1].toUpperCase() }, targets: [query({ t: ['creature'], ctl: 'you' })], effects: [{ kind: 'attach', target: 'chosen0' }], sorcery: true });
      return true;
    }
    // Mechanics that never do anything in a two-player game or only matter for deck building.
    if (/^(?:myriad|assist|friends forever|doctor's companion|~ can be your commander|choose a background|this ability can't be copied)$/.test(p)) return true;
    if ((m = p.match(/^buyback ((?:\{(?:\d+|[wubrg])\})+)$/)) && base.spell && !def.cast?.kicker) { Object.assign(def.cast ??= {}, { kicker: m[1].toUpperCase(), buyback: true }); return true; }
    if ((m = p.match(/^crew (\d+)$/)) && base.vehicle) { (def.activated ??= []).push({ name: 'Crew', cost: { crew: Number(m[1]) }, effects: [{ kind: 'animate', target: 'self' }] }); return true; }
    if ((m = p.match(/^(evoke|dash|spectacle|blitz) ((?:\{(?:\d+|[wubrg]|[wubrg]\/[wubrg])\})+)$/)) && !def.cast?.kicker && !def.cast?.alt && (m[1] === 'spectacle' || base.creature)) {
      const kicked = { k: 'kicked' };
      (def.cast ??= {}).alt = { name: m[1][0].toUpperCase() + m[1].slice(1), cost: m[2].toUpperCase(), ...(m[1] === 'spectacle' ? { if: { k: 'oppDamaged' } } : {}) };
      const quick = { kind: 'pump', target: 'self', power: 0, toughness: 0, keywords: ['haste'] };
      if (m[1] === 'evoke') trig({ on: 'enters', who: 'self', if: kicked, text: 'Evoked: sacrifice it', effects: [{ kind: 'sacrifice', target: 'self' }] });
      if (m[1] === 'dash') trig({ on: 'enters', who: 'self', if: kicked, text: 'Dash: return it at end of turn', effects: [quick, { kind: 'delay', effects: [{ kind: 'returnToHand', target: 'self' }] }] });
      if (m[1] === 'blitz') { trig({ on: 'enters', who: 'self', if: kicked, text: 'Blitz: sacrifice it at end of turn', effects: [quick, { kind: 'delay', effects: [{ kind: 'sacrifice', target: 'self' }] }] }); trig({ on: 'dies', who: 'self', if: kicked, text: 'Draw a card', effects: [{ kind: 'draw', player: 'you', count: 1 }] }); }
      return true;
    }
    { const x = fixed.keywordAbility(p); if (x) { def.keywords.push(...x); return true; } }
    if (/^(?:convoke|improvise)$/.test(p)) { (def.cast ??= {}).help = p; return true; }
    if ((m = p.match(/^affinity for (.+)$/))) { const q = noun(m[1]); if (!q) return false; ((def.cast ??= {}).less ??= []).push({ n: 1, per: { n: 'count', q: query({ ...q, ctl: 'you' }) } }); return true; }
    if ((m = p.match(/^this spell costs \{(\d+)\} less to cast for each (.+)$/)) || (m = p.match(/^~ costs \{(\d+)\} less to cast for each (.+)$/))) { const per = each(m[2], { cost: true }); if (!per || per.n === 'counters' || per.n === 'named') return false; ((def.cast ??= {}).less ??= []).push({ n: Number(m[1]), per }); return true; }
    if ((m = p.match(/^this spell costs \{(\d+)\} less to cast if (.+)$/))) { const c = condition(m[2], { cost: true }); if (!c || /kicked/.test(JSON.stringify(c))) return false; ((def.cast ??= {}).less ??= []).push({ n: Number(m[1]), if: c }); return true; }
    if ((m = p.match(/^this spell costs \{x\} less to cast, where x is (.+)$/))) { const per = amount(m[1], { static: true, cost: true }); if (!per || per.n === 'named' || per.n === 'x') return false; ((def.cast ??= {}).less ??= []).push({ n: 1, per }); return true; }
    if (/^(?:living weapon|for mirrodin!|job select)$/.test(p) && base.equipment) {
      const t = { 'living weapon': { power: 0, toughness: 0, colors: ['B'], subtypes: ['Phyrexian', 'Germ'] }, 'for mirrodin!': { power: 2, toughness: 2, colors: ['R'], subtypes: ['Rebel'] }, 'job select': { power: 1, toughness: 1, colors: [], subtypes: ['Hero'] } }[p];
      return trig({ on: 'enters', who: 'self', text: p, effects: [{ kind: 'createTokens', count: 1, ...t, attachSource: true }] });
    }
    if ((m = p.match(/^echo ((?:\{(?:\d+|[wubrg])\})+)$/))) return trig({ on: 'upkeep', player: 'you', if: { k: 'recent' }, text: 'Echo', effects: [{ kind: 'may', prompt: `Pay echo ${m[1].toUpperCase()} to keep it?`, cost: m[1].toUpperCase(), effects: [], otherwise: [{ kind: 'sacrifice', target: 'self' }] }] });
    if ((m = p.match(/^(vanishing|fading) (\d+)$/)) && !def.entersCounters) {
      const name = m[1] === 'vanishing' ? 'time' : 'fade';
      def.entersCounters = { name, count: Number(m[2]) };
      const die = [{ kind: 'sacrifice', target: 'self' }];
      return trig({ on: 'upkeep', player: 'you', text: `Remove a ${name} counter`, effects: name === 'time'
        ? [{ kind: 'named', name, count: -1 }, { kind: 'cond', if: { k: 'counters', name, max: 0 }, effects: die }]
        : [{ kind: 'cond', if: { k: 'counters', name, max: 0 }, effects: die, otherwise: [{ kind: 'named', name, count: -1 }] }] });
    }
    if (tx.keyword(p, def, base)) return true;
    if (!base.creature) return false;
    if ((m = p.match(/^toxic (\d+)$/))) { def.toxic = Number(m[1]); return true; }
    if (p === 'evolve') return trig({ on: 'enters', who: query({ t: ['creature'], ctl: 'you', oth: true }), if: { k: 'evolve' }, text: 'Evolve', effects: [{ kind: 'addCounters', target: 'self', count: 1 }] });
    if (p === 'riot') return trig({ on: 'enters', who: 'self', text: 'Riot', effects: [], modes: [{ text: 'Put a +1/+1 counter on it', effects: [{ kind: 'addCounters', target: 'self', count: 1 }] }, { text: 'It gains haste', effects: [{ kind: 'pump', target: 'self', power: 0, toughness: 0, keywords: ['haste'] }] }] });
    if (p === 'melee') return trig({ on: 'attacks', who: 'self', text: 'Melee', effects: [{ kind: 'pump', target: 'self', power: 1, toughness: 1 }] });
    if ((m = p.match(/^unearth ((?:\{(?:\d+|[wubrg])\})+)$/))) { (def.activated ??= []).push({ name: 'Unearth', cost: { mana: m[1].toUpperCase() }, zone: 'graveyard', sorcery: true, effects: [{ kind: 'fromGraveyard', target: 'self', to: 'battlefield', haste: true, exileIfLeaves: true }, { kind: 'delay', effects: [{ kind: 'exile', target: 'self' }] }] }); return true; }
    if ((m = p.match(/^bloodthirst (\d+)$/)) && !def.entersCounters) { def.entersCounters = { count: Number(m[1]), if: { k: 'oppDamaged' } }; return true; }
    if ((m = p.match(/^renown (\d+)$/))) return trig({ on: 'combatDamagePlayer', who: 'self', if: { k: 'counters', name: 'renowned', max: 0 }, text: `Renown ${m[1]}`, effects: [{ kind: 'addCounters', target: 'self', count: Number(m[1]) }, { kind: 'named', name: 'renowned', count: 1 }] });
    if ((m = p.match(/^fabricate (\d+)$/))) return trig({ on: 'enters', who: 'self', text: `Fabricate ${m[1]}`, effects: [], modes: [{ text: `Put ${m[1]} +1/+1 counters on it`, effects: [{ kind: 'addCounters', target: 'self', count: Number(m[1]) }] }, { text: `Create ${m[1]} 1/1 Servo tokens`, effects: [{ kind: 'createTokens', count: Number(m[1]), power: 1, toughness: 1, colors: [], subtypes: ['Servo'], artifact: true }] }] });
    if ((m = p.match(/^modular (\d+)$/)) && !def.entersCounters) {
      def.entersCounters = { count: Number(m[1]) };
      return trig({ on: 'dies', who: 'self', text: 'Move its +1/+1 counters', targets: [query({ all: ['artifact', 'creature'] })], effects: [{ kind: 'may', prompt: 'Put its +1/+1 counters on that artifact creature?', effects: [{ kind: 'addCounters', target: 'chosen0', count: 1, per: { n: 'counters', of: 'self' } }] }] });
    }
    if ((m = p.match(/^soulshift (\d+)$/))) return trig({ on: 'dies', who: 'self', text: `Soulshift ${m[1]}`, targets: [query({ z: 'gy', st: ['Spirit'], mvmax: Number(m[1]), ctl: 'you' })], effects: [{ kind: 'may', prompt: 'Return that Spirit card to your hand?', effects: [{ kind: 'fromGraveyard', target: 'chosen0', to: 'hand' }] }] });
    if ((m = p.match(/^outlast ((?:\{(?:\d+|[wubrg])\})+)$/))) { (def.activated ??= []).push({ name: 'Outlast', cost: { mana: m[1].toUpperCase(), tap: true }, effects: [{ kind: 'addCounters', target: 'self', count: 1 }], sorcery: true }); return true; }
    if ((m = p.match(/^scavenge ((?:\{(?:\d+|[wubrg])\})+)$/)) && def.power !== undefined) { if (def.power > 0) (def.activated ??= []).push({ name: 'Scavenge', cost: { mana: m[1].toUpperCase(), exileSelf: true }, zone: 'graveyard', targets: [query({ t: ['creature'] })], effects: [{ kind: 'addCounters', target: 'chosen0', count: def.power }], sorcery: true }); return true; }
    const dies = (c, counters) => trig({ on: 'dies', who: 'self', if: { k: c }, text: 'Return it to the battlefield', effects: [{ kind: 'fromGraveyard', target: 'self', to: 'battlefield', ownerControls: true, counters }] });
    if (p === 'undying') return dies('noPlus', 1);
    if (p === 'persist') return dies('noMinus', -1);
    if (p === 'exalted') return trig({ on: 'attacksAlone', who: query({ t: ['creature'], ctl: 'you' }), text: 'Exalted', effects: [{ kind: 'pump', target: 'subject', power: 1, toughness: 1 }] });
    if (p === 'battle cry') return trig({ on: 'attacks', who: 'self', text: 'Battle cry', effects: [{ kind: 'pump', target: query({ t: ['creature'], atk: true, oth: true }), power: 1, toughness: 0 }] });
    if ((m = p.match(/^bushido (\d+)$/))) { for (const on of ['blocks', 'becomesBlocked']) trig({ on, who: 'self', text: `Bushido ${m[1]}`, effects: [{ kind: 'pump', target: 'self', power: Number(m[1]), toughness: Number(m[1]) }] }); return true; }
    if ((m = p.match(/^afterlife (\d+)$/))) return trig({ on: 'dies', who: 'self', text: `Afterlife ${m[1]}`, effects: [{ kind: 'createTokens', count: Number(m[1]), power: 1, toughness: 1, colors: ['W', 'B'], subtypes: ['Spirit'], keywords: ['flying'] }] });
    if ((m = p.match(/^annihilator (\d+)$/))) return trig({ on: 'attacks', who: 'self', text: `Annihilator ${m[1]}`, effects: [{ kind: 'edict', player: 'opponent', q: query({}), count: Number(m[1]) }] });
    if (p === 'extort') return trig({ on: 'cast', player: 'you', text: 'Extort', effects: [{ kind: 'may', prompt: 'Extort: pay {W/B}?', cost: '{W/B}', effects: [{ kind: 'loseLife', player: 'eachOpponent', amount: 1 }, { kind: 'gainLife', player: 'you', amount: 1 }] }] });
    return false;
  }

  const ways = makeWays({ noun, num, N, effects: (t, e) => effects(t, e), modeOf, trigger, singular, condition, each, amount });
  const splitKeywords = (line) => line.replace(/\.$/, '').split(/[,;] (?!from )/).map((x) => x.trim());

  /** Convert a card, given its printed characteristics (`meta`). Returns a definition or null. */
  function convert(card, meta, rawText) {
    // Kindred cards only differ in having creature types.
    meta = { ...meta, cardTypes: meta.cardTypes.filter((t) => t !== 'kindred' && t !== 'tribal') };
    const types = meta.cardTypes;
    const spell = types.includes('instant') || types.includes('sorcery');
    if (types.some((t) => !TYPES.includes(t))) return null;
    const subs = meta.subtypes;
    if (subs.some((x) => ['Saga', 'Class', 'Case', 'Room', 'Spacecraft', 'Fortification', 'Siege', 'Adventure', 'Omen', 'Background', 'Attraction', 'Contraption'].includes(x))) return null;
    if (types.length === 0 || (types.includes('land') && meta.manaCost)) return null;
    const vehicle = subs.includes('Vehicle');
    const creature = types.includes('creature') || vehicle;
    const base = { cardName: card.name, creature, vehicle, spell, equipment: subs.includes('Equipment'), attaches: subs.includes('Equipment') || subs.includes('Aura'), hasX: /\{X\}/.test(meta.manaCost ?? ''), colors: meta.colors, subtypes: subs };
    let quotes;
    const isWalker = types.includes('planeswalker');
    if (isWalker && (meta.loyalty === undefined || creature || spell)) return null;
    if (isWalker || (spell && /emblem with/.test(rawText))) {
      const masked = maskQuotes(isWalker ? walkerNames(card, rawText) : rawText);
      quotes = masked.quotes;
      rawText = masked.text;
    }
    let text = rawText.replace(/\r/g, '').replace(/−/g, '-').replace(/’/g, "'");
    const names = [card.name, ...(meta.supertypes.includes('legendary') ? [card.name.split(',')[0], card.name.split(' of ')[0], card.name.split(' the ')[0]] : [])];
    names.push(...r2t.nicknames(card.name, rawText));
    text = text.replace(/\beach (land|artifact|enchantment) (you control )?gets ([+-]\d+\/[+-]\d+) as long as it's a creature\b/gi, (_m, t, y, n) => `${t} creatures ${y ?? ''}get ${n}`);
    text = fixed.quotes(text, names);
    for (const n of [...new Set(names)].sort((a, b) => b.length - a.length)) text = text.replace(new RegExp(`(?<![A-Za-z])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`, 'g'), '~');
    text = text.toLowerCase().replace(/\bthis (?:creature|artifact|land|enchantment|aura|equipment|permanent|card|vehicle|spacecraft|saga|class|case|room|token)\b/g, '~').replace(/[ \t]+/g, ' ').replace(/ +([.,])/g, '$1').replace(/\benters the battlefield\b/g, 'enters');
    text = r2.early(text, card, meta, rawText);
    if (quotes) base.quotes = quotes.map((raw) => ({ raw, low: raw.toLowerCase().replace(/−/g, '-').replace(/’/g, "'").replace(/\bthis (?:emblem|token|creature)\b/g, '~').replace(/\benters the battlefield\b/g, 'enters') }));
    if (spell) text = text.replace(/\bthis spell deals\b/g, '~ deals').replace(/\bthis spell was kicked\b/g, '~ was kicked');
    // "It" right after the card itself was named means the card.
    text = text.replace(/\b(if (?:~|this spell) was (?:kicked|bargained)[^,.]*, )it deals\b/g, '$1~ deals').replace(/\b(if ~ isn't a creature, )it becomes\b/g, '$1~ becomes').replace(/\b(sacrifice ~ and )it deals\b/g, '$1~ deals')
      .replace(/\b(if ~ isn't a creature, put an? [a-z]+ counter on )it\b/g, '$1~')
      // The one time limit at the end covers both halves.
      .replace(/(becomes? (?:an )?artifact creatures? with base power and toughness \d+\/\d+) and gains ([a-z ,]+?) until end of turn/g, '$1 until end of turn. it gains $2 until end of turn');
    parser.cardName = card.name.toLowerCase();
    failed.clear();
    let lines = zones.joinRows(text.split('\n').map((l) => l.trim().replace(new RegExp(`^(?:${ABILITY_WORDS}) — `), '')).map(tx.unword).map(A.words).filter((l) => l && l !== '.'));
    lines = rules.prepare(ways.prepare(lines, base).map(r2t.words), card, base);
    if (spell) lines = r2t.joinInstead(lines);
    const spellLines = [];

    const def = { ...meta, keywords: [] };
    const env = { targets: [], permanent: false, cardName: card.name, hasX: base.hasX, ...(base.quotes ? { quotes: base.quotes } : {}) };
    const spellEffects = [];
    parser.rejected = null;
    failed.clear();
    A.setCard({ name: card.name, raw: rawText, type: meta.supertypes.join(' '), cost: meta.manaCost ?? '' });
    if (creature && (meta.power === undefined || meta.toughness === undefined) && !def.choose?.some((x) => x.c === 'word')) {
      const star = (v) => v === undefined || v === '*' || /^-?\d+$/.test(v) || /^\d+\+\*$/.test(v);
      if (!star(card.power) || !star(card.toughness)) return null;
    }
    const manaColors = new Set();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      parser.rejected = line;
      const bare = line.replace(/\.$/, '');
      if (/^•/.test(line)) return null;
      const bullets = [];
      if (/ —$/.test(line) || /^choose .+\.$/.test(line)) while (lines[i + 1]?.startsWith('•')) bullets.push(lines[++i].replace(/^• ?/, ''));
      const extraCost = bare.match(/^as an additional cost to cast this spell, (.+)$/);
      if (extraCost && !def.cast?.additional) {
        const c = costOf(extraCost[1]);
        const odd = !c || c.zone || c.cost.mana || c.cost.tap || c.cost.sacrifice || c.cost.exileSelf || ['counter', 'counterX', 'addCounter', 'discardHand', 'bounceSelf', 'exileHere', 'take', 'millCards', 'exertThis', 'untapThis'].some((k) => c.cost[k]);
        if (!odd) {
          (def.cast ??= {}).additional = c.cost;
          if (c.cost.sac?.count === 1) env.paidOne = 'sac';
          continue;
        }
      }
      const mine = ways.line(bare, def, base, env, () => (/^(?:•|\+ )/.test(lines[i + 1] ?? '') ? lines[++i] : undefined));
      if (mine === false) { if (!bullets.length && R2.castLine(bare, def, base)) continue; return null; }
      if (mine) continue;
      if (extraCost) return null;
      let m;
      // Keywords.
      const kw = /^this spell costs /.test(line) ? [bare] : splitKeywords(line);
      const saved = JSON.stringify(def);
      if (!bullets.length && kw.every((p) => keywordAbility(p, def, base) || A.keyword(p, def, base) || r2.keyword(p, def, base) || rules.keyword(p, def, base) || R2.keyword(p, def, base))) continue;
      for (const k of Object.keys(def)) delete def[k];
      Object.assign(def, JSON.parse(saved));
      if (!bullets.length && R2.castLine(bare, def, base)) continue;
      if (spell) {
        if ((m = bare.replace(/^(choose one)\. if .+ instead$/, base.modesPaid || base.noCommander ? '$1' : '$&').match(/^choose (one|two|one or both|one or more)(?: —)?$/)) && bullets.length) {
          if (env.targets.length || spellEffects.length) return null;
          const list = bullets.map((b) => modeOf(b, () => ({ targets: [], permanent: false, cardName: card.name, hasX: base.hasX }), base));
          if (list.some((x) => !x)) return null;
          const [min, max] = { one: [1, 1], two: [2, 2], 'one or both': [1, 2], 'one or more': [1, list.length] }[m[1]];
          (def.cast ??= {}).modes = { min, max, list };
          continue;
        }
        const several = bullets.length && !env.targets.length && !spellEffects.length && !def.cast?.modes ? A.choose(bare, bullets.length) : null;
        if (several && !several.fresh) {
          const list = bullets.map((b) => modeOf(b, () => ({ targets: [], permanent: false, cardName: card.name, hasX: base.hasX }), base));
          if (list.some((x) => !x) || (!several.repeat && list.length < several.min)) return null;
          (def.cast ??= {}).modes = { ...several, list };
          continue;
        }
        if (bullets.length || def.cast?.modes) return null;
        if (base.paidSpell) return null;
        const own = /^when you (?:cycle|cast) /.test(line) && trigger(line, bullets, base);
        if (own) { (def.triggers ??= []).push(...own); continue; }
        const clean = snapshot(env);
        let effs = effects(line, env);
        if (!effs && !spellEffects.length) { restore(env, clean); effs = ways.spellText(line, env, def, base); }
        if (!effs || env.upTo) return null;
        spellLines.push(line);
        spellEffects.push(...effs);
        continue;
      }
      if ((m = bare.match(/^enchant (.+)$/)) && subs.includes('Aura')) {
        const whole = rules.enchant(m[1], base);
        const q = whole ?? noun(m[1]);
        if (!q || def.targets) return null;
        def.targets = [{ for: 'spell', kind: typeof q === 'string' ? q : query(q) }];
        continue;
      }
      if (isWalker) {
        const own = walkers.loyalty(line, base);
        if (own === null) return null;
        if (own) { (def.activated ??= []).push(...own); continue; }
        const quick = walkers.instantLoyalty(line);
        if (quick) { def.quickLoyalty = quick.if ?? { k: 'or', any: [{ k: 'yourTurn' }, { k: 'not', c: { k: 'yourTurn' } }] }; continue; }
      }
      // Permanents.
      if (!bullets.length && tx.line(bare, def, base)) continue;
      if (/^~ enters tapped$/.test(bare)) { def.entersTapped = true; continue; }
      if (multipartLine(bare, def, parser.part, { noun, query })) continue;
      if ((m = bare.match(/^~ enters tapped unless (.+)$/))) {
        const c = condition(m[1], {}) ?? (/^you control an? /.test(m[1]) && / or an? /.test(m[1]) ? condition(m[1].replace(/ or an? /, ' or '), {}) : null);
        if (!c) return null;
        def.entersTappedUnless = c;
        continue;
      }
      if (A.line(bare, def, base)) continue;
      if ((m = bare.match(new RegExp(`^~ enters with ${N} (${COUNTERS}) counters? on it$`))) && !def.entersCounters) { def.entersCounters = { name: m[2], count: num(m[1]) }; continue; }
      if ((m = bare.match(new RegExp(`^~ enters with x (${COUNTERS}) counters? on it$`))) && !def.entersCounters && base.hasX) { def.entersCounters = { name: m[1], count: 1, per: { n: 'x' } }; continue; }
      if (creature && !def.blockLimit) {
        if (/^~ can't be blocked by more than one creature$/.test(bare)) { def.blockLimit = { max: 1 }; continue; }
        if (/^~ can't be blocked except by two or more creatures$/.test(bare)) { def.keywords.push('menace'); continue; }
        if ((m = bare.match(/^~ can't be blocked by (.+)$/))) { const q = noun(m[1]); if (!q) return null; def.blockLimit = { q: query(q) }; continue; }
      }
      if ((m = bare.match(new RegExp(`^(?:if ~ was kicked, it enters|~ enters) with (${N}|x) ([+-])1/[+-]1 counters? on it(?: for each (.+))?$`))) && creature) {
        if (def.entersCounters || (m[1] === 'x' && !base.hasX)) return null;
        const per = m[1] === 'x' ? { n: 'x' } : m[4] ? each(m[4]) : undefined;
        if (m[4] && (!per || m[1] === 'x')) return null;
        def.entersCounters = { count: (m[1] === 'x' ? 1 : num(m[1])) * (m[3] === '-' ? -1 : 1), ...(per ? { per } : {}), ...(/^if/.test(bare) ? { if: { k: 'kicked' } } : {}) };
        continue;
      }
      if (/^~ attacks each combat if able$/.test(bare) && creature) { def.keywords.push('mustAttack'); continue; }
      if (/^~ can block only creatures with flying$/.test(bare) && creature) { def.keywords.push('blocksOnlyFlying'); continue; }
      if (/^~ can't be blocked$/.test(bare) && creature) { def.keywords.push('unblockable'); continue; }
      if (/^~ can't block$/.test(bare) && creature) { def.keywords.push('cantBlock'); continue; }
      if (/^~ doesn't untap during your untap step$/.test(bare)) { def.keywords.push('doesntUntap'); continue; }
      if (!bullets.length && zones.line(bare, def, base)) continue;
      if (!bullets.length && r2.line(bare, def, base)) { if (base.done) break; continue; }
      const t = trigger(line, bullets, base);
      if (t) { (def.triggers ??= []).push(...t); continue; }
      if (bullets.length && /: choose one —$/.test(line)) {
        // One ability per mode: the mode is chosen as it is activated.
        const each1 = bullets.map((b) => activated(line.replace(/choose one —$/, b.replace(/^[a-z' ,!-]+ — /, '')), base)?.ability);
        if (each1.some((x) => !x || x.once || x.times || x.onceEver)) return null;
        (def.activated ??= []).push(...each1);
        continue;
      }
      if (bullets.length) return null;
      const a = activated(line, base);
      if (a?.mana) {
        const joined = R2.joinInto(def, a.mana);
        if (joined === null) return null;
        if (joined) continue;
        // Several plain mana abilities act as one source offering either colour.
        if (a.mana.units || def.mana?.units || a.mana.sacrifice || def.mana?.sacrifice) { if (def.mana) return null; def.mana = a.mana; continue; }
        for (const c of [...(def.mana?.colors ?? []), ...a.mana.colors]) manaColors.add(c);
        def.mana = { colors: [...manaColors] };
        continue;
      }
      if (a?.abilities) { (def.activated ??= []).push(...a.abilities); continue; }
      if (a) { (def.activated ??= []).push(a.ability); continue; }
      const st = statics(line, base);
      if (st) { (def.static ??= []).push(...st); continue; }
      if (fixed.line(line, bullets, base, def)) continue;
      if (r2.last(bare, bullets, def, base)) continue;
      if (rules.line(line, bullets, base, def)) continue;
      if (!bullets.length && r2t.line(bare, def, base)) continue;
      if (R2.line(line, bullets, def, base)) continue;
      return null;
    }
    parser.rejected = null;
    if (def.quickLoyalty) {
      for (const a of def.activated ?? []) if (a.cost.loyalty !== undefined) a.instantIf = def.quickLoyalty;
      delete def.quickLoyalty;
    }
    if (def.hasOwnProperty('loyalty') && meta.loyalty === 'X') {
      if (!base.hasX || def.entersCounters) return null;
      def.loyalty = 0;
      def.entersCounters = { name: 'loyalty', count: 1, per: { n: 'x' } };
    }
    if (types.includes('land')) {
      const basics = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
      const own = subs.filter((x) => basics[x]).map((x) => basics[x]);
      if (own.length && def.mana && !R2.plain(def.mana)) { if (!R2.joinInto(def, { colors: own })) return null; } else if (own.length) { def.mana = { colors: [...new Set([...own, ...(def.mana?.colors ?? [])])] }; }
    }
    if (!r2.finish(def, base, spellEffects)) return null;
    if (spell) {
      if (spellEffects.length) def.spellEffects = spellEffects;
      if (env.targets.length) def.targets = env.targets.map((kind) => ({ for: 'spell', kind }));
      if (!spellEffects.length && !def.cast?.modes) return null;
    } else if (subs.includes('Aura') && !def.targets) return null;
    if (types.includes('land') && !def.mana && !def.activated && !def.triggers && !def.static && !def.cloneOf) return null;
    if (!ways.finish(def, base, spellLines)) { parser.rejected = `(${lines.at(-1)})`; return null; }
    // An X or kicker that nothing reads means the text was misunderstood.
    const all = JSON.stringify(def);
    if (base.hasX && !r2.readsX(all) && !readsXv(def) && !(r2t.isWide() && all.includes('{"n":"spent"}'))) return null;
    if (def.cast?.kicker && !def.cast.buyback && !def.cast.modes?.kickedMax && !all.includes('{"k":"kicked"}')) return null;
    // A "*" size must be defined by the card's own text.
    if (creature && (meta.power === undefined || meta.toughness === undefined) && !def.choose?.some((x) => x.c === 'word')) {
      const sizes = (def.static ?? []).filter((x) => x.to === 'self' && x.per && !x.if && (x.power === 1 || x.toughness === 1));
      const own = sizes.length && { power: sizes.some((x) => x.power === 1) ? 1 : 0, toughness: sizes.some((x) => x.toughness === 1) ? 1 : 0 };
      if (!own || sizes.length > 2 || (meta.power === undefined) !== (own.power === 1) || (meta.toughness === undefined) !== (own.toughness === 1)) return null;
      def.power ??= 0;
      def.toughness ??= 0;
    }
    if (!fixed.sound(def)) return null;
    if (!zones.linkUp(def, spell)) return null;
    def.keywords = [...new Set(def.keywords)];
    // Combat keywords printed on an instant or sorcery change how its damage works.
    if (spell && def.keywords.some((k) => k === 'trample' || k === 'wither')) { parser.rejected = `${def.keywords.join(', ')} on a spell`; return null; }
    rules.others(def);
    if (!tidy(def, spell)) { parser.rejected = '(what "other" means)'; return null; }
    noteTokens(def, spell);
    if (!r2t.finish(def)) return null;
    def.autoConverted = true;
    void ctlFix;
    return def;
  }

  const isOther = (e) => typeof e?.target === 'string' && e.target.startsWith('q:') && !!JSON.parse(e.target.slice(2)).oth;

  /** Corrections that need the whole list of steps. False: the text can't be told apart. */
  function tidy(def, spell) {
    for (const a of def.activated ?? []) if (a.if?.k === 'inGraveyard' && !a.zone) { a.zone = 'graveyard'; delete a.if; }
    return steps(def, spell, /"chosen\d"|"mem"|"kind":"(?:createTokens|namedToken|copyToken|fromGraveyard)"/.test(JSON.stringify(def)));
  }
  /** `spoken`: the text names a target or makes something that "other" can refer to. */
  function steps(x, spell, spoken) {
    if (!x || typeof x !== 'object') return true;
    if (Array.isArray(x)) {
      let until = false, looked = false, taken = false, aside = false;
      for (let i = 0; i < x.length; i++) {
        const e = x[i];
        if (!e || typeof e !== 'object') continue;
        // "Each player loses 1 life for each card in their graveyard": one player at a time.
        if (typeof e.kind === 'string' && e.player === 'eachPlayer' && e.per && JSON.stringify(e.per).includes('"of":"eachPlayer"')) {
          x[i] = { kind: 'eachDoes', player: 'eachPlayer', effects: [JSON.parse(JSON.stringify(e).replaceAll('"eachPlayer"', '"each"'))] };
          continue;
        }
        if (e.kind === 'eachDoes') e.effects = JSON.parse(JSON.stringify(e.effects).replaceAll('"player":"eachPlayer"', '"player":"each"'));
        if (e.kind === 'gather' || e.kind === 'gatherUntil') { until = e.kind === 'gatherUntil'; looked = true; taken = aside = false; } else if (e.kind === 'take') {
          if (until) { e.found = true; until = false; }
          // The revealed cards are sorted after the rest have gone.
          if (aside && !e.add && e.to !== 'none') { x.splice(i, 0, { kind: 'gather', from: ['mem'] }); aside = false; i++; }
          if (!e.add) taken = e.to;
        } else if (e.kind === 'place') {
          until = false;
          if (e.what === 'pool' && e.keep && taken === 'none') aside = true;
          if (e.what === 'mem') taken = taken === 'none' ? 'moved' : taken;
        }
        if (e.kind === 'cond' && e.if?.a?.seen && !(looked && taken)) delete e.if.a.seen;
        // A second offer only stands while the card is where it was.
        const prev = x[i - 1];
        if (offers(prev, 'battlefield') && offers(e, 'hand') && e.otherwise) x[i] = { kind: 'cond', if: { k: 'memIn', zone: 'library' }, effects: [e] };
        // "Other creatures" after "Zombies you control".
        if (spell && isOther(e) && !spoken) {
          const a = prev && typeof prev.target === 'string' && prev.target.startsWith('q:') ? JSON.parse(prev.target.slice(2)) : null;
          const b = JSON.parse(e.target.slice(2));
          if (!a?.st || a.oth) return false;
          delete b.oth;
          e.target = query({ ...b, nst: a.st });
        }
      }
    }
    return Object.values(x).every((v) => steps(v, spell, spoken));
  }
  const offers = (e, to) => e?.kind === 'cond' && e.if?.a?.n === 'mem' && e.effects.length === 1 && e.effects[0].kind === 'playerMay' && e.effects[0].effects.some((x) => x.kind === 'place' && x.what === 'mem' && x.to === to);

  /** Tokens that a later part of the same text speaks of are remembered as they are made. */
  function noteTokens(x, spell) {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) x.forEach((e, i) => {
      if (e?.kind !== 'createTokens' && e?.kind !== 'namedToken') return;
      for (const later of x.slice(i + 1)) {
        if (/"(?:target|of|a|b|to|source|host|what)":"mem"|"n":"mem"/.test(JSON.stringify(later)) || (spell && /\\"oth\\":true/.test(JSON.stringify(later)))) { e.note = true; break; }
        if (['gather', 'gatherUntil', 'take', 'copyToken', 'manifest', 'createTokens', 'namedToken', 'recall', 'drawReveal'].includes(later?.kind)) break;
      }
    });
    Object.values(x).forEach((v) => noteTokens(v, spell));
  }

  /** Convert text written inside another card, such as the abilities of a token. */
  const nested = (card, meta, text) => {
    const rejected = parser.rejected;
    const outer = A.setCard({ name: '', raw: '', type: '' });
    const own = r2.setCard(null);
    const def = convert(card, meta, text);
    A.setCard(outer);
    r2.setCard(own);
    parser.rejected = rejected;
    return def;
  };
  /** Did exactly one earlier effect of this text do `what`, to just the kind of thing the words name? */
  const priorDid = (env, what, words) => {
    const kinds = { lifeLost: ['loseLife'], lifeGained: ['gainLife'], damage: ['damage', 'divide'], discarded: ['discard'], destroyed: ['destroy'], left: ['edict'], counters: ['removeCounters'], milled: ['mill'] }[what];
    const did = (env.prior ?? []).filter((e) => kinds?.includes(e.kind));
    if (did.length !== 1 || (what === 'lifeLost' && (env.prior ?? []).some((e) => e.kind === 'damage'))) return false;
    if (what !== 'destroyed' && what !== 'left') return true;
    const word = words.match(/^(creature|permanent|artifact|enchantment|land)s? (?:destroyed|sacrificed)/)?.[1];
    if (word === 'permanent') return true;
    const t = did[0].kind === 'edict' ? did[0].q : did[0].target;
    const q = t?.startsWith('q:') ? t : env.targets?.[Number(t?.slice(6))];
    return !!word && !!q?.startsWith('q:') && JSON.stringify(JSON.parse(q.slice(2)).t) === JSON.stringify([word]);
  };
  const A = amountsParser({ N, num, query, COLORS, COUNTERS, GRANTABLE, KEYWORDS, singular, nested, priorDid, keywordList, noun, amount, obj, player, clause, effects, condition, each, sentence, snapshot, restore });
  const walkers = makeWalkerRules({ noun, clause, parseSentence, effects, obj, player, statics, trigger, activated, condition, amount, token, addTarget, query, snapshot, restore, singular, pretty, sentence, keywordList, COUNTERS });
  const tx = makeTriggers({ cardIt: () => (r2t.isWide() ? { it: 'subject', env: { itKind: 'card' } } : {}), payMore: (s, env) => r2t.payment(s, env), amount, keywordList, query, num, N, singular, KEYWORDS, noun, obj, player, clause, condition, eventOf, effects, parseSentence, snapshot, restore, sentence, pretty });
  const rules = makeRules({ keywordAbility: (p, def, base) => keywordAbility(p, def, base), noun, plainNoun, obj, player, addTarget, amount, each, keywordList, condition, effects, clause, parseSentence, statics, trigger, activated, eventOf: (t) => eventOf(t) ?? tx.event(t) ?? rules.event(t, {}), token, typeWord, singular, query, num, N, COLORS, KEYWORDS, GRANTABLE, COUNTERS, sentence, snapshot, restore, modeOf, pretty, fixed: () => fixed, fixedSpell: (t) => { const q = noun(t, { zone: 'stack' }); if (q) delete q.z; return q; } });
  const fixed = makeStatics({ rules, noun, obj, amount, each, keywordList, condition, effects, trigger, activated, statics, typeWord, singular, query, num, COLORS, KEYWORDS, COUNTERS, N, verbsMore: (...x) => R2.verbs(...x) });
  const scaled = (text, per, env) => {
    const e = clause(text, env);
    return e?.length === 1 && !e[0].per && ['damage', 'pump', 'addCounters', 'draw', 'gainLife', 'loseLife', 'mill', 'createTokens', 'namedToken', 'copyToken'].includes(e[0].kind) && !(e[0].kind === 'pump' && e[0].keywords) ? [{ ...e[0], per }] : null;
  };
  const zones = makeZones({ num, query, N, COUNTERS, COLORS, singular, noun, obj, player, addTarget, amount, each, clause, parseSentence, effects, condition, sentence, keywordList, scaled, selfName: () => parser.cardName });
  const r2 = makeR2({ N, num, query, noun, obj, player, clause, parseSentence, effects, condition, amount, each, eventOf, keywordAbility, countKeyword: (p, def, base) => A.keyword(p, def, base), keywordList, singular, nested, snapshot, restore, sentence, addTarget, COLORS, COUNTERS, costOf, activated, statics, trigger, modeOf, typeWord, KEYWORDS, pretty, requote: A.requote });
  /** A target or group "with mana value X" reads the X as well. */
  const readsXv = (x) => /\\?"xv\\?"/.test(JSON.stringify(x));
  /** Again without flavour names of abilities and short names of legendary cards, when it can't be read as printed. */
  function convertAny(card, meta, rawText) {
    const def = convert(card, meta, rawText);
    if (def) return def;
    const plain = rules.plainText(card, meta, rawText);
    if (plain === null) return null;
    const why = parser.rejected;
    const out = convert(card, meta, plain);
    if (!out) parser.rejected ??= why;
    return out;
  }
  const r2t = makeR2Tokens({ selfName: () => parser.cardName, payment: tx.payment, N, num, query, COLORS, COUNTERS, KEYWORDS, singular, A, noun, amount, each, obj, player, clause, parseSentence, effects, condition, sentence, pretty, keywordList, snapshot, restore, addTarget, trigger, activated, statics, eventOf, costOf, keyword: keywordAbility });
  /** A second try with the wider descriptions of parser-r2-tokens-words.mjs, only for what is not understood without them. */
  const twice = (read) => {
    const def = read();
    if (def || r2t.isWide()) return def;
    r2t.widen(true);
    parser.stuckAt = null;
    let more;
    try { more = read(); } finally { r2t.widen(false); }
    return more && r2t.printed(more, parser);
  };
  const R2 = makeR2Mana({ noun, num, N, amount, each, condition, effects: (t, e) => effects(t, e), trigger, singular, A, keywordList, pretty, query, player, statics: (l, b) => statics(l, b), castLine: (l, d, b) => ways.line(l, d, b, {}, () => undefined), obj, costOf, payOne: (p) => ways.payOne(p), eventOf, nested, activated, clause, staticLine: (l, b) => { const d = {}; return fixed.line(l, [], b, d) ? d.static : null; } });
  const wrapped = R2.wrap(convertAny, new Proxy({}, { get: (_t, k) => parser[k], set: (_t, k, v) => { parser[k] = v; return true; } }));
  const parser = { convert: (card, meta, text) => twice(() => wrapped(card, structuredClone(meta), text)), twice, noun, effects, statics, rejected: null, part: null, cardName: '', setCards: (f) => { parser.cards = f; r2t.setCards(f); } };
  return parser;
}
