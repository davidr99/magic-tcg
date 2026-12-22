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
    [/ (?:that's |that are )?attacking you$/, () => ({ atk: true, ctl: 'opp', atPl: true })],
    [/ (?:that's |that are )?attacking (?:them|that player|a player)$/, () => (cur?.trigger || !cur ? { atk: true, ctl: 'you', atPl: true } : null)],
    [/ that (?:is|are|'s) enchanted by (?:an aura|auras) you control$/, () => ({ auraBy: true })],
    [/ attached to (?:them|that player|enchanted player)$/, () => ({ sameHost: true })],
    [/ that attacked this turn$/, () => ({ foughtNow: 'attacked' })], [/ that (?:attacked or blocked|blocked or attacked) this turn$/, () => ({ foughtNow: 'any' })],
    [/ that attacked during (?:its|their) controller's last turn$/, () => ({ lastAtk: true })],
    [/ that (?:blocked or was|blocked or were|were) blocked this turn$/, (m) => ({ foughtNow: / or /.test(m[0]) ? 'duel' : 'blocked' })],
    [/ that (?:blocked or were|blocked or was) blocked by (.+?) this turn$/, (m) => { const a = rel('blockedNow', m[1]), b = rel('blockedByNow', m[1]); return a && { or: [a, b] }; }],
    [/ with power equal to its toughness$/, () => ({ ptEq: true })],
    [/ with (?:toughness greater than its power|power less than its toughness)$/, () => ({ tall: true })],
    [/ with the (least|greatest) (power|mana value) among creatures they control$/, (m) => ({ extreme: `${m[1] === 'least' ? 'least' : 'most'}${m[2] === 'power' ? 'Power' : 'Mv'}`, extremeOwn: true })],
    [/ with the (least|greatest) (power|mana value)(?: among (?:them|creatures|creatures on the battlefield))?$/, (m) => ({ extreme: `${m[1] === 'least' ? 'least' : 'most'}${m[2] === 'power' ? 'Power' : 'Mv'}` })],
    [/ with (power|toughness|mana value|converted mana cost) (less than or equal to|less than|equal to) (the number of .+)$/, (m) => { const a = h.amount(m[3], { static: true, permanent: true, targets: [] }); return a && !/"x"|chosen/.test(JSON.stringify(a)) ? { cmpA: { of: { power: 'power', toughness: 'toughness' }[m[1]] ?? 'mv', is: { 'less than': '<', 'equal to': '=' }[m[2]] ?? '<=', a } } : null; }],
    [/ with less than or equal to$/, () => null],
    [/ (?:that )?you (own but don't control|neither own nor control|own)$/, (m) => ({ 'own but don\'t control': { own: 'you', ctl: 'opp' }, 'neither own nor control': { own: 'opp', ctl: 'opp' }, own: { own: 'you' } })[m[1]]],
    [/ that's an? (artifact|creature|enchantment), (artifact|creature|enchantment), or (artifact|creature|enchantment)$/, (m) => ({ t: [m[1], m[2], m[3]] })],
    [/ that (?:shares?|share) (?:a|(one of those)) (?:card |permanent )?types? with (?:it|that creature|that permanent)$/, (m) => rel(m[1] ? 'shareArtifactOrCreature' : 'shareCardType', 'it')],
    [/ with (?:power|toughness) less than or equal to (?:that creature|its)'s? power$/, () => rel('powerUpTo', 'that creature')],
    [/ (?:that )?(?:~ is|it's) blocking$/, () => ({ rel: [{ is: 'blockedBy', to: '@self' }] })],
    [/ that's attacking or blocking$/, () => ({ or: [{ atk: true }, { blk: true }] })],
    [/ with flanking$/, () => ({ k: 'flanking' })], [/ with banding$/, () => ({ k: 'banding' })], [/ with phasing$/, () => ({ k: 'phasing' })],
    [/ with equal or lesser mana value$/, () => (cur?.targets?.length === 1 ? { rel: [{ is: 'mvUpTo', to: '@chosen0' }] } : null)],
    [/ (?:that's |that are )?attacking (?:one of )?your opponents?$/, () => ({ atk: true, ctl: 'you', atPl: true })],
    [/ (?:that's |that are )?attacking alone$/, () => ({ solo: true })],
    [/ that (?:isn't|aren't) enchanted$/, () => ({ ench: false })],
    [/ blocking (?:or blocked by )?(~|it|that creature) this turn$/, () => null],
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
    if (words.startsWith('defending player') && env?.it === 'attachedTo') return { ctlHost: false };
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
    [/^((?:other |another )?)attacking modified /, { atk: true, mod: true }], [/^((?:other |another )?)attacking historic /, { atk: true, hist: true }], [/^((?:other |another )?)nonattacking, nonblocking /, { atk: false, blk: false }], [/^((?:other |another )?)nonattacking /, { atk: false }], [/^((?:other |another )?)nonblocking /, { blk: false }],
    [/^((?:other |another )?)suspected /, { susp: true }],
    ...['green and\\/or blue', 'white and\\/or blue', 'black and\\/or red', 'red and\\/or white', 'green and\\/or white', 'blue and\\/or black', 'black and\\/or green', 'red and\\/or green'].map((x) => [new RegExp(`^((?:other |another )?)${x} `), { c: x.split('and\\/or').map((y) => COLORS[y.trim()]) }]),
    [/^((?:other |another )?)blocking or blocked /, { or: [{ blk: true }, { blkd: true }] }], [/^((?:other |another )?)1\/1 /, { pmin: 1, pmax: 1, tmin: 1, tmax: 1 }],
  ];
  function noun(text, opts = {}) {
    const s = text.trim();
    const depth = opts.depth ?? 0;
    if (depth > 4 || opts.zone === 'stack' || /[."]/.test(s)) return null;
    if (/^enchanted creature and other creatures that share a creature type with it$/.test(s)) return { t: ['creature'], or: [{ rel: [{ is: 'is', to: '@host' }] }, { rel: [{ is: 'sharesType', to: '@host' }] }] };
    // On an Aura these words mean the one creature it is attached to, not every creature with an Aura.
    if (onAura && /\benchanted (?:creature|permanent|land|artifact)\b/.test(s) && !/^(?:target |an? |each )?enchanted creature or enchantment creature\b/.test(s)) return / blocking enchanted creature$/.test(s) || TAILS.some(([re]) => /@host|enchanted/.test(re.source) && re.test(s)) ? tailed(s, opts) : null;
    return tailed(s, opts);
  }
  let onAura = false;
  function tailed(s, opts) {
    const depth = opts.depth ?? 0;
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
    // "An artifact and a land" is one of each, not either.
    if (/(?:,| and) an? /.test(s) && !/ or /.test(s)) return null;
    const parts = head.split(/, and\/or |, or |, and |,? and\/or | or | and |, /);
    if (parts.length > 1 && parts.length < 7 && !parts.includes('you') && parts.every((p) => p && !/ (?:with|without|you|that|from|other than)\b/.test(p.replace(/^(?:other|another) /, '')))) {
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
      'spells': null, 'colored spells': null, 'creatures': [{ t: ['creature'] }], 'everything': [{}], 'legendary creatures': [{ t: ['creature'], sup: ['legendary'] }], 'non-human creatures': [{ t: ['creature'], nst: ['Human'] }], 'snow': [{ sup: ['snow'] }],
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
    if (/^it isn't a combat phase$/.test(s)) return not({ k: 'inCombat' });
    if (/^blockers have been declared$/.test(s)) return { k: 'afterBlocks' };
    if (/^it(?:'s| is) an extra turn$/.test(s)) return { k: 'extraTurn' };
    if ((m = s.match(/^(white|blue|black|red|green) is the most common color among all permanents or is tied for most common$/))) return { k: 'commonColor', c: COLORS[m[1]] };
    if (/^it(?:'s| is) (?:your|a) main phase$/.test(s) && !env?.targets?.length) { const c = { k: 'during', steps: ['main1', 'main2'] }; return / your /.test(s) ? { k: 'and', all: [{ k: 'yourTurn' }, c] } : c; }
    if (/^an opponent has been dealt damage this turn$/.test(s)) return { k: 'oppDamaged' };

    if ((m = s.match(new RegExp(`^~ is enchanted by exactly ${N} auras?$`)))) return { k: 'amt', a: { n: 'attachments', on: 'self', st: ['Aura'] }, min: num(m[1]), max: num(m[1]) };
    if ((m = s.match(new RegExp(`^~ is enchanted by ${N} or more auras$`)))) return { k: 'amt', a: { n: 'attachments', on: 'self', st: ['Aura'] }, min: num(m[1]) };
    if ((m = s.match(new RegExp(`^${N} or more creatures died under your control this turn$`)))) return { k: 'turn', f: 'died', who: 'you', min: num(m[1]) };
    if (/^it's attacking the player with the most life or tied for most life$/.test(s)) return { k: 'and', all: [me({ atPl: true }), { k: 'more', a: { n: 'life', who: 'opponent' }, b: { n: 'life', who: 'you' }, eq: true }] };
    if (/^it's nighttime$/.test(s)) return h.condition("it's night", env);
    if (/^~ is a creature$/.test(s)) return me(C);
    if ((m = s.match(/^a player (has more life|controls more (.+?)) than each other player$/))) {
      const q = m[2] ? h.noun(m[2]) : null;
      if (m[2] && !q) return null;
      const amt = (w) => (q ? { n: 'count', q: query({ ...q, ctl: w }) } : { n: 'life', who: w === 'you' ? 'you' : 'opponent' });
      const ahead = (a, b) => ({ k: 'more', a: amt(a), b: amt(b) });
      return not({ k: 'and', all: [not(ahead('you', 'opp')), not(ahead('opp', 'you'))] });
    }
    if ((m = s.match(/^(?:it|enchanted creature)(?:'s| is) suspected$/)) && !free) {
      if (s.startsWith('e') || (env?.it ?? 'attachedTo') === 'attachedTo') return onAura ? { k: 'host', q: query({ susp: true }) } : null;
      return /^(?:chosen\d|subject|self)$/.test(env.it) && env.itKind === 'perm' ? { k: 'is', of: env.it, q: query({ susp: true }) } : null;
    }
    if (/^you control a land of each basic land type and a creature of each color$/.test(s)) return { k: 'and', all: [...['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].map((x) => cnt({ t: ['land'], st: [x], ctl: 'you' }, 1)), ...['W', 'U', 'B', 'R', 'G'].map((x) => cnt({ ...C, c: [x], ctl: 'you' }, 1))] };
    if (/^you control each creature on the battlefield with the greatest power$/.test(s)) return { k: 'and', all: [cnt({ ...C }, 1), cnt({ ...C, extreme: 'mostPower', own2: undefined, not: { ctl: 'you' } }, undefined, 0)] };
    if (/^(?:that player|enchanted player) is the monarch$/.test(s) && free) return { k: 'isMonarch', who: 'host' };
    if ((m = s.match(/^(?:it|~) attacked during (?:its controller's|your) last turn$/)) && free) return { k: 'attackedLast', who: s.startsWith('~') || !onAura ? 'self' : 'host' };
    if ((m = s.match(/^enchanted (creature|permanent|land|artifact)(?:'s| is|('s not| is not| isn't)) (?:an? )?(.+)$/))) {
      const q = m[3] === 'face down' ? { fd: true } : COLORS[m[3]] ? { c: [COLORS[m[3]]] } : ['attacking', 'blocking', 'tapped', 'untapped', 'legendary'].includes(m[3]) ? h.noun(`${m[3]} permanent`) : h.noun(m[3]);
      if (q) { const c = { k: 'host', q: query(q) }; return m[2] ? not(c) : c; }
    }
    if ((m = s.match(/^it(?:'s| is) (white|blue|black|red|green|a creature|an artifact|an enchantment|legendary)$/)) && free) return { k: 'hostOrSelf', q: query(COLORS[m[1]] ? { c: [COLORS[m[1]]] } : m[1] === 'legendary' ? { sup: ['legendary'] } : { t: [m[1].split(' ')[1]] }) };
    if ((m = s.match(/^(?:~|it)(?:'s| is) (monstrous|renowned|suspected)$/)) && selfIs) return m[1] === 'suspected' ? { k: 'is', of: 'self', q: query({ susp: true }) } : { k: 'counters', name: m[1], min: 1 };
    if ((m = s.match(/^(?:~|it) has (defender|flying|haste|trample|first strike|menace|vigilance|reach|lifelink|deathtouch|indestructible|hexproof)$/)) && selfIs) return me({ k: h.KEYWORDS[m[1]] });
    if (/^you have exactly (\d+) life$/.test(s)) { const n = Number(s.match(/\d+/)[0]); return { k: 'life', min: n, max: n }; }
    if ((m = s.match(/^you control (thirty|forty|fifty|twenty-five|fourteen|sixteen|eighteen) or more (.+)$/))) { const q = h.noun(m[2]); return q ? cnt({ ...q, ctl: 'you' }, { thirty: 30, forty: 40, fifty: 50, 'twenty-five': 25, fourteen: 14, sixteen: 16, eighteen: 18 }[m[1]]) : null; }
    if ((m = s.match(/^(?:defending player|an opponent) is poisoned$/))) return { k: 'amt', a: { n: 'poison', who: 'opponent' }, min: 1 };
    if (/^(?:defending player|an opponent) is the monarch$/.test(s)) return { k: 'isMonarch', who: 'opp' };
    if ((m = s.match(new RegExp(`^(another|an?|${N} or more)(?: other)? (.+?) (?:entered|had entered) (?:the battlefield )?under your control this turn$`))) || (m = s.match(/^you had (another) (.+?) enter (?:the battlefield )?under your control this turn$/))) {
      const q = h.noun(m.at(-1));
      const min = m[2] && m.length > 3 ? num(m[2]) : 1;
      return q && Object.keys(q).every((k) => ['t', 'st', 'fd', 'sup'].includes(k)) ? { k: 'cameToday', q: query(q), ...(m[1] === 'another' || / other /.test(s) ? { oth: true } : {}), ...(min > 1 ? { min } : {}) } : null;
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
    if ((m = s.match(/^there(?:'s| is| are) (?:an? |(another) )?(.+?) on the battlefield$/))) { const q = h.noun(m[2]); return q ? cnt(m[1] ? { ...q, oth: true } : q, 1) : null; }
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
      "can't be the target of spells": () => ['noSpells'], 'is goaded': () => ['mustAttack', 'goaded:you'], 'are goaded': () => ['mustAttack', 'goaded:you'],
      "can't attack or block, and its activated abilities can't be activated": () => ['cantAttack', 'cantBlock', 'noActivate'],
    };
    if (F[s]) return F[s]();
    if ((m = s.match(/^can't (attack|block) unless an? (.+?) also (?:attacks|blocks)$/))) { const q = h.noun(m[2].replace(/ creature$/, '') + ' creature'); return q ? [param(`${m[1]}With`, { q, n: 1 })] : null; }
    if (/^can block an additional ninety-nine creatures each combat$/.test(s)) return ['moreBlocks:99'];
    if ((m = s.match(/^can't be blocked by (white|blue|black|red|green) and\/or (white|blue|black|red|green) creatures$/))) return [param('notBy', { c: [COLORS[m[1]], COLORS[m[2]]], ...C })];
    if (/^attacks? (?:the opponent|target opponent) (?:this|each) (?:combat|turn) if able$/.test(s)) return ['mustAttack', 'attacksPlayer'];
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
    if ((m = s.match(/^(?:is|are) (legendary|snow)$/))) return [{ kind: 'change', text: `is ${m[1]}`, addSups: [m[1]] }];
    if (/^(?:has|have) lure$/.test(s)) return kw(['lure']);
    if ((m = s.match(/^(?:has|have) (.+?),? and ([a-z]+ \d+|renown \d+|melee|training|mentor)$/)) && !/"|\d/.test(m[1])) { const a = h.keywordList(m[1]); const b = a && verbs(`has ${m[2]}`, base); return b ? [...kw(a), ...b] : null; }
    if ((m = s.match(/^(?:has|have) poisonous (\d+)$/))) return [{ kind: 'change', text: `poisonous ${m[1]}`, triggers: [{ on: 'combatDamagePlayer', who: 'self', text: `That player gets ${m[1]} poison counters`, effects: [{ kind: 'playerCounters', player: 'triggerPlayer', name: 'poison', count: Number(m[1]) }] }] }];
    // Keyword abilities that stand for a whole ability are granted as that ability.
    if ((m = s.match(/^(?:has|have) ([a-z]+(?: (?:\d+|\{.+\}))?)$/)) && !h.keywordList(m[1])) {
      const tmp = { keywords: [], power: 0, toughness: 0 };
      if (!h.keywordAbility(m[1], tmp, { creature: true, cardName: 'It', colors: [], subtypes: [] })) return null;
      const { keywords, power, toughness, triggers, activated, static: statics, ...more } = tmp;
      void power; void toughness;
      if (/^(?:toxic|unleash|riot|bloodthirst|devour|modular|graft|fading|vanishing|sunburst|persist|undying) /.test(m[1]) || Object.keys(more).length || !(triggers || activated || statics) || /"self"/.test(JSON.stringify(activated ?? []) ) && false) return null;
      return [{ kind: 'change', text: m[1], ...(triggers ? { triggers } : {}), ...(activated ? { activated } : {}), ...(statics ? { statics } : {}) }, ...(keywords.length ? kw(keywords) : [])];
    }
    void base;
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
    if ((m = s.match(/^all (.+?) able to block (~|enchanted creature|~ or enchanted creature) do so$/))) {
      const q = h.noun(m[1]);
      const kws = q && (m[1] === 'creatures' ? ['lure'] : [param('lureBy', q)]);
      return kws ? (m[2] === '~' ? ['self'] : m[2] === 'enchanted creature' ? ['attached'] : ['self', 'attached']).map((to) => bonus(to, kws)) : null;
    }
    if ((m = s.match(/^(.+?) can't (attack or block|block) creatures you control$/))) {
      const q = m[1] === 'enchanted creature' ? null : h.noun(m[1]);
      if (m[1] !== 'enchanted creature' && !q) return null;
      // Only the other player's creatures ever have a creature of yours to block.
      return [q ? bonus(query({ ...q, ctl: 'opp' }), ['cantBlock']) : bonus('attached', ['cantBlock'], { if: { k: 'hostIs', who: 'opp' } }), ...(/attack/.test(m[2]) ? [null] : [])].filter(Boolean).length === (/attack/.test(m[2]) ? 0 : 1) ? [q ? bonus(query({ ...q, ctl: 'opp' }), ['cantBlock']) : bonus('attached', ['cantBlock'], { if: { k: 'hostIs', who: 'opp' } })] : null;
    }
    if ((m = s.match(/^(creatures(?: .+)?) can't attack you or block creatures you control$/))) { const q = h.noun(m[1]); return q && !q.ctl ? [{ kind: 'rule', rule: 'noAttackYou', who: 'opp', q: query(q) }, bonus(query({ ...q, ctl: 'opp' }), ['cantBlock'])] : null; }
    if ((m = s.match(/^(.+?) your opponents control can't block, and they can't attack you( or planeswalkers you control)?$/))) { const q = h.noun(m[1]); return q && !q.ctl ? [bonus(query({ ...q, ctl: 'opp' }), ['cantBlock']), { kind: 'rule', rule: 'noAttackYou', who: 'opp', q: query(q), ...(m[2] ? { walkers: true } : {}) }] : null; }
    if ((m = s.match(/^each creature that's (.+?) can't attack you( or planeswalkers you control)?$/))) { const q = h.noun(`creatures that are ${m[1]}`); return q ? [{ kind: 'rule', rule: 'noAttackYou', who: 'opp', q: query(q), ...(m[2] ? { walkers: true } : {}) }] : null; }
    if ((m = s.match(/^enchanted creature can't be blocked unless defending player pays \{(\d+)\} for each creature they control that's blocking it$/))) return r('blockTax', 'any', { n: Number(m[1]), vs: query({ rel: [{ is: 'is', to: '@host' }] }) });
    if (/^each opponent must attack with at least one creature each combat if able$/.test(s)) return r('someAttack', 'opp');
    if (/^each opponent must attack you or a planeswalker you control with at least one creature each combat if able$/.test(s)) return r('someAttack', 'opp');
    if (/^players can't lose the game or win the game$/.test(s)) return [...r('cantLose', 'any'), ...r('cantWin', 'any')];
    if (/^you can't win the game and your opponents can't lose the game$/.test(s)) return [...r('cantWin', 'you'), ...r('cantLose', 'opp')];
    if ((m = s.match(/^you(?:,|( and)) (.+?) have (hexproof|shroud)$/))) { const t = m[2].replace(/^planeswalkers you control, and /, 'planeswalkers you control and ').split(/ and /); const l = t.map((x) => (x === '~' ? 'self' : h.noun(x))); return l.every(Boolean) ? [...r(m[3], 'you'), ...l.map((q) => bonus(q === 'self' ? 'self' : query(q), [m[3]]))] : null; }
    if ((m = s.match(/^all (walls|creatures with flying|creatures) able to block (~|enchanted creature) do so$/)) && m[1] === 'creatures') return [bonus(m[2] === '~' ? 'self' : 'attached', ['lure'])];
    if ((m = s.match(/^you control enchanted .+$/))) return [{ kind: 'control' }];
    if ((m = s.match(/^enchanted creature can't attack you( or planeswalkers you control)?$/)) && base?.attaches) return r('noAttackYou', 'any', { q: query({ rel: [{ is: 'is', to: '@host' }] }), ...(m[1] ? { walkers: true } : {}) });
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
    if (/^~ enters under the control of an opponent of your choice$/.test(bare)) { def.entersOpp = true; return true; }
    if (/^you may exert ~ as it attacks$/.test(bare)) { (def.triggers ??= []).push({ on: 'attacks', who: 'self', exert: true, text: "it won't untap during your next untap step", effects: [] }); return true; }
    if (/^this effect doesn't remove (?:auras|~)(?: already attached to (?:that creature|it))?$/.test(bare)) return false;
    if (/^~ can't be blocked by creatures the monarch controls$/.test(bare)) return add([bonus('self', ['unblockable'], { if: { k: 'isMonarch', who: 'opp' } })]);
    if ((m = bare.match(/^~ can't be blocked by (.+?) as long as (.+)$/))) { const q = h.noun(m[1]); const c = q && h.condition(m[2], {}); return c ? add([bonus('self', [param('notBy', q)], { if: c })]) : false; }
    if ((m = bare.match(/^creatures with power less than the number of (.+? you control) can't block ~$/))) { const q = h.noun(m[1]); return q ? add([bonus('self', [param('notBy', { ...C, cmpA: { of: 'power', is: '<', a: { n: 'count', q: query(q) } } })])]) : false; }
    if (/^creatures without flying or islandwalk can't attack$/.test(bare)) return add([bonus(query({ ...C, not: { or: [{ k: 'flying' }, { k: 'islandwalk' }] } }), ['cantAttack'])]);
    if ((m = bare.match(/^each (other )?creature( you control)? has (protection|hexproof) from each of its colors$/))) return add(Object.values(COLORS).map((c) => bonus(query({ ...C, c: [c], ...(m[1] ? { oth: true } : {}), ...(m[2] ? { ctl: 'you' } : {}) }), [m[3] === 'protection' ? `pro${c}` : param('hexfrom', { c: [c] })])));
    if ((m = bare.match(/^~ has (protection|hexproof) from each color among (permanents|creatures) you control$/))) return add(Object.values(COLORS).map((c) => bonus('self', [m[1] === 'protection' ? `pro${c}` : param('hexfrom', { c: [c] })], { if: cnt({ ...(m[2] === 'creatures' ? C : {}), c: [c], ctl: 'you' }, 1) })));
    if (/^for each basic land type among lands you control, ~ has landwalk of that type$/.test(bare)) return add(Object.values(BASIC).map((x) => bonus('self', [`${x.toLowerCase()}walk`], { if: cnt({ st: [x], ctl: 'you' }, 1) })));
    if ((m = bare.match(/^~ has bushido x, where x is (.+)$/))) {
      const per = h.amount(m[1], { targets: [], it: 'self', itKind: 'perm' });
      return per ? add([{ kind: 'change', to: 'self', text: 'bushido X', triggers: ['blocks', 'becomesBlocked'].map((on) => ({ on, who: 'self', text: `~ gets +X/+X until end of turn, where X is ${m[1]}`.replace('~', 'It'), effects: [{ kind: 'pump', target: 'self', power: 1, toughness: 1, per }] })) }]) : false;
    }
    if ((m = bare.match(/^each (.+?) gets ([+-]\d+)\/([+-]\d+) as long as it's (a creature|not attacking or blocking|not attacking)$/))) {
      const q = h.noun(m[1]);
      return q ? add([{ kind: 'bonus', to: query({ ...q, ...(m[4] === 'a creature' ? { all: ['creature'] } : m[4] === 'not attacking' ? { atk: false } : { atk: false, blk: false }) }), power: Number(m[2]), toughness: Number(m[3]) }]) : false;
    }
    if ((m = bare.match(/^(as long as .+?, )?~ and (.+? you control) (get|have) (.+)$/)) && !/ and /.test(m[2])) {
      const st = [`~ ${m[3] === 'get' ? 'gets' : 'has'}`, `other ${m[2]} ${m[3]}`].map((x, i) => h.fixed().sentences(`${m[1] ?? ''}${x} ${i ? m[4] : m[4].replace(/ and have /, ' and has ')}`, { ...base }));
      return st.every(Boolean) ? add(st.flatMap((x) => x.statics)) : false;
    }
    if ((m = bare.match(/^enchanted creature gets ([+-]\d+)\/([+-]\d+)\. it gets ([+-]\d+)\/([+-]\d+) instead as long as (.+)$/))) {
      const c = h.condition(m[5], {});
      return c ? add([{ kind: 'bonus', to: 'attached', power: Number(m[1]), toughness: Number(m[2]), if: not(c) }, { kind: 'bonus', to: 'attached', power: Number(m[3]), toughness: Number(m[4]), if: c }]) : false;
    }
    if ((m = bare.match(/^(as long as ~ is (?:un)?tapped), (?:it's|~ is) (an? .+? with base power and toughness \d+\/\d+) and (can't be blocked)$/))) {
      const st = [`${m[1]}, ~ is ${m[2]}`, `${m[1]}, ~ ${m[3]}`].map((x) => h.fixed().sentences(x, { ...base }));
      return st.every(Boolean) ? add(st.flatMap((x) => x.statics)) : false;
    }
    if (/^you and permanents you control have protection from [a-z]+$/.test(bare)) { const q = proSource(bare.split(' from ')[1]); return q?.length === 1 ? add([{ kind: 'rule', rule: 'proPlayer', who: 'you', q: query(q[0]) }, bonus(query({ ctl: 'you' }), [param('pro', q[0])])]) : false; }
    if ((m = bare.match(/^(hexproof|protection) from (\w+), (\w+), and (\w+)$/)) && !COLORS[m[2]]) { const l = m.slice(2, 5).map(proSource); if (!l.every(Boolean)) return false; def.keywords.push(...l.flat().map((x) => param(m[1] === 'hexproof' ? 'hexfrom' : 'pro', x))); return true; }
    if (/^~ attacks each combat if able and can't attack its owner or planeswalkers its owner controls$/.test(bare)) return add([bonus('self', ['mustAttack']), bonus('self', ['cantAttack'], { if: { k: 'self', q: query({ own: 'opp' }) } })]);
    // "As long as A, X. Otherwise, Y."
    if ((m = bare.match(/^as long as (.+?), (.+)\. otherwise, (.+)$/))) {
      const c = h.condition(m[1], {});
      const host = /^(?:it|that creature) /;
      const [a, b] = [m[2], m[3]].map((x) => c && h.fixed().sentences(x.replace(host, /enchanted/.test(m[1]) ? 'enchanted creature ' : '~ '), { ...base }));
      if (!a || !b || [...a.statics, ...b.statics].some((x) => x.if || !['bonus', 'change', 'rule'].includes(x.kind))) return false;
      return add([...a.statics.map((x) => ({ ...x, if: c })), ...b.statics.map((x) => ({ ...x, if: not(c) }))]);
    }
    // "Each creature you control has vigilance if it's white, hexproof if it's blue, and trample if it's green."
    if ((m = bare.match(/^each (.+?) has (\w[\w ]* if it's \w+(?:, (?:and )?\w[\w ]* if it's \w+)+)$/))) {
      const q = h.noun(m[1]);
      const list = q && !q.c && m[2].split(/, (?:and )?/).map((x) => { const y = x.match(/^(.+?) if it's (\w+)$/); const k = y && h.keywordList(y[1]); return k && COLORS[y[2]] ? bonus(query({ ...q, c: [COLORS[y[2]]] }), k) : null; });
      return list && list.every(Boolean) ? add(list) : false;
    }
    if ((m = bare.match(/^(.+?) (can't attack(?: or block)?|can't block|can't be blocked|doesn't untap during its controller's untap step) (if|unless) ((?:it|that player|enchanted|its|~|her|his)\b.+)$/)) && !/ pays | blocked by/.test(bare)) {
      const host = /^enchanted /.test(m[1]);
      let c = h.condition(m[4].replace(/^(?:her|his) /, "~'s "), {});
      if (c?.k === 'hostOrSelf') c = { k: host ? 'host' : 'self', q: c.q };
      const to = c && h.fixed().subject(m[1], { ...base });
      if (c && (to === 'self' || to === 'attached') && !(host && /"self"/.test(JSON.stringify(c)))) return add([bonus(to, h.fixed().verbs(m[2], [], base)[0].keywords, { if: m[3] === 'if' ? c : not(c) })]);
    }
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

  /** "Tap enchanted creature": only ever printed where it is yours. */
  function cost(p, c) {
    const busy = c.sac || c.discard || c.tapOther || c.bounce || c.exileGy || c.counterFrom || c.crew;
    let m;
    if (!busy && (m = p.match(/^sacrifice (two|three|an?) (.+?) and ~$/)) && !c.sacSelf) { const q = h.noun(m[2]); if (!q) return false; c.sac = { q: query({ ...q, ctl: 'you' }), count: num(m[1]) }; c.sacSelf = true; return true; }
    if (busy || !(m = p.match(/^(tap|sacrifice) enchanted (?:creature|land|permanent)$/))) return false;
    c[m[1] === 'tap' ? 'tapOther' : 'sac'] = { q: query({ ctl: 'you', rel: [{ is: 'is', to: '@host' }] }), count: 1 };
    return true;
  }

  // --- triggers ----------------------------------------------------------------------------
  function event(text, base) {
    const s = text.trim();
    let m;
    const HOST = '(?:enchanted player|enchanted opponent)';
    if ((m = s.match(new RegExp(`^the beginning of ${HOST}'s (upkeep|draw step|end step|first main phase|precombat main phase)$`)))) return [{ on: { upkeep: 'upkeep', 'draw step': 'drawStep', 'end step': 'endStep' }[m[1]] ?? 'main1', player: 'host', eventPlayer: 'hostPlayer', it: 'self' }];
    if ((m = s.match(/^the beginning of the upkeep of enchanted (?:creature|permanent|land|artifact|enchantment)'s controller$/)) || (m = s.match(/^the beginning of enchanted (?:creature|permanent|land|artifact|enchantment)'s controller's (upkeep|draw step|end step)$/))) return [{ on: { 'draw step': 'drawStep', 'end step': 'endStep' }[m[1]] ?? 'upkeep', player: 'host', eventPlayer: 'triggerPlayer', it: 'self' }];
    if ((m = s.match(/^the beginning of the (end step|draw step|upkeep) of enchanted (?:creature|permanent|land|artifact|enchantment)'s controller$/))) return [{ on: { 'draw step': 'drawStep', 'end step': 'endStep', upkeep: 'upkeep' }[m[1]], player: 'host', eventPlayer: 'triggerPlayer', it: 'attachedTo' }];
    if ((m = s.match(/^~ enters (untapped|tapped)$/))) return [{ on: 'enters', who: 'self', it: 'self', selfToo: true, def: { when: { k: 'self', q: query({ tap: m[1] === 'tapped' }) } } }];
    // Several creatures attack a player, not a planeswalker.
    if ((m = s.match(/^(one|two|three|four) or more (.+?) attack (a player|an opponent|one of your opponents)( or a planeswalker they control)?$/))) {
      const q = h.noun(m[2]);
      if (!q || (q.ctl !== 'you' && m[3] !== 'one of your opponents')) return null;
      return [{ on: 'youAttack', player: 'you', eventPlayer: 'opponent', def: { when: cnt({ ...q, ctl: 'you', atk: true, ...(m[4] ? {} : { atPl: true }) }, num(m[1])) } }];
    }
    if ((m = s.match(/^~ attacks or blocks while (.+)$/))) { const c = h.condition(m[1], {}); return c ? ['attacks', 'blocks'].map((on) => ({ on, who: 'self', it: 'self', def: { when: c } })) : null; }
    // With two players nobody attacks anyone but you or your opponent: these never happen.
    if (/^(?:an opponent attacks another one of your opponents|a creature an opponent controls attacks one of your opponents|one or more creatures an opponent controls deal combat damage to one or more of your opponents)$/.test(s)) return [{ on: 'attacks', who: query({ ...C, ctl: 'opp' }), it: 'subject', eventPlayer: 'opponent', def: { when: { k: 'never' } } }];
    if (/^enchanted player is dealt damage$/.test(s)) return [{ on: 'playerDamaged', player: 'host', eventPlayer: 'hostPlayer', eventAmount: true, def: { batch: true } }];
    if ((m = s.match(new RegExp(`^${N} or more creatures your opponents control attack$`)))) return [{ on: 'youAttack', player: 'opp', def: { attackers: { min: num(m[1]) } } }];
    if ((m = s.match(/^~ or another (.+?) is turned face up$/))) { const q = h.noun(m[1]); return q ? [{ on: 'turnedUp', who: query(q), it: 'subject' }] : null; }
    if (/^~ attacks the player with the most life or tied for most life$/.test(s)) return [{ on: 'attacks', who: 'self', it: 'self', atPlayer: true, def: { when: { k: 'more', a: { n: 'life', who: 'opponent' }, b: { n: 'life', who: 'you' }, eq: true } } }];
    if ((m = s.match(/^you attack with creatures with total power (\d+) or greater$/))) return [{ on: 'youAttack', player: 'you', def: { when: { k: 'totalPower', min: Number(m[1]), atk: true } } }];
    if (/^you exert an? creature$/.test(s)) return [{ on: 'exerts', player: 'you', who: query(C), it: 'subject' }];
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
      [/,? for as long as ~ remains tapped$/, 'tapped'], [/ until end of combat$/, 'combat'],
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
    { const front = s.match(/^for as long as (.+?), (.+)$/); if (front && !/ for as long as /.test(front[2])) return clause(`${front[2]} for as long as ${front[1]}`, env); }
    if ((m = s.match(/^each player gains control of all (?:(permanents)|(.+?)) they own$/))) { const q = m[1] ? {} : h.noun(m[2]); return q ? [{ kind: 'ownersControl', q: query(q) }] : back(); }
    { const e = more(s, env); if (e) return e; back(); }
    // Paying saves both.
    if ((m = s.match(/^exile ~ and (target creature) unless that creature's controller pays ((?:\{\w+\})+)$/))) return perms(m[1], env) === 'chosen0' ? [{ kind: 'unless', who: 'controllerOf0', pay: { mana: m[2].toUpperCase() }, prompt: `Pay ${m[2].toUpperCase()}?`, effects: [{ kind: 'exile', target: 'self' }, { kind: 'exile', target: 'chosen0' }] }] : back();
    // "Destroy that creature and ~", "untap up to one target creature and up to one target land".
    if ((m = s.match(/^(destroy|tap|untap|exile|goad|regenerate) (.+)$/)) && / and |, /.test(m[2]) && !/^any number|\bboth\b| unless /.test(m[2])) {
      const parts = m[2].split(/, and |, | and (?!\/)/);
      const out = [];
      if (parts.length < 6 && parts.every((x) => /^(?:~$|it$|that |enchanted |equipped |another target |up to one (?:other )?target |target |all |each (?!other))/.test(x))) for (const x of parts) {
        const kept = [env.it, env.itKind];
        const e = h.clause(`${m[1]} ${x}`, env);
        if (!e) { out.length = 0; break; }
        if (x === '~') [env.it, env.itKind] = kept;
        out.push(...e);
      }
      if (out.length) { if (parts.length > 1) env.it = undefined; return out; }
      back();
    }
    if ((m = s.match(/^(untap|tap) and (goad) (.+)$/)) || (m = s.match(/^(tap) (.+) and (goad) it$/))) { const [a, b, x] = m[2] === 'goad' ? [m[1], m[2], m[3]] : [m[1], m[3], m[2]]; const o = perms(x, env); return o ? [{ kind: a, target: o }, { kind: b, target: o }] : back(); }
    if ((m = s.match(/^(~|that creature|it) and (that creature|~|up to one other target creature.*?|target .+?) (phase out|gain .+|can't .+|get .+)$/))) {
      const v = m[3].replace(/^phase /, 'phases ').replace(/^gain /, 'gains ').replace(/^get /, 'gets ');
      const kept = [env.it, env.itKind];
      const a = h.clause(`${m[1]} ${v}`, env);
      if (a && m[1] === '~') [env.it, env.itKind] = kept;
      const b = a && h.clause(`${m[2]} ${v}`, env);
      if (b) env.it = undefined;
      return b ? [...a, ...b] : back();
    }
    if ((m = s.match(/^have (.+?) (block|fight|exchange|gain|get|phase|attack|become)\b(.*)$/))) return clause(`${m[1]} ${m[2]}${/s$/.test(m[1]) ? '' : 's'}${m[3]}`, env) ?? h.clause(`${m[1]} ${m[2]}${/s$/.test(m[1]) ? '' : 's'}${m[3]}`, env);
    if ((m = s.match(/^choose ((?:another |up to one (?:other )?)?target .+)$/)) && !/ and |opponent|player/.test(m[1])) { const o = perms(m[1], env); return o ? [{ kind: 'noop' }] : back(); }
    if ((m = s.match(/^(?:enchanted|equipped) creature fights (.+)$/)) && env.permanent) { const o = perms(m[1], env); return /^chosen[01]$/.test(o ?? '') ? [{ kind: 'fight', a: 'attachedTo', b: o }] : back(); }
    // Only what you control can be sacrificed by you.
    if ((m = s.match(/^sacrifice (it|that (?:creature|artifact|permanent|land))$/)) && /^chosen\d$|^subject$/.test(env.it ?? '') && env.itKind === 'perm') {
      const isMine = (i) => /"ctl":"you"/.test(env.targets[i] ?? '');
      // "Target creature you control deals damage to any other target. Then sacrifice it."
      const at = /^chosen/.test(env.it) && !isMine(env.it[6]) ? env.targets.findIndex((_, i) => isMine(i)) : -1;
      return [{ kind: 'edict', player: 'you', q: query({ rel: [{ is: 'is', to: `@${at >= 0 ? `chosen${at}` : env.it}` }] }), count: 1 }];
    }
    if ((m = s.match(/^that player sacrifices that creature$/)) && env.it === 'attachedTo') return [{ kind: 'sacrifice', target: 'attachedTo' }];
    // Sizes and abilities in either order.
    if ((m = s.replace(/^until end of turn, (.+)$/, '$1 until end of turn').match(/^(.+?) until end of turn(.*)$/))) {
      const t = m[1] + m[2];
      let g;
      if ((g = t.match(/^(.+?) gains? (.+?) and gets? ([+-])x\/([+-])(x|0), where x is (.+)$/)) || (g = t.match(/^(.+?) gains? (.+?) and gets? ([+-])x\/([+-])(x|0)()$/))) {
        const o = perms(g[1], env);
        const kws = o && h.keywordList(g[2]);
        const inner = { ...env, it: o, itKind: 'perm' };
        const per = kws && (g[6] ? (/^its (?:power|toughness)$/.test(g[6]) && /^chosen\d|^self|^subject/.test(o) ? { n: g[6].slice(4), of: o } : h.amount(g[6], inner)) : env.hasX ? { n: 'x' } : null);
        const w = (x) => (x === '-' ? -1 : 1);
        return per ? [{ kind: 'pump', target: o, power: w(g[3]), toughness: g[5] === 'x' ? w(g[4]) : 0, per }, ...pump(o, kws)] : back();
      }
      if ((g = t.match(/^(.+?) gets? ([+-]\d+)\/([+-]\d+) for each (.+?) and gains? (.+)$/))) {
        const o = perms(g[1], env);
        const kws = o && h.keywordList(g[5]);
        const per = kws && h.each(g[4], env);
        return per ? [{ kind: 'pump', target: o, power: Number(g[2]), toughness: Number(g[3]), per }, ...pump(o, kws)] : back();
      }
      if ((g = t.match(/^(.+?) gains? protection from (artifacts|colorless) or from the color of your choice$/))) {
        const o = perms(g[1], env);
        const other = param('pro', g[2] === 'artifacts' ? { t: ['artifact'] } : { cl: true });
        return o ? [{ kind: 'choose', prompt: 'Choose what it gains protection from', options: [{ text: g[2], effects: pump(o, [other]) }, ...Object.entries(COLORS).map(([w, c]) => ({ text: w, effects: pump(o, [`pro${c}`]) }))] }] : back();
      }
      if ((g = t.match(/^(.+?) gains? protection from the card type of your choice$/))) {
        const o = perms(g[1], env);
        return o ? [{ kind: 'choose', prompt: 'Choose a card type', options: ['artifact', 'creature', 'enchantment', 'instant', 'land', 'planeswalker', 'sorcery'].map((x) => ({ text: x, effects: pump(o, [param('pro', { t: [x] })]) })) }] : back();
      }
      if ((g = t.match(/^(.+?) gets? ([+-]\d+)\/([+-]\d+) or ([+-]\d+)\/([+-]\d+)$/))) { const o = perms(g[1], env); const p = (a, b) => ({ text: `${a}/${b}`, effects: [{ kind: 'pump', target: o, power: Number(a), toughness: Number(b) }] }); return o ? [{ kind: 'choose', prompt: 'Choose one', options: [p(g[2], g[3]), p(g[4], g[5])] }] : back(); }
      if ((g = t.match(/^(.+?) loses? (.+?) or (.+)$/)) && !/ and |abilities/.test(t)) { const o = perms(g[1], env); const [a, b] = o ? [h.keywordList(g[2]), h.keywordList(g[3])] : []; const l = (k) => [{ kind: 'change', target: o, change: { lose: k } }]; return a && b ? [{ kind: 'choose', prompt: 'Choose what it loses', options: [{ text: g[2], effects: l(a) }, { text: g[3], effects: l(b) }] }] : back(); }
      if ((g = t.match(/^(.+?) loses? (.+?) and gains? (.+)$/)) && !/abilities/.test(g[2])) { const o = perms(g[1], env); const [a, b] = o ? [h.keywordList(g[2]), h.keywordList(g[3])] : []; return a && b ? [{ kind: 'change', target: o, change: { lose: a } }, ...pump(o, b)] : back(); }
      if ((g = t.match(/^(.+?) gets? ([+-]\d+)\/([+-]\d+) and loses? (.+)$/)) && !/abilities/.test(g[4])) { const o = perms(g[1], env); const a = o && h.keywordList(g[4]); return a ? [{ kind: 'pump', target: o, power: Number(g[2]), toughness: Number(g[3]) }, { kind: 'change', target: o, change: { lose: a } }] : back(); }
    }
    // For good: "it loses defender and gains trample", "that creature becomes green".
    if (!/until|this turn|for as long/.test(s)) {
      if ((m = s.match(/^(~|it|that creature) loses (.+?)(?: and gains (.+))?$/)) && !/abilities|life|\bcounters?\b/.test(m[2])) { const o = perms(m[1], env); const a = o && h.keywordList(m[2]), b = m[3] ? h.keywordList(m[3]) : []; return a && b ? [{ kind: 'changeWhile', target: o, change: { lose: a }, ...(b.length ? { keywords: b } : {}) }] : back(); }
      if (/^(?:it|that creature|~|target .+?) (?:becomes|is|gains) /.test(s) && !/ becomes (?:the target|blocked|tapped|untapped|a copy|monstrous|renowned|prepared|unprepared|suspected)/.test(s) && !/ gains (?!haste$)/.test(s)) {
        if ((m = s.match(/^(it|that creature|~) gains haste$/))) { const o = perms(m[1], env); return o ? [{ kind: 'haste', target: o }] : back(); }
        const c = changing(s, env);
        if (c) return [{ kind: 'changeWhile', ...c }];
        back();
      }
    }
    if (/^(?:simultaneously )?untap all tapped creatures and tap all untapped creatures$/.test(s)) return [{ kind: 'tapSwap', q: query(C) }];
    if (/^that player simultaneously untaps each tapped artifact, creature, and land they control and taps each untapped artifact, creature, and land they control$/.test(s) && env.eventPlayer) return [{ kind: 'tapSwap', q: query({ t: ['artifact', 'creature', 'land'], rel: [{ is: 'controlledBy', to: '@who' }] }) }];
    if ((m = s.match(/^you win the game if (.+)$/))) { const c = h.condition(m[1], env); return c ? [{ kind: 'cond', if: c, effects: [{ kind: 'winGame', player: 'you' }] }] : back(); }
    if (/^skip the untap step of that turn$/.test(s)) return [{ kind: 'skipNext', player: 'you', what: 'untap' }];
    if (/^target player takes two extra turns after this one$/.test(s)) { const p = who('target player'); return p ? [{ kind: 'extraTurn', player: p }, { kind: 'extraTurn', player: p }] : back(); }
    if ((m = s.match(/^at the beginning of that turn's end step, (.+)$/)) && env.prior?.some((x) => x.kind === 'extraTurn')) { const e = h.clause(m[1], env); return e ? [{ kind: 'delay', at: 'nextTurnEnd', effects: e }] : back(); }
    if ((m = s.match(/^at the beginning of (?:combat this turn|that combat), (.+)$/)) && !/until|if able/.test(m[1])) { const e = h.clause(m[1], env); return e ? [{ kind: 'delay', at: 'combat', effects: e }] : back(); }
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
        if (q && !q.ctl) { addTarget(env, query({ ...q, ctl: 'you' })); addTarget(env, query({ ...q, ctl: 'opp' })); if (/ controlled by different players$/.test(m[1])) return [{ kind: 'exchangeControl', a: 'chosen0', b: 'chosen1' }]; back(); at(env); }
        const kind = two[1].match(/^(.+?)( you don't control)?( that share a (?:card|permanent) type)?$/);
        const q1 = h.noun(kind[1]);
        if (q1 && !q1.ctl) {
          const q2 = { ...q1, ...(kind[2] ? { ctl: 'opp' } : {}) };
          addTarget(env, query(q2));
          addTarget(env, query({ ...q2, diff: true, ...(kind[3] ? { rel: [{ is: 'shareCardType', to: '@chosen0' }] } : {}) }));
          return [{ kind: 'exchangeControl', a: 'chosen0', b: 'chosen1' }];
        }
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
    if ((m = s.match(/^(that player|target player|target opponent) untaps (an?|up to \w+) (.+?) they control$/))) { const p = who(m[1]); const q = p && h.noun(m[3]); return q ? [{ kind: 'tapAnyNumber', act: 'untap', player: p, q: query(q), ...(/^an?$/.test(m[2]) ? { min: 1 } : {}), max: num(m[2].replace('up to ', '')) }] : back(); }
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
      if (r) return [{ kind: 'emblem', text: h.sentence(s, env).replace(/\?$/, ''), until, static: r }];
    }
    return back();
  }
  /** Conditions about what the ability is about, printed at the end. */
  function about(t, env) {
    let m;
    const is = (q) => (env.it === 'attachedTo' ? { k: 'host', q: query(q) } : /^(?:chosen\d|subject|self)$/.test(env.it ?? '') && env.itKind === 'perm' ? { k: 'is', of: env.it, q: query(q) } : null);
    if ((m = t.match(/^(?:it|that creature|that permanent) (attacked|didn't attack|blocked) this turn$/))) { const c = is({ foughtNow: m[1] === 'blocked' ? 'blocked' : 'attacked' }); return c && (m[1][0] === 'd' ? not(c) : c); }
    if ((m = t.match(/^(?:it|that creature|that permanent) has mana value (\d+) or (less|greater)$/))) return is({ [m[2] === 'less' ? 'mvmax' : 'mvmin']: Number(m[1]) });
    if ((m = t.match(/^(?:it|that creature|that permanent)(?:'s| is) (?:an? )?(\w+)$/))) { const q = COLORS[m[1]] ? { c: [COLORS[m[1]]] } : h.noun(m[1]); return q && is(q); }
    return null;
  }
  /** Further effects of these rules. */
  function more(s, env) {
    let m;
    const back = ((b) => () => { h.restore(env, b); at(env); return null; })(h.snapshot(env));
    if (env.pair && env.it === 'subject' && /\bthe other creature\b/.test(s)) return h.clause(s.replace(/\bthe other creature\b/g, 'that creature'), env);
    // "Sacrifices an artifact, a creature and a land": one of each.
    if ((m = s.match(/^((?:each player|each opponent|target player|target opponent|that player|you) sacrifices?|sacrifice) (an? .+? and an? .+?)( of their choice| of your choice)?$/))) {
      const list = m[2].split(/,? and (?=an? )|, (?=an? )/);
      const qs = list.map((x) => (/^an? [a-z -]+$/.test(x) && !/ and | or /.test(x) ? h.noun(x.replace(/^an? /, '')) : null));
      const first = qs.every((q) => q && !q.ctl && !q.oth) && h.clause(`${m[1]} ${list[0]}${m[3] ?? ''}`, env);
      if (!first || first.length !== 1 || first[0].kind !== 'edict') return back();
      delete env.paidOne;
      return qs.map((q) => ({ ...first[0], q: query(q) }));
    }
    if ((m = s.match(/^return (another permanent you control that .+) to its owner's hand$/)) && env.permanent) {
      const q = h.noun(m[1].replace(/^another /, 'other '));
      if (!q || q.ctl !== 'you' || !q.oth) return back();
      const { ctl, ...rest } = q;
      return [{ kind: 'edict', player: ctl, q: query(rest), count: 1, act: 'hand' }];
    }
    if ((m = s.match(/^at end of combat, (.+)$/))) { const e = h.clause(m[1], env); return e ? [{ kind: 'delay', at: 'endCombat', effects: e }] : back(); }
    if ((m = s.match(/^(destroy|sacrifice|exile|tap|untap) (it|that creature|that permanent|~) if (.+)$/)) || (m = s.match(/^(untap) (~) if (.+)$/))) { const c = about(m[3], env); const e = c && h.clause(`${m[1]} ${m[2]}`, env); return e ? [{ kind: 'cond', if: c, effects: e }] : back(); }
    if ((m = s.match(/^(.+?) for each (?:creature|permanent) tapped this way$/)) && /"tapAnyNumber"/.test(JSON.stringify(env.prior ?? []))) {
      const e = h.clause(m[1].replace(/\bthey\b/, 'they'), env);
      const one = e?.length === 1 && !e[0].per && !e[0].keywords?.length && ['pump', 'gainLife', 'damage', 'draw', 'addCounters', 'loseLife', 'createTokens', 'mill'].includes(e[0].kind);
      return one ? [{ ...e[0], per: { n: 'mem' } }] : back();
    }
    if ((m = s.match(/^(you may )?suspect (.+)$/)) || (m = s.match(/^()(.+?) becomes suspected$/))) { const o = perms(m[2], env); const e = o && [{ kind: 'suspect', target: o }]; return e ? (m[1] ? [{ kind: 'may', prompt: 'Suspect it?', effects: e }] : e) : back(); }
    if ((m = s.match(/^(it|that creature|enchanted creature|~)(?:'s| is) no longer suspected$/))) { const o = perms(m[1], env); return o ? [{ kind: 'suspect', target: o, off: true }] : back(); }
    if ((m = s.match(/^(.+?) attacks? (?:you|the opponent) this (?:turn|combat) if able$/))) {
      const o = perms(m[1], env);
      const mine = o && (o === 'self' || (/^chosen(\d)$/.test(o) && /"ctl":"you"/.test(env.targets[Number(o[6])])));
      const theirs = o && /^chosen\d$/.test(o) && /"ctl":"opp"/.test(env.targets[Number(o[6])]);
      return (/ the opponent /.test(s) ? o : theirs) && (mine || theirs || / the opponent /.test(s)) ? (/^chosen\d$/.test(o) && !mine && !theirs
        // Only your own creatures can attack that opponent.
        ? [{ kind: 'cond', if: { k: 'is', of: o, q: query({ ctl: 'you' }) }, effects: pump(o, ['mustAttack', 'attacksPlayer']) }] : pump(o, ['mustAttack', 'attacksPlayer'])) : back();
    }
    // Players for a while.
    if ((m = s.match(/^(?:(until end of turn|until (?:the beginning of )?your next turn), )?you gain (hexproof|shroud|protection from .+?)(?: (until end of turn|until your next turn))?$/)) && (m[1] || m[3])) {
      const until = /next/.test(m[1] ?? m[3]) ? 'yourNextTurn' : 'endOfTurn';
      const em = (st, text) => ({ kind: 'emblem', text, until, static: st });
      if (m[2] === 'protection from the color of your choice') return [{ kind: 'choose', prompt: 'Choose a color', options: Object.entries(COLORS).map(([w, c]) => ({ text: w, effects: [em([{ kind: 'rule', rule: 'proPlayer', who: 'you', q: query({ c: [c] }) }], `You have protection from ${w}`)] })) }];
      if (m[2] === 'hexproof' || m[2] === 'shroud') return [em([{ kind: 'rule', rule: m[2], who: 'you' }], `You have ${m[2]}`)];
      const st = rule(`you have ${m[2]}`, {});
      return st ? [em(st, `You have ${m[2]}`)] : back();
    }
    if ((m = s.match(/^(?:until (?:end of turn|(?:the beginning of )?your next turn), )?your life total can't change(?: until end of turn| this turn)?$/)) && s !== "your life total can't change") return [{ kind: 'emblem', text: "Your life total can't change", until: /next/.test(s) ? 'yourNextTurn' : 'endOfTurn', static: [{ kind: 'rule', rule: 'lifeLocked', who: 'you' }] }];
    if (/^players gain hexproof until end of turn$/.test(s)) return [{ kind: 'emblem', text: 'Players have hexproof', until: 'endOfTurn', static: [{ kind: 'rule', rule: 'hexproof', who: 'any' }] }];
    // "Until your next turn, creatures your opponents control attack each combat if able": also those that come later.
    if ((m = s.match(/^((?:each |all )?creatures?(?: .+?)?) attacks? each combat if able until the beginning of your next turn$/))) { const q = h.noun(m[1].replace(/^(?:each|all) /, '')); return q ? [{ kind: 'emblem', text: h.sentence(s, env).replace(/\?$/, ''), until: 'yourNextTurn', static: [bonus(query(q), ['mustAttack'])] }] : back(); }
    if ((m = s.match(/^(until the beginning of your next turn|this turn), (creatures(?: .+?)? can't (?:attack|block)(?: .+)? unless their controller pays .+)$/))) {
      const st = rule(m[2], {});
      return st && !/"n":"x"/.test(JSON.stringify(st)) ? [{ kind: 'emblem', text: h.sentence(s, env).replace(/\?$/, ''), until: m[1] === 'this turn' ? 'endOfTurn' : 'yourNextTurn', static: st }] : back();
    }
    if ((m = s.match(/^exchange (target opponent|target player)'s life total with ~'s (power|toughness)$/)) && env.permanent) { const p = h.player(m[1], env); return p ? [{ kind: 'lifeSwap', a: p, b: m[2] === 'power' ? 'selfPower' : 'selfToughness' }] : back(); }
    if ((m = s.match(/^(.+? gets? [+-]\d+\/[+-]\d+) and (.+? gets? [+-]\d+\/[+-]\d+) until end of turn$/))) { const a = h.clause(`${m[1]} until end of turn`, env); const b = a && h.clause(`${m[2]} until end of turn`, env); return b ? [...a, ...b] : back(); }
    if ((m = s.match(/^until end of turn, (~ gets? [+-]\d+\/[+-]\d+) and (creatures you control gain [a-z ]+)$/))) { const a = h.clause(`${m[1]} until end of turn`, env); const b = a && h.clause(`${m[2]} until end of turn`, env); return b ? [...a, ...b] : back(); }
    if (/^switch (?:its|his|her) power and toughness until end of turn$/.test(s) && env.itKind === 'perm' && env.it) return [{ kind: 'switchPT', target: env.it }];
    if ((m = s.match(/^(.+?) gets? ([+-]\d+)\/([+-]\d+) until end of turn for each creature (blocking it|it's blocking)$/))) { const o = perms(m[1], env); const to = { self: '@self', subject: '@subject' }[o]; return to ? [{ kind: 'pump', target: o, power: Number(m[2]), toughness: Number(m[3]), per: { n: 'count', q: query({ ...C, rel: [{ is: m[4] === 'blocking it' ? 'blocking' : 'blockedBy', to }] }) } }] : back(); }
    if ((m = s.match(/^destroy the creature with the least power$/))) return [{ kind: 'edict', player: 'you', any: true, act: 'bury', q: query({ ...C, extreme: 'leastPower' }), count: 1 }];
    // The player of the event does something of their own.
    if ((m = s.match(/^that player may (.+)$/)) && env.eventPlayer && env.eventPlayer !== 'you' && !/target/.test(s)) {
      const inner = { ...env, targets: [], who: undefined, eventPlayer: undefined, trigger: false, it: undefined, itKind: undefined };
      const e = !/~|\b(?:it|that)\b/.test(m[1]) && h.effects(`you may ${m[1].replace(/\btheir\b/g, 'your').replace(/\bthey control\b/g, 'you control')}`, inner);
      if (e && !inner.targets.length && !/"gather"/.test(JSON.stringify(e))) return [{ kind: 'forPlayers', who: env.eventPlayer, act: true, effects: e }];
      back();
    }
    if ((m = s.match(/^each opponent who (doesn't )?controls? (.+?) (loses \d+ life|discards a card|sacrifices an? [a-z ]+)$/))) {
      const c = h.condition(`an opponent ${m[1] ? 'controls no' : 'controls'} ${m[1] ? m[2].replace(/^an? /, '') : m[2]}`, {});
      const e = c && h.clause(`each opponent ${m[3]}`, env);
      return e ? [{ kind: 'cond', if: c, effects: e }] : back();
    }
    if ((m = s.match(/^that player untaps ~ and gains control of it$/)) && env.eventPlayer && env.permanent) return [{ kind: 'untap', target: 'self' }, { kind: 'takeControl', target: 'self', to: env.eventPlayer }];
    if ((m = s.match(/^(each player|defending player|you) sacrifices? half the (.+?) (?:they|you) control(?: of their choice)?, rounded (up|down)$/)) || (m = s.match(/^(sacrifice) half the (.+?) you control, rounded (up|down)$/))) {
      const q = h.noun(m[2]);
      if (!q || q.ctl) return back();
      const each_ = (p, ctl) => ({ kind: 'edict', player: p, q: query(q), count: 1, per: { n: 'half', a: { n: 'count', q: query({ ...q, ctl }) }, ...(m[3] === 'up' ? { up: true } : {}) } });
      return m[1] === 'each player' ? [each_('you', 'you'), each_('opponent', 'opp')] : m[1] === 'defending player' ? [each_('opponent', 'opp')] : [each_('you', 'you')];
    }
    if ((m = s.match(/^(target opponent) chooses a (creature|[a-z]+ creature) they control$/)) || (m = s.match(/^(each opponent) chooses a (creature|[a-z]+ creature) they control$/))) {
      const p = h.player(m[1], env); at(env);
      const q = p && h.noun(m[2]);
      if (!q) return back();
      env.it = 'mem'; env.itKind = 'perm'; env.noted = true;
      return [{ kind: 'edict', player: p, q: query(q), count: 1, act: 'note' }];
    }
    if ((m = s.match(/^the (?:other|rest of the) (.+?) (?:they|that player) controls? can't block this turn$/)) && env.itKind === 'perm' && /^chosen\d$|^mem$/.test(env.it ?? '')) {
      const q = h.noun(m[1]);
      const theirs = env.it === 'mem' ? env.noted : /"ctl":"opp"/.test(env.targets[Number(env.it[6])] ?? '');
      return q && !q.ctl && theirs ? pump(query({ ...q, ctl: 'opp', rel: [{ is: 'not', to: `@${env.it}` }] }), ['cantBlock']) : back();
    }
    if (/^you gain control of (?:it|that creature|those creatures)$/.test(s) && env.noted) return [{ kind: 'takeControl', target: 'mem' }];
    if (/^you and that opponent each gain control of all creatures the other controls until end of turn$/.test(s)) { env.it = undefined; return [{ kind: 'swapSides', q: query(C) }]; }
    if (/^target opponent gains control of all creatures you control until end of turn and you gain control of all creatures that opponent controls until end of turn$/.test(s)) return [{ kind: 'swapSides', q: query(C) }];
    if (/^your life total becomes equal to your starting life total$/.test(s)) return [{ kind: 'startingLife', player: 'you' }];
    if ((m = s.match(/^(target (?!creature blocks).+?) blocks (target (?:attacking )?creature(?: you control)?) this turn if able$/))) { const a = perms(m[1], env); const b = a && perms(m[2].replace('target ', 'another target '), env); return b ? [{ kind: 'mustBlockIt', target: a, attacker: b }] : back(); }
    if ((m = s.match(/^(?:it|that creature|those creatures) becomes? an? enchantment$/)) && env.it) return [{ kind: 'changeWhile', target: env.it, change: { types: ['enchantment'], subs: [] } }];
    if ((m = s.match(/^creatures that were blocked by that creature this combat gain (.+?) until end of turn$/)) && /^chosen\d$/.test(env.it ?? '')) { const k = h.keywordList(m[1]); return k ? pump(query({ ...C, rel: [{ is: 'blockedByNow', to: `@${env.it}` }] }), k) : back(); }
    if ((m = s.match(/^((?:destroy|sacrifice|exile) .+) at end of combat$/))) { const e = h.clause(m[1], env); return e ? [{ kind: 'delay', at: 'endCombat', effects: e }] : back(); }
    if ((m = s.match(/^at the beginning of the next end step, ((?:destroy|sacrifice|exile) (?:it|that creature) if .+)$/))) { const e = h.clause(m[1], env); return e ? [{ kind: 'delay', effects: e }] : back(); }
    if ((m = s.match(/^at the beginning of each combat this turn, (.+)$/))) { const e = h.effects(m[1], { ...env, targets: [], it: undefined }); return e && !/chosen|subject/.test(JSON.stringify(e)) ? [{ kind: 'emblem', text: `At the beginning of each combat this turn, ${m[1]}`, until: 'endOfTurn', triggers: [{ on: 'beginCombat', player: 'any', text: h.sentence(m[1], env).replace(/\?$/, ''), effects: e }] }] : back(); }
    if ((m = s.match(/^goad all suspected creatures$/))) return [{ kind: 'goad', target: query({ ...C, susp: true }) }];
    if ((m = s.match(/^(~) and that creature are goaded for as long as you control ~$/)) && /^chosen\d$/.test(env.it ?? '')) return ['self', env.it].map((target) => ({ kind: 'goad', target, how: 'controlled' }));
    if ((m = s.match(/^(.+?) gains? (.+?) until your next upkeep$/))) { const o = perms(m[1], env); const k = o && h.keywordList(m[2]); return k ? pump(o, k, { duration: 'yourNextTurn' }) : back(); }
    if ((m = s.match(/^creatures you control gain protection from each of that permanent's colors until end of turn$/)) && /^chosen\d$/.test(env.it ?? '')) return Object.values(COLORS).map((c) => ({ kind: 'cond', if: { k: 'is', of: env.it, q: query({ c: [c] }) }, effects: pump(query({ ...C, ctl: 'you' }), [`pro${c}`]) }));
    if ((m = s.match(/^destroy all (.+?) or (?:destroy )?all (.+)$/))) {
      const list = [m[1], m[2]].map((x) => h.noun(x));
      return list.every(Boolean) ? [{ kind: 'choose', prompt: 'Choose what to destroy', options: list.map((q, i) => ({ text: `All ${m[i + 1]}`, effects: [{ kind: 'destroy', target: query(q) }] })) }] : back();
    }
    if (/^creatures destroyed this way can't be regenerated$/.test(s) && env.prior?.at(-1)?.kind === 'choose') { for (const o of env.prior.at(-1).options) for (const x of o.effects) if (x.kind === 'destroy' && /"creature"/.test(x.target)) x.noRegen = true; return [{ kind: 'noop' }]; }
    if (env.eventPlayer === 'hostPlayer' && (m = s.match(/^they (lose|draw|discard|mill|sacrifice|gain)\b(.*)$/))) return h.clause(`that player ${m[1]}s${m[2]}`, env);
    if ((m = s.match(/^you and ((?:permanents|creatures|each permanent|each creature|planeswalkers) you control(?: .+)?) gain hexproof until end of turn$/))) { const o = perms(m[1], env); return o ? [{ kind: 'emblem', text: 'You have hexproof', until: 'endOfTurn', static: [{ kind: 'rule', rule: 'hexproof', who: 'you' }] }, { kind: 'pump', target: o, power: 0, toughness: 0, keywords: ['hexproof'] }] : back(); }
    return null;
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
    let m;
    const before = out.at(-1);
    // "If ~ was kicked, that creature gets +4/+4 until end of turn instead."
    if ((m = line.match(/^if (.+?), (?:instead )?(.+?)(?: instead)?$/)) && /\binstead\b/.test(line) && before && !env.many) {
      const snap = h.snapshot(env);
      const c = h.condition(m[1], env);
      const slots = env.targets.length;
      const e = c && h.clause(m[2], env);
      if (e?.length === 1 && env.targets.length === slots && e[0].kind === before.kind && JSON.stringify(e[0].target) === JSON.stringify(before.target) && JSON.stringify(e[0].player) === JSON.stringify(before.player)) { out.pop(); return { effects: [{ kind: 'cond', if: c, effects: e, otherwise: [before] }], used: 1 }; }
      h.restore(env, snap);
      return null;
    }
    if (/^an? (?:creature|permanent|artifact) destroyed this way can't be regenerated$/.test(line) && before) {
      const d = before.kind === 'destroy' ? before : before.kind === 'cond' && before.effects.length === 1 && !before.otherwise && before.effects[0].kind === 'destroy' ? before.effects[0] : null;
      if (!d) return null;
      d.noRegen = true;
      return { effects: [], used: 1 };
    }
    if ((m = line.match(/^if ((?:it's|you|your|an opponent) [^,]+), (.+)$/)) && !/\b(?:do|does|don't|can't|this way|instead)\b/.test(line) && /\b(?:them|they|those creatures)\b/.test(m[2])) {
      const c = h.condition(m[1], { ...env, targets: [], it: undefined });
      const f = c && follow([m[2]], env, out);
      return f ? { effects: [{ kind: 'cond', if: c, effects: f.effects }], used: 1 } : null;
    }
    if ((m = line.match(/^destroy any of them that are (\w+)$/)) && env.many) { const q = h.noun(m[1]); return q ? { effects: env.targets.map((_t, i) => ({ kind: 'cond', if: { k: 'is', of: `chosen${i}`, q: query(q) }, effects: [{ kind: 'destroy', target: `chosen${i}` }] })), used: 1 } : null; }
    if (/^(?:it|they|that creature|those creatures) can't be regenerated$/.test(line) && before?.kind === 'destroy') { before.noRegen = true; return { effects: [], used: 1 }; }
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
      if (last.side === 'chosen0') about.push(query({ ...q, rel: [...(q.rel ?? []), { is: 'controlledBy', to: '@chosen0' }] }));
      else if (last.side) return null;
      else about.push(last.target);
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
    if ((m = s.match(/^at the beginning of your next upkeep, (pay (?:\{[^}]+\})+\. if you don't, you lose the game)$/))) { const e = effects(m[1], env); return e && [{ kind: 'delay', at: 'yourUpkeep', effects: e }]; }
    if ((m = s.match(/^(sacrifice (an?|another|two|three) (.+?))(?:, then ([^.]+))?\. if you can't(?: sacrifice an? \w+)?, (.+)$/))) {
      const n = m[2] === 'another' ? 1 : num(m[2]);
      const q = h.noun((m[2] === 'another' ? 'other ' : '') + m[3].replace(/ of your choice$/, ''));
      const snap = h.snapshot(env);
      const a = q && h.effects(m[1] + (m[4] ? `, then ${m[4]}` : ''), env);
      h.restore(env, snap);
      const b = a && h.effects(m[5], env);
      return b ? [{ kind: 'cond', if: cnt({ ...q, ctl: 'you' }, n), effects: a, otherwise: b }] : null;
    }
    if ((m = s.match(/^that player sacrifices (an?|two) (.+?)(?: of their choice)?\. if (?:the player|they) can't, (.+)$/)) && env.eventPlayer) {
      const q = h.noun(m[2]);
      const b = q && h.effects(m[3], env);
      return b ? [{ kind: 'cond', if: { k: 'amt', a: { n: 'controls', of: env.eventPlayer, q: query(q) }, min: num(m[1]) }, effects: [{ kind: 'edict', player: env.eventPlayer, q: query(q), count: num(m[1]) }], otherwise: b }] : null;
    }
    if ((m = s.match(/^pay ((?:\{[^}]+\})+)\. if you don't, you lose the game$/))) return [{ kind: 'may', prompt: `Pay ${m[1].toUpperCase()}? If you don't, you lose the game`, cost: m[1].toUpperCase(), effects: [], otherwise: [{ kind: 'loseGame', player: 'you' }] }];
    if ((m = s.match(/^each player gains control of (?:all|each) (.+?)$/))) return null;
    if ((m = s.match(/^that player may pay ((?:\{[^}]+\})+)\. if the player does, untap (?:the|that) creature$/)) && env.eventPlayer) return [{ kind: 'may', who: env.eventPlayer, prompt: `Pay ${m[1].toUpperCase()} to untap it?`, cost: m[1].toUpperCase(), effects: [{ kind: 'untap', target: 'attachedTo' }] }];
    if ((m = s.match(/^that player sacrifices (?:that creature|it) unless they pay ((?:\{[^}]+\})+)$/)) && env.eventPlayer) return [{ kind: 'may', who: env.eventPlayer, prompt: `Pay ${m[1].toUpperCase()}? If you don't, sacrifice it`, cost: m[1].toUpperCase(), effects: [], otherwise: [{ kind: 'sacrifice', target: 'attachedTo' }] }];
    if ((m = s.match(/^(.+)\. each opponent attacking that player (?:does the same|(?:untaps|draws|gains) .+ they control)$/)) && env.attacked) {
      const e = h.effects(m[1], env);
      return e ? [...e, { kind: 'cond', if: { k: 'hostIs', who: 'you' }, effects: [{ kind: 'forPlayers', who: 'eachOpponent', act: true, effects: e }] }] : null;
    }
    if (/^the player with the lowest life total gains control of ~\. if two or more players are tied for lowest life total, you choose one of them, and that player gains control of ~$/.test(s)) {
      const life = (w) => ({ n: 'life', who: w }), give = (to) => [{ kind: 'takeControl', target: 'self', ...(to ? { to } : {}) }];
      return [{ kind: 'cond', if: { k: 'more', a: life('opponent'), b: life('you') }, effects: give(), otherwise: [{ kind: 'cond', if: { k: 'more', a: life('you'), b: life('opponent') }, effects: give('opponent'), otherwise: [{ kind: 'choose', prompt: 'Choose who gains control of it', options: [{ text: 'You', effects: give() }, { text: 'Your opponent', effects: give('opponent') }] }] }] }];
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
    return loop(s.split(/\.\s+/), env);
  }
  /** Sentence by sentence, with the ways to go on from one to the next that only this file knows. */
  function loop(list, env) {
    if (list.length < 2 || /"/.test(list.join())) return null;
    const out = [], earlier = env.prior ?? [];
    for (let i = 0; i < list.length; i++) {
      const line = list[i];
      env.prior = [...earlier, ...out];
      const f = i > 0 ? follow(list.slice(i), env, out) : null;
      if (f) { out.push(...f.effects); i += f.used - 1; continue; }
      if (i > 0 && (/^(?:then )?(?:if|when) (?:you|they|the player|that player|the first player) (?:do|does|can't|don't|doesn't)\b|^otherwise\b|\binstead\b|this way\b|^for each\b|^you may [^.]*\bpay\b/.test(line) || /^(?:then )?(?:if|when) (?:you|they|the player|that player) (?:do|does|can't|don't|doesn't)\b/.test(list[i + 1] ?? ''))) {
        // The rest belongs together.
        if (/^(?:then )?(?:if|when) (?:you|they|the|that|no)\b|^otherwise|\binstead\b/.test(line) || /this way\b/.test(line) && !out.some((x) => x.kind === 'tapAnyNumber')) return null;
        const e = /^(?:then )?(?:if|when) /.test(list[i + 1] ?? '') ? h.effects(list.slice(i).join('. ').replace(/^then /, ''), env) : null;
        if (e) return [...out, ...e];
      }
      if (env.many && /\b(?:it|that creature|they|them|those creatures)\b/.test(line)) return null;
      const e = h.effects(line, env);
      if (!e) return null;
      out.push(...e);
    }
    return out.length ? out : null;
  }

  const KEPT = /^(?:boast|exhaust|forecast|max speed|channel|cycling|cohort|renew|solved|to solve|grandeur|kicker|companion|splice onto arcane|specialize|\w+cycling|partner|escalate|visit|case|power-up|gift|prize|secret|activate|station|imprint)\b/i;
  /** The text without flavour names of abilities and with the short name of a legendary card written out. */
  function plainText(card, meta, raw) {
    let out = raw.split('\n').map((l) => { const m = l.match(/^([A-Z0-9][\w' ,!.-]{2,38}) — (?=[A-Z{~\d])/); return m && !KEPT.test(m[1]) && !/[.:]/.test(m[1]) ? l.slice(m[0].length) : l; }).join('\n');
    const first = card.name.split(' // ')[0].split(/[ ,]/)[0];
    if (meta.supertypes.includes('legendary') && first.length > 3 && first !== card.name && !singular.has(first.toLowerCase()) && !/^(?:the|king|lord|lady|captain|queen|general|master|doctor|great|black|white|blue|green|red)$/i.test(first)) { const whole = card.name.split(' // ')[0]; out = out.split(whole).join('\u0001').replace(new RegExp(`(?<![\\w'-])${first}(?![\\w-]|,? (?:the|of|,))(?!'s [A-Z])`, 'g'), whole).replaceAll('\u0001', whole); }
    return out === raw ? null : out;
  }
  /**
   * "Whenever a creature enters, destroy all other creatures that share a colour with it", "whenever enchanted creature attacks,
   * each other attacking creature...": other than the creature the event is about, not other than the card itself.
   */
  /** "... this combat" ends with the combat, not with the turn. */
  function thisCombat(text, effects) {
    if (!effects || !/ this combat(?: if able)?$/.test(text) || /attacked this combat$/.test(text)) return effects;
    return effects.map((e) => (e.kind === 'pump' && !e.duration && !e.per && !Object.keys(e).some((k) => !['kind', 'target', 'power', 'toughness', 'keywords'].includes(k)) ? { ...e, kind: 'whileHeld', how: 'combat' } : e));
  }
  function others(def) {
    const change = (x, all) => {
      if (Array.isArray(x)) return x.map((y) => change(y, all));
      if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, change(v, all)]));
      if (typeof x !== 'string' || !x.startsWith('q:') || !x.includes('"oth":true')) return x;
      const { oth, ...q } = JSON.parse(x.slice(2));
      return oth && (all || q.rel?.some((r) => r.to === '@subject')) ? query({ ...q, rel: [...(q.rel ?? []), { is: 'not', to: '@subject' }] }) : x;
    };
    // "Return it at the beginning of the next end step. That creature is a Zombie": it changes once it has returned.
    for (const e of [def.spellEffects, ...(def.triggers ?? []).map((t) => t.effects), ...(def.activated ?? []).map((a) => a.effects)]) for (let i = 1; i < (e?.length ?? 0); i++) {
      const last = e[i - 1].kind === 'delay' && e[i - 1].effects.at(-1);
      if (last && last.kind === 'fromGraveyard' && e[i].kind === 'changeWhile' && last.target === e[i].target) { e[i - 1].effects.push(...e.splice(i, 1)); i--; }
    }
    for (const t of def.triggers ?? []) if (t.who && t.who !== 'self') t.effects = change(t.effects, t.who === 'attachedTo');
  }
  function prepare(lines, card, base) {
    cur = null; onAura = !!base?.attaches;
    // Which team the player belongs to is settled outside the game.
    if (((card.oracle_text ?? card.oracleText ?? '').match(/^Team [\w ]+ — /gm) ?? []).length > 1) return ['only for your team'];
    return lines.flatMap((l) => tidy(l, card, base));
  }
  /** The same rule in the words the rest of the parser knows. */
  function tidy(l, card, base) {
    if (/["“]/.test(l)) return [l];
    let m;
    const third = (t) => t.replace(/\beach of those (creatures|permanents)\b/g, (_m, x) => `that ${x.slice(0, -1)}`).replace(/\bthose (creatures|permanents|artifacts) (gain|get|become|don't|can't)\b/g, (_m, x, v) => `that ${x.slice(0, -1)} ${{ "don't": "doesn't", "can't": "can't" }[v] ?? v + 's'}`).replace(/\bthose (creatures|permanents|artifacts)\b/g, (_m, x) => `that ${x.slice(0, -1)}`)
      .replace(/\bthey (gain|get|become)\b/g, 'it $1s').replace(/\bthem\b/g, 'it').replace(/\btheir controllers?'s?\b/g, "its controller's");
    l = l.replace(/\byou can't activate this ability during combat\b/, "activate only if it isn't a combat phase").replace(/\bactivate only during combat after blockers are declared\b/, 'activate only if blockers have been declared')
      .replace(/\bcreatures (without \w+) your opponents control\b/g, 'creatures your opponents control $1').replace(/\btarget creature (with power less than or equal to that creature's power) an opponent controls\b/, 'target creature an opponent controls $1')
      .replace(/^(when(?:ever)? [^,]+, if ~ has ([a-z ]+), )it (loses \2)/, '$1~ $3').replace(/^protection from (\w+), from (\w+), and from (\w+)/, 'protection from $1, protection from $2, protection from $3')
      .replace(/^until end of turn, gain control of (target .+?) and it gains haste\. untap and goad that creature/, 'gain control of $1 until end of turn. untap that creature. it gains haste until end of turn. goad that creature')
      .replace(/^(when enchanted creature becomes tapped)/, '$1').replace(/^whenever ~ blocks a creature, tap that creature\. that creature doesn't untap/, "whenever ~ blocks a creature, tap that creature. it doesn't untap")
      .replace(/\bdestroy the creature with the least power\. it can't be regenerated\. if two or more creatures are tied for least power, you choose one of them/, 'destroy the creature with the least power');
    if ((m = l.match(/^(whenever (?:one or more|two or more|three or more) .+? attack one of your opponents(?: or a planeswalker they control)?), those creatures (get|gain) (.+)$/))) l = `${m[1]}, ${/ or a planeswalker they control/.test(m[1]) ? 'attacking creatures you control' : 'creatures attacking your opponents'} ${m[2]} ${m[3]}`;
    // There is one opponent.
    if ((m = l.match(/^(.*?)for each opponent, (.*?\btarget (?:.+?)) that player controls\b(.*)$/)) && !/when you do/.test(l)) l = `${m[1]}${m[2]} an opponent controls${third(m[3])}`;
    l = l.replace(/\bthe player to your (?:left|right)\b/g, 'an opponent').replace(/\bif your team controls another\b/g, 'if you control another').replace(/\bchoose an opponent at random\. ~ attacks that player this combat if able/, '~ attacks the opponent this combat if able')
      .replace(/\bthat attacking player\b/g, 'that player').replace(/\bat this turn's next end of combat\b/g, 'at end of combat').replace(/\bdestroy both creatures\b/g, `destroy that creature and ${/equipped creature/.test(l) ? 'equipped creature' : /enchanted creature/.test(l) ? 'enchanted creature' : '~'}`)
      .replace(/\battacks? target opponent this turn if able\b/g, 'attacks the opponent this turn if able')
      .replace(/ and attacks? a player other than you if able\b/g, '')
      .replace(/(\. )other (creatures (?:they|that player) controls? can't block this turn)/g, '$1the other $2').replace(/\btarget opponent chosen at random\b/g, 'target opponent').replace(/^simultaneously, all phased/, 'all phased').replace(/^creatures you control also (get|have) /, 'creatures you control $1 ')
      .replace(/^until end of turn, your life total can't change, and (permanents you control gain [^.]+?)(?=\.|$)/, "your life total can't change until end of turn. $1 until end of turn")
      .replace(/^until your next turn, your life total can't change and you gain protection from everything/, "until the beginning of your next turn, your life total can't change. until the beginning of your next turn, you gain protection from everything")
      .replace(/^you gain hexproof until your next turn/, 'until the beginning of your next turn, you gain hexproof')
      .replace(/^(when ~ enters, if enchanted creature (?:is|has) [^,]+, .*?)\bthat creature\b/, '$1enchanted creature')
      .replace(/^(enchanted creature) can't block if it's (white|blue|black|red|green)\b/, "as long as $1 is $2, it can't block")
      .replace(/^if ~ hasn't been exerted this turn, you may exert it as it attacks\. (when you do, .+?)\.?$/, 'you may exert ~ as it attacks. $1. this ability triggers only once each turn.')
      .replace(/\bit's an enchantment(?=\.|$)/, (x, at) => (/return it to the battlefield under its owner's control\. $/.test(l.slice(0, at)) ? 'it becomes an enchantment' : x))
      .replace(/\buntil your next turn, ((?:each |all )?creatures?(?: [^,.]+?)?) (attacks?) each combat if able\b/g, '$1 $2 each combat if able until the beginning of your next turn')
      .replace(/\buntil your next turn, (creatures (?:[^,.]+? )?can't (?:attack|block) [^.]*?unless their controller pays [^,.]+)/g, 'until the beginning of your next turn, $1')
      .replace(/\b(it|that creature|that permanent|those creatures|those permanents) also (gets?|gains?)\b/g, '$1 $2').replace(/\bpermanents you control also gain\b/g, 'permanents you control gain')
      .replace(/\bthey each (get|gain)\b/g, 'they $1').replace(/\byou and (that player|target opponent|target player) each (draw|gain|lose|discard|mill) ([^.,]+)/g, 'you $2 $3 and $1 $2s $3')
      .replace(/ \. /g, '. ');
    if (base.creature && !/\b(?:enchanted|equipped|another|target|that) /.test(l)) l = l.replace(/\b(he|she) (gets|gains|phases|can't|deals|has)\b/g, 'it $2').replace(/\b(?:tap|untap) (?:him|her)\b/g, (x) => x.replace(/ .+/, ' ~'));
    if (/^whenever ~ attacks for the first time each turn, /.test(l) && !/triggers only once/.test(l)) l = `${l.replace(' for the first time each turn', '').replace(/\.$/, '')}. this ability triggers only once each turn.`;
    // "It gets +2/+2 until end of turn and can block an additional creature this turn."
    if (!/^whenever an? [^,]+ attacks this turn, /.test(l) && (m = l.match(/^(.*?)((?:[^.,]|, (?=and |and\/or ))+?) (gets?|gains?) ([^.]+?) until end of turn and (must be blocked|can block|attacks?|can't be blocked)\b([^.]*)(.*)$/)) && !/ for each /.test(m[4])) l = `${m[1]}${m[2]} ${m[3]} ${m[4]} until end of turn. ${/^each |s\b(?! you control$).*$/.test(m[2].trim()) && !/target/.test(m[2]) || / target \w+s .*each$|^target .*each$/.test(m[2].trim()) ? 'they' : (m[2].trim().match(/^(?:.*, )?((?:other |attacking )*creatures you control)$/)?.[1] ?? 'it')} ${m[5]}${m[6]}${m[7]}`;
    // Exactly one creature.
    if ((m = l.match(/^(as long as you control exactly one creature), that creature (gets|has) (.+)$/))) l = `${m[1]}, creatures you control ${m[2] === 'gets' ? 'get' : 'have'} ${m[3].replace(/ and has /, ' and have ')}`;
    // The creatures that attacked.
    const group = (who) => { const o = /^other /.test(who) ? 'other ' : ''; return `${o}attacking ${who.replace(/^other /, '')}`; };
    if ((m = l.match(/^(whenever (?:one or more|two or more|three or more) ([^,]+?) attack( you| a player)?), (.*?)\b(?:those creatures|they) (get|gain) (.+)$/)) && !/target|that player/.test(m[4])) l = `${m[1]}, ${m[4]}${m[3] === ' you' ? 'creatures attacking you' : /you control/.test(m[2]) ? group(m[2]) : ''} ${m[5]} ${m[6]}`.replace(/ {2}/g, ' ');
    if ((m = l.match(/^(whenever you attack with (?:one or more|two or more|three or more|eight or more) (.+?)), (.*)$/))) {
      const who = / you control/.test(m[2]) ? group(m[2]) : group(m[2]).replace(/^(.*?\b(?:creatures|\w+s))\b/, '$1 you control');
      l = `${m[1]}, ${m[3].replace(/\b(?:those creatures|they) (get|gain)\b/, `${who} $1`).replace(/\byou gain that much life\b/, `you gain x life, where x is the number of ${who}`).replace(/\byou gain twice that much life\b/, `you gain x life, where x is twice the number of ${who}`).replace(/^each opponent loses that much life and you gain x life, where x is (.+?)(\.?)$/, 'each opponent loses x life and you gain x life, where x is $1$2')}`;
    }
    // Each of two instances of prowess works.
    if (/^(?:[\w ]+, )*prowess, prowess\b/.test(l) && !/prowess, prowess, prowess/.test(l)) return [l.replace('prowess, prowess', 'prowess'), 'whenever you cast a noncreature spell, ~ gets +1/+1 until end of turn.'];
    if ((m = l.match(/^(.+?, ~ becomes an artifact creature) (and gets [+-]\d+\/[+-]\d+ until end of turn\.?)$/))) l = `${m[1]} until end of turn ${m[2]}`;
    // A card named like a verb.
    if (base.spell && /^~ (?:target|all|each|up to) /.test(l)) l = l.replace('~', card.name.toLowerCase());
    // Lines that say two things.
    if (/^this effect doesn't remove /.test(l)) return [l];
    if ((m = l.match(/^((?:as long as [^,]+, )?)(.+?),? and all creatures able to block it do so\.?$/)) && /^(?:enchanted creature|it) /.test(m[2])) return [`${m[1]}${m[2]}.`, `${m[1]}all creatures able to block enchanted creature do so.`];
    return [l];
  }

  return { at, noun, cost, grant, keyword, condition, restriction, verbs, rule, line, enchant, event, clause, follow, effects, prepare, others, thisCombat, plainText };
}
