// Rules text about amounts, counters, tokens with abilities, activation costs and choosing several modes.
// card-parser.mjs asks these functions first; each returns null when it does not know the text.

const PLUS = '(?:\\+1/\\+1|-1/-1)';
/** Patterns are built from long word lists, so each is compiled only once. */
const compiled = new Map();
const rx = (source) => { let r = compiled.get(source); if (!r) compiled.set(source, r = new RegExp(source)); return r; };
const ctr = (w) => ({ '+1/+1': '+1', '-1/-1': '-1', 'first strike': 'firstStrike', 'double strike': 'doubleStrike' })[w] ?? w;
/** Words in front of an ability that have no rules meaning. */
const WORDS = /^(?:domain|cohort|rally|inspired|bloodrush|tempting offer|join forces|kinship|radiance|chroma|descend \d+|fathomless descent|void|converge|adamant|addendum|parley|will of the council|council's dilemma|secret council|imprint|strange new worlds|paradox|repartee|opus|infusion|increment|hero's reward|renew|grandeur|sweep) — /;
/** Creature types that only tokens have. */
const TOKEN_TYPES = ['Servo', 'Scion', 'Spawn', 'Pilot', 'Germ', 'Army', 'Thopter', 'Mercenary', 'Citizen', 'Survivor', 'Camarid', 'Caribou', 'Saproling', 'Sand', 'Serf', 'Tetravite', 'Pentavite', 'Triskelavite', 'Balloon', 'Inkling', 'Splinter', 'Prism', 'Orb', 'Deserter', 'Graveborn', 'Reflection', 'Sculpture', 'Hamster', 'Mite', 'Fractal', 'Eldrazi', 'Phyrexian', 'Hero'];
/** Counters whose rules are not played out, so they must not be given as if they were plain markers. */
const SPECIAL = new Set(['rad', 'lore', 'loyalty', 'defense', 'experience', 'poison', 'energy', 'bounty', 'ticket', 'decayed', 'exalted', 'finality', 'shield', 'stun']);
const DONE_OK = new Set(['finality', 'shield', 'stun']);
const TOKENS = { map: 'Map', gold: 'Gold', lander: 'Lander', junk: 'Junk', mutagen: 'Mutagen', treasure: 'Treasure', food: 'Food', clue: 'Clue', blood: 'Blood' };

export function amountsParser(h) {
  const { N, num, query, COLORS, COUNTERS, GRANTABLE, KEYWORDS, singular } = h;
  const ADJ = 'flying|first strike|double strike|deathtouch|haste|hexproof|indestructible|lifelink|menace|reach|trample|vigilance|shadow|stun|shield|finality';
  const CTR = `${PLUS.slice(3, -1)}|${COUNTERS}|${ADJ}`;
  const quotes = [];
  const known = new Map();
  let card = { name: '', raw: '', type: '' };

  // --- quoted abilities --------------------------------------------------
  /** Replace quoted text by «n» so its punctuation cannot end the sentence around it. */
  const stash = (text) => text.replace(/["“]([^"“”]*)["”]/g, (_m, body, at, all) => {
    const words = body.trim().replace(/[.,]$/, '');
    if (!known.has(words)) { known.set(words, quotes.length); quotes.push(words); }
    const after = all.slice(at + _m.length);
    return `«${known.get(words)}»${/[.]$/.test(body.trim()) && /^\s+(?!and |or |until )/.test(after) ? '.' : /,$/.test(body.trim()) && !/^,/.test(after) ? ',' : ''}`;
  });
  const unstash = (text) => text.replace(/«(\d+)»/g, (_m, i) => `"${quotes[Number(i)].replaceAll('~', 'this token')}"`);

  /** The same text with its quotes back, "~" left as it is. */
  const requote = (text) => text.replace(/«(\d+)»/g, (_m, i) => `"${quotes[Number(i)]}"`);

  /** Engine data for abilities written on a token. */
  function tokenAbilities(ids, subtypes, as = {}) {
    let text = as.words ? ids.join('\n') : ids.map((i) => quotes[i].replace(/,$/, '')).join('\n');
    // A token whose own ability makes a token with an ability: "... with '{r}: this token gets +1/+0 until end of turn.'"
    text = text.replace(/ with '((?:when|whenever|\{).+?\.?)'(?=\.?$)/s, (_x, q) => ` with "${q.replaceAll('this token', '~')}"`);
    // A named token speaks of itself by its name.
    if (as.name) text = text.replaceAll(as.name.toLowerCase(), '~');
    const creature = !as.types || as.types.includes('creature');
    // Inside the quotes "~" must mean the token, not the card that makes it.
    for (const m of card.raw.matchAll(/["“]([^"“”]*)["”]/g)) if (card.name && [card.name, ...(/legendary/i.test(card.type) ? [',', ' of ', ' the '].map((x) => card.name.split(x)[0]) : [])].some((n) => m[1].includes(n))) return null;
    const def = h.nested({ name: 'This token', power: '1', toughness: '1' }, { cardTypes: as.types ?? ['creature'], supertypes: [], subtypes, manaCost: null, keywords: [], ...(creature ? { power: 1, toughness: 1 } : {}) }, text);
    if (!def) return null;
    if (as.types) { delete def.typeLine; if (def.targets && !subtypes.includes('Aura')) return null; }
    const { cardTypes, supertypes, subtypes: _s, manaCost, power, toughness, autoConverted, keywords, ...rest } = def;
    void cardTypes; void supertypes; void _s; void manaCost; void power; void toughness; void autoConverted;
    if (Object.keys(rest).some((k) => !['triggers', 'activated', 'static', 'mana', 'blockLimit', 'toxic', 'ward', ...(as.types ? ['targets', 'cantBlockQ', 'entersTapped'] : [])].includes(k))) return null;
    const show = text.replaceAll('~', 'this token').replace(/\{([a-z\d/]+)\}/g, (x) => x.toUpperCase());
    return { text: show.split('\n').map((l) => `${l[0].toUpperCase()}${l.slice(1)}.`).join('\n'), ...(keywords.length ? { keywords } : {}), ...rest };
  }

  /** "2/2 green Wolf creature tokens with flying and "...": size may be X. */
  function token(text, env) {
    const m = text.match(/^(tapped )?(legendary )?(\d+|x)\/(\d+|x) ((?:white|blue|black|red|green|colorless)(?:(?:, and |, | and )(?:white|blue|black|red|green))*) ([a-z' -]+?) creature tokens?(?: named ([a-z' ,-]+?))?(?: with (.+?))?( that's tapped and attacking| that are tapped and attacking| that's attacking| tapped and attacking)?$/);
    if (!m) return null;
    if ((m[3] === 'x') !== (m[4] === 'x') || (m[3] === 'x' && !env.hasX) || / that's attacking$/.test(m[9] ?? '')) return null;
    const colors = m[5] === 'colorless' ? [] : m[5].split(/, and |, | and /).map((c) => COLORS[c]);
    const words = m[6].split(' ');
    const sub = words.filter((w) => w !== 'artifact' && w !== 'enchantment');
    if (sub.some((w) => !tokenType(w)) || !sub.length) return null;
    const ids = [];
    let keywords = [];
    if (m[8]) {
      const rest = m[8].replace(/,? ?(?:and )?«(\d+)»/g, (_x, i) => { ids.push(Number(i)); return ''; }).trim();
      if (rest) { keywords = h.keywordList(rest); if (!keywords) return null; }
    }
    const subtypes = sub.map(tokenType);
    const abilities = ids.length ? tokenAbilities(ids, subtypes) : undefined;
    if (ids.length && !abilities) return null;
    const x = m[3] === 'x';
    const title = (t) => t.replace(/(^|[ -])([a-z])/g, (_x, a, b) => a + b.toUpperCase());
    return {
      kind: 'createTokens', power: x ? 1 : Number(m[3]), toughness: x ? 1 : Number(m[4]), ...(x ? { perPower: { n: 'x' } } : {}), colors, subtypes, ...(m[7] ? { name: title(m[7]) } : {}),
      ...(keywords.length ? { keywords } : {}), ...(words.includes('artifact') ? { artifact: true } : {}), ...(words.includes('enchantment') ? { enchantment: true } : {}),
      ...(m[1] || m[9] ? { tapped: true } : {}), ...(m[9] ? { attacking: true } : {}), ...(m[2] ? { legendary: true } : {}), ...(abilities ? { abilities } : {}),
    };
  }

  /** A subtype as written on a token. */
  const tokenType = (w) => singular.get(w) ?? TOKEN_TYPES.find((t) => t.toLowerCase() === w);

  // --- nouns -------------------------------------------------------------
  /** Phrases the noun parser leaves to us; returns the text without them and the query parts they stand for. */
  function noun(text) {
    const q = {};
    let s = ` ${text.trim()} `;
    const take = (re, fn) => { const m = s.match(re); if (m) { fn(m); s = s.replace(re, ' '); } };
    take(rx(` (?:with|that (?:has|have)) (?:an?|one or more) (${CTR}) counters? on (?:it|them)(?= )`), (m) => { if (m[1] !== '+1/+1') q.cn = ctr(m[1]); else q.ctr = true; });
    take(/ (?:with|that (?:has|have)) (?:a counter|counters|one or more counters) on (?:it|them)(?= )/, () => { q.cn = 'any'; });
    take(/ that entered(?: the battlefield)? this turn(?= )/, () => { q.fresh = true; });
    take(/ that attacked this turn(?= )/, () => { q.raided = true; });
    take(/ attached to (?:it|~)(?= )/, () => { q.att = true; });
    const kind = s.match(/ ([a-z'-]+) (permanents?)(?= )/);
    if (kind && singular.has(kind[1])) { q.st = [singular.get(kind[1])]; s = s.replace(kind[0], ` ${kind[2]}`); }
    return Object.keys(q).length ? { text: s.trim(), q } : null;
  }

  // --- amounts -----------------------------------------------------------
  const STATIC_OK = new Set(['count', 'hand', 'const', 'sum', 'max', 'min', 'times', 'half', 'life', 'handOf', 'library', 'graveyard', 'poison', 'experience', 'distinct', 'devotion', 'domain', 'party', 'cardTypes', 'turn', 'spells', 'named', 'countersOn', 'greatest', 'total', 'counters']);
  /** Static abilities must not read power, toughness or keywords, which they may themselves change. */
  function staticSafe(a) {
    if (!a || typeof a !== 'object') return true;
    if (a.n && !STATIC_OK.has(a.n)) return false;
    if ((a.n === 'greatest' || a.n === 'total') && !['mv', 'counters'].includes(a.of)) return false;
    if (a.n === 'distinct' && a.of === 'power') return false;
    if (typeof a.who === 'string' && /^(?:chosen|trigger|controllerOf)/.test(a.who)) return false;
    if (typeof a.of === 'string' && /^(?:chosen|subject)/.test(a.of)) return false;
    return Object.values(a).every(staticSafe);
  }
  const isStatic = (env) => !env.targets;
  /** The cost of a spell in hand may read anything except the spell itself. */
  const safe = (a, env) => !isStatic(env) || (env.cost ? !/"of":"(?:self|attachedTo|subject|chosen)|"n":"named"/.test(JSON.stringify(a)) : staticSafe(a));

  /** Whose hand, life or graveyard. */
  function whose(text, env) {
    if (text === 'your') return 'you';
    if (/^(?:target (?:player|opponent))'s$/.test(text)) return h.player(text.slice(0, -2), env);
    if (/^(?:that player|the player)'s$|^their$/.test(text)) return env.who && !/^each/.test(env.who) ? env.who : env.who ? null : env.trigger ? env.eventPlayer ?? null : null;
    if (/^(?:an opponent|each opponent|your opponent)'s$|^your opponents'$/.test(text)) return 'opponent';
    if (/^(?:its controller|that creature's controller)'s$/.test(text)) return h.player(text.slice(0, -2), env);
    return null;
  }
  /** Which object a possessive names, for its power, toughness, mana value or counters. */
  function objectOf(text, env) {
    const s = text.trim();
    if (/^(?:~|this)$/.test(s)) return env.permanent || isStatic(env) ? 'self' : null;
    if (/^(?:enchanted|equipped) (?:creature|permanent|artifact|land)$/.test(s)) return env.permanent || isStatic(env) ? 'attachedTo' : null;
    if (/^(?:it|that creature|that permanent|the creature)$/.test(s)) return isStatic(env) ? 'self' : env.itKind === 'perm' && (s === 'it' || env.it !== 'self' || env.selfToo) && /^(?:self|subject|attachedTo|chosen[012])$/.test(env.it ?? '') ? env.it : null;
    if (/^target /.test(s) && env.targets) { const o = h.obj(s, env, { group: false }); return /^chosen[012]$/.test(o ?? '') ? o : null; }
    return null;
  }

  const TURN = [
    [/^life (?:you(?:'ve)? gained|you gained) this turn$/, 'gained', 'you'], [/^life you(?:'ve)? lost this turn$/, 'lost', 'you'], [/^life (?:your opponents have|your opponents|that player|an opponent) lost this turn$/, 'lost', 'opp'],
    [/^creatures? that died this turn$/, 'died', 'any'], [/^creatures? that died under your control this turn$/, 'died', 'you'], [/^creatures? you controlled that died this turn$/, 'died', 'you'],
    [/^cards? you(?:'ve| have) drawn this turn$/, 'drawn', 'you'], [/^cards? you(?:'ve| have) discarded this turn$/, 'discarded', 'you'], [/^cards? (?:your opponents have|your opponents) discarded this turn$/, 'discarded', 'opp'],
    [/^permanents? you(?:'ve)? sacrificed this turn$/, 'sacrificed', 'you'], [/^(?:creatures? you attacked with|creatures? you control that attacked|attacking creatures? you control) this turn$/, 'attackers', 'you'], [/^creatures? that attacked this turn$/, 'attackers', 'any'],
    [/^lands? (?:that )?entered(?: the battlefield)? under your control this turn$/, 'inLand', 'you'], [/^creatures? (?:that )?entered(?: the battlefield)? under your control this turn$/, 'inCreature', 'you'],
    [/^artifacts? (?:that )?entered(?: the battlefield)? under your control this turn$/, 'inArtifact', 'you'], [/^tokens? you(?:'ve)? created this turn$/, 'tokens', 'you'],
  ];
  const DONE = [
    [/^life lost this way$/, 'lifeLost'], [/^life gained this way$/, 'lifeGained'], [/^damage dealt this way$/, 'damage'], [/^cards? (?:discarded|you discarded) this way$/, 'discarded'],
    [/^(?:creatures?|permanents?|artifacts?|enchantments?|lands?|nonland permanents?|artifacts? and\/or enchantments?) destroyed this way$/, 'destroyed'],
    [/^(?:creatures?|permanents?|lands?|artifacts?) sacrificed this way$/, 'left'], [/^counters? removed this way$/, 'counters'], [/^cards? milled this way$/, 'milled'],
  ];

  /** Something that can be counted: "creatures you control", "cards in their hand". Works for one and many. */
  function counted(text, env) {
    const s = text.trim().replace(/\b(instant|artifact|creature|enchantment|land|aura)(s?) and (sorcery|enchantment|artifact|land|equipment|creature)/, '$1$2 or $3').replace(/\binstant\/sorcery\b/, 'instant or sorcery');
    let m;
    if ((m = s.match(/^(?:other )?(creatures?|cards?) (?:named|you control named) ~( in all graveyards| in your graveyard| on the battlefield| you control)?$/)) && card.name && !/^other/.test(s)) {
      const gy = / graveyard/.test(m[2] ?? '');
      if (/^card/.test(m[1]) !== gy) return null;
      return { n: 'count', q: query({ ...(gy ? { z: 'gy' } : { t: ['creature'] }), nm: card.name, ...(/your|you control/.test(s) ? { ctl: 'you' } : {}) }) };
    }
    for (const [re, fact, who] of TURN) if (re.test(s)) return { n: 'turn', f: fact, who };
    for (const [re, what] of DONE) if (re.test(s)) return env.targets && h.priorDid(env, what, s) ? { n: 'done', what } : null;
    if (/^colors? among (?:the )?(.+)$/.test(s)) { const q = h.noun(s.replace(/^colors? among (?:the )?/, '')); return q ? { n: 'distinct', of: 'color', q: query(q) } : null; }
    if (/^basic land types? among lands you control$/.test(s)) return { n: 'domain' };
    if (/^creatures? in your party$/.test(s)) return { n: 'party' };
    if (/^card types? among cards in your graveyard$/.test(s)) return { n: 'cardTypes' };
    if (/^experience counters? you have$/.test(s)) return { n: 'experience', who: 'you' };
    if (/^opponents? you have$|^opponents?$/.test(s)) return { n: 'const', v: 1 };
    if ((m = s.match(/^poison counters? (your|that player|target opponent|your opponents) (?:has|have)$/))) return { n: 'poison', who: m[1] === 'your opponents' ? 'opponent' : h.player(m[1], env) };
    if ((m = s.match(/^different (powers|names|mana values) among (.+)$/))) { const q = h.noun(m[2]); return q ? { n: 'distinct', of: { powers: 'power', names: 'name', 'mana values': 'mv' }[m[1]], q: query(q) } : null; }
    if ((m = s.match(/^differently named (.+)$/))) { const q = h.noun(m[1]); return q ? { n: 'distinct', of: 'name', q: query(q) } : null; }
    if ((m = s.match(/^(other )?(.*?)spells? (you|your opponents)(?:'ve| have)? cast this turn$/)) && !m[1]) { const q = m[2].trim() ? h.noun(`${m[2].trim()} spell`, { zone: 'stack' }) : {}; if (!q) return null; delete q.z; return { n: 'spells', q: query(q), who: m[3] === 'you' ? 'you' : 'opp' }; }
    if ((m = s.match(/^cards? in (.+?) hand$/))) { const p = whose(m[1], env); return p === 'you' ? { n: 'hand', who: 'you' } : p ? { n: 'handOf', who: p } : null; }
    if ((m = s.match(/^cards? in (.+?) library$/))) { const p = whose(m[1], env); return p ? { n: 'library', who: p } : null; }
    if ((m = s.match(/^cards? in (.+?) graveyard$/)) && m[1] !== 'your') { const p = whose(m[1], env); return p ? { n: 'graveyard', who: p } : null; }
    if ((m = s.match(/^(.*?cards?) in (?:all graveyards|each graveyard|graveyards|(your) graveyard|(your opponents'|an opponent's) graveyards?)$/))) { const q = /^cards?$/.test(m[1]) ? { z: 'gy' } : h.noun(m[1], { zone: 'gy' }); return q ? { n: 'count', q: query({ ...q, ...(m[2] ? { ctl: 'you' } : m[3] ? { ctl: 'opp' } : {}) }) } : null; }
    if ((m = s.match(rx(`^(?:(${CTR}) )?counters? on (.+)$`)))) {
      const name = m[1] ? ctr(m[1]) : 'any';
      const o = objectOf(m[2], env);
      if (o) return { n: 'countersOn', name, of: o };
      const q = h.noun(m[2].replace(/^(?:all|the) /, ''));
      return q ? { n: 'countersOn', name, of: query(q) } : null;
    }
    if ((m = s.match(/^(.+?) (?:that player controls|they control)$/))) {
      const opp = env.targets && ((env.who && /^chosen/.test(env.who) && env.targets[Number(env.who.slice(6))] === 'opponent') || env.who === 'eachOpponent' || (!env.who && env.oppEvent));
      const q = opp ? h.noun(m[1]) : null;
      return q && !q.ctl ? { n: 'count', q: query({ ...q, ctl: 'opp' }) } : null;
    }
    const q = h.noun(s);
    return q ? { n: 'count', q: query(q) } : null;
  }

  function amount(text, env) {
    const a = amountOf(text.trim(), env);
    return a && safe(a, env) ? a : null;
  }
  function amountOf(s, env) {
    let m;
    if (/^\d+$/.test(s)) return { n: 'const', v: Number(s) };
    if ((m = s.match(/^(?:twice|two times|three times) (.+)$/))) { const a = h.amount(m[1], env); return a ? { n: 'times', a, by: s.startsWith('three') ? 3 : 2 } : null; }
    if ((m = s.match(/^half (.+?)(?:, | )rounded (up|down)$/))) { const a = h.amount(m[1], env); return a ? { n: 'half', a, ...(m[2] === 'up' ? { up: true } : {}) } : null; }
    if ((m = s.match(/^(.+?) (plus|minus) (.+)$/))) {
      const a = num(m[1]) ? { n: 'const', v: num(m[1]) } : h.amount(m[1], env);
      const b = a && (num(m[3]) ? { n: 'const', v: num(m[3]) } : h.amount(m[3], env));
      return b ? { n: 'sum', all: [a, m[2] === 'minus' ? { n: 'times', a: b, by: -1 } : b] } : null;
    }
    if ((m = s.match(/^the (greatest|highest|total) (power|toughness|mana value) (?:among|of) (.+)$/))) {
      const gy = m[3].match(/^(.*?cards) in your graveyard$/);
      const q = gy ? h.noun(gy[1], { zone: 'gy' }) : h.noun(m[3]);
      return q ? { n: m[1] === 'total' ? 'total' : 'greatest', of: m[2] === 'mana value' ? 'mv' : m[2], q: query(gy ? { ...q, ctl: 'you' } : q) } : null;
    }
    if ((m = s.match(/^(.+?) life total$/))) { const p = whose(m[1], env); return p ? { n: 'life', who: p } : null; }
    if (/^half your starting life total$/.test(s)) return { n: 'const', v: 10 };
    if (/^your starting life total$/.test(s)) return { n: 'const', v: 20 };
    if ((m = s.match(/^your devotion to (white|blue|black|red|green)(?: and (white|blue|black|red|green))?$/))) return { n: 'devotion', c: [m[1], m[2]].filter(Boolean).map((c) => COLORS[c]) };
    if ((m = s.match(/^the (?:sacrificed|tapped) (?:creature|permanent|artifact|land)'s (power|toughness|mana value)$/))) { env.it = 'paid'; return env.paidOne && (!/^the tapped/.test(s) || env.paidOne === 'tap') ? { n: 'paid', of: m[1] === 'mana value' ? 'mv' : m[1] } : null; }
    if ((m = s.match(/^(?:that spell's|its) mana value$/)) && env.on === 'cast') return { n: 'mv', of: 'subject' };
    if ((m = s.match(/^(.+?)(?:'s) (power|toughness|mana value)$/)) || (m = s.match(/^(its) (power|toughness|mana value)$/))) {
      const o = objectOf(m[1] === 'its' ? 'it' : m[1], env);
      return o ? { n: m[2] === 'mana value' ? 'mv' : m[2], of: o } : null;
    }
    if (/^that (?:damage|life|much|many)$|^the (?:damage|amount of damage) dealt$/.test(s)) return env.eventAmount ? { n: 'event' } : null;
    if ((m = s.match(/^the (?:number|amount|total number|total amount) of (.+)$/))) return counted(m[1], env);
    if ((m = s.match(/^the (life lost|damage dealt|life gained) this way$/))) return counted(`${m[1]} this way`, env);
    return null;
  }
  function each(text, env = {}) {
    const s = text.trim().replace(/^1 life/, 'life');
    if (/^time /.test(s) || /^(?:of those|of them)/.test(s)) return null;
    const a = counted(s, env);
    return a && safe(a, env) ? a : null;
  }

  // --- clauses -----------------------------------------------------------
  const PER_OK = ['damage', 'pump', 'addCounters', 'draw', 'gainLife', 'loseLife', 'mill', 'createTokens', 'namedToken', 'named', 'addMana', 'energy', 'playerCounters', 'discard', 'bolster', 'amass', 'incubate'];
  /** Multiply the single effect of a clause that names one of something. */
  function scale(effs, per) {
    if (!effs || effs.length !== 1 || effs[0].per || effs[0].perPower || !PER_OK.includes(effs[0].kind) || (effs[0].kind === 'pump' && effs[0].keywords)) return null;
    return [{ ...effs[0], per }];
  }
  const X = { n: 'x' };
  /** The same words with "a" in place of an unknown number, to be scaled. */
  const one = (text, env) => { const e = h.clause(text, env); return e && e.length === 1 ? e : null; };

  /** Target places for something divided among targets. */
  function divideAmong(text, n, env, what) {
    if (n > 5 || env.targets.length || env.upTo) return null;
    let m;
    let rep;
    let kind;
    if ((m = text.match(/^(any number of|one or two|one, two, or three|up to two|up to three|up to four) (?:target (.+)|targets)$/))) {
      if (/^up to/.test(m[1]) && env.trigger) return null;
      rep = { 'any number of': n, 'one or two': 2, 'one, two, or three': 3, 'up to two': 2, 'up to three': 3, 'up to four': 4 }[m[1]];
      if (!m[2]) kind = { t: ['creature', 'planeswalker'], pl: 'any' };
      else {
        const both = m[2].match(/^(.+?) and\/or players$/);
        const oth = m[2].match(/^other (.+)$/);
        if (oth && !env.permanent) return null;
        kind = h.noun(both ? both[1] : m[2]);
        if (kind && both) kind = { ...kind, pl: 'any' };
      }
    }
    if (!kind) return null;
    const out = [];
    for (let i = 0; i < n; i++) { env.targets.push(query({ ...kind, rep: Math.min(rep, n), ...(/^(?:any number of|up to)/.test(text) && i === 0 && !env.trigger ? {} : {}) })); out.push(`chosen${i}`); }
    env.it = undefined; env.itKind = undefined; env.many = true;
    return [{ kind: 'divide', what, targets: out }];
  }

  /** Put counters (named or +1/+1) on something. */
  function putCounters(word, count, per, on, env) {
    const name = ctr(word);
    if (SPECIAL.has(name) && !DONE_OK.has(name)) return null;
    const several = on.match(/^each of (up to )?(two|three|four|x) (other )?target (.+)$/);
    if (several) {
      const n = num(several[2]);
      if (!n || env.targets.length || env.upTo || (several[3] && !env.permanent)) return null;
      const q = h.noun(several[4]);
      if (!q) return null;
      const out = [];
      for (let i = 0; i < n; i++) {
        env.targets.push(query({ ...q, ...(several[3] ? { oth: true } : {}), ...(i ? { diff: true } : {}), ...(several[1] ? { opt: true } : {}) }));
        out.push(counterEffect(name, count, per, `chosen${i}`));
      }
      env.it = undefined; env.itKind = undefined; env.many = true;
      return out;
    }
    const o = /^(?:that|this) creature$/.test(on) ? h.obj('it', env) : h.obj(on, env);
    if (!o || (o === 'self' && env.selfGone)) return null;
    return [counterEffect(name, count, per, o)];
  }
  const counterEffect = (name, count, per, target) => (name === '+1' || name === '-1'
    ? { kind: 'addCounters', target, count: name === '-1' ? -count : count, ...(per ? { per } : {}) }
    : { kind: 'named', name, count, ...(per ? { per } : {}), ...(target !== 'self' ? { target } : {}) });

  function clause(s, env) {
    let m;
    if (/^choose (?:up to one )?target /.test(s) && !/ and |opponent|player/.test(s)) { const o = h.obj(s.slice(7), env, { group: false }); return o ? [] : null; }
    if ((m = s.match(/^(you may )?tap or untap (.+)$/))) {
      const o = h.obj(m[2], env, { group: false });
      if (!o) return null;
      const untap = m[1] ? [{ kind: 'may', prompt: 'Untap it?', effects: [{ kind: 'untap', target: o }] }] : [{ kind: 'untap', target: o }];
      return [{ kind: 'may', prompt: m[1] ? 'Tap it?' : 'Tap it? (Otherwise it is untapped.)', effects: [{ kind: 'tap', target: o }], otherwise: untap }];
    }
    if ((m = s.match(/^(~|it|that creature|that permanent|that land|target .+?) (?:doesn't|don't) untap during (your|its controller's) next untap step$/))) {
      const o = h.obj(m[1], env, { group: false });
      return o && (m[2] !== 'your' || o === 'self') && !(o === 'self' && env.selfGone) ? [{ kind: 'tap', target: o, stun: true, keep: true }] : null;
    }
    if ((m = s.match(/^lands you control don't untap during your next untap step$/))) return [{ kind: 'tap', target: query({ t: ['land'], ctl: 'you' }), stun: true, keep: true }];
    if ((m = s.match(/^you may have (.+?) (lose|gain|draw|discard|mill|deal|get|fight|connive|explore)\b(.*)$/))) {
      const effs = h.clause(`${m[1]} ${m[2]}s${m[3]}`, env);
      return effs?.length ? [{ kind: 'may', prompt: h.sentence(`have ${m[1]} ${m[2]}${m[3]}`, env), effects: effs }] : null;
    }
    if ((m = s.match(rx(`^(return .+ to the battlefield(?: tapped)?(?: under (?:your|its owner's) control)?) with (?:an additional )?(?:${N} )?(?:additional )?(${CTR}) counters? on it$`)))) {
      const effs = h.clause(m[1], env);
      const e = effs?.length === 1 && effs[0];
      const name = ctr(m[3]);
      if (!e || e.kind !== 'fromGraveyard' || e.counters || (SPECIAL.has(name) && !DONE_OK.has(name))) return null;
      return [{ ...e, with: { name, count: m[2] ? num(m[2]) : 1 } }];
    }
    if ((m = s.match(/^(~|it|that creature) endures (\d+)$/))) {
      const o = h.obj(m[1], env, { group: false });
      const n = Number(m[2]);
      if (o !== 'self' && o !== 'subject') return null;
      return [{ kind: 'may', prompt: `Endure ${n}: put ${n} +1/+1 counter${n === 1 ? '' : 's'} on it? (Otherwise create a ${n}/${n} Spirit.)`, effects: [{ kind: 'addCounters', target: o, count: n }], otherwise: [{ kind: 'createTokens', count: 1, power: n, toughness: n, colors: ['W'], subtypes: ['Spirit'] }] }];
    }
    if ((m = s.match(/^sacrifice (~|it) unless you (pay ((?:\{(?:[wubrgc]|\d+)\})+)|discard a card)$/)) && env.permanent && !env.selfGone && (m[1] === '~' || env.it === 'self')) {
      const lose = [{ kind: 'sacrifice', target: 'self' }];
      if (m[3]) return [{ kind: 'may', prompt: h.sentence(`pay ${m[3]} to keep ~`, env), cost: m[3].toUpperCase(), effects: [], otherwise: lose }];
      return [{ kind: 'cond', if: { k: 'hand', max: 0 }, effects: lose, otherwise: [{ kind: 'may', prompt: h.sentence('discard a card to keep ~', env), effects: [{ kind: 'discard', player: 'you', count: 1 }], otherwise: lose }] }];
    }
    // "Do this if that holds."
    if ((m = s.match(/^(.+?) if (.+)$/)) && !/ (?:if able|unless|instead)\b/.test(s) && !/^(?:if|you may|until|for|choose|when)/.test(s) && !/,/.test(m[2])) {
      const before = h.snapshot(env);
      const effs = h.clause(m[1], env);
      const c = effs?.length && h.condition(m[2], env);
      if (c) return [{ kind: 'cond', if: c, effects: effs }];
      h.restore(env, before);
    }
    // Amounts written after the thing they apply to.
    if ((m = s.match(/^(.+? deals?) damage to (.+?) equal to (.+)$/)) && !/ and /.test(m[2])) {
      if (/^target .+ deals?$/.test(m[1]) && /^itself$/.test(m[2])) {
        const o = h.obj(m[1].replace(/ deals?$/, ''), env, { group: false });
        const per = o === 'chosen0' && amount(m[3], env);
        return per ? [{ kind: 'damage', target: 'chosen0', amount: 1, per, from: 'chosen0' }] : null;
      }
      // "its power" after "to target creature" could mean either creature unless the source is this one.
      if (/^target/.test(m[1]) || (/\bits?\b/.test(m[3]) && /target/.test(m[2]) && env.permanent)) return null;
      const effs = h.clause(`${m[1]} 1 damage to ${m[2]}`, env);
      const per = effs && effs.every((e) => e.kind === 'damage' && !e.per) && h.amount(m[3], env);
      return per ? effs.map((e) => ({ ...e, per })) : null;
    }
    if ((m = s.match(/^(.+?) for each (.+)$/)) && !/^(?:search|look|for|you may)\b/.test(s) && !/ where /.test(s)) {
      const before = h.snapshot(env);
      const per = each(m[2], env);
      const effs = per && !/\bx\b/.test(m[1]) && scale(one(m[1], env), per);
      if (effs) return effs;
      h.restore(env, before);
    }
    if ((m = s.match(/^for each (.+?), (.+)$/)) && !/\bthat (?:creature|player|opponent|permanent|card|land)\b|\bits?\b|\btarget\b/.test(m[2])) {
      const per = each(m[1], env);
      return per && !/\bx\b/.test(m[2]) && !/^(?:you may|choose)/.test(m[2]) ? scale(one(m[2], env), per) : null;
    }
    // Counters.
    if ((m = s.match(rx(`^put (?:(${N})|(x)|(that many)|(a number of)) (${CTR}) counters? on (.+?)(?: equal to (.+))?$`)))) {
      const [, n1, , isX, many, number, word, on, eq] = m;
      if (!!number !== !!eq || (isX && !env.hasX) || (many && !env.eventAmount)) return null;
      const effs = putCounters(word, n1 && !number ? num(n1) : 1, isX ? X : many ? { n: 'event' } : undefined, on, env);
      if (!effs || !eq) return effs;
      const per = h.amount(eq, env);
      return per ? effs.map((e) => ({ ...e, per })) : null;
    }
    if ((m = s.match(rx(`^put an? (${ADJ}) counter or an? (${ADJ}) counter on `)))) return null;
    if ((m = s.match(rx(`^distribute (two|three|four|five) (${PLUS}|${ADJ}) counters among (.+)$`)))) { const e = divideAmong(m[3], num(m[1]), env, 'counters'); if (e && ctr(m[2]) !== '+1') e[0].name = ctr(m[2]); return e; }
    if ((m = s.match(/^(~|it) deals (\d+) damage divided as you choose among (.+)$/)) && (m[1] === '~' || !env.permanent || env.it === 'self')) return divideAmong(m[3], Number(m[2]), env, 'damage');
    if ((m = s.match(rx(`^double the number of (?:(${CTR}) counters|(each kind of counter)) on (.+)$`)))) { const o = h.obj(m[3], env); return o ? [{ kind: 'doubleCounters', target: o, ...(m[2] ? { name: 'any' } : m[1] === '+1/+1' ? {} : { name: ctr(m[1]) }) }] : null; }
    if ((m = s.match(rx(`^move (?:(${N})|(all)) (${CTR}) counters? from (.+?) (?:onto|to) (.+)$`)))) {
      const a = h.obj(m[5], env, { group: false });
      const b = a && h.obj(m[6], env, { group: false });
      if (!b || a === b) return null;
      return [{ kind: 'moveCounters', from: a, to: b, ...(m[4] === '+1/+1' ? {} : { name: ctr(m[4]) }), ...(m[3] ? {} : { count: num(m[2]) }) }];
    }
    if ((m = s.match(/^put (?:its|~'s|those) (\+1\/\+1 )?counters on (.+)$/)) && (env.selfGone || env.subjectGone) && !/^put those/.test(s)) {
      const from = env.selfGone ? 'self' : 'subject';
      const to = h.obj(m[2], env, { group: false });
      return to && to !== from ? [{ kind: 'moveCounters', from, to, ...(m[1] ? {} : { name: 'any' }) }] : null;
    }
    if ((m = s.match(rx(`^remove (?:(${N})|(all)) (?:(${CTR}) )?counters? from (.+)$`)))) {
      if (!m[3] && !m[4]) return null;
      const o = h.obj(m[5], env);
      if (!o || (o === 'self' && env.selfGone)) return null;
      if (m[3]) return [{ kind: 'removeCounters', target: o, name: m[4] ? ctr(m[4]) : 'any' }];
      const name = ctr(m[4]);
      if (name === '+1' || name === '-1') return [{ kind: 'named', name, count: -num(m[1]), ...(o !== 'self' ? { target: o } : {}) }];
      return [{ kind: 'named', name, count: -num(m[1]), ...(o !== 'self' ? { target: o } : {}) }];
    }
    if ((m = s.match(rx(`^(?:(you|each opponent|target player|target opponent|each player|that player|its controller) )?gets? (${N}|x|that many) (poison|experience) counters?$`)))) {
      const p = m[1] ? h.player(m[1], env) : /^gets/.test(s) ? env.who ?? null : 'you';
      if (!p || (m[2] === 'x' && !env.hasX) || (m[2] === 'that many' && !env.eventAmount)) return null;
      return [{ kind: 'playerCounters', player: p, name: m[4], count: num(m[2]) ?? 1, ...(m[2] === 'x' ? { per: X } : m[2] === 'that many' ? { per: { n: 'event' } } : {}) }];
    }
    if ((m = s.match(/^you get (that many|x) \{e\}$/))) return m[1] === 'x' ? (env.hasX ? [{ kind: 'energy', count: 1, per: X }] : null) : env.eventAmount ? [{ kind: 'energy', count: 1, per: { n: 'event' } }] : null;
    // Keyword actions.
    if ((m = s.match(rx(`^proliferate(?:| (twice)| (${N}) times)$`)))) return Array.from({ length: m[1] ? 2 : m[2] ? num(m[2]) : 1 }, () => ({ kind: 'proliferate' }));
    if ((m = s.match(/^populate(?:| (twice))$/))) return Array.from({ length: m[1] ? 2 : 1 }, () => ({ kind: 'populate' }));
    if ((m = s.match(/^amass (?:([a-z]+) )?(\d+|x)$/)) && (m[2] !== 'x' || env.hasX)) { const st = m[1] ? singular.get(m[1]) : 'Zombie'; return st ? [{ kind: 'amass', subtype: st, count: m[2] === 'x' ? 1 : Number(m[2]), ...(m[2] === 'x' ? { per: X } : {}) }] : null; }
    if ((m = s.match(/^(bolster|incubate) (\d+|x)$/)) && (m[2] !== 'x' || env.hasX)) return [{ kind: m[1], count: m[2] === 'x' ? 1 : Number(m[2]), ...(m[2] === 'x' ? { per: X } : {}) }];
    if ((m = s.match(/^support (\d+)$/))) { const n = Number(m[1]); const w = ['', '', 'two', 'three', 'four'][n]; return n === 1 ? clause(`put a +1/+1 counter on up to one ${env.permanent ? 'other ' : ''}target creature`, env) : w ? putCounters('+1/+1', 1, undefined, `each of up to ${w} ${env.permanent ? 'other ' : ''}target creatures`, env) : null; }
    if ((m = s.match(rx(`^investigate (?:(twice)|(${N}|x) times)$`))) && (m[2] !== 'x' || env.hasX)) return [{ kind: 'namedToken', name: 'Clue', count: m[1] ? 2 : m[2] === 'x' ? 1 : num(m[2]), ...(m[2] === 'x' ? { per: X } : {}) }];
    if ((m = s.match(/^(monstrosity|adapt) x$/)) && env.hasX && env.permanent) return m[1] === 'adapt' ? [{ kind: 'cond', if: { k: 'noPlus' }, effects: [{ kind: 'addCounters', target: 'self', count: 1, per: X }] }] : [{ kind: 'cond', if: { k: 'counters', name: 'monstrous', max: 0 }, effects: [{ kind: 'addCounters', target: 'self', count: 1, per: X }, { kind: 'named', name: 'monstrous', count: 1 }] }];
    if ((m = s.match(/^(.+?) explores(?:, then it explores again)?$/)) && !/again/.test(s)) { const o = h.obj(m[1], env, { group: false }); return o && o !== 'attachedTo' ? [{ kind: 'explore', target: o }] : null; }
    if ((m = s.match(/^(.+?) connives(?: (\d+|x))?$/)) && (m[2] !== 'x' || env.hasX)) { const o = h.obj(m[1], env, { group: false }); return o && o !== 'attachedTo' ? [{ kind: 'connive', target: o, count: m[2] && m[2] !== 'x' ? Number(m[2]) : 1, ...(m[2] === 'x' ? { per: X } : {}) }] : null; }
    // Tokens.
    if ((m = s.match(rx(`^(?:(its controller|each opponent|target opponent|each player|you|that player) )?creates? (?:(${N})|(x)|(that many)|(a number of)) (.+?)(?: equal to (.+))?$`)))) {
      const [, who, n1, , isX, many, number, what, eq] = m;
      if (!!number !== !!eq || (isX && !env.hasX) || (many && !env.eventAmount)) return null;
      const plain = what.match(/^(tapped )?([a-z]+) tokens?$/);
      const role = what.match(/^([a-z ]+) role token attached to (.+)$/);
      if (role) {
        const name = { monster: 'Monster', sorcerer: 'Sorcerer', wicked: 'Wicked' }[role[1]];
        const o = name && !who && num(n1) === 1 && h.obj(role[2], env, { group: false });
        return o ? [{ kind: 'roleToken', role: name, target: o }] : null;
      }
      const t = plain && TOKENS[plain[2]] ? { kind: 'namedToken', name: TOKENS[plain[2]], ...(plain[1] ? { tapped: true } : {}) } : token(what, env);
      if (!t) return null;
      const p = who ? h.player(who, env) : 'you';
      if (!p) return null;
      const per = isX ? X : many ? { n: 'event' } : eq ? h.amount(eq, env) : undefined;
      if (eq && !per) return null;
      return [{ ...t, count: n1 && !number ? num(n1) : 1, ...(per ? { per } : {}), ...(p !== 'you' ? { forPlayer: p } : {}) }];
    }
    // Power and toughness.
    if ((m = s.match(/^(.+?) (?:has|have) base power and toughness (\d+|x)\/(\d+|x) until end of turn$/))) { if ((m[2] === 'x' || m[3] === 'x') && (!env.hasX || m[2] !== m[3])) return null; const o = h.obj(m[1], env); return o ? [{ kind: 'basePT', target: o, power: m[2] === 'x' ? 1 : Number(m[2]), toughness: m[3] === 'x' ? 1 : Number(m[3]), ...(m[2] === 'x' ? { per: X } : {}) }] : null; }
    if ((m = s.match(/^(.+?) (?:has|have) base power (\d+) until end of turn$/))) { const o = h.obj(m[1], env); return o ? [{ kind: 'basePT', target: o, power: Number(m[2]) }] : null; }
    if ((m = s.match(/^switch (.+?)(?:'s)? power and toughness until end of turn$/))) { const o = h.obj(m[1].replace(/^each (.+)$/, 'each $1'), env); return o ? [{ kind: 'switchPT', target: o }] : null; }
    if ((m = s.match(/^double (.+?)'s power(?: and toughness)? until end of turn$/)) || (m = s.match(/^double the power(?: and toughness)? of (.+?) until end of turn$/))) {
      const o = h.obj(m[1], env, { group: false });
      if (!/^(?:self|subject|chosen[01])$/.test(o ?? '')) return null;
      const out = [{ kind: 'pump', target: o, power: 1, toughness: 0, per: { n: 'power', of: o } }];
      if (/ and toughness/.test(s)) out.push({ kind: 'pump', target: o, power: 0, toughness: 1, per: { n: 'toughness', of: o } });
      return out;
    }
    if ((m = s.match(/^(?:(.+?) )?gets? ([+-])(\d+|x)\/([+-])(\d+|x) until end of turn, where x is /))) return null;
    // Cards and life.
    if ((m = s.match(/^(?:(target player|target opponent|each opponent|that player|defending player|you) )?mills? half (?:their|your) library, rounded (up|down)$/))) {
      const p = m[1] ? h.player(m[1], env) : 'you';
      return p ? [{ kind: 'mill', player: p, count: 1, per: { n: 'half', a: { n: 'library', who: p === 'eachOpponent' ? 'opponent' : p }, ...(m[2] === 'up' ? { up: true } : {}) } }] : null;
    }
    if ((m = s.match(/^(you|target player|target opponent|each opponent|that player|its controller|each player) (loses?) half (?:their|your|his or her) life, rounded (up|down)$/))) {
      if (m[1] === 'each player') return null;
      const p = h.player(m[1], env);
      const who = p === 'eachOpponent' ? 'opponent' : p;
      return p ? [{ kind: 'loseLife', player: p, amount: 1, per: { n: 'half', a: { n: 'life', who }, ...(m[3] === 'up' ? { up: true } : {}) } }] : null;
    }
    if ((m = s.match(/^(?:(target player|target opponent|each opponent|that player|you|its controller) )?(draws?|mills?|discards?) (?:a number of )?cards equal to (.+)$/))) {
      const p = m[1] ? h.player(m[1], env) : 'you';
      const per = p && h.amount(m[3], env);
      return per ? [{ kind: m[2].replace(/s$/, ''), player: p, count: 1, per }] : null;
    }
    if ((m = s.match(/^(?:(target player|target opponent|each opponent|that player|you) )?(discards?|mills?|draws?) (x|that many|twice x) cards$/)) && (/x/.test(m[3]) ? env.hasX : env.eventAmount)) {
      const p = m[1] ? h.player(m[1], env) : 'you';
      return p ? [{ kind: m[2].replace(/s$/, ''), player: p, count: m[3] === 'twice x' ? 2 : 1, per: m[3] === 'that many' ? { n: 'event' } : X }] : null;
    }
    if ((m = s.match(/^(?:(you|target player|target opponent|each opponent) )?(gains?|loses?) twice x life$/)) && env.hasX) { const p = m[1] ? h.player(m[1], env) : 'you'; return p ? [{ kind: m[2].startsWith('gain') ? 'gainLife' : 'loseLife', player: p, amount: 2, per: X }] : null; }
    if ((m = s.match(/^(scry|surveil) x$/)) && env.hasX) return [{ kind: 'scry', player: 'you', count: 1, per: X, ...(m[1] === 'surveil' ? { surveil: true } : {}) }];
    if ((m = s.match(/^(~|it) deals (that much|twice x) damage to (.+)$/)) && (m[2] === 'twice x' ? env.hasX : env.eventAmount)) {
      const effs = h.clause(`${m[1]} deals 1 damage to ${m[3]}`, env);
      return effs?.every((e) => e.kind === 'damage' && !e.per && e.amount === 1) ? effs.map((e) => ({ ...e, amount: m[2] === 'twice x' ? 2 : 1, per: m[2] === 'twice x' ? X : { n: 'event' } })) : null;
    }
    // A mana ability used as part of a longer effect.
    if ((m = s.match(/^add (x|that much|an amount of) (\{[wubrgc]\})(?: equal to (.+))?$/))) {
      if ((m[1] === 'x' && !env.hasX) || (m[1] === 'that much' && !env.eventAmount) || (m[1] === 'an amount of') !== !!m[3]) return null;
      const per = m[1] === 'x' ? X : m[3] ? h.amount(m[3], env) : { n: 'event' };
      return per && (!env.permanent || env.trigger || env.manual) ? [{ kind: 'addMana', mana: [m[2][1].toUpperCase()], per }] : null;
    }
    return null;
  }

  /** Whole texts that span sentences. */
  function effects(s, env) {
    let m;
    if ((m = s.match(/^you may pay (\{x\}|(?:\{(?:\d+|[wubrg])\})*\{x\}(?:\{(?:\d+|[wubrg])\})*)\. if you do, (.+)$/)) && !env.hasX) {
      const inner = { ...env, hasX: true, targets: [...env.targets] };
      const then = h.effects(m[2], inner);
      if (!then || inner.targets.length !== env.targets.length || !JSON.stringify(then).includes('{"n":"x"}')) return null;
      return [{ kind: 'payX', prompt: h.sentence(`pay ${m[1]}: ${m[2]}`, env), cost: m[1].toUpperCase(), effects: then }];
    }
    return null;
  }

  /** A sentence that only adds to the one before ("It has ..."). True when it was taken in. */
  function follow(line, prev, env, out, i) {
    let m;
    // "If this holds, do that instead": replaces the whole sentence before, when that was a single effect.
    if ((m = line.match(/^if (.+?), (?:instead )?(.+?)(?: instead)?$/)) && /\binstead\b/.test(line) && !/^if (?:you do|a |that spell)/.test(line) && out && i === 1 && out.length === 1 && !['may', 'cond'].includes(prev.kind) && !/^(?:it|~) deals /.test(m[2])) {
      const before = h.snapshot(env);
      const c = h.condition(m[1], env);
      const effs = c && h.effects(m[2].replace(/ instead$/, ''), env);
      if (effs?.length === 1 && effs[0].kind === prev.kind && env.targets.length === before.targets.length) { out[0] = { kind: 'cond', if: c, effects: effs, otherwise: [prev] }; return true; }
      h.restore(env, before);
      return false;
    }
    if (prev?.kind === 'may') return follow(line, prev.effects.at(-1));
    if (prev?.kind === 'createTokens' && !prev.abilities && (m = line.match(/^(?:it|they|that token|those tokens|the token|the tokens) (?:has|have|gains?) (.+)$/)) && !/ until /.test(line)) {
      const t = token(`1/1 ${'red'} ${prev.subtypes[0].toLowerCase()} creature token with ${m[1]}`, {});
      if (!t) return false;
      if (t.keywords) prev.keywords = [...new Set([...(prev.keywords ?? []), ...t.keywords])];
      if (t.abilities) prev.abilities = t.abilities;
      return true;
    }
    return false;
  }

  // --- conditions --------------------------------------------------------
  function condition(s, env) {
    const c = conditionOf(s, env);
    if (!c) return null;
    if (isStatic(env) && env.cost) return /"(?:self|kicked|named|counters)"|"k":"(?:is|wasCast|attacking)"/.test(JSON.stringify(c)) ? null : c;
    if (isStatic(env) && !(function ok(x) {
      if (x.k === 'is') return x.what !== 'subject' && !/"(?:k|nk|pmin|pmax|tmin|tmax)":/.test(x.q);
      if (x.k === 'amt' || x.k === 'more') return staticSafe(x.a) && staticSafe(x.b);
      return true;
    }(c))) return null;
    return c;
  }
  const amt = (a, min, max) => (a ? { k: 'amt', a, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) } : null);
  function conditionOf(s, env) {
    let m;
    const turnFact = (f, who, min = 1) => amt({ n: 'turn', f, who }, min);
    if (/^you control (?:your|a) commander$/.test(s)) return { k: 'never' };
    if ((m = s.match(/^(?:you cast it|~ was cast)( from your hand)?$/)) && env.itKind !== undefined && (env.it === 'self' || !env.trigger)) return { k: 'wasCast', ...(m[1] ? { hand: true } : {}) };
    if (/^you gained life this turn$/.test(s)) return turnFact('gained', 'you');
    if ((m = s.match(/^you(?:'ve)? gained (\d+) or more life this turn$/))) return turnFact('gained', 'you', Number(m[1]));
    if (/^you(?:'ve)? lost life this turn$/.test(s)) return turnFact('lost', 'you');
    if (/^(?:an|each) opponent (?:has )?lost life this turn$/.test(s)) return turnFact('lost', 'opp');
    if ((m = s.match(/^an opponent lost (\d+) or more life this turn$/))) return turnFact('lost', 'opp', Number(m[1]));
    if ((m = s.match(/^(?:a|one or more) (nonland )?permanents? (?:you controlled )?left the battlefield(?: under your control)? this turn$/)) && /you control|under your control/.test(s)) return turnFact(m[1] ? 'leftNonland' : 'left', 'you');
    if ((m = s.match(rx(`^(${N}) or more creatures died this turn$`)))) return turnFact('died', 'any', num(m[1]));
    if (/^a creature died under your control this turn$/.test(s)) return turnFact('died', 'you');
    if ((m = s.match(rx(`^(${N}) or more (nonland permanents|creatures|lands|artifacts) entered(?: the battlefield)? under your control this turn$`)))) return turnFact({ 'nonland permanents': 'inNonland', creatures: 'inCreature', lands: 'inLand', artifacts: 'inArtifact' }[m[3]], 'you', num(m[1]));
    if ((m = s.match(/^(?:an? |another )(creature|land|artifact) entered(?: the battlefield)? under your control this turn$/)) && !/^another/.test(s)) return turnFact({ creature: 'inCreature', land: 'inLand', artifact: 'inArtifact' }[m[1]], 'you');
    if ((m = s.match(rx(`^you(?:'ve)? sacrificed (?:a permanent|(${N}) or more permanents) this turn$`)))) return turnFact('sacrificed', 'you', m[1] ? num(m[1]) : 1);
    if ((m = s.match(rx(`^you(?:'ve)? (drawn|drew|discarded) (${N}) (or more )?cards?(?: or more)? this turn$`)))) return turnFact(m[1] === 'discarded' ? 'discarded' : 'drawn', 'you', num(m[2]));
    if ((m = s.match(rx(`^you(?:'ve)? cast (${N}) or more spells this turn$`)))) return amt({ n: 'spells', q: query({}), who: 'you' }, num(m[1]));
    if ((m = s.match(/^you(?:'ve)? cast an? (.+? )spell this turn$/))) { const q = h.noun(`${m[1]}spell`, { zone: 'stack' }); if (!q) return null; delete q.z; return amt({ n: 'spells', q: query(q), who: 'you' }, 1); }
    if (/^you(?:'ve)? cast another spell this turn$/.test(s) && !env.permanent && env.targets) return amt({ n: 'spells', q: query({}), who: 'you' }, 2);
    if ((m = s.match(rx(`^you attacked with (${N}) or more creatures this turn$`)))) return turnFact('attackers', 'you', num(m[1]));
    if ((m = s.match(rx(`^there are (${N}) or more card types among cards in your graveyard$`)))) return amt({ n: 'cardTypes' }, num(m[1]));
    if ((m = s.match(rx(`^there are (${N}) or more (.+?) cards in your graveyard$`)))) { const a = counted(`${m[3].replace(/ and\/or /, ' or ')} cards in your graveyard`, env); return amt(a, num(m[1])); }
    if ((m = s.match(rx(`^you control (${N}) or more (.+?) with different (powers|names|mana values)$`)))) return amt(counted(`different ${m[4]} among ${m[3]}${/you control/.test(m[3]) ? '' : ' you control'}`, env), num(m[1]));
    if ((m = s.match(/^creatures you control have total (power|toughness) (\d+) or greater$/))) return amt({ n: 'total', of: m[1], q: query({ t: ['creature'], ctl: 'you' }) }, Number(m[2]));
    if ((m = s.match(/^an opponent controls more (.+?) than you$/)) || (m = s.match(/^you control fewer (.+?) than an opponent$/))) { const q = h.noun(m[1]); return q ? { k: 'more', a: { n: 'count', q: query({ ...q, ctl: 'opp' }) }, b: { n: 'count', q: query({ ...q, ctl: 'you' }) } } : null; }
    if ((m = s.match(/^you control more (.+?) than (?:an|each|that) opponent$/)) || (m = s.match(/^you control more (.+?) than each other player$/))) { const q = h.noun(m[1]); return q ? { k: 'more', a: { n: 'count', q: query({ ...q, ctl: 'you' }) }, b: { n: 'count', q: query({ ...q, ctl: 'opp' }) } } : null; }
    if ((m = s.match(/^you have (more|less) life than (?:an|each) opponent$/))) { const [a, b] = m[1] === 'more' ? ['you', 'opponent'] : ['opponent', 'you']; return { k: 'more', a: { n: 'life', who: a }, b: { n: 'life', who: b } }; }
    if (/^an opponent has more life than you$/.test(s)) return { k: 'more', a: { n: 'life', who: 'opponent' }, b: { n: 'life', who: 'you' } };
    if (/^an opponent has more cards in hand than you$/.test(s)) return { k: 'more', a: { n: 'handOf', who: 'opponent' }, b: { n: 'handOf', who: 'you' } };
    if ((m = s.match(/^you have more cards in hand than each opponent$/))) return { k: 'more', a: { n: 'handOf', who: 'you' }, b: { n: 'handOf', who: 'opponent' } };
    if ((m = s.match(rx(`^(you have|an opponent has|that player has) (${N}|no|exactly ${N}) (or more |or fewer )?cards? in (?:their )?hand$`))) || (m = s.match(/^(an opponent has) (no) ()()cards in hand$/))) {
      const who = m[1] === 'you have' ? 'you' : m[1] === 'an opponent has' ? 'opponent' : whose("that player's", env);
      const word = m[2].replace('exactly ', '');
      const n = word === 'no' ? 0 : num(word);
      const how = /or more/.test(s) ? [n, undefined] : /or fewer/.test(s) || n === 0 ? [undefined, n] : [n, n];
      return who ? amt({ n: 'handOf', who }, ...how) : null;
    }
    if ((m = s.match(rx(`^(?:you have )?(${N}) or more cards are in your graveyard$`)))) return amt({ n: 'graveyard', who: 'you' }, num(m[1]));
    if ((m = s.match(/^your life total is less than or equal to half your starting life total$/))) return { k: 'life', max: 10 };
    if ((m = s.match(/^you have at least (\d+) life more than your starting life total$/))) return { k: 'life', min: 20 + Number(m[1]) };
    if ((m = s.match(/^your devotion to (\w+)(?: and (\w+))? is less than (\w+)$/)) && COLORS[m[1]] && num(m[3])) return amt({ n: 'devotion', c: [m[1], m[2]].filter(Boolean).map((c) => COLORS[c]) }, undefined, num(m[3]) - 1);
    if ((m = s.match(/^x is (\d+) or more$/)) && env.hasX) return amt(X, Number(m[1]));
    if ((m = s.match(rx(`^(~|it|that creature|enchanted creature|equipped creature) (?:has|had) (?:(${N}) or more|an?|(no)) (?:(${CTR}) )?counters? on it$`)))) {
      const o = objectOf(m[1], env);
      return o ? amt({ n: 'countersOn', name: m[5] ? ctr(m[5]) : 'any', of: o }, m[4] ? undefined : m[2] ? num(m[2]) : 1, m[4] ? 0 : undefined) : null;
    }
    if ((m = s.match(/^(~|it|that creature|enchanted creature|equipped creature)(?:'s)? power is (\d+) or (greater|less)$/)) && !isStatic(env)) { const o = objectOf(m[1], env); return o ? amt({ n: 'power', of: o }, m[3] === 'greater' ? Number(m[2]) : undefined, m[3] === 'less' ? Number(m[2]) : undefined) : null; }
    if ((m = s.match(/^(~|it|that creature|enchanted creature|equipped creature|enchanted permanent)(?:'s| is| was) ((?:an? )?[a-z ]+)$/)) && !/ or |attacking|blocking|monstrous|suspected|renowned|saddled|enchanted$|equipped$/.test(m[2])) {
      const o = objectOf(m[1], env);
      const text = m[2].replace(/^an? /, '');
      const q = o && (h.noun(text) ?? (/^(?:tapped|untapped|legendary|colorless|multicolored|white|blue|black|red|green)$/.test(text) ? h.noun(`${text} permanent`) : null));
      return q ? { k: 'is', of: o, q: query(q) } : null;
    }
    if (/^(?:~|it)(?:'s| is) attacking$/.test(s) && (isStatic(env) || env.it === 'self')) return { k: 'attacking' };
    if (/^(~|it) (?:entered|came under your control) this turn$/.test(s) && (isStatic(env) || env.it === 'self')) return { k: 'is', of: 'self', q: query({ fresh: true }) };
    if (/^(~|it) attacked this turn$/.test(s) && (isStatic(env) || env.it === 'self')) return { k: 'is', of: 'self', q: query({ raided: true }) };
    return null;
  }

  // --- costs and activated abilities --------------------------------------
  /** One part of an activation cost. True when understood. */
  function cost(p, c) {
    let m;
    const busy = () => c.sac || c.discard || c.tapOther || c.bounce || c.exileGy || c.counterFrom || c.crew;
    if ((m = p.match(rx(`^tap (another|${N}) untapped (.+)$`)))) { const q = h.noun((m[1] === 'another' ? 'other ' : '') + m[3]); if (!q || busy()) return false; c.tapOther = { q: query({ ...q, ctl: 'you' }), count: m[1] === 'another' ? 1 : num(m[2]) }; return q.ctl === 'you'; }
    if ((m = p.match(rx(`^return (another|${N}) (.+) you control to (?:its|their) owner's hand$`)))) { const q = h.noun((m[1] === 'another' ? 'other ' : '') + m[3]); if (!q || busy()) return false; c.bounce = { q: query({ ...q, ctl: 'you' }), count: m[1] === 'another' ? 1 : num(m[2]) }; return true; }
    if ((m = p.match(rx(`^exile (another|${N}) (?:other )?(.*?cards?) from your graveyard$`)))) { const q = /^cards?$/.test(m[3]) ? {} : h.noun(m[3], { zone: 'card' }); if (!q || busy()) return false; c.exileGy = { ...(Object.keys(q).length ? { q: query(q) } : {}), count: m[1] === 'another' ? 1 : num(m[2]) }; return true; }
    if ((m = p.match(rx(`^put (${N}) (${CTR}) counters? on ~$`)))) { if (c.addCounter || SPECIAL.has(ctr(m[3]))) return false; c.addCounter = { name: ctr(m[3]), count: num(m[1]) }; return true; }
    if ((m = p.match(rx(`^remove (?:x|any number of) (${CTR}) counters from ~$`)))) { if (c.counterX || c.counter) return false; c.counterX = ctr(m[1]); return true; }
    if ((m = p.match(rx(`^remove (${N}) (${CTR}) counters? from ~$`)))) { if (c.counter || c.counterX) return false; const name = ctr(m[3]); c.counter = { name, count: num(m[1]) }; return true; }
    if ((m = p.match(rx(`^remove an? (?:(${CTR}) )?counter from (an?|another) (.+ you control)$`)))) { const q = h.noun((m[2] === 'another' ? 'other ' : '') + m[3]); if (!q || busy() || !m[1]) return false; const name = ctr(m[1]); c.counterFrom = { q: query({ ...q, cn: name }), name }; return true; }
    if ((m = p.match(rx(`^discard (${N}) (.+? cards?)$`))) && !/at random/.test(p)) { const q = h.noun(m[3], { zone: 'card' }); if (!q || busy()) return false; c.discard = num(m[1]); c.discardQ = query(q); return true; }
    if ((m = p.match(rx(`^discard ${N} cards? at random$`)))) { if (busy()) return false; c.discardRandom = num(m[1]); return true; }
    if (p === 'discard your hand') { if (busy()) return false; c.discardHand = true; return true; }
    if (p === "return ~ to its owner's hand") { c.bounceSelf = true; return true; }
    if (p === 'exile ~') { c.exileHere = true; return true; }
    return false;
  }

  /** Limits printed after an ability. Returns [text without them, flags] or null when one is unknown. */
  function limits(body) {
    const flags = {};
    let s = body;
    for (let go = true; go;) {
      go = false;
      let m;
      if ((m = s.match(/\. this ability costs \{(\d+)\} less to activate (?:for each (.+)|if (.+))$/))) {
        const per = m[2] ? h.each(m[2], { cost: true }) : undefined;
        const c = m[3] ? h.condition(m[3], { cost: true }) : undefined;
        if ((m[2] && !per) || (m[3] && !c)) return null;
        (flags.less ??= []).push({ n: Number(m[1]), ...(per ? { per } : {}), ...(c ? { if: c } : {}) });
        s = s.slice(0, m.index); go = true; continue;
      }
      const cut = () => { s = s.slice(0, m.index); go = true; };
      const both = (c) => { flags.if = flags.if ? { k: 'and', all: [flags.if, c] } : c; };
      if ((m = s.match(/\. activate (?:this ability )?only during your turn, before attackers are declared$/))) { both({ k: 'and', all: [{ k: 'yourTurn' }, { k: 'beforeAttacks' }] }); cut(); }
      else if ((m = s.match(/\. activate (?:this ability )?only during your turn$/))) { both({ k: 'yourTurn' }); cut(); }
      else if ((m = s.match(/\. activate (?:this ability )?only during your turn and only once each turn$/))) { both({ k: 'yourTurn' }); flags.once = true; cut(); }
      else if ((m = s.match(/\. activate (?:this ability )?only during your upkeep( and only once each turn)?$/))) { both({ k: 'and', all: [{ k: 'yourTurn' }, { k: 'step', at: ['upkeep'] }] }); if (m[1]) flags.once = true; cut(); }
      else if ((m = s.match(/\. activate (?:this ability )?only during combat$/))) { both({ k: 'step', at: ['beginCombat', 'declareAttackers', 'declareBlockers', 'combatDamage', 'endCombat'] }); cut(); }
      else if ((m = s.match(/\. activate (?:this ability )?no more than (twice|three times) each turn$/))) { flags.times = m[1] === 'twice' ? 2 : 3; cut(); }
      else if ((m = s.match(/\. activate (?:this ability )?only once$/))) { flags.onceEver = true; cut(); }
      else if ((m = s.match(/\. any player may activate this ability$/))) { flags.any = true; cut(); }
      else if ((m = s.match(/\. activate (?:this ability )?only (?:as a sorcery|once each turn) and only if (.+)$/))) { const c = h.condition(m[1], {}); if (!c || /kicked/.test(JSON.stringify(c))) return null; both(c); if (/only as a sorcery/.test(m[0])) flags.sorcery = true; else flags.once = true; cut(); }
      else if ((m = s.match(/\. activate (?:this ability )?only if (.+?) and only (as a sorcery|once each turn)$/))) { const c = h.condition(m[1], {}); if (!c || /kicked/.test(JSON.stringify(c))) return null; both(c); if (/sorcery/.test(m[2])) flags.sorcery = true; else flags.once = true; cut(); }
    }
    return [s, flags];
  }

  /** Names in front of an activated ability that limit how often it can be used. */
  function prefix(line) {
    const power = line.match(/^power-up — ((?:\{(?:\d+|[wubrgc]|[wubrg]\/[wubrg])\})+): (.+)$/i);
    if (power && /^(?:\{(?:\d+|[wubrgc]|[wubrg]\/[wubrg])\})*$/i.test(card.cost ?? '')) {
      // Cheaper by the permanent's own mana cost in the turn it entered; coloured parts first pay for their own colour.
      const read = (t) => { const c = {}; for (const [, x] of t.toUpperCase().matchAll(/\{([\w/]+)\}/g)) { if (/\d/.test(x)) c.g = (c.g ?? 0) + Number(x); else c[x] = (c[x] ?? 0) + 1; } return c; };
      const have = read(power[1]);
      let spare = 0;
      for (const [k, n] of Object.entries(read(card.cost ?? ''))) { if (k === 'g') { spare += n; continue; } const cut = Math.min(n, have[k] ?? 0); have[k] = (have[k] ?? 0) - cut; spare += n - cut; }
      const left = Math.max(0, (have.g ?? 0) - spare);
      const to = `${left ? `{${left}}` : ''}${[...Object.keys(have).filter((k) => k.includes('/')), 'W', 'U', 'B', 'R', 'G', 'C'].map((k) => `{${k}}`.repeat(have[k] ?? 0)).join('')}`;
      return [`${power[1]}: ${power[2]}`, { word: 'power-up', onceEver: true, less: [{ if: { k: 'is', of: 'self', q: query({ fresh: true }) }, to }] }];
    }
    const m = line.match(/^(boast|exhaust|bloodrush|cohort|renew|channel) — (.+)$/);
    if (!m) return [line, {}];
    if (m[1] === 'boast') return [m[2], { word: 'boast', once: true, if: { k: 'is', of: 'self', q: query({ raided: true }) } }];
    if (m[1] === 'exhaust') return [m[2], { word: 'exhaust', onceEver: true }];
    if (m[1] === 'renew') return [m[2], { sorcery: true }];
    return [m[2], {}];
  }

  /** Mana abilities whose output is a choice between several bundles, or depends on the game. */
  function mana(body, env) {
    let m;
    const sym = (t) => [...t.toUpperCase().matchAll(/\{(.)\}/g)].map((x) => x[1]);
    if ((m = body.match(/^add ((?:\{[wubrg]\}){2}), ((?:\{[wubrg]\}){2}), or ((?:\{[wubrg]\}){2})$/))) return [m[1], m[2], m[3]].map((t) => [{ kind: 'addMana', mana: sym(t) }]);
    if ((m = body.match(/^add (two|three|four|five) mana of any one color$/))) return ['W', 'U', 'B', 'R', 'G'].map((c) => [{ kind: 'addMana', mana: Array(num(m[1])).fill(c) }]);
    if ((m = body.match(/^add (two|three) mana in any combination of (?:colors|\{([wubrgc])\} and\/or \{([wubrgc])\})$/))) {
      const cs = m[2] ? [m[2].toUpperCase(), m[3].toUpperCase()] : ['W', 'U', 'B', 'R', 'G'];
      const out = [];
      const rec = (from, cur) => { if (cur.length === num(m[1])) { out.push([{ kind: 'addMana', mana: cur }]); return; } for (let i = from; i < cs.length; i++) rec(i, [...cur, cs[i]]); };
      rec(0, []);
      return out;
    }
    if ((m = body.match(/^add x mana of any one color$/)) && env.hasX) return ['W', 'U', 'B', 'R', 'G'].map((c) => [{ kind: 'addMana', mana: [c], per: X }]);
    if ((m = body.match(/^add x mana of any one color, where x is (.+)$/))) { const per = h.amount(m[1], env); return per && !env.targets.length ? ['W', 'U', 'B', 'R', 'G'].map((c) => [{ kind: 'addMana', mana: [c], per }]) : null; }
    if ((m = body.match(/^add x (\{[wubrgc]\})$/)) && env.hasX) return [[{ kind: 'addMana', mana: sym(m[1]), per: X }]];
    if ((m = body.match(/^add ((?:\{[wubrgc]\})+)(?:, plus an additional ((?:\{[wubrgc]\})+))? for each (.+)$/))) {
      if (/ counter removed this way$/.test(m[3])) return env.hasX ? [[...(m[2] ? [{ kind: 'addMana', mana: sym(m[1]) }] : []), { kind: 'addMana', mana: sym(m[2] ?? m[1]), per: X }]] : null;
      const per = each(m[3], env);
      return per && !env.targets.length ? [[...(m[2] ? [{ kind: 'addMana', mana: sym(m[1]) }] : []), { kind: 'addMana', mana: sym(m[2] ?? m[1]), per }]] : null;
    }
    if ((m = body.match(/^add ((?:\{[wubrgc]\})+), then add an additional (\{[wubrgc]\}) for each .+ counter removed this way$/)) && env.hasX) return [[{ kind: 'addMana', mana: sym(m[1]) }, { kind: 'addMana', mana: sym(m[2]), per: X }]];
    if ((m = body.match(/^add (?:an amount of (\{[wubrgc]\}) equal to|x (\{[wubrgc]\}), where x is) (.+)$/))) { const per = h.amount(m[3], env); return per && !env.targets.length ? [[{ kind: 'addMana', mana: sym(m[1] ?? m[2]), per }]] : null; }
    if ((m = body.match(/^add one mana of any color for each .+ counter removed this way$/))) return null;
    return null;
  }

  // --- whole lines -------------------------------------------------------
  const NEVER_COMMANDER = /\. if you control a commander as you cast this spell, you may choose both instead$/;
  /** "Choose two —" and friends: how many modes, or null. */
  function choose(text, count) {
    const s = text.replace(/ —$/, '').replace(/\.$/, '').replace(NEVER_COMMANDER, '');
    let m;
    if ((m = s.match(/^choose (one|two|three|four|five)\. you may choose the same mode more than once$/))) return { min: num(m[1]), max: num(m[1]), repeat: true };
    if ((m = s.match(/^choose one\. if ~ was kicked, (?:you may )?choose (both|any number|two|one or both|one or more) instead$/)) && !/ you may /.test(s)) return m[1] === 'both' || m[1] === 'two' ? null : { min: 1, max: 1, kickedMax: m[1] === 'one or both' ? 2 : count };
    if ((m = s.match(/^choose (up to )?(one|two|three|four|five)$/))) return { min: m[1] ? 0 : num(m[2]), max: num(m[2]) };
    if (s === 'choose one or both') return { min: 1, max: 2 };
    if (s === 'choose one or more') return { min: 1, max: count };
    if (s === 'choose any number') return { min: 0, max: count };
    if (s === "choose one that hasn't been chosen") return { min: 1, max: 1, fresh: true };
    return null;
  }

  /** Keyword abilities about counters. */
  function keyword(p, def, base) {
    let m;
    const COST = '((?:\\{(?:\\d+|[wubrg]|[wubrg]/[wubrg])\\})+)';
    const trig = (t) => { (def.triggers ??= []).push(t); return true; };
    const upkeep = { on: 'upkeep', player: 'you', text: 'Cumulative upkeep' };
    if (base.spell) return false;
    if ((m = p.match(rx(`^cumulative upkeep ${COST}$`)))) return trig({ ...upkeep, effects: [{ kind: 'cumulative', cost: m[1].toUpperCase() }] });
    if ((m = p.match(/^cumulative upkeep—pay (\d+) life$/))) return trig({ ...upkeep, effects: [{ kind: 'cumulative', life: Number(m[1]) }] });
    if (!base.creature) return false;
    if ((m = p.match(rx(`^reinforce (\\d+)—${COST}$`)))) { (def.activated ??= []).push({ name: `Reinforce ${m[1]}`, cost: { mana: m[2].toUpperCase(), discardSelf: true }, zone: 'hand', targets: [query({ t: ['creature'] })], effects: [{ kind: 'addCounters', target: 'chosen0', count: Number(m[1]) }] }); return true; }
    if ((m = p.match(/^graft (\d+)$/)) && !def.entersCounters) {
      def.entersCounters = { count: Number(m[1]) };
      return trig({ on: 'enters', who: query({ t: ['creature'], oth: true }), if: { k: 'amt', a: { n: 'countersOn', name: '+1', of: 'self' }, min: 1 }, text: 'Graft', effects: [{ kind: 'may', prompt: 'Graft: move a +1/+1 counter onto that creature?', effects: [{ kind: 'moveCounters', from: 'self', to: 'subject', count: 1 }] }] });
    }
    return false;
  }

  /** Lines about a permanent as a whole. True when the definition was changed. */
  function line(bare, def, base) {
    let m;
    const enters = (o) => { if (def.entersCounters) (def.moreCounters ??= []).push(o); else def.entersCounters = o; return true; };
    if ((m = bare.match(rx(`^~ enters( tapped)? with (?:(${N})|(x)|(a number of)|(twice x)) (${CTR}) counters? on it(?:(?: for each (.+?))|(?: equal to (.+?))|(?:, where x is (.+?)))?(?: if (.+))?$`)))) {
      const [, tapped, n, , isX, number, twice, word, forEach, equal, where, iff] = m;
      const name = ctr(word);
      if ((SPECIAL.has(name) && !DONE_OK.has(name)) || (!!number !== !!equal) || (forEach && !n)) return false;
      if ((isX || twice) && !where && !base.hasX) return false;
      const per = where || equal ? h.amount(where ?? equal, {}) : forEach ? each(forEach, {}) : isX || twice ? X : undefined;
      if ((where || equal || forEach) && !per) return false;
      if (per && /"of":"(?:self|subject)"|"n":"named"/.test(JSON.stringify(per))) return false;
      const c = iff ? (/^(?:you cast it|~ was cast)( from your hand)?$/.test(iff) ? { k: 'wasCast', ...(/from your hand/.test(iff) ? { hand: true } : {}) } : h.condition(iff, {})) : undefined;
      if (iff && (!c || /"what":"self"/.test(JSON.stringify(c)))) return false;
      if (tapped) { if (iff) return false; def.entersTapped = true; }
      const count = (n && !number ? num(n) : 1) * (twice ? 2 : 1);
      return enters({ ...(name === '+1' ? { count } : name === '-1' ? { count: -count } : { name, count }), ...(per ? { per } : {}), ...(c ? { if: c } : {}) });
    }
    return false;
  }

  return {
    amount, each, clause, effects, follow, condition, cost, limits, prefix, mana, choose, keyword, line, noun, stash, unstash, requote, tokenAbilities, tokenType, quoted: (i) => quotes[i],
    raw: () => card.raw ?? '', words: (l) => l.replace(WORDS, ''), setCard: (c) => { const old = card; card = c; return old; },
  };
}
