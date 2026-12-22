// Card text that changes what spells and abilities cost, adds mana when something is tapped for mana, keeps unspent
// mana, or lets mana be spent as though it were another colour. Used by parser-r2-mana.mjs.

const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const query = (o) => `q:${JSON.stringify(o)}`;
const up = (s) => s.toUpperCase();
const PIPS = '(?:\\{(?:[wubrgc]|\\d+)\\})+';
const generic = (cost) => Number(cost.match(/^\{(\d+)\}/)?.[1] ?? 0);
const colored = (cost) => up(cost.replace(/\{\d+\}/g, ''));

export function makeR2Costs(t, mana) {
  const { noun, amount, each, condition } = t;
  const WHO = { 'you cast': 'you', 'your opponents cast': 'opp', 'an opponent casts': 'opp', 'opponents cast': 'opp' };

  /** Two filters that differ in one list, as one: "Goblin spells and Rogue spells". */
  function merged(list) {
    let [q, ...more] = list;
    for (const x of more) {
      const key = ['st', 't', 'c'].find((k) => q[k] && x[k] && JSON.stringify({ ...q, [k]: 0 }) === JSON.stringify({ ...x, [k]: 0 }));
      if (!key) return null;
      q = { ...q, [key]: [...new Set([...q[key], ...x[key]])] };
    }
    return q;
  }
  const amountIn = (text) => { const a = amount(text, { static: true, permanent: true }); return a && a.n !== 'x' ? a : null; };
  const list = (s) => s.split(/,? and\/or |,? (?:or|and) |, /);

  /** Which spells: the filter and everything else that limits it. */
  function spellsOf(text) {
    let s = ` ${text.trim()} `;
    const o = {};
    const q = {};
    let bad = false;
    const cut = (re, fn) => { const m = s.match(re); if (m) { s = s.replace(re, ' '); if (fn(m) === false) bad = true; } };
    cut(/ of the chosen type(?= )/, () => { q.st = ['$type']; });
    cut(/ of the chosen color(?= )/, () => { q.c = ['$color']; });
    cut(/ that target (.+?) $/, (m) => { const a = aimOf(m[1]); if (a === null) return false; if (a === 'never') o.never = true; else o.aim = a; return true; });
    cut(/ from (?:your|their) (graveyard|hand)(?: or from (exile))?(?= )/, (m) => { o.how = m[2] ? 'gyOrExile' : m[1]; });
    cut(/ from exile(?= )/, () => { o.how = 'exile'; });
    cut(/ from anywhere other than (?:your|their) hands?(?= )/, () => { o.how = 'notHand'; });
    cut(/ with \{x\} in (?:its|their) mana costs?(?= )/, () => { o.x = true; });
    cut(/ during (your|their own) turn(?= )/, (m) => { o.turnWord = m[1]; });
    cut(/ (you cast|your opponents cast|opponents cast|an opponent casts)( but don't own)?(?= )/, (m) => { o.who = WHO[m[1]]; if (m[2]) o.how = 'notOwned'; });
    cut(/ with mana value (\d+)( or (?:greater|less|more))?(?= )/, (m) => { if (!m[2]) q.mvmin = q.mvmax = Number(m[1]); else q[/less/.test(m[2]) ? 'mvmax' : 'mvmin'] = Number(m[1]); });
    cut(/ with power (\d+) or (greater|less)(?= )/, (m) => { q[m[2] === 'less' ? 'pmax' : 'pmin'] = Number(m[1]); });
    cut(/ with exactly (one|two|three) colors(?= )/, () => false);
    cut(/ (?:that are|that's) (white|blue|black|red|green)(?: (?:and\/or|or) (white|blue|black|red|green))?(?= )/, (m) => { q.c = [m[1], m[2]].filter(Boolean).map((c) => COLORS[c]); });
    cut(/ (?:that's|that are) (an? [a-z, ]+?)(?= $)/, (m) => { const n = list(m[1].replace(/\ban? /g, '')).map((w) => noun(w)); const all = n.every(Boolean) && merged(n); if (!all) return false; Object.assign(q, all); return true; });
    cut(/ (kicked|face-down)(?= )/, (m) => { o.how = m[1] === 'kicked' ? 'kicked' : 'faceDown'; });
    s = s.trim().replace(/^(?:all|each|an?) /, '').replace(/ +/g, ' ');
    if (bad) return null;
    if (!/^(?:|.* )spells?( with [a-z ]+)?$/.test(s)) return null;
    let k;
    if ((k = s.match(/ with ([a-z ]+)$/))) { s = s.slice(0, k.index); const one = noun(`creature with ${k[1]}`); if (!one?.k) return null; q.k = one.k; }
    const one = (w) => {
      w = w.trim();
      if (/^(?:other )?spells?$/.test(w)) return w.startsWith('other') ? null : {};
      if (/^permanent spells?$/.test(w)) return { nt: ['instant', 'sorcery'] };
      if (/^historic spells?$/.test(w)) return { hist: true };
      const r = noun(w, { zone: 'stack' }) ?? noun(w.replace(/ and /, ' or '), { zone: 'stack' });
      if (r) delete r.z;
      return r;
    };
    let base = one(s);
    if (!base) { const parts = s.split(/,? and (?=.*spells?$)/); if (parts.length > 1) { const all = parts.map((x) => one(/spells?$/.test(x) ? x : `${x} spells`)); base = all.every(Boolean) ? merged(all) : null; } }
    if (base?.oth && /^other /.test(s)) delete base.oth;
    if (!base || base.ctl || base.oth || Object.keys(base).some((x) => x in q)) return null;
    return { q: { ...base, ...q }, ...o };
  }

  /** What is targeted: "self", a filter, "any" for every target, "never" when it can't be here, null when unknown. */
  function aimOf(text) {
    const s = text.trim().replace(/^one or more /, '').replace(/^(?:an?|another) /, '');
    if (s === '~' || s === 'it') return 'self';
    if (/^(?:enchanted|equipped) (?:creature|permanent|land|artifact)$/.test(s)) return 'attached';
    if (/^commanders? you control$/.test(s)) return 'never';
    if (/ card/.test(s)) { const q = noun(s.replace(/ (?:in|from) (?:your|a|any) graveyard$/, ''), { zone: 'gy' }) ; return q ? query({ ...q, z: 'gy' }) : null; }
    if (/ spell$/.test(` ${s}`)) { const q = noun(s, { zone: 'stack' }); return q ? query({ ...q, z: 'stack' }) : null; }
    const parts = s.match(/^(attacking) or (tapped) creature$/) ? null : noun(s) ?? noun(`${s}s`);
    return parts ? query(parts) : null;
  }

  const scope = (o) => Object.fromEntries(Object.entries({ aim: o.aim, how: o.how, x: o.x, nth: o.nth, whoseTurn: o.whoseTurn }).filter(([, v]) => v !== undefined));

  /** A sentence about costs, as statics; null when it is not one. */
  function costs(text) {
    let s = text.trim().replace(/\.$/, '');
    let cond;
    let m;
    const iff = (c) => { if (!c) return false; cond = cond ? { k: 'and', all: [cond, c] } : c; return true; };
    if ((m = s.match(/^during your turn, (.+)$/))) { iff({ k: 'yourTurn' }); s = m[1]; } else if ((m = s.match(/^as long as (.+?), (.+)$/))) { if (!iff(condition(m[1], { static: true }))) return null; s = m[2]; }
    if (cond && /kicked|"used"/.test(JSON.stringify(cond))) return null;
    const put = (list) => (cond ? list.map((x) => ({ ...x, if: cond })) : list);
    // Nothing here is a commander.
    if (/^(?:commander spells you cast|your commander|commanders you cast) costs? \{\d+\} less to cast(?: for each .+)?$/.test(s)) return [];
    if (/^each spell that would cost less than three mana to cast costs three mana to cast$/.test(s)) return put([{ kind: 'costLess', q: 'q:{}', n: 0, who: 'any', floor: 3 }]);
    let sure = false;
    if ((m = s.match(/^(.+) and can't be countered$/))) { sure = true; s = m[1]; }
    let nth;
    if ((m = s.match(/^the (first|second|third) (.+?) (each turn|during each of your turns)( that (?:costs|target).*| costs? .*)$/))) { nth = { first: 1, second: 2, third: 3 }[m[1]]; if (/^during/.test(m[3])) iff({ k: 'yourTurn' }); s = `${m[2]}${m[4]}`; }
    if (!(m = s.match(new RegExp(`^(.+?) costs? (${PIPS}|\\{x\\}|an additional \\d+ life) (?:(less|more) )?to cast(?: (for each|if|as long as|except during) (.+)|, where x is (.+))?$`)))) return null;
    const [, what, cost, dir, how, tail, where] = m;
    if (/^an additional/.test(cost) || !dir || (cost === '{x}') !== !!where) return null;
    const o = spellsOf(what);
    if (!o) return null;
    if (nth) { o.nth = nth; if (o.how || o.aim || !o.who) return null; }
    if (o.turnWord === 'your') { if (!iff({ k: 'yourTurn' })) return null; }
    else if (o.turnWord) o.whoseTurn = 'own';
    if (how === 'except during') { if (tail !== "its controller's turn") return null; o.whoseTurn = 'other'; }
    if (/^(?:if|as long as)$/.test(how ?? '') && !iff(condition(tail, { static: true }))) return null;
    if (how === 'for each' && /^target$|^creature it targets$/.test(tail)) { if (o.aim) return null; o.aim = tail === 'target' ? 'any' : query({ t: ['creature'] }); o.eachAim = true; }
    const per = how === 'for each' && !o.eachAim ? each(tail, { static: true, permanent: true }) : where ? amountIn(where) : undefined;
    if ((how === 'for each' && !o.eachAim && !per) || (where && !per)) return null;
    if (o.never) return [];
    const sign = dir === 'less' ? 1 : -1;
    const n = cost === '{x}' ? 1 : generic(cost);
    const pips = colored(cost === '{x}' ? '' : cost);
    if (pips && o.aim && dir === 'less') return null;
    const hows = o.how === 'gyOrExile' ? ['graveyard', 'exile'] : [o.how];
    const out = hows.map((h) => ({ kind: 'costLess', q: query(o.q), n: n * sign || 0, who: o.who ?? 'any', ...(per ? { per } : {}), ...(pips ? (dir === 'less' ? { pips, spill: true } : { add: pips }) : {}), ...scope({ ...o, how: h }), ...(o.eachAim ? { eachAim: true } : {}) }));
    // "Add" is not multiplied by an amount.
    if (pips && per && dir === 'more') return null;
    if (sure) { if (Object.keys(scope(o)).length || !o.who || cond) return null; out.push({ kind: 'rule', rule: 'uncounterable', who: o.who, q: query(o.q) }); }
    return put(out);
  }

  /** "Equip abilities you activate cost {1} less to activate." */
  function abilities(text) {
    let s = text.trim().replace(/\.$/, '');
    let m;
    let cond;
    const o = {};
    if ((m = s.match(/^during your turn, (.+)$/))) { cond = { k: 'yourTurn' }; s = m[1]; } else if ((m = s.match(/^as long as (.+?), (.+)$/))) { cond = condition(m[1], { static: true }); if (!cond) return null; s = m[2]; }
    if ((m = s.match(/^(.+?) unless they're mana abilities$/))) { o.noMana = true; s = m[1]; }
    if (!(m = s.match(/^(.+?) costs? \{(\d+|x)\} (less|more)(?: to activate)?(?: for each (.+)|, where x is (.+))?$/))) return null;
    let what = m[1];
    if ((m[2] === 'x') !== !!m[5]) return null;
    const per = m[4] ? each(m[4], { static: true, permanent: true }) : m[5] ? amountIn(m[5]) : undefined;
    if ((m[4] || m[5]) && !per) return null;
    const n = (m[2] === 'x' ? 1 : Number(m[2])) * (m[3] === 'less' ? 1 : -1);
    let k;
    if ((k = what.match(/^the first (.+?) you activate (each turn|during your turn)(?: that targets (.+))?$/))) {
      if (k[3] || k[2] !== 'each turn') return null;
      const a = k[1].match(/^activated ability of an? (.+)$/);
      const q = a && noun(a[1]);
      return q ? [{ kind: 'abilityLess', q: query({ ...q, ctl: 'you' }), n, min: 0, nth: 1 }] : null;
    }
    if ((k = what.match(/^(.+?) that targets? (.+)$/))) { const a = aimOf(k[2]); if (!a || a === 'never') return null; o.aim = a; what = k[1]; }
    let q;
    let who = 'you';
    if ((k = what.match(/^(?:each )?(boast|exhaust|power-up|unlock|ninjutsu) (?:abilit(?:y|ies)|costs)(?: of ((?:other )?(?:creatures|permanents)) you control)?(?: you (?:activate|pay))?$/))) {
      // Only the one who controls a permanent activates these.
      q = k[2]?.startsWith('other') ? noun(k[2]) : {};
      if (!q) return null;
      if (k[1] === 'ninjutsu') { o.named = 'ninjutsu'; o.zone = 'hand'; } else o.word = k[1];
    } else if ((k = what.match(/^(equip|cycling|ninjutsu|flashback|buyback|dash|echo) (?:abilities you activate|costs you pay|abilities)( of other equipment)?$/)) && /^(?:equip|cycling)$/.test(k[1])) {
      q = {};
      if (k[1] === 'equip') { q.ctl = 'you'; if (k[2]) q.oth = true; o.equip = true; } else { o.named = 'cycling'; o.zone = 'hand'; }
    } else if ((k = what.match(/^activated abilities of (.+?) cards? in your graveyard$/))) { q = noun(`${k[1]} card`, { zone: 'card' }); if (!q) return null; o.zone = 'graveyard'; } else if (/^activated abilities of (?:enchanted|equipped) (?:creature|artifact|permanent)$/.test(what) || /^(?:enchanted|equipped) (?:creature|artifact|permanent)'s activated abilities$/.test(what)) { q = 'attached'; who = 'any'; } else if (what === 'activated abilities') { q = {}; who = 'any'; o.zone = 'any'; } else if (what === 'abilities your opponents activate') { q = {}; who = 'opp'; o.zone = 'any'; } else if ((k = what.match(/^activated abilities of (.+)$/))) { q = noun(k[1]); if (!q) return null; who = 'any'; } else return null;
    return [{ kind: 'abilityLess', q: q === 'attached' ? q : query(q), n, min: 0, ...(who !== 'you' ? { who } : {}), ...(per ? { per } : {}), ...o, ...(cond ? { if: cond } : {}) }];
  }

  /** Costs of special ways to cast or to put a card aside. */
  function ways(s) {
    let m;
    if ((m = s.match(/^(all )?(flashback|dash|morph) costs( you pay| your opponents pay)? cost \{(\d+)\} (less|more)$/)) && !!m[1] !== !!m[3]) {
      const n = Number(m[4]) * (m[5] === 'less' ? 1 : -1);
      const who = m[1] ? 'any' : /you pay/.test(m[3]) ? 'you' : 'opp';
      if (m[2] === 'morph') return who === 'opp' ? null : [{ kind: 'specialLess', how: 'morph', n, who }];
      return [{ kind: 'costLess', q: query({}), n, who, how: m[2] }];
    }
    if ((m = s.match(/^(plotting|foretelling) cards from your hand costs \{(\d+)\} less( and can be done on any player's turn)?$/))) return [{ kind: 'specialLess', how: m[1] === 'plotting' ? 'plot' : 'foretell', n: Number(m[2]), who: 'you', ...(m[3] ? { anyTurn: true } : {}) }];
    if ((m = s.match(/^as an additional cost to cast (white|blue|black|red|green) permanent spells, you may pay 2 life\. those spells cost \{([wubrg])\} less to cast if you paid life this way\. this effect reduces only the amount of \1 mana you pay$/)) && COLORS[m[1]] === up(m[2])) return [{ kind: 'lifePip', q: query({ c: [COLORS[m[1]]], nt: ['instant', 'sorcery'] }), color: COLORS[m[1]] }];
    if ((m = s.match(/^for each \{([wubrg])\} in a cost, you may pay 2 life rather than pay that mana$/))) return [{ kind: 'lifePip', q: query({}), color: up(m[1]), all: true }];
    return null;
  }

  /** Whole lines of static rules about costs and mana. */
  function statics(line) {
    let m;
    const bare = line.trim().replace(/\.$/, '').replace(/^[a-z' ]+ — /, '').replace(/^as long as ~ is in the command zone or on the battlefield, /, '');
    const whole = /spells your opponents cast cost .+ and abilities your opponents activate cost /.test(bare) ? bare.match(/^(during your turn, )?(spells .+? to cast) and (abilities .+)$/) : null;
    if (whole) { const a = costs((whole[1] ?? '') + whole[2]); const b = abilities((whole[1] ?? '') + whole[3]); return a && b ? [...a, ...b] : null; }
    if ((m = bare.match(/^(during your turn, )(.+? have first strike) and (equip abilities .+)$/))) { const a = t.statics(m[1] + m[2]); const b = abilities(m[1] + m[3]); return a && b ? [...a, ...b] : null; }
    const special = ways(bare);
    if (special) return special;
    const out = [];
    for (const s of bare.split(/\. /)) {
      const last = out.at(-1);
      if (last && /^this effect can't reduce the (?:amount of )?mana in (?:that cost|that ability's activation cost) to less than one mana$/.test(s) && last.kind === 'abilityLess') { last.min = 1; continue; }
      if (last && /^this effect reduces only the amount of (?:colored|white|blue|black|red|green) mana you pay$/.test(s) && last.pips) { delete last.spill; continue; }
      const x = costs(s) ?? abilities(s) ?? tapped(s) ?? unspent(s) ?? wild(s);
      if (!x) return null;
      out.push(...x);
      if (!x.length) out.push({ kind: 'nothing' });
    }
    const real = out.filter((x) => x.kind !== 'nothing');
    // Reducing costs of abilities below one mana is only right when the card doesn't forbid it, which it would say.
    return real.length || out.length ? real : null;
  }

  /** "Whenever you tap a land for mana, add one mana of any type that land produced." */
  function tapped(text) {
    const m = text.match(/^whenever (?:(you|a player|an opponent) taps? (.+?) for mana(?: while (.+?))?, (?:that player )?|(.+?) is tapped for mana, its controller )adds? (.+)$/);
    if (!m) return null;
    const who = { you: 'you', 'a player': 'any', 'an opponent': 'opp' }[m[1]] ?? 'any';
    const what = (m[2] ?? m[4]).replace(/^(?:an?|another) /, '');
    let to;
    if (/^enchanted (?:land|forest|permanent)$/.test(what)) to = 'attached'; else { const q = noun(what) ?? noun(`${what}s`); if (!q || q.ctl) return null; to = query(q); }
    const cond = m[3] ? condition(m[3], { static: true }) : undefined;
    if (m[3] && !cond) return null;
    const made = extra(m[5]);
    return made && [{ kind: 'tapMana', to, who, ...made, ...(cond ? { if: cond } : {}) }];
  }
  function extra(text) {
    const s = text.replace(/^an additional one /, 'one ').replace(/^an additional two /, 'two ').replace(/^an additional /, '');
    if (/^one mana of any type (?:that|the) .+ produced$/.test(s)) return { sameType: true };
    const list = mana.sets(s, { static: true, permanent: true });
    if (list?.length !== 1 || list[0].from) return null;
    const { colors, units, count, each: mix, per } = list[0];
    return { ...(units ? { units } : { colors }), ...(count ? { count } : {}), ...(mix ? { each: true } : {}), ...(per ? { per } : {}) };
  }

  function unspent(s) {
    let m;
    if ((m = s.match(/^(you|players) don't lose unspent (?:(white|blue|black|red|green|colorless) )?mana as steps and phases end$/))) return [{ kind: 'keepMana', who: m[1] === 'you' ? 'you' : 'any', ...(m[2] ? { from: [COLORS[m[2]] ?? 'C'] } : {}) }];
    if (/^if you would lose unspent mana, that mana becomes colorless instead$/.test(s)) return [{ kind: 'keepMana', who: 'you', become: 'C' }];
    if ((m = s.match(/^if you would lose unspent mana, that mana becomes (white|blue|black|red|green) instead$/))) return [{ kind: 'keepMana', who: 'you', become: COLORS[m[1]] }];
    return null;
  }

  /** "You may spend mana as though it were mana of any color ...". */
  function wild(text) {
    let s = text;
    let m;
    let cond;
    if ((m = s.match(/^as long as (.+?), (.+)$/))) { cond = condition(m[1], { static: true }); if (!cond) return null; s = m[2]; }
    const o = { kind: 'manaAsAny', who: 'you', ...(cond ? { if: cond } : {}) };
    if ((m = s.match(/^(you|players) may spend (?:(white|blue|black|red|green|colorless) )?mana as though it were mana of any (?:color|type)(?: to (.+))?$/)) || (m = s.match(/^(you)()? can spend mana of any type to (.+)$/)) || (m = s.match(/^(mana)()? of any type can be spent to (.+)$/))) {
      if (m[1] === 'players') o.who = 'any';
      if (m[2]) o.from = [COLORS[m[2]] ?? 'C'];
      if (!m[3]) return [o];
      if (/^activate (?:~'s abilities|abilities of ~|~'s activated abilities)$/.test(m[3])) return [{ ...o, mine: true }];
      if (/^cast ~$|^cast this spell$/.test(m[3])) return null;
      const list = mana.purposes(m[3].replace(/ you cast$/, '').replace(/activate abilities of (.+?) you control/, 'activate abilities of $1'));
      return list && [{ ...o, for: list }];
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // The card's own price
  // -------------------------------------------------------------------------
  /** "This spell costs ... less to cast ...". True when understood. */
  function own(bare, def, base) {
    let m;
    const cast = () => (def.cast ??= {});
    if ((m = bare.match(new RegExp(`^(?:strive — )?this spell costs (${PIPS}) more to cast for each target beyond the first$`)))) { cast().strive = up(m[1]); return true; }
    if (!/this spell (?:also )?costs? |^~ costs? .+ to cast/.test(bare)) return false;
    if ((m = bare.match(/^as an additional cost to cast this spell, you may (exile|sacrifice|tap) any number of (.+?)( from your (?:hand|graveyard))?\. this spell costs \{(\d+)\} less to cast for each (?:card|creature|permanent) (?:exiled|sacrificed|tapped) this way$/)) && !def.cast?.additional) {
      const from = m[3]?.slice(11) ?? 'battlefield';
      if ((m[1] === 'exile') !== !!m[3]) return false;
      const q = noun(m[2].replace(m[1] === 'tap' ? /^untapped / : /^$/, ''), m[3] ? { zone: 'card' } : {});
      if (!q || (m[3] ? q.ctl : q.ctl && q.ctl !== 'you')) return false;
      cast().additional = { take: [{ from, do: m[1], q: query(m[3] ? q : { ...q, ctl: 'you' }), count: 0, off: Number(m[4]), text: `You may ${m[1]} any number of ${m[2]}${m[3] ?? ''}: each takes {${m[4]}} off the cost` }] };
      return true;
    }
    if ((m = bare.match(/^as an additional cost to cast this spell, you may collect evidence (\d+)\. this spell costs \{(\d+)\} less to cast if evidence was collected$/))) {
      if (!t.castLine(`as an additional cost to cast this spell, you may collect evidence ${m[1]}`, def, base)) return false;
      (cast().less ??= []).push({ n: Number(m[2]), if: { k: 'used', name: 'Collect evidence' } });
      return true;
    }
    bare = bare.replace(/^[a-z' ]+ — /, '');
    let s = bare.replace(/^(?:if|as long as) (.+?), (?:this spell|~) costs (.+? (?:less|more) to cast)$/, 'this spell costs $2 if $1').replace(/^during your turn, this spell costs (.+)$/, "this spell costs $1 if it's your turn").replace(/^during turns other than yours, this spell costs (.+)$/, "this spell costs $1 if it's not your turn").replace(/^if (.+?), this spell costs \{x\} less to cast, where x is the difference$/, 'this spell costs {x} less to cast, where x is difference:$1');
    s = s.replace(/^~ costs/, 'this spell costs').replace(/\. it also costs /g, ' and ').replace(/ to cast(| .+?) and (\{[^}]+\} (?:less|more) to cast)/g, ' to cast$1. this spell costs $2');
    const less = [];
    const aims = [];
    for (const one of s.split('. ')) {
      if ((m = one.match(/^this effect can't reduce the amount of mana this spell costs by more than \{(\d+)\}$/)) && less.length === 1 && less[0].per && less[0].n === 1) { less[0].per = { n: 'min', all: [less[0].per, { n: 'const', v: Number(m[1]) }] }; continue; }
      if (!(m = one.match(new RegExp(`^this spell costs (${PIPS}|\\{x\\}) (less|more) to cast(?:,? (if|as long as|during|for each|where x is) (.+))?$`)))) return false;
      const [, cost, dir, how, tail] = m;
      if (!how || (cost === '{x}') !== (how === 'where x is')) return false;
      const n = (cost === '{x}' ? 1 : generic(cost)) * (dir === 'less' ? 1 : -1) || 0;
      const pips = cost === '{x}' ? '' : colored(cost);
      if (pips && dir === 'more') return false;
      const x = { n, ...(pips ? { pips } : {}) };
      let k;
      if (how === 'if' && (k = tail.match(/^(?:it|this spell) targets (.+)$/))) {
        const aim = k[1] === 'an attacking or tapped creature' ? [query({ t: ['creature'], atk: true }), query({ t: ['creature'], tap: true })] : aimOf(k[1]);
        if (!aim || /^(?:never|self|attached)$/.test(aim)) return false;
        aims.push({ ...x, aim });
        continue;
      }
      if (how === 'for each' && tail === 'target') { aims.push({ ...x, aim: 'any', each: true }); continue; }
      const env = { static: true, cost: true };
      if (how === 'for each' || how === 'where x is') {
        const d = tail.match(/^difference:your life total is less than your starting life total$/);
        const per = d ? { n: 'minus', a: 20, b: { n: 'life', who: 'you' } } : how === 'for each' ? each(tail, env) : amount(tail, env);
        if (!per || per.n === 'x' || per.n === 'counters' || per.n === 'named' || /"of":"self"/.test(JSON.stringify(per))) return false;
        less.push({ ...x, per });
        continue;
      }
      const c = how === 'during' ? { 'your turn': { k: 'yourTurn' }, 'your end step': { k: 'and', all: [{ k: 'yourTurn' }, { k: 'step', at: ['end'] }] } }[tail] : condition(tail, env);
      if (!c || /kicked|"k":"(?:self|wasCast|is)"/.test(JSON.stringify(c))) return false;
      // The spell itself may still be in hand as its price is worked out.
      if (c.a?.zone === 'hand' && c.a.q && JSON.parse(c.a.q.slice(2)).t?.some((x) => def.cardTypes.includes(x))) return false;
      less.push({ ...x, if: c });
    }
    if (less.length) (cast().less ??= []).push(...less);
    if (aims.length) (cast().aims ??= []).push(...aims);
    void base;
    return true;
  }

  /** What one "less" or "more" depends on: a part of `less`, or of `aims`. */
  function abilityPrice(body) {
    const less = [];
    const aims = [];
    let bad = false;
    const out = body.split('. ').filter((one) => {
      const m = one.match(new RegExp(`^this ability costs (${PIPS}|x|\\{x\\}) (less|more) to activate(?:,? (if|during|for each|where x is) (.+))?$`));
      if (!m) return true;
      const [, cost, dir, how, tail] = m;
      const isX = /x/.test(cost);
      const pips = isX ? '' : colored(cost);
      const x = { n: (isX ? 1 : generic(cost)) * (dir === 'less' ? 1 : -1) || 0, ...(pips ? { pips } : {}) };
      if (!how || isX !== (how === 'where x is') || (pips && dir === 'more')) { bad = true; return false; }
      let k;
      const env = { static: true, cost: true, permanent: true };
      if (how === 'if' && (k = tail.match(/^it targets (.+)$/))) { const two = k[1].match(/^two (.+)$/); const aim = two ? query(noun(two[1]) ?? { bad: true }) : aimOf(k[1]); if (!aim || aim === 'never' || /bad/.test(aim)) bad = true; else aims.push({ ...x, aim, ...(two ? { two: true } : {}) }); } else if ((k = tail.match(/^the power of the creature it targets$/)) && isX) aims.push({ ...x, aim: 'any', per: { n: 'power', of: 'chosen0' } });
      else if ((k = tail.match(/^\+1\/\+1 counter on the creature it targets$/)) && how === 'for each') aims.push({ ...x, aim: 'any', per: { n: 'counters', of: 'chosen0' } });
      else if (/^color of the creature it targets$/.test(tail) && how === 'for each') aims.push({ ...x, aim: 'any', colors: true });
      else if (how === 'for each' || isX) { const per = how === 'for each' ? each(tail, env) : amount(tail, env); if (!per || per.n === 'x') bad = true; else less.push({ ...x, per }); } else { const c = how === 'during' ? (tail === 'your turn' ? { k: 'yourTurn' } : null) : condition(tail, env); if (!c || /kicked/.test(JSON.stringify(c))) bad = true; else less.push({ ...x, if: c }); }
      return false;
    });
    if (bad || (!less.length && !aims.length)) return null;
    return { body: out.join('. '), flags: { ...(less.length ? { less } : {}), ...(aims.length ? { aims } : {}) } };
  }

  /** "Spells you cast this turn cost {1} less", "the next instant spell you cast this turn costs {2} less". */
  function clause(text, env) {
    const s = text.trim();
    let m;
    const lasting = (st, until, extra = {}) => {
      if (!st) return null;
      const all = [];
      for (const x of st) {
        if (x.per) { if (JSON.stringify(x.per).includes('"self"') && !env.permanent) return null; if (all.length) return null; }
        all.push(x);
      }
      return [{ kind: 'emblem', text: t.pretty(s, { cardName: env.cardName ?? 'This' }), until, static: all, ...extra }];
    };
    // The amount is read as this resolves.
    const freeze = (e) => { const st = e?.[0].static[0]; if (!st?.per) return e; const { per, ...x } = st; e[0].static[0] = x; e[0].scale = per; return e; };
    if ((m = s.match(/^the next (.+?) (you cast|target opponent casts)( this turn)? costs (\{[^}]+\}) (less|more) to cast(.*)$/))) {
      const cs = costs(`${m[1].replace(/ spell/, ' spells').replace(/^spell$/, 'spells')} you cast cost ${m[4]} ${m[5]} to cast${m[6].replace(/ as this ability resolves$/, '')}`);
      if (!cs || cs.length !== 1 || cs[0].aim || cs[0].nth) return null;
      let who;
      if (m[2] !== 'you cast') { who = t.player('target opponent', env); if (!who) return null; }
      const e = lasting([{ ...cs[0], next: true }], m[3] ? 'endOfTurn' : undefined, who ? { player: who } : {});
      if (e && !m[3]) delete e[0].until;
      return freeze(e);
    }
    if ((m = s.match(/^(.+? you cast(?: from exile| from your graveyard)?) this turn(| that are [a-z/ ]+) costs? (\{[^}]+\}) (less|more) to cast(.*)$/)) || (m = s.match(/^((?:.+ )?spells you cast) until end of turn()? cost (\{[^}]+\}) (less|more) to cast(.*)$/))) return freeze(lasting(costs(`${m[1]}${m[2] ?? ''} cost ${m[3]} ${m[4]} to cast${m[5]}`), 'endOfTurn'));
    if ((m = s.match(/^(?:until your next turn, (.+)|(.+) until your next turn)$/)) && /spells your opponents cast .*cost /.test(m[1] ?? m[2])) return lasting(costs(m[1] ?? m[2]), 'yourNextTurn');
    if ((m = s.match(/^until end of turn, (whenever .+ for mana, .+)$/))) return lasting(tapped(m[1]), 'endOfTurn');
    if ((m = s.match(/^until end of turn, (you may spend .+)$/))) return lasting(wild(m[1]), 'endOfTurn');
    if ((m = s.match(/^(you may spend .+?)(?: this turn)$/)) || (m = s.match(/^this turn, (you may spend .+)$/))) return lasting(wild(m[1]), 'endOfTurn');
    if ((m = s.match(/^(?:until end of turn, )?you don't lose unspent (.*?)mana as steps and phases end$/)) && s.startsWith('until')) return lasting(unspent(s.replace(/^until end of turn, /, '')), 'endOfTurn');
    return null;
  }

  return { costs, abilities, statics, own, abilityPrice, clause, tapped, aimOf, spellsOf };
}
