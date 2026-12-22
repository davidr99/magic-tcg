// Descriptions, amounts, conditions and events that texts about tokens and copies use and the older parsers do not know:
// "nontoken creature that died this turn", "land card exiled this way", "that spell's mana value", "whenever you create a token".
// parser-r2-tokens.mjs offers these to card-parser.mjs, which asks them last; each returns null for unknown text.

const DEAD = 'destroyed|exiled|sacrificed|put into (?:a|its owner\'s|their owners?\'?|your) graveyards?(?: from the battlefield)?|returned(?: to (?:your hand|its owner\'s hand|their owners?\'? hands?))?|died';

export function makeR2Words(h, lib) {
  const { num, query, singular, COLORS } = h;
  const { typeOf, copies } = lib;
  const N = h.N.replace(/^\((?!\?)/, '(?:');
  const amt = (a, min, max) => (a ? { k: 'amt', a, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) } : null);
  const q0 = (q) => (q && Object.keys(q).length ? { q: query(q) } : {});
  const plain = (q) => q && !q.ctl && !q.oth;

  // --- descriptions --------------------------------------------------------
  // Only on the second try at a card, so that no card already understood is read differently.
  let depth = 0, wide = false;
  function noun(text, { zone } = {}) {
    if (depth > 2 || !wide) return null;
    depth++;
    try { return nounOf(text.trim(), zone); } finally { depth--; }
  }
  function nounOf(s, zone) {
    let m;
    const q = {};
    const card = zone ? ' (?:cards?|spells?)' : '';
    if (zone && (m = s.match(/^((?:white|blue|black|red|green)(?:, (?:white|blue|black|red|green))*,? or (?:white|blue|black|red|green)) (.*cards?)$/))) { const r = h.noun(m[2], { zone }); return r && !r.c ? { ...r, c: m[1].split(/,? or |, /).map((x) => h.COLORS[x]) } : null; }
    if (zone && (m = s.match(/^(.*?cards?) named (~|§|[a-z][a-z',. -]+)$/))) { const r = /^cards?$/.test(m[1]) ? {} : h.noun(m[1], { zone }); const n = /[~§]/.test(m[2]) ? h.selfName?.() : lib.title(m[2]); return r && n ? { ...r, name: [n] } : null; }
    if (zone && zone !== 'stack' && (m = s.match(/^(.*?cards?) (?:in a graveyard )?that was put there (from the battlefield |from anywhere )?this turn$/))) { const r = /^cards?$/.test(m[1]) ? {} : h.noun(m[1], { zone }); return r && { ...r, gyNow: /battle/.test(m[2] ?? '') ? 'field' : 'any' }; }
    if (!zone && /^creatures? attacking you(?: or a planeswalker you control)?$/.test(s)) return { t: ['creature'], atk: true, ctl: 'opp', ...(/ or /.test(s) ? {} : { atkP: true }) };
    if (zone && /^adventure instant or sorcery (?:spell|card)s?$/.test(s)) return { st: ['Adventure'], t: ['instant', 'sorcery'], ...(zone === 'stack' ? { z: 'stack' } : {}) };
    if (!zone && (m = s.match(/^(.+?) with ([a-z ]+?) or ([a-z ]+)$/)) && h.KEYWORDS?.[m[2]] && h.KEYWORDS[m[3]]) { const r = h.noun(m[1]); return r && !r.any ? { ...r, any: [{ k: h.KEYWORDS[m[2]] }, { k: h.KEYWORDS[m[3]] }] } : null; }
    if (!zone && (m = s.match(/^(.+?) that doesn't have the same name as (another|a) (.+)$/))) { const r = h.noun(m[1]), o = h.noun(m[3]); return r && o ? { ...r, unlike: query(o) } : null; }
    if (!zone && (m = s.match(/^(.+?) that entered(?: the battlefield)?(?: under your control)? this turn$/))) { const r = h.noun(m[1]); return r && { ...r, fresh: true }; }
    if (!zone && (m = s.match(/^(.+?) (not )?named ~$/))) { const r = h.noun(m[1]), n = h.selfName?.(); return r && n ? { ...r, ...(m[2] ? { notName: n } : { name: [n] }) } : null; }
    if (!zone && (m = s.match(/^(.+?) that(?:'s| is|'re| are) (?:an? )?tokens? or (?:an? )?([a-z]+)$/)) && singular.has(m[2])) { const r = h.noun(m[1]); return r && !r.any ? { ...r, any: [{ tok: true }, { st: [singular.get(m[2])] }] } : null; }
    if ((m = s.match(/^(legendary) or ([a-z]+) (cards?|creatures?|permanents?)$/)) && singular.has(m[2])) { const r = /^card/.test(m[3]) ? (zone ? {} : null) : h.noun(m[3], { zone }); return r && { ...r, ...(zone ? h.noun('card', { zone }) ?? {} : {}), any: [{ sup: ['legendary'] }, { st: [singular.get(m[2])] }] }; }
    if (zone && (m = s.match(/^(.*?spells?) with \{x\} in (?:its|their) mana costs?$/))) { const r = /^spells?$/.test(m[1]) ? { z: 'stack' } : h.noun(m[1], { zone }); return r && { ...r, xcost: true }; }
    if (!zone && (m = s.match(/^(.+?) that(?:'s| is|'re| are) (?:an? )?([a-z]+)(?:,? (?:or|and\/or) (?:an? )?([a-z]+))?$/)) && singular.has(m[2]) && (!m[3] || singular.has(m[3]))) {
      const r = h.noun(m[1]);
      return r && !r.st ? { ...r, st: [singular.get(m[2]), ...(m[3] ? [singular.get(m[3])] : [])] } : null;
    }
    // Who controls it, and words that hold for every part of a list.
    if (!zone) {
      if ((m = s.match(/^(.+?) (you control|an opponent controls|your opponents control|you don't control)$/))) { q.ctl = m[2] === 'you control' ? 'you' : 'opp'; s = m[1]; }
      if ((m = s.match(/^(another|other) (.+)$/))) { q.oth = true; s = m[2]; }
      for (;;) {
        if ((m = s.match(/^nontoken,? (.+)$/))) { q.tok = false; s = m[1]; } else if ((m = s.match(/^attacking (.+)$/))) { q.atk = true; s = m[1]; } else if ((m = s.match(/^(un)?tapped (.+)$/))) { q.tap = !m[1]; s = m[2]; } else break;
      }
    }
    // A token by its kind: "Blood token", "Treasure tokens"; "Servo".
    if (!zone && (m = s.match(/^([a-z]+?)( tokens?)?$/)) && (typeOf(m[1]) ?? typeOf(m[1].replace(/s$/, '')) ?? typeOf(m[1].replace(/ies$/, 'y')))) {
      const st = typeOf(m[1]) ?? typeOf(m[1].replace(/s$/, '')) ?? typeOf(m[1].replace(/ies$/, 'y'));
      return { ...q, st: [st], ...(m[2] ? { tok: true } : {}) };
    }
    if (!zone && Object.keys(q).length) { const r = h.noun(s); if (r && !r.ctl && !r.oth) return { ...r, ...q }; }
    // Lists of unlike things: "artifact or Vampire", "Cleric, Druid, or planeswalker".
    if (zone && /and\/or|cards? (?:and|or) an? /.test(s)) return null;
    if (zone && (m = s.match(/^(.*?)permanent (spells?|cards?)$/))) {
      const kind = m[1] ? h.noun(`${m[1]}${/^card/.test(m[2]) ? 'card' : 'spell'}`, { zone }) : h.noun(/^card/.test(m[2]) ? 'card' : 'spell', { zone });
      return kind && !kind.nt && !kind.t ? { ...kind, nt: ['instant', 'sorcery'] } : null;
    }
    if (!zone && (m = s.match(/^(.+?) that are ([a-z]+)s and\/or tokens$/)) && singular.has(m[2])) { const r = h.noun(m[1]); return r && !r.any ? { ...r, ...q, any: [{ st: [singular.get(m[2])] }, { tok: true }] } : null; }
    if (!zone && (m = s.match(/^(.+?) with the same name as ~$/))) { const r = h.noun(m[1]); return r && { ...r, ...q, sameName: true }; }
    if (zone === 'stack' && (m = s.match(/^(.*?spells?) with mana value (\d+) or (less|greater)$/))) { const r = h.noun(m[1], { zone }); return r && { ...r, [m[3] === 'less' ? 'mvmax' : 'mvmin']: Number(m[2]) }; }
    const parts = s.split(/,? (?:and\/or|or) |, /).map((x) => x.trim().replace(/^an? /, '')).filter(Boolean);
    if (parts.length < 2 || parts.length > 8) return null;
    const tail = zone ? s.match(new RegExp(`${card}$`))?.[0] : '';
    if (zone && !tail) return null;
    const or = parts.map((x) => h.noun(zone && !new RegExp(`${card}$`).test(x) ? x + tail : x, { zone }));
    if (!or.every((x) => x && !x.ctl && !x.oth && !x.any)) return null;
    if (or.some((x) => x.k || x.nk || x.pmin !== undefined || x.pmax !== undefined || x.tmin !== undefined || x.mvmin !== undefined || x.mvmax !== undefined)) return null;
    const z = or[0].z;
    for (const x of or) delete x.z;
    if (or.some((x) => !Object.keys(x).length)) return null;
    // A colour or "nontoken" in front could be meant for the whole list.
    if (or.some((x, i) => (x.c || x.tok === false || x.nt || x.sup) && i === 0)) return null;
    return { ...q, any: or, ...(z ? { z } : {}) };
  }

  // --- what was done -------------------------------------------------------
  /** Every effect said before this point, however deep. */
  function priorKinds(env) {
    const out = [];
    const walk = (e) => { if (!e || typeof e !== 'object') return; if (Array.isArray(e)) { e.forEach(walk); return; } if (e.kind) out.push(e); for (const k of ['effects', 'otherwise', 'then']) if (e[k]) walk(e[k]); };
    walk(env.prior ?? []);
    return out;
  }
  /** "creature destroyed this way", "land card exiled this way": which objects, and what they must match. */
  function thisWay(text, env) {
    if (!env.targets) return null;
    const m = text.match(new RegExp(`^(.+?)(?: (?:that (?:was|were)|that|(you controlled) that (?:was|were)|(you controlled)|you))? (${DEAD}|milled|discarded) this way$`));
    if (!m) return null;
    const [, what, c1, c2, verb] = m;
    const prior = priorKinds(env);
    const has = (f) => prior.some(f);
    if (/^sacrificed/.test(verb) && env.paidOne === 'sac') { const q = h.noun(what); return plain(q) ? { of: 'paid', q } : null; }
    if (/^exiled/.test(verb) && /\bcards?$/.test(what) && prior.some((e) => e.kind === 'place' && e.what === 'chosen0' && e.to === 'exile') && env.targets.length === 1) {
      const q = /^(?:nontoken )?cards?$/.test(what) ? {} : h.noun(what, { zone: 'card' });
      return q && !q.ctl && !q.oth ? { of: 'chosen0', q } : null;
    }
    if (/\bcards?$/.test(what)) {
      const q = /^(?:nontoken )?cards?$/.test(what) ? {} : h.noun(what, { zone: 'card' });
      if (!q || q.ctl || q.oth) return null;
      if (/^discarded/.test(verb)) return has((e) => e.kind === 'discard') ? { of: 'discarded', q } : null;
      if (/^milled|^put into/.test(verb)) return has((e) => e.kind === 'mill' && !e.exile) ? { of: 'milled', q } : env.it === 'mem' && env.itKind === 'card' && /^milled/.test(verb) ? { of: 'mem', q } : null;
      if (/^exiled/.test(verb)) {
        if (has((e) => e.kind === 'exileGraveyard' || (e.kind === 'fromGraveyard' && e.to === 'exile') || (e.kind === 'mill' && e.exile))) return { of: 'exiledCards', q };
        if (env.it === 'mem' && env.itKind === 'card') return { of: 'mem', q };
        return env.paidCard ? { of: 'paid', q } : null;
      }
      return null;
    }
    const q = h.noun(what);
    if (!plain(q)) return null;
    if (c1 || c2) q.ctl = 'you';
    const need = /^destroyed/.test(verb) ? ['destroy'] : /^exiled/.test(verb) ? ['exile', 'edict'] : /^sacrificed/.test(verb) ? ['edict', 'sacrifice'] : /^returned/.test(verb) ? ['returnToHand'] : ['destroy', 'edict', 'sacrifice', 'damage'];
    if (/^(?:died|put into)/.test(verb) && !q.t && !q.st) q.t = undefined;
    if (has((e) => need.includes(e.kind))) return { of: 'gone', q };
    if (/^sacrificed/.test(verb) && (env.paidOne === 'sac' || env.paidSac)) return { of: 'paid', q };
    return null;
  }

  // --- amounts -------------------------------------------------------------
  const LOG = [
    [/^(.+?) (?:that|which) (?:have )?died this turn$/, 'died', 'any'], [/^(.+?) you controlled that died this turn$/, 'died', 'you'], [/^(.+?) that died under your control this turn$/, 'died', 'you'],
    [/^(.+?) that died under (?:an opponent's|your opponents') control this turn$/, 'died', 'opp'],
    [/^(.+?) (?:that (?:was|were) )?put into your graveyard from the battlefield this turn$/, 'toGy', 'you'], [/^(.+?) (?:that (?:was|were) )?put into (?:a graveyard|graveyards) from the battlefield this turn$/, 'toGy', 'any'],
    [/^(.+?) (?:that )?entered(?: the battlefield)? under your control this turn$/, 'in', 'you'], [/^(.+?) you had enter(?: the battlefield)? under your control this turn$/, 'in', 'you'],
    [/^(.+?) (?:that )?entered(?: the battlefield)? under (?:an opponent's|your opponents') control this turn$/, 'in', 'opp'],
    [/^(.+?) you(?:'ve)? sacrificed this turn$/, 'sac', 'you'],
  ];
  /** How many of something: "nontoken creature that died this turn". */
  function count(text, env) {
    const s = text.trim();
    let m;
    for (const [re, ev, who] of LOG) if ((m = s.match(re))) {
      if (/ you controlled$/.test(m[1])) continue;
      const q = h.noun(m[1]);
      return q && !q.ctl ? { n: 'log', ev, who, ...q0(q) } : null;
    }
    const way = thisWay(s, env);
    if (way) return { n: 'objs', of: way.of, ...q0(way.q) };
    if ((m = s.match(/^card types? among (cards? .+ this way)$/))) { const w = thisWay(m[1], env); return w && { n: 'objs', of: w.of, ...q0(w.q), types: true }; }
    if ((m = s.match(/^(?:of your )?opponents? (.+)$/)) && !/^(?:you have)$/.test(m[1])) { const c = opponentWho(m[1], env); return c && { n: 'truth', if: c }; }
    if ((m = s.match(/^(?:([a-z]+|\+1\/\+1|-1\/-1) )?counters? among (.+)$/))) { const q = h.noun(m[2]); return q ? { n: 'countersOn', name: !m[1] ? 'any' : m[1] === '+1/+1' ? '+1' : m[1] === '-1/-1' ? '-1' : m[1], of: query(q) } : null; }
    if (/^counters? it had on it$/.test(s) && /^(?:self|subject|chosen\d)$/.test(env.it ?? '')) return { n: 'countersOn', name: 'any', of: env.it };
    if ((m = s.match(/^\+1\/\+1 counters? it had on it$/)) && /^(?:self|subject|chosen\d)$/.test(env.it ?? '')) return { n: 'countersOn', name: '+1', of: env.it };
    if (env.targets && (m = s.match(/^(.+?) (that player|they|defending player|target player|target opponent|its controller|that creature's controller) controls?$/))) {
      const q = h.noun(m[1]);
      const p = plain(q) && (m[2] === 'they' ? (env.who && !/^each/.test(env.who) ? env.who : env.trigger ? env.eventPlayer : null) : h.player(m[2], env));
      return p ? { n: 'controls', of: p, q: query(q) } : null;
    }
    if (/^players? who lost life this turn$/.test(s)) return { n: 'sum', all: [{ n: 'truth', if: amt({ n: 'turn', f: 'lost', who: 'you' }, 1) }, { n: 'truth', if: amt({ n: 'turn', f: 'lost', who: 'opp' }, 1) }] };
    if ((m = s.match(/^(?:of )?your opponents with (\w+) or more cards in hand$/)) && num(m[1])) return { n: 'truth', if: amt({ n: 'handOf', who: 'opponent' }, num(m[1])) };
    if (/^other spell you've cast this turn$|^spell you've cast this turn other than the first$/.test(s)) return { n: 'minus', a: { n: 'spells', q: query({}), who: 'you' }, b: 1 };

    if (/^card you've discarded this turn$/.test(s)) return { n: 'turn', f: 'discarded', who: 'you' };
    if ((m = s.match(/^experience counters? you have$/))) return { n: 'experience', who: 'you' };
    return null;
  }
  /** "who control more creatures than you" said of your opponents, as a condition. */
  function opponentWho(text, env) {
    let m;
    const s = text.trim();
    if (/^you attacked(?: this turn)?$/.test(s)) return { k: 'attacked' };
    if ((m = s.match(/^who controls? more (.+?) than you(?: do)?$/))) return h.condition(`an opponent controls more ${m[1]} than you`, env);
    if ((m = s.match(/^who (?:has|have) less life than you$/))) return { k: 'more', a: { n: 'life', who: 'you' }, b: { n: 'life', who: 'opponent' } };
    if ((m = s.match(/^who (?:has|have) more life than you$/))) return { k: 'more', a: { n: 'life', who: 'opponent' }, b: { n: 'life', who: 'you' } };
    if ((m = s.match(new RegExp(`^who (?:drew|(?:has|have) drawn) (${N}) or more cards this turn$`)))) return amt({ n: 'turn', f: 'drawn', who: 'opp' }, num(m[1]));
    if ((m = s.match(new RegExp(`^who lost (?:(\\d+) or more )?life this turn$`)))) return amt({ n: 'turn', f: 'lost', who: 'opp' }, Number(m[1] ?? 1));
    if ((m = s.match(new RegExp(`^who had (${N}) or more (.+?) enter(?: the battlefield)? under their control this turn$`)))) { const q = h.noun(m[2]); return plain(q) ? amt({ n: 'log', ev: 'in', who: 'opp', q: query(q) }, num(m[1])) : null; }
    if ((m = s.match(new RegExp(`^with (${N}) or more cards in hand$`)))) return amt({ n: 'handOf', who: 'opponent' }, num(m[1]));
    if ((m = s.match(/^who controls? (.+)$/))) return h.condition(`an opponent controls ${m[1]}`, env);
    if ((m = s.match(/^who (?:has|have) (.+)$/))) return h.condition(`an opponent has ${m[1]}`, env);
    return null;
  }

  const VALUE = { power: 'power', toughness: 'toughness', 'mana value': 'mv' };
  /** Whose value: "that spell", "the exiled card", "that artifact". Returns what to read it from. */
  function valueOf(text, what, env) {
    if (!env.targets) return null;
    const s = text.trim();
    const v = VALUE[what];
    if (/^(?:that|the) spell$|^it$/.test(s) && env.itKind === 'spell') return env.it === 'subject' ? { n: 'mv', of: 'subject' } : { n: 'objs', of: env.it, sum: v };
    if (/^(?:that|the) spell$/.test(s)) return env.trigger && env.on === 'cast' && v === 'mv' ? { n: 'mv', of: 'subject' } : null;
    if (/^the sacrificed /.test(s)) return env.paidOne === 'sac' ? { n: 'paid', of: v } : priorKinds(env).some((e) => e.kind === 'edict' && e.count === 1 && !e.act) ? { n: 'objs', of: 'gone', sum: v } : null;
    if (/^(?:that|the exiled|the milled|the discarded|the returned|the revealed) (?:[a-z]+ )?card$/.test(s) || (s === 'it' && env.itKind === 'card')) {
      const of = copies.sourceOf(s === 'it' ? 'that card' : s, env);
      return of && of !== 'self' ? { n: 'objs', of, sum: v } : null;
    }
    if (/^that [a-z]+$|^it$|^the destroyed [a-z]+$/.test(s)) {
      if (s !== 'it' && !/^(?:that|the destroyed) (?:creature|permanent|artifact|enchantment|land|planeswalker|token|vehicle|equipment|aura)$/.test(s) && !singular.has(s.replace(/^\w+ /, ''))) return null;
      const last = priorKinds(env).at(-1);
      // "Target player sacrifices a creature. ... that creature's toughness": the one that is gone.
      if (last?.kind === 'edict' && last.count === 1 && !last.act) return { n: 'objs', of: 'gone', sum: v };
      const of = h.obj(s === 'it' ? 'it' : 'that creature', env, { group: false });
      return /^(?:self|subject|attachedTo|chosen\d)$/.test(of ?? '') ? { n: v, of } : null;
    }
    return null;
  }

  function amount(s, env) {
    let m;
    if (/^the highest life total among (?:all )?players$/.test(s)) return { n: 'max', all: [{ n: 'life', who: 'you' }, { n: 'life', who: 'opponent' }] };
    if ((m = s.match(/^(?:the (?:total )?number|the amount) of (.+)$/))) return count(m[1], env);
    if ((m = s.match(/^the (total|greatest) (power|toughness|mana value) (?:of|among) (?:the )?(.+ this way)$/))) { const w = thisWay(m[3], env); return w && { n: 'objs', of: w.of, ...q0(w.q), sum: VALUE[m[2]], ...(m[1] === 'greatest' ? { best: true } : {}) }; }
    if ((m = s.match(/^(.+?)'s (power|toughness|mana value)$/)) || (m = s.match(/^(it)s (power|toughness|mana value)$/))) return valueOf(m[1], m[2], env);
    if ((m = s.match(/^the (power|toughness|mana value) of (.+)$/))) return valueOf(m[2], m[1], env);
    return null;
  }
  const each = (s, env = {}) => count(s, env);

  // --- conditions ----------------------------------------------------------
  function condition(s0, env) {
    let m;
    const s = s0.trim().replace(/^there (?:is|are|was|were) /, '');
    if (/^you have the initiative$/.test(s)) return { k: 'status', what: 'initiative', who: 'you' };
    if (/^an opponent is the monarch$/.test(s)) return { k: 'status', what: 'monarch', who: 'opp' };
    if (/^you(?:'ve| have) completed a dungeon$/.test(s)) return { k: 'status', what: 'dungeon', who: 'you' };
    if (env.eventPlayer === 'triggerPlayer' && /^it's not (?:their|that player's) turn$|^it isn't (?:their|that player's) turn$/.test(s)) return { k: 'not', c: { k: 'status', what: 'turn', who: 'them' } };
    if (env.eventPlayer === 'triggerPlayer' && /^it's (?:their|that player's) turn$/.test(s)) return { k: 'status', what: 'turn', who: 'them' };
    if (/^~ attacked this turn$/.test(s) && env.permanent !== false) return { k: 'iAttacked' };
    if ((m = s.match(/^~ is (un)?tapped$/)) && env.permanent !== false) return { k: 'self', q: query({ tap: !m[1] }) };
    if (/^a card left your graveyard this turn$/.test(s)) return amt({ n: 'turn', f: 'gyLeft', who: 'you' }, 1);
    // Tokens.
    if ((m = s.match(/^(~|it|that (?:creature|artifact|permanent)|they) (?:is|was|were|are) (not )?an? token$|^(~|it|that (?:creature|artifact|permanent)|they)(?:'s| is|'re| are)? ?(not|isn't|wasn't|aren't|weren't) an? token$/)) || (m = s.match(/^(it|they)()('s|'re) an? token$/))) {
      const who = m[1] ?? m[3];
      const not = !!(m[2] || m[4]);
      const of = who === '~' ? 'self' : who === 'it' || who === 'they' ? (/^(?:self|subject|chosen\d)$/.test(env.it ?? '') && env.itKind === 'perm' ? env.it : null) : h.obj('that creature', env, { group: false });
      return of && env.targets ? { k: 'objs', of, q: query({ tok: !not }) } : null;
    }
    // Things that happened this turn.
    if ((m = s.match(new RegExp(`^(an?|another|(${N}) or more) (.+? (?:died|entered|(?:was|were) put into).*? this turn)$`)))) {
      const t = m[3].replace(/ (died|entered) /, ' that $1 ').replace(/ (was|were) put /, ' that $1 put ');
      const a = count(t, env);
      if (a?.n === 'log') {
        if (m[1] === 'another') a.q = query({ ...JSON.parse((a.q ?? 'q:{}').slice(2)), oth: true });
        return amt(a, m[2] ? num(m[2]) : 1);
      }
    }
    if ((m = s.match(new RegExp(`^you(?:'ve| have)? sacrificed (?:an?|(${N}) or more) (.+?) this turn$`)))) { const q = h.noun(m[2]); return plain(q) ? amt({ n: 'log', ev: 'sac', who: 'you', q: query(q) }, m[1] ? num(m[1]) : 1) : null; }
    if ((m = s.match(/^you (?:didn't cast|haven't cast) (?:a|any) (.*?)spells? this turn$/))) { const q = m[1] ? h.noun(`${m[1]}spell`, { zone: 'stack' }) : {}; if (!q) return null; delete q.z; return amt({ n: 'spells', q: query(q), who: 'you' }, undefined, 0); }
    if ((m = s.match(/^you(?:'ve| have)? cast an? (.+? )spell this turn$/))) { const q = h.noun(`${m[1]}spell`, { zone: 'stack' }); if (!q) return null; delete q.z; return amt({ n: 'spells', q: query(q), who: 'you' }, 1); }
    // "This way".
    if ((m = s.match(new RegExp(`^(?:an? |(${N}) or more )?(.+?) (?:is|was|were|are|dies|died)(?: (${DEAD}|milled|discarded))? this way$`)))) {
      const verb = m[3] ?? 'died';
      if (/^that (?:creature|permanent|artifact|enchantment|land|planeswalker)$/.test(m[2])) return priorKinds(env).some((e) => ['destroy', 'damage'].includes(e.kind)) && /died|destroyed/.test(verb) ? { k: 'objs', of: 'gone' } : null;
      const w = thisWay(`${m[2]} ${verb} this way`, env);
      return w && { k: 'objs', of: w.of, ...q0(w.q), ...(m[1] ? { min: num(m[1]) } : {}) };
    }
    if ((m = s.match(/^no (.+?) (?:is|was|were|are) (destroyed|exiled|milled|discarded|sacrificed) this way$/))) { const w = thisWay(`${m[1]} ${m[2]} this way`, env); return w && { k: 'objs', of: w.of, ...q0(w.q), max: 0 }; }
    if ((m = s.match(/^you (exiled|sacrificed|destroyed|discarded|milled) (?:an? )?(.+?) this way$/))) { const w = thisWay(`${m[2]} ${m[1]} this way`, env); return w && { k: 'objs', of: w.of, ...q0(w.q) }; }
    // What a card was.
    if (env.itKind === 'card' && env.it && (m = s.match(/^(?:it|that card|the exiled card|the returned card|the discarded card)(?:'s| was| is) (not )?(?:an? )?(.+? card)$/))) {
      const q = h.noun(m[2], { zone: 'card' });
      return q && !q.ctl ? { k: 'objs', of: env.it, q: query(q), ...(m[1] ? { max: 0 } : {}) } : null;
    }
    if ((m = s.match(/^you controlled (?:it|that (?:permanent|artifact|creature|enchantment|land))$/)) && /^(?:subject|chosen\d)$/.test(env.it ?? '')) return { k: 'objs', of: env.it, q: query({ ctl: 'you' }) };
    if (env.targets && env.it && env.itKind === 'perm' && /^it had (?:one or more )?counters on it$/.test(s) && env.it !== 'mem') return amt({ n: 'countersOn', name: 'any', of: env.it }, 1);
    // A value compared with a number.
    if ((m = s.match(/^(.+?) (?:is|was|had been) (?:(\d+)|(\w+)) or (less|fewer|greater|more)$/)) || (m = s.match(/^(.+?) (?:is|was) (\d+)()()$/))) {
      const n = m[2] ? Number(m[2]) : num(m[3]);
      if (n === undefined || n === null || Number.isNaN(n)) return null;
      const a = m[1] === 'x' ? (env.hasX ? { n: 'x' } : null) : h.amount(m[1], env);
      return a ? amt(a, /less|fewer/.test(m[4]) ? undefined : n, /greater|more/.test(m[4]) ? undefined : n) : null;
    }
    if ((m = s.match(/^(it|~|that creature|the creature) had (power|toughness) (\d+) or (less|greater)$/))) { const a = h.amount(`${m[1] === 'it' ? 'its' : m[1] === '~' ? "~'s" : "that creature's"} ${m[2]}`, env); return amt(a, m[4] === 'greater' ? Number(m[3]) : undefined, m[4] === 'less' ? Number(m[3]) : undefined); }
    return null;
  }

  // --- events --------------------------------------------------------------
  const that = { eventPlayer: 'triggerPlayer' };
  const WHO = { you: 'you', 'an opponent': 'opp', 'a player': 'any' };
  function eventOf(text) {
    const s = text.trim();
    let m;
    // Tokens being made.
    if ((m = s.match(/^(you|an opponent|a player) creates? (one or more|an?|another) (.*?)tokens?( for the first time each turn)?$/))) {
      const q = m[3].trim() ? h.noun(`${m[3]}token`) : { tok: true };
      if (!q || q.ctl) return null;
      const many = m[2] === 'one or more';
      if (m[4] && (m[3].trim() || !many)) return null;
      if (many && !m[4]) return [{ on: 'enters', who: query({ ...q, tok: true, ...(m[1] === 'a player' ? {} : { ctl: WHO[m[1]] }) }), eventAmount: true, def: { batch: true } }];
      return [{ on: 'tokenMade', player: WHO[m[1]], who: query(q), ...that, ...(m[4] ? { nth: 1 } : { it: 'subject' }) }];
    }
    if ((m = s.match(/^you create or sacrifice (?:a|another) (.*?)token$/))) {
      const q = m[1].trim() ? h.noun(`${m[1]}token`) : { tok: true };
      return q ? [{ on: 'tokenMade', player: 'you', who: query(q), it: 'subject' }, { on: 'sacrificed', who: query({ ...q, ctl: 'you' }), it: 'subject', subjectGone: true }] : null;
    }
    // Cards put into graveyards.
    if ((m = s.match(/^(an?|one or more) (.*?)cards? (?:is|are) put into (your|an opponent's|a|a player's) graveyards? from (anywhere|your library|their library|a library|anywhere other than the battlefield)( for the first time each turn| during your turn)?$/))) {
      if (/other than/.test(m[4])) return null;
      const q = m[2].trim() ? h.noun(`${m[2]}card`, { zone: 'card' }) : {};
      if (!q) return null;
      const first = / first /.test(m[5] ?? '');
      if (first && (JSON.stringify(q) !== '{"t":["land"]}' || m[3] !== 'your')) return null;
      const many = m[1] === 'one or more';
      return [{ on: 'cardToGy', player: { your: 'you', "an opponent's": 'opp' }[m[3]] ?? 'any', ...(Object.keys(q).length ? { who: query(q) } : {}), ...that, ...(first ? { nth: 1 } : {}), ...(many && !first ? { eventAmount: true } : {}),
        def: { ...(many && !first ? { batch: true } : {}), ...(/library/.test(m[4]) ? { fromZone: 'library' } : {}), ...(/during/.test(m[5] ?? '') ? { when: { k: 'yourTurn' } } : {}) } }];
    }
    if ((m = s.match(/^(an?|another) (.+?) is put into (your|a) graveyard from the battlefield$/))) {
      const q = h.noun((m[1] === 'another' ? 'other ' : '') + m[2]);
      return q && !q.ctl ? [{ on: 'toGraveyard', who: query({ ...q, ...(m[3] === 'your' ? { own: 'you' } : {}) }), it: 'subject', subjectGone: true }] : null;
    }
    // Auras and Equipment.
    if ((m = s.match(/^an? (aura|equipment)( you control)? becomes attached to (~|an? .+)$/))) {
      const on = m[3] === '~' ? 'self' : h.noun(m[3].replace(/^an? /, ''));
      if (!on) return null;
      return [{ on: 'attached', who: on === 'self' ? 'self' : query(on), def: { other: query({ st: [m[1] === 'aura' ? 'Aura' : 'Equipment'], ...(m[2] ? { ctl: 'you' } : {}) }) } }];
    }
    // Abilities.
    if ((m = s.match(/^(you|an opponent) activates? an? (?:(exhaust|loyalty) )?ability(?: of (~|an? .+?|another .+?))?( that isn't a mana ability)?(?: that targets (only )?(.+))?$/))) {
      if (m[2] === 'loyalty') return null;
      const who = !m[3] ? null : m[3] === '~' ? 'self' : h.noun(m[3].replace(/^an? /, '').replace(/^another /, 'other '));
      if (m[3] && !who) return null;
      const aim = m[6] ? aims(m[6], !!m[5]) : null;
      if (m[6] && !aim) return null;
      // Mana abilities never count here, so the text must leave them out too (or say what the ability targets).
      const sure = m[2] || m[4] || m[6];
      return [{ on: 'activates', player: WHO[m[1]], ...(who ? { who: who === 'self' ? 'self' : query(who) } : { who: query({}) }), ...that, env: { onAbility: true, ...(sure ? {} : { needsMana: true }) }, def: { ...(m[2] ? { named: 'Exhaust' } : {}), ...(aim ? { when: aim } : {}) } }];
    }
    if (/^you activate ~'s outlast ability$/.test(s)) return [{ on: 'activates', player: 'you', who: 'self', it: 'self', def: { named: 'Outlast' } }];
    // Spells: from where, how, aimed at what.
    if ((m = s.match(/^(you|an opponent|a player) casts? (?:your|their) (first|second|third) (.+?) each turn$/))) {
      const base = eventCast(m[1], m[3]);
      const n = { first: 1, second: 2, third: 3 }[m[2]];
      if (!base || m[1] === 'a player' || base.def || !base.who) return null;
      return [{ ...base, def: { when: amt({ n: 'spells', q: base.who, who: WHO[m[1]] }, n, n) } }];
    }
    if ((m = s.match(/^(you|an opponent|a player) (?:casts? or cop(?:y|ies)) an? (.+)$/))) { const e = eventCast(m[1], m[2]); return e && [{ ...e, def: { ...e.def, copies: true } }]; }
    if ((m = s.match(/^(you|an opponent|a player) casts? an(?:other)? (.+)$/) ?? s.match(/^(you|an opponent|a player) casts? a (.+)$/))) { const e = eventCast(m[1], m[2]); return e && [e]; }
    if (/^a player kicks a spell$/.test(s)) return [{ on: 'cast', player: 'any', spell: true, ...that, def: { how: 'kicked' } }];
    if (/^~ is dealt noncombat damage$/.test(s)) return [{ on: 'dealtDamage', who: 'self', it: 'self', eventAmount: true, def: { noncombat: true } }];
    if (/^you complete a dungeon$/.test(s)) return [{ on: 'dungeonDone', player: 'you' }];
    if ((m = s.match(/^~ enters (un)?tapped$/))) return [{ on: 'enters', who: 'self', it: 'self', def: { when: { k: 'self', q: query({ tap: !m[1] }) } } }];
    if (/^you sacrifice (?:it|~)$/.test(s)) return [{ on: 'sacrificed', who: 'self', selfGone: true }];
    if ((m = s.match(/^one or more (.+?) attack (?:a player|an opponent|one of your opponents)$/))) { const q = h.noun(m[1]); return q ? [{ on: 'attacks', who: query(q), eventAmount: true, atPlayer: true, def: { batch: true } }] : null; }
    if ((m = s.match(/^you sacrifice ~ or another (.+)$/))) { const q = h.noun(m[1]); return plain(q) ? [{ on: 'sacrificed', who: 'self', selfGone: true, it: 'subject', subjectGone: true }, { on: 'sacrificed', who: query({ ...q, oth: true, ctl: 'you' }), it: 'subject', subjectGone: true }] : null; }
    if ((m = s.match(/^you gain life for the first time during each of your turns$/))) return [{ on: 'gainLife', nth: 1, eventAmount: true, def: { when: { k: 'yourTurn' } } }];
    if ((m = s.match(/^(~ or another|an?|another) (.+?) (?:is|are) (?:put into a graveyard|put into exile) from the battlefield or (?:is |are )?put into (?:exile|a graveyard) from the battlefield$/))) return null;
    if ((m = s.match(/^you (discard|cycle) (?:an? )?(.+? cards?)$/))) { const q = h.noun(m[2], { zone: 'card' }); return q ? [{ on: m[1], player: 'you', who: query(q), ...that }] : null; }
    if ((m = s.match(/^an? (.+?)'s ability is activated$/))) return null;
    return null;
  }
  /** "that targets only ~", "that targets a creature you control". */
  function aims(text, only) {
    const o = only ? { only: true } : {};
    let m;
    if (text === '~') return { k: 'aims', me: true, ...o };
    if (text === 'you') return { k: 'aims', you: true, ...o };
    const t = text.replace(/^(?:a single|an?|one or more) /, '');
    if ((m = t.match(/^(.+?) or player$/))) { const q = h.noun(m[1]); return q ? { k: 'aims', q: query(q), players: true, ...o } : null; }
    if (t === 'permanent or player') return { k: 'aims', q: query({}), players: true, ...o };
    const q = h.noun(t.replace(/^another /, 'other '));
    return q ? { k: 'aims', q: query(q), ...o } : null;
  }
  function eventCast(p, text) {
    let s = text.replace(/^another /, ''), m, how, aim, same;
    if ((m = s.match(/^(.+?) (?:you|they) don't own$/))) { how = 'notOwned'; s = m[1]; }
    if ((m = s.match(/^(.+?) with mana value equal to ~'s power$/))) { const a = { n: 'mv', of: 'subject' }, b = { n: 'power', of: 'self' }; same = { k: 'and', all: [{ k: 'more', a, b, eq: true }, { k: 'more', a: b, b: a, eq: true }] }; s = m[1]; }
    if ((m = s.match(/^(.+?) that (also targets|targets only|targets) (.+)$/))) { if (m[2] === 'targets') return null; aim = aims(m[3], /only/.test(m[2])); if (!aim) return null; s = m[1]; }
    if ((m = s.match(/^(.+?) from (exile|your library|the top of your library|your graveyard|their graveyard|anywhere other than (?:your|their) hand)$/))) { how = /exile/.test(m[2]) ? 'exile' : /library/.test(m[2]) ? 'library' : /graveyard/.test(m[2]) ? 'graveyard' : 'notHand'; s = m[1]; }
    let when = aim ?? same;
    if ((m = s.match(/^(.+?) while (.+)$/))) { const c = h.condition(m[2], {}); if (!c || when) return null; when = c; s = m[1]; }
    const xOf = (e) => (e && / with \{x\} in its mana cost$/.test(text) ? { ...e, env: { ...e.env, xSpell: true } } : e);
    if (xOf && / with \{x\} in its mana cost$/.test(text) && !how && !when) { const q = quick(s); if (!q) return null; return xOf({ on: 'cast', player: WHO[p], spell: true, ...(Object.keys(q).length ? { who: query(q) } : {}), ...that }); }
    if (!how && !when && !/ (?:with \{x\} in its mana cost)$| or |^\w+ or /.test(s)) { const q = quick(s); if (!q) return null; return { on: 'cast', player: WHO[p], spell: true, who: query(q), ...that }; }
    const q = s === 'spell' ? {} : quick(s);
    if (!q) return null;
    const def = { ...(how ? { how } : {}), ...(when ? { when } : {}) };
    return { on: 'cast', player: WHO[p], spell: true, ...(Object.keys(q).length ? { who: query(q) } : {}), ...that, ...(Object.keys(def).length ? { def } : {}), ...(aim?.only && aim.q && !aim.me && !aim.players && !aim.you ? { env: { aimsOne: true } } : {}) };
  }
  const quick = (t) => { const q = h.noun(t, { zone: 'stack' }); if (!q || q.ctl || q.oth) return null; delete q.z; return q; };

  void COLORS;
  const late = (f) => (...a) => (wide ? f(...a) : null);
  return { widen: (on) => { wide = on; }, isWide: () => wide, noun, amount: late(amount), each: late(each), condition: late(condition), eventOf: late(eventOf), thisWay, count, aims, priorKinds, opponentWho };
}
