// Mana made in unusual ways: with cards in hand, for what a permanent was paid with, lasting until end of turn after
// something else happened, from counters just removed, and sentences that limit mana made earlier in the same ability.
// Used by parser-r2-mana.mjs.

const query = (o) => `q:${JSON.stringify(o)}`;
const syms = (t) => [...t.toUpperCase().matchAll(/\{([^}]+)\}/g)].map((x) => x[1]);
const MADE = new Set(['addMana', 'manaChoice']);

export function makeR2OddMana(t, { limit, sets }) {
  const { noun, condition, effects } = t;

  /** Every effect in the list, however deep, that adds mana now. */
  function adders(list, out = []) {
    for (const e of list ?? []) {
      if (MADE.has(e.kind)) out.push(e);
      if (e.kind === 'delay' || e.kind === 'emblem' || e.kind === 'reflex') continue;
      adders(e.effects, out); adders(e.otherwise, out); adders(e.then, out);
      for (const o of e.options ?? []) adders(o.effects, out);
    }
    return out;
  }
  const KEEP = /\. (?:until end of turn, (?:you|they) don't lose this mana as steps and phases end|(?:you|they) don't lose this mana as steps and phases end until end of turn)$/;

  function wholes(text, env) {
    const s = text.trim().replace(/\.$/, '');
    let m;
    // Mana abilities are read on their own: they do not use the stack.
    if (env.permanent && !env.trigger && !env.manual && !/\btarget\b/.test(s)) return null;
    // Mana that stays, and mana that may only be spent on some things.
    if ((m = s.match(KEEP))) {
      const e = effects(s.slice(0, m.index), env);
      const all = adders(e);
      if (!all.length || all.some((x) => x.keep)) return null;
      for (const x of all) x.keep = true;
      return e;
    }
    const at = s.lastIndexOf('. ');
    const lim = at > 0 && /^(?:spend this mana only |this mana can't be spent )/.test(s.slice(at + 2)) ? limit(s.slice(at + 2)) : null;
    if (lim && !lim.rider) {
      const e = effects(s.slice(0, at), env);
      const all = adders(e);
      if (!all.length) return null;
      for (const x of all) { if (x.kind === 'addMana') Object.assign(x, lim); else Object.assign(x.m, lim); }
      return e;
    }
    // "Add {B}{B}{B}. Add {B}{B}{B}{B}{B} instead if there are seven or more cards in your graveyard."
    const swap = s.match(/^(add [^.]+)\. (add [^.]+) instead if ([^.]+)$/) ?? s.match(/^(add [^.]+)\. if ([^.,]+), (add [^.]+) instead$/);
    if (swap) {
      const [yes, when] = swap[3].startsWith('add ') ? [swap[3], swap[2]] : [swap[2], swap[3]];
      const c = condition(when, env);
      const more = c && effects(yes, { ...env, targets: [] });
      const less = more && effects(swap[1], { ...env, targets: [] });
      return less ? [{ kind: 'cond', if: c, effects: more, otherwise: less }] : null;
    }
    // Counters taken off, and mana for each of them.
    if ((m = s.match(/^(if ~ has an? ([a-z]+) counter on it, tap it and )?remove all ([a-z]+) counters from (?:~|it)\. add (.+) for each \3 counter removed this way$/)) && (!m[1] || m[2] === m[3])) {
      const per = { n: 'named', name: m[3] };
      const list = sets(m[4], { ...env });
      if (list?.length !== 1 || list[0].per || list[0].from) return null;
      const x = list[0];
      const add = x.units || (x.colors.length === 1 && x.colors[0] !== 'any') ? { kind: 'addMana', mana: x.units ?? Array(x.count ?? 1).fill(x.colors[0]), per } : { kind: 'manaChoice', m: { ...x, per, each: true } };
      const all = [...(m[1] ? [{ kind: 'tap', target: 'self' }] : []), add, { kind: 'removeCounters', target: 'self', name: m[3] }];
      return [{ kind: 'cond', if: { k: 'counters', name: m[3], min: 1 }, effects: all }];
    }
    if ((m = s.match(/^remove all ([a-z]+) counters from ~\. if no counters were removed this way, (.+?)\. otherwise, (.+)$/)) && env.permanent) {
      const none = effects(m[2], { ...env, targets: [] });
      const some = none && effects(m[3], { ...env, targets: [] });
      return some && !/chosen\d/.test(JSON.stringify([none, some])) ? [{ kind: 'cond', if: { k: 'counters', name: m[1], min: 1 }, effects: [{ kind: 'removeCounters', target: 'self', name: m[1] }, ...some], otherwise: none }] : null;
    }
    // Sacrificing any number of things for mana.
    if ((m = s.match(/^(?:(?:you|your team) may )?sacrifice any number of (.+?)(?:, then add that much (\{[wubrgc]\})|\. for each (?:creature|land|artifact) sacrificed this way, you add ((?:\{[wubrgc]\})+))$/))) {
      const q = noun(m[1]);
      if (!q || q.ctl) return null;
      return [{ kind: 'gather', from: ['battlefield'], q: query({ ...q, ctl: 'you' }) }, { kind: 'take', min: 0, max: 99, to: 'none' }, { kind: 'sacrifice', target: 'mem' }, { kind: 'addMana', mana: syms(m[2] ?? m[3]), per: { n: 'mem' } }];
    }
    // Shown cards.
    if ((m = s.match(/^reveal any number of (.+?) (?:in|from) your hand\. add ((?:\{[wubrgc]\})+) for each card revealed this way$/))) {
      const q = noun(m[1], { zone: 'card' });
      return q && [{ kind: 'gather', from: ['hand'], q: query(q) }, { kind: 'take', min: 0, max: 99, to: 'none', reveal: true }, { kind: 'addMana', mana: syms(m[2]), per: { n: 'mem' } }];
    }
    if ((m = s.match(/^each player reveals the top card of their library\. for each nonland card revealed this way, add ((?:\{[wubrgc]\})+) and you gain (\d+) life\. then each player draws a card$/))) {
      const per = { n: 'mem', q: query({ nt: ['land'] }) };
      return [{ kind: 'gather', from: ['top'], count: 1, player: 'eachPlayer', reveal: true }, { kind: 'addMana', mana: syms(m[1]), per }, { kind: 'gainLife', player: 'you', amount: Number(m[2]), per }, { kind: 'draw', player: 'eachPlayer', count: 1 }];
    }
    // "If you do" is always true when an untapped creature was tapped.
    if ((m = s.match(/^(tap target untapped .+?)\. if you do, (add .+)$/)) && !env.targets.length) {
      const e = effects(m[1], env);
      if (!e || env.targets.length !== 1) return null;
      const more = effects(m[2], env);
      return more && env.targets.length === 1 ? [...e, ...more] : null;
    }
    if (/^double the amount of each type of unspent mana you have$/.test(s)) return [{ kind: 'doubleMana' }];
    return null;
  }

  function clause(text, env) {
    const s = text.trim();
    let m;
    // "You add {R}", after somebody else did something.
    if ((m = s.match(/^you (add .+)$/)) && (!env.permanent || env.trigger || env.manual)) return t.clause(m[1], env);
    if (env.trigger && env.eventAmount && (m = s.match(/^add that much (?:mana (of any one color|in any combination of (?:colors|\{[wubrgc]\} and\/or \{[wubrgc]\}))|(\{[wubrgc]\}))$/))) {
      if (m[2]) return [{ kind: 'addMana', mana: syms(m[2]), per: { n: 'event' } }];
      return [{ kind: 'manaChoice', m: { colors: /\{/.test(m[1]) ? syms(m[1]) : ['any'], ...(m[1] === 'of any one color' ? {} : { each: true }), per: { n: 'event' } } }];
    }
    return null;
  }

  function whether(text, env = {}) {
    const s = text.trim();
    let m;
    if (/^you have the initiative$/.test(s)) return { k: 'hasInitiative' };
    if (/^you've completed a dungeon$/.test(s)) return { k: 'doneDungeon' };
    if (/^a card is exiled with ~$/.test(s) && env.permanent !== false) return { k: 'amt', a: { n: 'linkedCards' }, min: 1 };
    if ((m = s.match(/^you control creatures named ([a-z' -]+) and ([a-z' -]+)$/))) return { k: 'and', all: [m[1], m[2]].map((x) => ({ k: 'count', q: query({ t: ['creature'], name: [t.rules.title(x)], ctl: 'you' }), min: 1 })) };
    if ((m = s.match(/^(?:it|that card) was an? (.*?card)$/)) && env.targets?.length === 1 && /"z":"gy"/.test(env.targets[0])) { const q = noun(m[1], { zone: 'card' }); return q && { k: 'is', of: 'chosen0', q: query(q) }; }
    if ((m = s.match(/^that (?:land|creature|artifact|permanent) is an? (.+)$/)) && env.trigger && env.it === 'subject') { const q = noun(m[1]); return q && !q.ctl ? { k: 'is', of: 'subject', q: query(q) } : null; }
    return null;
  }

  function per(text, env = {}) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^(artifact|creature|land|permanent) you control named ~$/)) && env.cardName) return { n: 'count', q: query({ ...(m[1] === 'permanent' ? {} : { t: [m[1]] }), ctl: 'you', name: [env.cardName] }) };
    if (/^card named ~ in each graveyard$/.test(s) && env.cardName) return { n: 'count', q: query({ z: 'gy', name: [env.cardName] }) };
    if (/^of your opponents who lost life this turn$/.test(s)) return { n: 'when', if: { k: 'turn', f: 'lost', who: 'opp', min: 1 } };
    return null;
  }

  function howMuch(text, env = {}) {
    const s = text.trim();
    const m = s.match(/^the exiled creature's (power|toughness|mana value)$/);
    if (m && env.paidExile) return { n: 'paid', of: m[1] === 'mana value' ? 'mv' : m[1] };
    return null;
  }

  function cost(p, c) {
    if (c.take || c.sac || c.discard || c.bounce || c.exileGy || c.tapOther) return false;
    let m;
    if (p === 'exile ~ from your hand') { c.exileSelf = true; c.fromHand = true; return true; }
    if ((m = p.match(/^remove one or more ([a-z]+) counters from ~$/)) && !c.counter && !c.counterX) { c.counterX = m[1]; return true; }
    if (/^(?:exile a card from your hand|collect evidence \d+|(?:sacrifice|tap) x )/.test(p)) {
      const pay = t.payOne(p);
      if (!pay?.take) return false;
      c.take = pay.take;
      return true;
    }
    return false;
  }

  const WORD = /^(?!(?:Boast|Exhaust|Power-up|Channel|Max speed|Forecast|Cohort|Companion|Equip|Ward|Cycling|Craft|Grandeur|Unlock|Ninjutsu|Level|Reinforce|Suspend|Awaken|Impending|Saddle|Crew|Waterbend|LEVEL)\b)([A-Z][A-Za-z' ,-]*) — (?=(?:\{[^}]+\}|Sacrifice |Discard |Tap |Pay |Exile |Remove )[^\n"]*: )/gm;
  function reword(text) {
    return text.replace(WORD, (x, w) => (/^[IVX, ]+$/.test(w) ? x : ''))
      .replace(/\bActivate only during an opponent's turn\b/g, "Activate only if it's not your turn")
      .replace(/^([^\n"]*)\b([Ff])orage((?:, [^\n":]*)?: (?!.*\b(?:once|Activate)\b)[^\n"]*)$/gm, (_x, a, f, b) => `${a}${f === 'F' ? 'E' : 'e'}xile three cards from your graveyard${b}\n${a}${f === 'F' ? 'S' : 's'}acrifice a Food${b}`)
      .replace(/^(\{T\}, Remove one or more ([a-z]+) counters from [^:\n]+: Add )that much (\{[WUBRGC]\})/gm, '$1X mana of $3');
  }
  return { effects: wholes, clause, condition: whether, each: per, amount: howMuch, cost, reword };
}
