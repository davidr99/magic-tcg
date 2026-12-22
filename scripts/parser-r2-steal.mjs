// "Exile the top card of that player's library. You may play that card for as long as it remains exiled, and mana of
// any type can be spent to cast it": cards taken from a player, face up or face down, for somebody else to play. Used
// by parser-r2-mana.mjs.

const query = (o) => `q:${JSON.stringify(o)}`;

export function makeR2Steal(t) {
  const { noun, num, N, amount, effects } = t;
  const HAS = "(target opponent|target player|each opponent|that player|defending player|its owner|an opponent|their)(?:'s)?";
  /** Whose cards; pushes a target when one is chosen. */
  function whose(s, env) {
    if (s === 'their') return env.who ?? (env.trigger ? env.eventPlayer ?? (env.on === 'attacks' && env.it === 'self' ? 'opponent' : null) : null);
    if (s === 'its owner') return null;
    if (s === 'an opponent') return 'opponent';
    if (s === 'that player' && env.trigger && env.on === 'attacks' && env.it === 'self') return 'opponent';
    if (s === 'defending player') return env.trigger && env.on === 'attacks' ? 'opponent' : null;
    return t.player(s, env);
  }
  const card = (s) => { const q = s === 'cards' || s === 'card' ? {} : noun(s.replace(/cards$/, 'card'), { zone: 'card' }); return q && !q.ctl ? q : null; };
  const withQ = (q) => (Object.keys(q).length ? { q: query(q) } : {});
  const put = (down, what = 'pool') => (down ? { kind: 'exileDown', what } : { kind: 'place', what, to: 'exile' });

  /** The sentence(s) that exile the cards. Returns the effects and how many sentences they took. */
  function taking(list, env) {
    const s = list[0];
    const two = list.length > 1 ? `${s}. ${list[1]}` : '';
    let m;
    const top = (count, player, more = {}) => ({ kind: 'gather', from: ['top'], count, ...more, player });
    if ((m = s.match(new RegExp(`^exile the top (?:${N} cards|card) of ${HAS} (?:library|libraries)( face down)?$`)))) {
      const p = whose(m[2], env);
      const n = m[1] ? num(m[1]) : 1;
      return p && n ? { effects: [top(n, p), put(m[3])], used: 1 } : null;
    }
    if (/^exile the top card of each of those opponents' libraries$/.test(s) && env.trigger) return { effects: [top(1, 'opponent'), put(false)], used: 1 };
    if ((m = s.match(new RegExp(`^exile cards equal to (.+?) from the top of ${HAS} library$`))) || (m = s.match(new RegExp(`^${HAS} exiles the top x cards of their library( face down)?$`)))) {
      const mine = s.startsWith('exile');
      const per = mine ? amount(m[1], env) : env.hasX ? { n: 'x' } : null;
      if (!per) return null;
      let p;
      if (mine && m[2] === 'its owner') p = env.trigger && env.it === 'subject' && env.itKind === 'perm' ? 'ownerOfSubject' : null; else p = whose(mine ? m[2] : m[1], env);
      if (p === 'ownerOfSubject') return null;
      return p ? { effects: [top(1, p, { per }), put(mine ? false : m[2])], used: 1 } : null;
    }
    // Looked at first.
    if ((m = two.match(new RegExp(`^look at the top (card|two cards) of ${HAS} library(?:, then|\\.| and) exile (?:it|that card|those cards|them) face down`))) || (m = s.match(new RegExp(`^look at the top (card|two cards) of ${HAS} library(?:, then| and) exile (?:it|that card|those cards|them) face down$`)))) {
      const p = whose(m[2], env);
      return p ? { effects: [top(m[1] === 'card' ? 1 : 2, p), put(true)], used: m[0].length > s.length ? 2 : 1 } : null;
    }
    const seen = `^look at the top ${N} cards of ${HAS} library(?:, |\\. )exile ${N} of them face down(?:, then| and) put the (?:rest|other) (into their graveyard|on the bottom of (?:that|their) library(?: in a random order)?)$`;
    for (const [x, used] of [[s, 1], [two, 2]]) if ((m = x.match(new RegExp(seen)))) {
      const p = whose(m[2], env);
      const to = /graveyard/.test(m[4]) ? 'graveyard' : /random/.test(m[4]) ? 'bottomRandom' : 'bottom';
      if (!p) return null;
      if (to === 'bottom' && num(m[1]) - num(m[3]) !== 1) return null;
      return { effects: [top(num(m[1]), p), { kind: 'take', max: num(m[3]), to: 'none' }, { kind: 'place', what: 'pool', to, keep: true }, put(true, 'mem')], used };
    }
    // Graveyards and hands.
    if ((m = s.match(new RegExp(`^exile all (.*?cards) from ${HAS} graveyard$`)))) { const q = card(m[1]); const p = q && whose(m[2], env); return p ? { effects: [{ kind: 'gather', from: ['graveyard'], ...withQ(q), player: p }, put(false)], used: 1 } : null; }
    if (/^exile all opponents' graveyards$/.test(s)) {
      const k = list[1]?.match(/^choose an? (.*?card) exiled this way$/);
      const look = { kind: 'gather', from: ['graveyard'], player: 'opponent' };
      if (!k) return { effects: [look, put(false)], used: 1 };
      const q = card(k[1]);
      return q && { effects: [look, put(false), { kind: 'gather', from: ['mem'] }, { kind: 'take', ...withQ(q), max: 1, to: 'none' }], used: 2 };
    }
    if ((m = s.match(new RegExp(`^exile all cards from ${HAS} hand, then they draw that many cards$`)))) { const p = whose(m[1], env); return p ? { effects: [{ kind: 'gather', from: ['hand'], player: p }, put(false), { kind: 'draw', player: p, count: 1, per: { n: 'mem' } }], used: 1 } : null; }
    if (/^target opponent reveals their hand$/.test(s) && (m = list[1]?.match(/^you choose an? (.*?card) from (that player's graveyard or hand|it|that player's hand) and exile (?:it|that card)$/))) {
      const q = card(m[1]);
      const p = q && whose('target opponent', env);
      return p ? { effects: [{ kind: 'gather', from: ['hand', ...(/graveyard/.test(m[2]) ? ['graveyard'] : [])], player: p, reveal: true }, { kind: 'take', ...withQ(q), max: 1, to: 'exile' }], used: 2 } : null;
    }
    if ((m = s.match(new RegExp(`^exile an? (.*?card) from ${HAS} library at random$`)))) { const q = card(m[1]); const p = q && whose(m[2], env); return p ? { effects: [{ kind: 'gather', from: ['library'], ...withQ(q), player: p }, { kind: 'take', max: 1, to: 'exile', random: true }], used: 1 } : null; }
    if ((m = s.match(/^(that player|target opponent|each opponent) exiles cards from the top of their library until they exile an? (.*?card)$/)) && m[1] !== 'each opponent') { const q = card(m[2]); const p = q && whose(m[1], env); return p ? { effects: [{ kind: 'gatherUntil', player: p, ...withQ(q) }, { kind: 'place', what: 'pool', to: 'exile', keep: true }, put(false, 'mem')], used: 1 } : null; }
    if ((m = s.match(/^exile all (.+)$/)) && /^if|^for each card exiled this way/.test(list[1] ?? '')) { const q = noun(m[1]); return q && !q.ctl ? { effects: [{ kind: 'place', what: query(q), from: 'battlefield', to: 'exile' }], used: 1 } : null; }
    // One target, read by the usual rules.
    if (/^exile (?:another )?target .+ until ~ leaves the battlefield$/.test(s) && !env.targets.length) {
      const e = effects(s, env);
      return e?.length === 1 && e[0].kind === 'exile' && e[0].target === 'chosen0' && e[0].untilLeaves ? { effects: e, used: 1, what: 'chosen0' } : null;
    }
    if (/^exile target /.test(s) && !env.targets.length) {
      const e = effects(s, env);
      if (e?.length !== 1 || !(e[0].kind === 'exile' || (e[0].kind === 'fromGraveyard' && e[0].to === 'exile')) || e[0].target !== 'chosen0' || env.targets.length !== 1 || env.upTo) return null;
      return { effects: [{ kind: 'place', what: 'chosen0', to: 'exile' }], used: 1 };
    }
    return null;
  }

  const OBJ = '(?:it|them|that card|those cards|the exiled (?:nonland )?cards?|those exiled cards|cards exiled this way)';
  const LONG = '(?:it|they|that card|those cards|the exiled cards?) remains? exiled';
  /** "You may cast that card this turn, and mana of any type can be spent to cast it." */
  function allowed(text) {
    let s = text.replace(/^for each card exiled this way, /, '');
    const o = {};
    let m;
    if ((m = s.match(/,? and (?:mana of any type can be spent|you may spend mana as though it were mana of any (?:color|type)) to cast (?:it|them|that spell|those spells|the exiled card)$/))) { o.anyMana = true; s = s.slice(0, m.index); }
    let until;
    if ((m = s.match(new RegExp(`^(until end of turn|until the end of your next turn|for as long as ${LONG}), `)))) { until = m[1]; s = s.slice(m[0].length); }
    if ((m = s.match(/^during any turn you attacked with an? ([a-z]+)(?: or ([a-z]+))?, /))) { until = 'for'; o.if = { k: 'attackedAs', st: [m[1], m[2]].filter(Boolean).map((x) => x[0].toUpperCase() + x.slice(1)) }; s = s.slice(m[0].length); }
    if ((m = s.match(new RegExp(` (this turn|until end of turn|until the end of your next turn|for as long as ${LONG})$`)))) { if (until) return null; until = m[1]; s = s.slice(0, m.index); }
    if (!until || !(m = s.match(new RegExp(`^you may (play|cast|cast spells from among|play lands and cast spells from among|play cards from among) ${OBJ}$`)))) return null;
    return { kind: 'mayPlay', until: until.startsWith('for') ? 'always' : /next turn/.test(until) ? 'next' : 'turn', ...(m[1].startsWith('cast') ? { castOnly: true } : {}), ...o };
  }

  function wholes(text, env) {
    const s = text.trim().replace(/\.$/, '');
    const poisoned = s.match(/^each opponent who has three or more poison counters exiles the top card of their library( face down)?\. (.+)$/);
    if (poisoned) {
      const c = t.condition('an opponent has three or more poison counters', env);
      const e = c && wholes(`exile the top card of target opponent's library${poisoned[1] ?? ''}. ${poisoned[2]}`, { ...env, targets: [] });
      return e && [{ kind: 'cond', if: c, effects: JSON.parse(JSON.stringify(e).replaceAll('"chosen0"', '"opponent"')) }];
    }
    if (!/\bexiles? /.test(s) || !/you may (?:play|cast)|«/.test(s)) return null;
    const list = s.replace(/\. then /g, '. ').split('. ');
    const { targets, ...was } = env;
    const kept = [...targets];
    const undo = () => { for (const k of Object.keys(env)) delete env[k]; Object.assign(env, was, { targets: kept }); return null; };
    const got = taking(list, env);
    if (!got) return undo();
    const rest = list.slice(got.used);
    // "You may put a +1/+1 counter on ~. If you don't, you may cast the exiled card ..."
    if (rest.length === 2 && /^you may /.test(rest[0]) && /^if you don't, /.test(rest[1])) {
      const may = allowed(rest[1].replace(/^if you don't, /, ''));
      const does = may && effects(rest[0], { ...env, it: env.trigger && env.permanent ? 'self' : undefined, targets: [] });
      if (does?.length !== 1 || does[0].kind !== 'may' || does[0].otherwise || /"(?:mem|chosen\d)"/.test(JSON.stringify(does))) return undo();
      return [...got.effects, { ...does[0], otherwise: [may] }];
    }
    const at = rest.findIndex((x) => allowed(x));
    if (at < 0 || at > 1) return undo();
    const may = allowed(rest[at]);
    if (got.what) may.what = got.what;
    if (!may.anyMana && /^mana of any type can be spent to cast (?:it|them|that spell|those spells)$/.test(rest[at + 1] ?? '')) { may.anyMana = true; rest.splice(at + 1, 1); }
    if (/^if (?:that spell|a spell cast this way) would be put into (?:a|your) graveyard, exile it instead$/.test(rest[at + 1] ?? '')) { may.exileAfter = true; rest.splice(at + 1, 1); }
    const others = rest.filter((_x, i) => i !== at);
    let more = [];
    // "At the beginning of the next end step, if any of those cards remain exiled, return them to their owners' graveyards."
    if (/^at the beginning of the next end step, if any of those cards remain exiled, return them to their owners' graveyards$/.test(others.at(-1) ?? '') && at === 0) { others.pop(); more = [{ kind: 'delay', effects: [{ kind: 'place', what: 'mem', from: 'exile', to: 'graveyard' }] }]; }
    const late = more;
    if (others.length) {
      // What is left speaks of the card exiled, or of nothing named before.
      const inner = { ...env, it: undefined, itKind: undefined, who: undefined, targets: [...env.targets] };
      const own = /^you lose life equal to (?:its|that card's) mana value$/.test(others[0]) ? [{ kind: 'loseLife', player: 'you', amount: 1, per: { n: 'mem', sum: 'mv' } }] : null;
      if (own && others.length > 1) return undo();
      if (!own && /\b(?:it|its|that|them|those|exiled)\b/.test(others.join('. ').replace(/"[^"]*"/g, ''))) return undo();
      more = own ?? effects(others.join('. '), inner);
      if (!more || inner.targets.length !== env.targets.length) return undo();
    }
    return at === 0 ? [...got.effects, may, ...(more === late ? [] : more), ...late] : [...got.effects, ...more, may];
  }
  return { effects: wholes };
}
