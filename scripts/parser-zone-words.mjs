// Vocabulary for parser-zones.mjs: which cards, how many, where to, and what a copy changes.
export function makeZoneWords(p) {
  const { num, N, COUNTERS, COLORS, singular } = p;

  /** "creature card with mana value 3 or less", "basic land card or gate card", "card named x". Returns { q, mv? }. */
  function card(text, env) {
    let s = text.trim().replace(/^(?:an?|the) /, '').replace(/\bcards\b/g, 'card').replace(/^instant and(?:\/or)? sorcery /, 'instant or sorcery ');
    let m;
    let mv;
    if ((m = s.match(/^(.*?card) named (.+)$/)) && !/ or an? card$/.test(m[1])) {
      const base = m[1] === 'card' ? { q: {} } : card(m[1], env);
      if (!base || base.mv || / and |, or | or | and\/or /.test(m[2])) return null;
      const self = p.selfName();
      const names = m[2] === '~' ? [self] : [m[2]];
      if (!names[0] || /~/.test(names[0])) return null;
      return { q: { ...base.q, name: names } };
    }
    if (/^~ card$/.test(s) || s === '~') return null;
    if ((m = s.match(/^(.*card) with (?:mana value|converted mana cost) (?:(x|that much) or less|less than or equal to (.+)|equal to (.+)|x)$/))) {
      const base = m[1] === 'card' ? { q: {} } : card(m[1], env);
      const x = /with (?:mana value|converted mana cost) x/.test(s);
      const a = x ? (env.hasX ? { n: 'x' } : null) : m[2] ? null : p.amount((m[3] ?? m[4] ?? '').trim(), env);
      if (!base || base.mv || !a) return null;
      mv = m[4] || / x$/.test(s) ? { min: a, max: a } : { max: a };
      return { q: base.q, mv };
    }
    if (s === 'card') return { q: {} };
    if ((m = s.match(/^card with mana value (\d+)( or less| or greater)?$/))) return { q: m[2] === ' or less' ? { mvmax: Number(m[1]) } : m[2] ? { mvmin: Number(m[1]) } : { mvmin: Number(m[1]), mvmax: Number(m[1]) } };
    if (/^historic card$/.test(s)) return { q: { any: [{ t: ['artifact'] }, { sup: ['legendary'] }, { st: ['Saga'] }] } };
    if ((m = s.match(/^([a-z'-]+) permanent card( with .+)?$/)) && singular.has(m[1])) { const q = p.noun(`permanent card${m[2] ?? ''}`, { zone: 'card' }); return q ? { q: { ...q, st: [singular.get(m[1])] } } : null; }
    if (/^nonland permanent card/.test(s)) { const q = p.noun(s.replace(/^nonland /, ''), { zone: 'card' }); return q ? { q: { ...q, t: q.t.filter((t) => t !== 'land') } } : null; }
    const q = p.noun(s, { zone: 'card' });
    if (q) return { q };
    // Two descriptions joined by "or".
    for (const sep of [', or ', ' or ', ' and/or ']) {
      for (let at = s.indexOf(sep); at > 0; at = s.indexOf(sep, at + 1)) {
        const right = s.slice(at + sep.length).replace(/^an? /, '');
        const left = s.slice(0, at);
        const a = card(/card(?: |$)/.test(left) ? left : `${left} card`, env);
        const b = a && card(right, env);
        if (a && b && !a.mv && !b.mv && !a.q.nm && !b.q.nm && !a.q.name) return { q: { any: [...(a.q.any && Object.keys(a.q).length === 1 ? a.q.any : [a.q]), ...(b.q.any && Object.keys(b.q).length === 1 ? b.q.any : [b.q])] } };
      }
    }
    return null;
  }

  /** "up to two creature cards" -> { max, upTo, rest }. `rest` is '' when only a number was given. */
  function qty(text, env) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^any number of(?: (.+))?$/))) return { max: 99, upTo: true, rest: m[1] ?? '' };
    if ((m = s.match(/^(?:all|each)(?: of)?(?: the)?(?: (.+))?$/))) return { max: 99, all: true, rest: m[1] ?? '' };
    if ((m = s.match(/^(up to )?x(?: (.+))?$/))) return env.hasX ? { max: 1, per: { n: 'x' }, ...(m[1] ? { upTo: true } : {}), rest: m[2] ?? '' } : null;
    if ((m = s.match(new RegExp(`^(up to )?${N}(?: (.+))?$`)))) return { max: num(m[2]), ...(m[1] ? { upTo: true } : {}), rest: m[3] ?? '' };
    if ((m = s.match(/^(another|two other|three other) (.+)$/))) return { max: m[1] === 'another' ? 1 : num(m[1].split(' ')[0]), rest: `other ${m[2]}` };
    return null;
  }

  /** "with a +1/+1 counter on it" and the like, for something entering. */
  function withs(text, env) {
    let m;
    const s = text.replace(/^with /, '');
    void env;
    if ((m = s.match(new RegExp(`^${N} (?:additional )?\\+1/\\+1 counters? on (?:it|them|that creature|each of them)$`)))) return { counters: num(m[1]) };
    if ((m = s.match(new RegExp(`^${N} -1/-1 counters? on (?:it|them)$`)))) return { counters: -num(m[1]) };
    if ((m = s.match(new RegExp(`^${N} (${COUNTERS}|finality) counters? on (?:it|them)$`)))) return { named: { name: m[2], count: num(m[1]) } };
    return null;
  }

  /** Where cards go: "into your hand", "onto the battlefield tapped under your control with ...". */
  function dest(text, env) {
    let s = text.trim();
    let m;
    if (/^(?:to|into) (?:your|their|its owner's|their owners'|their owner's) hands?$/.test(s)) return { to: 'hand' };
    if (/^(?:to|into) (?:your|their|its owner's|that player's|their owners') graveyards?$/.test(s)) return { to: 'graveyard' };
    if ((m = s.match(/^(?:back )?on (top|the bottom) of (?:your|their|its owner's|that player's|their owners') librar(?:y|ies)( in any order| in a random order)?$/))) return { to: m[1] === 'top' ? 'top' : m[2] === ' in a random order' ? 'bottomRandom' : 'bottom', ...(m[2] === ' in any order' ? { ordered: true } : {}) };
    if (/^back on top in any order$/.test(s)) return { to: 'top', ordered: true };
    if (/^into (?:your|their|its owner's|their owners') librar(?:y|ies) second from the top$/.test(s)) return { to: 'second' };
    if (/^into exile$/.test(s)) return { to: 'exile' };
    if ((m = s.match(/^(?:to|onto) the battlefield(.*)$/))) {
      s = m[1];
      const how = {};
      let under;
      for (let go = true; go && s;) {
        go = false;
        if ((m = s.match(/^ tapped and attacking/))) { how.tapped = true; how.attacking = true; s = s.slice(m[0].length); go = true; } else if ((m = s.match(/^ tapped/))) { how.tapped = true; s = s.slice(m[0].length); go = true; } else if ((m = s.match(/^ under (your|(?:its|their) owner'?s?'?|their owners') control/))) { under = m[1] === 'your' ? 'you' : 'owner'; if (under === 'owner') how.ownerControls = true; s = s.slice(m[0].length); go = true; } else if ((m = s.match(/^ (with .+)$/))) { const w = withs(m[1], env); if (!w) return null; Object.assign(how, w); s = ''; }
      }
      if (s) return null;
      return { to: 'battlefield', under, ...(Object.keys(how).length ? { how } : {}) };
    }
    return null;
  }

  /** "it has haste and it's an illusion in addition to its other types" -> CopyExcept, or null. */
  function exceptOf(text, env) {
    void env;
    const out = {};
    const parts = text.replace(/,? and (?=(?:it|they|its|that token|the token)\b)/g, '; ').replace(/, (?=(?:it|they|its|the token)\b)/g, '; ').split('; ');
    const it = "(?:it|they|the token|the tokens|that token|the copy)";
    for (const t0 of parts) {
      let t = t0.trim().replace(/^the token /, 'it ').replace(/^it is /, "it's ");
      let m;
      if (new RegExp(`^${it}(?:'s| is|'re| are) not legendary$|^${it} (?:isn't|aren't) legendary$`).test(t)) { out.nonlegendary = true; continue; }
      if ((m = t.match(new RegExp(`^${it} (?:has|have|gains?) (.+)$`)))) { const k = p.keywordList(m[1]); if (!k) return null; out.keywords = [...(out.keywords ?? []), ...k]; continue; }
      if ((m = t.match(new RegExp(`^(?:${it} )?enters? with (${N}) (?:additional )?\\+1/\\+1 counters? on (?:it|them)(?: if it's a creature)?$`)))) { if (/if it's/.test(t)) return null; out.counters = num(m[1]); continue; }
      if ((m = t.match(new RegExp(`^${it}(?:'s| is|'re| are) (?:an? )?(\\d+)/(\\d+)(?: (.+))?$`)))) { out.power = Number(m[1]); out.toughness = Number(m[2]); if (!m[3]) continue; t = `it's a ${m[3]}`; }
      if ((m = t.match(/^(?:it's|they're) (?:an? )?(.+?) in addition to (?:its|their) other (?:types|creature types|colors and types)$/))) {
        const color = /colors and types$/.test(t);
        for (const w of m[1].split(/,? and |, | /)) {
          if (COLORS[w]) { if (!color) return null; return null; }
          if (['artifact', 'enchantment', 'creature', 'land'].includes(w)) (out.addTypes ??= []).push(w);
          else if (singular.has(w)) (out.addSubtypes ??= []).push(singular.get(w));
          else return null;
        }
        continue;
      }
      return null;
    }
    return Object.keys(out).length ? out : null;
  }

  return { card, qty, dest, withs, exceptOf };
}
