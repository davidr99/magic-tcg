// Card text about the mana that was spent on a spell: how much, of which colours and from what. Used by
// parser-r2-mana.mjs.

const query = (o) => `q:${JSON.stringify(o)}`;
const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const SPELL = '(it|~|this spell|that spell|her|him|them)';
const KINDS = { treasure: 'Treasure', cave: 'Cave', desert: 'Desert' };

export function makeR2Spent(t) {
  const { noun, num, N, effects, amount } = t;
  void noun;

  /** "Whenever you cast a spell, ... spent to cast it": "it" is that spell, never the permanent watching. */
  const clear = (text) => text.replace(/^(?:[^\n]*? — )?When(?:ever)? (?:you|a player|an opponent) casts? [^\n]*$/gm, (l) => /^(?:[^\n]*? — )?When(?:ever)? you cast this spell\b/.test(l) ? l : l.replace(/\b(spent to cast) it\b/g, '$1 that spell'));

  /** Which spell's mana: {} for the source's own, or null when it can't be told. */
  function whose(w, env) {
    if (w === '~' || w === 'this spell' || w === 'her' || w === 'him') return {};
    if (w === 'them') return null;
    if (env.trigger && env.on === 'cast' && w === 'that spell') return { of: 'subject' };
    const only = env.targets?.length === 1 && /"z":"stack"/.test(env.targets[0]);
    if (only && !env.trigger) return { of: 'chosen0' };
    return w === 'it' && (env.permanent || env.own || (env.trigger && !env.targets?.length)) ? {} : null;
  }

  function howMuch(text, env = {}) {
    const s = text.trim();
    let m;
    if ((m = s.match(new RegExp(`^the (amount|number of colors) of mana spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && { n: 'spent', ...o, ...(m[1] === 'amount' ? {} : { c: 'colors' }) }; }
    if (/^the amount of unspent mana you have$/.test(s)) return { n: 'unspent' };
    return null;
  }

  function per(text, env = {}) {
    const s = text.trim();
    let m;
    if ((m = s.match(new RegExp(`^(color of )?mana (?:that was )?spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && { n: 'spent', ...o, ...(m[1] ? { c: 'colors' } : {}) }; }
    if ((m = s.match(new RegExp(`^mana from an? (treasure|cave|desert)(?: that was)? spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && { n: 'spent', ...o, from: KINDS[m[1]] }; }
    if ((m = s.match(new RegExp(`^\\{([wubrg])\\}\\{\\1\\} spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && { n: 'spent', ...o, c: m[1].toUpperCase(), pairs: true }; }
    if ((m = s.match(/^unspent (?:(white|blue|black|red|green) )?mana you have$/))) return { n: 'unspent', ...(m[1] ? { c: COLORS[m[1]] } : {}) };
    return null;
  }

  function whether(text, env = {}) {
    const s = text.trim();
    let m;
    if (/spent/.test(s) && (m = s.match(/^(.+) or if (.+)$/))) { const a = t.condition(m[1], env); const b = a && whether(m[2], env); return b ? { k: 'or', any: [a, b] } : null; }
    const at = (a, min, max) => ({ k: 'amt', a, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
    if ((m = s.match(new RegExp(`^(?:at least ${N}|${N} or more) mana (?:was|were) spent to cast ${SPELL}$`)))) { const o = whose(m[3], env); return o && at({ n: 'spent', ...o }, num(m[1] ?? m[2])); }
    if ((m = s.match(new RegExp(`^${N} or more colors of mana (?:was|were) spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && at({ n: 'spent', ...o, c: 'colors' }, num(m[1])); }
    if ((m = s.match(new RegExp(`^at least ${N} mana of the same color was spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && at({ n: 'spent', ...o, c: 'same' }, num(m[1])); }
    if ((m = s.match(new RegExp(`^at least ${N} (white|blue|black|red|green) mana was spent to cast ${SPELL}$`)))) { const o = whose(m[3], env); return o && at({ n: 'spent', ...o, c: COLORS[m[2]] }, num(m[1])); }
    if ((m = s.match(new RegExp(`^no (colored )?mana was spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && at({ n: 'spent', ...o, ...(m[1] ? { c: 'colored' } : {}) }, undefined, 0); }
    if ((m = s.match(new RegExp(`^mana from an? (treasure|cave|desert) was spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && at({ n: 'spent', ...o, from: KINDS[m[1]] }, 1); }
    if ((m = s.match(new RegExp(`^the amount of mana spent to cast ${SPELL} was less than its mana value$`)))) { const o = whose(m[1], env); return o?.of && at({ n: 'minus', a: { n: 'mv', of: o.of }, b: { n: 'spent', ...o } }, 1); }
    if ((m = s.match(new RegExp(`^${SPELL} wasn't cast or no mana was spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && !o.of ? { k: 'or', any: [{ k: 'not', c: { k: 'castFrom', zone: 'any' } }, at({ n: 'spent' }, undefined, 0)] } : null; }
    if ((m = s.match(new RegExp(`^\\{c\\} (was|wasn't) spent to cast ${SPELL}$`)))) { const o = whose(m[2], env); return o && at({ n: 'spent', ...o, c: 'C' }, ...(m[1] === 'was' ? [1] : [undefined, 0])); }
    if ((m = s.match(new RegExp(`^((?:\\{[wubrg]\\})+) was spent to cast ${SPELL}$`)))) {
      const o = whose(m[2], env);
      const cs = [...m[1].toUpperCase().matchAll(/\{(.)\}/g)].map((x) => x[1]);
      const each = [...new Set(cs)].map((c) => ({ k: 'spent', c, min: cs.filter((x) => x === c).length }));
      return o && !o.of ? (each.length === 1 ? each[0] : { k: 'and', all: each }) : null;
    }
    return null;
  }

  /** Entering with counters. */
  function own(line, def, base) {
    if (base.spell || def.entersCounters) return false;
    const m = line.match(new RegExp(`^(?:if (.+?), )?(?:~|it) enters with (?:${N} )?(\\+1/\\+1|[a-z]+) counters? on it(?: for each (.+?)| equal to (.+?))?(?: (if|unless) (.+))?$`));
    if (!m || (m[1] && m[6]) || !/spent/.test(line)) return false;
    if (m[3] === '+1/+1' && !base.creature) return false;
    const a = m[4] ? per(m[4], { own: true }) : m[5] ? howMuch(m[5], { own: true }) : undefined;
    const c = m[1] || m[7] ? whether(m[1] ?? m[7], { own: true }) : undefined;
    if (a === null || c === null || (m[5] ? m[2] : !m[2])) return false;
    if (!a && !c) return false;
    def.entersCounters = { ...(m[3] === '+1/+1' ? {} : { name: m[3] }), count: m[2] ? num(m[2]) : 1, ...(a ? { per: a } : {}), ...(c ? { if: m[6] === 'unless' ? { k: 'not', c } : c } : {}) };
    return true;
  }

  /** "Do this if {R} was spent to cast this spell and that if {G} was spent to cast this spell." */
  function wholes(text, env) {
    const s = text.trim().replace(/\.$/, '');
    let m;
    const W = '(?:\\{[wubrg]\\})+ was spent to cast this spell';
    if ((m = s.match(new RegExp(`^([^.]+?) if (${W})(?:(?:,? and|\\.) ([^.]+?) if (${W}))?$`)))) {
      const out = [];
      for (const [does, when] of [[m[1], m[2]], [m[3], m[4]]]) {
        if (!does) continue;
        if (/\binstead\b| if /.test(does)) return null;
        const c = whether(when, env);
        const full = out.length && /^\d+ damage /.test(does) && /^~ deals /.test(m[1]) ? `~ deals ${does}` : out.length && /^x life$/.test(does) && /^you gain /.test(m[1]) ? 'you gain x life' : does;
        const e = c && effects(full.replace(/^you gain x life$/, 'you gain x life'), env);
        if (!e) return null;
        out.push({ kind: 'cond', if: c, effects: e });
      }
      return out;
    }
    return null;
  }

  /** Tells the payer which mana the card would like to be paid with. */
  function finish(def) {
    const all = JSON.stringify(def);
    if (!/"n":"spent","c":"(?:same|.)"|"k":"spent"/.test(all) || def.cast?.spend) return def;
    const want = [];
    let m;
    if ((m = all.match(/"a":\{"n":"spent","c":"same"\},"min":(\d+)/))) for (const c of 'WUBRG') want.push(`{${c}}`.repeat(Number(m[1])));
    for (const x of all.matchAll(/"a":\{"n":"spent","c":"([WUBRGC])"\},"min":(\d+)/g)) want.push(`{${x[1]}}`.repeat(Number(x[2])));
    for (const x of all.matchAll(/"n":"spent","c":"([WUBRG])","pairs":true/g)) for (let i = 8; i >= 2; i -= 2) want.push(`{${x[1]}}`.repeat(i));
    if (want.length) (def.cast ??= {}).spend = [...new Set(want)];
    return def;
  }
  void query; void amount;
  return { clear, amount: howMuch, each: per, condition: whether, line: own, effects: wholes, finish };
}
