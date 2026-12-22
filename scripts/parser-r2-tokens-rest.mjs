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

  const rules = [chooseOpponent, ordinals, andThose, permanentCopy, copyNext, copyThenReturn];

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
      if (!who || m[1] !== 'one or more' || (each && who !== 'self')) return null;
      return [{ on: 'countersPut', who: who === 'self' ? 'self' : query(who), it: who === 'self' ? 'self' : 'subject', eventAmount: true, ...(each ? { nth: 1 } : {}), def: { counter: ctrName(m[2]) } }];
    }
    if (each) return null;
    if ((m = t.match(new RegExp(`^you put (one or more) (${CTR}) counters on (an?|one or more) (.+)$`)))) {
      const q = h.noun(m[4].replace(/^other /, 'other '));
      if (!q) return null;
      return [{ on: 'countersPut', who: query(q), ...(m[3] === 'one or more' ? {} : { it: 'subject' }), eventAmount: m[3] !== 'one or more', def: { counter: ctrName(m[2]), putBy: 'you', ...(m[3] === 'one or more' ? { batch: true } : {}) } }];
    }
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
      // There is no command zone here, so a permanent whose ability works is on the battlefield.
      .replace(/ if ~ is in the command zone or on the battlefield, /, ' ')
      .replace(/^(whenever you activate an ability(?: of [^,]+)?), if it isn't a mana ability, /, "$1 that isn't a mana ability, ")
      .replace(/^whenever a player attacks (one or more of your opponents), that attacking player creates /, 'whenever you attack $1, you create ')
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
    if ((m = s.match(/^sacrifice all (.+ you control)$/))) { const q = h.noun(m[1]); return q ? [{ kind: 'sacrifice', target: query(q) }] : null; }
    return printedTokens(s, env);
  }

  void singular;
  return { rules, clause, printed, line, cost, eventOf, condition, reword, xIs, thatMany };
}
