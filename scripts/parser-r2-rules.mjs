// Rules text about combat, untapping, control, phasing, turn structure, Auras on players and moving attachments.
// card-parser.mjs asks here last, after every other pattern failed; each function returns null (or undefined) for text it
// does not understand in full.

const BASIC = { plains: 'Plains', island: 'Island', swamp: 'Swamp', mountain: 'Mountain', forest: 'Forest' };

export function makeRules(h) {
  const { query, num, N, COLORS, singular, addTarget } = h;
  const param = (name, q) => `${name}:${typeof q === 'object' ? JSON.stringify(q) : q}`;
  const parse = (q) => JSON.parse(q.slice(2));
  const C = { t: ['creature'] };
  const cnt = (q, min, max) => ({ k: 'count', q: query(q), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
  const not = (c) => ({ k: 'not', c });
  const pump = (target, keywords, o = {}) => [{ kind: 'pump', target, power: 0, toughness: 0, keywords, ...o }];
  const bonus = (to, keywords, o = {}) => ({ kind: 'bonus', to, power: 0, toughness: 0, ...(keywords.length ? { keywords } : {}), ...o });
  const swap = (x, from, to) => JSON.parse(JSON.stringify(x).replaceAll(from, to));

  /** What pronouns in a noun phrase stand for while a clause is being read. */
  let cur = null;
  const at = (env) => { cur = env; };
  const REF = { self: '@self', chosen0: '@chosen0', chosen1: '@chosen1', chosen2: '@chosen2', subject: '@subject', attachedTo: '@host', paid: '@paid' };
  /** The object words such as "it" or "enchanted creature" stand for, as the end of a relation. */
  function ref(words) {
    if (words === '~') return !cur || cur.permanent || !cur.targets ? '@self' : null;
    if (/^(?:enchanted|equipped) (?:creature|permanent|land|artifact)$/.test(words)) return '@host';
    if (!/^(?:it|that creature|that permanent|that land|that artifact|that player)$/.test(words)) return null;
    if (!cur) return words === 'it' ? '@self' : null;
    if (cur.itKind !== 'perm') return null;
    if (/^that /.test(words) && cur.it === 'self' && !cur.selfToo) return cur.evIt === 'subject' ? '@subject' : null;
    return REF[cur.it] ?? null;
  }

  // --- noun phrases -----------------------------------------------------------
  const TAILS = [
    [/ that (?:are|is|'s) goaded$/, () => ({ goad: true })],
    [/ (?:blocking or blocked by|that blocked or was blocked by|that's blocking or blocked by) (.+)$/, (m) => rel('foughtWith', m[1])],
    [/ (?:that's |that are |that is )?blocking (.+)$/, (m) => rel('blocking', m[1])],
    [/ (?:that's |that are |that is )?blocked by (.+)$/, (m) => rel('blockedBy', m[1])],
    [/ (target (?:player|opponent)) controls$/, (m) => { const env = cur; if (!env?.targets || env.upTo) return null; const kept = [env.it, env.itKind]; const p = h.player(m[1], env); if (!p) return null; [env.it, env.itKind] = kept; env.who = p; return { rel: [{ is: 'controlledBy', to: `@${p}` }] }; }],
    [/ (?:that player|they|defending player|the attacking player|its controller) controls?$/, (m) => mine(m[0].trim())],
    [/ (?:that's |that are )?attacking you$/, () => ({ atk: true, ctl: 'opp' })],
    [/ (?:that's |that are )?attacking (?:one of )?your opponents?$/, () => ({ atk: true, ctl: 'you' })],
    [/ (?:that's |that are )?attacking alone$/, () => ({ solo: true })],
    [/ that (?:is|are|'s) enchanted by (?:an aura|auras) you control$/, () => null],
    [/ that (?:isn't|aren't) enchanted$/, () => ({ ench: false })],
    [/ blocking (?:or blocked by )?(~|it|that creature) this turn$/, () => null],
    [/ with power equal to its toughness$/, () => null],
    [/ that (?:has|have) been dealt damage this turn$/, () => ({ hurt: true })],
    [/ named ([a-z' ,-]+)$/, () => null],
    [/ that blocked (.+?) this turn$/, (m) => rel('blockedNow', m[1])],
    [/ that (?:was|were) blocked by (.+?) this turn$/, (m) => rel('blockedByNow', m[1])],
    [/ that attacked or blocked this turn$/, () => ({ foughtNow: 'any' })],
    [/ that attacked this turn$/, () => ({ foughtNow: 'attacked' })],
    [/ that blocked this turn$/, () => ({ foughtNow: 'blocked' })],
    [/ that didn't attack this turn$/, () => ({ not: { foughtNow: 'attacked' } })],
    [/ (?:that isn't|that aren't|other than) (~|enchanted creature|equipped creature|enchanted permanent)$/, (m) => rel('not', m[1])],
    [/ attached to (.+)$/, (m) => rel('attachedTo', m[1])],
    [/ (?:that shares?|sharing) a creature type with (.+)$/, (m) => rel('sharesType', m[1])],
    [/ (?:that shares?|sharing) a color with (.+)$/, (m) => rel('sharesColor', m[1])],
    [/ (?:that shares?|sharing) a (?:card |permanent )?type with (.+)$/, (m) => rel('shareCardType', m[1])],
    [/ with the same name as (.+)$/, (m) => rel('sameName', m[1])],
    [/ with power less than or equal to (~|enchanted creature|equipped creature|it|that creature)'s power$/, (m) => rel('powerUpTo', m[1])],
    [/ with power less than (~|enchanted creature|equipped creature|that creature)'s power$/, (m) => rel('powerBelow', m[1])],
    [/ with (?:lesser|less) power$/, () => (cur?.targets ? null : rel('powerBelow', '~'))],
    [/ (?:that )?enchanted player controls$/, () => ({ ctlHost: true })],
    [/ (?:enchanted (?:creature|permanent)'s controller controls)$/, () => ({ ctlHost: true })],
    [/ with flying or reach$/, () => ({ or: [{ k: 'flying' }, { k: 'reach' }] })],
    [/ without flying or reach$/, () => ({ not: { or: [{ k: 'flying' }, { k: 'reach' }] } })],
    [/ with power or toughness (\d+) or (less|greater)$/, (m) => { const w = m[2] === 'less' ? 'max' : 'min', n = Number(m[1]); return { or: [{ [`p${w}`]: n }, { [`t${w}`]: n }] }; }],
    [/ with (?:mana value|power) x$/, (m) => (cur?.hasX ? { xv: { of: / power/.test(m[0]) ? 'power' : 'mv', is: '=' } } : null)],
    [/ with (?:mana value|power) x or less$/, (m) => (cur?.hasX ? { xv: { of: / power/.test(m[0]) ? 'power' : 'mv', is: '<=' } } : null)],
  ];
  /** "Creatures that player controls". */
  function mine(words) {
    const env = cur;
    if (words.startsWith('defending player')) return !env?.targets || env.trigger ? { ctl: 'opp' } : null;
    if (words.startsWith('its controller')) return !env ? { ctlHost: true } : null;
    if (!env?.targets) return null;
    const who = env.who ?? (env.trigger ? env.eventPlayer : undefined);
    const to = { opponent: { ctl: 'opp' }, eachOpponent: { ctl: 'opp' }, defender: { ctl: 'opp' }, hostPlayer: { ctlHost: true }, triggerPlayer: { rel: [{ is: 'controlledBy', to: '@who' }] } }[who];
    if (to) return to;
    return /^chosen\d$/.test(who ?? '') ? { rel: [{ is: 'controlledBy', to: `@${who}` }] } : null;
  }
  function rel(is, words) { const to = ref(words.trim()); return to ? { rel: [{ is, to }] } : null; }
  const join = (a, b) => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) {
      if (k === 'rel' && out.rel) out.rel = [...out.rel, ...v];
      else if (out[k] !== undefined) return null;
      else out[k] = v;
    }
    return out;
  };
  const PRE = [
    [/^((?:other |another )?)unblocked attacking /, { atk: true, blkd: false }], [/^((?:other |another )?)unblocked /, { blkd: false }], [/^((?:other |another )?)blocked attacking /, { atk: true, blkd: true }],
    [/^((?:other |another )?)blocked /, { blkd: true }], [/^((?:other |another )?)goaded /, { goad: true }],
  ];
  function noun(text, opts = {}) {
    const s = text.trim();
    const depth = opts.depth ?? 0;
    if (depth > 4 || opts.zone === 'stack' || /[."]/.test(s)) return null;
    const again = (t) => h.plainNoun(t, opts.zone ? { zone: opts.zone } : {}) ?? noun(t, { ...opts, depth: depth + 1 });
    let m;
    if (!opts.zone) {
      for (const [re, fn] of TAILS) {
        if (!(m = s.match(re))) continue;
        // The rest is read first: it is only known to be about a target player when all of it makes sense.
        const q = again(s.slice(0, m.index));
        const extra = q && fn(m);
        const r = extra && join(q, extra);
        if (r) return r;
      }
      for (const [re, extra] of PRE) if ((m = s.match(re))) { const q = again(m[1] + s.slice(m[0].length)); return q && join(q, extra); }
      // "Creatures you control that are Wolves or Werewolves".
      if ((m = s.match(/^(.+?) that (?:are|is) (?:an? )?([a-z]+)(?: or (?:an? )?([a-z]+))?$/)) && singular.has(m[2]) && (!m[3] || singular.has(m[3]))) { const q = again(m[1]); return q && !q.st ? { ...q, st: [m[2], m[3]].filter(Boolean).map((x) => singular.get(x)) } : null; }
    }
    // "Clerics, Rogues, Warriors, and Wizards you control", "creature or enchantment you control": any of several descriptions.
    const tail = s.match(/ (?:you control|an opponent controls|your opponents control|you don't control|enchanted player controls|on the battlefield)$/);
    const head = tail ? s.slice(0, tail.index) : s;
    const parts = head.split(/, and\/or |, or |, and |,? and\/or | or | and |, /);
    if (parts.length > 1 && parts.length < 7 && parts.every((p) => p && !/ (?:with|without|you|that|from|other than)\b/.test(p.replace(/^(?:other|another) /, '')))) {
      const oth = /^(?:other|another) /.test(parts[0]);
      const list = parts.map((p, i) => h.plainNoun(i === 0 && oth ? p.replace(/^(?:other|another) /, '') : p.replace(/^an? /, ''), opts.zone ? { zone: opts.zone } : {}));
      // Adjectives before a list could mean every entry.
      if (list.every(Boolean) && !list.some((q, i) => i < list.length - 1 && Object.keys(q).length > 1 && !parts[i + 1].includes(' ') && !q.st)) {
        const last = tail ? h.plainNoun(`permanents${tail[0]}`) ?? noun(`permanents${tail[0]}`, { depth: depth + 1 }) : {};
        const only = (k) => list.every((q) => Object.keys(q).length === 1 && q[k]);
        if (last && !opts.zone && (only('st') || only('t'))) { const k = only('st') ? 'st' : 't'; return { [k]: list.flatMap((q) => q[k]), ...(oth ? { oth: true } : {}), ...last }; }
        if (last && !opts.zone) return { or: list, ...(oth ? { oth: true } : {}), ...last };
      }
    }
    return null;
  }

  // --- keywords ------------------------------------------------------------------
  /** Keywords that can be granted. */
  function grant(p) {
    let m;
    if (p === 'banding') return ['banding'];
    if (p === 'phasing') return ['phasing'];
    if (p === 'flanking') return null;
    if ((m = p.match(/^(?:(non)?basic )?landwalk$/))) return [param('walk', p === 'landwalk' ? {} : m[1] ? { nsup: ['basic'] } : { sup: ['basic'] })];
    if ((m = p.match(/^(legendary|snow|artifact) landwalk$/))) return [param('walk', m[1] === 'artifact' ? { all: ['artifact', 'land'] } : { sup: [m[1]] })];
    if ((m = p.match(/^snow (plains|island|swamp|mountain|forest)walk$/))) return [param('walk', { sup: ['snow'], st: [BASIC[m[1]]] })];
    if ((m = p.match(/^nonbasic (plains|island|swamp|mountain|forest)walk$/))) return [param('walk', { nsup: ['basic'], st: [BASIC[m[1]]] })];
    if ((m = p.match(/^(desert|gate|cave|locus|urza's)walk$/))) return [param('walk', { st: [singular.get(m[1]) ?? m[1]] })];
    if ((m = p.match(/^protection from (.+)$/))) { const q = proSource(m[1]); return q ? q.map((x) => param('pro', x)) : null; }
    if ((m = p.match(/^hexproof from (.+)$/))) { const q = proSource(m[1]); return q ? q.map((x) => param('hexfrom', x)) : null; }
    return null;
  }
  function proSource(t) {
    const one = {
      'spells': null, 'colored spells': null, 'creatures': [{ t: ['creature'] }], 'everything': [{}], 'legendary creatures': [{ t: ['creature'], sup: ['legendary'] }], 'non-human creatures': [{ t: ['creature'], nst: ['Human'] }],
      'monocolored': [{ mono: true }], 'nonwhite': null, 'instants': [{ t: ['instant'] }], 'sorceries': [{ t: ['sorcery'] }], 'instant': [{ t: ['instant'] }], 'planeswalkers': [{ t: ['planeswalker'] }],
    };
    if (t in one) return one[t];
    if (/ and from |, from /.test(t)) { const l = t.split(/,? and from |, from /).map(proSource); return l.every(Boolean) ? l.flat() : null; }
    const q = h.plainNoun(t);
    return q && Object.keys(q).every((k) => ['t', 'st', 'c', 'nc', 'mc', 'mono', 'cl', 'all', 'nt', 'nst', 'sup', 'nsup', 'mvmin', 'mvmax'].includes(k)) ? [q] : null;
  }

  function keyword(p, def, base) {
    const k = grant(p);
    if (k) { def.keywords.push(...k); return true; }
    void base;
    return false;
  }

  // --- conditions ------------------------------------------------------------------
  function condition(text, env) {
    const s = text.trim();
    let m;
    const free = !env || !('targets' in env);
    const selfIs = free || env.it === 'self' || s.startsWith('~');
    const me = (q) => ({ k: 'self', q: query(q) });
    if (/^it's the first combat phase of (?:the|your) turn$/.test(s)) return { k: 'firstCombat' };
    if (/^you've completed a dungeon$/.test(s)) return { k: 'dungeonDone' };
    if ((m = s.match(/^(?:~|it)(?:'s| is) (monstrous|renowned|suspected)$/)) && selfIs) return { k: 'counters', name: m[1], min: 1 };
    if ((m = s.match(/^(?:~|it) has (defender|flying|haste|trample|first strike|menace|vigilance|reach|lifelink|deathtouch|indestructible|hexproof)$/)) && selfIs) return me({ k: h.KEYWORDS[m[1]] });
    if (/^you have exactly (\d+) life$/.test(s)) { const n = Number(s.match(/\d+/)[0]); return { k: 'life', min: n, max: n }; }
    if ((m = s.match(/^you control (thirty|forty|fifty|twenty-five|fourteen|sixteen|eighteen) or more (.+)$/))) { const q = h.noun(m[2]); return q ? cnt({ ...q, ctl: 'you' }, { thirty: 30, forty: 40, fifty: 50, 'twenty-five': 25, fourteen: 14, sixteen: 16, eighteen: 18 }[m[1]]) : null; }
    if ((m = s.match(/^(?:defending player|an opponent) is poisoned$/))) return { k: 'amt', a: { n: 'poison', who: 'opponent' }, min: 1 };
    if (/^(?:defending player|an opponent) is the monarch$/.test(s)) return { k: 'isMonarch', who: 'opp' };
    if ((m = s.match(new RegExp(`^(another|an?|${N} or more)(?: other)? (.+?) (?:entered|had entered) (?:the battlefield )?under your control this turn$`))) || (m = s.match(/^you had (another) (.+?) enter (?:the battlefield )?under your control this turn$/))) {
      const q = h.noun(m.at(-1));
      return q ? cnt({ ...q, ctl: 'you', fresh: true, ...(m[1] === 'another' || / other /.test(s) ? { oth: true } : {}) }, m[2] && m.length > 3 ? num(m[2]) : 1) : null;
    }
    if ((m = s.match(/^no opponent controls (?:an? )?(.+)$/))) { const q = h.noun(m[1]); return q && !q.ctl ? cnt({ ...q, ctl: 'opp' }, undefined, 0) : null; }
    if ((m = s.match(/^you control more (.+?) than attacking player$/))) { const q = h.noun(m[1]); return q ? { k: 'more', a: { n: 'count', q: query({ ...q, ctl: 'you' }) }, b: { n: 'count', q: query({ ...q, ctl: 'opp' }) } } : null; }
    if ((m = s.match(/^defending player controls the most (.+?)(?: or is tied for the most)?$/))) { const q = h.noun(m[1]); return q ? { k: 'more', a: { n: 'count', q: query({ ...q, ctl: 'opp' }) }, b: { n: 'count', q: query({ ...q, ctl: 'you' }) }, eq: / tied /.test(s) } : null; }
    if (/^your life total is greater than your starting life total$/.test(s)) return { k: 'overStartLife', by: 1 };
    if (/^your life total is greater than or equal to your starting life total$/.test(s)) return { k: 'overStartLife', by: 0 };
    if ((m = s.match(/^your life total is at least (\d+) greater than your starting life total$/))) return { k: 'overStartLife', by: Number(m[1]) };
    if (/^(?:~|it) attacked during (?:your|its controller's) last turn$/.test(s) && selfIs) return { k: 'attackedLast', who: 'self' };
    if ((m = s.match(new RegExp(`^${N} or more creatures are blocking (?:it|~)$`))) && selfIs) return cnt({ ...C, rel: [{ is: 'blocking', to: '@self' }] }, num(m[1]));
    if (/^its controller controls (no other creatures|another creature)$/.test(s) && free) return cnt({ ...C, ctlHost: true, rel: [{ is: 'not', to: '@host' }] }, / no /.test(s) ? undefined : 1, / no /.test(s) ? 0 : undefined);
    if ((m = s.match(new RegExp(`^${N} or more (.+?) are on the battlefield$`)))) { const q = h.noun(m[2]); return q ? cnt(q, num(m[1])) : null; }
    if (/^(?:~|it) is attached to a creature$/.test(s)) return { k: 'attached' };
    if (/^enchanted creature has toxic$/.test(s)) return null;
    if ((m = s.match(/^you have at least (\d+) life more than your starting life total$/))) return { k: 'overStartLife', by: Number(m[1]) };
    if ((m = s.match(/^you control enchanted (?:creature|permanent|land|artifact)$/))) return { k: 'hostIs', who: 'you' };
    if (/^an opponent is the monarch$/.test(s)) return { k: 'isMonarch', who: 'opp' };
    if (/^enchanted player is the monarch$/.test(s)) return { k: 'isMonarch', who: 'host' };
    if (/^enchanted (?:player|opponent) is an opponent$/.test(s)) return { k: 'hostIs', who: 'opp' };
    if (/^(?:~|it) hasn't dealt damage yet$/.test(s) && selfIs) return { k: 'neverDealt' };
    if (selfIs && (m = s.match(/^(?:~|it)(?:'s| is) (blocked|unblocked|attacking alone|goaded|blocking|attacking|enchanted|equipped|face down|untapped|tapped)$/))) return me({ blocked: { blkd: true }, unblocked: { blkd: false }, 'attacking alone': { solo: true }, goaded: { goad: true }, blocking: { blk: true }, attacking: { atk: true }, enchanted: { ench: true }, equipped: { eqp: true }, 'face down': { fd: true }, untapped: { tap: false }, tapped: { tap: true } }[m[1]]);
    if (selfIs && (m = s.match(/^(?:~|it)(?:'s| is) (attacking or )?blocking (?:an? )?(.+)$/)) && !m[1]) { const q = h.noun(m[2]); return q ? cnt({ ...q, rel: [...(q.rel ?? []), { is: 'blockedBy', to: '@self' }] }, 1) : null; }
    if (selfIs && (m = s.match(/^(?:~|it)(?:'s| is) blocked by (?:an? )?(.+)$/))) { const q = h.noun(m[1]); return q ? cnt({ ...q, rel: [...(q.rel ?? []), { is: 'blocking', to: '@self' }] }, 1) : null; }
    if ((m = s.match(new RegExp(`^(?:~|it)(?:'s| is) blocked by ${N} or more creatures$`))) && selfIs) return cnt({ ...C, rel: [{ is: 'blocking', to: '@self' }] }, num(m[1]));
    if (/^(?:enchanted|equipped) creature is attacking alone$/.test(s)) return { k: 'host', q: query({ solo: true }) };
    if ((m = s.match(/^(?:~|enchanted creature|equipped creature) and at least (one|two|three) other creatures? (attack|are attacking|block|are blocking)$/))) return null;
    if ((m = s.match(new RegExp(`^at least ${N} other creatures? (?:are|is|you control are|you control is) attacking$`)))) return free ? cnt({ ...C, atk: true, oth: true }, num(m[1])) : null;
    if ((m = s.match(/^(another|an?|no other|no) (.+?) (?:is|are) (attacking|blocking|tapped)$/)) && !/^(?:creature|permanent) you control enchanted/.test(m[2])) {
      const q = h.noun((/other/.test(m[1]) ? 'other ' : '') + m[2]);
      const w = { attacking: 'atk', blocking: 'blk', tapped: 'tap' }[m[3]];
      return q && q[w] === undefined ? (/^no/.test(m[1]) ? cnt({ ...q, [w]: true }, undefined, 0) : cnt({ ...q, [w]: true }, 1)) : null;
    }
    if ((m = s.match(/^(another|an?|no other|no) (.+?) (?:is|are) on the battlefield$/))) { const q = h.noun((/other/.test(m[1]) ? 'other ' : '') + m[2]); return q ? (/^no/.test(m[1]) ? cnt(q, undefined, 0) : cnt(q, 1)) : null; }
    if ((m = s.match(/^there are no (.+?) on the battlefield$/))) { const q = h.noun(m[1]); return q ? cnt(q, undefined, 0) : null; }
    if ((m = s.match(/^there(?:'s| is| are) (?:an? |another )?(.+?) on the battlefield$/))) { const q = h.noun(m[1]); return q ? cnt(q, 1) : null; }
    if ((m = s.match(/^(you|an opponent|defending player|each player|no opponent|any player|a player) controls? (.+)$/)) && !/ than /.test(s)) {
      const who = { you: { ctl: 'you' }, 'an opponent': { ctl: 'opp' }, 'defending player': { ctl: 'opp' }, 'any player': {}, 'a player': {} }[m[1]];
      const w = m[2].match(new RegExp(`^(no|an?|another|at least ${N}|${N} or (more|fewer)|exactly ${N}) (.+)$`));
      if (who && w) {
        const q = h.noun((w[1] === 'another' ? 'other ' : '') + w[6]);
        if (q && !q.ctl) {
          const n = w[2] ?? w[3] ?? w[5];
          const [lo, hi] = w[1] === 'no' ? [undefined, 0] : /^exactly/.test(w[1]) ? [num(n), num(n)] : w[4] === 'fewer' ? [undefined, num(n)] : n ? [num(n), undefined] : [1, undefined];
          if (!(n && (m[1] === 'a player' || m[1] === 'any player'))) return cnt({ ...q, ...who }, lo, hi);
        }
      }
      if (m[1] === 'defending player' || m[1] === 'an opponent') { const more = m[2].match(/^more (.+)$/); void more; }
    }
    if ((m = s.match(/^enchanted player controls (an?|no|another) (.+)$/))) { const q = h.noun(m[2]); return q && !q.ctl ? cnt({ ...q, ctlHost: true }, m[1] === 'no' ? undefined : 1, m[1] === 'no' ? 0 : undefined) : null; }
    if ((m = s.match(/^(?:~|it) (?:attacked|blocked)( or blocked)? this turn$/)) && selfIs) return /blocked/.test(s) && !m[1] ? me({ foughtNow: 'blocked' }) : m[1] ? me({ foughtNow: 'any' }) : me({ foughtNow: 'attacked' });
    if (/^(?:~|it) didn't attack this turn$/.test(s) && selfIs) return not(me({ foughtNow: 'attacked' }));
    if ((m = s.match(/^that creature attacked this turn$/)) && env?.evIt === 'subject') return { k: 'is', of: 'subject', q: query({ foughtNow: 'attacked' }) };
    if ((m = s.match(/^you've (?:lost|gained) (\d+) or more life this turn$/))) return { k: 'turn', f: /lost/.test(s) ? 'lost' : 'gained', who: 'you', min: Number(m[1]) };
    if ((m = s.match(/^(?:~'s|its) (power|toughness) is (?:exactly )?(\d+)(?: or (less|greater))?$/)) && selfIs) { const k = m[1][0], n = Number(m[2]); return me(m[3] === 'less' ? { [`${k}max`]: n } : m[3] ? { [`${k}min`]: n } : { [`${k}min`]: n, [`${k}max`]: n }); }
    if ((m = s.match(/^(?:~|it)(?:'s not| is not| isn't) attacking or blocking$/)) && selfIs) return { k: 'and', all: [not(me({ atk: true })), not(me({ blk: true }))] };
    if ((m = s.match(/^(?:~|it)(?:'s not | is not | isn't )(.+)$/)) && selfIs) { const c = condition(`~ is ${m[1]}`, env); return c ? not(c) : null; }
    if ((m = s.match(/^(.+?),? and (.+)$/)) && /^(?:you|an?|it|~|there|enchanted|equipped|no)\b/.test(m[2])) { const a = h.condition(m[1], env), b = a && h.condition(m[2], env); if (b) return { k: 'and', all: [a, b] }; }
    return null;
  }

  // --- static abilities ----------------------------------------------------------------
  /** Something a creature can't do or is made to do, with a description. */
  function restriction(s) {
    let m;
    const F = {
      "can't be blocked except by creatures with flying or reach": () => [param('onlyBy', { or: [{ k: 'flying' }, { k: 'reach' }] })], 'can block only creatures with flying or reach': () => null,
      'can attack only alone': () => ['attacksAlone'], 'can only attack alone': () => ['attacksAlone'], "can't be regenerated": () => ['cantRegen'],
      'can block any number of creatures': () => ['moreBlocks:99'], 'can block an additional creature each combat': () => ['moreBlocks:1'], 'can block an additional creature': () => ['moreBlocks:1'],
      "can't be blocked except by two or more creatures": () => ['menace'], 'attacks or blocks each combat if able': () => ['mustAttack', 'mustBlock'], 'attack or block each combat if able': () => ['mustAttack', 'mustBlock'],
      "can't be sacrificed": () => ['cantSacrifice'],
      "can't attack unless at least two other creatures attack": () => [param('attackWith', { q: C, n: 2 })], "can't attack unless a creature with greater power also attacks": () => [param('attackWith', { q: { ...C, pcmp: 'gt' }, n: 1 })],
      "can't block unless a creature with greater power also blocks": () => [param('blockWith', { q: { ...C, pcmp: 'gt' }, n: 1 })], "can't block unless at least two other creatures block": () => [param('blockWith', { q: C, n: 2 })],
      "can't be the target of spells": () => null, 'is goaded': () => ['mustAttack', 'goaded:you'], 'are goaded': () => ['mustAttack', 'goaded:you'],
      "can't attack or block, and its activated abilities can't be activated": () => ['cantAttack', 'cantBlock', 'noActivate'],
    };
    if (F[s]) return F[s]();
    if ((m = s.match(/^can't (attack|block) unless an? (.+?) also (?:attacks|blocks)$/))) { const q = h.noun(m[2].replace(/ creature$/, '') + ' creature'); return q ? [param(`${m[1]}With`, { q, n: 1 })] : null; }
    if (/^can block an additional ninety-nine creatures each combat$/.test(s)) return ['moreBlocks:99'];
    if ((m = s.match(new RegExp(`^can block (?:up to )?(?:an additional ${N}|${N} additional) creatures(?: each combat)?$`)))) return [param('moreBlocks', num(m[1] ?? m[2]))];
    if ((m = s.match(new RegExp(`^can block an additional ${N} creatures each combat$`)))) return [param('moreBlocks', num(m[1]))];
    if ((m = s.match(new RegExp(`^can't be blocked except by ${N} or more creatures$`)))) return [`minBlockers:${num(m[1])}`];
    if ((m = s.match(new RegExp(`^can't be blocked by more than ${N} creatures$`)))) return [`maxBlockers:${num(m[1])}`];
    if (/^can't be blocked except by (?:six|four|five) or more creatures$/.test(s)) return [`minBlockers:${num(s.match(/by (\w+)/)[1])}`];
    if ((m = s.match(/^can't block or be blocked by (.+)$/))) { const q = h.noun(m[1]); return q ? [param('cantBlock', q), param('notBy', q)] : null; }
    if ((m = s.match(/^can't be blocked by creatures with (.+?) and\/or (.+)$/))) { const a = h.noun(`creatures with ${m[1]}`), b = h.noun(m[2]); return a && b ? [param('notBy', a), param('notBy', b)] : null; }
    if ((m = s.match(/^can't be blocked by (white|blue|black|red|green) and\/or (white|blue|black|red|green) creatures$/))) return [param('notBy', { c: [COLORS[m[1]], COLORS[m[2]]], ...C })];
    if ((m = s.match(/^can't be blocked by (.+)$/))) {
      const l = m[1].split(/,? (?:or|and|and\/or) by /).map((x) => h.noun(x));
      if (l.every(Boolean)) return l.map((q) => param('notBy', q));
      return null;
    }
    if ((m = s.match(/^can't be blocked except by (.+)$/))) {
      const parts = m[1].split(/ and\/or | or /);
      const l = [h.noun(m[1])];
      if (l[0]) return [param('onlyBy', l[0])];
      const two = parts.map((x, i) => h.noun(i && /^creatures? /.test(parts[0]) && /^with /.test(x) ? `creatures ${x}` : x));
      return two.every(Boolean) ? [param('onlyBy', { or: two })] : null;
    }
    if ((m = s.match(/^can block only (.+)$/))) { const q = h.noun(m[1]); return q ? [param('cantBlock', { not: q })] : null; }
    if ((m = s.match(/^can't block (.+)$/)) && !/ unless | if |alone/.test(s)) { const q = h.noun(m[1]); return q ? [param('cantBlock', q)] : null; }
    if ((m = s.match(/^can't be the target of (.+)$/))) return targeting(m[1]);
    if ((m = s.match(/^can't have (?:more than )?(.+)$/))) return null;
    return null;
  }
  /** "spells", "Aura spells", "black or red spells", "abilities": only what the engine can tell apart. */
  function targeting(t) {
    let m;
    const opp = t.match(/^(.+?) your opponents control$/);
    const s = opp ? opp[1] : t;
    const k = opp ? 'hexfrom' : 'shroudfrom';
    if ((m = s.match(/^(white|blue|black|red|green)(?: or (white|blue|black|red|green))? spells or abilities from \1(?: or \2)? sources$/))) return [param(k, { c: [COLORS[m[1]], m[2] && COLORS[m[2]]].filter(Boolean) })];
    if ((m = s.match(/^(white|blue|black|red|green) or (white|blue|black|red|green) spells$/))) return null;
    return null;
  }

  function verbs(s, base) {
    let m;
    const kw = (k) => [{ kind: 'bonus', power: 0, toughness: 0, keywords: k }];
    const r = restriction(s);
    if (r) return kw(r);
    const plain = {
      'attack each combat if able': ['mustAttack'], 'attacks each combat if able': ['mustAttack'], 'attacks each turn if able': ['mustAttack'], 'blocks each combat if able': ['mustBlock'], "don't untap during their controllers' untap steps": ['doesntUntap'],
      "doesn't untap during its controller's untap step": ['doesntUntap'], "don't untap during their controller's untap step": ['doesntUntap'], 'must be blocked if able': ['mustBeBlocked'],
    }[s];
    if (plain) return kw(plain);
    if (/^phases? out$/.test(s)) return null;
    void base; void m;
    return null;
  }

  /** Rules for players and for things that don't name a subject first. */
  function rule(s, base) {
    let m;
    const r = (rule_, who, o = {}) => [{ kind: 'rule', rule: rule_, who, ...o }];
    if (/^you may choose not to untap ~ during your untap step$/.test(s)) return [bonus('self', ['mayStayTapped'])];
    if ((m = s.match(/^you may choose not to untap (.+?) during your untap step$/))) { const q = h.noun(m[1]); return q ? [bonus(query({ ...q, ctl: 'you' }), ['mayStayTapped'])] : null; }
    if ((m = s.match(/^no more than (one|two|three) creatures? can (attack|block) each combat$/))) return r(m[2] === 'attack' ? 'maxAttackers' : 'maxBlockers', 'any', { n: num(m[1]) });
    if ((m = s.match(/^(enchanted creature|~) can't (attack|block|attack or block) unless (?:its controller pays|you pay) \{(\d+)\}$/))) {
      const q = query({ rel: [{ is: 'is', to: m[1] === '~' ? '@self' : '@host' }] });
      return [...(/attack/.test(m[2]) ? r('attackTax', 'any', { n: Number(m[3]), q }) : []), ...(/block/.test(m[2]) ? r('blockTax', 'any', { n: Number(m[3]), q }) : [])];
    }
    if ((m = s.match(/^(.*?creatures(?: .+?)?) can't (attack|block)(?: (creatures you control))? unless their controller pays (?:\{(\d+)\}|(\d+) life) for each (?:(?:attacking|blocking) creature they control|of those creatures|creature they control that's (?:attacking|blocking))$/))) {
      const q = h.noun(m[1]);
      return q ? r(`${m[2]}Tax`, 'any', { n: Number(m[4] ?? m[5]), ...(m[5] ? { life: true } : {}), q: query(q), ...(m[3] ? { vs: query({ ...C, ctl: 'you' }) } : {}) }) : null;
    }
    if ((m = s.match(/^creatures can't attack you or planeswalkers you control unless their controller pays \{x\} for each of those creatures, where x is (.+)$/))) { const per = h.amount(m[1], { static: true }); return per && per.n !== 'x' ? r('attackTax', 'opp', { n: 1, per }) : null; }
    if ((m = s.match(/^creatures can't attack you or planeswalkers you control unless their controller pays (\d+) life for each of those creatures$/))) return r('attackTax', 'opp', { n: Number(m[1]), life: true });
    if ((m = s.match(/^enchanted player can't (gain life|cast more than one spell each turn|play lands)$/)) && base?.onPlayer !== undefined) return r({ g: 'cantGain', c: 'maxSpells', p: 'cantPlayLand' }[m[1][0]], 'any', { ...(m[1][0] === 'c' ? { n: 1 } : {}), host: true });
    if (/^players can't lose the game or win the game$/.test(s)) return [...r('cantLose', 'any'), ...r('cantWin', 'any')];
    if (/^you can't win the game and your opponents can't lose the game$/.test(s)) return [...r('cantWin', 'you'), ...r('cantLose', 'opp')];
    if ((m = s.match(/^you(?:,|( and)) (.+?) have (hexproof|shroud)$/))) { const t = m[2].replace(/^planeswalkers you control, and /, 'planeswalkers you control and ').split(/ and /); const l = t.map((x) => (x === '~' ? 'self' : h.noun(x))); return l.every(Boolean) ? [...r(m[3], 'you'), ...l.map((q) => bonus(q === 'self' ? 'self' : query(q), [m[3]]))] : null; }
    if ((m = s.match(/^all (walls|creatures with flying|creatures) able to block (~|enchanted creature) do so$/)) && m[1] === 'creatures') return [bonus(m[2] === '~' ? 'self' : 'attached', ['lure'])];
    if ((m = s.match(/^you control enchanted .+$/))) return [{ kind: 'control' }];
    if ((m = s.match(/^((?:.+ )?creatures?(?: .+)?|walls|[a-z]+s) can't attack you( or planeswalkers you control)?$/))) {
      const q = h.noun(m[1].replace(/ your opponents control$/, ''));
      return q && !q.ctl ? r('noAttackYou', 'opp', { ...(m[1] === 'creatures' || m[1] === 'creatures your opponents control' ? {} : { q: query(q) }), ...(m[2] ? { walkers: true } : {}) }) : null;
    }
    if ((m = s.match(new RegExp(`^(?:no|not) more than ${N} creatures? can attack(?: you)?(?: each (?:combat|turn))?$`)))) return / you/.test(s) ? r('maxAttackers', 'opp', { n: num(m[1]) }) : / each turn/.test(s) ? null : r('maxAttackers', 'any', { n: num(m[1]) });
    if ((m = s.match(new RegExp(`^(players|your opponents|you|each player|each opponent|enchanted player) can't untap more than ${N} (.+?) during (?:their|your) untap steps?$`)))) {
      const q = h.noun(m[3]);
      return q && m[1] !== 'enchanted player' ? r('untapLimit', { players: 'any', 'each player': 'any', you: 'you' }[m[1]] ?? 'opp', { n: num(m[2]), q: query(q) }) : null;
    }
    if ((m = s.match(/^(players|each player|each opponent|your opponents) skips? their untap steps?$/)) || (m = s.match(/^skip (your) untap step$/))) return r('skipUntap', { your: 'you', players: 'any', 'each player': 'any' }[m[1]] ?? 'opp');
    if (/^players skip their upkeep steps$/.test(s)) return r('skipUpkeep', 'any');
    if (/^you don't lose the game for having 0 or less life$/.test(s)) return r('zeroLife', 'you');
    if (/^you can't win the game$/.test(s)) return r('cantWin', 'you');
    if (/^your opponents can't win the game$/.test(s)) return r('cantWin', 'opp');
    if (/^you can't lose the game$/.test(s)) return r('zeroLife', 'you').slice(1).concat(null).filter(Boolean).length ? null : null;
    if (/^damage doesn't cause you to lose life$/.test(s)) return r('damageNoLoss', 'you');
    if ((m = s.match(/^you have protection from (.+)$/))) { if (m[1] === 'everything') return r('proPlayer', 'you'); const c = COLORS[m[1]] ? [{ c: [COLORS[m[1]]] }] : proSource(m[1]); return c?.length === 1 ? r('proPlayer', 'you', { q: query(c[0]) }) : null; }
    if ((m = s.match(/^((?:\w+ )?(?:creatures|artifacts|lands|permanents)(?: .+)?) enter untapped$/))) { const q = h.noun(m[1]); return q ? [{ kind: 'replace', on: 'enter', to: [query(q)], untapped: true }] : null; }
    if ((m = s.match(/^((?:.+ )?creatures?(?: .+)?) can't attack you(?: or planeswalkers you control)? unless their controller pays \{(\d+)\} for each of those creatures$/)) || (m = s.match(/^((?:.+ )?creatures) can't attack you(?: or planeswalkers you control)? unless their controller pays \{(\d+)\} for each creature they control that's attacking you$/))) { const q = m[1] === 'creatures' ? {} : h.noun(m[1]); return q ? r('attackTax', 'opp', { n: Number(m[2]), ...(Object.keys(q).length ? { q: query(q) } : {}) }) : null; }
    if ((m = s.match(/^(?:creatures|permanents) can't phase out$/))) return null;
    if ((m = s.match(/^((?:.+ )?creatures(?: .+)?) with power less than (~|enchanted creature|equipped creature)'s power can't block it$/))) { const q = h.noun(m[1]); return q ? [bonus(m[2] === '~' ? 'self' : 'attached', [param('notBy', { ...q, pcmp: 'lt' })])] : null; }
    void base;
    return null;
  }

  function line(text, bullets, base, def) {
    if (bullets.length || base.spell) return false;
    const bare = text.replace(/\.$/, '');
    const add = (list) => { (def.static ??= []).push(...list); return true; };
    let m;
    // "Flying, protection from Vampires, from Werewolves, and from Zombies".
    const words = bare.split(/[,;] (?!(?:and )?from )/);
    if (/protection from|hexproof from/.test(bare) && !/ (?:has|have|gains?) /.test(bare)) {
      const kws = words.map((w) => (h.KEYWORDS[w] ? [h.KEYWORDS[w]] : h.keywordList(w.replace(/,? and from /g, ' and from ')) ?? grant(w)));
      if (kws.every(Boolean)) { def.keywords.push(...kws.flat()); return true; }
    }
    if ((m = bare.match(/^enchanted (?:land|mountain|forest|plains|island|swamp) is an? (\d+)\/(\d+) (.+?) creature(?: with (.+?))?(?:\. it's still a land| that's still a land)$/)) && base.attaches) {
      const ch = h.fixed().becoming(`a ${m[1]}/${m[2]} ${m[3]} creature in addition to its other types`);
      const kws = m[4] ? h.keywordList(m[4]) : [];
      return ch && kws ? add([{ kind: 'change', to: 'attached', ...ch }, ...(kws.length ? [bonus('attached', kws)] : [])]) : false;
    }
    if ((m = bare.match(/^(enchanted creature .+?),? and can't attack you( or planeswalkers you control)?$/)) && base.attaches) {
      const st = h.fixed().sentences(m[1].replace(/,? (has [a-z ]+)$/, ' and $1'), { ...base });
      return st ? add([...st.statics, { kind: 'rule', rule: 'noAttackYou', who: 'any', q: query({ rel: [{ is: 'is', to: '@host' }] }), ...(m[2] ? { walkers: true } : {}) }]) : false;
    }
    if (/^~ enters tapped and doesn't untap during your untap step$/.test(bare)) { def.entersTapped = true; def.keywords.push('doesntUntap'); return true; }
    if ((m = bare.match(/^~ (doesn't untap during your untap step|can't attack) if (.+)$/))) { const c = h.condition(m[2], {}); return c ? add([bonus('self', m[1].startsWith('d') ? ['doesntUntap'] : ['cantAttack'], { if: c })]) : false; }
    // "~ gets +1/+1 as long as A, has flying as long as B, and has trample as long as C".
    if (/ as long as .+, .+ as long as /.test(bare) && !/"/.test(bare)) {
      const subj = bare.match(/^(~|enchanted creature|equipped creature) (.+)$/);
      const parts = subj?.[2].split(/,? and (?=(?:has|gets|\w+(?: \w+)?) as long as|(?:has|gets) .+ as long as)|, /);
      const out = [];
      let verb = '';
      for (const p of parts ?? []) {
        const v = p.match(/^(has|gets) /)?.[1];
        if (v) verb = v;
        const st = h.fixed().sentences(`${subj[1]} ${v ? p : `${verb} ${p}`}`, { ...base });
        if (!st) { out.length = 0; break; }
        out.push(...st.statics);
      }
      if (out.length) return add(out);
    }
    if ((m = bare.match(/^(.+?) (can't attack(?: or block)?|can't block) unless (.+)$/))) {
      // "Unless defending player controls an Island": the defending player is the other one whenever it could attack.
      const c = h.condition(m[3], {});
      const to = c && h.fixed().subject(m[1], { ...base });
      if (to && !/blocked|attacking alone/.test(m[3]) && !(to !== 'self' && /"self"/.test(JSON.stringify(c)))) return add([bonus(to, h.fixed().verbs(m[2], [], base)[0].keywords, { if: not(c) })]);
    }
    if ((m = bare.match(/^you control enchanted (?:creature|permanent|artifact|land)\. (.+)$/)) && base.attaches && !base.equipment) { const st = h.fixed().sentences(m[1], base); return st ? add([{ kind: 'control' }, ...st.statics]) : false; }
    return false;
  }

  /** What an Aura can be attached to, when that isn't a plain description of permanents. */
  function enchant(t, base) {
    if (t === 'player') { base.onPlayer = true; return 'player'; }
    if (t === 'opponent') { base.onPlayer = true; return 'opponent'; }
    return null;
  }

  // --- triggers ----------------------------------------------------------------------------
  function event(text, base) {
    const s = text.trim();
    let m;
    const HOST = '(?:enchanted player|enchanted opponent)';
    if ((m = s.match(new RegExp(`^the beginning of ${HOST}'s (upkeep|draw step|end step|first main phase|precombat main phase)$`)))) return [{ on: { upkeep: 'upkeep', 'draw step': 'drawStep', 'end step': 'endStep' }[m[1]] ?? 'main1', player: 'host', eventPlayer: 'hostPlayer', it: 'self' }];
    if ((m = s.match(/^the beginning of the upkeep of enchanted (?:creature|permanent|land|artifact|enchantment)'s controller$/)) || (m = s.match(/^the beginning of enchanted (?:creature|permanent|land|artifact|enchantment)'s controller's (upkeep|draw step|end step)$/))) return [{ on: { 'draw step': 'drawStep', 'end step': 'endStep' }[m[1]] ?? 'upkeep', player: 'host', eventPlayer: 'triggerPlayer', it: 'self' }];
    if (new RegExp(`^${HOST} is attacked$`).test(s)) return [{ on: 'youAttack', player: 'rival', atPlayer: true, env: { attacked: true } }];
    if ((m = s.match(new RegExp(`^${HOST} (casts a spell|draws a card|loses life|gains life|discards a card)$`)))) return [{ on: { 'casts a spell': 'cast', 'draws a card': 'draw', 'loses life': 'loseLife', 'gains life': 'gainLife', 'discards a card': 'discard' }[m[1]], player: 'host', eventPlayer: 'hostPlayer', ...(/life/.test(m[1]) ? { eventAmount: true } : {}), ...(m[1] === 'casts a spell' ? { spell: true } : {}) }];
    // "One of your opponents" is attacked only by your own creatures.
    if ((m = s.match(/^(an?|another) (.+?) attacks (?:one of your opponents|an opponent|a player)( or a planeswalker (?:they|that player|an opponent) controls?)?$/)) || (m = s.match(/^(an?|another) (.+?) attacks (enchanted player)$/))) {
      const host = m[3] === 'enchanted player';
      if (/a player/.test(s) && !/ you control$/.test(m[2])) return null;
      const q = h.noun((m[1] === 'another' ? 'other ' : '') + m[2]);
      if (!q || (!host && q.ctl === 'opp')) return null;
      return [{ on: 'attacks', who: query(host ? { ...q, ctlHost: false } : { ...q, ctl: 'you' }), it: 'subject', eventPlayer: host ? 'hostPlayer' : 'opponent', ...(m[3] && !host ? {} : { atPlayer: true }) }];
    }
    if ((m = s.match(/^~ attacks (?:a player|an opponent)$/))) return [{ on: 'attacks', who: 'self', it: 'self', atPlayer: true, eventPlayer: 'opponent' }];
    if (/^you attack (?:a player|an opponent)$/.test(s)) return [{ on: 'youAttack', atPlayer: true, eventPlayer: 'opponent' }];
    if (/^you attack enchanted player$/.test(s)) return [{ on: 'youAttack', player: 'you', atPlayer: true, eventPlayer: 'hostPlayer', cond: { k: 'hostIs', who: 'opp' } }];
    if (/^a player attacks enchanted player with one or more creatures$/.test(s)) return [{ on: 'youAttack', player: 'rival', atPlayer: true, eventPlayer: 'triggerPlayer' }];
    if ((m = s.match(/^~ attacks (alone|for the first time each turn)$/)) && m[1] !== 'alone') return null;
    if ((m = s.match(/^~ blocks or becomes blocked by (one or more|an?) (.+)$/)) && m[1] !== 'one or more') return null;
    if ((m = s.match(/^~ (blocks|blocks or becomes blocked by|becomes blocked by) one or more (.+)$/))) {
      const q = h.noun(m[2]);
      if (!q) return null;
      const w = (on, is) => ({ on, who: 'self', it: 'self', def: { when: cnt({ ...q, rel: [{ is, to: '@self' }] }, 1) } });
      return [...(/^blocks/.test(m[1]) ? [w('blocks', 'blockedBy')] : []), ...(/becomes/.test(m[1]) ? [w('becomesBlocked', 'blocking')] : [])];
    }
    if ((m = s.match(/^~ blocks (two|three) or more creatures$/))) return [{ on: 'blocks', who: 'self', it: 'self', def: { when: cnt({ ...C, rel: [{ is: 'blockedBy', to: '@self' }] }, num(m[1])) } }];
    if ((m = s.match(/^enchanted (?:player|opponent) casts an? (.+ spell)$/))) { const q = h.fixedSpell(m[1]); return q ? [{ on: 'cast', player: 'host', who: query(q), eventPlayer: 'hostPlayer', spell: true }] : null; }
    if ((m = s.match(/^an? (.+?) enchanted player controls (enters|dies|attacks)$/))) { const q = h.noun(m[1]); return q ? [{ on: m[2], who: query({ ...q, ctlHost: true }), it: 'subject', eventPlayer: 'hostPlayer', ...(m[2] === 'dies' ? { subjectGone: true } : {}) }] : null; }
    if (/^a creature deals combat damage to enchanted player$/.test(s)) return [{ on: 'combatDamagePlayer', who: query(C), player: 'host', it: 'subject', eventPlayer: 'hostPlayer', eventAmount: true }];
    void base;
    return null;
  }

  // --- effects -------------------------------------------------------------------------------
  /** How long: [the text without it, `how` it holds]. */
  function holding(s) {
    let m;
    const HOW = [
      [/,? for as long as you control ~ and ~ remains tapped$/, 'controlledTapped'], [/,? for as long as you control ~ and it remains tapped$/, 'controlledTapped'],
      [/,? for as long as you control ~$/, 'controlled'], [/,? as long as you control ~$/, 'controlled'],
      [/,? for as long as (?:~|it) remains on the battlefield$/, 'here'], [/,? until ~ leaves the battlefield$/, 'here'],
      [/,? for as long as ~ remains tapped$/, 'tapped'],
      [/,? for as long as ~ (?:remains attached to it|is attached to it|remains attached to that creature|is attached to that creature)$/, 'attached'],
      [/,? for as long as (?:that creature|it|that permanent) is enchanted$/, 'enchanted'],
      [/,? for as long as you control (?:that creature|it|that permanent)$/, 'theirs'],
    ];
    for (const [re, how] of HOW) if ((m = s.match(re))) return [s.slice(0, m.index), how];
    return null;
  }
  const perms = (t, env) => { const o = h.obj(t, env); return o && !/^(?:mem)$/.test(o) ? o : o; };

  function clause(s, env) {
    at(env);
    let m;
    const before = h.snapshot(env);
    const back = () => { h.restore(env, before); at(env); return null; };
    const who = (t) => h.player(t, env);
    // --- control ---------------------------------------------------------------
    const held = env.permanent ? holding(s) : null;
    if (held) {
      const [t, how] = held;
      if ((m = t.match(/^(?:you )?gain control of (.+)$/))) { const o = perms(m[1], env); return o ? [{ kind: 'takeControl', target: o, how }] : back(); }
      if ((m = t.match(/^(target opponent|an opponent|that player) gains control of (.+)$/))) { const p = m[1] === 'an opponent' ? 'opponent' : who(m[1]); const o = p && perms(m[2], env); return o ? [{ kind: 'takeControl', target: o, to: p, how }] : back(); }
      if ((m = t.match(/^(.+?) phases? out$/))) { const o = perms(m[1], env); return o ? [{ kind: 'phaseOut', target: o, how }] : back(); }
      if ((m = t.match(/^(.+?) is goaded$/))) { const o = perms(m[1], env); return o ? [{ kind: 'goad', target: o, how }] : back(); }
      const e = temp(t, env);
      if (e) return [{ kind: 'whileHeld', how, ...e }];
      back();
      const c = changing(t, env);
      return c ? [{ kind: 'changeWhile', how, ...c }] : back();
    }
    if ((m = s.match(/^(?:you )?gain control of (.+?)( until end of turn)?$/))) { const o = perms(m[1], env); if (o?.startsWith('q:')) { env.it = 'mem'; env.itKind = 'perm'; } return o && o !== 'self' ? [{ kind: 'takeControl', target: o, ...(o.startsWith('q:') ? { note: true } : {}), ...(m[2] ? { until: 'endOfTurn' } : {}) }] : back(); }
    if ((m = s.match(/^(.+?) gains control of (.+?)( until end of turn)?$/)) || (m = s.match(/^(?:you )?(?:give|have) (target opponent|an opponent|target player) (?:gain )?control of (.+?)( until end of turn)?$/))) {
      const p = m[1] === 'an opponent' ? 'opponent' : who(m[1]);
      const kept = env.it, kk = env.itKind;
      if (p && env.itKind === 'player' && before.itKind === 'perm') { env.it = before.it; env.itKind = 'perm'; }
      const o = p && perms(m[2], env);
      void kept; void kk;
      return o ? [{ kind: 'takeControl', target: o, to: p, ...(m[3] ? { until: 'endOfTurn' } : {}) }] : back();
    }
    if (/^each player gains control of all permanents they own$/.test(s)) return [{ kind: 'ownersControl', q: query({}) }];
    if ((m = s.match(/^each player gains control of (?:all|each) (.+?) (?:that )?they own$/))) { const q = h.noun(m[1]); return q ? [{ kind: 'ownersControl', q: query(q) }] : back(); }
    if ((m = s.match(/^exchange control of (.+)$/))) {
      let two;
      if ((two = m[1].match(/^(.+?) and (.+)$/))) {
        const a = perms(two[1], env);
        const b = a && (/^(?:another )?target /.test(two[2]) || two[2] === '~' ? perms(two[2], env) : null);
        if (b) return [{ kind: 'exchangeControl', a, b }];
        back();
      }
      if ((two = m[1].match(/^two target (.+?)(?: controlled by different players)?$/)) && !env.targets.length) {
        const q = h.noun(two[1]);
        if (q && !q.ctl) { addTarget(env, query({ ...q, ctl: 'you' })); addTarget(env, query({ ...q, ctl: 'opp' })); return / controlled by different players$/.test(m[1]) ? [{ kind: 'exchangeControl', a: 'chosen0', b: 'chosen1' }] : back(); }
      }
      return back();
    }
    // --- goad and forced combat -----------------------------------------------------
    if ((m = s.match(/^goad (.+)$/))) { const o = perms(m[1], env); return o ? [{ kind: 'goad', target: o }] : back(); }
    if ((m = s.match(/^(.+?) (?:is|are) goaded$/)) && !/^(?:enchanted|equipped)/.test(s)) { const o = perms(m[1], env); return o ? [{ kind: 'goad', target: o }] : back(); }
    if ((m = s.match(/^(.+?) blocks? (~|it|that creature|enchanted creature|equipped creature) this (?:turn|combat) if able$/))) {
      const a = m[2] === '~' ? (env.permanent ? 'self' : null) : m[2] === 'it' || m[2] === 'that creature' ? (env.itKind === 'perm' ? env.it : null) : 'attachedTo';
      const o = a && perms(m[1], env);
      return o ? [{ kind: 'mustBlockIt', target: o, ...(a === 'self' ? {} : { attacker: a }) }] : back();
    }
    if ((m = s.match(/^(.+?) becomes? blocked$/))) { const o = perms(m[1], env); return o ? [{ kind: 'becomeBlocked', target: o }] : back(); }
    // "Can't be blocked this turn except by Walls".
    if ((m = s.match(/^(.+?) can't be blocked this (turn|combat) (except by .+|by .+)$/))) { const e = temp(`${m[1]} can't be blocked ${m[3]}`, env); return e ? [{ kind: 'pump', ...e }] : back(); }
    if ((m = s.match(/^((?:.+ )?creatures(?: .+)?) can't block (~|it|that creature|target creature) this turn$/))) { const a = perms(m[2], env); const q = a && h.noun(m[1]); return q ? pump(a, [param('notBy', q)]) : back(); }
    if ((m = s.match(/^(.+?) attacks? this (?:turn|combat) if able$/))) { const o = perms(m[1], env); return o ? pump(o, ['mustAttack']) : back(); }
    if ((m = s.match(/^(.+?) gains? your choice of (.+?)(?: until end of turn)$/)) || (m = s.match(/^until end of turn, (.+?) gains? your choice of (.+)$/))) {
      const o = perms(m[1], env);
      const list = o && m[2].split(/,? or |, /).map((x) => (x === 'landwalk of your choice' ? null : h.keywordList(x)));
      return list && list.length > 1 && list.every(Boolean) ? [{ kind: 'choose', prompt: 'Choose an ability', options: list.map((k, i) => ({ text: m[2].split(/,? or |, /)[i], effects: pump(o, k) })) }] : back();
    }
    if ((m = s.match(/^(.+?) gets? ([+-]\d+)\/([+-]\d+) and gains? your choice of (.+?) until end of turn$/))) {
      const o = perms(m[1], env);
      const words = m[4].split(/,? or |, /), list = words.map((x) => h.keywordList(x));
      return o && list.length > 1 && list.every(Boolean) ? [{ kind: 'pump', target: o, power: Number(m[2]), toughness: Number(m[3]) }, { kind: 'choose', prompt: 'Choose an ability', options: list.map((k, i) => ({ text: words[i], effects: pump(o, k) })) }] : back();
    }
    if ((m = s.match(/^(.+?) loses? (.+?) until end of turn$/)) && !/ or |abilities/.test(m[2])) {
      const o = perms(m[1], env);
      const kws = o && h.keywordList(m[2]);
      return kws ? [{ kind: 'change', target: o, change: { lose: kws } }] : back();
    }
    // --- phasing -----------------------------------------------------------------------
    if ((m = s.match(/^(.+?) phases? out$/))) { const o = perms(m[1], env); return o ? [{ kind: 'phaseOut', target: o }] : back(); }
    if (/^all phased-out creatures phase in and all creatures with phasing phase out$|^simultaneously, all phased-out creatures phase in and all creatures with phasing phase out$/.test(s)) return [{ kind: 'phaseSwap' }];
    // --- turns and phases ----------------------------------------------------------------
    if (/^there is an additional combat phase after this phase$|^after this phase, there is an additional combat phase$|^after this combat phase, there is an additional combat phase$|^there's an additional combat phase after this phase$|^after this (?:main )?phase, there's an additional combat phase$|^you get an additional combat phase after this phase$/.test(s)) return [{ kind: 'extraPhases', add: ['combat'] }];
    if (/^(?:after this (?:main |combat )?phase, )?there(?: is|'s) an additional combat phase(?: after this (?:one|phase|main phase))? followed by an additional main phase$|^after this (?:main |combat )?phase, there is an additional combat phase followed by an additional main phase$/.test(s)) return [{ kind: 'extraPhases', add: ['combat', 'main'] }];
    if ((m = s.match(/^after this (?:main |combat )?phase, there are (two|three) additional combat phases$/))) return [{ kind: 'extraPhases', add: Array(num(m[1])).fill('combat') }];
    if ((m = s.match(/^(?:(.+?) skips?|skip) (?:their|your|his or her) next (untap step|turn|combat phase)$/)) || (m = s.match(/^(?:(.+?) skips?|skip) all combat phases of (?:their|your|his or her) next (turn)$/))) {
      const p = m[1] ? who(m[1]) : 'you';
      return p ? [{ kind: 'skipNext', player: p, what: / all combat /.test(s) ? 'combats' : { 'untap step': 'untap', turn: 'turn', 'combat phase': 'combat' }[m[2]] }] : back();
    }
    if ((m = s.match(new RegExp(`^(?:you )?skip your next ${N} turns$`)))) return [{ kind: 'skipNext', player: 'you', what: 'turn', count: num(m[1]) }];
    // --- the end of the game -------------------------------------------------------------------
    if ((m = s.match(/^(.+?) wins? the game$/))) { const p = who(m[1]); return p ? [{ kind: 'winGame', player: p }] : back(); }
    if ((m = s.match(/^(.+?) loses? the game$/))) { const p = who(m[1]); return p ? [{ kind: 'loseGame', player: p }] : back(); }
    // --- life ------------------------------------------------------------------------------------
    if (/^exchange life totals with target (player|opponent)$/.test(s) || /^you and target opponent exchange life totals$/.test(s)) { const p = who(`target ${/opponent/.test(s) ? 'opponent' : 'player'}`); return p ? [{ kind: 'lifeSwap', a: 'you', b: p }] : back(); }
    if (/^two target players exchange life totals$/.test(s)) return [{ kind: 'lifeSwap', a: 'you', b: 'opponent' }];
    if ((m = s.match(/^exchange your life total with (?:~'s|its) (power|toughness)$/)) && env.permanent) return [{ kind: 'lifeSwap', a: 'you', b: m[1] === 'power' ? 'selfPower' : 'selfToughness' }];
    // --- attachments ---------------------------------------------------------------------------------
    if ((m = s.match(/^attach (.+?) to (.+)$/))) {
      const what = perms(m[1], env);
      const to = what && perms(m[2].replace(/^another creature$/, 'another target creature'), env);
      return to && what !== to ? [{ kind: 'moveAttachment', what, to }] : back();
    }
    // --- regeneration ----------------------------------------------------------------------------------
    if ((m = s.match(/^regenerate (.+)$/))) { const o = perms(m[1], env); return o ? [{ kind: 'regenerate', target: o }] : back(); }
    if ((m = s.match(/^double (.+?)'s (power|toughness|power and toughness) until end of turn$/))) { const o = perms(m[1], env); return o ? [{ kind: 'doubleSize', target: o, what: m[2].length > 9 ? 'both' : m[2] }] : back(); }
    if ((m = s.match(/^remove (.+?) from combat$/))) { const o = perms(m[1], env); return o ? [{ kind: 'removeFromCombat', target: o }] : back(); }
    if ((m = s.match(/^(untap|tap) any number of (.+)$/)) && !/target/.test(m[2])) { const q = h.noun(m[2].replace(/ you control$/, '')); return q && !q.ctl ? [{ kind: 'tapAnyNumber', q: query({ ...q, tap: undefined, ctl: 'you' }), ...(m[1] === 'untap' ? { act: 'untap' } : {}) }] : back(); }
    if ((m = s.match(/^(that player|target player|target opponent) untaps (an?|up to \w+) (.+?) they control$/))) { const p = who(m[1]); const q = p && h.noun(m[3]); return q ? [{ kind: 'tapAnyNumber', act: 'untap', player: p, q: query(q), max: num(m[2].replace('up to ', '')) }] : back(); }
    if ((m = s.match(/^that player may choose any number of tapped (.+?) they control and pay (\{\w+\}) for each creature chosen this way\. if the player does, untap those creatures$/))) { const p = who('that player'); const q = p && h.noun(m[1]); return q ? [{ kind: 'tapAnyNumber', act: 'untap', player: p, q: query(q), each: m[2].toUpperCase() }] : back(); }
    if ((m = s.match(/^(target player) untaps all (.+?) they control$/))) { const p = who(m[1]); at(env); const q = p && h.noun(`${m[2]} that player controls`); return q ? [{ kind: 'untap', target: query(q) }] : back(); }
    // --- fighting and sacrifices by the host --------------------------------------------------------
    if ((m = s.match(/^(?:enchanted|equipped) creature fights (.+)$/))) return null;
    if ((m = s.match(/^that player sacrifices (that creature|it|enchanted (?:creature|permanent))$/))) { const o = m[1].startsWith('enchanted') || (env.on && !env.targets.length && env.it === 'self' && m[1] === 'that creature') ? 'attachedTo' : null; return o ? [{ kind: 'sacrifice', target: o }] : back(); }
    if (/^enchanted (?:permanent|creature)'s controller sacrifices it$/.test(s)) return [{ kind: 'sacrifice', target: 'attachedTo' }];
    if ((m = s.match(/^(?:that player|enchanted player|enchanted opponent) (.+)$/)) && env.eventPlayer === 'hostPlayer') { const e = h.clause(`each opponent ${m[1]}`, { ...env, targets: [], who: undefined }); const t = e && JSON.stringify(e); return t && /"eachOpponent"/.test(t) && !/ctl/.test(t) && !env.targets.length ? JSON.parse(t.replaceAll('"eachOpponent"', '"hostPlayer"')) : back(); }
    // --- power and toughness ---------------------------------------------------------------------------
    if ((m = s.match(/^switch (.+?)'s power and toughness until end of turn$/))) { const o = perms(m[1].replace(/^its?$/, 'it'), env); return o ? [{ kind: 'switchPT', target: o }] : back(); }
    if ((m = s.match(/^double (its|his|her) (power|toughness|power and toughness) until end of turn$/)) && env.itKind === 'perm') return [{ kind: 'doubleSize', target: env.it, what: m[2].length > 9 ? 'both' : m[2] }];
    if ((m = s.match(/^(?:the )?base power and toughness of (.+?) becomes? equal to (~'s|that creature's) power and toughness until end of turn$/))) { const o = perms(m[1], env); return o && m[2] === "~'s" && env.permanent ? [{ kind: 'swapSizes', target: o, of: 'self', what: 'both' }] : back(); }
    if ((m = s.match(/^~'s base power and toughness become equal to that creature's power and toughness until end of turn$/)) && env.itKind === 'perm') { const o = perms('that creature', env); return o ? [{ kind: 'swapSizes', target: 'self', of: o, what: 'both' }] : back(); }
    if ((m = s.match(/^(.+?) (?:gains? (.+?) and )?gets? \+x\/\+(x|0) until end of turn, where x is ~'s power$/))) { const o = perms(m[1], env); const kws = o && (m[2] ? h.keywordList(m[2]) : []); return kws && env.permanent ? [{ kind: 'pump', target: o, power: 1, toughness: m[3] === 'x' ? 1 : 0, per: { n: 'power', of: 'self' } }, ...(kws.length ? pump(o, kws) : [])] : back(); }
    if ((m = s.match(/^((?:.+ )?(?:creatures|lands|artifacts|permanents)(?: .+)?) (target player|target opponent|that player) controls? don't untap during (?:that player's|their) next untap step$/))) { const p = who(m[2]); at(env); const q = p && h.noun(`${m[1]} that player controls`); return q ? [{ kind: 'skipUntap', target: query(q) }] : back(); }
    if ((m = s.match(/^(.+?) (?:doesn't|don't) untap during (?:its controller's|their controllers'|their controller's|that player's|your) next untap steps?$/))) { const o = m[1] === 'it' && env.itKind === 'perm' ? env.it : perms(m[1], env); return o ? [{ kind: 'skipUntap', target: o }] : back(); }
    // --- lasting changes ---------------------------------------------------------------------------------
    if ((m = s.match(/^(until your next turn, )?(.+?)( this turn| until end of turn| until your next turn| this combat| this turn if able| this combat if able)?$/)) && (m[1] || m[3])) {
      const until = m[1] || m[3] === ' until your next turn' ? 'yourNextTurn' : 'endOfTurn';
      const e = temp(m[2] + (/ if able$/.test(m[3] ?? '') ? ' if able' : ''), env);
      if (e) return [{ kind: 'pump', ...e, ...(until === 'yourNextTurn' ? { duration: 'yourNextTurn' } : {}) }];
      back();
      const r = playerRule(m[2], env);
      if (r) return [{ kind: 'emblem', text: h.sentence(s, env), until, static: r }];
    }
    return back();
  }
  /** "Target creature can't be blocked by Walls": what changes, without how long. */
  function temp(t, env) {
    for (const v of t.matchAll(/ (?=(?:gets?|gains?|has|have|can|can't|doesn't|don't|attacks?|blocks?|must|is|are) )/g)) {
      const verb = t.slice(v.index + 1).replace(/^gains? /, 'has ').replace(/ and gains? /, ' and has ');
      const words = verb.replace(/^(attacks?|blocks?) if able$/, '$1 each combat if able').replace(/^attacks? or blocks? if able$/, 'attacks or blocks each combat if able');
      const snap = h.snapshot(env);
      const target = h.obj(t.slice(0, v.index), env);
      if (target) {
        at(env);
        const list = h.fixed().verbs(words, [], { to: 'other', grantCreature: true, attaches: false });
        if (list?.every((x) => x.kind === 'bonus' && !x.per && !x.if) && !/ctl/.test(JSON.stringify(list.map((x) => x.keywords)))) return { target, power: list.reduce((n, x) => n + x.power, 0), toughness: list.reduce((n, x) => n + x.toughness, 0), keywords: list.flatMap((x) => x.keywords ?? []) };
      }
      h.restore(env, snap);
    }
    return null;
  }
  /** A rule for players that is only there for a while. */
  function playerRule(t, env) {
    if (env.targets?.length && /that player/.test(t)) return null;
    const st = h.fixed().sentences(t, { creature: false, attaches: false })?.statics;
    if (!st || !st.every((x) => x.kind === 'rule' && !x.if)) return null;
    return st;
  }

  /** "Becomes a 4/4 artifact creature": a change without how long. */
  function changing(t, env) {
    const m = t.match(/^(.+?) (?:becomes?|is|are) (.+?)(?: with (.+))?$/);
    if (m) {
      const o = perms(m[1], env);
      const kws = o && (m[3] ? h.keywordList(m[3]) : []);
      const ch = kws && h.fixed().becoming(m[2]);
      if (ch) return { target: o, change: ch, ...(kws.length ? { keywords: kws } : {}) };
    }
    return null;
  }

  /** One of several objects at a time: "they gain" becomes "it gains". */
  function single(t) {
    return t.replace(/\bthey each\b/g, 'they').replace(/\b(?:each of them|each of those creatures)\b/g, 'it').replace(/\bthey (get|gain|phase|become|lose|attack|block)\b/g, 'it $1s').replace(/\bthey don't\b/g, "it doesn't").replace(/\bthey're\b/g, "it's").replace(/\bthey (can't|must)\b/g, 'it $1')
      .replace(/\b(?:those (?:creatures|permanents|lands|artifacts)|the chosen creatures) (each )?(get|gain|phase|become|lose|attack|block)\b/g, 'it $2s').replace(/\bthose (?:creatures|permanents|lands|artifacts) don't\b/g, "it doesn't").replace(/\bthose (?:creatures|permanents|lands|artifacts) (can't|must)\b/g, 'it $1')
      .replace(/\b(?:them|those (?:creatures|permanents|lands|artifacts))\b/g, 'it').replace(/\bduring (?:their controllers'?s?|that player's) next untap steps?\b/g, "during its controller's next untap step");
  }
  const GROUPS = ['pump', 'tap', 'untap', 'goad', 'addCounters', 'skipUntap', 'change', 'takeControl', 'phaseOut'];
  /** Sentences about everything the one before was about. */
  function follow(list, env, out) {
    const line = list[0];
    if (!/\b(?:them|they|they're|those (?:creatures|permanents|lands|artifacts)|each of (?:them|those creatures))\b/.test(line) || /\btarget\b/.test(line)) return null;
    const one = single(line);
    if (/\b(?:they|them|those)\b/.test(one)) return null;
    const about = [];
    const last = out.at(-1);
    if (!last) return null;
    if (env.many) for (let i = 0; i < env.targets.length; i++) about.push(`chosen${i}`);
    else if (GROUPS.includes(last.kind) && last.target?.startsWith?.('q:')) {
      const q = parse(last.target);
      // What it did must not change whom the description fits.
      if (['pmin', 'pmax', 'tmin', 'tmax', 'pcmp', 'k', 'nk', 'xv'].some((k) => q[k] !== undefined) || (q.tap !== undefined && ['tap', 'untap'].includes(last.kind)) || last.kind === 'takeControl' || last.kind === 'phaseOut') return null;
      about.push(last.target);
    }
    if (!about.length) return null;
    const effs = [];
    for (const it of about) {
      const e = h.clause(one, { ...env, many: false, multi: true, it, itKind: 'perm', targets: [...env.targets] });
      if (!e || e.some((x) => x.kind === 'may' || x.kind === 'choose')) return null;
      effs.push(...e);
    }
    return { effects: effs, used: 1 };
  }

  function effects(text, env) {
    const s = text.trim().replace(/\.$/, '');
    let m;
    at(env);
    // A list of keywords, each if some creature has it.
    if ((m = s.match(/^(until end of turn, )?(.+?) gains? (.+?) (?:until end of turn )?if (a creature you control has|you control a creature with) (.+?)\. the same is true for (.+)$/))) {
      const o = perms(m[2], env);
      const list = o && [m[3], ...m[6].split(/,? and |, /)].map((x) => (x === 'landwalk' || x === 'protection' ? null : h.keywordList(x)));
      if (!list || !list.every((k) => k?.length === 1) || m[3] !== m[5]) return null;
      return list.map(([k]) => ({ kind: 'cond', if: cnt({ ...C, ctl: 'you', k }, 1), effects: pump(o, [k]) }));
    }
    if ((m = s.match(/^pay ((?:\{[^}]+\})+)\. if you don't, you lose the game$/))) return [{ kind: 'may', prompt: `Pay ${m[1].toUpperCase()}? If you don't, you lose the game`, cost: m[1].toUpperCase(), effects: [], otherwise: [{ kind: 'loseGame', player: 'you' }] }];
    if ((m = s.match(/^each player gains control of (?:all|each) (.+?)$/))) return null;
    if ((m = s.match(/^that player may pay ((?:\{[^}]+\})+)\. if the player does, untap (?:the|that) creature$/)) && env.eventPlayer) return [{ kind: 'may', who: env.eventPlayer, prompt: `Pay ${m[1].toUpperCase()} to untap it?`, cost: m[1].toUpperCase(), effects: [{ kind: 'untap', target: 'attachedTo' }] }];
    if ((m = s.match(/^that player sacrifices (?:that creature|it) unless they pay ((?:\{[^}]+\})+)$/)) && env.eventPlayer) return [{ kind: 'may', who: env.eventPlayer, prompt: `Pay ${m[1].toUpperCase()}? If you don't, sacrifice it`, cost: m[1].toUpperCase(), effects: [], otherwise: [{ kind: 'sacrifice', target: 'attachedTo' }] }];
    if ((m = s.match(/^(.+)\. each opponent attacking that player (?:does the same|(?:untaps|draws|gains) .+ they control)$/)) && env.attacked) {
      const e = h.effects(m[1], env);
      return e ? [...e, { kind: 'cond', if: { k: 'hostIs', who: 'you' }, effects: [{ kind: 'forPlayers', who: 'eachOpponent', effects: e }] }] : null;
    }
    // The one who leads takes control.
    if ((m = s.match(/^the player (?:with the most life|who controls the most (.+?)) gains control of ~$/))) {
      const q = m[1] ? h.noun(m[1]) : null;
      if (m[1] && !q) return null;
      const amt = (w) => (q ? { n: 'count', q: query({ ...q, ctl: w }) } : { n: 'life', who: w === 'you' ? 'you' : 'opponent' });
      return [{ kind: 'cond', if: { k: 'more', a: amt('you'), b: amt('opp') }, effects: [{ kind: 'takeControl', target: 'self' }], otherwise: [{ kind: 'takeControl', target: 'self', to: 'opponent' }] }];
    }
    // "Untap X and gain control of it until end of turn".
    if ((m = s.match(/^untap (target .+?) and gain control of it( until end of turn)?((?:\. .+)?)$/))) return h.effects(`gain control of ${m[1]}${m[2] ?? ''}. untap that creature${m[3]}`, env);
    if ((m = s.match(/^until end of turn, gain control of (target .+?) and it gains haste((?:\. .+)?)$/))) return h.effects(`gain control of ${m[1]} until end of turn. it gains haste until end of turn${m[2]}`, env);
    if ((m = s.match(/^gain control of (all .+?|target .+?) until end of turn, untap (?:that creature|them|it), and (?:it gains|they gain) haste until end of turn$/))) return h.effects(`gain control of ${m[1]} until end of turn. untap it. it gains haste until end of turn`, env);
    if ((m = s.match(/^untap (all creatures) and gain control of them until end of turn\. they gain haste until end of turn$/))) return h.effects('gain control of all creatures until end of turn. untap them. they gain haste until end of turn', env);
    return null;
  }

  const KEPT = /^(?:boast|exhaust|forecast|max speed|channel|cycling|cohort|renew|solved|to solve|grandeur|kicker|companion|splice onto arcane|specialize|\w+cycling|partner|escalate|visit|case|power-up|gift|prize|secret|activate|station|imprint)\b/i;
  /** The text without flavour names of abilities and with the short name of a legendary card written out. */
  function plainText(card, meta, raw) {
    let out = raw.split('\n').map((l) => { const m = l.match(/^([A-Z0-9][\w' ,!.-]{2,38}) — (?=[A-Z{~\d])/); return m && !KEPT.test(m[1]) && !/[.:]/.test(m[1]) ? l.slice(m[0].length) : l; }).join('\n');
    const first = card.name.split(' // ')[0].split(/[ ,]/)[0];
    if (meta.supertypes.includes('legendary') && first.length > 3 && first !== card.name && !singular.has(first.toLowerCase()) && !/^(?:the|king|lord|lady|captain|queen|general|master|doctor|great|black|white|blue|green|red)$/i.test(first)) out = out.replace(new RegExp(`(?<![\\w'-])${first}(?![\\w-]|,? (?:the|of|,))(?!'s [A-Z])`, 'g'), card.name.split(' // ')[0]);
    return out === raw ? null : out;
  }
  function prepare(lines) { cur = null; return lines; }

  return { at, noun, grant, keyword, condition, restriction, verbs, rule, line, enchant, event, clause, follow, effects, prepare, plainText };
}
