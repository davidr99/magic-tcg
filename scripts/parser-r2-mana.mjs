// Card text about mana and costs: what mana may be spent on and what happens then, unusual mana symbols, mana that
// depends on the board, extra mana, and cost changes. Used by card-parser.mjs after the older rules have had their try.

import { makeR2Costs } from './parser-r2-mana-costs.mjs';
import { makeR2Words } from './parser-r2-mana-words.mjs';
import { makeR2Rules } from './parser-r2-mana-rules.mjs';
import { makeR2Spent } from './parser-r2-mana-spent.mjs';
import { makeR2More } from './parser-r2-mana-more.mjs';
import { makeR2Gear } from './parser-r2-mana-gear.mjs';
import { makeR2Last } from './parser-r2-mana-last.mjs';
import { makeR2Wear } from './parser-r2-mana-wear.mjs';
import { makeR2OddMana } from './parser-r2-mana-oddmana.mjs';
import { makeR2Steal } from './parser-r2-mana-steal.mjs';

const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const FIVE = ['W', 'U', 'B', 'R', 'G'];
const query = (o) => `q:${JSON.stringify(o)}`;
const syms = (t) => [...t.toUpperCase().matchAll(/\{([^}]+)\}/g)].map((x) => x[1]);

// Symbols the older rules can't read are written as numbers they can, and put back afterwards.
const ODD = ['s', ...['w', 'u', 'b', 'r', 'g'].flatMap((c) => [`2/${c}`, `c/${c}`, `${c}/p`]), 'c/p', ...['w', 'u', 'b', 'r', 'g'].flatMap((a) => ['w', 'u', 'b', 'r', 'g'].filter((b) => b !== a).map((b) => `${a}/${b}/p`))];
const HYBRID = [...['w', 'u', 'b', 'r', 'g'].flatMap((a) => ['w', 'u', 'b', 'r', 'g'].filter((b) => b !== a).map((b) => `${a}/${b}`)), 'c'];
const CODE = new Map([...ODD, ...HYBRID].map((s, i) => [s, 9001 + i]));
const BACK = new Map([...CODE].map(([s, n]) => [String(n), s.toUpperCase()]));
const mask = (t, list) => t.replace(/\{([^}]+)\}/g, (x, s) => (list.includes(s.toLowerCase()) ? `{${CODE.get(s.toLowerCase())}}` : x));
const unmask = (t) => t.replace(/\{(9\d\d\d)\}/g, (x, n) => (BACK.has(n) ? `{${BACK.get(n)}}` : x));

/** Would the older rules understand this mana cost? */
export const COST = /^(?:\{(?:[WUBRGCXS]|\d+|[WUBRG]\/[WUBRG]|[2C]\/[WUBRG]|[WUBRGC](?:\/[WUBRG])?\/P)\})+$/;

/** `t` are the general parser's own functions. */
export function makeR2Mana(t) {
  const { noun, num, N, amount, each, condition, effects, trigger, singular, A } = t;

  // -------------------------------------------------------------------------
  // What mana may be spent on
  // -------------------------------------------------------------------------
  const plural = (s) => s.replace(/^(?:an?|your|the) /, '');
  /** "creature or artifact spell(s)" as queries, one for each kind when they can't be told in one. */
  function spells(text) {
    let s = plural(text.trim()).replace(/\bspells?$/, '').trim();
    const one = (w) => { if (w === '') return {}; const q = noun(`${w} spells`, { zone: 'stack' }); if (!q) return null; delete q.z; return q; };
    s = s.replace(/ and\/or /g, ' or ');
    const whole = one(s) ?? one(s.replace(/,? and /g, (x) => (x.startsWith(',') ? ', or ' : ' or ')));
    if (whole) return [whole];
    const parts = s.split(/,? (?:or|and) |, /).map((x) => plural(x.replace(/ spells?$/, '')));
    const all = parts.map(one);
    return all.length > 1 && all.every(Boolean) ? all : null;
  }
  /** One thing a spell can be, with where it comes from: "creature spells of the chosen type", "a spell from exile". */
  function castPurpose(text) {
    let s = text.trim();
    const o = {};
    let m;
    const cut = (re, fn) => { m = s.match(re); if (m) { s = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim(); fn(m); } };
    if (/^your commander$/.test(s)) return [{ special: [] }];
    if (/^your second spell in a turn$/.test(s)) return [{ spell: 'q:{}', way: 'second' }];
    if (/^spells with flashback from a graveyard$/.test(s)) return [{ spell: 'q:{}', way: 'flashback' }];
    cut(/ from (?:your|a) graveyard$/, () => { o.way = 'graveyard'; });
    cut(/ from exile$/, () => { o.way = 'exile'; });
    cut(/ from your hand$/, () => { o.way = 'hand'; });
    cut(/ from anywhere other than your hand$/, () => { o.way = 'notHand'; });
    cut(/ you don't own$/, () => { o.way = 'notOwned'; });
    cut(/ with no abilities$/, () => { o.plain = true; });
    cut(/ with \{x\} in (?:its|their) mana costs?$/, () => { o.x = true; });
    cut(/ without \{x\} in (?:its|their) mana costs?$/, () => { o.noX = true; });
    cut(/^(an? )?kicked (?=spells?$)/, (x) => { o.way = 'kicked'; s = (x[1] ?? '') + s; });
    cut(/^(an? )?face-down (?=(?:creature )?spells?$)/, (x) => { o.way = 'faceDown'; s = (x[1] ?? '') + s; });
    let type;
    cut(/ of the chosen type$/, () => { type = true; });
    let qs;
    if (/ of the chosen color$/.test(s)) return null;
    if ((m = s.match(/^(an? )?spells? that's one or more colors$/))) qs = [{ c: FIVE }]; else {
      if (!/spells?$/.test(s) && !/spells? with /.test(s)) return null;
      const w = s.match(/^(.*?\bspells?)( with .+)?$/);
      if (!w) return null;
      if (w[2]) { const q = noun(`${plural(w[1]).replace(/spells?$/, 'spells')}${w[2]}`.replace(/spells( with .+)$/, 'cards$1').replace(/cards( with .+)$/, 'creatures$1'), {}); void q; }
      qs = w[2] ? mvSpells(w[1], w[2]) : spells(w[1]);
    }
    if (!qs) return null;
    return qs.map((q) => ({ spell: query({ ...q, ...(type ? { st: ['$type'] } : {}) }), ...o }));
  }
  const mvSpells = (what, limit) => {
    const m = limit.match(/^ with mana value (\d+)( or (?:greater|less))?$/);
    const qs = m && spells(what);
    return qs && qs.map((q) => ({ ...q, ...(!m[2] ? { mvmin: Number(m[1]), mvmax: Number(m[1]) } : { [m[2].endsWith('less') ? 'mvmax' : 'mvmin']: Number(m[1]) }) }));
  };
  /** "an ability of an artifact source", "abilities". */
  function abilityPurpose(text) {
    let m;
    if (/^(?:abilities|an ability)$/.test(text)) return [{ ability: 'q:{}' }];
    if (/^equip abilities$/.test(text)) return [{ ability: 'q:{}', named: 'equip' }];
    if (!(m = text.match(/^(?:abilities|an ability) of (?:an? )?(.+?)( of the chosen type)?$/))) return null;
    const s = m[1].replace(/ sources?\b/g, '').replace(/,? or (?:an? )?/g, (x) => (x.startsWith(',') ? ', or ' : ' or '));
    const q = kind(s);
    return q ? [{ ability: query({ ...q, ...(m[2] ? { st: ['$type'] } : {}) }) }] : null;
  }
  /** A kind of permanent or card, told in the singular or the plural. */
  function kind(s) {
    const q = noun(s) ?? noun(`${s}s`) ?? (/^[a-z', ]+$/.test(s) ? noun(s.replace(/ and /g, ' or ')) : null);
    if (q) return q;
    const w = s.match(/^(colorless|legendary|artifact|multicolored) (.+)$/);
    const more = w && kind(w[2]);
    return more && w[1] === 'colorless' ? { ...more, cl: true } : null;
  }
  /** What follows "spend this mana only": a list of purposes, or null. */
  function purposes(text) {
    const s = text.trim().replace(/\.$/, '');
    const out = [];
    if (/^on costs that (?:contain|include) \{x\}$/.test(s)) return [{ symbol: '{X}' }];
    // Every part starts with what is done; one without says what else may be cast.
    const parts = s.replace(/^to /, '').split(/,? (?:and\/or|and|or) (?:to )?(?=(?:cast|activate|turn|pay|foretell|unlock|gain)\b)|, (?:to )?(?=(?:cast|activate|turn|pay|foretell|unlock|gain)\b)/);
    for (const p of parts) {
      let m;
      if ((m = p.match(/^activate (.+)$/))) { const a = abilityPurpose(m[1]); if (!a) { const w = m[1].match(/^an ability or cast (.+)$/); if (!w) return null; } else { out.push(...a); continue; } }
      if ((m = p.match(/^cast (.+)$/))) {
        const c = castPurpose(m[1]) ?? castList(m[1]);
        if (!c) return null;
        out.push(...c);
      } else if (/^(?:turn (?:a permanent|permanents|creatures|a manifested creature) face up|pay a mana cost to turn a manifested creature face up|pay a morph cost)$/.test(p)) out.push({ special: ['faceUp'] });
      else if (/^foretell a card from your hand$/.test(p)) out.push({ special: ['foretell'] });
      else if (/^unlock (?:a door|doors)$/.test(p)) out.push({ special: ['unlock'] });
      else if (/^gain a class level$/.test(p)) out.push({ special: ['level'] });
      else if (/^pay cumulative upkeep costs$/.test(p)) out.push({ special: ['cumulative'] });
      else if (/^pay a disturb cost$/.test(p)) out.push({ spell: 'q:{}', way: 'graveyard', named: 'disturb' });
      else if (/^pay a cost that contains \{c\}$/.test(p)) out.push({ symbol: '{C}' });
      else return null;
    }
    return out.length ? out : null;
  }
  /** "an elemental spell or a chandra planeswalker spell". */
  function castList(text) {
    const parts = text.split(/,? (?:and|or) (?=(?:an? )?[^,]*\bspells?\b)/);
    if (parts.length < 2) return null;
    const all = parts.map((x) => castPurpose(/\bspells?\b/.test(x) ? x : `${x} spells`));
    return all.every(Boolean) ? all.flat() : null;
  }
  const HIS = '(?:this|that) mana';
  /** A sentence that limits the mana just made. */
  function limit(s) {
    let m;
    if ((m = s.match(/^spend this mana only (.+)$/))) {
      const sure = m[1].match(/^(.+), and that spell can't be countered$/);
      const list = purposes(sure ? sure[1] : m[1]);
      return list && { only: { for: list }, ...(sure ? { rider: { uncounterable: true } } : {}) };
    }
    if ((m = s.match(new RegExp(`^${HIS} can't be spent to cast (.+)$`)))) { const list = castPurpose(m[1]); return list && { only: { not: list } }; }
    return null;
  }
  /** "When you spend this mana to cast a spell, ...". */
  function rider(s, base) {
    let m;
    const head = `(?:when(?:ever)? (?:you spend ${HIS}|${HIS} is spent)|if (?:you spend ${HIS}|${HIS} is spent|any of ${HIS} is spent))`;
    if (!(m = s.match(new RegExp(`^${head} (?:to cast|on) (.+?), (.+)$`)))) return null;
    // The spell itself may be named with commas in it.
    const list = castPurpose(m[1]) ?? castList(m[1]);
    if (!list) return null;
    if (list.some((p) => p.special?.length === 0)) return { rider: { for: list } };
    const o = { for: list };
    const what = m[2];
    let k;
    if (/^that spell can't be countered$/.test(what)) return { rider: { ...o, uncounterable: true } };
    if ((k = what.match(new RegExp(`^(?:that creature|it) enters with an additional \\+1/\\+1 counter on it(?: and gains (.+?) until your next turn)?$`)))) {
      const kws = k[1] ? t.keywordList(k[1]) : null;
      if (k[1] && !kws) return null;
      return { rider: { ...o, enters: { plus1: 1, ...(kws ? { keywords: kws, until: 'yourNextTurn' } : {}) } } };
    }
    if ((k = what.match(/^it gains (haste|riot)( until end of turn)?$/)) && k[1] === 'haste') return { rider: { ...o, enters: { keywords: ['haste'], ...(k[2] ? { until: 'endOfTurn' } : {}) } } };
    const trig = trigger(`whenever you cast ${m[1].replace(/^(.*)$/, '$1')}, ${what}`, [], base);
    if (trig?.length !== 1 || trig[0].if || trig[0].modes || trig[0].once || trig[0].upTo) return null;
    return { rider: { ...o, text: trig[0].text, ...(trig[0].targets ? { targets: trig[0].targets } : {}), effects: trig[0].effects } };
  }

  // -------------------------------------------------------------------------
  // How much mana, and of which colours
  // -------------------------------------------------------------------------
  /** Everything after "add": the ways to add mana, or null. */
  function sets(text, env) {
    let s = text.trim();
    let m;
    let per;
    if ((m = s.match(/^(.+?), where x is (.+)$/))) {
      per = amount(m[2], env);
      if (!per || per.n === 'x' || !/\bx\b/.test(m[1])) return null;
      s = m[1];
    } else if (/\bx\b/.test(s)) { if (!env.hasX) return null; per = { n: 'x' }; } else if ((m = s.match(/^(.+?) for each (.+)$/))) {
      per = each(m[2], env);
      if (!per) return null;
      s = m[1];
    } else if ((m = s.match(/^an amount of (\{[wubrgc]\}) equal to (.+)$/))) { per = amount(m[2], env); if (!per) return null; s = m[1]; }
    // "{R} or {G} for each ..." is chosen anew for each one.
    const mixed = per && /^.+ for each /.test(text.trim()) && !/, where x is /.test(text) ? { each: true } : {};
    const p = per ? { per, ...mixed } : {};
    const n = (w) => (w === 'x' || w === 'one' ? 1 : num(w));
    const many = (w) => (n(w) > 1 ? { count: n(w) } : {});
    const W = '(one|two|three|four|five|six|seven|x)';
    if ((m = s.match(new RegExp(`^${W} mana of any (?:one )?color$`)))) return [{ colors: ['any'], ...many(m[1]), ...p }];
    if ((m = s.match(new RegExp(`^${W} mana in any combination of (colors|.+)$`)))) {
      const cs = m[2] === 'colors' ? ['any'] : /^\{[wubrgc]\}(?:,? (?:and\/or )?\{[wubrgc]\})+$/.test(m[2].replace(/,(?= )/g, '')) ? syms(m[2]) : null;
      return cs && [{ colors: cs, ...many(m[1]), each: true, ...p }];
    }
    if (/^two mana of different colors$/.test(s)) return FIVE.flatMap((a, i) => FIVE.slice(i + 1).map((b) => ({ colors: [a, b], units: [a, b] })));
    if ((m = s.match(new RegExp(`^${W} (\\{[wubrgc]\\})$`)))) return [m[1] === 'x' ? { colors: syms(m[2]), ...p } : { colors: syms(m[2]), units: Array(n(m[1])).fill(syms(m[2])[0]) }];
    if ((m = s.match(/^x (\{[wubrgc]\}) or x (\{[wubrgc]\})$/))) return [{ colors: [...syms(m[1]), ...syms(m[2])], ...p }];
    if ((m = s.match(new RegExp(`^${W} mana of the chosen color$`)))) return [{ colors: ['$color'], ...many(m[1]), ...p }];
    const bundles = s.split(/, or | or |, /);
    if (bundles.every((b) => /^(?:\{[wubrgc]\})+$/.test(b))) {
      const list = bundles.map(syms);
      if (list.every((u) => u.length === 1)) return [{ colors: list.flat(), ...p }];
      return list.map((u) => (u.length === 1 ? { colors: u, ...p } : { colors: [...new Set(u)], units: u, ...p }));
    }
    if ((m = s.match(/^one mana of any (type|color) that (an?|the) (.+?) could produce$/))) {
      const from = lands(m[3]);
      return from && [{ colors: [], from: { ...from, ...(m[1] === 'color' ? { colorsOnly: true } : {}) }, ...p }];
    }
    if ((m = s.match(/^one mana of any color among (.+?) you control$/))) {
      const q = noun(m[1].replace(/ and /g, ' or '));
      return q && [{ colors: [], from: { who: 'you', q: query(q), ofColors: true, colorsOnly: true } }];
    }
    if ((m = s.match(/^one mana of any color among (.+?) in your graveyard$/))) { const q = noun(m[1], { zone: 'card' }); return q && [{ colors: [], from: { who: 'you', q: query(q), zone: 'graveyard' } }]; }
    if (/^one mana of any of the exiled cards?(?:'s|') colors$/.test(s)) return [{ colors: [], from: { who: 'you', zone: 'linked' } }];
    if ((m = s.match(/^one mana of any of ~'s colors$/)) && env.selfColors) return env.selfColors.length ? [{ colors: env.selfColors }] : null;
    // A two-player deck has no commander, so its colour identity gives nothing.
    if (/^(?:one|two) mana of any (?:one )?color in your commander's color identity$/.test(s)) return [];
    return null;
  }
  function lands(s) {
    let m;
    if ((m = s.match(/^(.+?) an opponent controls$/))) { const q = noun(plural(m[1])) ?? noun(`${plural(m[1])}s`); return q && { who: 'opp', q: query(q) }; }
    if ((m = s.match(/^(.+?) you control$/))) { const q = noun(plural(m[1])) ?? noun(`${plural(m[1])}s`); return q && { who: 'you', q: query(q) }; }
    if (/^(?:enchanted|equipped) land$/.test(s)) return { who: 'any', attached: true };
    return null;
  }

  const not = (c) => ({ k: 'not', c });
  /** Text of a mana ability that is about nothing but the mana: its productions and leftover sentences. */
  function production(body, env, base) {
    const odd = extra.production(body, env, sets);
    if (odd) return { made: odd, rest: [] };
    const list = body.split(/\. /);
    const first = list.shift();
    let m;
    if (!(m = first.match(/^add (.+)$/))) return null;
    let made = sets(m[1], env);
    if (!made) return null;
    // Without a commander nothing is added, so what that mana would do never happens.
    if (!made.length) return { made, rest: list.filter((s) => !/^when that mana is spent to cast .* your commander, /.test(s) && !/^if you spend this mana to cast your commander, /.test(s) && !/^if .*, add .* in your commander's color identity instead$/.test(s)) };
    const rest = [];
    for (const s of list) {
      let k;
      const lim = limit(s);
      if (lim) { made = made.map((x) => ({ ...x, ...lim })); continue; }
      const rid = rider(s, base);
      if (rid) { if (made.some((x) => x.rider)) return null; made = made.map((x) => ({ ...x, ...rid })); continue; }
      if (/^activate only as an instant$/.test(s)) continue;
      if ((k = s.match(/^if (.+), add (.+) instead$/)) || (k = s.match(/^if (.+), instead add (.+)$/))) {
        if (rest.length) return null;
        const c = condition(k[1], env);
        const more = c && !/kicked/.test(JSON.stringify(c)) && (/^three mana of that type$/.test(k[2]) && made.length === 1 ? [{ ...made[0], count: 3 }] : sets(k[2], env));
        if (!more) return null;
        made = [...made.map((x) => ({ ...x, if: x.if ? { k: 'and', all: [x.if, not(c)] } : not(c) })), ...more.map((x) => ({ ...x, if: c }))];
        continue;
      }
      if (/^until end of turn, you don't lose this mana as steps and phases end$/.test(s)) { made = made.map((x) => ({ ...x, keep: true })); continue; }
      rest.push(s);
    }
    return { made, rest };
  }

  const join = (list) => { const [a, ...more] = list; return more.length ? { ...a, more } : a; };
  /** An activated ability that adds mana. `c`: its cost and zone; `flags`: limits already read. */
  function mana(body, c, flags, base, commander = true) {
    const list = /^(?:add |choose a color\. add |for each color among )/.test(body) ? made(body, c, flags, base, commander) : null;
    return list ?? byHand(body, c, flags, base);
  }
  /** Abilities that do more than add mana. Those with a target use the stack; the others are still mana abilities. */
  function byHand(body, c, flags, base) {
    if (c.zone || (c.cost.tap && c.zone)) return null;
    const env = { ...envOf(c, base) };
    const target = /\btarget\b/.test(body);
    if (!target && (flags.sorcery || flags.any)) return null;
    const e = effects(body.replace(/\. activate only as an instant$/, ''), env);
    if (!e || env.upTo || !!env.targets.length !== target) return null;
    const all = JSON.stringify(e);
    if (!/"kind":"(?:addMana|manaChoice|doubleMana)"/.test(all) || (!target && /"kind":"reflex"/.test(all))) return null;
    if (env.hasX && !all.includes('{"n":"x"}')) return null;
    return { abilities: [{ name: t.pretty(body, base), cost: c.cost, ...(target ? { targets: env.targets } : { makesMana: true }), effects: e, ...flags }] };
  }
  const envOf = (c, base) => ({ targets: [], permanent: true, manual: true, trigger: false, cardName: base.cardName, it: 'self', itKind: 'perm', selfGone: !!(c.cost.sacrifice || c.cost.exileHere), hasX: /X/.test(c.cost.mana ?? '') || !!c.cost.counterX || (c.cost.take ?? []).some((x) => x.x), paidOne: c.cost.sac?.count === 1 ? 'sac' : undefined, paidExile: c.cost.bounce?.exile && c.cost.bounce.count === 1 ? true : undefined, selfColors: base.colors, quotes: base.quotes });
  function made(body, c, flags, base, commander) {
    const env = envOf(c, base);
    const p = production(body, env, base);
    if (!p || env.targets.length) return null;
    const { made, rest } = p;
    const keys = Object.keys(c.cost).sort().join();
    if (!made.length) {
      if (!commander) return null;
      const more = rest.length ? effects(rest.join('. '), env) : [];
      return more && !env.targets.length ? { abilities: [{ name: 'Add mana for your commander (none)', cost: c.cost, effects: [{ kind: 'addMana', mana: [] }, ...more], ...flags, ...(c.zone ? { zone: c.zone } : {}) }] } : null;
    }
    const cond = flags.if;
    const only = Object.keys(flags).every((k) => k === 'if');
    const limited = flags.once || flags.times || flags.onceEver;
    if (limited && made.length > 1) return null;
    // Used by paying costs automatically.
    if (!rest.length && only && !c.zone && !made.some((x) => x.keep) && keys === 'tap') return { mana: join(made.map((x) => (cond ? { ...x, if: x.if ? { k: 'and', all: [cond, x.if] } : cond } : x))) };
    const more = rest.length ? effects(rest.join('. '), env) : [];
    if (!more || env.targets.length || env.upTo) return null;
    if (c.cost.tap && c.zone) return null;
    const out = [];
    const cap = (s) => s[0].toUpperCase() + s.slice(1);
    for (const x of made) {
      const { keep, if: iff, ...m } = x;
      const own = { ...flags };
      if (iff) own.if = cond ? { k: 'and', all: [cond, iff] } : iff;
      const add = (list) => ({ kind: 'addMana', mana: list, ...(m.per ? { per: m.per } : {}), ...(m.only ? { only: m.only } : {}), ...(m.rider ? { rider: m.rider } : {}), ...(keep ? { keep: true } : {}) });
      const put = (name, e) => out.push({ name, cost: c.cost, effects: [e, ...more], ...own, ...(c.zone ? { zone: c.zone } : {}) });
      const cs = m.colors[0] === 'any' ? FIVE : m.colors;
      if (m.units) put(`Add ${m.units.map((u) => `{${u}}`).join('')}`, add(m.units));
      else if (m.from || (limited && (m.colors.length > 1 || m.colors[0] === 'any')) || (m.each && (m.per || (m.count ?? 1) > 1))) put(cap(t.pretty(body.split('. ')[0], base)), { kind: 'manaChoice', m, ...(keep ? { keep: true } : {}) });
      else for (const u of cs) put(`Add ${m.per ? 'X ' : ''}${`{${u}}`.repeat(m.count ?? 1)}`, add(Array(m.count ?? 1).fill(u)));
    }
    return { abilities: out };
  }

  /** "Add ..." as something a spell or trigger does. */
  function addClause(text, env) {
    const m = text.trim().match(/^add (.+)$/);
    if (/^add that much /.test(text.trim())) return null;
    if (!m || (env.permanent && !env.trigger && !env.manual)) return null;
    const list = sets(m[1], env);
    if (!list) return null;
    if (!list.length) return [{ kind: 'addMana', mana: [] }];
    if (list.length > 1) return list.every((x) => x.units) ? [{ kind: 'choose', prompt: 'Add which mana?', options: list.map((x) => ({ text: x.units.map((u) => `{${u}}`).join(''), effects: [{ kind: 'addMana', mana: x.units }] })) }] : null;
    const x = list[0];
    if (x.units || (x.colors.length === 1 && x.colors[0] !== 'any')) return [{ kind: 'addMana', mana: x.units ?? Array(x.count ?? 1).fill(x.colors[0]), ...(x.per ? { per: x.per } : {}) }];
    return [{ kind: 'manaChoice', m: x }];
  }
  /** A sentence about the mana just added. */
  function follow(line, prev, env, base) {
    if (prev?.kind !== 'addMana' && prev?.kind !== 'manaChoice') return false;
    const put = (o) => { if (prev.kind === 'addMana') Object.assign(prev, o); else Object.assign(prev.m, o); return true; };
    if (/^until end of turn, you don't lose this mana as steps and phases end$/.test(line)) { prev.keep = true; return true; }
    const l = limit(line);
    if (l) return put(l);
    const r = rider(line, base);
    return r ? put(r) : false;
  }

  /** The rest of a card may have several mana abilities. False: the older rules join them. */
  const plain = (m) => Object.keys(m).every((k) => k === 'colors');
  function joinInto(def, m) {
    if (plain(m) && (!def.mana || plain(def.mana))) return false;
    if (!def.mana) { def.mana = m; return true; }
    if (!!def.mana.sacrifice === !!m.sacrifice) {
      const { more, ...rest } = m;
      def.mana = { ...def.mana, more: [...(def.mana.more ?? []), rest, ...(more ?? [])] };
      return true;
    }
    const lose = m.sacrifice ? m : def.mana;
    if (lose === def.mana) def.mana = m;
    if (Object.keys(lose).some((k) => k !== 'colors' && k !== 'sacrifice' && k !== 'count')) return null;
    for (const c of lose.colors[0] === 'any' ? FIVE : lose.colors) (def.activated ??= []).push({ name: `Add ${`{${c}}`.repeat(lose.count ?? 1)}`, cost: { tap: true, sacrifice: true }, effects: [{ kind: 'addMana', mana: Array(lose.count ?? 1).fill(c) }] });
    return true;
  }

  // -------------------------------------------------------------------------
  // Unusual mana symbols
  // -------------------------------------------------------------------------
  const PHY = /\{([WUBRGC](?:\/[WUBRG])?)\/P\}/;
  /** The costs left after paying life for some Phyrexian symbols, with the life paid. */
  function lifeCosts(cost) {
    const out = new Map();
    const rec = (c, life) => {
      const list = [...c.matchAll(new RegExp(PHY, 'g'))];
      for (const m of list) { const rest = c.slice(0, m.index) + c.slice(m.index + m[0].length); if (!out.has(rest)) { out.set(rest, life + 2); rec(rest, life + 2); } }
    };
    rec(cost, 0);
    return [...out].map(([c, life]) => ({ cost: c, life }));
  }
  /** Phyrexian mana in a finished definition: other ways to cast or activate. False when something has no place for it. */
  function symbols(def, text) {
    if (def.manaCost && PHY.test(def.manaCost)) {
      if (def.cast?.alt || def.cast?.ways?.some((w) => w.cost === undefined)) return false;
      const ways = lifeCosts(def.manaCost).map(({ cost, life }) => ({ name: `Pay ${life} life`, cost, pay: { life } }));
      if (new Set(ways.map((w) => w.name)).size !== ways.length) return false;
      ((def.cast ??= {}).ways ??= []).push(...ways);
      if (/\bcompleated\b/i.test(text)) def.compleated = true;
    }
    const abilities = (x) => {
      if (!x || typeof x !== 'object') return true;
      if (Array.isArray(x.activated)) {
        const out = [];
        for (const a of x.activated) {
          out.push(a);
          if (!PHY.test(a.cost.mana ?? '')) continue;
          if (a.once || a.times || a.onceEver || a.cost.loyalty !== undefined) return false;
          for (const { cost, life } of lifeCosts(a.cost.mana)) out.push({ ...a, name: `${a.name} (pay ${life} life)`, cost: (({ mana: _m, ...o }) => ({ ...(cost ? { mana: cost } : {}), ...o, life: (a.cost.life ?? 0) + life }))(a.cost) });
        }
        x.activated = out;
      }
      return Object.values(x).every((v) => abilities(v));
    };
    return abilities(def);
  }

  const KEYCOST = /((?:^|\n|, )(?:equip|cycling|kicker|flashback|multikicker|ward|echo|cumulative upkeep|bestow|evoke|dash|spectacle|blitz|buyback|crew|unearth|morph|megamorph|disguise|madness|suspend \d+—|foretell|plot|overload|entwine|escalate|replicate|ninjutsu|outlast|scavenge|embalm|eternalize|encore|adapt|reconfigure|prowl|surge|emerge|mutate|escape—|disturb|prototype|squad|offspring|warp|harmonize|mobilize|impending \d+—|level up|transmute|forecast|recover|reinforce \d+—|fortify|miracle|awaken \d+—|channel|craft|freerunning|sneak|mayhem|web-slinging|[a-z]+cycling|basic landcycling)[ —]?)((?:\{[^}]+\})+)/gi;

  /** "Prowess, prowess": the keyword is known only once, so the others are written out. */
  function sameTwice(def, text) {
    const times = (text.match(/^(?=.*\bprowess, prowess\b)[a-z, ]+$/im)?.[0].match(/\bprowess\b/gi) ?? []).length;
    for (let i = 1; i < times; i++) (def.triggers ??= []).push({ on: 'cast', player: 'you', who: 'q:{"nt":["creature"]}', text: 'Prowess', effects: [{ kind: 'pump', target: 'self', power: 1, toughness: 1 }] });
    return def;
  }

  /** What makes "non-Equipment artifacts" Equipment gives them the rest in the same breath: afterwards they would no longer match. */
  function oneChange(def) {
    const out = [];
    for (const s of def.static ?? []) {
      const was = out.at(-1);
      const q = s.kind === 'change' && typeof s.to === 'string' && s.to.startsWith('q:') ? JSON.parse(s.to.slice(2)) : null;
      if (q && was?.kind === 'change' && was.to === s.to && JSON.stringify(was.if) === JSON.stringify(s.if) && was.addSubs?.some((x) => q.nst?.includes(x)) && !Object.keys(s).some((k) => was[k] !== undefined && !['kind', 'to', 'if', 'text'].includes(k))) {
        const text = [was.text, s.text].filter(Boolean).join('\n');
        Object.assign(was, s, text ? { text } : {});
      } else out.push(s);
    }
    if (def.static) def.static = out;
    return def;
  }

  /** Try again what the older rules could not read, with odd symbols and wordings put in terms they know. */
  function wrap(plainConvert, parser) {
    const convert = rules.speeding(plainConvert, joinInto);
    const again = (card, meta, text) => {
      const def = convert(card, meta, text);
      if (parser.rejected) parser.rejected = unmask(parser.rejected);
      if (!def) return null;
      let json = JSON.stringify({ ...def, oracleText: undefined });
      json = unmask(json);
      if (/[:,[]"?9\d\d\d\b/.test(json) && !/9\d\d\d/.test(text.replace(/\{9\d\d\d\}/g, ''))) { parser.rejected = '(mana symbol in an unknown place)'; return null; }
      const out = JSON.parse(json);
      out.oracleText = def.oracleText;
      return out;
    };
    return (card, meta, text) => {
      const odd = mask(spent.clear(text), ODD);
      const tries = odd === text ? [text] : [odd];
      const masked = odd.replace(KEYCOST, (x, k, cost) => k + mask(cost, HYBRID));
      if (masked !== odd) tries.push(masked);
      for (const t1 of [...tries]) { const w = rules.reword(t1, card, meta); if (w !== t1) tries.push(w); }
      for (const t1 of [...tries]) { const w = extra.reword(gear.reword(oddMana.reword(wear.reword(t1)))); if (w !== t1) tries.push(w); }
      let first;
      for (const t1 of tries) {
        const def = t1 === text ? convert(card, meta, text) : again(card, meta, t1);
        if (def) { if (!symbols(def, text)) { parser.rejected = '(Phyrexian mana)'; return null; } return spent.finish(rules.finish(oneChange(sameTwice(def, text)))); }
        first ??= parser.rejected;
      }
      parser.rejected = tries.length > 1 && tries.at(-1) !== odd ? parser.rejected : first;
      return null;
    };
  }
  const costs = makeR2Costs(t, { sets, purposes });
  const rules = makeR2Rules({ ...t, abilityPrice: costs.abilityPrice });
  const words = makeR2Words(t);
  const spent = makeR2Spent(t);
  const extra = makeR2More({ ...t, rules });
  const gear = makeR2Gear({ ...t, rules });
  const steal = makeR2Steal(t);
  const oddMana = makeR2OddMana({ ...t, rules }, { limit, sets });
  const wear = makeR2Wear(t);
  const last = makeR2Last({ ...t, rules });
  /** Lines the older rules could not read. */
  function line(text, bullets, def, base) {
    if (bullets.length || base.spell) return false;
    const st = costs.statics(text);
    if (st) { if (st.length) (def.static ??= []).push(...st); return true; }
    const more = wear.statics(text, base) ?? last.statics(text, base);
    if (more) { (def.static ??= []).push(...more); return true; }
    const own = wear.ability(text) ?? last.ability(text);
    if (own) { (def.activated ??= []).push(...own); return true; }
    return false;
  }
  return { union: gear.union, verbs: gear.verbs, obj: gear.obj, mana, words: { each: (x, env) => spent.each(x, env) ?? words.each(x, env) ?? oddMana.each(x, env), condition: (x, env) => spent.condition(x, env) ?? words.condition(x, env) ?? rules.condition(x, env) ?? extra.condition(x, env) ?? gear.condition(x, env) ?? oddMana.condition(x, env) ?? wear.condition(x, env) ?? last.condition(x, env), amount: (x, env) => spent.amount(x, env) ?? words.amount(x, env) ?? rules.amount(x, env) ?? extra.amount(x, env) ?? gear.amount(x, env) ?? oddMana.amount(x, env) }, line, castLine: (l, def, base) => spent.line(l, def, base) || costs.own(l, def, base) || rules.line(l, def, base) || extra.line(l, def, base), cost: (p, c) => extra.cost(p, c) || oddMana.cost(p, c), keyword: rules.keyword, noun: rules.noun, event: (x) => rules.event(x) ?? gear.event(x) ?? wear.event(x) ?? last.event(x), effects: (x, env) => spent.effects(x, env) ?? rules.effects(x, env) ?? extra.effects(x, env) ?? steal.effects(x, env) ?? oddMana.effects(x, env) ?? wear.effects(x, env) ?? last.effects(x, env), abilityPrice: costs.abilityPrice, clause: (text, env) => {
    // A family that gives up half way leaves nothing behind for the next one.
    const { targets, ...was } = env;
    const kept = [...targets];
    for (const read of [addClause, costs.clause, rules.clause, extra.clause, gear.clause, oddMana.clause, wear.clause, last.clause]) {
      const e = read(text, env);
      if (e) return e;
      for (const k of Object.keys(env)) delete env[k];
      Object.assign(env, was, { targets: [...kept] });
    }
    return null;
  }, sets, addClause, follow, joinInto, wrap, purposes, castPurpose, limit, plain, COST };
}
