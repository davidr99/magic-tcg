// More wordings of the r2 family, tried after parser-r2-amounts.mjs: choices of a type or colour, groups of a player's
// permanents, X targets, "choose ..., destroy the rest", abilities about one permanent for a while, attaching.

const PT = '([+-]?(?:\\d+|x))\\/([+-]?(?:\\d+|x))';
const MANY = 8;

export function makeMore(h, k) {
  const { N, num, query, noun, obj, player, clause, effects, condition, amount, each, keywordList, singular, sentence, snapshot, COLORS } = h;
  const { group, grant, attempt, seq } = k;
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const parse = (t) => JSON.parse(t.slice(2));
  // Token subtypes that no printed card has.
  for (const w of ['Servo', 'Camarid', 'Nautilid', 'Incubator', 'Pentavite', 'Tetravite', 'Triskelavite']) for (const x of [w.toLowerCase(), `${w.toLowerCase()}s`]) if (!singular.has(x)) singular.set(x, w);
  if (singular.has('hero')) singular.set('heroes', singular.get('hero'));
  const isGroup = (t) => typeof t === 'string' && t.startsWith('q:');
  const COLOR = Object.fromEntries(Object.entries(COLORS).filter(([, v]) => /^[WUBRG]$/.test(v)));
  const text = (x) => JSON.stringify(x);

  // -------------------------------------------------------------------------
  // Lines rewritten early
  // -------------------------------------------------------------------------
  function wording(l) {
    l = l.replace(/^as long as ~ is paired with another creature, (?:each of those creatures|both creatures) (?:has|have) (?=")/, 'soulbound creatures have ')
      .replace(/\bif (you have (?:the city's blessing|an enduring story)), instead (?:only )?([^.]+)/g, 'if $1, $2 instead')
      .replace(/\bchoose any number of (target [^.]+?)\. each of those (?:creatures|permanents) (gains?|gets?|becomes?) /g, (_m, a, b) => `any number of ${a} each ${b.replace(/s$/, '')} `)
      .replace(/\bunder your control since your last turn ended\b/g, 'since your last turn ended')
      .replace(/\bif ~ entered this turn\b/g, 'if ~ entered the battlefield this turn');
    return l.replace(/(?<!\b(?:when|whenever) (?:a|an|another) [a-z ]{0,40})\b(target|each|all|other) ([a-z ]*?creatures?) dealt damage by ~ this turn\b/g, '$1 $2 marked by ~').replace(/\bat the beginning of your combat step\b/g, 'at the beginning of combat on your turn')
      .replace(/\b(creatures?|warriors?|permanents?) your team controls\b/g, '$1 you control')
      .replace(/\btarget player's team controls\b/g, 'target player controls')
      .replace(/\bthat's one or more colors\b/g, 'that are one or more colors')
      .replace(/\b(creature|permanent)s? of an opponent's choice they control\b/g, '$1 an opponent chooses')
      .replace(/\ban amount of life equal to\b/g, 'life equal to')
      .replace(/\b(gains?|loses?) x plus (\d+) life\b/g, '$1 life equal to x plus $2')
      .replace(/\bdeals x plus (\d+) damage to ([^.,]+)/g, 'deals damage to $2 equal to x plus $1')
      .replace(/\b(get|gets) an additional ([+-])/g, '$1 $2')
      .replace(/\bcan't be countered by spells or abilities\b/g, "can't be countered");
  }
  /** A spell's second paragraph that goes on about the first ("Metalcraft — That creature gets +4/+4 instead if ..."). */
  function join(lines) {
    const out = [];
    for (const l of lines) {
      const bare = l.replace(/^[a-z' ]+ — /, '');
      const goes = !/\bwould (?:die|be)\b|is countered this way/.test(bare) && /\binstead\b/.test(bare) && !/^(?:choose|as an additional|if this spell|if ~ would|\{)/.test(bare) || /^(?:if [^,]+, )?(?:those creatures|that creature|that player|they|it) /.test(bare);
      if (goes && out.length && /\.$/.test(out.at(-1)) && !/^(?:•|choose|as an additional|kicker|flashback|cycling|this spell )|rather than pay|cast this spell|\{\d\} less/.test(out.at(-1))) out[out.length - 1] += ` ${bare}`;
      else out.push(l);
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Object phrases
  // -------------------------------------------------------------------------
  const PROP = { power: 'power', toughness: 'toughness', 'mana value': 'mv', 'converted mana cost': 'mv' };
  /** Numbers that may be read for a target or a static ability: nothing that depends on the spell or its other targets. */
  const steady = (a) => a && !/"(?:chosen\d|subject|attachedTo|event|x|named|mem|paid|done|rolled|theirHand|theirLife|theirHalfLife)"/.test(text(a));
  function nounMore(s, zone, more) {
    let m;
    if (/^(?:other|another) modified /.test(s)) return more(s.replace(/^\w+ /, ''), { oth: true });
    if (/^non-outlaw /.test(s)) return more(s.slice(11), { nst: ['Assassin', 'Mercenary', 'Pirate', 'Rogue', 'Warlock'] });
    if (!zone && /\bnonattacking /.test(s)) return more(s.replace(/\bnonattacking /, ''), { atk: false });
    if (!zone && /\bunblocked attacking /.test(s)) return more(s.replace(/\bunblocked attacking /, ''), { unb: true });
    if ((m = s.match(/^((?:other |another )?)((?:white|blue|black|red|green)(?:, (?:white|blue|black|red|green))*,? (?:or|and\/or|and) (?:white|blue|black|red|green)) (?=\S)/))) { const cs = m[2].split(/, (?:or |and )?| or | and\/or | and /).filter(Boolean); if (cs.length > 1) { const q = more(m[1] + s.slice(m[0].length), { c: cs.map((x) => COLOR[x]) }); if (q) return q; } }
    if ((m = s.match(/^(.+?) ((?:with|without) [a-z ]+?) (you control|your opponents control|an opponent controls|you don't control)$/)) && !/^with (?:a|an|one|power|toughness|mana)\b/.test(m[2])) { const q = noun(`${m[1]} ${m[3]} ${m[2]}`, { zone }); if (q) return q; }
    if (!zone && (m = s.match(/ (?:that|who) dealt damage this turn(?= |$)/))) return more(s.replace(m[0], ''), { dealt: true });
    if (!zone && (m = s.match(/ with toxic(?= |$)/))) return more(s.replace(m[0], ''), { tox: true });
    // Two subtypes at once: "Eldrazi Spawn creatures", "Elder Dragons".
    if ((m = s.match(/^((?:other |another |target )?)([a-z]+) ([a-z]+)( creatures?| tokens?| creature tokens?)?( you control| your opponents control| an opponent controls)?$/)) && singular.has(m[2]) && singular.has(m[3]) && singular.get(m[2]).toLowerCase() === m[2] && (m[4] || m[3] !== singular.get(m[3]).toLowerCase())) return more(`${m[1]}${m[2]}${m[4] ?? ' creatures'}${m[5] ?? ''}`, { any: [{ st: [singular.get(m[3])] }] });
    if (/, and (?!or)/.test(s) && !/ you control and | attached to | with /.test(s)) { const q = noun(s.replace(/, and (?!or)/, ', or '), { zone }); if (q) return q; }
    if (/\bnonsnow /.test(s)) return more(s.replace(/\bnonsnow /, ''), { nsup: ['snow'] });
    if (zone) return undefined;
    if ((m = s.match(/ with the (greatest|highest|lowest|least) (power|toughness|mana value)(?: among (.+))?$/))) {
      const base = noun(s.slice(0, m.index));
      const among = m[3] ? noun(m[3]) : base;
      if (!base || !among) return null;
      const { ctl: a, ...x } = base; const { ctl: b, ...y } = among;
      if (text(x) !== text(y) || (a && a !== b)) return null;
      return { ...among, peak: { of: PROP[m[2]], how: /^(?:greatest|highest)$/.test(m[1]) ? 'max' : 'min' } };
    }
    if ((m = s.match(/ (?:that isn't|that aren't) all colors(?= |$)/))) return more(s.replace(m[0], ''), { allc: false });
    if ((m = s.match(/ whose power and toughness aren't equal(?= |$)/))) return more(s.replace(m[0], ''), { uneven: true });
    if ((m = s.match(/ with toughness greater than (?:its|their) power(?= |$)/))) return more(s.replace(m[0], ''), { tough: true });
    if ((m = s.match(/ with base power (\d+)(?= |$)/))) return more(s.replace(m[0], ''), { bpow: +m[1] });
    if ((m = s.match(/ marked by ~(?= |$)/))) return more(s.replace(m[0], ''), { byme: true });
    if ((m = s.match(/ attached to (an?|another) ((?:creature|land|permanent|artifact)(?: you control| an opponent controls)?)$/))) { const on = noun(m[2]); return on && more(s.slice(0, m.index), { hostq: on }); }
    if ((m = s.match(/ with (power|toughness|mana value) (less|greater) than or equal to (the (?:number|total|greatest) .+|~'s (?:power|toughness))$/))) {
      const a = amount(m[3], { static: true, permanent: true, targets: [] });
      return steady(a) ? more(s.slice(0, m.index), { lim: [{ of: PROP[m[1]], cmp: m[2] === 'less' ? 'max' : 'min', a }] }) : null;
    }
    if ((m = s.match(/ with (toughness|mana value) (less|greater) than ~'s power(?= |$)/))) {
      const a = { n: 'plus', a: { n: 'power', of: 'self' }, plus: m[2] === 'less' ? -1 : 1 };
      return more(s.replace(m[0], ''), { lim: [{ of: PROP[m[1]], cmp: m[2] === 'less' ? 'max' : 'min', a }] });
    }
    return undefined;
  }
  /** Object phrases whose limits depend on what the ability knows. */
  function objMore(s, env, grouped) {
    let m;
    if ((m = s.match(/^(.*?\b)(target |each |all )(.*?)(?: with| that has) (power|toughness|mana value) x( or less| or greater)?( .+)?$/)) && env.hasX) {
      const q = noun(`${m[3]}${m[6] ?? ''}`.trim());
      if (!q || q.z) return null;
      const lim = { of: PROP[m[4]], cmp: !m[5] ? 'eq' : m[5] === ' or less' ? 'max' : 'min' };
      if (m[2] !== 'target ') return m[1] || !grouped ? null : query({ ...q, lim: [{ ...lim, a: { n: 'x' } }] });
      if (m[1] || env.realX === false || env.upTo) return null;
      return aim(env, { ...q, xl: lim });
    }
    if (!grouped) return null;
    // Groups measured against something the ability knows.
    if ((m = s.match(/^(?:each |all )?(.+?) with (power|toughness|mana value) (less|greater) than( or equal to)? (.+)$/)) && !/\btarget\b/.test(m[1])) {
      const q = noun(m[1].replace(/ (?:you control|your opponents control|an opponent controls)$/, '') + (m[5].match(/ (?:you control|your opponents control|an opponent controls)$/)?.[0] ?? m[1].match(/ (?:you control|your opponents control|an opponent controls)$/)?.[0] ?? ''));
      const a = m[5] === 'the chosen number' ? (env.chosenNumber ? { n: 'event' } : null) : amount(m[5].replace(/^the exploited creature's/, "the sacrificed creature's"), env);
      if (!q || q.z || !a) return null;
      return query({ ...q, lim: [{ of: PROP[m[2]], cmp: m[3] === 'less' ? 'max' : 'min', a: m[4] ? a : { n: 'plus', a, plus: m[3] === 'less' ? -1 : 1 } }] });
    }
    if ((m = s.match(/^(?:each |all )(?:other )?(.+?) with the same (name|mana value) as (?:that (?:creature|permanent|artifact|land|enchantment)|it|(the sacrificed creature))$/))) {
      const q = noun(m[1]);
      const as = m[3] ? (env.paidOne === 'sac' ? 'paid' : null) : /^(?:chosen\d|subject)$/.test(env.it ?? '') ? env.it : null;
      return q && as && !q.any ? query({ ...q, like: { of: m[2] === 'name' ? 'name' : 'mv', as } }) : null;
    }
    if ((m = s.match(/^each other (.+?) that shares a (color|creature type) with it$/)) && /^chosen\d$/.test(env.it ?? '')) { const q = noun(m[1]); return q && !q.any ? query({ ...q, like: { of: m[2] === 'color' ? 'color' : 'type', as: env.it } }) : null; }
    return null;
  }
  function aim(env, q) {
    if (env.targets.length >= 3) return null;
    env.targets.push(query(q));
    env.it = `chosen${env.targets.length - 1}`;
    env.itKind = 'perm';
    return env.it;
  }

  // -------------------------------------------------------------------------
  // Clauses
  // -------------------------------------------------------------------------
  const SING = { get: 'gets', gain: 'gains', become: 'becomes', have: 'has', lose: 'loses', deal: 'deals', fight: 'fights', connive: 'connives', explore: 'explores', attack: 'attacks', block: 'blocks', phase: 'phases', don: "doesn't" };
  const PLUR = Object.fromEntries(Object.entries(SING).map(([a, b]) => [b, a]));
  const single = (t) => t.replace(/\b(creature|artifact|enchantment|land|permanent|planeswalker|spell|opponent|player)s\b/g, '$1').replace(/,? and\/or | and (?=[a-z]+(?: |$))/g, ' or ');

  function clauseMore(raw, env) {
    const s = raw.trim().replace(/^then /, '');
    let m;
    const extraOne = clauseThird(s, env);
    if (extraOne) return extraOne;
    // Numbers of targets.
    if (/\b(?:x|any number of|one or more) (?:other )?target /.test(s)) return numbered(s, env);
    if ((m = s.match(/^support (\d+|x)$/)) && m[1] !== 'x' && +m[1] <= MANY && !env.targets.length) {
      return slots(env, +m[1], (i) => ({ t: ['creature'], opt: true, ...(env.permanent ? { oth: true } : {}), ...(i ? { diff: true, same: true } : {}) }), (t) => [{ kind: 'addCounters', target: t, count: 1 }]);
    }
    // "Creatures target player controls": the group is limited to that player's side.
    if ((m = s.match(/^((?:until end of turn, )?)(?:all |each )?([a-z ,-]+?) target (player|opponent) controls (.+)$/)) || (m = s.match(/^(destroy|exile|tap|untap|goad) (?:all |each )([a-z ,-]+?) target (player|opponent) controls()$/))) {
      const q = noun(m[2]);
      if (!q || q.ctl || q.z) return null;
      return side(env, m[3] === 'opponent' ? 'opponent' : 'player', (who) => {
        const g = group(q);
        const e = m[4] ? clause(`${m[1]}all ${g} ${m[4].replace(/^(\w+)/, (w) => PLUR[w] ?? w)}`, env) : clause(`${m[1]} all ${g}`, env);
        return ofSide(e, who);
      });
    }
    // Choices of a colour, a type, a size.
    if ((m = s.match(/^(.+?) becomes? the (creature type|basic land type) of your choice( in addition to (?:its|their) other types)?( until end of turn)$/))) {
      const o = obj(m[1], env);
      const land = m[2] === 'basic land type';
      if (!o || (env.many && !o)) return null;
      return [{ kind: 'nameChoice', what: { c: land ? 'land' : 'type' }, effects: [{ kind: 'change', target: o, change: { [m[3] ? 'addSubs' : 'subs']: [land ? '$land' : '$type'] } }] }];
    }
    if ((m = s.match(/^(.+?) becomes? the color or colors of your choice until end of turn$/))) {
      const o = obj(m[1], env);
      if (!o) return null;
      const names = Object.entries(COLOR);
      const sets = Array.from({ length: 31 }, (_, i) => names.filter((_n, j) => ((i + 1) >> j) & 1)).sort((a, b) => a.length - b.length);
      return [{ kind: 'choose', prompt: 'Choose one or more colors.', options: sets.map((x) => ({ text: cap(x.map(([w]) => w).join(', ')), effects: [{ kind: 'change', target: o, change: { colors: x.map(([, c]) => c) } }] })) }];
    }
    if ((m = s.match(new RegExp(`^(.+?) gets? ${PT} or ${PT} until end of turn$`)))) {
      const o = obj(m[1], env);
      return o && !/x/.test(m.slice(2, 6).join()) ? [{ kind: 'choose', prompt: 'Choose one.', options: [[m[2], m[3]], [m[4], m[5]]].map(([a, b]) => ({ text: `${a}/${b}`, effects: [{ kind: 'pump', target: o, power: Number(a), toughness: Number(b) }] })) }] : null;
    }
    // Losing one thing and gaining another.
    if ((m = s.match(/^(?:until end of turn, )?(.+?) (gains?|gets?|loses?) (.+?) and (gains?|loses?) (.+?)( until end of turn)?$/)) && (m[6] || /^until end of turn/.test(s)) && /^lose/.test(m[2]) !== /^lose/.test(m[4])) {
      const [bad, good, verb] = /^lose/.test(m[2]) ? [m[3], m[5], m[4]] : [m[5], m[3], m[2]];
      const words = keywordList(bad);
      const e = words && clause(`${m[1]} ${verb} ${good} until end of turn`, env);
      const t = e && new Set(e.map((x) => x.target));
      return t?.size === 1 && !t.has(undefined) ? [{ kind: 'change', target: e[0].target, change: { lose: words } }, ...e] : null;
    }
    // Lands and artifacts that become creatures.
    if ((m = s.match(/^(until (?:end of turn|your next turn), )?(all |each )?(.+?) (?:each )?becomes? (?:a |an )?(?:(\d+)\/(\d+) )?((?:(?:white|blue|black|red|green|and) )*)((?:[a-z-]+ )*?)creatures?(?: with ([a-z, ]+?))?( until end of turn| until your next turn)?$/)) && (m[1] || m[9]) && !/\btarget\b/.test(m[3])) {
      const o = obj(`${m[2] ?? 'all '}${m[3]}`, env) ?? obj(m[3], env);
      const words = m[7].split(' ').filter((w) => w && w !== 'and');
      const subs = words.filter((w) => w !== 'artifact');
      const kw = m[8] ? keywordList(m[8]) : [];
      const colors = m[6].split(' ').filter((w) => COLOR[w]).map((w) => COLOR[w]);
      if (!isGroup(o) || !kw || subs.some((w) => !singular.has(w)) || (!m[4] && !words.includes('artifact'))) return null;
      return [{ kind: 'animate', target: o, ...(m[4] ? { power: +m[4], toughness: +m[5] } : {}), ...(kw.length ? { keywords: kw } : {}), ...(subs.length ? { subtypes: subs.map((w) => singular.get(w)) } : {}), ...(colors.length ? { colors } : {}), ...(words.includes('artifact') ? { artifact: true } : {}), ...(/your next turn/.test(s) ? { duration: 'yourNextTurn' } : {}) }];
    }
    if ((m = s.match(/^(.+?) gains? all (creature|basic land) types until end of turn$/)) && !/ and$/.test(m[1])) { const o = obj(m[1], env); return o ? [{ kind: 'change', target: o, change: m[2] === 'creature' ? { everyCreatureType: true } : { addSubs: ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'] } }] : null; }
    if ((m = s.match(/^(.+?) ((?:gets?|have|has) .+?) and gains? all creature types until end of turn$/))) { const e = clause(`${m[1]} ${m[2]} until end of turn`, env); return e?.length === 1 && e[0].target ? [...e, { kind: 'change', target: e[0].target, change: { everyCreatureType: true } }] : null; }
    if ((m = s.match(/^all (.+?) become ((?:basic )?[a-z]+)s? until end of turn$/)) && singular.has(m[2].replace(/s$/, '')) && /^(?:plains|island|swamp|mountain|forest)/.test(m[2])) { const o = obj(`all ${m[1]}`, env); return isGroup(o) ? [{ kind: 'change', target: o, change: { subs: [cap(m[2] === 'plains' ? 'plains' : m[2].replace(/s$/, ''))] } }] : null; }
    // Sizes.
    if ((m = s.match(/^(?:until end of turn, )?(double|triple) (?:the (power|toughness|power and toughness) of (each .+?|target .+?|~|it|that creature)|(target .+?|~|it|that creature)(?:'s) (power|toughness|power and toughness))( until end of turn)?$/)) && (m[6] || /^until/.test(s))) {
      const what = m[2] ?? m[5];
      const o = obj(m[3] ?? m[4], env);
      return o ? [{ kind: 'growOwn', target: o, ...(/power/.test(what) ? { power: true } : {}), ...(/toughness/.test(what) ? { toughness: true } : {}), ...(m[1] === 'triple' ? { by: 2 } : {}) }] : null;
    }
    if ((m = s.match(/^(?:until end of turn, )?(.+?)(?:'s|s) base (power|toughness) becomes? (?:equal to )?(.+?)( until end of turn)?$/)) && (m[4] || /^until/.test(s))) {
      const o = obj(m[1] === 'it' ? 'it' : m[1], env);
      const a = o && !isGroup(o) && (/^\d+$/.test(m[3]) ? { n: 'const', v: +m[3] } : amount(m[3], env));
      return a ? [{ kind: 'basePT', target: o, [m[2]]: 1, per: a }] : null;
    }
    if ((m = s.match(/^(?:until end of turn, )?(.+?)(?:'s|s) base power and toughness become (?:(\d+)\/(\d+)|equal to (.+?)'s power and toughness)( until end of turn)?$/)) && (m[5] || /^until/.test(s))) {
      const o = obj(m[1], env);
      if (!o || isGroup(o)) return null;
      if (m[2]) return [{ kind: 'basePT', target: o, power: +m[2], toughness: +m[3] }];
      const was = [env.it, env.itKind];
      const from = obj(m[4], { ...env, it: env.trigger ? env.evIt : env.it });
      [env.it, env.itKind] = was;
      if (!from || isGroup(from) || from === o || !/^(?:subject|chosen0)$/.test(from)) return null;
      return [{ kind: 'basePT', target: o, power: 1, per: { n: 'power', of: from } }, { kind: 'basePT', target: o, toughness: 1, per: { n: 'toughness', of: from } }];
    }
    if ((m = s.match(/^switch the power and toughness of (.+?) until end of turn$/))) { const o = obj(m[1], env); return o ? [{ kind: 'switchPT', target: o }] : null; }
    // Attaching.
    if ((m = s.match(/^attach (~|target .+?|it) to (.+)$/)) && !(m[1] === '~' && !env.permanent)) {
      const what = m[1] === '~' ? 'self' : obj(m[1], env);
      const n = env.targets.length;
      const to = what && obj(m[2].replace(/^another (?!target)/, 'a '), env);
      if (!to || isGroup(to) || to === 'self' || (m[1] !== '~' && env.targets.length !== n + 1)) return null;
      if (m[1] !== '~' && !/"st":\["(?:Aura|Equipment)"\]/.test(env.targets[n - 1] ?? '')) return null;
      return [{ kind: 'attachTo', what, to }];
    }
    // Face up and face down.
    if ((m = s.match(/^turn (.+?) face (up|down)$/))) { const o = obj(m[1], env); return o && !isGroup(o) && (m[2] === 'down' || /face-down/.test(m[1]) || m[1] === 'it') ? [{ kind: 'turnOver', target: o, up: m[2] === 'up' }] : null; }
    // The card exiled with this one.
    if ((m = s.match(/^you may play the exiled card without paying its mana cost(?: if (.+))?$/)) && env.permanent) {
      const c = m[1] && condition(m[1], env);
      if (m[1] && !c) return null;
      const e = [{ kind: 'recall' }, { kind: 'playMem' }];
      return c ? [{ kind: 'cond', if: c, effects: e }] : e;
    }
    // Abilities on the stack.
    if ((m = s.match(/^counter target ((?:spell, )?activated(?: ability,)? or triggered ability|activated ability|triggered ability|activated ability, or triggered ability|spell or ability|spell, activated ability, or triggered ability)( you don't control| an opponent controls)?$/)) && !env.targets.length) {
      const ab = /spell/.test(m[1]) ? 'also' : /activated/.test(m[1]) && /triggered/.test(m[1]) ? 'any' : /activated/.test(m[1]) ? 'activated' : 'triggered';
      env.targets.push(query({ z: 'stack', ab, ...(m[2] ? { ctl: 'opp' } : {}) }));
      env.it = 'chosen0'; env.itKind = 'spell';
      return [{ kind: 'counterSpell', target: 'chosen0' }];
    }
    // Doing something several times.
    if ((m = s.match(/^(proliferate|populate|investigate|time travel|(?:~|it|that creature) explores|incubate (?:\d+|x)|surveil \d+|scry \d+) (x|twice|three|four|five) ?(?:times)?$/)) && (m[2] !== 'x' || env.hasX)) {
      const e = clause(m[1], env);
      return e && [{ kind: 'repeat', times: m[2] === 'x' ? { n: 'x' } : { n: 'const', v: m[2] === 'twice' ? 2 : num(m[2]) }, effects: e }];
    }
    if ((m = s.match(/^(investigate|proliferate|populate|incubate \d+) for each (.+)$/))) { const a = each(m[2], env); const e = a && clause(m[1], env); return e && [{ kind: 'repeat', times: a, effects: e }]; }
    // Life totals.
    if ((m = s.match(/^(your|each player's|target player's|that player's) life total becomes (?:equal to )?(.+)$/))) {
      const who = m[1] === 'your' ? 'you' : player(m[1].slice(0, -2), env);
      const n = m[2].match(/^(\d+)$/);
      const t = m[2].replace(/^the number of (.+?) they control$/, 'the number of $1 controlled').replace(/^that number$/, '');
      let a = n ? { n: 'const', v: +n[1] } : null;
      if (/^the lowest life total among all players$/.test(t)) a = { n: 'min', all: [{ n: 'life', who: 'you' }, { n: 'life', who: 'opponent' }] };
      else if (/^the highest life total among all players$/.test(t)) a = { n: 'max', all: [{ n: 'life', who: 'you' }, { n: 'life', who: 'opponent' }] };
      else if (/ controlled$/.test(t)) { const q = noun(t.replace(/^the number of /, '').replace(/ controlled$/, '')); a = q && { n: 'count', q: query({ ...q, ctl: 'you' }), whose: 'them' }; } else a ??= who === 'you' ? amount(m[2], env) : null;
      return who && a ? [{ kind: 'lifeBecomes', player: who, a }] : null;
    }
    // Keeping some, destroying the rest.
    if ((m = s.match(new RegExp(`^choose (up to )?(an?|${N.replace('(', '(?:')}) (.+?)(?:, then|\\.) (destroy|exile|sacrifice) (?:the rest|all other (.+))$`)))) {
      const q = noun(m[3]);
      if (!q || q.oth || q.z || (m[5] && m[5] !== m[3].replace(/creature or planeswalker/, 'creatures and planeswalkers').replace(/^(\w+)$/, '$1s'))) return null;
      const n = num(m[2]) ?? 1;
      return [{ kind: 'chooseFromSide', q: query(q), min: m[1] ? 0 : n, max: n, prompt: cap(s.split(/, then|\./)[0]) }, { kind: m[4], target: query({ ...q, rest: true }) }];
    }
    if ((m = s.match(new RegExp(`^(each player|each opponent|target player|target opponent) (?:chooses ${N} (.+?) they control(?: and|, then) sacrifices the rest|sacrifices all (.+?) they control except for ${N})$`)))) {
      const q = noun(m[3] ?? m[4]);
      const n = num(m[2] ?? m[5]);
      const who = q && n && player(m[1], env);
      return who && !q.ctl ? [{ kind: 'keepSome', q: query(q), player: who, count: n }] : null;
    }
    // Sacrificing the greatest.
    if ((m = s.match(/^(each player|each opponent|target player|target opponent|that player|you) sacrifices? an? (.+?) (?:of their choice )?with the greatest (power|mana value) among (.+?) (?:they|you) control(?: of (?:their|your) choice)?$/))) {
      const q = noun(m[2]);
      const all = noun(m[4]);
      const who = q && all && text(q) === text(all) && player(m[1], env);
      if (who) env.paidOne = 'sac';
      return who ? [{ kind: 'edict', player: who, q: query(q), count: 1, top: m[3] === 'power' ? 'power' : 'mv', note: true }] : null;
    }
    // What its owner does.
    if ((m = s.match(/^(target .+?|its|that creature's|that permanent's)(?:'s)? owner puts it on their choice of the top or bottom of their library$/)) || (m = s.match(/^the owner of (target .+?) puts it on their choice of the top or bottom of their library$/))) {
      const o = /^target/.test(m[1]) ? obj(m[1], env) : env.itKind === 'perm' ? env.it : null;
      if (o !== 'chosen0') return null;
      return [{ kind: 'choose', who: 'ownerOf0', prompt: 'Put it on the top or the bottom of the library?', options: [{ text: 'Top', effects: [{ kind: 'toLibrary', target: o, top: true }] }, { text: 'Bottom', effects: [{ kind: 'toLibrary', target: o }] }] }];
    }
    if ((m = s.match(/^(its|that creature's|that permanent's) owner ((?:gains?|loses?|draws?|mills?) .+)$/)) && ['chosen0', 'subject'].includes(env.it)) {
      const e = clause(`${m[1]} controller ${m[2]}`, env);
      return e && /"controllerOf/.test(text(e)) ? JSON.parse(text(e).replaceAll('controllerOf0', 'ownerOf0').replaceAll('controllerOfSubject', 'ownerOfSubject')) : null;
    }
    // Later on.
    if ((m = s.match(/^(?:(its|that creature's) controller )?(sacrifices?|destroy|exile|tap|untap|return) (it|that creature|~|that permanent|them|those (?:creatures|permanents|artifacts))( to its owner's hand)? at (the beginning of the next end step|end of combat)$/)) && !(m[1] && m[2] !== 'sacrifices')) {
      const o = env.lastGroup ? null : obj(m[3], env);
      if (!o || isGroup(o) || o === 'mem' || (env.many && m[3] !== '~')) return null;
      const kind = { sacrifice: 'sacrifice', sacrifices: 'sacrifice', return: 'returnToHand' }[m[2]] ?? m[2];
      if ((kind === 'returnToHand') !== !!m[4]) return null;
      return [{ kind: 'delay', effects: [{ kind, target: o }], ...(m[5] === 'end of combat' ? { at: 'endCombat' } : {}) }];
    }
    if ((m = s.match(/^when (?:that (?:creature|permanent|artifact)|it|target creature|another target creature|target creature other than ~) (dies|leaves the battlefield) this turn, (.+)$/))) {
      const target = /target/.test(s.slice(0, s.indexOf(' dies') > 0 ? s.indexOf(' dies') : undefined)) && /^when (?:another )?target/.test(s) ? obj(s.match(/^when ((?:another )?target creature)/)[1], env) : env.itKind === 'perm' ? env.it : null;
      return target && !isGroup(target) && target !== 'self' ? watch(env, target, m[1], m[2], s) : null;
    }
    // "You may have ~ get +1/+1": the same as a choice.
    if ((m = s.match(/^you may have (.+)$/))) {
      const v = m[1].match(/^(.+?) (get|gain|fight|connive|deal|become|lose|explore|have|phase)\b(.*)$/);
      if (!v) return null;
      const e = clause(`${v[1]} ${/s$/.test(v[1]) && !/'s /.test(v[1]) && /^(?:creatures|other|all|those)/.test(v[1]) ? v[2] : / base power (?:and toughness)?/.test(v[1]) && /toughness/.test(v[1]) ? v[2] : SING[v[2]]}${v[3].replace(/ and (gain|get) /, (_x, w) => ` and ${SING[w]} `)}`, env);
      return e && [{ kind: 'may', prompt: sentence(m[1], env), effects: e }];
    }
    // Any player may stop it.
    if ((m = s.match(/^(.+?) unless any player (?:pays (\{[^ ]+\})|pays (\d+) life)$/))) {
      const e = clause(m[1], env);
      const pay = m[2] ? { mana: m[2].toUpperCase() } : { life: +m[3] };
      const ask = sentence(`pay ${m[2] ?? `${m[3]} life`} to stop this`, env);
      return e && [{ kind: 'unless', who: 'you', pay, prompt: ask, effects: [{ kind: 'unless', who: 'opponent', pay, prompt: ask, effects: e }] }];
    }
    if ((m = s.match(/^any opponent may sacrifice (an?) (.+?)(?: of their choice)?$/)) || (m = s.match(/^an opponent may sacrifice (an?) (.+?)(?: of their choice)?$/))) { env.mayStop = { q: noun(m[2]), text: m[0] }; return null; }
    if ((m = s.match(/^each (player|opponent) may (scry|draw|gain|mill|discard) (.+)$/))) {
      const inner = { ...snapshot(env), who: 'each' };
      const e = clause(`that player ${{ scry: 'scries', draw: 'draws', gain: 'gains', mill: 'mills', discard: 'discards' }[m[2]]} ${m[3]}`, inner);
      return e && inner.targets.length === env.targets.length && /"each"/.test(text(e)) ? [{ kind: 'eachDoes', player: m[1] === 'player' ? 'eachPlayer' : 'eachOpponent', effects: [{ kind: 'playerMay', who: 'each', prompt: sentence(`${m[2]} ${m[3]}`, env), effects: e }] }] : null;
    }
    if ((m = s.match(/^(each player|that player|target player|target opponent) scr(?:ies|y) (\d+)$/))) { const p = player(m[1], env); return p && [{ kind: 'scry', player: p, count: +m[2] }]; }
    if ((m = s.match(/^you gain (\d+) life for each (.+?) (?:target (opponent|player) controls)$/))) {
      const q = noun(m[2]);
      return q && !q.ctl ? side(env, m[3], (who) => [{ kind: 'gainLife', player: 'you', amount: +m[1], per: { n: 'controls', of: who, q: query(q) } }]) : null;
    }
    if ((m = s.match(/^(target (?:player|opponent)) (gains|loses) (\d+) life for each (.+?) they control$/))) {
      const q = noun(m[4]); const p = q && !q.ctl && player(m[1], env);
      return p ? [{ kind: m[2] === 'gains' ? 'gainLife' : 'loseLife', player: p, amount: +m[3], per: { n: 'controls', of: p, q: query(q) } }] : null;
    }
    if ((m = s.match(/^(target (?:player|opponent)|that player) (gains|loses) life equal to the number of (.+?) they control$/))) {
      const q = noun(m[3]); const p = q && !q.ctl && player(m[1], env);
      return p && /^chosen/.test(p) ? [{ kind: m[2] === 'gains' ? 'gainLife' : 'loseLife', player: p, amount: 1, per: { n: 'controls', of: p, q: query(q) } }] : null;
    }
    if (/^each opponent loses life equal to the life (?:they|that player) lost this turn$/.test(s)) return [{ kind: 'loseLife', player: 'eachOpponent', amount: 1, per: { n: 'turn', f: 'lost', who: 'opp' } }];
    if (/^you become the monarch$/.test(s)) return [{ kind: 'monarch' }];
    // Groups with keywords that are more than a flag ("toxic 1").
    if ((m = s.match(/^(.+?) (?:gets? ([+-]\d+)\/([+-]\d+) and )?gains? (.+?) until end of turn$/)) && /\btoxic \d/.test(m[4])) {
      const n = m[4].match(/\btoxic (\d+)\b/);
      const rest = m[4].replace(n[0], '').replace(/^ and |, and $| and $|, $/g, '').trim();
      const o = obj(m[1], env);
      const kw = rest ? keywordList(rest) : [];
      return o && kw ? [...(kw.length || m[2] ? [{ kind: 'pump', target: o, power: Number(m[2] ?? 0), toughness: Number(m[3] ?? 0), ...(kw.length ? { keywords: kw } : {}) }] : []), { kind: 'change', target: o, change: { toxic: +n[1], text: cap(n[0]) } }] : null;
    }
    return null;
  }
  function clauseThird(s, env) {
    let m;
    // "Destroy target land and all other lands with the same name as that land."
    if ((m = s.match(/^(.*?)(target ([a-z ]+?)) and (?:all|each) other ([a-z]+?)s? (?:with the same name as that [a-z]+|that shares? an? (color|creature type) with it)( .+)?$/)) && !env.targets.length) {
      const t = obj(m[2], env);
      const q = noun(m[4].replace(/^permanent$/, 'permanent'));
      if (!t || !q || q.any) return null;
      const g = group({ ...q, like: { of: m[5] === 'color' ? 'color' : m[5] ? 'type' : 'name', as: t } });
      const e = clause(`${m[1]}${m[1] ? 'all ' : ''}${g}${m[6] ?? ''}`, { ...env, targets: [], it: undefined, itKind: undefined });
      return e;
    }
    // "This creature and up to one other target creature each get +3/+3 until end of turn."
    if ((m = s.match(/^(~|target .+?) and ((?:up to one )?(?:other |another )?target .+?|each other .+?) (?:each )?(gets?|gains?) (.+)$/)) && !/ and /.test(m[1])) {
      const a = SING[m[3]] ?? m[3];
      return attempt(env, () => { const x = clause(`${m[1]} ${a} ${m[4]}`, env); const y = x && clause(`${m[2]} ${/^each/.test(m[2]) ? a : a} ${m[4]}`, env); return y && [...x, ...y]; });
    }
    // "gets +1/+0 until end of turn and can't be blocked this turn", for groups.
    if ((m = s.match(/^((?:each|all) .+?|[a-z ]+ you control) (gets? .+? until end of turn|gains? .+? until end of turn) and (.+)$/))) { const e = seq(env, `${m[1]} ${m[2]}`, `${m[1]} ${m[3]}`); if (e) return e; }
    if ((m = s.match(/^((?:each|all) .+?) can't be blocked this turn$/))) { const o = obj(m[1], env); return isGroup(o) ? [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords: ['unblockable'] }] : null; }
    if ((m = s.match(/^((?:each|all) .+?) attacks? this turn if able$/))) { const o = obj(m[1], env); return isGroup(o) ? [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords: ['mustAttack'] }] : null; }
    // Until end of turn, A and it B.
    if ((m = s.match(/^until end of turn, (double .+?) and (it (?:gains|gets) .+)$/))) return seq(env, `${m[1]} until end of turn`, `${m[2]} until end of turn`);
    if ((m = s.match(/^until end of turn, (.+?) (gets? [+-]\S+) and (becomes? .+|loses? .+)$/))) return seq(env, `${m[1]} ${m[2]} until end of turn`, `${/target/.test(m[1]) ? 'it' : m[1]} ${m[3]} until end of turn`);
    if ((m = s.match(/^until end of turn, (target .+?) has base power (\d+) or base toughness (\d+)$/)) || (m = s.match(/^(target .+?) has base power (\d+) or base toughness (\d+) until end of turn$/))) { const o = obj(m[1], env); return o && [{ kind: 'choose', prompt: 'Choose one.', options: [{ text: `Base power ${m[2]}`, effects: [{ kind: 'basePT', target: o, power: +m[2] }] }, { text: `Base toughness ${m[3]}`, effects: [{ kind: 'basePT', target: o, toughness: +m[3] }] }] }]; }
    if ((m = s.match(/^(target .+?) becomes? (.+?) if it's not one until end of turn$/))) return null;
    // Only if ...
    if ((m = s.match(/^(counter|destroy|exile|tap|untap|return) (target .+?) if (?:it's|it is) (.+)$/))) {
      const q = k.kindOf(m[3]) ?? noun(m[3].replace(/^an? /, ''));
      const e = q && !q.oth && !q.ctl && clause(`${m[1]} ${m[2]}`, env);
      if (!e || env.targets.length !== 1) return null;
      const card = Object.keys(q).every((x) => ['c', 'nc', 't', 'st', 'sup', 'cl', 'mc'].includes(x));
      return [{ kind: 'cond', if: m[1] === 'counter' ? (card ? { k: 'objIs', of: 'chosen0', q: query(q) } : null) : { k: 'is', of: 'chosen0', q: query(q) }, effects: e }].filter((x) => x.if).length ? [{ kind: 'cond', if: m[1] === 'counter' ? { k: 'objIs', of: 'chosen0', q: query(q) } : { k: 'is', of: 'chosen0', q: query(q) }, effects: e }] : null;
    }
    // Libraries.
    if ((m = s.match(/^put (all .+?|each .+?) on the bottom of their owners' libraries$/))) { const o = obj(m[1], env); return isGroup(o) ? [{ kind: 'toLibrary', target: o }] : null; }
    if ((m = s.match(new RegExp(`^put (${N.replace('(', '(?:')}) target (.+?) on top of their owners' libraries$`))) && !env.targets.length) {
      const q = noun(m[2]); const n = num(m[1]);
      return q && !q.z && n > 1 && n <= 3 ? slots(env, n, (i) => ({ ...q, ...(i ? { diff: true } : {}) }), (t) => [{ kind: 'toLibrary', target: t, top: true }]) : null;
    }
    // Somebody else picks.
    if ((m = s.match(/^(target opponent|target player|each opponent|that player) chooses (an?|two|three) (.+?) they control(?:,? then|\.) (destroy|exile|return|tap|sacrifices?) (?:that \w+|it|those \w+)( to its owner's hand)?$/))) {
      const q = noun(m[3]); const who = q && !q.ctl && player(m[1], env);
      if (!who || (m[4] === 'return') !== !!m[5]) return null;
      return [{ kind: 'edict', player: who, q: query(q), count: num(m[2]) ?? 1, ...(/^sac/.test(m[4]) ? {} : { act: m[4] === 'return' ? 'hand' : m[4] }) }];
    }
    if ((m = s.match(/^(?:all |each )?(.+?) (?:are|is) no longer suspected$/))) { const o = obj(m[1], env) ?? obj(`all ${m[1]}`, env); return o ? [{ kind: 'suspect', target: o, off: true }] : null; }
    if ((m = s.match(/^(each player|each opponent|target opponent|target player) sacrifices? all (.+?) they control( that are .+)?$/))) {
      const q = noun(m[2] + (m[3] ?? ''));
      if (!q || q.ctl || q.z) return null;
      if (m[1] === 'each player') return [{ kind: 'sacrifice', target: query(q) }];
      if (m[1] === 'each opponent') return [{ kind: 'sacrifice', target: query({ ...q, ctl: 'opp' }) }];
      return null;
    }
    if ((m = s.match(/^(each player|each opponent|target player|target opponent|that player) sacrifices? x (.+?)(?: of their choice)?$/)) && env.hasX) { const q = noun(m[2]); const who = q && !q.ctl && player(m[1], env); return who ? [{ kind: 'edict', player: who, q: query(q), count: 1, per: { n: 'x' } }] : null; }
    if ((m = s.match(/^(each player|each opponent|target player|target opponent) sacrifices? an? (.+?) and an? (.+?)(?: of their choice)$/)) && !/ or /.test(s)) { const a = noun(m[2]), b = noun(m[3]); const who = a && b && !a.ctl && !b.ctl && player(m[1], env); return who ? [a, b].map((q) => ({ kind: 'edict', player: who, q: query(q), count: 1 })) : null; }
    if ((m = s.match(/^(you|each opponent|each player|target player|target opponent) (gains?|loses?) (?:two times|twice) x life$/)) && env.hasX) { const who = m[1] === 'you' ? 'you' : player(m[1], env); return who && [{ kind: /^gain/.test(m[2]) ? 'gainLife' : 'loseLife', player: who, amount: 2, per: { n: 'x' } }]; }
    if (/^double your life total$/.test(s)) return [{ kind: 'gainLife', player: 'you', amount: 1, per: { n: 'life', who: 'you' } }];
    // "Each other creature that player controls gets -2/-0": not the one that was the target.
    if ((m = s.match(/^((?:destroy |exile |tap |untap )?)each other ([a-z ]+?) (?:that player|its controller|that opponent) controls( .+)?$/)) && env.it === 'chosen0' && !env.trigger) {
      const q = noun(m[2]);
      if (!q || q.ctl || q.any) return null;
      const e = clause(m[1] ? `${m[1]}all ${group({ ...q, besides: 'chosen0' })}` : `${group({ ...q, besides: 'chosen0' })}${m[3].replace(/^ (gets|gains|loses|becomes)/, (_x, w) => ` ${PLUR[w]}`)}`, { ...env });
      return ofSide(e, 'controllerOf0');
    }
    // Untap / tap for groups named after their controller, "untap them".
    if ((m = s.match(/^(tap|untap) all (.+?) (?:that player|its controller) controls$/)) && env.itKind === 'perm' && /^(?:chosen0|subject)$/.test(env.it)) { const q = noun(m[2]); return q && !q.ctl ? [{ kind: m[1], target: query(q), side: env.it === 'subject' ? 'controllerOfSubject' : 'controllerOf0' }] : null; }
    return null;
  }
  function side(env, kind, make) {
    if (env.targets.length >= 3 || env.upTo) return null;
    env.targets.push(kind);
    env.itKind = 'player'; env.it = undefined;
    env.who = `chosen${env.targets.length - 1}`;
    return make(env.who);
  }
  const SIDED = ['damage', 'destroy', 'exile', 'returnToHand', 'pump', 'tap', 'untap', 'gainControl'];
  function ofSide(e, who) { return e?.length && e.every((x) => SIDED.includes(x.kind) && isGroup(x.target) && !x.side) ? e.map((x) => ({ ...x, side: who })) : null; }

  function watch(env, target, how, body, all) {
    const inner = { targets: [], trigger: true, permanent: !!env.permanent, it: 'subject', itKind: 'perm', subjectGone: true, on: how === 'dies' ? 'dies' : 'leaves', evIt: 'subject', cardName: env.cardName };
    const e = effects(body.replace(/\b(?:that card|the creature)\b/g, 'it'), inner);
    if (!e || inner.upTo || /"(?:self|attachedTo|mem)"/.test(text(e).replaceAll('"target":"self"', ''))) return null;
    return [{ kind: 'watchFor', target, until: 'endOfTurn', text: cap(all.replaceAll('~', env.cardName ?? 'this')), triggers: [{ on: how === 'dies' ? 'dies' : 'leaves', text: cap(body.replaceAll('~', env.cardName ?? 'this')), ...(inner.targets.length ? { targets: inner.targets } : {}), effects: e }] }];
  }

  /** The same clause for a number of targets that is not fixed: X, any number, one or more. */
  function numbered(s, env) {
    const m = s.match(/^(.*?)(?:each of )?\b(up to x|x|any number of|one or more) (other )?target (.+?)(?= (?:each )?(?:gets?|gains?|to their|to its|can't|until|deals?|phase|becomes?|loses?|on|onto|don't|have)\b|$)(.*)$/);
    if (!m || env.targets.length || env.upTo || /\btarget\b/.test(m[1] + m[5]) || (m[3] && !env.permanent)) return null;
    const isX = /x$/.test(m[2]);
    if (isX && (!env.hasX || env.realX === false)) return null;
    if (/^players|total (?:mana value|power)/.test(m[4])) return null;
    const one = { ...env, targets: [], it: undefined, itKind: undefined, multi: true };
    const rest = m[5].replace(/^ each /, ' ').replace(/^ (get|gain|deal|become|lose|phase|have)(?= )/, (_x, w) => ` ${SING[w]}`).replace(/^ don't /, " doesn't ").replace(/ and (gain|get|lose|have) /, (_x, w) => ` and ${SING[w]} `).replace(/their owners?'s? hands?/, "its owner's hand").replace(/\ba? ?creatures\b/, 'a creature');
    const effs = clause(`${m[1]}target ${single(m[4])}${rest}`, one);
    if (!effs || one.targets.length !== 1 || !one.targets[0].startsWith('q:') || /controllerOf|ownerOf|"mem"/.test(text(effs)) || (effs.length > 1 && /"nameChoice"|"choose"/.test(text(effs)))) return null;
    const kind = parse(one.targets[0]);
    if (kind.xl || kind.z === 'stack') return null;
    if (effs.length === 1 && (effs[0].kind === 'nameChoice' || effs[0].kind === 'choose')) {
      const all = slots(env, MANY, (i) => ({ ...kind, ...(m[3] ? { oth: true } : {}), ...(i ? { diff: true, same: true } : {}), ...(isX ? { need: i } : {}), ...(m[2] === 'x' || (m[2] === 'one or more' && !i) ? {} : { opt: true }) }), () => []);
      void all;
      const each8 = (list) => Array.from({ length: MANY }, (_, i) => JSON.parse(text(list).replaceAll('chosen0', `chosen${i}`))).flat();
      return effs[0].kind === 'choose' ? [{ ...effs[0], options: effs[0].options.map((o) => ({ ...o, effects: each8(o.effects) })) }] : [{ ...effs[0], effects: each8(effs[0].effects) }];
    }
    return slots(env, MANY, (i) => ({ ...kind, ...(m[3] ? { oth: true } : {}), ...(i ? { diff: true, same: true } : {}), ...(isX ? { need: i } : {}), ...(m[2] === 'x' || (m[2] === 'one or more' && !i) ? {} : { opt: true }) }), (t) => JSON.parse(text(effs).replaceAll('chosen0', t)));
  }
  function slots(env, n, kind, make) {
    const out = [];
    for (let i = 0; i < n; i++) { env.targets.push(query(kind(i))); out.push(...make(`chosen${i}`)); }
    env.it = env.itKind = undefined;
    env.many = true;
    return out;
  }

  // -------------------------------------------------------------------------
  // Several sentences
  // -------------------------------------------------------------------------
  let uses = 0;
  function effectsMore(whole, env) {
    const s = whole.trim().replace(/\.$/, '');
    let m;
    // "Choose first strike, vigilance, or lifelink. Creatures you control gain that ability until end of turn."
    if ((m = s.match(/^choose ([a-z ,]+?),? or ([a-z ]+)\. (.+?) gains? that ability until end of turn$/))) return attempt(env, () => k.pickKeyword(m[3], `${m[1]}, or ${m[2]}`, '', env));
    // "Choose a creature type other than Wall. Target creature becomes that type until end of turn."
    if ((m = s.match(/^choose an? (creature type|basic land type)(?: other than ([a-z]+))?\. (.+?) becomes? that type until end of turn$/))) {
      const land = m[1] !== 'creature type';
      const not = m[2] && singular.get(m[2]);
      if (m[2] && !not) return null;
      return attempt(env, () => { const o = obj(m[3], env) ?? obj(m[3].replace(/^each /, 'all ').replace(/( you control)?$/, 's$1'), env); return o && [{ kind: 'nameChoice', what: { c: land ? 'land' : 'type', ...(not ? { except: [not] } : {}) }, effects: [{ kind: 'change', target: o, change: { subs: [land ? '$land' : '$type'] } }] }]; });
    }
    if ((m = s.match(new RegExp(`^choose (?:up to )?(?:an?|${N}) [^.]+\\. (?:destroy|exile|sacrifice) (?:the rest|all other .+)$`)))) { const e = attempt(env, () => clauseMore(s, env)); if (e) return e; }
    // A number of your choice.
    if ((m = s.match(/^choose a number between (\d+) and (\d+)\. (.+)$/))) return attempt(env, () => {
      Object.assign(env, { chosenNumber: true, eventAmount: true });
      const e = effects(m[3].replace(/\bthat many\b/g, 'that many'), env);
      return e && text(e).includes('"event') ? [{ kind: 'chooseNumber', min: +m[1], max: +m[2], prompt: `Choose a number between ${m[1]} and ${m[2]}.`, effects: e }] : null;
    });
    // "Choose target creature. When it dies this turn, ..."
    if ((m = s.match(/^choose ((?:another )?target [^.]+)\. (.+)$/)) && !env.targets.length) {
      const out = attempt(env, () => obj(m[1], env) && !isGroup(env.it) && effects(m[2], env));
      if (out) return out;
    }
    // How often it has resolved, and "do this only once each turn".
    if ((m = s.match(/^(.+)\. do this only once each turn$/)) && /^you may /.test(m[1])) return attempt(env, () => {
      const e = effects(m[1], env);
      const key = `once${uses++ % 1000}`;
      if (e?.length !== 1 || !['may', 'unless'].includes(e[0].kind)) return null;
      const done = { kind: 'countUse', key };
      const inner = e[0].kind === 'may' ? { ...e[0], effects: [done, ...e[0].effects] } : e[0].then ? { ...e[0], then: [done, ...e[0].then] } : null;
      return inner && [{ kind: 'cond', if: { k: 'uses', key, max: 0 }, effects: [inner] }];
    });
    if ((m = s.match(/^(.*?)(?:\. )?if this is the (first|second|third) time this ability has resolved this turn, (.+)$/)) || (m = s.match(/^()(.+) if this is the (first) time this ability has resolved this turn$/))) {
      const first = m[1] === '' && m[3] === 'first' ? { which: 'first', body: m[2] } : { which: m[2], body: m[3] };
      const n = { first: 1, second: 2, third: 3 }[first.which];
      return attempt(env, () => {
        const key = `time${uses++ % 1000}`;
        const [yes, no] = first.body.split(/\. otherwise, /);
        const head = m[1] && m[1] !== '' ? effects(m[1], env) : [];
        const a = head && effects(yes.replace(/^instead /, ''), env);
        const b = a && no ? effects(no, env) : [];
        if (!a || !b || /\binstead\b/.test(first.body)) return null;
        return [{ kind: 'countUse', key }, ...head, { kind: 'cond', if: { k: 'uses', key, min: n, max: n }, effects: a, ...(b.length ? { otherwise: b } : {}) }];
      });
    }
    // "You may sacrifice a Food. If you do, A. Otherwise, B."
    if ((m = s.match(/^you may sacrifice an? ([^.]+)\. if you do, (.+?)\. otherwise, (.+)$/))) return attempt(env, () => {
      const q = noun(m[1]);
      const a = q && effects(m[2], env);
      const n = env.targets.length;
      const b = a && effects(m[3], env);
      if (!b || env.targets.length !== n) return null;
      const own = query({ ...q, ctl: 'you' });
      return [{ kind: 'cond', if: { k: 'count', q: own, min: 1 }, effects: [{ kind: 'may', prompt: sentence(`sacrifice a ${m[1]}`, env), effects: [{ kind: 'edict', player: 'you', q: own, count: 1 }, ...a], otherwise: b }], otherwise: b }];
    });
    // "Sacrifice an artifact. If you do, ...": it has to be done when it can be.
    if ((m = s.match(/^(sacrifice (?:an?|another) ([^.]+)|discard a card)\. if you do, (.+)$/))) return attempt(env, () => {
      const q = m[2] && noun((/^sacrifice another/.test(m[1]) ? 'other ' : '') + m[2]);
      if (m[2] && !q) return null;
      if (m[2]) { env.paidOne = 'sac'; env.it = env.itKind = undefined; }
      const e = effects(m[3], env);
      if (!e) return null;
      return m[2] ? [{ kind: 'cond', if: { k: 'count', q: query({ ...q, ctl: 'you' }), min: 1 }, effects: [{ kind: 'edict', player: 'you', q: query({ ...q, ctl: 'you' }), count: 1 }, ...e] }]
        : [{ kind: 'cond', if: { k: 'not', c: { k: 'hand', max: 0 } }, effects: [{ kind: 'discard', player: 'you', count: 1 }, ...e] }];
    });
    // What was sacrificed is measured afterwards.
    if ((m = s.match(/^((?:target (?:player|opponent)|each opponent|that player|each opponent) sacrifices an? [^.]+?)(?:\. |, then )((?:you gain|gains) life equal to )(?:that creature's|its) (power|toughness|mana value)$/))) return attempt(env, () => {
      const e = clause(m[1], env);
      if (e?.length !== 1 || e[0].kind !== 'edict') return null;
      return [{ ...e[0], note: true }, { kind: 'gainLife', player: m[2].startsWith('you') ? 'you' : e[0].player, amount: 1, per: { n: 'paid', of: { power: 'power', toughness: 'toughness', 'mana value': 'mv' }[m[3]] } }];
    });
    // "Any opponent may sacrifice a creature. If no one does, ..."
    if ((m = s.match(/^any (opponent|player) may sacrifice (a|an|two) ([^.]+?)(?: of their choice)?\. if (no one does|a player does), (.+)$/))) return attempt(env, () => {
      const q = noun(m[3]);
      const e = q && effects(m[5], env);
      if (!e) return null;
      const pay = { sac: { q: query({ ...q, ctl: 'you' }), count: m[2] === 'two' ? 2 : 1 } };
      const ask = sentence(`sacrifice ${m[2]} ${m[3]}`, env);
      const none = m[4] === 'no one does';
      const last = { kind: 'unless', who: 'opponent', pay, prompt: ask, effects: none ? e : [], ...(none ? {} : { then: e }) };
      return m[1] === 'opponent' ? [last] : [{ kind: 'unless', who: 'you', pay, prompt: ask, effects: [last], ...(none ? {} : { then: e }) }];
    });
    // Clauses other rules refuse or cut in two.
    const head1 = /^(?:when (?:that|it|target|another target) .+ this turn, |target (?:opponent|player) chooses |each opponent chooses |that player chooses )/;
    if (!s.includes('. ') || (head1.test(s) && /^(?:target|each|that)/.test(s))) { const e = attempt(env, () => clauseMore(s, env)); if (e) return e; }
    if (/\. then if /.test(s)) { const e = attempt(env, () => effects(s.replace(/\. then if /g, '. if '), env)); if (e) return e; }
    // "Destroy target creature. If a creature is destroyed this way, ..."
    if ((m = s.match(/^(you may )?((?:destroy|exile) (?:another )?target [^.]+)\. if an? [a-z]+ (?:is|was) (destroyed|exiled) this way, (.+)$/)) && !/\. /.test(m[4])) return attempt(env, () => {
      const a = clause(m[2], env);
      if (a?.length !== 1 || env.targets.length !== 1 || env.it !== 'chosen0') return null;
      const b = effects(m[4], env);
      if (!b || env.targets.length !== 1) return null;
      const all = [...a, { kind: 'cond', if: { k: 'amt', a: { n: 'done', what: m[3] === 'destroyed' ? 'destroyed' : 'left' }, min: 1 }, effects: b }];
      return m[1] ? [{ kind: 'may', prompt: sentence(m[2], env), effects: all }] : all;
    });
    // One sentence at a time, for clauses only this file knows.
    const list = s.split('. ');
    if (list.length > 1 && !/\b(?:instead|otherwise|if you do|if they do|when you do|this way|if a player does|if no one)\b/.test(s)) return attempt(env, () => {
      const out = [];
      for (const [i, x] of list.entries()) {
        const e = (head1.test(x) ? attempt(env, () => clauseMore(x, env)) : null) ?? clause(x, env) ?? attempt(env, () => clauseMore(x, env)) ?? (i === 0 || !/^(?:they|those|it|that)/.test(x) ? h.sentenceOf(x, env) : null);
        if (!e) return null;
        out.push(...e);
        k.noteGroup(x, e, env);
      }
      return out;
    });
    return null;
  }

  // -------------------------------------------------------------------------
  // Conditions, amounts, events
  // -------------------------------------------------------------------------
  function conditionMore(s, env) {
    let m;
    if ((m = s.match(/^(?:its|that (?:creature|permanent|artifact|card|land)'s) (power|toughness|mana value) (?:is|was) (\d+|less than \d+|greater than \d+)( or (?:less|greater))?$/)) && env.itKind === 'perm' && /^(?:chosen[012]|subject)$/.test(env.it ?? '')) {
      const n = +m[2].match(/\d+/)[0], a = { n: m[1] === 'mana value' ? 'mv' : m[1], of: env.it };
      return { k: 'amt', a, ...(/^less/.test(m[2]) ? { max: n - 1 } : /^greater/.test(m[2]) ? { min: n + 1 } : { ...(m[3] !== ' or less' ? { min: n } : {}), ...(m[3] !== ' or greater' ? { max: n } : {}) }) };
    }
    if ((m = s.match(/^you control (\w+) or more (.+)$/)) && num(m[1])) { const q = noun(m[2]); return q && !q.ctl ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: num(m[1]) } : null; }
    if ((m = s.match(/^you have (\w+) or (more|fewer) cards in (?:your )?hand$/)) && num(m[1])) return { k: 'amt', a: { n: 'hand', who: 'you' }, [m[2] === 'more' ? 'min' : 'max']: num(m[1]) };
    if ((m = s.match(/^(?:they|that player|an opponent|each opponent) (?:has|have) (\w+) or (more|fewer) cards in (?:their )?hand$/)) && num(m[1])) return { k: 'amt', a: { n: 'hand', who: 'opponent' }, [m[2] === 'more' ? 'min' : 'max']: num(m[1]) };
    if ((m = s.match(/^(?:it|that creature|that permanent|that land|that card|that artifact) (is|isn't|was|wasn't|has|had) (?:an? )?(.+)$/)) && env.itKind === 'perm' && /^(?:chosen[012]|subject)$/.test(env.it ?? '')) {
      const kw = /^ha/.test(m[1]) ? keywordList(m[2]) : null;
      const q = /^ha/.test(m[1]) ? (kw?.length === 1 ? { k: kw[0] } : null) : k.kindOf(m[2]) ?? noun(m[2]);
      return q && !q.oth && !q.z ? (/n't$/.test(m[1]) ? { k: 'not', c: { k: 'is', of: env.it, q: query(q) } } : { k: 'is', of: env.it, q: query(q) }) : null;
    }
    if ((m = s.match(/^another creature entered(?: the battlefield)? under your control this turn$/)) && env.permanent) return { k: 'count', q: query({ t: ['creature'], ctl: 'you', fresh: true, oth: true }), min: 1 };
    if ((m = s.match(/^no permanents left the battlefield this turn$/))) return { k: 'turn', f: 'left', who: 'any', max: 0 };
    if ((m = s.match(/^your life total is less than your starting life total$/))) return { k: 'life', max: 19 };
    if ((m = s.match(/^you have the most life$/))) return null;
    if ((m = s.match(/^you control a creature that has toughness greater than its power$/))) return { k: 'count', q: query({ t: ['creature'], ctl: 'you', tough: true }), min: 1 };
    return null;
  }
  function amountMore(s, env) {
    let m;
    if ((m = s.match(/^the number of (white|blue|black|red|green) mana symbols in the mana costs? of (.+)$/))) { const q = noun(m[2]); return q && !q.z ? { n: 'pips', c: COLOR[m[1]], q: query(q) } : null; }
    const val = (t) => amount(t, env);
    if ((m = s.match(/^(\d+) plus (.+)$/))) { const a = val(m[2]); return a && { n: 'plus', a, plus: +m[1] }; }
    if ((m = s.match(/^(.+) plus (\d+)$/))) { const a = val(m[1]); return a && { n: 'plus', a, plus: +m[2] }; }
    if ((m = s.match(/^(twice|two times|three times) (.+)$/))) { const a = val(m[2]); return a && { n: 'times', a, by: m[1].startsWith('three') ? 3 : 2 }; }
    if ((m = s.match(/^the number of (.+?) plus the number of (.+)$/))) { const a = val(`the number of ${m[1]}`), b = val(`the number of ${m[2]}`); return a && b && { n: 'sum', all: [a, b] }; }
    if (/^the life you(?:'ve)? lost this turn$/.test(s)) return { n: 'turn', f: 'lost', who: 'you' };
    if (/^the (?:amount of life they lost this turn|life (?:they|that player|your opponents) (?:have )?lost this turn)$/.test(s)) return { n: 'turn', f: 'lost', who: 'opp' };
    if (/^the total life lost by all players this turn$/.test(s)) return { n: 'turn', f: 'lost', who: 'any' };
    if (/^the number of zubera that died this turn$/.test(s)) return null;
    if ((m = s.match(/^the difference between (.+?)'s power and its toughness$/)) && /^(?:chosen0|subject)$/.test(env.it ?? '')) return { n: 'gap', a: { n: 'power', of: env.it }, b: { n: 'toughness', of: env.it } };
    if (/^the number of card types among cards in all graveyards$/.test(s)) return { n: 'allCardTypes' };
    if (/^the number of cards you own in exile$/.test(s)) return { n: 'exiled' };
    return null;
  }
  function eachMore(s, env) {
    let m;
    if ((m = s.match(/^(white|blue|black|red|green) mana symbol in (~|its|that creature's|that permanent's)(?:'s)? mana costs?$/))) { const o = m[2] === '~' ? 'self' : env.it; return /^(?:self|chosen0|subject)$/.test(o ?? '') ? { n: 'pips', c: COLOR[m[1]], of: o } : null; }
    if ((m = s.match(/^(white|blue|black|red|green) mana symbol in the mana costs? of (.+)$/))) { const q = noun(m[2]); return q && !q.z ? { n: 'pips', c: COLOR[m[1]], q: query(q) } : null; }
    if (/^of (?:its|that creature's) colors$/.test(s)) return /^(?:chosen0|subject|self)$/.test(env.it ?? '') ? { n: 'colorsOf', of: env.it } : null;
    if (/^opponent who lost life this turn$/.test(s)) return { n: 'min', all: [{ n: 'turn', f: 'lost', who: 'opp' }, { n: 'const', v: 1 }] };
    void m;
    return null;
  }
  const acting = (action, o = {}) => ({ on: 'keywordAction', def: { action, ...o.def }, ...o });
  function eventMore(s) {
    let m;
    if (/^you become the monarch$/.test(s)) return [acting('monarch', { player: 'you' })];
    if (/^an opponent becomes the monarch$/.test(s)) return [acting('monarch', { player: 'opp' })];
    if (/^you proliferate$/.test(s)) return [acting('proliferate', { player: 'you' })];
    if (/^~ becomes attached to a creature$/.test(s)) return [acting('attach', { who: 'self', it: 'subject', def: { action: 'attach', other: query({ t: ['creature'] }) } })];
    if ((m = s.match(/^you activate an ability of (an?) (.+?) that isn't a mana ability$/))) { const q = noun(m[2]); return q && [acting('activate', { who: query(q), player: 'you', it: 'subject' })]; }
    return null;
  }

  const addTo = (def, list) => { (def.static ??= []).push(...list); return true; };

  // -------------------------------------------------------------------------
  // Whole lines of permanents
  // -------------------------------------------------------------------------
  /** Keyword lines. */
  function keywordMore(p, def, base) {
    let m;
    if ((m = p.match(/^cycling—(.+)$/))) {
      const c = h.costOf(m[1]);
      if (!c || c.zone || c.cost.tap || c.cost.sacrifice) return false;
      (def.activated ??= []).push({ name: 'Cycling', cost: { ...c.cost, discardSelf: true }, zone: 'hand', effects: [{ kind: 'draw', player: 'you', count: 1 }] });
      return true;
    }
    if ((m = p.match(/^(artifact|basic|wizard|sliver|artifact |[a-z]+ )?(?:landcycling|cycling) ((?:\{(?:\d+|[wubrg])\})+)$/)) && m[1] && m[1] !== 'basic') {
      const w = m[1].trim();
      const q = /landcycling/.test(p) ? { all: [w, 'land'] } : singular.has(w) ? { st: [singular.get(w)] } : null;
      if (!q) return false;
      (def.activated ??= []).push({ name: cap(p.replace(/ \{.*/, '')), cost: { mana: m[2].toUpperCase(), discardSelf: true }, zone: 'hand', effects: [{ kind: 'search', q: query(q), count: 1, to: 'hand' }] });
      return true;
    }
    if ((m = p.match(/^impending (\d+)—((?:\{(?:\d+|[wubrg])\})+)$/)) && base.creature && !def.entersCounters) {
      const used = { k: 'used', name: 'Impending' };
      ((def.cast ??= {}).ways ??= []).push({ name: 'Impending', cost: m[2].toUpperCase() });
      def.entersCounters = { name: 'time', count: +m[1], if: used };
      (def.static ??= []).push({ kind: 'change', to: 'self', if: { k: 'and', all: [used, { k: 'counters', name: 'time', min: 1 }] }, notTypes: ['creature'] });
      (def.triggers ??= []).push({ on: 'endStep', player: 'you', if: { k: 'and', all: [used, { k: 'counters', name: 'time', min: 1 }] }, text: 'Impending: remove a time counter', effects: [{ kind: 'named', name: 'time', count: -1 }] });
      return true;
    }
    return false;
  }
  function finish() { return true; }
  function lineMore(s, def, base) {
    let m;
    if ((m = s.match(/^if you control (\w+) or more other (.+), ~ enters tapped$/)) && num(m[1]) && !def.entersTappedUnless) { const q = noun(m[2]); if (!q) return false; def.entersTappedUnless = { k: 'count', q: query({ ...q, ctl: 'you', oth: true }), max: num(m[1]) - 1 }; return true; }
    // Two sentences about the same group.
    if ((m = s.match(/^(.+?) (gets? .+?)\. as long as (.+?), they also have ([a-z ,]+)$/))) {
      const c = condition(m[3], { static: true, permanent: true });
      const a = c && h.statics(`${m[1]} ${m[2]}`, base);
      const b = a && h.statics(`${m[1]} have ${m[4]}`, base);
      return !!b && b.every((x) => !x.if) && addTo(def, [...a, ...b.map((x) => ({ ...x, if: c }))]);
    }
    if ((m = s.match(/^each (.+?) gets \+1\/\+1 for each other (.+?) (that shares at least one creature type with it|with the same name as that creature)$/))) {
      const q = noun(m[1]), of = noun(m[2]);
      return !!q && !!of && !of.z && addTo(def, [{ kind: 'bonus', to: query(q), power: 1, toughness: 1, per: { n: 'own', a: { n: 'count', q: query({ ...of, oth: true, kin: /same name/.test(m[3]) ? 'name' : 'type' }) } } }]);
    }
    if ((m = s.match(/^each (.+?) gets \+1\/\+1 for each (white|blue|black|red|green) mana symbol in its mana cost$/))) { const q = noun(m[1]); return !!q && addTo(def, [{ kind: 'bonus', to: query(q), power: 1, toughness: 1, per: { n: 'own', a: { n: 'pips', c: COLOR[m[2]], of: 'self' } } }]); }
    if ((m = s.match(/^(.+?) (?:are|is) (?:an? )?([a-z]+?)s? in addition to (?:their|its) other (?:creature )?types$/)) && singular.has(m[2])) {
      const q = noun(m[1].replace(/^(?:all|each) /, ''));
      return !!q && !q.z && !q.st?.includes(singular.get(m[2])) && addTo(def, [{ kind: 'change', to: query(q), addSubs: [singular.get(m[2])] }]);
    }
    if ((m = s.match(/^if a player drawing a card causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time$/))) return addTo(def, [{ kind: 'extraTrigger', on: ['draw'] }]);
    if (/^if a triggered ability of a permanent you control but don't own triggers, that ability triggers an additional time$/.test(s)) return addTo(def, [{ kind: 'extraTrigger', src: query({ ctl: 'you', own: 'opp' }) }]);
    if ((m = s.match(/^if a triggered ability of an? ([a-z]+) or another ([a-z]+) you control triggers, that ability triggers an additional time$/)) && singular.has(m[1]) && singular.has(m[2])) return addTo(def, [{ kind: 'extraTrigger', src: query({ ctl: 'you', any: [{ st: [singular.get(m[1])] }, { st: [singular.get(m[2])], oth: true }] }) }]);
    const add = (...x) => { (def.static ??= []).push(...x); return true; };
    const own = (o) => ({ kind: 'bonus', to: 'self', power: 0, toughness: 0, ...o });
    if ((m = s.match(/^~ is also an? ([a-z, ]+)$/))) {
      const list = m[1].split(/, and |, | and /);
      if (list.some((w) => !singular.has(w))) return false;
      def.subtypes = [...new Set([...def.subtypes, ...list.map((w) => singular.get(w))])];
      return true;
    }
    // Sizes such as */1+*.
    if ((m = s.match(/^~'s (power|toughness) is equal to (.+?) and its toughness is equal to that number plus (\d+)$/)) && base.creature) {
      const a = amount(m[2], { static: true, permanent: true, targets: [] });
      return !!a && steady(a) && add(own({ power: 1, toughness: 1, per: a, cda: true }), own({ toughness: +m[3], cda: true }));
    }
    if ((m = s.match(/^~'s power and toughness are each equal to (\d+) plus (.+)$/)) && base.creature) {
      const a = amount(m[2], { static: true, permanent: true, targets: [] });
      return !!a && steady(a) && add(own({ power: 1, toughness: 1, per: a, cda: true }), own({ power: +m[1], toughness: +m[1], cda: true }));
    }
    if ((m = s.match(/^~'s (power|toughness) is equal to (?:(\d+) plus (.+)|(.+) plus (\d+))$/)) && base.creature) {
      const a = amount(m[3] ?? m[4], { static: true, permanent: true, targets: [] });
      const n = +(m[2] ?? m[5]);
      return !!a && steady(a) && add(own({ [m[1]]: 1, per: a, cda: true }), own({ [m[1]]: n, cda: true }));
    }
    if ((m = s.match(/^as ~ enters, choose an? (creature type) other than ([a-z]+)$/)) && singular.has(m[2])) { (def.choose ??= []).push({ c: 'type', except: [singular.get(m[2])] }); return true; }
    if ((m = s.match(/^as ~ enters, choose ([a-z]+(?:, [a-z]+)*,? or [a-z]+)$/))) {
      const list = m[1].split(/, or | or |, /);
      const basics = ['plains', 'island', 'swamp', 'mountain', 'forest'];
      if (list.every((w) => basics.includes(w))) { (def.choose ??= []).push({ c: 'land', only: list.map(cap) }); return true; }
      if (list.every((w) => singular.has(w))) { (def.choose ??= []).push({ c: 'type', only: list.map((w) => singular.get(w)) }); return true; }
      return false;
    }
    if ((m = s.match(/^(other |all )?(.+?) (?:have|has) toxic (\d+)$/))) { const q = noun((m[1] === 'other ' ? 'other ' : '') + m[2].replace(/^each /, '')); return !!q && !q.z && add({ kind: 'change', to: query(q), toxic: +m[3], text: `Toxic ${m[3]}` }); }
    if ((m = s.match(/^(?:each )?(.+?) gets ([+-]\d+)\/([+-]\d+) for each of its colors$/))) { const q = noun(m[1].replace(/^other /, 'other ')); return !!q && add({ kind: 'bonus', to: query(q), power: +m[2], toughness: +m[3], per: { n: 'own', a: { n: 'colorsOf', of: 'self' } } }); }
    if ((m = s.match(/^whenever you (gain|lose) or (gain|lose) life(?: during your turn)?, (.+)$/)) && !/only once each turn/.test(s)) {
      const when = /during your turn/.test(s) ? { when: { k: 'yourTurn' } } : {};
      const a = h.trigger(`whenever you gain life, ${m[3]}`, [], base), b = h.trigger(`whenever you lose life, ${m[3]}`, [], base);
      if (!a || !b) return false;
      (def.triggers ??= []).push(...[...a, ...b].map((t) => ({ ...t, ...when })));
      return true;
    }
    return false;
  }

  /** Does anything here read X (also inside a query)? */
  function readsX(effs, targets = []) {
    const t = typeof effs === 'string' ? effs : text(effs) + text(targets);
    return /\{\\*"n\\*":\\*"x\\*"\}|\\*"(?:xl|need)\\*":/.test(t);
  }
  /** Put an amount where X stands; targets chosen by X are limited by the amount itself. */
  function whereX(effs, per, targets, from) {
    for (let i = from; i < targets.length; i++) {
      if (!String(targets[i]).startsWith('q:')) continue;
      const { xl, need, ...q } = parse(targets[i]);
      if (need !== undefined) return null;
      if (xl) { if (!steady(per)) return null; targets[i] = query({ ...q, lim: [{ ...xl, a: per }] }); }
    }
    let t = text(effs), one = text({ n: 'x' }), two = text(per);
    for (let i = 0; i < 3; i++) { t = t.replaceAll(one, two); one = text(one).slice(1, -1); two = text(two).slice(1, -1); }
    return JSON.parse(t);
  }

  return { wording, readsX, whereX, join, noun: nounMore, obj: objMore, clause: clauseMore, effects: effectsMore, condition: conditionMore, amount: amountMore, each: eachMore, event: eventMore, line: lineMore, keyword: keywordMore, finish, reset: () => { uses = 0; } };
}
