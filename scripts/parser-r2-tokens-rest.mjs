// Single wordings that several token and copy cards share: ordinals ("the first time this ability has resolved this turn"),
// tokens of printed cards, keywords given to a group, unusual costs, and events of counters, lands and lists of events.
// Everything here is asked only on the second try at a card (see `twice` in card-parser.mjs).

export function makeR2Rest(h, lib) {
  const { num, query, singular, COUNTERS } = h;
  const N = h.N.replace(/^\((?!\?)/, '(?:');
  const { copies, words, attempt } = lib;
  const CTR = `\\+1/\\+1|-1/-1|${COUNTERS}|stun|shield`;
  const ctrName = (t) => (t === '+1/+1' ? '+1' : t === '-1/-1' ? '-1' : t);

  // --- sentences -------------------------------------------------------------
  /** "Choose an opponent. ... that player ...": there is only one. */
  function chooseOpponent(list, out, env) {
    if (!/^choose an opponent$/.test(list[0]) || list.length < 2) return 0;
    return attempt(env, () => {
      const saved = { who: env.who, eventPlayer: env.eventPlayer };
      Object.assign(env, { who: 'opponent', eventPlayer: 'opponent' });
      const effs = h.effects(list.slice(1).join('. ').replace(/\bthe chosen player\b/g, 'that player'), env);
      Object.assign(env, saved);
      if (!effs) return null;
      out.push(...effs);
      return list.length;
    }) ?? 0;
  }

  /** "EFFECT if this is the first time this ability has resolved this turn. If it's the second time, EFFECT. ..." */
  function ordinals(list, out, env) {
    const m = list[0].match(/^(.+) if this is the first time this ability has resolved this turn$/);
    if (!m || out.length || !env.permanent || !env.trigger) return 0;
    return attempt(env, () => {
      const steps = [m[1]];
      for (const nth of ['second', 'third', 'fourth']) {
        const k = list[steps.length]?.match(new RegExp(`^if it's the ${nth} time, (.+)$`));
        if (!k) break;
        steps.push(k[1]);
      }
      const key = `res:${h.pretty(list[0], { cardName: 'this' }).slice(0, 30)}`;
      const effs = [{ kind: 'markOnce', key }];
      for (const [i, s] of steps.entries()) {
        const slots = env.targets.length;
        const e = h.effects(s, { ...env, targets: env.targets });
        if (!e || env.targets.length !== slots) return null;
        effs.push({ kind: 'cond', if: { k: 'onceDone', key, n: i + 1 }, effects: e });
      }
      out.push(...effs);
      return steps.length;
    }) ?? 0;
  }

  /** "... creates two tokens, and those tokens gain haste until end of turn." */
  function andThose(list, out, env) {
    const m = list[0].match(/^(.*\bcreates? .+? tokens?), and (those tokens|that token|it) ((?:gains?|enters?) .+)$/);
    if (!m) return 0;
    return attempt(env, () => { const e = h.effects(`${m[1]}. ${m[2]} ${m[3]}`, env); if (!e) return null; out.push(...e); return 1; }) ?? 0;
  }

  /** "If the copy is a permanent spell, it gains haste and «...»": exceptions that only matter to permanents. */
  function permanentCopy(list, out, env) {
    const m = list[0].match(/^if (?:it's|the copy is) a permanent spell, (?:it|the copy) (?:gains|has) (.+)$/);
    if (!m) return 0;
    let e = out.at(-1);
    while (e && e.kind !== 'copySpell') e = (e.then ?? e.effects)?.at(-1);
    if (!e) return 0;
    const ex = copies.exceptOf(`it has ${m[1]}`, env);
    if (!ex || !Object.keys(ex).every((k) => ['keywords', 'abilities'].includes(k))) return 0;
    e.except = { ...e.except, ...ex };
    return 1;
  }

  /** "Copy the next X spell you cast this turn when you cast it." */
  function copyNext(list, out, env) {
    const m = list[0].match(/^copy the next (.*?spell(?: with .+?)?) you cast this turn when you cast it$/);
    const s = m ? `when you next cast a ${m[1]} this turn, copy that spell` : list[0].replace(/^(when you next cast .+), copy that spell an additional time$/, '$1, copy that spell');
    if (s === list[0]) return 0;
    return attempt(env, () => {
      const got = copies.whenNext([s, ...list.slice(1).map((l) => l.replace(/^(you may choose new targets for) the copies$/, '$1 the copy'))], env);
      if (!got) return null;
      out.push(...got.effects);
      return got.used;
    }) ?? 0;
  }

  /** "Copy target spell, then return it to its owner's hand. You may choose new targets for the copy." */
  function copyThenReturn(list, out, env) {
    const m = list[0].match(/^(copy target .+?), then return it to its owner's hand$/);
    if (!m) return 0;
    return attempt(env, () => {
      const re = /^you may choose new targets for the copy$/.test(list[1] ?? '');
      const e = h.effects([m[1], ...(re ? [list[1]] : [])].join('. '), env);
      if (e?.length !== 1 || e[0].kind !== 'copySpell' || e[0].target !== 'chosen0') return null;
      out.push(...e, { kind: 'returnSpell', target: 'chosen0', to: 'hand' });
      return re ? 2 : 1;
    }) ?? 0;
  }

  /** "Exile target card ... and copy it": two steps. */
  function exileCopy(list, out, env) {
    const m = list[0].match(/^(exile (?:up to one )?target .+? cards? from .+? graveyard) and copy it$/);
    if (!m) return 0;
    return attempt(env, () => { const e = h.effects([m[1], 'copy it', ...list.slice(1)].join('. '), env); if (!e) return null; out.push(...e); return list.length; }) ?? 0;
  }

  /** "Choose target creature you control. ...": what follows is about it. */
  function chooseTarget(list, out, env) {
    const m = list[0].match(/^choose ((?:up to one )?(?:other |another )?target .+)$/);
    if (!m || list.length < 2 || env.targets.length) return 0;
    return attempt(env, () => {
      const o = h.obj(m[1], env, { group: false });
      if (!/^chosen\d$/.test(o ?? '')) return null;
      const e = h.effects(list.slice(1).join('. '), env);
      if (!e) return null;
      out.push(...e);
      return list.length;
    }) ?? 0;
  }

  /** "Populate. The token enters tapped and attacking / gains haste." */
  function populated(list, out, env) {
    if (list[0] !== 'populate' || !list[1]) return 0;
    const m = list[1].match(/^the token(?: created this way)? (enters tapped and attacking|gains haste)$/);
    if (!m) return 0;
    out.push({ kind: 'populate', how: m[1] === 'gains haste' ? { haste: true } : { tapped: true, attacking: true } });
    const k = list[2]?.match(/^(sacrifice|exile) it at the beginning of the next end step$/);
    if (k) out.push({ kind: 'delay', effects: [{ kind: k[1], target: 'mem' }] });
    env.it = undefined; env.itKind = undefined;
    return k ? 3 : 2;
  }

  /** "You may PAY. If you do, A. Otherwise, B." */
  function payOtherwise(list, out, env) {
    const m = list[0].match(/^you may (.+)$/);
    const a = m && list[1]?.match(/^if you do, (.+)$/);
    const b = a && list.at(-1).match(/^(?:otherwise|if you don't), (.+)$/);
    if (!b || list.length < 3) return 0;
    return attempt(env, () => {
      const pay = h.payment(m[1], env);
      if (!pay) return null;
      const read = (t) => { const e = { ...env, targets: [...env.targets], it: undefined, itKind: undefined, ...(pay.sac?.count === 1 ? { paidOne: 'sac' } : {}) }; const r = h.effects(t, e); return r && e.targets.length === env.targets.length ? r : null; };
      const yes = read([a[1], ...list.slice(2, -1)].join('. ')), no = read(b[1]);
      if (!yes || !no) return null;
      out.push({ kind: 'unless', who: 'you', pay, prompt: h.sentence(m[1], env), effects: no, then: yes });
      return list.length;
    }) ?? 0;
  }

  /** "Remove a +1/+1 counter from ~. If you do, ...": only when there is one. */
  function removeThen(list, out, env) {
    const m = list[0].match(new RegExp(`^remove (${N}) (${CTR}) counters? from ~$`));
    const k = m && list[1]?.match(/^(?:if|when) you do, (.+)$/);
    if (!k || !env.permanent || env.selfGone) return 0;
    return attempt(env, () => {
      const effs = h.effects([k[1], ...list.slice(2)].join('. '), env);
      if (!effs || (/^when/.test(list[1]) && env.targets.length)) return null;
      const name = ctrName(m[2]), n = num(m[1]);
      const off = name === '+1' ? { kind: 'addCounters', target: 'self', count: -n } : { kind: 'named', name, count: -n };
      out.push({ kind: 'cond', if: { k: 'amt', a: { n: 'countersOn', name, of: 'self' }, min: n }, effects: [off, ...effs] });
      return list.length;
    }) ?? 0;
  }

  /** "Target creature's controller sacrifices it, then creates ...", "Enchanted creature's controller sacrifices it and you create ...". */
  function theySacrifice(list, out, env) {
    const m = list[0].match(/^(target creature|enchanted creature)'s controller sacrifices it(, then (?:that player )?creates | and you create )(.+)$/);
    if (!m) return 0;
    return attempt(env, () => {
      const o = h.obj(m[1], env, { group: false });
      if (!o) return null;
      const mine = / you /.test(m[2]);
      if (!mine && o !== 'chosen0') return null;
      const e = h.effects(`${mine ? 'create' : 'its controller creates'} ${m[3]}`, env);
      if (!e) return null;
      out.push({ kind: 'sacrifice', target: o }, ...e);
      return 1;
    }) ?? 0;
  }

  /** "Each player who controls an artifact or enchantment creates a 2/2 ... token." */
  function whoControls(list, out, env) {
    const m = list[0].match(/^each player who controls an? (.+?) (creates .+)$/);
    const q = m && h.noun(m[1]);
    if (!q || q.ctl) return 0;
    return attempt(env, () => {
      const a = h.effects(m[2].replace(/^creates/, 'create'), env), b = h.effects(`each opponent ${m[2]}`, env);
      if (!a || !b) return null;
      out.push({ kind: 'cond', if: { k: 'count', q: query({ ...q, ctl: 'you' }), min: 1 }, effects: a }, { kind: 'cond', if: { k: 'count', q: query({ ...q, ctl: 'opp' }), min: 1 }, effects: b });
      return 1;
    }) ?? 0;
  }

  /** "At the beginning of the next end step, return that creature to its owner's hand. If you do, ...". */
  function laterThen(list, out, env) {
    const m = list[0].match(/^at the beginning of the next end step, (return (?:it|that creature) to its owner's hand)$/);
    const k = m && list[1]?.match(/^if you do, (.+)$/);
    if (!k || env.it !== 'chosen0' || list.length > 2) return 0;
    return attempt(env, () => {
      const e = h.effects(k[1], { ...env, it: undefined, itKind: undefined, prior: [] });
      if (!e || /"(?:mem|subject|chosen\d)"/.test(JSON.stringify(e))) return null;
      out.push({ kind: 'delay', effects: [{ kind: 'returnToHand', target: 'chosen0' }, { kind: 'cond', if: { k: 'objs', of: 'gone' }, effects: e }] });
      return 2;
    }) ?? 0;
  }

  /** "Create a token that's blocking that creature." */
  function blockingToken(list, out, env) {
    const m = list[0].match(/^(create an? .+? token(?: that's a copy of that creature)?(?: with [a-z ]+)?) (?:and )?that's blocking (that creature|target creature attacking you)$/);
    if (!m) return 0;
    return attempt(env, () => {
      const o = h.obj(m[2].replace(/^target creature attacking you$/, 'target attacking creature an opponent controls'), env, { group: false });
      if (!/^(?:subject|chosen0)$/.test(o ?? '')) return null;
      const e = h.effects(m[1], env);
      if (e?.length !== 1 || !['createTokens', 'copyToken'].includes(e[0].kind)) return null;
      if (e[0].kind === 'createTokens') e[0].note = true;
      out.push(...e, { kind: 'tokensBlock', of: o });
      return 1;
    }) ?? 0;
  }

  /** "It gains your choice of A, B, or C until end of turn", "put your choice of an A counter or a B counter on it". */
  function yourChoice(list, out, env) {
    const s = list[0];
    const m = s.match(/^(.*?)your choice of (.+?)((?: until end of turn| on (?:it|that creature|that token|~))?)$/);
    if (!m || /\btokens?\b/.test(m[2])) return 0;
    const parts = m[2].split(/,? or |, /);
    if (parts.length < 2) return 0;
    return attempt(env, () => {
      const it = { it: env.it, itKind: env.itKind };
      const options = [];
      for (const p of parts) {
        const slots = env.targets.length;
        Object.assign(env, it);
        const e = h.effects(`${m[1]}${p}${m[3]}`, env);
        if (!e || env.targets.length !== slots) return null;
        options.push({ text: h.sentence(p, env).replace(/\?$/, ''), effects: e });
      }
      Object.assign(env, it);
      out.push({ kind: 'choose', prompt: 'Choose one', options });
      return 1;
    }) ?? 0;
  }

  /** "Put a number of +1/+1 counters equal to AMOUNT on WHAT": "its" in the amount is what was meant before. */
  function countersEqual(list, out, env) {
    const s = list[0];
    let m = s.match(/^put a number of \+1\/\+1 counters equal to (.+?) on ((?:up to one |each |another |target |it$|that ).*|~)$/);
    let what = m && m[2], how = m && m[1];
    if (!m && (m = s.match(/^put (?:a number of )?\+1\/\+1 counters on (it|that token|that creature|~|target .+?) equal to (.+)$/))) { what = m[1]; how = m[2]; }
    if (!m) return 0;
    return attempt(env, () => {
      const keep = { it: env.it, itKind: env.itKind };
      const per = h.amount(how, env);
      if (!per) return null;
      Object.assign(env, keep);
      const e = h.effects(`put a +1/+1 counter on ${what}`, env);
      if (e?.length !== 1 || e[0].kind !== 'addCounters' || e[0].per || e[0].count !== 1) return null;
      out.push({ ...e[0], per });
      return 1;
    }) ?? 0;
  }

  /** "EFFECT if CONDITION. Otherwise, EFFECT." */
  function ifAfter(list, out, env) {
    const m = list[0].match(/^((?:draw|create|scry|you) .+?) if ((?:it|that) .+)$/);
    const k = m && list[1]?.match(/^otherwise, (.+)$/);
    if (!k) return 0;
    return attempt(env, () => {
      const c = h.condition(m[2], env);
      const slots = env.targets.length, it = { it: env.it, itKind: env.itKind };
      const a = c && h.effects(m[1], env);
      Object.assign(env, it);
      const b = a && h.effects(k[1], env);
      if (!b || env.targets.length !== slots) return null;
      out.push({ kind: 'cond', if: c, effects: a, otherwise: b });
      return 2;
    }) ?? 0;
  }

  /** "Whenever ... this turn, create ... tokens. Sacrifice them at ...": the sentences about the tokens belong to it. */
  function turnTrigger(list, out, env) {
    const m = list[0].match(/^(until end of turn, )?whenever (.+?)( this turn)?, (.+)$/);
    if (!m || !m[1] === !m[3] || /~/.test(list.join('. '))) return 0;
    let used = 1;
    while (used < list.length && /\b(?:them|they|those tokens|that token|it|that spell|the cop(?:y|ies))\b/.test(list[used])) used++;
    const body = [m[4], ...list.slice(1, used)].join('. ');
    if (/\bx\b/.test(body)) return 0;
    const text = `whenever ${m[2]}, ${body}`;
    return attempt(env, () => {
      const t = h.trigger(h.A.requote ? h.A.requote(text) : text, [], { cardName: 'This effect', creature: false, emblem: true });
      if (!t || /"self"|\\"oth\\"/.test(JSON.stringify(t))) return null;
      out.push({ kind: 'emblem', text: h.pretty(`whenever ${m[2]} this turn, ${body}`, { cardName: env.cardName ?? 'This' }), until: 'endOfTurn', triggers: t });
      return used;
    }) ?? 0;
  }

  /** "... a (creature) card exiled with ~": chosen among those cards as the ability resolves. */
  function exiledWith(list, out, env) {
    const m = list[0].match(/^(.*?)\ban? ((?:[a-z]+ )?card) exiled with (?:~|it\b)(.*)$/);
    if (!m || !env.permanent || env.selfGone || env.eventAmount) return 0;
    return attempt(env, () => {
      const q = m[2] === 'card' ? {} : h.noun(m[2], { zone: 'card' });
      if (!q) return null;
      const steps = [{ kind: 'recall', ...(Object.keys(q).length ? { q: query(q) } : {}) }, { kind: 'gather', from: ['mem'] }, { kind: 'take', max: 1, to: 'none' }];
      const may = m[1].match(/^you may (?:have )?/)?.[0] ?? '';
      const target = m[1].slice(may.length).match(/^(target .+?|~) becomes? a copy of $/);
      if (!target && !/^create a token that's a copy of $/.test(m[1])) return null;
      let effs;
      if (target) {
        const o = h.obj(target[1], env, { group: false });
        const e = o && copies.becomes(`~ becomes a copy of that card${m[3]}`, { ...env, it: 'mem', itKind: 'card' });
        if (e?.length !== 1 || e[0].of !== 'mem') return null;
        effs = [{ ...e[0], target: o }];
      } else {
        env.it = 'mem'; env.itKind = 'card';
        effs = h.effects(`create a token that's a copy of that card${m[3]}`, env);
        if (effs?.length !== 1 || effs[0].of !== 'mem') return null;
      }
      out.push(...(may ? [{ kind: 'may', prompt: h.sentence(list[0].replace(/^you may /, ''), env), effects: [...steps, ...effs] }] : [...steps, ...effs]));
      return 1;
    }) ?? 0;
  }

  /** Steps that let you choose a permanent (not a target) as this resolves; it is remembered. */
  function choosePerm(text, env, may = false) {
    const m = text.match(/^(an?|another) (.+?)(?: on the battlefield)?$/);
    const q = m && h.noun(m[2]);
    if (!q || q.z) return null;
    const { ctl, ...of } = q;
    void env;
    return [{ kind: 'gather', from: ['battlefield'], player: ctl === 'you' ? 'you' : ctl === 'opp' ? 'opponent' : 'eachPlayer', q: query({ ...of, ...(m[1] === 'another' ? { oth: true } : {}) }) }, { kind: 'take', ...(may ? { min: 0 } : {}), max: 1, to: 'none' }];
  }
  /** "(You may) choose a token you control. (If you do,) ...": what follows is about it. */
  function chooseThen(list, out, env) {
    const m = list[0].match(/^(you may )?choose ((?:an?|another) .+)$/);
    if (!m || list.length < 2 || env.targets.length) return 0;
    const k = m[1] ? list[1].match(/^if you do, (.+)$/) : null;
    if (m[1] && !k) return 0;
    return attempt(env, () => {
      const steps = choosePerm(m[2], env, !!m[1]);
      if (!steps) return null;
      Object.assign(env, { it: 'mem', itKind: 'perm', chosenPerm: true });
      const e = h.effects([k ? k[1] : list[1], ...list.slice(2)].join('. '), env);
      delete env.chosenPerm;
      if (!e || !/"(?:of|target)":"mem"/.test(JSON.stringify(e))) return null;
      out.push(...steps, ...(k ? [{ kind: 'cond', if: { k: 'objs', of: 'mem' }, effects: e }] : e));
      return list.length;
    }) ?? 0;
  }

  /** "That player may PAY / may have you DO. If they don't, ...": a choice of somebody else's. */
  function theyMay(list, out, env) {
    const m = list[0].match(/^(they|that player|target opponent|each opponent|its controller|that creature's controller) may (.+)$/);
    const a = m && list[1]?.match(/^if (?:they|the player|that player) (do(?:es)?|don't|doesn't), (.+)$/);
    if (!a || list.slice(2).some((l) => /^(?:if (?:they|the player|that player) do|otherwise)/.test(l))) return 0;
    return attempt(env, () => {
      const who = m[1] === 'they' ? (env.who && !/^each/.test(env.who) ? env.who : env.eventPlayer) : m[1] === 'each opponent' ? 'opponent' : h.player(m[1], env);
      if (!who || /^each/.test(who)) return null;
      const not = /n't$/.test(a[1]);
      const have = m[2].match(/^have you (.+)$/);
      const pay = have ? null : h.payment(m[2].replace(/ of their choice$/, ''), env);
      if (!have && (!pay || pay.sacSelf)) return null;
      const slots = env.targets.length;
      const it = { it: env.it, itKind: env.itKind };
      const theirs = have ? h.effects(have[1], env) : null;
      if (have && !theirs) return null;
      Object.assign(env, it);
      const mine = h.effects([a[2], ...list.slice(2)].join('. '), env);
      if (!mine || env.targets.length !== slots) return null;
      if (have) out.push({ kind: 'playerMay', who, prompt: h.sentence(`have your opponent ${have[1]}`, env), effects: [...theirs, ...(not ? [] : mine)], ...(not ? { otherwise: mine } : {}) });
      else out.push({ kind: 'unless', who, pay, prompt: h.sentence(m[2], env), effects: not ? mine : [], then: not ? [] : mine });
      return list.length;
    }) ?? 0;
  }

  /** "Copy target spell. If CONDITION, copy that spell twice instead. You may choose new targets for the copies." */
  function copyInstead(list, out, env) {
    const m = list[0].match(/^if (.+), copy that spell (twice|three times) instead$/);
    const prev = out.at(-1);
    if (!m || !prev || !['copySpell', 'emblem'].includes(prev.kind)) return 0;
    return attempt(env, () => {
      const c = h.condition(m[1], env);
      if (!c) return null;
      const re = /^you may choose new targets for the cop(?:y|ies)$/.test(list[1] ?? '');
      const n = m[2] === 'twice' ? 2 : 3;
      const more = (e) => {
        if (e.kind === 'copySpell') return { ...e, count: n, ...(re ? { retarget: true } : {}) };
        const t = e.triggers;
        if (t?.length !== 1 || t[0].effects.length !== 1 || t[0].effects[0].kind !== 'copySpell') return null;
        return { ...e, triggers: [{ ...t[0], effects: [more(t[0].effects[0])] }] };
      };
      const once = (e) => (!re ? e : e.kind === 'copySpell' ? { ...e, retarget: true } : { ...e, triggers: [{ ...e.triggers[0], effects: [{ ...e.triggers[0].effects[0], retarget: true }] }] });
      const x = more(prev);
      if (!x) return null;
      out[out.length - 1] = { kind: 'cond', if: c, effects: [x], otherwise: [once(prev)] };
      return re ? 2 : 1;
    }) ?? 0;
  }

  /** "Exile target creature card from a graveyard that was put there this turn." */
  function exileFresh(list, out, env) {
    const m = list[0].match(/^(exile (?:up to one )?target .+? cards? (?:from|in) (?:a|an opponent's|your) graveyard) that was put there (from the battlefield |from anywhere )?this turn(?:, then (.+))?$/);
    if (!m) return 0;
    return attempt(env, () => {
      const n = env.targets.length;
      const e = h.effects([m[1].replace(' in ', ' from '), ...(m[3] ? [m[3]] : []), ...list.slice(1)].join('. '), env);
      if (!e || !env.targets[n]?.startsWith('q:') || !/"z":"gy"/.test(env.targets[n])) return null;
      env.targets[n] = query({ ...JSON.parse(env.targets[n].slice(2)), gyNow: /battle/.test(m[2] ?? '') ? 'field' : 'any' });
      out.push(...e);
      return list.length;
    }) ?? 0;
  }

  /** "Exile all creature cards from target player's graveyard, then create ... for each card exiled this way." */
  function exileCards(list, out, env) {
    const m = list[0].match(/^exile all (.+? cards) from (target player|target opponent|each player|all)(?:'s)? graveyards?(?:, then (.+))?$/);
    const q = m && h.noun(m[1], { zone: 'card' });
    if (!q) return 0;
    return attempt(env, () => {
      const who = /^target/.test(m[2]) ? h.player(m[2], env) : 'eachPlayer';
      if (!who) return null;
      const step = { kind: 'moveAll', player: who, from: ['graveyard'], q: query(q), to: 'exile' };
      out.push(step);
      if (!m[3]) return 1;
      const e = h.effects(m[3], { ...env, prior: [...(env.prior ?? []), { kind: 'exileGraveyard', player: who }] });
      if (!e) return null;
      out.push(...e);
      return 1;
    }) ?? 0;
  }

  /** X in "whenever you cast a spell with {X} in its mana cost, ..." is the X of that spell. */
  function spellX(list, out, env) {
    if (!env.xSpell || env.hasX || !/\bx\b/.test(list.join('. ')) || /\bwhere x\b/.test(list.join('. '))) return 0;
    return attempt(env, () => {
      env.hasX = true;
      const e = h.effects(list.join('. '), env);
      env.hasX = false;
      if (!e) return null;
      out.push(...JSON.parse(JSON.stringify(e).replaceAll('{"n":"x"}', '{"n":"castX"}')));
      return list.length;
    }) ?? 0;
  }

  /** "Put a vigilance counter on a creature you control": chosen as this resolves. */
  function counterOnOne(list, out, env) {
    const m = list[0].match(/^(put (?:an?|\w+) [^ ]+ counters? on) ((?:an?|another) .+ you control)$/);
    if (!m || env.targets.length) return 0;
    return attempt(env, () => {
      const steps = choosePerm(m[2], env);
      if (!steps) return null;
      const inner = { ...env, it: 'mem', itKind: 'perm' };
      const e = h.effects(`${m[1]} it`, inner);
      if (e?.length !== 1 || e[0].target !== 'mem') return null;
      out.push(...steps, ...e);
      env.it = 'mem'; env.itKind = 'perm';
      return 1;
    }) ?? 0;
  }

  /** "... that creature fights up to one target creature you don't control." */
  function fightsUpTo(list, out, env) {
    const m = list[0].match(/^(.*\bfights) up to one (target .+)$/);
    if (!m || env.targets.length) return 0;
    return attempt(env, () => {
      const e = h.effects(`${m[1]} ${m[2]}`, env);
      if (!e || env.targets.length !== 1 || !env.targets[0].startsWith('q:') || env.upTo) return null;
      env.targets[0] = query({ ...JSON.parse(env.targets[0].slice(2)), opt: true });
      out.push(...e);
      return 1;
    }) ?? 0;
  }

  /** "Each player other than target player creates ...". */
  function otherThanTarget(list, out, env) {
    const m = list[0].match(/^each player other than target player (creates .+)$/);
    if (!m || env.targets.length) return 0;
    return attempt(env, () => {
      const e = h.effects(`target player ${m[1]}`, env);
      if (e?.length !== 1 || e[0].forPlayer !== 'chosen0') return null;
      out.push({ ...e[0], forPlayer: 'otherThan0' });
      return 1;
    }) ?? 0;
  }

  /** "Create ..., then put ... on it": two sentences. */
  function createThen(list, out, env) {
    const m = list[0].match(/^(create .+? tokens?(?: with [a-z ]+)?), then (.+)$/);
    if (!m || /\bwhere x\b/.test(m[1])) return 0;
    return attempt(env, () => { const e = h.effects([m[1], m[2], ...list.slice(1)].join('. '), env); if (!e) return null; out.push(...e); return list.length; }) ?? 0;
  }

  /** "One or two target ...": two targets, of which the second may be left out. */
  function oneOrTwo(list, out, env) {
    if (!/\bone or two target /.test(list[0]) || env.targets.length) return 0;
    return attempt(env, () => {
      const e = h.effects(list[0].replace(/\bone or two target /, 'two target '), env);
      if (!e || env.targets.length !== 2 || env.targets[0] !== env.targets[1] || !env.targets[0].startsWith('q:') || env.upTo) return null;
      env.targets[1] = query({ ...JSON.parse(env.targets[1].slice(2)), opt: true });
      out.push(...e);
      return 1;
    }) ?? 0;
  }

  const rules = [spellX, createThen, oneOrTwo, counterOnOne, fightsUpTo, otherThanTarget, chooseThen, theyMay, copyInstead, exileFresh, exileCards, blockingToken, yourChoice, countersEqual, ifAfter, turnTrigger, exiledWith, payOtherwise, removeThen, theySacrifice, whoControls, laterThen, exileCopy, chooseTarget, populated, chooseOpponent, ordinals, andThose, permanentCopy, copyNext, copyThenReturn];

  // --- tokens of printed cards --------------------------------------------------
  /** "Create a Black Lotus token": found by name among all cards; `printed` fills it in once this card is read. */
  function printedTokens(s, env) {
    const m = s.match(new RegExp(`^(?:(${lib.WHO}) )?creates? (${N}|x) (tapped )?([a-z][a-z',. -]+?) tokens?$`));
    if (!m || !lib.card(m[4].replace(/s$/, '')) && !lib.card(m[4])) return null;
    const name = lib.card(m[4]) ? m[4] : m[4].replace(/s$/, '');
    if (m[2] === 'x' && !env.hasX) return null;
    const who = lib.creators(m[1], env);
    if (!who) return null;
    return who.map((p, i) => ({ kind: 'copyToken', printed: name, of: 'self', count: m[2] === 'x' ? 1 : num(m[2]), ...(m[2] === 'x' ? { per: { n: 'x' } } : {}), ...(m[3] ? { tapped: true } : {}), ...(p === 'you' ? {} : { forPlayer: p }), ...(i ? { noteMore: true } : {}) }));
  }
  /** Fill in the printed cards named by the definition; null when one of them is not playable itself. */
  function printed(def, parser) {
    if (!JSON.stringify(def).includes('"printed":"')) return def;
    let ok = true;
    const walk = (x) => {
      if (!x || typeof x !== 'object' || !ok) return;
      if (typeof x.printed === 'string') {
        const c = parser.cards?.(x.printed);
        const d = c && parser.convert(c.card, c.meta, c.text);
        // An Aura would have to enter attached to something.
        if (!d || d.cloneOf || d.subtypes?.includes('Aura') || JSON.stringify(d).includes(`"printed"`)) { ok = false; return; }
        const { rarity, legal, image, ...rest } = d;
        void rarity; void legal; void image;
        x.printed = { ...rest, isToken: true };
        return;
      }
      Object.values(x).forEach(walk);
    };
    walk(def);
    if (!ok) parser.rejected = 'a token of a card that is not playable';
    return ok ? def : null;
  }

  // --- whole lines -------------------------------------------------------------------
  function line(bare, def, base) {
    const s = bare.trim().replace(/\.$/, '');
    let m;
    if ((m = s.match(/^the (?:"legend rule"|“legend rule”|«\d+») doesn't apply(?: to (.+))?$/)) && /legend rule/.test(bare)) {
      const q = m[1] ? h.noun(m[1]) : {};
      if (!q || q.ctl === 'opp') return false;
      (def.static ??= []).push({ kind: 'rule', rule: 'noLegendRule', who: q.ctl === 'you' ? 'you' : 'any', ...(Object.keys(q).length ? { q: query(q) } : {}) });
      return true;
    }
    if (/^a deck can have any number of cards named ~$/.test(s)) { def.anyNumber = true; return true; }
    if ((m = s.match(/^(.+? you control) have base power and toughness each equal to (.+)$/))) {
      const q = h.noun(m[1]), per = h.amount(m[2], { static: true, permanent: true });
      if (!q || q.ctl !== 'you' || !per || /"n":"(?:x|event|mem|objs|paid)"/.test(JSON.stringify(per))) return false;
      (def.static ??= []).push({ kind: 'change', to: query(q), power: 1, toughness: 1, per });
      return true;
    }
    if ((m = s.match(/^if you would create one or more ([a-z]+) tokens, instead create those tokens plus an additional \1 token$/))) {
      const q = h.noun(`${m[1]} token`);
      if (!q) return false;
      (def.static ??= []).push({ kind: 'replace', on: 'token', plus: 1, to: [query(q)] });
      return true;
    }
    // "Creature tokens you control have evolve."
    if ((m = s.match(/^((?:other )?[a-z ]*?(?:creatures|tokens) you control|[a-z ]+ creatures you control) have (evolve|training|melee|riot|fabricate \d+)$/))) {
      const q = h.noun(m[1]);
      const own = {};
      if (!q || q.ctl !== 'you' || !h.keyword(m[2], own, { ...base, creature: true }) || !own.triggers || Object.keys(own).length > 1) return false;
      (def.static ??= []).push({ kind: 'change', to: query({ t: ['creature'], ...q }), triggers: own.triggers, text: m[2][0].toUpperCase() + m[2].slice(1) });
      return true;
    }
    if ((m = s.match(/^encore ((?:\{(?:\d+|[wubrg])\})+)$/)) && base.creature) {
      (def.activated ??= []).push({
        name: 'Encore', cost: { mana: m[1].toUpperCase(), exileSelf: true }, zone: 'graveyard', sorcery: true,
        effects: [{ kind: 'copyToken', of: 'self', count: 1, haste: true }, { kind: 'pump', target: 'mem', power: 0, toughness: 0, keywords: ['mustAttack'] }, { kind: 'delay', effects: [{ kind: 'sacrifice', target: 'mem' }] }],
      });
      return true;
    }
    return false;
  }

  // --- costs ----------------------------------------------------------------------------
  function cost(p, c) {
    let m;
    const busy = c.sac || c.discard || c.tapOther || c.bounce || c.exileGy || c.counterFrom || c.crew;
    if ((m = p.match(new RegExp(`^remove (${N}) (${CTR}) counters? from ~ and sacrifice it$`))) && !c.counter && !c.sacrifice) { c.counter = { name: ctrName(m[2]), count: num(m[1]) }; c.sacrifice = true; return true; }
    if ((m = p.match(new RegExp(`^sacrifice ~ and (${N}|another) (.+?)(?: you control)?$`))) && !busy && !c.sacrifice) {
      const q = h.noun(m[2]);
      if (!q || q.ctl) return false;
      c.sacrifice = true;
      c.sac = { q: query({ ...q, oth: true, ctl: 'you' }), count: m[1] === 'another' ? 1 : num(m[1]) };
      return true;
    }
    if (p === 'exert ~') { c.exertSelf = true; return true; }
    if (/^discard another card named ~$/.test(p) && !busy && h.selfName()) { c.discard = 1; c.discardQ = query({ name: [h.selfName()] }); return true; }
    return false;
  }

  // --- events ------------------------------------------------------------------------------
  const both = (...c) => (c.length > 1 ? { k: 'and', all: c } : c[0]);
  function eventOf(text) {
    const s = text.trim();
    let m;
    // Counters.
    const each = / for the first time each turn$/.test(s);
    const t = s.replace(/ for the first time each turn$/, '');
    if ((m = t.match(new RegExp(`^(an?|one or more) (${CTR}) counters? (?:is|are) put on (~|an? .+)$`)))) {
      const who = m[3] === '~' ? 'self' : h.noun(m[3].replace(/^an? /, ''));
      if (!who || (each && (who !== 'self' || m[1] !== 'one or more'))) return null;
      return [{ on: 'countersPut', who: who === 'self' ? 'self' : query(who), it: who === 'self' ? 'self' : 'subject', eventAmount: true, ...(each ? { nth: 1 } : {}), def: { counter: ctrName(m[2]), ...(m[1] === 'one or more' ? {} : { eachCounter: true }) } }];
    }
    if (each) return null;
    if ((m = t.match(new RegExp(`^you put (one or more) (${CTR}) counters on (an?|one or more) (.+)$`)))) {
      const q = h.noun(m[4].replace(/^other /, 'other '));
      if (!q) return null;
      return [{ on: 'countersPut', who: query(q), ...(m[3] === 'one or more' ? {} : { it: 'subject' }), eventAmount: m[3] !== 'one or more', def: { counter: ctrName(m[2]), putBy: 'you', ...(m[3] === 'one or more' ? { batch: true } : {}) } }];
    }
    if ((m = t.match(new RegExp(`^you put an? (${CTR}) counter on an? (.+)$`)))) { const q = h.noun(m[2]); return q ? [{ on: 'countersPut', who: query(q), it: 'subject', def: { counter: ctrName(m[1]), putBy: 'you', eachCounter: true } }] : null; }
    if ((m = s.match(/^(.+) during (?:an opponent's|each opponent's|another player's) turn$/))) {
      const evs = h.eventOf(m[1]);
      return evs && !evs.some((x) => x.def?.when || x.on === 'state') ? evs.map((x) => ({ ...x, def: { ...x.def, when: { k: 'not', c: { k: 'yourTurn' } } } })) : null;
    }
    if ((m = s.match(/^(.+) during combat$/))) { const evs = h.eventOf(m[1]); return evs && !evs.some((x) => x.def?.when || x.on === 'state') ? evs.map((x) => ({ ...x, def: { ...x.def, when: { k: 'during', steps: ['beginCombat', 'declareAttackers', 'declareBlockers', 'combatDamage', 'endCombat'] } } })) : null; }
    if ((m = s.match(/^an? (.*?)creature is put into an opponent's graveyard from the battlefield$/))) { const q = h.noun(`${m[1]}creature`); return q && !q.ctl ? [{ on: 'dies', who: query({ ...q, own: 'opp' }), it: 'subject', subjectGone: true }] : null; }
    if ((m = s.match(/^an? (.+? you control) transforms into an? non-([a-z]+) creature$/)) && singular.has(m[2])) { const q = h.noun(m[1]); return q ? [{ on: 'transforms', who: query({ ...q, t: ['creature'], nst: [singular.get(m[2])] }), it: 'subject' }] : null; }
    if ((m = s.match(/^~ and at least (\w+) ([a-z]+) attack$/)) && num(m[1])) { const q = h.noun(m[2]); return q && !q.ctl ? [{ on: 'attacks', who: 'self', it: 'self', defender: 'opp', def: { when: { k: 'count', q: query({ ...q, atk: true, oth: true, ctl: 'you' }), min: num(m[1]) } } }] : null; }
    if (/^you attack the player who has the initiative$/.test(s)) return [{ on: 'attacks', who: query({ ctl: 'you' }), atPlayer: true, def: { batch: true, when: { k: 'status', what: 'initiative', who: 'opp' } } }];
    if (/^(?:the )?end of combat on your turn$/.test(s)) return [{ on: 'endCombat', player: 'you', it: 'self' }];
    if ((m = s.match(/^a player puts an? (.+?) onto the battlefield$/))) { const q = h.noun(m[1]); return q && !q.ctl ? [{ on: 'enters', who: query(q), it: 'subject', eventPlayer: 'triggerPlayer' }] : null; }
    if (/^you cycle another card for the first time each turn$/.test(s)) return [{ on: 'cycle', player: 'you', nth: 1 }];
    // Lands and cards from exile.
    if (/^you play a (?:card from exile|land from exile or cast a spell from exile)$/.test(s)) return [{ on: 'cast', player: 'you', spell: true, def: { how: 'exile' } }, { on: 'landPlayed', player: 'you', who: query({}), def: { how: 'exile' } }];
    if ((m = s.match(/^you attack with one or more (.+)$/))) { const q = h.noun(m[1]); return q && !q.ctl ? [{ on: 'attacks', who: query({ ...q, ctl: 'you' }), eventAmount: true, def: { batch: true } }] : null; }
    if (/^you attack one or more of your opponents$/.test(s)) return [{ on: 'attacks', who: query({ ctl: 'you' }), atPlayer: true, eventPlayer: 'opponent', def: { batch: true } }];
    if (/^~ attacks the player with the most life or tied for most life$/.test(s)) return [{ on: 'attacks', who: 'self', it: 'self', atPlayer: true, defender: 'opp', def: { when: { k: 'not', c: { k: 'more', a: { n: 'life', who: 'you' }, b: { n: 'life', who: 'opponent' } } } } }];
    if (/^you cast a spell during your turn other than your first spell that turn$/.test(s)) return [{ on: 'cast', player: 'you', spell: true, def: { when: both({ k: 'yourTurn' }, { k: 'amt', a: { n: 'spells', who: 'you' }, min: 2 }) } }];
    if ((m = s.match(/^you sacrifice one or more (.+)$/))) { const q = h.noun(m[1]); return q && !q.ctl ? [{ on: 'sacrificed', who: query({ ...q, ctl: 'you' }), eventAmount: true, def: { batch: true } }] : null; }
    if ((m = s.match(/^an? (.+?) is put into a player's graveyard from the battlefield$/))) { const q = h.noun(m[1]); return q && !q.ctl ? [{ on: 'toGraveyard', who: query(q), it: 'subject', subjectGone: true, eventPlayer: 'ownerOfSubject' }] : null; }
    if ((m = s.match(/^~ or another (.+?) is turned face up$/))) { const q = h.noun(m[1]); return q ? [{ on: 'turnedUp', who: 'self', it: 'self' }, { on: 'turnedUp', who: query({ ...q, oth: true }), it: 'subject' }] : null; }
    // "EVENT while CONDITION": part of the event.
    if ((m = s.match(/^(.+?) while (.+)$/)) && !/\bcasts? /.test(m[1])) {
      const evs = h.eventOf(m[1]);
      const c = evs && h.condition(m[2], {});
      return c && !evs.some((x) => x.def?.when || x.on === 'state') ? evs.map((x) => ({ ...x, def: { ...x.def, when: c } })) : null;
    }
    // "A or B", each an event of its own.
    for (let at = s.indexOf(' or '); at > 0; at = s.indexOf(' or ', at + 1)) {
      const a = s.slice(0, at), b = s.slice(at + 4);
      if (!/^(?:~|you|an?|another|enchanted|equipped|one) /.test(b)) continue;
      const verb = b.match(/ (enters|dies|attacks|is put into .+)$/);
      const x = h.eventOf(a) ?? (verb ? h.eventOf(`${a}${verb[0]}`) : null);
      const y = x && h.eventOf(b);
      if (y && x.length === 1 && y.length === 1) return [...x, ...y];
    }
    return null;
  }

  // --- conditions ---------------------------------------------------------------------------
  function condition(s0, env) {
    const s = s0.trim();
    let m;
    if ((m = s.match(/^you (don't )?control an? (creature|artifact|enchantment|land|permanent) named ([^"«]+)$/)) && !/~/.test(m[3])) {
      const q = m[2] === 'permanent' ? {} : { t: [m[2]] };
      return { k: 'count', q: query({ ...q, name: [lib.title(m[3])], ctl: 'you' }), ...(m[1] ? { max: 0 } : { min: 1 }) };
    }
    if (/^you or a player you're attacking has the initiative$/.test(s)) return { k: 'or', any: [{ k: 'status', what: 'initiative', who: 'you' }, { k: 'status', what: 'initiative', who: 'opp' }] };
    if (/^you have the most life or are tied for most life$/.test(s)) return { k: 'more', a: { n: 'life', who: 'you' }, b: { n: 'life', who: 'opponent' }, eq: true };
    if (/^this spell was cast from anywhere other than your hand$/.test(s) && !env.permanent && !env.trigger) return { k: 'and', all: [{ k: 'castFrom', zone: 'any' }, { k: 'not', c: { k: 'castFrom', zone: 'hand' } }] };
    if (/^it was dealt damage this turn$/.test(s) && /^(?:chosen\d|subject)$/.test(env.it ?? '') && env.itKind === 'perm') return { k: 'objs', of: env.it, q: query({ hurt: true }) };
    if (/^a permanent you controlled or a token was destroyed this way$/.test(s) && words.priorKinds(env).some((e) => e.kind === 'destroy')) return { k: 'or', any: [{ k: 'objs', of: 'gone', q: query({ ctl: 'you' }) }, { k: 'objs', of: 'gone', q: query({ tok: true }) }] };
    if ((m = s.match(/^you control a creature with the greatest power among creatures on the battlefield$/))) { const g = (ctl) => ({ n: 'objs', of: query({ t: ['creature'], ctl }), sum: 'power', best: true }); return { k: 'and', all: [{ k: 'count', q: query({ t: ['creature'], ctl: 'you' }), min: 1 }, { k: 'more', a: g('you'), b: g('opp'), eq: true }] }; }
    if ((m = s.match(new RegExp(`^you control (${N}) or more (.+?) with the same name as (?:one another|each other)$`)))) { const q = h.noun(m[2]); return q && !q.ctl ? { k: 'alike', q: query({ ...q, ctl: 'you' }), n: num(m[1]) } : null; }
    if ((m = s.match(/^~ or another (.+?) entered(?: the battlefield)? under your control this turn$/))) { const q = h.noun(m[1]); return q && !q.ctl ? { k: 'amt', a: { n: 'log', ev: 'in', who: 'you', q: query(q) }, min: 1 } : null; }
    // What was sacrificed, discarded or died.
    if ((m = s.match(/^(the sacrificed [a-z]+|the discarded card|that creature|that permanent) was (?:an? )?([a-z]+)( card)?$/)) && env.targets) {
      const q = m[2] === 'legendary' ? { sup: ['legendary'] } : singular.has(m[2]) ? { st: [singular.get(m[2])] } : ['artifact', 'creature', 'enchantment', 'land'].includes(m[2]) ? { t: [m[2]] } : null;
      const of = /^the sacrificed/.test(m[1]) ? (env.paidOne === 'sac' ? 'paid' : null) : /^the discarded/.test(m[1]) ? (env.paidDiscard ? 'paid' : null) : /^(?:subject|chosen\d)$/.test(env.it ?? '') && env.itKind === 'perm' ? env.it : null;
      return q && of ? { k: 'objs', of, q: query(q) } : null;
    }
    if ((m = s.match(/^an opponent controlled an? (.+?) (returned|destroyed|exiled|sacrificed) this way$/))) { const w = words.thisWay(`${m[1]} ${m[2]} this way`, env); return w && w.of === 'gone' ? { k: 'objs', of: 'gone', q: query({ ...w.q, ctl: 'opp' }) } : null; }
    if ((m = s.match(/^(?:the|that) creature had power (\d+) or (greater|less)$/)) && env.trigger && (env.subjectGone || env.selfGone)) return { k: 'objs', of: 'subject', q: query({ [m[2] === 'greater' ? 'pmin' : 'pmax']: Number(m[1]) }) };
    if (/^it was attacking$/.test(s) && env.subjectGone && env.it === 'subject') return { k: 'objs', of: 'subject', q: query({ atk: true }) };
    if ((m = s.match(/^x is (\d+) or more$/)) && env.hasX) return { k: 'amt', a: { n: 'x' }, min: Number(m[1]) };
    if ((m = s.match(/^there are no (.+) on the battlefield$/))) { const q = h.noun(m[1]); return q && !q.ctl ? { k: 'count', q: query(q), max: 0 } : null; }
    if ((m = s.match(/^you control no (.+?)( other than ~)?$/))) { const q = h.noun(m[1]); return q && !q.ctl ? { k: 'count', q: query({ ...q, ...(m[2] ? { oth: true } : {}), ctl: 'you' }), max: 0 } : null; }
    if ((m = s.match(/^that player didn't cast an? (.*?)spell this turn$/)) && env.trigger && env.eventPlayer) {
      const q = m[1] ? h.noun(`${m[1]}spell`, { zone: 'stack' }) : {};
      if (!q || env.eventPlayer !== 'opponent') return null;
      delete q.z;
      return { k: 'amt', a: { n: 'spells', q: query(q), who: 'opp' }, max: 0 };
    }
    return null;
  }

  // --- text put another way -----------------------------------------------------------------
  function reword(l) {
    return l
      .replace(/^whenever ~ and\/or one or more other (.+?)s you control enter, (?=.*this ability triggers only once each turn\.?$)/, 'whenever ~ or another $1 you control enters, ')
      .replace(/\bheroes\b/g, 'heros')
      .replace(/(^|\. )(create [^.]+?) instead if ([^.]+)/, '$1if $3, $2 instead')
      .replace(/\bfor each (nontoken creature you controlled that died this turn), (create [^.]+)/, '$2 for each $1')
      .replace(/(\bif ~ has [a-z]+ or more [a-z]+ counters on it, transform) it\b/, '$1 ~')
      .replace(/\bif there are (\w+) or more ([a-z]+) counters on it, remove those counters and transform it\b/, 'if ~ has $1 or more $2 counters on it, remove all $2 counters from ~ and transform ~')
      .replace(/^(whenever you cast an? [^,]+?) that targets (?!only)([^,]+?), (?=copy (?:that spell|it)\b)/, '$1 that also targets $2, ')
      .replace(/^whenever you attack with one or more ((?:other )?creatures) with ([a-z ]+), (?=.*\bthat many\b)/, 'whenever one or more $1 you control with $2 attack, ')
      // There is no command zone here, so a permanent whose ability works is on the battlefield.
      .replace(/ if ~ is in the command zone or on the battlefield, /, ' ')
      .replace(/^(whenever you activate an ability(?: of [^,]+)?), if it isn't a mana ability, /, "$1 that isn't a mana ability, ")
      .replace(/^whenever a player attacks (one or more of your opponents), that attacking player creates /, 'whenever you attack $1, you create ')
      .replace(/\bthe ~/g, '~')
      .replace(/\bput an? (\d+\/\d+ [^.]*? token) onto the battlefield\b/g, 'create a $1')
      .replace(/\bactivate only (if .+?) and only (during your turn)\.?$/, 'activate only $2 and only $1.')
      .replace(/^for each opponent, create (.+? creature tokens .*?) that attack that opponent this turn if able\. they gain haste until end of turn/, 'create $1. they gain haste until end of turn. they attack this turn if able')
      .replace(/^each other player (sacrifices|discards|loses|creates)\b/, 'each opponent $1')
      .replace(/^(whenever a creature an opponent controls attacks), if you're the defending player, /, '$1, ')
      .replace(/^when ~ enter, if they're not a token, create two tokens that are copies of them,/, 'when ~ enters, if it\'s not a token, create two tokens that are copies of it,')
      .replace(/^until end of turn, (whenever you cast .+?), copy it\b/, '$1 this turn, copy that spell');
  }

  /** The amount X must be: "... X is the mana value of the exiled card." */
  function xIs(body) {
    const m = body.match(/^(.*)\. x is the mana value of (?:that|the exiled) card$/);
    return m && /exiled card/.test(m[1]) ? [m[1], { n: 'objs', of: 'linked', sum: 'mv' }] : null;
  }

  /** "Create that many ...": as many as the effect before it did something to. */
  function thatMany(env) {
    const last = words.priorKinds(env).at(-1);
    if (!last) return null;
    if (last.kind === 'edict' && !last.act && last.player === 'you') return { n: 'objs', of: 'gone' };
    if (last.kind === 'sacrifice' && String(last.target).startsWith('q:')) return { n: 'objs', of: 'gone' };
    if (last.kind === 'mill' && last.player === 'you') return { n: 'objs', of: last.exile ? 'exiledCards' : 'milled' };
    return null;
  }

  // --- clauses ------------------------------------------------------------------------------
  function clause(s, env) {
    let m;
    if ((m = s.match(/^(that creature|it) fights (target .+)$/)) && !env.targets.length && env.it === 'subject' && env.itKind === 'perm' && !env.subjectGone) {
      const b = h.obj(m[2], env, { group: false });
      return b === 'chosen0' ? [{ kind: 'fight', a: 'subject', b }] : null;
    }
    if ((m = s.match(/^each player gains control of all (.+?) they own$/))) { const q = h.noun(m[1]); return q && !q.ctl && !q.own ? [{ kind: 'ownersRegain', q: query(q) }] : null; }
    if ((m = s.match(/^sacrifice all (.+ you control)$/))) { const q = h.noun(m[1]); return q ? [{ kind: 'sacrifice', target: query(q) }] : null; }
    return printedTokens(s, env);
  }

  void singular;
  return { rules, choosePerm, clause, printed, line, cost, eventOf, condition, reword, xIs, thatMany };
}
