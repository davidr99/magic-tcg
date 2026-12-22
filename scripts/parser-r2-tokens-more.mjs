// Sentences about tokens and copies that need to be read together, or that the older parsers read one word too short:
// "for each of them, ...", "when you do, ...", "create two of those tokens instead", "when that creature dies this turn, ...",
// parley, tempting offers, chains of copies. Asked first, but only on the second try at a card (see `twice` in card-parser.mjs).

const PAIR = { power: 'power', toughness: 'toughness' };

import { makeR2Rest } from './parser-r2-tokens-rest.mjs';

export function makeR2More(h, lib) {
  const { num, query, singular } = h;
  const N = h.N.replace(/^\((?!\?)/, '(?:');
  const { copies, words, describe, list: tokenList } = lib;
  const has = (x, re) => re.test(JSON.stringify(x));
  const cap = (t, env) => h.sentence(t, env).replace(/\?$/, '');
  const MADE = ['createTokens', 'namedToken', 'copyToken'];
  const makes = (effs) => effs.some((e) => MADE.includes(e.kind));

  /** Try something; the environment is as before when it fails. */
  function attempt(env, go) {
    const before = h.snapshot(env);
    const r = go();
    if (r) return r;
    h.restore(env, before);
    return null;
  }
  const flat = (list) => list.flatMap((e) => (e.kind === 'cond' || e.kind === 'may' || e.kind === 'perObject' ? [e, ...flat(e.effects)] : [e]));

  // --- "for each ..., ..." --------------------------------------------------
  /** What "for each" is about. */
  function spec(text, env) {
    const s = text.trim();
    let m;
    if (/^(?:of )?(?:them|those (?:creatures|permanents|tokens|artifacts|lands|cards|planeswalkers|enchantments))$/.test(s)) {
      if (env.it === 'mem') return { of: 'mem', card: env.itKind === 'card' };
      return env.targets.length && env.targets.every((t) => t.startsWith('q:')) ? { of: 'targets', card: env.itKind === 'card' } : null;
    }
    if (/ this way$/.test(s)) {
      const w = words.thisWay(s, env);
      if (w) return { of: w.of, ...(Object.keys(w.q).length ? { q: query(w.q) } : {}), card: /cards? /.test(`${s} `) && w.of !== 'gone' };
      const looked = env.prior?.findLast((e) => e.kind === 'gather');
      if ((m = s.match(/^(.*?cards?) revealed this way$/)) && looked?.reveal && looked.from[0] === 'top') { const q = /^cards?$/.test(m[1]) ? {} : h.noun(m[1], { zone: 'card' }); return q && { of: 'pool', ...(Object.keys(q).length ? { q: query(q) } : {}), card: true }; }
      return null;
    }
    if ((m = s.match(/^(.+?) (target player|target opponent|that player|defending player) controls$/))) {
      const q = h.noun(m[1]);
      const whose = q && !q.ctl && h.player(m[2], env);
      return whose ? { of: query(q), whose } : null;
    }
    if (/ this turn$/.test(s) && / that entered this turn$/.test(s)) { const q = h.noun(s); return q ? { of: query(q) } : null; }
    if (/ this turn$|^other |^another | card| spell/.test(s) && !/^other (?!opponent|player)[^.]*you control$/.test(s)) return null;
    const q = h.noun(s);
    return q ? { of: query(q) } : null;
  }

  const ABOUT = /\b(?:it|its|that (?:creature|permanent|artifact|token|card|land|enchantment|planeswalker|aura|equipment|[a-z]+)|that [a-z]+'s|the token)\b/;
  function forEach(list, out, env) {
    let m = list[0].match(/^for each (.+)$/);
    if (!m) return 0;
    const parts = m[1];
    for (let at = parts.indexOf(', '); at > 0; at = parts.indexOf(', ', at + 1)) {
      const what = parts.slice(0, at), body = parts.slice(at + 2);
      const opp = opponents(what, body, out, env);
      if (opp) return 1;
      const done = attempt(env, () => {
        const sp = spec(what, env);
        if (!sp) return null;
        // Nothing in the effect is about the object: it is only a number.
        const head = what.replace(/ (?:you|target|that|defending|an opponent|your opponents) .*$/, '').split(' ').at(-1);
        const inner = { ...env, targets: [...env.targets], it: 'subject', itKind: sp.card ? 'card' : 'perm', evIt: 'subject', on: 'each', trigger: true, eventPlayer: undefined, who: undefined, eventAmount: false, made: undefined, many: false, subjectGone: ['gone', 'paid'].includes(sp.of), prior: [] };
        const effs = h.effects(singular.has(head) || head === 'copy' ? body.replaceAll(`that ${head}`, 'that creature') : body, inner);
        if (!effs || inner.targets.length !== env.targets.length || inner.upTo !== env.upTo) return null;
        if (!ABOUT.test(body) && has(effs, /"subject"/)) return null;
        if (has(effs, /"kind":"(?:may|unless|edict|perObject|gather|dig)"/) && has(effs, /"mem"/)) return null;
        const collect = makes(effs) && effs.every((e) => !e.forPlayer);
        for (const e of effs) if (MADE.includes(e.kind)) e.note = e.kind === 'copyToken' ? undefined : true;
        const e = { kind: 'perObject', of: sp.of, ...(sp.q ? { q: sp.q } : {}), ...(sp.whose ? { whose: sp.whose } : {}), effects: effs.map((x) => JSON.parse(JSON.stringify(x))), ...(collect ? { collect: true } : {}) };
        if (collect) { env.it = 'mem'; env.itKind = 'perm'; env.many = false; env.made = undefined; }
        return e;
      });
      if (done) { out.push(done); return 1; }
    }
    return 0;
  }

  /** "For each opponent (who ...), ...": there is one opponent. */
  function opponents(what, body, out, env) {
    const m = what.match(/^(?:of your )?(opponent|other player|player)s?(?: (.+))?$/);
    if (!m) return false;
    return !!attempt(env, () => {
      if (/^(?:does|doesn't|do|don't|chose|chooses)\b/.test(m[2] ?? '')) return null;
      const every = m[1] === 'player';
      if (every && m[2]) return null;
      const c = m[2] ? words.opponentWho(m[2], env) : null;
      if (m[2] && !c) return null;
      const saved = { who: env.who, eventPlayer: env.eventPlayer, trigger: env.trigger };
      Object.assign(env, { who: every ? 'each' : 'opponent', eventPlayer: every ? 'each' : 'opponent', trigger: true });
      const effs = h.effects(body.replace(/\bto your left\b/g, ''), env);
      Object.assign(env, saved);
      if (!effs || (every && has(effs, /"targets"|chosen/))) return null;
      out.push(...(c ? [{ kind: 'cond', if: c, effects: effs }] : every ? [{ kind: 'eachDoes', player: 'eachPlayer', effects: effs }] : effs));
      return true;
    });
  }

  // --- "when you do" --------------------------------------------------------
  const SURE = [...MADE, 'roleToken', 'draw', 'mill', 'addCounters', 'exile', 'destroy', 'edict'];
  function whenYouDo(list, out, env) {
    const m = list[0].match(/^when you do, (.+)$/);
    const prev = out.at(-1);
    if (!m || !prev || !SURE.includes(prev.kind) || prev.kind === 'edict') return 0;
    const text = [m[1], ...list.slice(1)].join('. ');
    return attempt(env, () => {
      const inner = { ...env, targets: [], trigger: true, upTo: undefined, eventAmount: false, made: undefined };
      if (!/^(?:self|subject|mem)$/.test(env.it ?? '')) { inner.it = undefined; inner.itKind = undefined; }
      if (/chosen|\d$/.test(env.who ?? '')) inner.who = undefined;
      // "That creature" is what a Role was just put on: kept as the subject.
      let effs;
      if (prev.kind === 'roleToken' && /^that creature\b/.test(m[1])) {
        if (!/^chosen/.test(prev.target)) return null;
        Object.assign(inner, { it: 'subject', itKind: 'perm', evIt: 'subject' });
        effs = h.effects(text, inner);
        return effs && [{ kind: 'perObject', of: prev.target, effects: [reflexOf(text, inner, effs, env)] }];
      }
      effs = h.effects(text, inner);
      if (!effs || has(effs, /"n":"x"/)) return null;
      return [reflexOf(text, inner, effs, env)];
    })?.forEach((e) => out.push(e)) === undefined && out.at(-1) !== prev ? list.length : 0;
  }
  const reflexOf = (text, inner, effs, env) => ({ kind: 'reflex', text: cap(text, env), ...(inner.targets.length ? { targets: inner.targets } : {}), ...(inner.upTo ? { upTo: true } : {}), effects: effs });

  // --- "... of those tokens instead" ---------------------------------------
  function instead(list, out, env) {
    let m, c, n;
    const s = list[0].replace(/^then /, '');
    if ((m = s.match(new RegExp(`^if (.+?), (?:instead )?create (${N}|x|that many) of (?:those tokens|them)( instead)?(?:, where x is (.+))?$`)))) { c = m[1]; n = m[2]; } else if ((m = s.match(new RegExp(`^create (${N}) of (?:those tokens|them) instead if (.+)$`)))) { c = m[2]; n = m[1]; m = []; } else return 0;
    if (!m.length ? false : !/\binstead\b/.test(s)) return 0;
    const e = out.at(-1);
    if (!e || !MADE.includes(e.kind) || e.per || e.forPlayer) return 0;
    return attempt(env, () => {
      const cond = h.condition(c, env);
      if (!cond) return null;
      let per;
      if (n === 'x') { per = m[4] ? h.amount(m[4], env) : env.hasX ? { n: 'x' } : null; if (!per) return null; } else if (n === 'that many') return null;
      out[out.length - 1] = { kind: 'cond', if: cond, effects: [{ ...e, count: per ? 1 : num(n), ...(per ? { per } : {}) }], otherwise: [e] };
      return true;
    }) ? 1 : 0;
  }
  /** "Create a 2/2 ... token and another one if ...", "If ..., create another one", "... create an additional ... token" stay unread. */

  // --- a token whose size or ability is in the next sentence ----------------
  function late(list, out, env) {
    const s = list[0];
    let m;
    // "Create a black Spirit creature token. Its power is equal to X and its toughness is equal to Y."
    const attacking = / that's attacking$/.test(s);
    if ((m = s.replace(/ that's attacking$/, '').match(/^create (an?) (.+? creature token(?: named [a-z ]+?)?)(?: with (.+))?$/)) && !/ \d+\/\d+ | x\/x /.test(` ${m[2]} `) && list[1]) {
      const k = list[1].match(/^its (power|toughness) is equal to (.+?) and its (power|toughness) is equal to (.+)$/) ?? list[1].match(/^its (power) and (toughness) are each equal to (.+)$/);
      if (k) return attempt(env, () => {
        const each = !k[4];
        const a = h.amount(each ? k[3] : k[2], env), b = each ? a : h.amount(k[4], env);
        if (!a || !b || (!each && k[1] === k[3])) return null;
        const t = describe(`1/1 ${m[2]}${m[3] ? ` with ${m[3]}` : ''}`, env);
        if (t?.kind !== 'createTokens') return null;
        const sizes = each ? { power: a, toughness: b } : { [PAIR[k[1]]]: a, [PAIR[k[3]]]: b };
        out.push({ ...t, count: 1, power: 0, toughness: 0, sizes, note: true, ...(attacking ? { attacking: true } : {}) });
        env.it = 'mem'; env.itKind = 'perm';
        return true;
      }) ? 2 : 0;
    }
    // "Create a 1/1 ... token. It has «...»."
    if ((m = s.match(/^(create an? .+? token)$/)) && (/^(?:it|that token|the token) has (?:.+ and )?«\d+»$/.test(list[1] ?? ''))) {
      return attempt(env, () => {
        const e = h.effects(`${m[1]} with ${list[1].replace(/^.*? has /, '')}`, env);
        if (e?.length !== 1 || e[0].kind !== 'createTokens') return null;
        out.push(...e);
        return true;
      }) ? 2 : 0;
    }
    // "... The token enters with X +1/+1 counters on it."
    if ((m = s.match(/^(?:it|the token|that token|the tokens|they each|those tokens) enters? with (.+? \+1\/\+1 counters? on (?:it|them))(, where x is .+)?$/)) && MADE.includes(out.at(-1)?.kind)) {
      return attempt(env, () => {
        const r = h.effects(`put ${m[1]}${m[2] ?? ''}`, Object.assign(env, { it: 'mem', itKind: 'perm' }));
        if (!r || r.length !== 1 || r[0].kind !== 'addCounters' || r[0].target !== 'mem') return null;
        out.at(-1).note = true;
        out.push(...r);
        return true;
      }) ? 1 : 0;
    }
    return 0;
  }

  // --- triggers about one object, later -------------------------------------
  function later(list, out, env) {
    let m;
    const s = list[0];
    const THAT = '(?:that creature|that token|the token|that permanent|it|those tokens)';
    if ((m = s.match(new RegExp(`^(?:when|if) (${THAT}) (dies this turn|leaves the battlefield|dies)(?: this turn)?, (.+)$`)))) {
      if (/^if /.test(s)) return 0;
      const of = h.obj(m[1], env, { group: false });
      if (!/^(?:chosen\d|mem|subject)$/.test(of ?? '')) return 0;
      const text = [m[3], ...list.slice(1)].join('. ');
      return attempt(env, () => {
        const inner = { ...env, targets: [], trigger: true, upTo: undefined, it: 'subject', itKind: 'perm', evIt: 'subject', on: 'dies', subjectGone: true, eventPlayer: undefined, who: undefined, eventAmount: false, made: undefined, prior: [], hasX: false };
        const effs = h.effects(text, inner);
        if (!effs || has(effs, /"n":"x"|"mem"/) || !remember(of, out)) return null;
        out.push({ kind: 'whenLater', of, ev: /^dies/.test(m[2]) ? 'dies' : 'leaves', ...(/this turn/.test(s.slice(0, s.indexOf(','))) ? { thisTurn: true } : {}), text: cap(text, env), ...(inner.targets.length ? { targets: inner.targets } : {}), ...(inner.upTo ? { upTo: true } : {}), effects: effs });
        return true;
      }) ? list.length : 0;
    }
    if ((m = s.match(/^(exile|sacrifice) (?:that token|the token|it|those tokens|them|the tokens) when (?:~|this (?:creature|artifact|enchantment)) leaves the battlefield$/)) && env.permanent && !env.selfGone && maker(out)) {
      maker(out).note = true;
      out.push({ kind: 'whenLater', of: 'self', ev: 'leaves', text: cap(`${m[1]} that token`, env), effects: [{ kind: m[1], target: 'mem' }] });
      return 1;
    }
    if (/^sacrifice ~ when (?:that token|the token|it) leaves the battlefield$/.test(s) && env.permanent && !env.selfGone && out.some((e) => MADE.includes(e.kind))) {
      out.findLast((e) => MADE.includes(e.kind)).note = true;
      out.push({ kind: 'whenLater', of: 'mem', ev: 'leaves', text: cap('sacrifice ~', env), effects: [{ kind: 'sacrifice', target: 'self' }] });
      return 1;
    }
    if (/^return ~ to the battlefield under its owner's control when (?:that token|the token|it) dies$/.test(s) && maker(out)) {
      maker(out).note = true;
      out.push({ kind: 'whenLater', of: 'mem', ev: 'dies', text: cap(s.replace(/ when .*$/, ''), env), effects: [{ kind: 'place', what: 'self', from: 'exile', to: 'battlefield' }] });
      return 1;
    }
    return 0;
  }
  const maker = (out) => { const e = out.at(-1); return e && MADE.includes(e.kind) && !e.forPlayer ? e : null; };
  const remember = (of, out) => { if (of !== 'mem') return true; const e = out.findLast((x) => MADE.includes(x.kind)); if (!e) return false; e.note = true; return true; };

  // --- parley ----------------------------------------------------------------
  function parley(list, out, env) {
    if (!/^each player reveals the top card of their library$/.test(list[0])) return 0;
    out.push({ kind: 'gather', from: ['top'], count: 1, player: 'eachPlayer', reveal: true });
    env.it = undefined; env.itKind = undefined;
    env.parley = true;
    return 1;
  }

  // --- tempting offers --------------------------------------------------------
  /** "EFFECT. Each opponent may EFFECT. For each opponent who does, EFFECT." */
  function tempting(list, out, env) {
    let m = list[0].match(/^(?:then )?each opponent may (.+)$/);
    const k = m && list[1]?.match(/^for each opponent who does, (.+)$/);
    if (!k) return 0;
    return attempt(env, () => {
      const inner = { ...env, targets: [...env.targets], who: 'opponent', eventPlayer: 'opponent', trigger: true, prior: [] };
      const theirs = [];
      const parts = m[1].split(/ and (?=(?:create|draw|you )\b)/);
      for (const p of parts) {
        const v = p.match(/^(create|draw|gain|lose|discard|mill)s? (.+)$/);
        const e = v && h.clause(`that player ${v[1]}s ${v[2]}`, inner);
        if (!e || !e.every((x) => (x.forPlayer ?? x.player) === 'opponent')) return null;
        theirs.push(...e);
      }
      if (inner.targets.length !== env.targets.length) return null;
      const keep = { it: env.it, itKind: env.itKind };
      const mine = h.effects(k[1], env);
      if (!mine) return null;
      Object.assign(env, keep);
      out.push({ kind: 'may', who: 'opponent', prompt: h.sentence(m[1], env), effects: [...theirs, ...mine] });
      return true;
    }) ? 2 : 0;
  }

  // --- chains -----------------------------------------------------------------
  /** "Then that player may pay {R}{R}. If the player does, they may copy this spell and may choose a new target for that copy." */
  function chain(list, out, env) {
    if (env.permanent || env.trigger) return 0;
    let m = list[0].match(/^(?:then )?(that player|that creature's controller|that permanent's controller|its controller|that land's controller) may (pay \{.+\}|sacrifice an? .+?|discard an? .+?)(?: of their choice)?$/);
    const copy = /^(?:they|that player) may copy this spell and may choose (?:a new target|new targets) for (?:that|the) copy$/;
    if (m) {
      const k = list[1]?.match(/^if (?:the|that) player does, (.+)$/);
      if (!k || !copy.test(k[1])) return 0;
      return attempt(env, () => {
        const who = h.player(m[1], env) ?? controllerOf(env, m[1]);
        const pay = h.payment(m[2], env);
        if (!who || !pay || pay.sacSelf) return null;
        out.push({ kind: 'unless', who, pay, prompt: h.sentence(`${m[2]} to copy ~`, env), effects: [], then: [{ kind: 'copySpell', target: 'this', who, retarget: true }] });
        return true;
      }) ? 2 : 0;
    }
    if ((m = list[0].match(/^(?:then )?(that player|that creature's controller|that permanent's controller|its controller|that land's controller) may copy this spell and may choose (?:a new target|new targets) for (?:that|the) copy$/))) {
      return attempt(env, () => {
        const who = h.player(m[1], env) ?? controllerOf(env, m[1]);
        if (!who) return null;
        out.push({ kind: 'may', who, prompt: h.sentence('copy ~', env), effects: [{ kind: 'copySpell', target: 'this', who, retarget: true }] });
        return true;
      }) ? 1 : 0;
    }
    return 0;
  }
  const controllerOf = (env, w) => (/controller/.test(w) && /^chosen[01]$/.test(env.it ?? '') ? `controllerOf${env.it.slice(6)}` : null);

  // --- exile it, then ----------------------------------------------------------
  /** "(You may) exile it. If you do, ...", said of something that just died. */
  function exileFirst(list, out, env) {
    const m = list[0].match(/^(you may )?(?:(pay .+?) and )?exile (it|that card|that creature|~)$/);
    const k = m && list[1]?.match(/^if you do, (.+)$/);
    if (!k || !env.trigger || !env.subjectGone && !(env.selfGone && m[3] === '~')) return 0;
    if (env.it !== 'subject' && m[3] !== '~') return 0;
    const text = [k[1], ...list.slice(2)].join('. ');
    return attempt(env, () => {
      const pay = m[2] ? h.payment(m[2], env) : null;
      if (m[2] && (!pay || !m[1])) return null;
      env.itKind = 'card';
      const inner = h.effects(text.replace(/\bthat creature\b(?='s|,| |$)/g, 'that card'), env);
      if (!inner) return null;
      const step = [{ kind: 'place', what: m[3] === '~' ? 'self' : 'subject', from: 'graveyard', to: 'exile' }, { kind: 'cond', if: { k: 'objs', of: 'mem' }, effects: inner }];
      out.push(...(pay ? [{ kind: 'unless', who: 'you', pay, prompt: h.sentence(`${m[2]} and exile it`, env), effects: [], then: step }] : m[1] ? [{ kind: 'may', prompt: h.sentence('exile that card', env), effects: step }] : step));
      return true;
    }) ? list.length : 0;
  }

  // --- small sentences ----------------------------------------------------------
  /** "Create two tokens attacking that player": there is one player to attack. */
  const plainer = (s) => s.replace(/\b(attacking) (?:that player|that opponent|that player or planeswalker)( or a planeswalker they control)?\b/g, '$1')
    .replace(/^for each opponent, (?:you )?create (a token that's a copy of up to one target creature) that player controls$/, 'create $1 an opponent controls')
    .replace(/^for each card you've discarded this turn, create a token that's a copy of ~, except (.+)$/, "create a token that's a copy of ~ for each card you've discarded this turn, except $1")
    .replace(/^you may have its controller create (.+)$/, 'you may have its controller creates $1')
    .replace(/^investigate once for each (.+)$/, 'for each $1, investigate')
    .replace(/^(if x is \d+ or more, )also /, '$1')
    .replace(/^it also (gains .+ until end of turn)$/, 'it $1')
    .replace(/^(if .+, )it also (gains .+ until end of turn)$/, '$1it $2');

  /** "(Then) if CONDITION, EFFECT", with commas anywhere and targets of its own. */
  function thenIf(list, out, env) {
    const m = list[0].match(/^if (.+)$/);
    if (!m || /\binstead\b|^(?:you|they|that player|the player) (?:do|does|don't|doesn't|can't)\b/.test(m[1])) return 0;
    for (let at = m[1].indexOf(', '); at > 0; at = m[1].indexOf(', ', at + 1)) {
      const got = attempt(env, () => {
        const c = h.condition(m[1].slice(0, at), env);
        if (!c) return null;
        const body = m[1].slice(at + 2);
        // The size of the token may come in a sentence of its own.
        const n = /^create an? [a-z ]+ creature token$/.test(body) && /^its power /.test(list[1] ?? '') ? 2 : 1;
        const effs = h.effects([body, ...list.slice(1, n)].join('. '), env);
        if (!effs) return null;
        out.push({ kind: 'cond', if: c, effects: effs });
        return n;
      });
      if (got) return got;
    }
    return 0;
  }

  /** "EFFECT instead if CONDITION", "If CONDITION, instead EFFECT": in place of the sentence before. */
  function swap(list, out, env) {
    const s = list[0];
    const prev = out.at(-1);
    if (!prev || !/\binstead\b/.test(s)) return 0;
    const m = s.match(/^(.+?) instead if (.+)$/);
    const k = m ? [m[2], m[1]] : (() => { const x = s.match(/^if (.+?), (?:instead (.+)|(.+) instead)$/); return x && [x[1], x[2] ?? x[3]]; })();
    if (!k || / of (?:those|them)\b|\btarget\b/.test(k[1])) return 0;
    return attempt(env, () => {
      const c = h.condition(k[0], env);
      if (!c) return null;
      const slots = env.targets.length;
      const it = { it: env.it, itKind: env.itKind };
      const effs = h.effects(k[1], env);
      Object.assign(env, it);
      if (effs?.length !== 1 || effs[0].kind !== prev.kind || env.targets.length !== slots) return null;
      if (prev.forPlayer !== effs[0].forPlayer || prev.player !== effs[0].player) return null;
      out[out.length - 1] = { kind: 'cond', if: c, effects: effs, otherwise: [prev] };
      return 1;
    }) ?? 0;
  }

  /** "Create a Food token or a Treasure token", "create your choice of an A token, a B token, or a C token". */
  function either(list, out, env) {
    const m = list[0].match(/^(?:you )?create (?:your choice of )?(an? .+? tokens?(?:, an? .+? tokens?)*,? or an? .+? tokens?)$/);
    if (!m) return 0;
    const parts = m[1].split(/,? or (?=an? )|, (?=an? )/);
    return attempt(env, () => {
      const options = parts.map((p) => { const e = tokenList(p, env); return e?.length === 1 ? { text: cap(`create ${p}`, env), effects: e } : null; });
      if (options.some((x) => !x)) return null;
      out.push({ kind: 'choose', prompt: 'Create which token?', options });
      env.it = undefined; env.itKind = undefined;
      return 1;
    }) ?? 0;
  }

  /** "Do this only once each turn": the turn it is done, not the turn it is offered. */
  function onlyOnce(list, out) {
    if (list[0] !== 'do this only once each turn' || list.length > 1 || out.length !== 1) return 0;
    const e = out[0];
    const key = `do:${(e.prompt ?? JSON.stringify(e)).slice(0, 40)}`;
    const mark = { kind: 'markOnce', key };
    if (e.kind === 'unless' && !e.effects.length && e.then) e.then = [mark, ...e.then];
    else if (e.kind === 'may' && !e.who) e.effects = [mark, ...e.effects];
    else return 0;
    out[0] = { kind: 'cond', if: { k: 'not', c: { k: 'onceDone', key } }, effects: [e] };
    return 1;
  }

  /** "Sacrifice a creature. If you do, ...", "Exile up to one target card .... If you do, ...", with no choice whether to. */
  function thenDone(list, out, env) {
    const k = list[1]?.match(/^if you do, (.+)$/);
    if (!k) return 0;
    const text = [k[1], ...list.slice(2)].join('. ');
    let s = list[0], may = false, m;
    if ((m = s.match(/^you may (.+)$/))) { may = true; s = m[1]; }
    if ((m = s.match(/^sacrifice (an?|another|two|three) (.+)$/)) && !may) {
      const q = h.noun((m[1] === 'another' ? 'other ' : '') + m[2]);
      if (!q || q.ctl || (q.oth && !env.permanent)) return 0;
      const n = m[1] === 'another' ? 1 : num(m[1]);
      return attempt(env, () => {
        env.paidOne = n === 1 ? 'sac' : undefined; env.paidSac = true;
        env.it = undefined; env.itKind = undefined;
        const effs = h.effects(text, env);
        if (!effs) return null;
        out.push({ kind: 'cond', if: { k: 'count', q: query({ ...q, ctl: 'you' }), min: n }, effects: [{ kind: 'edict', player: 'you', q: query(q), count: n }, ...effs] });
        return list.length;
      }) ?? 0;
    }
    const zone = /^exile (?:up to one )?(?:other )?target .*?\bcards? (?:with [a-z0-9 ]+ )?(?:from|in) /.test(s) ? 'exiledCards' : /^return (?:~|it|that creature|target .+) to (?:its|their) owner's hand$|^(?:exile|destroy) (?:up to one )?(?:another |other )?target [^.]+$/.test(s) ? 'gone' : null;
    if (!zone) return 0;
    return attempt(env, () => {
      const first = h.effects(s, env);
      if (first?.length !== 1 || !['fromGraveyard', 'place', 'returnToHand', 'exile', 'destroy'].includes(first[0].kind)) return null;
      const slots = env.targets.length;
      const effs = h.effects(text, env);
      if (!effs || env.targets.length !== slots) return null;
      const all = [...first, { kind: 'cond', if: { k: 'objs', of: zone }, effects: effs }];
      out.push(...(may ? [{ kind: 'may', prompt: h.sentence(s, env), effects: all }] : all));
      return list.length;
    }) ?? 0;
  }

  /** "Create Ragavan, a legendary ... token. Ragavan enters tapped and attacking." */
  function byName(list, out, env) {
    const m = list[0].match(/\bcreates? ([a-zà-ü',. -]+?), (?:an? )?legendary /);
    if (!m || list.length < 2) return 0;
    const re = new RegExp(`(?<![a-z])${m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'g');
    if (!list.slice(1).some((l) => re.test(l))) return 0;
    return attempt(env, () => { const e = h.effects([list[0], ...list.slice(1).map((l) => l.replace(re, 'that token'))].join('. '), env); if (!e) return null; out.push(...e); return list.length; }) ?? 0;
  }

  /** "The exiled card's owner creates an X/X ... token, where X is the mana value of the exiled card." */
  function exiledOwner(list, out, env) {
    const m = list[0].match(/^(?:the exiled card's owner|its owner) creates (an x\/x .+? tokens?.*?), where x is the (mana value|power|toughness) of the exiled card$/);
    if (!m || !env.permanent || env.targets.length) return 0;
    const t = describe(m[1].replace(/^an? /, ''), { ...env, hasX: true });
    if (t?.kind !== 'createTokens') return 0;
    const per = { n: 'objs', of: 'subject', sum: m[2] === 'mana value' ? 'mv' : m[2] };
    out.push({ kind: 'perObject', of: 'linked', effects: [{ ...t, count: 1, perPower: per, forPlayer: 'ownerOfSubject' }] });
    return 1;
  }

  // --- payments -----------------------------------------------------------------
  /** "Pay {1} and sacrifice an artifact", "blight 2". */
  function payment(s, env) {
    let m;
    if ((m = s.match(/^blights? (\d+)$/))) return { blight: Number(m[1]) };
    if ((m = s.match(/^((?:pays? )(?:(?:\{[^}]+\})+|\d+ life)) and (.+)$/))) {
      const a = h.payment(m[1], env), b = a && h.payment(m[2], env);
      return a && b && !b.with && !(b.mana && a.mana) ? { ...b, with: a } : null;
    }
    return null;
  }

  // --- whole lines -----------------------------------------------------------------
  function line(bare, def, base) {
    const s = bare.trim().replace(/\.$/, '');
    let m;
    if (rest.line(bare, def, base)) return true;
    if ((m = s.match(/^~ can't block or be blocked by (.+)$/)) && !def.cantBlockQ && !def.blockLimit) {
      const q = h.noun(m[1]);
      if (!q || q.ctl) return false;
      def.cantBlockQ = query(q); def.blockLimit = { q: query(q) };
      return true;
    }
    return false;
  }
  /** Names of abilities that mean something; any other label in front of an ability is only a name. */
  const LABELS = /^(?:boast|forecast|exhaust|max speed|solved|to solve|visit|prize|renew|cohort|grandeur|casualty|encore|threshold|corrupted|hellbent|kicker|ward|choose .*|.*choose one|companion|escape|flashback|cycling|parley|join forces|will of the council|council's dilemma|tempting offer|.*\{.*|.*:.*|.*\d.*|level.*|station.*|i+|iv|v)$/;
  const unlabel = (l) => rest.reword(plain(l));
  function plain(l) {
    const m = l.match(/^([^—.•:«"]{3,45}) — ((?:when|whenever|at the|\{|parley — |each player reveals|tempting offer — |exile target|[+-]?\d|you may have ~ enter|(?:sacrifice|discard|pay|remove|exile|tap) [^.]*: ).+)$/s);
    return m && !LABELS.test(m[1]) ? m[2] : l.replace(/^(?:parley|join forces|tempting offer|vivid|chroma|visit|imprint|will of the council|kinship|addendum|strive|inspired|bloodrush|sweep|radiance|domain|infusion|hero's reward) — /, (x) => (/^visit/.test(x) ? x : ''));
  }
  /** Short names a card calls itself by: "When Elanor enters" on Elanor Gardner. */
  function nicknames(name, raw) {
    if (!lib.isWide()) return [];
    const own = name.split(/[ ,]+/).map((x) => x.toLowerCase());
    const out = [];
    const ruler = name.match(/^(.+) [IVXL]+$/)?.[1];
    if (ruler) out.push(ruler);
    for (const m of raw.matchAll(/\bWhen(?:ever)? ([A-Z][\p{L}'’-]*(?: (?:[A-Z][\p{L}'’-]*|of|the))*?)(?:,| and| or)? (?:enters|attacks|dies|becomes|deals|blocks|leaves|is put)\b/gu)) {
      const w = m[1].replace(/’/g, "'");
      const first = w.toLowerCase().split(' ');
      if (first.every((x) => own.includes(x)) && !singular.has(w.toLowerCase()) && !/^(?:a|an|the|this|equipped|enchanted|you|creature|land)$/.test(first[0]) && w !== name) out.push(w);
    }
    return [...new Set(out)];
  }

  const rest = makeR2Rest(h, { copies, words, attempt, card: lib.card, creators: lib.creators, title: lib.title, WHO: lib.WHO });
  const RULES = [...rest.rules, byName, onlyOnce, parley, tempting, chain, either, exiledOwner, thenDone, swap, thenIf, forEach, whenYouDo, instead, late, later, exileFirst];
  /** Asked before anything else. Returns how many sentences were read. */
  function first(list0, out, env) {
    const list = list0.map((l) => plainer(l));
    if (list[0] !== list0[0]) {
      const r = attempt(env, () => h.effects(list[0], env));
      if (r) { out.push(...r); return 1; }
    }
    for (const rule of RULES) {
      const n = out.length;
      const got = rule([list[0].replace(/^then /, ''), ...list.slice(1)], out, env);
      if (got) return got;
      out.length = Math.min(out.length, Math.max(n, 0));
    }
    return 0;
  }

  void singular; void flat; void tokenList; void copies;
  return { ...rest, first, payment, line, unlabel, nicknames };
}
