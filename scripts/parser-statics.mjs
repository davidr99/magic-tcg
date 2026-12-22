// Rules text for continuous effects, restrictions, replacement effects and "as this enters, choose ...".
// card-parser.mjs asks here when its own patterns do not match; everything returns null (or undefined) for text it does
// not fully understand.

const TYPE_WORDS = 'creature|artifact|enchantment|land|instant|sorcery';
const COLOR_LIST = ['W', 'U', 'B', 'R', 'G'];
const LANDS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];

export function makeStatics(c) {
  const { singular, query, num, COLORS, KEYWORDS, COUNTERS, N } = c;
  const param = (name, q) => `${name}:${JSON.stringify(q)}`;
  const parse = (q) => JSON.parse(q.slice(2));

  /** Inside quotes the card's own name means the card itself, "~" the permanent that has the ability. */
  const quotes = (text, names) => text.replace(/"[^"]*"/g, (t) => names.reduce((s, n) => (n.length > 2 ? s.replaceAll(n, '§') : s), t));

  // --- noun phrases ---------------------------------------------------------
  function noun(text) {
    let s = ` ${text.trim()} `;
    const q = {};
    const take = (re, fn) => { const m = s.match(re); if (!m) return; s = s.replace(re, ' '); fn(m); };
    take(/ of the chosen type(?= )/, () => { q.st = ['$type']; });
    take(/ of the chosen color(?= )/, () => { q.c = ['$color']; });
    take(/ (?:that's|that are|that is) (enchanted|equipped|modified)(?= )/, (m) => { q[{ enchanted: 'ench', equipped: 'eqp', modified: 'mod' }[m[1]]] = true; });
    take(/ that entered (?:the battlefield )?this turn(?= )/, () => { q.fresh = true; });
    take(/ with (?:a counter|counters|one or more counters) on (?:it|them)(?= )/, () => { q.anyctr = true; });
    take(/ with (greater|less|lesser) power(?= $)/, (m) => { q.pcmp = m[1] === 'greater' ? 'gt' : 'lt'; });
    take(/ with power (greater|less) than ~'s power(?= )/, (m) => { q.pcmp = m[1] === 'greater' ? 'gt' : 'lt'; });
    for (const [w, k] of [['enchanted', 'ench'], ['equipped', 'eqp'], ['modified', 'mod'], ['monocolored', 'mono'], ['historic', 'hist']]) take(new RegExp(` ${w}(?= )`), () => { q[k] = true; });
    // "Artifacts and creatures", "instant and sorcery cards", "Zombies and Skeletons": either kind.
    s = s.replace(/ ([a-z]+(?:, [a-z]+)*),? and ([a-z]+)(?= )/, (whole, a, b) => {
      const words = [...a.split(', '), b];
      const plural = words.every((w) => c.typeWord(w) && (w.endsWith('s') || / (?:cards|spells|permanents) /.test(s) || / (?:card|spell) /.test(s)));
      const kinds = words.every((w) => singular.has(w) && singular.get(w).toLowerCase() !== w);
      return plural || kinds ? ` ${words.join(' or ')}` : whole;
    });
    return { text: s.trim(), q };
  }

  // --- keywords with a parameter --------------------------------------------
  function protection(what) {
    let m;
    if (what === 'everything') return [param('pro', {}), 'unblockable', 'proW', 'proU', 'proB', 'proR', 'proG'].slice(0, 1);
    if (what === 'the chosen color' || what === '$color') return ['pro$color'];
    if (what === 'all colors' || what === 'each color') return ['proW', 'proU', 'proB', 'proR', 'proG'];
    if (what === 'multicolored') return [param('pro', { mc: true })];
    if (what === 'monocolored') return [param('pro', { mono: true })];
    if (what === 'colorless') return [param('pro', { cl: true })];
    if (COLORS[what]) return [`pro${COLORS[what]}`];
    if ((m = what.match(/^mana value (\d+) or (less|greater)$/))) return [param('pro', { [m[2] === 'less' ? 'mvmax' : 'mvmin']: Number(m[1]) })];
    const q = plain(what.replace(/^instants$/, 'instant spells').replace(/^sorceries$/, 'sorcery spells'));
    return q ? [param('pro', q)] : null;
  }
  /** A description that only looks at printed-style characteristics of a card. */
  function plain(what) {
    const stripped = what.replace(/ (?:spells?|cards?)$/, '');
    if (stripped !== what && c.typeWord(stripped)) return { t: [c.typeWord(stripped)] };
    if (!/s$|^(?:legendary|snow|colorless|multicolored)/.test(what)) return null;
    const q = c.noun(what);
    return q && Object.keys(q).every((k) => ['t', 'st', 'c', 'nc', 'mc', 'mono', 'cl', 'all', 'nt', 'nst', 'sup', 'nsup', 'mvmin', 'mvmax'].includes(k)) ? q : null;
  }
  const splitFrom = (s) => s.split(/,? and from |, from /);
  function sourceList(prefix, s) {
    // "red spells or abilities from red sources", "abilities", "nongreen spells or abilities from nongreen sources".
    let m;
    if (s === 'spells') return prefix === 'shroudfrom' ? ['noSpells'] : null;
    if ((m = s.match(/^(non)?(white|blue|black|red|green) spells(?: or abilities from (non)?(white|blue|black|red|green) sources)?$/)) && m[4] === m[2] && m[1] === m[3]) return [param(prefix, m[1] ? { nc: [COLORS[m[2]]] } : { c: [COLORS[m[2]]] })];
    if ((m = s.match(/^spells or abilities from (.+) sources$/))) { const q = COLORS[m[1]] ? { c: [COLORS[m[1]]] } : m[1] === 'artifact' ? { t: ['artifact'] } : null; return q && [param(prefix, q)]; }
    return null;
  }

  /** One entry of a keyword list. */
  function keyword(p) {
    let m;
    if ((m = p.match(/^protection from (.+)$/))) { const out = splitFrom(m[1]).map(protection); return out.every(Boolean) ? out.flat() : null; }
    if ((m = p.match(/^hexproof from (.+)$/))) { const out = splitFrom(m[1]).map(protection); return out.every(Boolean) ? out.flat().map((k) => (/^pro[WUBRG]$/.test(k) ? param('hexfrom', { c: [k[3]] }) : k.startsWith('pro:') ? k.replace('pro:', 'hexfrom:') : null)).filter(Boolean) : null; }
    if ((m = p.match(/^ward ((?:\{(?:\d+|[wubrg])\})+)$/))) return [`ward:${m[1].toUpperCase()}`];
    if (/^(?:umbra|totem) armor$/.test(p)) return ['umbraArmor'];
    return null;
  }
  const fixFrom = (s) => s.replace(/protection from ([a-z ]+?) and from ([a-z ]+)/g, 'protection from $1, protection from $2');

  // --- amounts ---------------------------------------------------------------
  const TURN = {
    "spells you've cast this turn": 'cast', "creature spells you've cast this turn": 'castCreature', "noncreature spells you've cast this turn": 'castNoncreature', "instant and sorcery spells you've cast this turn": 'castSpell',
    "cards you've drawn this turn": 'drawn', "permanents you've sacrificed this turn": 'sacrificed', "cards you've discarded this turn": 'discarded', 'creatures you attacked with this turn': 'attackers', 'creatures that died under your control this turn': 'died',
  };
  const both = (f) => ({ n: 'turn', f, who: 'any' });
  function amount(text, env) {
    let s = text.trim();
    let m;
    if ((m = s.match(/^twice (.+)$/))) { const a = any(m[1], env); return a ? { n: 'times', a, by: 2 } : null; }
    if ((m = s.match(/^(\w+|\d+) plus (.+)$/)) && num(m[1])) { const a = any(m[2], env); return a ? { n: 'sum', all: [{ n: 'const', v: num(m[1]) }, a] } : null; }
    if ((m = s.match(/^(the number of .+?) plus (the number of .+)$/))) { const a = any(m[1], env), b = any(m[2], env); return a && b ? { n: 'sum', all: [a, b] } : null; }
    if ((m = s.match(/^(the number of .+?|.+?) plus (\w+)$/)) && num(m[2])) { const a = any(m[1], env); return a ? { n: 'sum', all: [a, { n: 'const', v: num(m[2]) }] } : null; }
    s = s.replace(/^the number of /, '');
    if (/^card types among cards in your graveyard$/.test(s)) return { n: 'cardTypes' };
    if (/^basic land types among lands you control$/.test(s)) return { n: 'domain' };
    if (/^colors among permanents you control$/.test(s)) return { n: 'distinct', of: 'color', q: query({ ctl: 'you' }) };
    if ((m = s.match(/^your devotion to (white|blue|black|red|green)(?: and (white|blue|black|red|green))?$/))) return { n: 'devotion', c: [COLORS[m[1]], ...(m[2] ? [COLORS[m[2]]] : [])] };
    if ((m = s.match(/^the (total|greatest|highest) (power|toughness|mana value) (?:of|among) (.+)$/))) { const q = c.noun(m[3]); return q ? { n: m[1] === 'total' ? 'total' : 'greatest', of: m[2] === 'mana value' ? 'mv' : m[2], q: query(q) } : null; }
    if (/^cards in your opponents' hands$/.test(s)) return { n: 'hand', who: 'opponent' };
    if (/^cards in all players' hands$/.test(s)) return { n: 'sum', all: [{ n: 'hand', who: 'you' }, { n: 'hand', who: 'opponent' }] };
    if (/^your life total$/.test(s)) return { n: 'life', who: 'you' };
    if (/^poison counters (?:your opponents have|each opponent has)$/.test(s)) return { n: 'poison', who: 'opponent' };
    if (TURN[s]) return { n: 'turn', f: TURN[s], who: 'you' };
    if (/^creatures that died this turn$/.test(s)) return both('died');
    if (/^(?:the amount of )?life you(?:'ve)? gained this turn$/.test(s)) return { n: 'turn', f: 'gained', who: 'you' };
    if ((m = s.match(/^(.+) attached to (~|it)$/))) return (m[2] === '~' ? env?.permanent || env?.static : env?.static || env?.it === 'self') ? attached(m[1], 'self') : null;
    if ((m = s.match(/^(.+) attached to (?:enchanted|equipped) creature$/))) return attached(m[1], 'host');
    if ((m = s.match(/^(.+) in (your|all|each player's|your opponents'|an opponent's|each opponent's) (?:graveyards?)$/))) {
      const q = m[1] === 'cards' || m[1] === 'card' ? { z: 'gy' } : c.noun(m[1], { zone: 'gy' });
      return q ? { n: 'count', q: query({ ...q, ...(m[2] === 'your' ? { ctl: 'you' } : /opponent/.test(m[2]) ? { ctl: 'opp' } : {}) }) } : null;
    }
    return null;
  }
  const attached = (w, on) => {
    const st = w.split(/ and | or |, /).map((x) => ({ aura: 'Aura', auras: 'Aura', equipment: 'Equipment' }[x]));
    return st.every(Boolean) ? { n: 'attachments', on, st } : null;
  };
  const any = (t, env) => c.amount(t, env ?? { static: true, permanent: true });
  /** "for each ...". */
  function each(text, on) {
    const s = text.trim();
    let m;
    const known = {
      'card type among cards in your graveyard': { n: 'cardTypes' }, 'basic land type among lands you control': { n: 'domain' }, 'color among permanents you control': { n: 'distinct', of: 'color', q: query({ ctl: 'you' }) },
      "card in your opponents' hands": { n: 'hand', who: 'opponent' }, 'poison counter your opponents have': { n: 'poison', who: 'opponent' }, 'creature that died this turn': both('died'),
      "spell you've cast this turn": { n: 'turn', f: 'cast', who: 'you' }, "card you've drawn this turn": { n: 'turn', f: 'drawn', who: 'you' },
    }[s];
    if (known) return known;
    if ((m = s.match(/^(.+) attached to (~|it)$/))) return m[2] === '~' || on === 'self' ? attached(m[1], 'self') : on === 'attached' ? attached(m[1], 'host') : null;
    if ((m = s.match(/^(.+) attached to (?:enchanted|equipped) creature$/))) return attached(m[1], 'host');
    if (/ in (?:all|each player's|your opponents'|an opponent's) graveyards?$/.test(s)) return amount(s);
    return null;
  }

  // --- conditions --------------------------------------------------------------
  const cmp = (word, n) => (word === 'more' || word === 'greater' ? { min: n } : { max: n });
  const amt = (a, bounds) => ({ k: 'amt', a, ...bounds });
  /** "a Human", "red", "tapped", "an artifact creature", "legendary": what a permanent is. */
  function being(s) {
    if (COLORS[s]) return { c: [COLORS[s]] };
    const flag = { tapped: { tap: true }, untapped: { tap: false }, attacking: { atk: true }, blocking: { blk: true }, 'attacking or blocking': { atk: true, blk: true }, enchanted: { ench: true }, equipped: { eqp: true }, modified: { mod: true }, legendary: { sup: ['legendary'] }, multicolored: { mc: true }, monocolored: { mono: true }, colorless: { cl: true } }[s];
    if (flag) return flag;
    const two = s.match(/^(white|blue|black|red|green) or (white|blue|black|red|green)$/);
    if (two) return { c: [COLORS[two[1]], COLORS[two[2]]] };
    if (!/^an? /.test(s)) return null;
    return c.noun(s.replace(/^an? /, '').replace(/ or an? /g, ' or '));
  }
  /** What "it" stands for: this permanent in static abilities, else whatever the ability spoke of last. */
  const itIs = (env) => (!env || !('targets' in env) ? 'self' : env.itKind === 'perm' ? env.it : undefined);
  const isTest = (env, word, q) => {
    let of = word === '~' ? (env && 'targets' in env && !env.permanent ? undefined : 'self') : itIs(env);
    // "That creature" is the one spoken of, never the card itself.
    if (/^that /.test(word) && of === 'self' && env && 'targets' in env && !env.selfToo) of = env.targets.length === 1 ? 'chosen0' : env.evIt === 'subject' ? 'subject' : undefined;
    return of === 'self' ? { k: 'self', q: query(q) } : /^(?:chosen[012]|subject)$/.test(of ?? '') ? { k: 'is', of, q: query(q) } : null;
  };
  function condition(text, env) {
    const s = text.trim();
    let m;
    if (/^you control (?:your commander|a commander)$|^you have two or more opponents$|^you control (?:a|another) .*planeswalker$/.test(s)) return !/planeswalker$/.test(s) ? { k: 'never' } : /^you control an? planeswalker$/.test(s) ? { k: 'count', q: query({ t: ['planeswalker'], ctl: 'you' }), min: 1 } : null;
    if (/^a player has (\d+) or less life$/.test(s)) { const n = Number(s.match(/\d+/)[0]); return { k: 'or', any: [{ k: 'life', max: n }, { k: 'oppLife', max: n }] }; }
    if ((m = s.match(/^(~|it|(?:enchanted|equipped) (?:creature|permanent|artifact|land)) (?:is|'s) (not )?(.+)$/)) || (m = s.match(/^(it|that creature|that permanent) (?:is|was) (not )?(.+)$/)) || (m = s.match(/^(it)'s (not )?(.+)$/)) || (m = s.match(/^(~|(?:enchanted|equipped) (?:creature|permanent|artifact|land)) isn't ()(.+)$/))) {
      const q = being(m[3]);
      if (!q) return null;
      const r = /^(?:~|it|that .+)$/.test(m[1]) ? isTest(env, m[1], q) : { k: 'host', q: query(q) };
      if (!r) return null;
      return m[2] || / isn't /.test(s) ? { k: 'not', c: r } : r;
    }
    if ((m = s.match(/^~'s (power|toughness) is (\d+) or (greater|less)$/)) || (m = s.match(/^(?:~|it) has (power|toughness) (\d+) or (greater|less)$/))) return isTest(env, s.startsWith('~') ? '~' : 'it', { [`${m[1][0]}${m[3] === 'less' ? 'max' : 'min'}`]: Number(m[2]) });
    if ((m = s.match(new RegExp(`^(?:~|it) has ${N} or more \\+1/\\+1 counters on it$`)))) return itIs(env) === 'self' || s.startsWith('~') ? amt({ n: 'counters', of: 'self' }, { min: num(m[1]) }) : null;
    if (/^(?:~|it) has a \+1\/\+1 counter on it$/.test(s)) return isTest(env, s.startsWith('~') ? '~' : 'it', { ctr: true });
    if (/^(?:~|it) has (?:a counter|one or more counters) on it$/.test(s)) return isTest(env, s.startsWith('~') ? '~' : 'it', { anyctr: true });
    if (/^(?:~|it) entered(?: the battlefield)? this turn$/.test(s)) return isTest(env, s.startsWith('~') ? '~' : 'it', { fresh: true });
    if ((m = s.match(/^defending player controls (?:an? )?(.+)$/)) || (m = s.match(/^an opponent controls (?:an? )(.+)$/)) || (m = s.match(/^your opponents control (?:an? )(.+)$/))) { const no = m[1].match(/^no (.+)$/); const q = c.noun(no ? no[1] : m[1]); return q && !q.ctl ? { k: 'count', q: query({ ...q, ctl: 'opp' }), ...(no ? { max: 0 } : { min: 1 }) } : null; }
    if ((m = s.match(/^(?:an opponent controls|your opponents control|defending player controls) no (.+)$/))) { const q = c.noun(m[1]); return q ? { k: 'count', q: query({ ...q, ctl: 'opp' }), max: 0 } : null; }
    if ((m = s.match(/^you don't control (an?|another) (.+)$/))) { const r = c.condition(`you control ${m[1]} ${m[2]}`, {}); return r ? { k: 'not', c: r } : null; }
    if ((m = s.match(new RegExp(`^you control (?:exactly )?${N} (.+)$`))) && /^you control exactly/.test(s)) { const q = c.noun(m[2]); const n = num(m[1]); return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: n, max: n } : null; }
    if ((m = s.match(/^you control more (.+) than (?:defending player|an opponent|each opponent|each other player)$/))) { const q = c.noun(m[1]); return q ? { k: 'more', a: { n: 'count', q: query({ ...q, ctl: 'you' }) }, b: { n: 'count', q: query({ ...q, ctl: 'opp' }) } } : null; }
    if ((m = s.match(/^(?:defending player|an opponent) controls more (.+) than you$/))) { const q = c.noun(m[1]); return q ? { k: 'more', a: { n: 'count', q: query({ ...q, ctl: 'opp' }) }, b: { n: 'count', q: query({ ...q, ctl: 'you' }) } } : null; }
    if ((m = s.match(/^creatures you control have total power (\d+) or greater$/))) return amt({ n: 'total', of: 'power', q: query({ t: ['creature'], ctl: 'you' }) }, { min: Number(m[1]) });
    if ((m = s.match(new RegExp(`^there are ${N} or more card types among cards in your graveyard$`)))) return amt({ n: 'cardTypes' }, { min: num(m[1]) });
    if ((m = s.match(new RegExp(`^there are ${N} or more (.+ cards?) in your graveyard$`)))) { const q = c.noun(m[2], { zone: 'gy' }); return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: num(m[1]) } : null; }
    if ((m = s.match(/^there(?:'s| is) an? (.+ card) in your graveyard$/)) || (m = s.match(/^an? (.+ card) is in your graveyard$/))) { const q = c.noun(m[1], { zone: 'gy' }); return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: 1 } : null; }
    if ((m = s.match(new RegExp(`^there are ${N} or more (.+) on the battlefield$`)))) { const q = c.noun(m[2]); return q ? { k: 'count', q: query(q), min: num(m[1]) } : null; }
    if ((m = s.match(new RegExp(`^an opponent has ${N} or more cards in (?:their|his or her) graveyard$`)))) return { k: 'count', q: query({ z: 'gy', ctl: 'opp' }), min: num(m[1]) };
    if ((m = s.match(new RegExp(`^your devotion to (\\w+)(?: and (\\w+))? is (less than|greater than or equal to) ${N}$`))) && COLORS[m[1]]) return amt({ n: 'devotion', c: [COLORS[m[1]], ...(m[2] ? [COLORS[m[2]]] : [])] }, m[3] === 'less than' ? { max: num(m[4]) - 1 } : { min: num(m[4]) });
    if ((m = s.match(new RegExp(`^(you have|an opponent has) (exactly )?${N}(?: or (more|fewer))? cards? in (?:your |their )?hand$`))) && !!m[2] !== !!m[4]) { const n = num(m[3]); return amt({ n: 'hand', who: m[1] === 'you have' ? 'you' : 'opponent' }, m[2] ? { min: n, max: n } : cmp(m[4], n)); }
    if (/^(?:an opponent has|your opponents have|defending player has) no cards in hand$/.test(s)) return amt({ n: 'hand', who: 'opponent' }, { max: 0 });
    if ((m = s.match(/^you have more (life|cards in hand) than (?:an opponent|each opponent|defending player)$/))) { const n = m[1] === 'life' ? 'life' : 'hand'; return { k: 'more', a: { n, who: 'you' }, b: { n, who: 'opponent' } }; }
    if ((m = s.match(/^an opponent has more (life|cards in hand) than you$/))) { const n = m[1] === 'life' ? 'life' : 'hand'; return { k: 'more', a: { n, who: 'opponent' }, b: { n, who: 'you' } }; }
    if ((m = s.match(new RegExp(`^an opponent (?:has ${N} or more poison counters|is poisoned)$`)))) return amt({ n: 'poison', who: 'opponent' }, { min: m[1] ? num(m[1]) : 1 });
    const did = [
      [new RegExp(`^you've (cast|drawn|discarded|sacrificed) ${N} or more (?:(instant (?:and\\/or|or|and) sorcery|noncreature|creature) )?(?:spells|cards|permanents) this turn$`), (x) => ({ f: { cast: x[3] ? (/^instant/.test(x[3]) ? 'castSpell' : x[3] === 'creature' ? 'castCreature' : 'castNoncreature') : 'cast', drawn: 'drawn', discarded: 'discarded', sacrificed: 'sacrificed' }[x[1]], n: num(x[2]), bad: x[3] && x[1] !== 'cast' })],
      [/^you've cast (an instant or sorcery|a noncreature|a creature|a) spell this turn$/, (x) => ({ f: { 'an instant or sorcery': 'castSpell', 'a noncreature': 'castNoncreature', 'a creature': 'castCreature', a: 'cast' }[x[1]], n: 1 })],
      [/^you(?:'ve)? gained life this turn$/, () => ({ f: 'gained', n: 1 })],
      [/^you(?:'ve)? gained (\d+) or more life this turn$/, (x) => ({ f: 'gained', n: Number(x[1]) })],
      [/^you(?:'ve)? lost life this turn$/, () => ({ f: 'lost', n: 1 })],
      [/^(?:an opponent|a player|an opponent has) lost (?:(\d+) or more )?life this turn$/, (x) => ({ f: 'lost', n: x[1] ? Number(x[1]) : 1, who: 'opp', bad: /^a player/.test(x[0]) })],
      [/^you(?:'ve)? discarded a card this turn$/, () => ({ f: 'discarded', n: 1 })],
      [/^you(?:'ve)? sacrificed a permanent this turn$/, () => ({ f: 'sacrificed', n: 1 })],
      [/^a permanent (?:you controlled )?left the battlefield under your control this turn$|^a permanent you controlled left the battlefield this turn$/, () => ({ f: 'left', n: 1 })],
      [/^a creature died under your control this turn$/, () => ({ f: 'died', n: 1 })],
      [/^you attacked with (two|three) or more creatures this turn$/, (x) => ({ f: 'attackers', n: num(x[1]) })],
    ];
    for (const [re, fn] of did) {
      if (!(m = s.match(re))) continue;
      const d = fn(m);
      return d.bad ? null : amt({ n: 'turn', f: d.f, who: d.who ?? 'you' }, { min: d.n });
    }
    if ((m = s.match(/^(.+?) or (.+)$/)) && /^(?:you|an?|it|~|there|enchanted|equipped)\b/.test(m[2]) && !/^an? [^ ]+$/.test(m[2])) {
      const a = c.condition(m[1], env), b = a && c.condition(m[2], env);
      return b ? { k: 'or', any: [a, b] } : null;
    }
    return null;
  }

  // --- static sentences ----------------------------------------------------------
  /** Split at top level (quoted text was masked, so any separator counts). */
  const mask = (line) => { const said = []; return { s: line.replace(/"([^"]*)"/g, (_m, t) => { said.push(t); return `<${said.length - 1}>`; }), said }; };

  /** An ability in quotes, as gained by a permanent. Returns the parts of a `change`, or keywords. */
  function granted(text, base) {
    const inner = { cardName: 'this permanent', creature: base.grantCreature, vehicle: false, spell: false, equipment: false, attaches: false, hasX: false };
    if (/[§]/.test(text)) return null;
    const line = text.trim();
    let m;
    if ((m = line.match(/^\{t\}: add (two|three) mana of any one color\.?$/))) return { activated: COLOR_LIST.map((x) => ({ name: `Add ${`{${x}}`.repeat(num(m[1]))}`, cost: { tap: true }, effects: [{ kind: 'addMana', mana: Array(num(m[1])).fill(x) }] })) };
    const t = c.trigger(line, [], inner);
    if (t) return { triggers: t };
    const a = c.activated(line, inner);
    if (a?.mana) return { mana: a.mana };
    if (a?.abilities) return { activated: a.abilities };
    if (a) return a.ability.zone ? null : { activated: [a.ability] };
    const st = c.statics(line, inner) ?? sentences(line, inner)?.statics;
    if (st?.length && st.every((x) => x.kind !== 'change')) return { statics: st };
    return null;
  }

  const FLAGS = {
    "can't attack or block": ['cantAttack', 'cantBlock'], "can't attack": ['cantAttack'], "can't block": ['cantBlock'], "can't be blocked": ['unblockable'],
    "doesn't untap during its controller's untap step": ['doesntUntap'], "don't untap during their controllers' untap steps": ['doesntUntap'], "doesn't untap during your untap step": ['doesntUntap'], "don't untap during your untap step": ['doesntUntap'],
    'attacks each combat if able': ['mustAttack'], 'attack each combat if able': ['mustAttack'], 'blocks each combat if able': ['mustBlock'], 'block each combat if able': ['mustBlock'],
    'attacks or blocks each combat if able': ['mustAttack', 'mustBlock'],
    "can attack as though it didn't have defender": ['ignoresDefender'], "can attack as though they didn't have defender": ['ignoresDefender'],
    "can't attack or block alone": ['cantAttackAlone', 'cantBlockAlone'], "can't attack alone": ['cantAttackAlone'], "can't block alone": ['cantBlockAlone'],
    'must be blocked if able': ['mustBeBlocked'],
    "assigns combat damage equal to its toughness rather than its power": ['assignsToughness'], "assign combat damage equal to their toughness rather than their power": ['assignsToughness'],
    "its activated abilities can't be activated": ['noActivate'], "its activated abilities can't be activated unless they're mana abilities": ['noActivateNonMana'],
    "can't be blocked by more than one creature": ['maxBlockers:1'], "can't be blocked except by two or more creatures": ['menace'], "can't be blocked except by three or more creatures": ['minBlockers:3'],
    "can't be the target of spells or abilities your opponents control": ['hexproof'], "can't be the target of spells or abilities": ['shroud'],
    "can block only creatures with flying": ['blocksOnlyFlying'],
  };

  /** Blocking restrictions with a description. */
  function restriction(s) {
    let m;
    if (FLAGS[s]) return FLAGS[s];
    if ((m = s.match(/^can't be blocked by (.+)$/))) { const q = c.noun(m[1]); return q ? [param('notBy', q)] : c.rules.restriction(s); }
    if ((m = s.match(/^can't be blocked except by (.+)$/))) {
      if (m[1] === 'creatures with flying or reach') return c.rules.restriction(s);
      const q = c.noun(m[1].replace(/^(?:creatures )?with /, 'creatures with ').replace(/ and\/or /, ' or ')); return q ? [param('onlyBy', q)] : c.rules.restriction(s);
    }
    if ((m = s.match(/^can't block (.+)$/)) && !/ unless | if /.test(s)) { const q = c.noun(m[1]); return q ? [param('cantBlock', q)] : null; }
    if ((m = s.match(/^can block only (.+)$/))) return c.rules.restriction(s);
    if ((m = s.match(/^can't be the target of (.+)$/))) return sourceList('shroudfrom', m[1]) ?? c.rules.restriction(s);
    return c.rules.restriction(s);
  }

  const ROLE = `(?:enchanted|equipped) (?:creature|permanent|land|artifact|equipment|vehicle|forest|plains|island|swamp|mountain)`;
  function subject(t, base) {
    t = t.trim();
    if (t === '~') return 'self';
    if (new RegExp(`^${ROLE}$`).test(t)) return base.attaches ? 'attached' : null;
    if (t === 'that creature') return base.last === 'attached' ? 'attached' : null;
    if (/^(?:it|they)$/.test(t)) return base.last ?? null;
    if (/^(?:each|all) /.test(t)) t = t.replace(/^(?:each|all) /, '');
    else if (!/s( |$)|^(?:other )?\w+folk( |$)/.test(t)) return null;
    if (/^(?:players|opponents|your opponents|spells|abilities)\b/.test(t)) return null;
    const q = c.noun(t);
    if (!q || q.z) return null;
    return query(q);
  }

  /** "a blue Frog creature with base power and toughness 1/1 in addition to its other types". */
  function becoming(text) {
    let s = text.trim();
    let m;
    const out = {};
    if (s === 'colorless') return { colors: [] };
    if (s === 'all colors') return { colors: COLOR_LIST };
    if (s === 'every creature type') return { everyCreatureType: true };
    if (s === 'the chosen color') return { colors: ['$color'] };
    if (COLORS[s]) return { colors: [COLORS[s]] };
    if (s === 'the chosen type') return { subs: ['$land'] };
    if (s === 'every basic land type in addition to its other types' || s === 'every basic land type in addition to their other types') return { addSubs: LANDS };
    const also = s.match(/ in addition to (?:its|their) other (?:(creature |land )?types|(colors and types)|(colors))$/);
    if (also) s = s.slice(0, also.index);
    if (s === 'the chosen type' && also) return { addSubs: ['$type'] };
    if ((m = s.match(/ with base power and toughness (\d+)\/(\d+)$/))) { out.power = Number(m[1]); out.toughness = Number(m[2]); s = s.slice(0, m.index); }
    if ((m = s.match(/^(?:an? )?(\d+)\/(\d+) /)) && out.power === undefined) { out.power = Number(m[1]); out.toughness = Number(m[2]); s = s.slice(m[0].length); }
    const words = s.replace(/^an? /, '').replace(/ and /g, ' ').split(' ').filter(Boolean);
    const colors = [], types = [], subs = [];
    for (const w of words) {
      if (COLORS[w]) colors.push(COLORS[w]);
      else if (w === 'colorless') out.colors = [];
      else if (c.typeWord(w)) types.push(c.typeWord(w));
      else if (singular.has(w)) subs.push(singular.get(w));
      else return null;
    }
    if (!colors.length && !types.length && !subs.length && !out.colors) return null;
    if (types.some((t) => t === 'instant' || t === 'sorcery')) return null;
    if (colors.length) out[also && (also[2] || also[3]) ? 'addColors' : 'colors'] = colors;
    // "Is a black Zombie in addition to its other creature types" leaves the wording for colours open; it replaces them.
    if (types.length) out[also ? 'addTypes' : 'types'] = types;
    if (subs.length) out[also ? 'addSubs' : 'subs'] = subs;
    else if (types.length && !also) out.subs = [];
    if (!also && subs.length && !types.length && subs.some((x) => LANDS.includes(x)) && !subs.every((x) => LANDS.includes(x))) return null;
    return out;
  }

  /** Verb phrases about one subject. Returns static effects without `to` and `if`, or null. */
  function verbs(text, said, base, had = false) {
    const s = text.trim();
    let m;
    if (!s) return null;
    const bonus = (o) => [{ kind: 'bonus', power: 0, toughness: 0, ...o }];
    const change = (o) => [{ kind: 'change', ...o }];
    const plus = (v) => Number(v.replace('+', ''));
    if (FLAGS[s] || /^can(?:'t)? /.test(s)) { const keywords = restriction(s); if (keywords) return bonus({ keywords }); }
    if ((m = s.match(/^gets? (?:an additional )?([+-]\d+)\/([+-]\d+)$/))) return bonus({ power: plus(m[1]), toughness: plus(m[2]) });
    if ((m = s.match(/^gets? (?:an additional )?([+-]\d+)\/([+-]\d+) for each (.+)$/))) { const per = each(m[3], base.to) ?? (base.to !== 'self' && / it$/.test(m[3]) ? null : c.each(m[3])); return per ? bonus({ power: plus(m[1]), toughness: plus(m[2]), per }) : null; }
    if ((m = s.match(/^gets? ([+-])(x|0)\/([+-])(x|0), where x is (.+)$/)) && (m[2] === 'x' || m[4] === 'x')) {
      if (base.to !== 'self' && / it$|\bits\b/.test(m[5])) return null;
      const per = c.amount(m[5], { static: true, permanent: true });
      const k = (sign, v) => (v === 'x' ? (sign === '-' ? -1 : 1) : 0);
      return per && per.n !== 'x' ? bonus({ power: k(m[1], m[2]), toughness: k(m[3], m[4]), per }) : null;
    }
    if ((m = s.match(/^(?:has|have) base power and toughness (\d+)\/(\d+)$/))) return change({ power: Number(m[1]), toughness: Number(m[2]) });
    if ((m = s.match(/^(?:has|have) base power and toughness x\/x, where x is (.+)$/))) { const per = c.amount(m[1], { static: true, permanent: true }); return per && per.n !== 'x' ? change({ power: 1, toughness: 1, per }) : null; }
    if ((m = s.match(/^(?:has|have) base (power|toughness) (\d+)$/))) return change({ [m[1]]: Number(m[2]) });
    if ((m = s.match(/^(?:(?:has|have) )?((?:<\d+>)(?:(?:,? and |, )<\d+>)*)$/)) && (had || /^ha/.test(s))) {
      const out = [];
      for (const i of m[1].matchAll(/<(\d+)>/g)) {
        const g = granted(said[Number(i[1])], base);
        if (!g) { const more = c.verbsMore(`has <${i[1]}>`, said, base, had); if (!more) return null; out.push(...more); continue; }
        const said1 = said[Number(i[1])].replaceAll('~', 'this permanent').replace(/\{([a-z\d/]+)\}/g, (x) => x.toUpperCase());
        out.push(...change({ ...g, text: said1[0].toUpperCase() + said1.slice(1) }));
      }
      return out;
    }
    if ((m = s.match(/^(?:has|have) (.+)$/)) || (had && (m = s.match(/^(.+)$/)))) { const keywords = c.keywordList(fixFrom(m[1])); if (keywords) return bonus({ keywords }); }
    if (/^loses? all abilities$/.test(s)) return change({ lose: 'all' });
    if ((m = s.match(/^loses? (.+)$/))) { const keywords = c.keywordList(m[1]); if (keywords) return change({ lose: keywords }); }
    if ((m = s.match(/^can't have or gain (.+)$/))) { const keywords = c.keywordList(m[1]); if (keywords) return change({ lose: keywords, forever: true }); }
    if (/^(?:isn't|aren't) (?:a )?creatures?$/.test(s)) return change({ notTypes: ['creature'] });
    if ((m = s.match(/^(?:is|are) (.+)$/))) { const b = becoming(m[1]); if (b) return change(b); }
    { const more = c.rules.verbs(s, base); if (more) return more; }
    for (const sep of [', and ', ' and ', ', ']) {
      for (let at = s.indexOf(sep); at > 0; at = s.indexOf(sep, at + 1)) {
        const left = verbs(s.slice(0, at), said, base, had);
        if (!left) continue;
        const right = verbs(s.slice(at + sep.length), said, base, had || /^(?:has|have) /.test(s));
        if (right) return [...left, ...right];
      }
    }
    return c.verbsMore(s, said, base, had);
  }

  function withCond(list, cond) {
    if (!cond) return list;
    return list.map((x) => ({ ...x, if: x.if ? { k: 'and', all: [cond, x.if] } : cond }));
  }
  const DURATION = /kicked/;

  /** One static sentence (quotes masked). */
  function sentence(text, said, base) {
    let s = text.trim();
    let m;
    let cond;
    const also = (x) => { if (!x || DURATION.test(JSON.stringify(x))) return false; cond = cond ? { k: 'and', all: [cond, x] } : x; return true; };
    if ((m = s.match(/^during your turn, (.+)$/))) { also({ k: 'yourTurn' }); s = m[1]; } else if ((m = s.match(/^during turns other than yours, (.+)$/))) { also({ k: 'not', c: { k: 'yourTurn' } }); s = m[1]; }
    const itsOwn = /^as long as it(?:'?s)?\b/.test(s);
    if ((m = s.match(/^as long as (.+)$/))) {
      let hit = false;
      for (let at = m[1].indexOf(', '); at > 0 && !hit; at = m[1].indexOf(', ', at + 1)) {
        const x = c.condition(m[1].slice(0, at), {});
        if (x) { if (!also(x)) return null; base = { ...base, last: base.last ?? (/^(?:enchanted|equipped)/.test(m[1]) ? 'attached' : /^~/.test(m[1]) ? 'self' : undefined) }; s = m[1].slice(at + 2); hit = true; }
      }
      if (!hit) return null;
    }
    const whole = body(s, said, base);
    // "As long as it's legendary, it gets ...", said of the equipped creature.
    if (whole && itsOwn && whole.every((x) => x.to === 'attached')) cond = JSON.parse(JSON.stringify(cond).replaceAll('"k":"self"', '"k":"host"'));
    if (whole) return withCond(whole, cond);
    for (const [re, neg] of [[/^(.+) as long as (.+)$/, false], [/^(.+) unless (.+)$/, true], [/^(.+? untap during .+?) if (.+)$/, false]]) {
      if (!(m = s.match(re))) continue;
      const subj = /^(enchanted|equipped)/.test(m[1]) ? 'attached' : 'self';
      const x = c.condition(m[2], {});
      if (!x || !(/^(?:~|enchanted|equipped)/.test(m[1]) || !/^(?:it|~)\b/.test(m[2]))) return null;
      // "It" is the subject of the sentence, not always this permanent.
      const cx = subj === 'attached' && /^its?\b/.test(m[2]) ? JSON.parse(JSON.stringify(x).replaceAll('"k":"self"', '"k":"host"')) : x;
      if (subj === 'attached' && /^it\b/.test(m[2]) && cx.k !== 'host') return null;
      if (!also(neg ? { k: 'not', c: cx } : cx)) return null;
      const b = body(m[1], said, base);
      return b ? withCond(b, cond) : null;
    }
    if ((m = s.match(/^(.+) during your turn$/))) { if (!also({ k: 'yourTurn' })) return null; const b = body(m[1], said, base); return b ? withCond(b, cond) : null; }
    return null;
  }

  /** Subject and verbs, a rule for players, or a replacement effect. */
  function body(s, said, base) {
    const known = rule(s) ?? replacement(s, base) ?? c.rules.rule(s, base);
    if (known) return known;
    const pumped = c.statics(s, base);
    if (pumped && !said.length) {
      if (pumped[0]?.to === 'attached' || pumped[0]?.to === 'self') base.last ??= pumped[0].to;
      return pumped;
    }
    // Try each point where the subject may end.
    for (const v of s.matchAll(/ (?=(?:gets?|has|have|loses?|is|are|isn't|aren't|can|can't|doesn't|don't|attacks?|blocks?|must|assigns?) )/g)) {
      const to = subject(s.slice(0, v.index), base);
      if (!to) continue;
      const grantCreature = to === 'self' ? base.creature : true;
      const list = verbs(s.slice(v.index + 1), said, { ...base, to, grantCreature });
      if (!list) continue;
      if (list.some((x) => x.per?.of === 'self' || (x.per && /"of":"self"/.test(JSON.stringify(x.per)))) && to !== 'self' && / its (?:power|toughness)/.test(s)) return null;
      base.last = to;
      return list.map(({ kind, ...x }) => ({ kind, to, ...x }));
    }
    return null;
  }

  const spellQuery = (t) => {
    if (t === 'spells') return {};
    if (/^(?:instant and sorcery|instants and sorceries) spells?$/.test(t)) return { t: ['instant', 'sorcery'] };
    const q = c.noun(t, { zone: 'stack' });
    if (q) delete q.z;
    return q;
  };

  /** Rules for players. */
  function rule(s) {
    let m;
    const r = (rule_, who, o = {}) => [{ kind: 'rule', rule: rule_, who, ...o }];
    const WHO = { you: 'you', players: 'any', 'each player': 'any', 'your opponents': 'opp', 'each opponent': 'opp', opponents: 'opp' };
    const who = '(you|players|each player|your opponents|each opponent|opponents)';
    if ((m = s.match(new RegExp(`^${who} can't gain life$`)))) return r('cantGain', WHO[m[1]]);
    if ((m = s.match(new RegExp(`^${who} can't cast more than one (?:(noncreature|creature) )?spell each turn$`)))) return r('maxSpells', WHO[m[1]], { n: 1, ...(m[2] ? { q: query(m[2] === 'creature' ? { t: ['creature'] } : { nt: ['creature'] }) } : {}) });
    if ((m = s.match(new RegExp(`^${who} can't cast (.*?spells?)(?: (during your turn|during combat))?$`)))) {
      if (m[3] === 'during combat' || (m[3] && WHO[m[1]] !== 'opp')) return null;
      const q = spellQuery(m[2]);
      return q && !q.ctl ? r('cantCast', WHO[m[1]], { ...(Object.keys(q).length ? { q: query(q) } : {}), ...(m[3] ? { turn: 'other' } : {}) }) : null;
    }
    if ((m = s.match(/^(each player|each opponent|your opponents|players|you) can cast spells only during (?:their|your) own turns?$/))) return r('cantCast', WHO[m[1]], { turn: 'other' });
    if ((m = s.match(new RegExp(`^${who} can't play lands$`)))) return r('cantPlayLand', WHO[m[1]]);
    if ((m = s.match(/^(.*?spells) you control can't be countered$/)) || (m = s.match(/^(.*?spells) you cast can't be countered$/))) { const q = spellQuery(m[1]); return q ? r('uncounterable', 'you', { q: query(q) }) : null; }
    if ((m = s.match(/^(.*?spells) can't be countered$/)) && !/ you /.test(m[1])) { const q = spellQuery(m[1]); return q ? r('uncounterable', 'any', { q: query(q) }) : null; }
    if ((m = s.match(/^you may cast (.*?spells) as though they had flash$/))) { const q = spellQuery(m[1]); return q ? r('flash', 'you', { q: query(q) }) : null; }
    if ((m = s.match(/^you have (hexproof|shroud)$/))) return r(m[1], 'you');
    if (/^skip your draw step$/.test(s)) return r('skipDraw', 'you');
    if (/^your life total can't change$/.test(s)) return r('lifeLocked', 'you');
    if (/^you can't lose the game and your opponents can't win the game$/.test(s)) return r('cantLose', 'you');
    if (/^damage can't be prevented$/.test(s)) return r('noPrevent', 'any');
    if ((m = s.match(/^creatures can't attack you(?: or planeswalkers you control)? unless their controller pays \{(\d+|x)\} for each creature they control that's attacking you(?: or a planeswalker you control)?(?:, where x is (.+))?$/))) {
      if (m[1] !== 'x') return m[2] ? null : r('attackTax', 'opp', { n: Number(m[1]) });
      const per = m[2] && c.amount(m[2], { static: true });
      return per && per.n !== 'x' ? r('attackTax', 'opp', { n: 1, per }) : null;
    }
    if ((m = s.match(new RegExp(`^(your|each opponent's|your opponents') maximum hand size is (reduced|increased) by ${N}$`)))) return r('handSize', m[1] === 'your' ? 'you' : 'opp', { n: num(m[3]) * (m[2] === 'reduced' ? -1 : 1) });
    if (/^you may play any number of lands on each of your turns$/.test(s)) return [{ kind: 'extraLand', n: 1000 }];
    if ((m = s.match(/^you may play (two|three) additional lands on each of your turns$/))) return [{ kind: 'extraLand', n: num(m[1]) }];
    if ((m = s.match(/^untap (?:all )?(.+?) during each other player's untap step$/))) { const q = m[1] === '~' ? null : c.noun(m[1]); return m[1] === '~' || q?.ctl === 'you' ? [{ kind: 'bonus', to: q ? query(q) : 'self', power: 0, toughness: 0, keywords: ['untapsEachTurn'] }] : null; }
    if ((m = s.match(/^activated abilities of (.+?) can't be activated( unless they're mana abilities)?$/))) { const q = c.noun(m[1]); return q && !q.z ? [{ kind: 'bonus', to: query(q), power: 0, toughness: 0, keywords: [m[2] ? 'noActivateNonMana' : 'noActivate'] }] : null; }
    if ((m = s.match(/^activated abilities of (.+? you control) cost \{(\d+)\} less to activate$/))) { const q = c.noun(m[1]); return q ? [{ kind: 'abilityLess', q: query(q), n: Number(m[2]), min: 0, open: true }] : null; }
    if ((m = s.match(/^equip abilities you activate cost \{(\d+)\} less to activate$/)) || (m = s.match(/^equip costs you pay cost \{(\d+)\} less$/))) return [{ kind: 'abilityLess', q: query({ ctl: 'you' }), n: Number(m[1]), min: 0, equip: true }];
    if ((m = s.match(/^((?:.+ )?creatures) with power less than ~'s power can't block it$/))) return [{ kind: 'bonus', to: 'self', power: 0, toughness: 0, keywords: [param('notBy', { t: ['creature'], pcmp: 'lt' })] }];
    if ((m = s.match(/^((?:.+ )?creatures) with power less than ~'s power can't block (creatures you control)$/))) return null;
    if ((m = s.match(/^all creatures able to block (~|enchanted creature|equipped creature) do so$/))) return [{ kind: 'bonus', to: m[1] === '~' ? 'self' : 'attached', power: 0, toughness: 0, keywords: ['lure'] }];
    // Costs.
    if ((m = s.match(/^(.*?spells) (you cast|your opponents cast|cast)? ?cost (\{\d+\}|(?:\{[wubrg]\})+) (less|more) to cast(?: for each (.+))?$/))) {
      const w = m[2] === 'you cast' ? 'you' : m[2] === 'your opponents cast' ? 'opp' : 'any';
      // "White spells and black spells": a spell that is both still costs that much less only once.
      const parts = m[1].split(/,? and (?=.*spells$)/);
      const qs = parts.length === 2 && / spells$/.test(parts[0]) ? parts.map(spellQuery) : [spellQuery(m[1])];
      if (qs.some((q) => !q || q.ctl)) return null;
      let q = qs[0];
      if (qs.length === 2) { if (!qs.every((x) => x.c && Object.keys(x).length === 1)) return null; q = { c: qs.flatMap((x) => x.c) }; }
      const per = m[5] ? c.each(m[5]) : undefined;
      if (m[5] && !per) return null;
      const generic = m[3].match(/^\{(\d+)\}$/);
      if (!generic && m[4] === 'less') return null;
      return [{ kind: 'costLess', q: query(q), n: generic ? Number(generic[1]) * (m[4] === 'less' ? 1 : -1) : 0, who: w, ...(per ? { per } : {}), ...(generic ? {} : { add: m[3].toUpperCase() }) }];
    }
    return null;
  }

  // --- replacement effects ----------------------------------------------------------
  /** Whom damage is dealt to. */
  function victims(t, base) {
    const known = {
      'a permanent or player': [], 'a player or permanent': [], you: ['you'], 'an opponent': ['opp'], 'a player': ['you', 'opp'], 'a permanent': [query({})], 'any target': [],
      'a creature or player': ['you', 'opp', query({ t: ['creature'] })], 'a creature': [query({ t: ['creature'] })],
      'an opponent or a permanent an opponent controls': ['opp', query({ ctl: 'opp' })], 'you or a permanent you control': ['you', query({ ctl: 'you' })],
      'you and permanents you control': ['you', query({ ctl: 'you' })], 'you or permanents you control': ['you', query({ ctl: 'you' })], 'you and creatures you control': ['you', query({ t: ['creature'], ctl: 'you' })],
      '~': ['self'],
    }[t];
    if (known) return known;
    if (new RegExp(`^${ROLE}$`).test(t)) return base.attaches ? ['attached'] : null;
    // "You or a Hero you control".
    const mine = /^you (?:or an?|and) (.+ you control)$/.exec(t);
    if (mine) { const q = c.noun(mine[1]); return q && !q.z ? ['you', query(q)] : null; }
    const q = c.noun(t.replace(/^an? /, ''));
    return q && !q.z ? [query(q)] : null;
  }
  function source(t, base) {
    if (t === 'a source') return undefined;
    if (t === '~') return 'self';
    if (t === 'enchanted creature' || t === 'equipped creature') return base.attaches ? 'attached' : null;
    const s = t.replace(/^(?:an?|another) /, (x) => (x.startsWith('another') ? 'other ' : '')).replace(/\bsources?\b/, 'permanent');
    const q = c.noun(s);
    if (!q) return null;
    return query(q);
  }

  function replacement(s, base) {
    let m;
    const dmg = (o) => [{ kind: 'replace', on: 'damage', ...o }];
    const fight = (w) => (w === 'combat ' ? { combat: true } : w === 'noncombat ' ? { combat: false } : {});
    // "Prevent all ... damage that would be dealt to X."
    if ((m = s.match(/^prevent all (combat |noncombat )?damage that would be dealt to and dealt by (.+)$/))) {
      const to = victims(m[2], base); const src = source(m[2], base);
      return to?.length === 1 && src ? [...dmg({ ...fight(m[1]), to, prevent: 'all' }), ...dmg({ ...fight(m[1]), src, prevent: 'all' })] : null;
    }
    if ((m = s.match(/^prevent all (combat |noncombat )?damage that would be dealt to (.+?)(?: by (.+))?$/))) {
      const to = victims(m[2].replace(/^(?:each|all) /, ''), base); const src = m[3] ? source(`a ${m[3]}`.replace(/^a (~|enchanted|equipped)/, '$1'), base) : undefined;
      return to && src !== null && (m[2] === 'players' ? null : true) ? dmg({ ...fight(m[1]), ...(to.length ? { to } : {}), ...(src ? { src } : {}), prevent: 'all' }) : null;
    }
    if ((m = s.match(/^prevent all (combat |noncombat )?damage that would be dealt by (.+)$/))) { const src = source(m[2], base); return src ? dmg({ ...fight(m[1]), src, prevent: 'all' }) : null; }
    if ((m = s.match(/^prevent all (combat |noncombat )?damage (~|enchanted creature|equipped creature) would deal$/))) { const src = source(m[2], base); return src ? dmg({ ...fight(m[1]), src, prevent: 'all' }) : null; }
    // "If a source would deal damage to X, ..."
    if ((m = s.match(/^if (.+?) would deal (combat |noncombat )?damage to (.+?), (.+)$/)) || (m = s.match(/^if (a source) would deal ()damage(), (.+)$/))) {
      const src = source(m[1], base); const to = victims(m[3] || 'a permanent or player', base);
      if (src === null || !to) return null;
      const o = change(m[4]);
      return o ? dmg({ ...fight(m[2]), ...(to.length ? { to } : {}), ...(src ? { src } : {}), ...o }) : null;
    }
    if ((m = s.match(/^if (combat |noncombat )?damage would be dealt to (.+?)( while it has a \+1\/\+1 counter on it)?, prevent that damage and (.+)$/)) || (m = s.match(/^if (combat |noncombat )?damage would be dealt to (.+?)( while it has a \+1\/\+1 counter on it)?, prevent that damage\. (.+)$/))) {
      const to = victims(m[2], base);
      const obj = m[2] === '~' ? '(?:~|it)' : '(?:it|that creature)';
      const does = new RegExp(`^put that many \\+1/\\+1 counters on ${obj}$`).test(m[4]) || new RegExp(`^put a \\+1/\\+1 counter on ${obj} for each 1 damage prevented this way$`).test(m[4]) ? 'add'
        : new RegExp(`^remove a \\+1/\\+1 counter from ${obj}$`).test(m[4]) ? 'removeOne' : new RegExp(`^remove that many \\+1/\\+1 counters from ${obj}$`).test(m[4]) ? 'removeMany' : null;
      return to?.length === 1 && does ? dmg({ ...fight(m[1]), to, prevent: 'all', counters: does, ...(m[3] ? { if: { k: 'self', q: query({ ctr: true }) } } : {}) }) : null;
    }
    // Life.
    if ((m = s.match(/^if (you|an opponent|a player) would gain life, (.+)$/))) {
      const who = { you: 'you', 'an opponent': 'opp', 'a player': 'any' }[m[1]];
      if (/^(?:that player loses|you lose|they lose) that much life instead$/.test(m[2])) return [{ kind: 'replace', on: 'gainLife', who, lose: true }];
      if (/^(?:that player gains|you gain) no life instead$/.test(m[2])) return [{ kind: 'rule', rule: 'cantGain', who }];
      const o = m[2].match(/^(?:you gain|that player gains|they gain) (.+?) instead$/);
      const x = o && scaled(o[1], 'life');
      return x ? [{ kind: 'replace', on: 'gainLife', who, ...x }] : null;
    }
    if ((m = s.match(/^if an opponent would lose life(?: during your turn)?, they lose (.+?) instead$/)) || (m = s.match(/^if an opponent would lose life(?: during your turn)?, that player loses (.+?) instead$/))) { const x = scaled(m[1], 'life'); return x ? [{ kind: 'replace', on: 'loseLife', who: 'opp', ...x, ...(/ during your turn/.test(s) ? { if: { k: 'yourTurn' } } : {}) }] : null; }
    // Draws.
    if ((m = s.match(/^if you would draw a card( except the first one you draw in each of your draw steps)?, (?:instead )?(?:you )?draw (two|three) cards(?: instead)?$/)) && /instead/.test(s)) return [{ kind: 'replace', on: 'draw', times: num(m[2]), ...(m[1] ? { exceptDrawStep: true } : {}) }];
    // Tokens.
    if ((m = s.match(/^if (?:an effect would create one or more|one or more) (.*?)tokens(?: would be created)? under your control, (.+) instead$/))) {
      const q = m[1] ? c.noun(`${m[1]}permanents`) ?? c.noun(m[1].trim()) : {};
      const x = /^(?:twice|it creates twice) that many (?:of those )?tokens(?: are created)?$/.test(m[2].replace(/ under your control/, '')) ? { times: 2 } : /^(?:three times|it creates three times) that many (?:of those )?tokens(?: are created)?$/.test(m[2]) ? { times: 3 } : null;
      return q && x ? [{ kind: 'replace', on: 'token', ...x, ...(Object.keys(q).length ? { to: [query(q)] } : {}) }] : null;
    }
    // Counters.
    if ((m = s.match(/^if (?:an effect would put )?one or more (\+1\/\+1 |-1\/-1 )?counters (?:would be put )?on (.+?), (.+) instead$/))) {
      const to = victims(m[2], base);
      const w = (m[1] ?? '').trim().replace(/[+/]/g, '\\$&');
      const x = new RegExp(`^(?:it puts )?twice that many (?:${w} |of (?:those|each of those kinds of) )?counters(?: of each of those kinds)? (?:are put )?on (?:it|that creature|that permanent)$`).test(m[3]) ? { times: 2 }
        : new RegExp(`^(?:it puts )?that many plus one (?:${w} |of each of those kinds of )?counters(?: of each of those kinds)? (?:are put )?on (?:it|that creature|that permanent)$`).test(m[3]) ? { plus: 1 } : null;
      return to?.length === 1 && x ? [{ kind: 'replace', on: 'counter', to, ...x, ...(m[1] ? { sign: m[1].startsWith('+') ? 1 : -1 } : {}) }] : null;
    }
    // Dying and the graveyard.
    if ((m = s.match(/^if (.+?) would die, (?:instead )?exile it(?: instead)?$/)) && /instead/.test(s)) {
      const to = victims(m[1], base);
      if (!to?.length) return null;
      return [{ kind: 'replace', on: 'graveyard', to: to.map((t) => (t.startsWith('q:') && !parse(t).t ? query({ ...parse(t), t: ['creature'] }) : t)), zone: 'exile' }];
    }
    if ((m = s.match(/^if a (card|card or token|permanent|nontoken creature) would be put into (a|an opponent's|your) graveyard( from anywhere| from the battlefield)?, exile (?:it|that card) instead$/))) {
      const mine = m[2] === 'a' ? {} : { ctl: m[2] === 'your' ? 'you' : 'opp' };
      if (/^card/.test(m[1])) return m[3] === ' from anywhere' ? [{ kind: 'replace', on: 'graveyard', any: true, zone: 'exile', to: [query({ ...mine, ...(m[1] === 'card' ? { tok: false } : {}) })] }] : null;
      return null;
    }
    if (/^if ~ would be put into a graveyard from anywhere, exile it instead$/.test(s)) return [{ kind: 'replace', on: 'graveyard', to: ['self'], any: true, zone: 'exile' }];
    if (/^if ~ would leave the battlefield, exile it instead of putting it anywhere else$/.test(s)) return null;
    if (/^if ~ would (?:die|be put into a graveyard from the battlefield), (?:shuffle it into its owner's library|put it on the bottom of its owner's library) instead$/.test(s) && /shuffle/.test(s)) return [{ kind: 'replace', on: 'graveyard', to: ['self'], zone: 'libraryShuffle' }];
    // Entering.
    if ((m = s.match(/^(.+?) enter tapped$/)) && !/^~/.test(m[1])) { const q = c.noun(m[1]); return q && !q.z ? [{ kind: 'replace', on: 'enter', to: [query(q)], tapped: true }] : null; }
    if ((m = s.match(new RegExp(`^(?:each )?(.+?) enters? with an additional \\+1/\\+1 counter on (?:it|them)$`)))) { const q = c.noun(m[1]); return q && !q.z ? [{ kind: 'replace', on: 'enter', to: [query(q)], plusCounters: 1 }] : null; }
    if ((m = s.match(new RegExp(`^(?:each )?(.+?) enters? with ${N} additional \\+1/\\+1 counters on (?:it|them)$`)))) { const q = c.noun(m[1]); return q && !q.z ? [{ kind: 'replace', on: 'enter', to: [query(q)], plusCounters: num(m[2]) }] : null; }
    return null;
  }
  /** "twice that much life", "that much life plus 1". */
  function scaled(t, what) {
    let m;
    if (t === `twice that much ${what}`) return { times: 2 };
    if ((m = t.match(new RegExp(`^that much ${what} plus (\\d+)$`)))) return { plus: Number(m[1]) };
    return null;
  }
  /** The second half of "if a source would deal damage to X, ...". */
  function change(t) {
    let m;
    const to = "(?: to (?:that (?:permanent or player|player or permanent|creature or player|creature|player|permanent)|you|it))?";
    if (new RegExp(`^(?:it|that source|~) deals double that damage${to} instead$`).test(t)) return { times: 2 };
    if (new RegExp(`^(?:it|that source|~) deals triple that damage${to} instead$`).test(t)) return { times: 3 };
    if ((m = t.match(new RegExp(`^(?:it|that source|~) deals that much damage plus (\\d+)${to} instead$`)))) return { plus: Number(m[1]) };
    if ((m = t.match(new RegExp(`^(?:it|that source|~) deals that much damage minus (\\d+)${to} instead$`)))) return { plus: -Number(m[1]) };
    if ((m = t.match(/^prevent (\d+) of that damage$/))) return { prevent: Number(m[1]) };
    if (/^prevent all but 1 of that damage$/.test(t)) return { allBut: 1 };
    if (/^prevent that damage$/.test(t)) return { prevent: 'all' };
    if (/^prevent half that damage, rounded up$/.test(t)) return { half: true };
    return null;
  }

  // --- whole lines ---------------------------------------------------------------------
  /** A line of static abilities: one or more sentences. */
  function sentences(line, base) {
    const { s, said } = mask(line.replace(/\.$/, ''));
    const out = [];
    const env = { ...base };
    const keeps = {};
    const list = s.split(/\. /);
    for (let i = 0; i < list.length; i++) {
      let t = list[i];
      let m;
      if (/^this effect doesn't remove (?:~|this aura)$/.test(t) && out.some((x) => x.keywords?.some((k) => k.startsWith('pro')))) { keeps.keepsAura = true; continue; }
      if (/^(?:it's|it is|they're|they are) still (?:an? )?(?:lands?|artifacts?|enchantments?)$/.test(t) && out.some((x) => x.addTypes)) continue;
      if ((m = t.match(/^this effect can't reduce the (?:amount of )?mana in that cost to less than one mana$/)) && out.at(-1)?.kind === 'abilityLess') { out.at(-1).min = 1; continue; }
      // Two sentences that make one replacement effect.
      if (/, prevent that damage$/.test(t) && list[i + 1] && /^(?:put|remove) /.test(list[i + 1])) t += `. ${list[++i]}`;
      const other = t.match(/^otherwise, (.+)$/);
      if (other) {
        const before = out.at(-1)?.if;
        const x = before && sentence(other[1], said, env);
        if (!x) return null;
        out.push(...withCond(x, { k: 'not', c: before }));
        continue;
      }
      const x = sentence(t, said, env);
      if (!x) return null;
      out.push(...x);
    }
    if (out.some((x) => x.kind === 'abilityLess' && x.open && x.min === 0)) return null;
    for (const x of out) delete x.open;
    if (JSON.stringify(out).includes('"n":"x"')) return null;
    // "Can't block creatures you control": only your opponents' creatures could, and their own controller is "you" to them.
    for (const x of out) {
      if (!x.keywords?.some((k) => /^\w+:\{.*"ctl"/.test(k))) continue;
      if (x.keywords.length > 1 || !x.keywords[0].startsWith('cantBlock:') || !x.to.startsWith('q:') || parse(x.to).ctl) return null;
      const { ctl, ...q } = JSON.parse(x.keywords[0].slice('cantBlock:'.length));
      if (ctl !== 'you') return null;
      x.keywords = [param('cantBlock', q)];
      x.to = query({ ...parse(x.to), ctl: 'opp' });
    }
    return out.length ? { statics: out, ...keeps } : null;
  }

  const CHOICES = { 'a color': { c: 'color' }, 'a creature type': { c: 'type' }, 'a basic land type': { c: 'land' }, 'odd or even': null };

  /** Handle one line of a permanent's text; true when it was understood in full. */
  function line(text, bullets, base, def) {
    if (bullets.length || base.spell) return false;
    const bare = text.replace(/\.$/, '');
    let m;
    const choose = (x) => { (def.choose ??= []).push(x); return true; };
    if ((m = bare.match(/^(~ enters tapped\. )?as (?:~|it) enters, choose (a color|a creature type|a basic land type)(?: other than (white|blue|black|red|green))?$/))) {
      if (m[1]) def.entersTapped = true;
      if (m[3] && m[2] !== 'a color') return false;
      return choose({ ...CHOICES[m[2]], ...(m[3] ? { not: [COLORS[m[3]]] } : {}) });
    }
    if ((m = bare.match(/^as ~ enters, you may pay (\d+) life\. if you don't, (?:it|~) enters tapped$/))) return choose({ c: 'payLife', n: Number(m[1]) });
    if ((m = bare.match(/^as ~ enters, you may reveal an? (.+?) card from your hand\. if you don't, (?:it|~) enters tapped$/))) { const q = c.noun(`${m[1].replace(/ or an? /, ' or ')} card`, { zone: 'card' }); return q ? choose({ c: 'reveal', q: query(q) }) : false; }
    // Entering with counters, or tapped.
    if ((m = bare.match(new RegExp(`^~ enters (tapped )?with ${N} (?:(${COUNTERS})|\\+1/\\+1) counters? on it(?: (if|for each) (.+)| and with (.+))?$`))) && !def.entersCounters && !m[6]) {
      const per = m[4] === 'for each' ? c.each(m[5]) : undefined; const cond = m[4] === 'if' ? c.condition(m[5], {}) : undefined;
      if ((m[4] === 'for each' && !per) || (m[4] === 'if' && !cond) || /"of":"self"|"k":"self"/.test(JSON.stringify([per, cond]))) return false;
      if (!m[3] && !base.creature) return false;
      if (m[1]) def.entersTapped = true;
      def.entersCounters = { ...(m[3] ? { name: m[3] } : {}), count: num(m[2]), ...(per ? { per } : {}), ...(cond ? { if: cond } : {}) };
      return true;
    }
    if ((m = bare.match(/^~ enters with a number of \+1\/\+1 counters on it equal to (.+)$/)) && base.creature && !def.entersCounters) { const per = c.amount(m[1], { static: true }); if (!per || per.of === 'self') return false; def.entersCounters = { count: 1, per }; return true; }
    if ((m = bare.match(/^~ enters with x \+1\/\+1 counters on it, where x is (.+)$/)) && base.creature && !def.entersCounters) { const per = c.amount(m[1], { static: true }); if (!per || per.of === 'self' || per.n === 'x') return false; def.entersCounters = { count: 1, per }; return true; }
    if ((m = bare.match(/^~ enters tapped if (.+)$/))) { const x = c.condition(m[1], {}); if (!x || def.entersTappedUnless) return false; def.entersTappedUnless = { k: 'not', c: x }; return true; }
    if ((m = bare.match(/^\{t\}(?:, sacrifice ~)?: add (two|three) mana of any one color$/))) {
      (def.activated ??= []).push(...COLOR_LIST.map((x) => ({ name: `Add ${`{${x}}`.repeat(num(m[1]))}`, cost: { tap: true, ...(/sacrifice/.test(bare) ? { sacrifice: true } : {}) }, effects: [{ kind: 'addMana', mana: Array(num(m[1])).fill(x) }] })));
      return true;
    }
    const r = sentences(text, base);
    if (!r) return false;
    if (r.keepsAura) def.keepsAura = true;
    (def.static ??= []).push(...r.statics);
    return true;
  }

  /** "... of your choice" and "choose a colour" inside a spell or ability. */
  function choice(s, env) {
    let m;
    let t; let what;
    if (/\$/.test(s)) return null;
    if ((m = s.match(/^choose a (color|creature type)(?: other than (\w+))?\. (.+)$/))) {
      what = { c: m[1] === 'color' ? 'color' : 'type', ...(m[2] ? { not: [COLORS[m[2]]] } : {}) };
      if (m[2] && (!COLORS[m[2]] || m[1] !== 'color')) return null;
      if (!/the chosen (?:color|type)|that (?:color|type)/.test(m[3])) return null;
      t = m[3].replace(/\bof that (color|type)\b/g, 'of the chosen $1').replace(/protection from that color/g, 'protection from the chosen color');
    } else if ((s.match(/ of your choice\b/g) ?? []).length === 1 && / becomes the color of your choice\b/.test(s)) { what = { c: 'color' }; t = s.replace('the color of your choice', 'the chosen color'); } else if ((s.match(/ of your choice\b/g) ?? []).length === 1 && /protection from the color of your choice/.test(s)) { what = { c: 'color' }; t = s.replace('the color of your choice', 'the chosen color'); } else if (/ of the creature type of your choice\b/.test(s) && (s.match(/of your choice/g) ?? []).length === 1) { what = { c: 'type' }; t = s.replace('of the creature type of your choice', 'of the chosen type'); } else if ((m = s.match(/^add (one|two|three|four|five) mana of any (?:one )?color$/)) && (env.trigger || !env.permanent) && (m[1] === 'one' || / one color$/.test(s))) return [{ kind: 'nameChoice', what: { c: 'color' }, effects: [{ kind: 'addMana', mana: Array(num(m[1])).fill('$color') }] }];
    if (!t) return null;
    const effs = c.effects(t, env);
    if (!effs || !/\$(?:color|type)/.test(JSON.stringify([effs, env.targets]))) return null;
    if (/\$/.test(JSON.stringify(env.targets))) return null;
    return [{ kind: 'nameChoice', what, effects: effs }];
  }

  /** "Until end of turn, target creature loses all abilities and has base power and toughness 1/1", or gains a quoted ability. */
  function temporary(text, env) {
    const { s, said } = mask(text);
    const t = s.replace(/^until end of turn, /, '').replace(/ until end of turn$/, '');
    if (t === s || /until end of turn|this turn/.test(t)) return null;
    for (const v of t.matchAll(/ (?=(?:gets?|gains?|has|have|loses?|becomes?) )/g)) {
      const who = t.slice(0, v.index);
      const does = t.slice(v.index + 1).replace(/\b(gains?) /g, 'has ').replace(/\bbecomes? /g, 'is ');
      const list = verbs(does, said, { to: 'other', grantCreature: who === '~' ? env.creature : true, attaches: false });
      if (!list || list.some((x) => x.per || x.notTypes || x.types || (x.subs && x.subs.some((y) => LANDS.includes(y))) || /"n":"x"|\$(?:type|land)/.test(JSON.stringify(x)))) continue;
      if (env.multi && /"chosen/.test(JSON.stringify(list))) return null;
      const target = who === 'it' || who === 'that creature' ? (env.itKind === 'perm' ? env.it : null) : c.obj(who, env);
      if (!target) return null;
      // Abilities are lost before others are gained.
      return [...list].sort((a, b) => Number(a.kind === 'bonus') - Number(b.kind === 'bonus')).map(({ kind, ...x }) => (kind === 'change' ? { kind, target, change: x } : { ...x, kind: 'pump', target }));
    }
    return null;
  }

  /** A sentence that only changes how the effect before it works; true when it was understood. */
  function follows(line, prev, out, env) {
    if (!prev || !/ would die this turn, exile it instead$/.test(line)) return false;
    if (/^if a creature dealt damage this way would /.test(line) && prev.kind === 'damage') { prev.exile = true; return true; }
    if (/^if (?:it|that creature|that permanent) would /.test(line) && !env.many && ['damage', 'pump', 'addCounters'].includes(prev.kind) && /^chosen\d$/.test(prev.target) && prev.target === env.it) {
      out.push({ kind: 'pump', target: prev.target, power: 0, toughness: 0, keywords: ['exileIfDies'] });
      return true;
    }
    return false;
  }

  /** Mana abilities that use a choice. */
  function mana(text) {
    let m;
    if (/^add one mana of the chosen color$/.test(text)) return { colors: ['$color'] };
    if ((m = text.match(/^add \{([wubrgc])\} or one mana of the chosen color$/))) return { colors: [m[1].toUpperCase(), '$color'] };
    return null;
  }

  /** Every "$..." in a definition needs the choice that fills it in. */
  function sound(def) {
    const { choose, ...rest } = def;
    const text = JSON.stringify(rest).replace(/\{"kind":"nameChoice".*/, '');
    const has = (x) => choose?.some((k) => k.c === x);
    return (!text.includes('$color') || has('color')) && (!text.includes('$type') || has('type')) && (!text.includes('$land') || has('land'));
  }

  return { quotes, noun, keyword, amount, each, condition, line, choice, temporary, follows, mana, sound, fixFrom, verbs, subject, sentences, becoming, being, victims, keywordAbility: (p) => keyword(p) ?? (/^~ can't /.test(p) ? null : null) };
}
