// Clauses about moving cards between zones, copying and chance: looking at or revealing the top cards,
// searching, returning, exiling, casting without paying, copies, coins, dice, votes, dungeons.
// Used by card-parser.mjs. Like the rest of the parser it returns null for anything it does not fully understand.
import { makeZoneWords } from './parser-zone-words.mjs';

/** `p` holds the parser's own helpers (noun, clause, effects, condition, amount, player, ...). */
export function makeZones(p) {
  const { num, query, N, COUNTERS } = p;
  const words = makeZoneWords(p);
  const { card, qty, dest, exceptOf } = words;
  const amt = (a, min, max) => ({ k: 'amt', a, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
  const got = amt({ n: 'mem' }, 1);
  const none = amt({ n: 'mem' }, undefined, 0);
  /** "You may exile two cards": exactly that many, or none and nothing happens. */
  const several = (e) => { const t = e.at(-1); return t.kind === 'take' && t.min === undefined && t.max > 1 && t.max < 99; };
  const allOrNone = (e, then, what, env) => (e.length === 2 && e[0].kind === 'gather' && !e[1].mv && !e[1].per && !e[1].q
    ? [e[0], { kind: 'cond', if: amt({ n: 'mem' }, e[1].max), effects: [{ kind: 'playerMay', who: 'you', prompt: p.sentence(what, env), effects: [e[1], ...then] }] }] : null);
  const snap = (env) => ({ ...env, targets: [...env.targets] });
  const back = (env, s) => { for (const k of Object.keys(env)) delete env[k]; Object.assign(env, snap(s)); };
  const quoted = /["“]/;

  /** Pronouns now mean the remembered cards. */
  const those = (env, to) => { env.it = 'mem'; env.itKind = to === 'battlefield' ? 'perm' : 'card'; env.itCount = undefined; };
  const isYou = (a) => a === undefined || a === 'you';
  const forActor = (env) => (isYou(env.actor) ? {} : { player: env.actor });
  const byActor = (env) => (isYou(env.actor) ? {} : { who: env.actor });
  /** Cards another player puts onto the battlefield are theirs. */
  const howFor = (env, how) => { const h = { ...how, ...(isYou(env.actor) ? {} : { ownerControls: true }) }; return Object.keys(h).length ? { how: h } : {}; };

  const TOP = '(?:your|their) library';
  const PRON = '(?:it|that card|them|those cards|the card|the chosen cards?|the exiled cards?|that creature|those creatures|that land|those lands|the revealed cards?)';

  // -------------------------------------------------------------------------
  // Steps on the pool of cards being looked at
  // -------------------------------------------------------------------------
  /** "you may put up to two creature cards from among them into your hand", "put the rest on the bottom ...". */
  function poolStep(text, env) {
    const s = text.trim().replace(/^then /, '').replace(/^you may then /, 'you may ');
    let m;
    if ((m = s.match(/^(?:put )?(?:the rest|the others?|the other cards?|the remaining cards|all other cards revealed this way|the rest of the revealed cards|the rest of those cards|the rest of them|the cards not put (?:.+) this way|all revealed cards not put into your hand this way|the other two|all cards revealed this way that weren't put (?:.+)) (?:back )?(.+)$/))) {
      const d = dest(m[1], env);
      if (!d || d.to === 'battlefield' && !isYou(env.actor)) return null;
      if (d.ordered) return [{ kind: 'take', max: 99, ...byActor(env), to: d.to, ordered: true }];
      return [{ kind: 'place', what: 'pool', to: d.to, ...(d.how ? { how: d.how } : {}), keep: true }];
    }
    if (/^put (?:them|those cards|the cards) back(?: on top of (?:your|their) library)? in any order$/.test(s) || /^put (?:them|those cards) (?:back )?on top of (?:your|their|that player's) library in any order$/.test(s)) return [{ kind: 'take', max: 99, ...(env.lookWho ? { who: env.lookWho } : byActor(env)), to: 'top', ordered: true }];
    if (/^put (?:it|that card) back$/.test(s)) return [];
    if (/^you may reveal (?:it|that card) and put (?:it|that card) into your hand$/.test(s) && env.it === 'mem') return [{ kind: 'playerMay', who: env.actor ?? 'you', prompt: 'Reveal that card and put it into your hand?', effects: [{ kind: 'showMem' }, { kind: 'place', what: 'mem', to: 'hand' }] }];
    if ((m = s.match(/^(you may )?put any number of (?:them|those cards) (on the bottom of (?:your|their|that player's) library(?: in (?:any|a random) order)?|into (?:your|their) graveyard)$/))) { const d = dest(m[2], env); return d ? [{ kind: 'take', min: 0, max: 99, ...(env.lookWho ? { who: env.lookWho } : byActor(env)), to: d.to }] : null; }
    if ((m = s.match(/^(you may )?(reveal|put|choose|exile|discard) (.+)$/))) {
      const may = !!m[1];
      let body = m[3];
      let to = m[2] === 'exile' ? { to: 'exile' } : { to: 'none' };
      if (m[2] === 'discard') return null;
      if (m[2] === 'put') {
        // The destination is the last phrase that reads as one.
        let found;
        for (const at of [...body.matchAll(/ (?=into |onto |on (?:top|the bottom) |back )/g)].map((x) => x.index)) { const d = dest(body.slice(at + 1), env); if (d) { found = { d, body: body.slice(0, at) }; break; } }
        if (!found) return null;
        to = found.d;
        body = found.body;
      }
      if (new RegExp(`^${PRON}$`).test(body)) {
        if (m[2] === 'choose' || (env.it !== 'mem' && env.it !== undefined && env.itKind !== 'card')) return null;
        if (m[2] === 'reveal') return null;
        const move = { kind: 'place', what: 'mem', to: to.to, ...(to.how || !isYou(env.actor) ? howFor(env, to.how) : {}) };
        if (to.ordered && !/^(?:it|that)/.test(body)) return null;
        those(env, to.to);
        return may ? [{ kind: 'playerMay', who: env.actor ?? 'you', prompt: p.sentence(s.replace(/^you may /, ''), env), effects: [move] }] : [move];
      }
      const src = /(?: from among (?:them|those cards|the revealed cards|the milled cards|the exiled cards|(?:the )?cards (?:milled|revealed|exiled) this way)| of (?:them|those cards)| from (?:it|among it)| revealed this way| milled this way)$/;
      const had = src.test(body);
      body = body.replace(src, '');
      const q = qty(body, env);
      if (!q) return null;
      const only = q.rest === '' ? { q: {} } : card(q.rest, env);
      if (!only || (!had && q.rest !== '' && !/^cards?$/.test(q.rest)) ) return null;
      const min = may || q.upTo ? 0 : undefined;
      const e = {
        kind: 'take', ...(Object.keys(only.q).length ? { q: query(only.q) } : {}), ...(only.mv ? { mv: only.mv } : {}), ...(min === 0 ? { min } : {}), max: q.max, ...(q.per ? { per: q.per } : {}),
        ...(env.lookWho ? { who: env.lookWho } : byActor(env)), to: to.to, ...howFor(env, to.how), ...(m[2] === 'reveal' ? { reveal: true } : {}), ...(to.ordered && q.max !== 1 ? { ordered: true } : {}),
      };
      those(env, to.to);
      env.taken = true;
      return [e];
    }
    // "one into your hand and the other on the bottom": the verb came earlier.
    if (env.inPut && /^(?:one|two|three) /.test(s)) return poolStep(`put ${s}`, env);
    if ((m = s.match(/^(?:shuffle|shuffle your library)$/))) return [{ kind: 'shuffle', player: env.actor ?? 'you' }];
    return null;
  }

  /** A sentence made of pool steps and ordinary clauses. */
  function poolSentence(text, env) {
    const before = snap(env);
    const whole = poolStep(text, env);
    if (whole) return whole;
    back(env, before);
    const put = /^(?:you may )?put /.test(text) || env.inPut;
    for (const sep of ['. ', ', then ', ', and ', ' and ', ', ']) {
      for (let at = text.indexOf(sep); at > 0; at = text.indexOf(sep, at + 1)) {
        env.inPut = false;
        const left = poolSentence(text.slice(0, at), env);
        env.inPut = put;
        const right = left && poolSentence(text.slice(at + sep.length), env);
        env.inPut = false;
        if (right) return [...left, ...right];
        back(env, before);
      }
    }
    const plain = env.taken || env.it === 'mem' ? p.clause(text, env) : null;
    if (plain) return plain;
    back(env, before);
    return null;
  }

  /** Follow-up sentences on the same cards, as many as fit. */
  function follow(list, at, env) {
    const out = [];
    let i = at;
    while (i < list.length) {
      const before = snap(env);
      const line = list[i];
      let k;
      let e = null;
      if ((k = line.match(/^if you (?:don't|didn't) (put (?:the|that|a|it)(?: card)? (?:onto the battlefield|into your hand)|cast (?:it|that card|the card))(?: this way)?, (.+)$/)) && env.it === 'mem') {
        const e2 = snap(env);
        e2.itKind = 'card';
        const inner = poolSentence(k[2], e2) ?? p.effects(k[2], e2);
        e = inner && e2.targets.length === env.targets.length ? [{ kind: 'cond', if: { k: 'memIn', zone: k[1].startsWith('cast') ? 'exile' : 'library' }, effects: inner }] : null;
      } else if ((k = line.match(/^if (?:it's|that card is|the card is|a|an) (.+?), (.+)$/)) && env.it === 'mem' && env.itKind === 'card') {
        const at = line.slice(3);
        for (let c = at.indexOf(', '); c > 0 && !e; c = at.indexOf(', ', c + 1)) {
          const cnd = condition(at.slice(0, c), env);
          if (!cnd) continue;
          const e2 = snap(env);
          const text = at.slice(c + 2);
          const inner = poolSentence(text, e2) ?? p.effects(text, e2);
          if (inner && e2.targets.length === env.targets.length) { e = [{ kind: 'cond', if: cnd, effects: inner }]; }
        }
      } else if ((k = line.match(/^otherwise, (.+)$/)) && out.at(-1)?.kind === 'cond' && !out.at(-1).otherwise && env.it === 'mem') {
        const e2 = snap(env);
        const inner = poolSentence(k[1], e2) ?? p.effects(k[1], e2);
        if (inner && e2.targets.length === env.targets.length) { out.at(-1).otherwise = inner; i++; continue; }
      } else if ((k = line.match(/^if you (don't|do|can't|didn't)(?: put (?:a|any) cards? .+ this way| reveal a card this way)?, (.+)$/)) && env.it === 'mem') {
        const yes = k[1] === 'do';
        const e2 = snap(env);
        const inner = p.effects(k[2], e2);
        e = inner && e2.targets.length === env.targets.length ? [{ kind: 'cond', if: yes ? got : none, effects: inner }] : null;
        // The choice was whether to move the cards, not whether there are any.
        const last = out.at(-1) ?? env.lastStep;
        const moved = last?.kind === 'cond' && last.effects.length === 1 ? last.effects[0] : last;
        if (e && moved?.kind === 'playerMay' && moved.effects.some((x) => x.kind === 'place' && x.what === 'mem' && ['hand', 'battlefield'].includes(x.to))) {
          const still = { k: 'memIn', zone: 'aside' };
          e[0].if = yes ? { k: 'not', c: still } : still;
        }
      } else e = poolSentence(line, env);
      if (!e) { back(env, before); break; }
      out.push(...e);
      i++;
    }
    return { effects: out, used: i - at };
  }

  // -------------------------------------------------------------------------
  // Sentences that start with a set of cards
  // -------------------------------------------------------------------------
  /** Whose cards: returns the player and whether the text reads "your". */
  function owner(text, env) {
    if (text === 'your') return env.actor ?? 'you';
    if (text === 'their') return env.actor && !isYou(env.actor) ? env.actor : env.who ?? null;
    if (text === "that player's") return env.who ?? (env.trigger ? env.eventPlayer ?? null : null);
    if (text === "target opponent's" || text === "target player's") return p.player(text.slice(0, -2), env);
    if (text === "each opponent's") return 'eachOpponent';
    if (text === "each player's") return 'eachPlayer';
    if (text === "its controller's") return p.player('its controller', env);
    if (text === "defending player's") return env.trigger && env.on === 'attacks' ? 'opponent' : null;
    return null;
  }
  const OWNER = "(your|their|that player's|target opponent's|target player's|each opponent's|each player's|its controller's|defending player's)";

  function countOf(word, tail, env) {
    if (word === undefined) return { count: 1 };
    if (word === 'x') { const per = tail ? p.amount(tail, { ...env, hasX: false }) : env.hasX ? { n: 'x' } : null; return per ? { count: 1, per } : null; }
    if (word === 'that many') return env.eventAmount ? { count: 1, per: { n: 'event' } } : null;
    return !tail && num(word) ? { count: num(word) } : null;
  }

  /** Try to read sentences from the start of `list`. Returns { effects, used } or null. */
  function multi(list, env, out) {
    const line = list[0].replace(/^then /, '');
    const before = snap(env);
    const attempt = (fn) => { const r = fn(); if (!r) back(env, before); return r; };
    const prev = out[out.length - 1];
    let m;
    if ((m = line.match(/^otherwise, (.+)$/)) && prev?.kind === 'cond' && !prev.otherwise) {
      const n = env.targets.length;
      return attempt(() => { const e = p.effects([m[1], ...[]].join('. '), env); if (!e || env.targets.length !== n) return null; prev.otherwise = e; return { effects: [], used: 1 }; });
    }
    const r = attempt(() => start(line, list, env)) ?? attempt(() => actorSentence(line, list, env)) ?? attempt(() => chance(line, list, env)) ?? attempt(() => misc(line, list, env, out));
    if (r) return r;
    // "scry 2, then reveal the top card of your library. If it's ...": the pattern starts halfway.
    for (const sep of [', then ', ', and ', ' and ', '. ']) {
      for (let at = line.indexOf(sep); at > 0; at = line.indexOf(sep, at + 1)) {
        const right = line.slice(at + sep.length);
        if (!/^(?:you may )?(?:search|reveal|look|exile|mill|flip|roll|clash|copy|each player|each opponent|target|that player|its controller|put|return|choose)/.test(right)) continue;
        const got2 = attempt(() => {
          const left = p.parseSentence(line.slice(0, at), env);
          const more = left && multi([right, ...list.slice(1)], env, []);
          return more ? { effects: [...left, ...more.effects], used: more.used } : null;
        });
        if (got2) return got2;
      }
    }
    return null;
  }

  /** "Each player searches their library ...": the same text in the second person, done by someone else. */
  function actorSentence(line, list, env) {
    const m = line.match(/^(each player|each opponent|target player|target opponent|that player|its controller|that creature's controller|that permanent's controller|that land's controller|its owner|you) (may )?(searches|search|puts|put|reveals|reveal|exiles|exile|returns|return|shuffles|shuffle|looks at|discards|discard) (.+)$/);
    if (!m || (m[1] === 'you' && !m[2])) return null;
    if (/^you$/.test(m[1])) return null;
    const w = m[1] === 'its owner' ? null : p.player(m[1].replace(/^that (?:permanent|land)'s/, "that creature's"), env);
    if (!w) return null;
    const verb = m[3].replace(/^(search|shuffl)es$/, (x) => (x === 'searches' ? 'search' : 'shuffle')).replace(/^looks at$/, 'look at').replace(/s$/, '');
    let text = `${verb} ${m[4]}`.replace(/\btheir\b/g, 'your').replace(/\bthey\b/g, 'you').replace(/\bputs\b/g, 'put').replace(/\bshuffles\b/g, 'shuffle').replace(/\breveals\b/g, 'reveal').replace(/\bexiles\b/g, 'exile').replace(/\bdiscards\b/g, 'discard').replace(/\breturns\b/g, 'return').replace(/\bdraws\b/g, 'draw');
    if (/\bthat player\b|\btarget\b/.test(text)) return null;
    const group = w === 'eachPlayer' || w === 'eachOpponent';
    const inner = { ...env, targets: [...env.targets], actor: group ? 'each' : w, who: w };
    const more = list.slice(1).map((x) => (/^(?:then )?(?:they|that player|that player may|each player|its controller) (?:puts?|shuffles?|exiles?)/.test(x) ? x.replace(/^(then )?(?:they|that player|each player|its controller) /, '').replace(/\btheir\b/g, 'your').replace(/^puts /, 'put ').replace(/^shuffles /, 'shuffle ').replace(/^exiles /, 'exile ') : x));
    // Only sentences about the same player's cards may be folded in.
    const tail = [];
    for (let i = 0; i < more.length && more[i] !== list[i + 1]; i++) tail.push(more[i]);
    if (/^if you search your library this way, shuffle$/.test((list[1] ?? '').replace('they search their', 'you search your'))) tail.unshift('if you search your library this way, shuffle');
    const r = start(text, [text, ...tail], inner) ?? (() => { const e = own(text, inner); return e ? { effects: e, used: 1 } : null; })();
    if (!r || r.used < 1 + tail.length) return null;
    env.targets = inner.targets;
    env.who = w;
    env.it = inner.it; env.itKind = inner.itKind;
    let effects = r.effects;
    // "you" inside would mean the ability's controller.
    if (/"player":"you"|"who":"you"/.test(JSON.stringify(effects))) return null;
    if (m[2]) effects = [{ kind: 'playerMay', who: group ? 'each' : w, prompt: p.sentence(text, env), effects }];
    return { effects: group ? [{ kind: 'eachDoes', player: w, effects }] : effects, used: r.used };
  }

  function start(line, list, env) {
    let m;
    const go = (first, tail) => {
      // What the first sentence goes on to say, then the sentences after it.
      const head = tail ? poolSentence(tail, env) : [];
      if (!head) return null;
      const f = follow(list, 1, env);
      return { effects: [...first, ...head, ...f.effects], used: 1 + f.used };
    };
    // Kinship.
    if (line === 'you may look at the top card of your library' && list[1] === 'if it shares a creature type with ~, you may reveal it' && /^if you do, /.test(list[2] ?? '')) {
      const e = p.effects([list[2].replace(/^if you do, /, ''), ...list.slice(3)].join('. '), env);
      if (!e || env.targets.length) return null;
      return { effects: [{ kind: 'gather', from: ['top'], count: 1 }, { kind: 'take', max: 0, to: 'none', add: true }, { kind: 'cond', if: { k: 'sharesType' }, effects: [{ kind: 'may', prompt: 'Reveal the top card of your library?', effects: [{ kind: 'showMem' }, ...e] }] }], used: list.length };
    }
    // Look at / reveal / exile / mill the top cards.
    if ((m = line.match(new RegExp(`^(you may )?(look at|reveal|exile|mill) the top (?:(${N}|x|that many) cards|card) of ${OWNER} library(?:, where x is ([^,]+?))?(?:(?:, then|,? and|,) (.+))?$`)))) {
      const n = countOf(m[3], m[6], env);
      const w = n && owner(m[5], env);
      if (!w || (m[1] && list.length > 1 && !/^(?:if you do|exile)/.test(list[1]) && m[2] !== 'look at')) return null;
      const mine = w === 'you';
      if (!mine && m[2] === 'mill') return null;
      const e = [{ kind: 'gather', from: ['top'], ...(mine ? {} : { player: w }), ...(n.count !== 1 || n.per ? { count: n.count } : { count: 1 }), ...(n.per ? { per: n.per } : {}), ...(m[2] === 'reveal' ? { reveal: true } : {}) }];
      if (m[2] === 'exile') e.push({ kind: 'place', what: 'pool', to: 'exile' });
      if (m[2] === 'mill') e.push({ kind: 'place', what: 'pool', to: 'graveyard' });
      env.it = 'mem'; env.itKind = 'card';
      if (!mine && (m[2] === 'look at' || m[2] === 'reveal')) env.lookWho = 'you';
      const r = go(e, m[7]);
      delete env.lookWho;
      if (!r) return null;
      if (r.used === 1 && !m[7]) {
        if (m[2] === 'mill') return null;
        // Looking and leaving the cards alone: they still have to be seen.
        if (m[2] === 'look at') return m[1] || !list[1] || !/\b(?:it|that card|them|those cards)\b/.test(list[1]) ? { effects: [...e, { kind: 'take', max: 0, to: 'none', add: true }], used: 1 } : list[1].startsWith('you may ') || list[1].startsWith('if ') ? { effects: [...e, { kind: 'take', max: 0, to: 'none', add: true }], used: 1 } : null;
        if (m[1]) return null;
        return { effects: e, used: 1 };
      }
      return m[1] ? { effects: [{ kind: 'may', prompt: p.sentence(line.replace(/^you may /, ''), env), effects: r.effects }], used: r.used } : r;
    }
    if ((m = line.match(new RegExp(`^mill (${N}) cards?(?:(?:, then| and) (.+))?$`))) && list.length + (m[3] ? 1 : 0) > 1 && isYou(env.actor)) {
      const e = [{ kind: 'gather', from: ['top'], count: num(m[1]) }, { kind: 'place', what: 'pool', to: 'graveyard' }];
      env.it = 'mem'; env.itKind = 'card';
      const r = go(e, m[3]);
      return r && (r.used > 1 || m[3]) ? r : null;
    }
    // Reveal until.
    if ((m = line.match(new RegExp(`^(reveal|exile) cards from the top of ${OWNER} library until (?:you|they|that player) (?:reveals?|exiles?) (${N}|x) (.+?)(?:(?:, then|,? and|,) ((?:put|then|exile|shuffle|each|that) .+))?$`)))) {
      const n = countOf(m[3] === 'x' ? 'x' : m[3], undefined, env);
      const c = n && card(m[5], env);
      const w = c && !c.mv && owner(m[2], env);
      if (!w || !Object.keys(c.q).length) return null;
      const mine = w === 'you';
      env.until = true;
      const e = [{ kind: 'gatherUntil', ...(mine ? {} : { player: w }), q: query(c.q), ...(n.count !== 1 ? { count: n.count } : {}), ...(n.per ? { per: n.per } : {}) }];
      if (m[1] === 'exile') e.push({ kind: 'place', what: 'pool', to: 'exile', keep: true }, { kind: 'place', what: 'mem', to: 'exile' });
      env.it = 'mem'; env.itKind = 'card';
      // Without "the rest", "those cards" are everything that was revealed.
      const tail = [m[6] ?? '', ...list.slice(1)].join('. ');
      if (/\b(?:those cards|them|the revealed cards|the cards)\b/.test(tail)) {
        if (/\brest\b|\bother\b/.test(tail) ? n.count === 1 && !n.per : !/^put (?:those cards|them) into (?:your|their) graveyard$/.test(m[6] ?? '') || list.length > 1) return null;
        if (!/\brest\b|\bother\b/.test(tail)) return { effects: [...e, { kind: 'place', what: 'pool', to: 'graveyard', keep: true }, { kind: 'place', what: 'mem', to: 'graveyard' }], used: 1 };
      }
      const saved = env.actor;
      if (!mine) env.actor = w;
      const r = go(e, m[6]);
      env.actor = saved;
      return r && (r.used > 1 || m[6] || m[1] === 'exile') ? r : null;
    }
    // Searching.
    if ((m = line.match(/^(you may )?search (your library|your graveyard, hand, and\/or library|your graveyard, your hand, and\/or your library|your library and\/or graveyard|your library and graveyard|your hand and\/or library|your library, hand, and\/or graveyard|your hand, library, and\/or graveyard|(?:target player|target opponent|that player|its controller)'s library) for (.+?), (.+)$/))) return search(m, list, env);
    // Hands.
    if ((m = line.match(/^(?:(target (?:player|opponent)|that player|each opponent) reveals their hand|look at (target (?:player|opponent)|that player|each opponent)'s hand)(?:(?:,| and|, then) (.+))?$/))) {
      const w = p.player(m[1] ?? m[2], env);
      if (!w || w === 'eachPlayer') return null;
      const e = [{ kind: 'gather', from: ['hand'], player: w, ...(m[1] ? { reveal: true } : {}) }];
      env.it = undefined; env.itKind = undefined;
      const r = handSteps(m[3] ? [m[3], ...list.slice(1)] : list.slice(1), env, w);
      if (r) return { effects: [...e, ...r.effects], used: r.used + (m[3] ? 0 : 1) };
      const all = m[1] && m[3]?.match(/^discards all (.+? cards)$/);
      const which = all && card(all[1], env);
      if (which && !which.mv && Object.keys(which.q).length && !/ (?:of|with|named) /.test(all[1])) return { effects: [...e, { kind: 'take', q: query(which.q), max: 99, to: 'discard' }], used: 1 };
      if (m[3]) return null;
      if (list[1] && /\b(?:it|from it|that hand|that card|those cards|this way)\b/.test(list[1])) return null;
      return { effects: m[1] ? e : [...e, { kind: 'take', max: 0, to: 'none' }], used: 1 };
    }
    if ((m = line.match(/^(target (?:player|opponent)|that player|each opponent|each player) reveals a card at random from their hand$/))) {
      const w = p.player(m[1], env);
      if (!w || /^each/.test(w)) return null;
      env.it = 'mem'; env.itKind = 'card';
      const f = follow(list, 1, env);
      return { effects: [{ kind: 'gather', from: ['randomHand'], player: w, count: 1, reveal: true }, ...f.effects], used: 1 + f.used };
    }
    return null;
  }

  /** What happens to a hand that was just revealed: "you choose a nonland card from it. that player discards that card". */
  function handSteps(list, env, w) {
    const text = [];
    for (let i = 0; i < Math.min(list.length, 3); i++) {
      text.push(list[i]);
      const m = text.join('. ').match(/^(?:you |then )?(may )?choose (.+?) from (?:it|among them|that hand)( with mana value [^.,]+? or (?:less|greater))?(?:,? and |\. (?:if you do, )?|, then )(.+)$/);
      if (!m) continue;
      const q = qty(m[2], env);
      const c = q && (q.rest === '' ? null : card(q.rest + (m[3] ?? ''), env));
      if (!c || (/\. if you do, /.test(m[0]) && !m[1])) continue;
      const to = (() => {
        const t = m[4];
        if (/^(?:that player|they) exiles? (?:that card|it)$/.test(t)) return { to: 'exile' };
        if (/^(?:that player|they|that opponent) discards? (?:that card|it|those cards|them)$/.test(t)) return { to: 'discard' };
        if (/^exile (?:that card|it|those cards|them)$/.test(t)) return { to: 'exile' };
        if (/^exile (?:that card|it) until ~ leaves the battlefield$/.test(t) && env.permanent) return { to: 'exile', until: true };
        const k = t.match(/^(?:put|that player puts|they put) (?:that card|it|those cards) (on top|on the bottom) of (?:that player's|its owner's|their) library$/);
        if (k) return { to: k[1] === 'on top' ? 'top' : 'bottom' };
        const kk = t.match(/^(?:that player|they) shuffles? (?:that card|it|those cards) into their library$/);
        if (kk) return { to: 'library' };
        return null;
      })();
      if (!to || (to.until && q.max !== 1)) continue;
      void w;
      env.it = 'mem'; env.itKind = 'card';
      const last = (list) => (to.until ? [{ kind: 'cond', if: { k: 'here' }, effects: [...list, { kind: 'link', of: 'mem', untilLeaves: true }] }] : list);
      return {
        effects: last([{ kind: 'take', ...(Object.keys(c.q).length ? { q: query(c.q) } : {}), ...(c.mv ? { mv: c.mv } : {}), ...(m[1] || q.upTo ? { min: 0 } : {}), max: q.max, ...(q.per ? { per: q.per } : {}), to: to.to }]),
        used: i + 1,
      };
    }
    return null;
  }

  function search(m, list, env) {
    const who = m[2].match(/^(target player|target opponent|that player|its controller)'s library$/);
    let w = env.actor ?? 'you';
    if (who) { if (!isYou(env.actor)) return null; w = p.player(who[1], env); if (!w) return null; }
    const zones = who ? ['library'] : ['library', 'graveyard', 'hand'].filter((z) => m[2].includes(z));
    const lib = zones.includes('library');
    const q = qty(m[3], env);
    if (!q) return null;
    const c = q.rest === '' ? null : card(q.rest, env);
    if (!c) return null;
    let tail = m[4];
    let reveal = false;
    let k;
    if ((k = tail.match(new RegExp(`^(?:and )?reveal(?:s)? ${PRON}(?:, (?:then |and )?| and )(.+)$`)))) { reveal = true; tail = k[1]; }
    let done = list.slice(0, 1).join('');
    void done;
    let used = 1;
    // Shuffling: in the same sentence, the next one, or only "if you search your library this way".
    let shuffle = false;
    const shuffles = /^(?:then )?(?:if (?:you|they) search(?:ed)? (?:your|their) library this way, |then )?shuffle(?: (?:your|their) library)?$|^if (?:you|they) search(?:ed)? (?:your|their) library this way, shuffle$|^(?:then )?that player shuffles$/;
    let place = null;
    if ((k = tail.match(new RegExp(`^(?:then )?shuffle and put ${PRON} (on top(?: of your library)?(?: in any order)?|on top of (?:your|that player's) library)$`)))) { place = { to: 'top', ordered: /any order/.test(k[1]) }; shuffle = true; tail = null; } else if ((k = tail.match(/^(.+?),? (?:then|and) (?:that player )?shuffles?(?: (?:your|their) library)?$/))) { shuffle = true; tail = k[1]; }
    if (tail) {
      if ((k = tail.match(new RegExp(`^exile ${PRON}$`)))) place = { to: 'exile' };
      else if ((k = tail.match(new RegExp(`^put ${PRON} (.+)$`)))) place = dest(k[1], env);
      if (!place) {
        // "put one onto the battlefield tapped and the other into your hand"
        const e2 = { ...snap(env), inPut: false };
        const steps = poolSentence(tail, e2);
        if (!steps || !steps.some((e) => e.what === 'pool' || (e.kind === 'take' && e.max === 99))) return null;
        env.targets = e2.targets;
        place = { steps };
      }
    }
    if (!shuffle && lib && list[1] && shuffles.test(list[1])) { shuffle = true; used = 2; }
    if (lib && !shuffle) return null;
    const strict = Object.keys(c.q).length > 0 || !!c.mv;
    // Cards with a stated quality are shown, unless they land somewhere public.
    if (strict && lib && !reveal && !place.steps && ['hand', 'top', 'bottom'].includes(place.to)) return null;
    const look = { kind: 'gather', from: zones, ...(w === 'you' ? {} : { player: w }), ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) };
    const chooser = who ? {} : byActor(env);
    const now = !place.steps && place.to !== 'top' && place.to !== 'bottom';
    const take = { kind: 'take', ...(c.mv ? { mv: c.mv } : {}), ...(strict || q.upTo || !lib ? { min: 0 } : {}), max: q.max, ...(q.per ? { per: q.per } : {}), ...chooser, to: now ? place.to : 'none', ...(reveal ? { reveal: true } : {}), ...(now ? howFor(env, place.how) : {}), ...(place.ordered ? { ordered: true } : {}) };
    const out = [look, take];
    if (who && place.to === 'battlefield' && !/under your control/.test(m[4])) return null;
    if (place.steps) out.push({ kind: 'gather', from: ['mem'] }, ...place.steps);
    const mix = shuffle && lib ? [{ kind: 'shuffle', player: w }] : [];
    if (now || place.steps) out.push(...mix);
    else out.push(...mix, { kind: 'place', what: 'mem', to: place.to });
    those(env, now ? place.to : 'hand');
    if (place.steps) { env.it = undefined; env.itKind = undefined; }
    return { effects: m[1] ? [{ kind: isYou(env.actor) ? 'may' : 'playerMay', ...(isYou(env.actor) ? {} : { who: env.actor }), prompt: `Search your library?`, effects: out }] : out, used };
  }

  // -------------------------------------------------------------------------
  // Coins, dice, votes, choices
  // -------------------------------------------------------------------------
  function branch(text, env) {
    const e2 = snap(env);
    const e = p.effects(text, e2);
    return e && e2.targets.length === env.targets.length ? e : null;
  }

  function chance(line, list, env) {
    let m;
    const flips = line.match(new RegExp(`^(you may )?flip (a coin|(${N}|x) coins|a coin until you lose a flip)(?:(?:, then|, and| and) (.+))?$`));
    if (flips && !flips[1] && !flips[5]) {
      const first = { kind: 'flip', ...(flips[2] === 'x coins' ? { per: { n: 'x' } } : flips[3] ? { count: num(flips[3]) } : {}), ...(/until/.test(flips[2]) ? { untilLose: true } : {}) };
      if (flips[2] === 'x coins' && !env.hasX) return null;
      const one = flips[2] === 'a coin';
      const out = [first];
      let i = 1;
      // Both outcomes may use the same targets, so targets chosen in a branch are kept in order.
      for (; i < list.length; i++) {
        const l = list[i];
        let k;
        if (one && (k = l.match(/^(?:if|when) you (win|lose) the flip, (.+)$/))) {
          const e = p.effects(k[2], env);
          if (!e) return null;
          out.push({ kind: 'cond', if: amt({ n: k[1] === 'win' ? 'wins' : 'losses' }, 1), effects: e });
          continue;
        }
        if (one && (k = l.match(/^otherwise, (.+)$/)) && out.at(-1).kind === 'cond') { const e = p.effects(k[1], env); if (!e) return null; out.at(-1).otherwise = e; continue; }
        if ((k = l.match(/^(.+?) for each flip you (won|win|lost|lose)$/)) || (k = l.match(/^for each flip you (won|win|lost|lose), (.+)$/))) {
          const [what, res] = /^for/.test(l) ? [k[2], k[1]] : [k[1], k[2]];
          const e = p.scaled(what, { n: /w[io]n/.test(res) ? 'wins' : 'losses' }, env);
          if (!e) return null;
          out.push(...e);
          continue;
        }
        break;
      }
      return out.length > 1 ? { effects: out, used: i } : null;
    }
    // "roll a d20" and what the result does.
    if ((m = line.match(new RegExp(`^roll (?:a (d\\d+|four-sided die|six-sided die|eight-sided die|ten-sided die|twelve-sided die|twenty-sided die)|(${N}) (d\\d+|six-sided dice))$`)))) {
      const die = m[1] ?? m[4];
      const sides = /^d/.test(die) ? Number(die.slice(1)) : { four: 4, six: 6, eight: 8, ten: 10, twelve: 12, twenty: 20 }[die.split('-')[0]];
      const out = [{ kind: 'roll', sides, ...(m[2] ? { count: num(m[2]) } : {}) }];
      const total = !!m[2];
      let i = 1;
      for (; i < list.length; i++) {
        const l = list[i].replace(/\bequal to (?:the result|that result)\b/g, 'equal to the result');
        let k;
        if (!total && (k = l.match(/^(.+), where x is the result$/))) { const e = rolled(k[1], env); if (!e) return null; out.push(...e); continue; }
        if (total && (k = l.match(/^(.+), where x is the total of those results$/))) { const e = rolled(k[1], env); if (!e) return null; out.push(...e); continue; }
        if (!total && /equal to the result/.test(l)) { const e = rolled(l.replace(/^you (?=create)/, '').replace(/a number of (.+?) equal to the result/, 'x $1').replace(/(cards|life|damage) equal to the result/, (_x, w) => (w === 'cards' ? 'x cards' : `x ${w}`)).replace(/^(.*)draw x cards$/, '$1draw x cards'), env); if (!e) return null; out.push(...e); continue; }
        if (!total && (k = l.match(/^if the result is (\d+)(?: or (greater|higher|less|lower))?, (.+)$/))) { const e = branch(k[3], env); if (!e) return null; out.push({ kind: 'cond', if: amt({ n: 'rolled' }, /less|lower/.test(k[2] ?? '') ? undefined : Number(k[1]), /greater|higher/.test(k[2] ?? '') ? undefined : Number(k[1])), effects: e }); continue; }
        break;
      }
      return out.length > 1 ? { effects: out, used: i } : null;
    }
    // Votes.
    if ((m = line.match(/^starting with you, each player votes for ([a-z' ]+?) or ([a-z' ]+)$/))) {
      const names = [m[1], m[2]];
      const out = [{ kind: 'vote', options: names.map((x) => x[0].toUpperCase() + x.slice(1)) }];
      const idx = (w) => names.indexOf(w);
      let i = 1;
      for (; i < list.length; i++) {
        let k;
        if ((k = list[i].match(/^if ([a-z' ]+?) gets more votes( or the vote is tied)?, (.+)$/)) && idx(k[1]) >= 0) {
          const e = branch(k[3], env);
          if (!e) return null;
          const a = idx(k[1]);
          out.push({ kind: 'cond', if: { k: 'amt', a: { n: 'votes', i: a }, cmp: { n: 'votes', i: 1 - a }, min: k[2] ? 0 : 1 }, effects: e });
          continue;
        }
        // "put a +1/+1 counter on ~ for each feather vote and draw a card for each quill vote"
        const parts = list[i].split(/ and (?=.+ for each [a-z' ]+ vote$)/);
        const es = parts.map((x) => { const y = x.match(/^(?:for each ([a-z' ]+) vote, (.+)|(.+) for each ([a-z' ]+) vote)$/); if (!y) return null; const a = idx(y[1] ?? y[4]); return a < 0 ? null : p.scaled(y[2] ?? y[3], { n: 'votes', i: a }, env); });
        if (es.some((x) => !x)) break;
        out.push(...es.flat());
      }
      return out.length > 1 ? { effects: out, used: i } : null;
    }
    // "each opponent faces a villainous choice — A, or B"
    if ((m = line.match(/^(each opponent|that player|target opponent|target player) faces a villainous choice — (.+)$/))) {
      const w = p.player(m[1], env);
      if (!w) return null;
      const chooser = w === 'eachOpponent' ? 'opponent' : w;
      const text = m[2];
      for (let at = text.indexOf(', or '); at > 0; at = text.indexOf(', or ', at + 1)) {
        const sides = [text.slice(0, at), text.slice(at + 5)].map((t) => { const e2 = { ...snap(env), who: chooser }; const e = p.effects(t.replace(/^(?:they|that opponent) (?=\w+s?\b)/, 'that player ').replace(/^that player (sacrifice|discard|lose|draw|exile|mill|gain|put)\b(?!s)/, 'that player $1s').replace(/\bor that player\b/, 'or that player'), e2); return e && e2.targets.length === env.targets.length ? e : null; });
        if (sides.every(Boolean)) {
          const cap = (t) => p.sentence(t, env).replace(/\?$/, '');
          return { effects: [{ kind: 'choose', who: chooser, prompt: 'Face a villainous choice.', options: [{ text: cap(text.slice(0, at)), effects: sides[0] }, { text: cap(text.slice(at + 5)), effects: sides[1] }] }], used: 1 };
        }
      }
      return null;
    }
    if (/^clash with an opponent$/.test(line)) {
      const out = [{ kind: 'clash' }];
      let k;
      if ((k = list[1]?.match(/^if you win, (.+)$/))) {
        const e = p.effects(k[1], env);
        if (!e) return null;
        out.push({ kind: 'cond', if: amt({ n: 'wins' }, 1), effects: e });
        return { effects: out, used: 2 };
      }
      return { effects: out, used: 1 };
    }
    return null;
  }

  /** Effects of a clause whose X is the die result. */
  function rolled(text, env) {
    const inner = { ...snap(env), hasX: true };
    const e = p.parseSentence(text, inner);
    if (!e || !JSON.stringify(e).includes('{"n":"x"}')) return null;
    env.targets = inner.targets;
    env.it = inner.it; env.itKind = inner.itKind;
    return JSON.parse(JSON.stringify(e).replaceAll('{"n":"x"}', '{"n":"rolled"}'));
  }

  // -------------------------------------------------------------------------
  // Other patterns over several sentences
  // -------------------------------------------------------------------------
  function misc(line, list, env, out) {
    let m;
    const next = list[1] ?? '';
    // Naming the target first.
    if ((m = line.match(/^choose ((?:another )?target .+|any target)$/)) && next && !/\bor\b.*target/.test(m[1])) {
      const t = m[1] === 'any target' ? p.addTarget(env, 'anyTarget') : /^target (?:player|opponent)$/.test(m[1]) ? p.player(m[1], env) : / from |card/.test(m[1]) ? null : p.obj(m[1], env);
      return t && /^chosen/.test(t) ? { effects: [], used: 1 } : null;
    }
    // "Discard two cards unless you discard an artifact card", "sacrifice it unless you discard a land card".
    if ((m = line.match(new RegExp(`^(?:then )?discard (${N}) cards? unless you discard (an? .+? card)$`)))) {
      const c = card(m[3], env);
      return c && !c.mv && Object.keys(c.q).length ? { effects: [{ kind: 'gather', from: ['hand'] }, { kind: 'take', q: query(c.q), min: 0, max: 1, to: 'discard' }, { kind: 'cond', if: none, effects: [{ kind: 'discard', player: 'you', count: num(m[1]) }] }], used: 1 } : null;
    }
    if ((m = line.match(new RegExp(`^(sacrifice|exile) (?:it|~) unless you (discard|sacrifice|return) (another|${N}) (.+?)( at random| you control to (?:its|their) owner's hand)?$`))) && env.permanent && env.it === 'self' && !env.selfGone) {
      const n = m[3] === 'another' ? 1 : num(m[3]);
      const pay = (() => {
        if (m[2] === 'discard') {
          if (m[6] && m[6] !== ' at random') return null;
          const c = card(m[5].replace(/cards$/, 'card'), env);
          if (!c || c.mv || (m[6] && Object.keys(c.q).length)) return null;
          return { look: { kind: 'gather', from: ['hand'], ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) }, to: 'discard' };
        }
        if ((m[2] === 'return') !== / hand$/.test(m[6] ?? '') || m[6] === ' at random') return null;
        const q = p.noun((m[3] === 'another' ? 'other ' : '') + m[5]);
        return q && !q.ctl ? { look: { kind: 'gather', from: ['battlefield'], q: query({ ...q, ctl: 'you' }) }, to: m[2] === 'return' ? 'hand' : 'sacrifice' } : null;
      })();
      if (!pay) return null;
      const lose = m[1] === 'sacrifice' ? { kind: 'sacrifice', target: 'self' } : { kind: 'exile', target: 'self' };
      const enough = { k: 'amt', a: { n: 'mem' }, min: n };
      const does = pay.to === 'sacrifice' ? [{ kind: 'take', max: n, to: 'none' }, { kind: 'sacrifice', target: 'mem' }] : [{ kind: 'take', max: n, to: pay.to, ...(m[6] === ' at random' ? { random: true } : {}) }];
      return { effects: [pay.look, { kind: 'cond', if: enough, effects: [{ kind: 'may', prompt: p.sentence(line.replace(/^.+? unless you /, '') + ' to keep ~', env), effects: does, otherwise: [lose] }], otherwise: [lose] }], used: 1 };
    }
    // "Discard your hand, then draw that many cards", "shuffle the cards from your hand into your library, then draw that many cards".
    if ((m = line.match(/^discard any number of cards, then draw that many cards( plus one)?$/))) return { effects: [{ kind: 'gather', from: ['hand'] }, { kind: 'take', min: 0, max: 99, to: 'discard' }, { kind: 'draw', player: 'you', count: 1, per: m[1] ? { n: 'plus', a: { n: 'mem' }, plus: 1 } : { n: 'mem' } }], used: 1 };
    if ((m = line.match(/^discard any number of (.*?cards)$/)) && /\bdiscarded this way\b/.test(next)) {
      const c = card(m[1], env);
      if (!c || c.mv) return null;
      env.shown = true;
      return { effects: [{ kind: 'gather', from: ['hand'], ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) }, { kind: 'take', min: 0, max: 99, to: 'discard' }], used: 1 };
    }
    if ((m = line.match(/^if a creature dealt damage this way would die this turn, exile it instead$/)) && out.at(-1)?.kind === 'damage' && /^(?:q:|chosen)/.test(out.at(-1).target)) return { effects: [{ kind: 'exileIfDies', target: out.at(-1).target, damaged: true }], used: 1 };
    if ((m = line.match(/^(?:discard (?:all the cards in )?your hand|shuffle the cards from your hand into your library), then draw that many cards( plus one)?$/))) {
      const wash = line.startsWith('shuffle');
      return { effects: [{ kind: 'gather', from: ['hand'] }, { kind: 'take', max: 99, to: wash ? 'library' : 'discard' }, { kind: 'draw', player: 'you', count: 1, per: m[1] ? { n: 'plus', a: { n: 'mem' }, plus: 1 } : { n: 'mem' } }], used: 1 };
    }
    // Showing cards from your hand, for what follows.
    if ((m = line.match(/^(you may )?reveal (any number of|an?|two) (.*?cards?) (?:in|from) your hand$/)) && next) {
      const c = card(m[3], env);
      if (!c || c.mv || (m[2] !== 'any number of' && !m[1])) return null;
      if (m[1] && !/^if you do/.test(next)) return null;
      const e = [{ kind: 'gather', from: ['hand'], ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) }, { kind: 'take', min: 0, max: m[2] === 'any number of' ? 99 : num(m[2]), to: 'none', reveal: true }];
      if (m[2] === 'two') return null;
      env.shown = true;
      return { effects: e, used: 1 };
    }
    // Copies of spells, with or without new targets.
    if ((m = line.match(/^(you may )?copy (target .+? spell(?: you control| an opponent controls)?|that spell|it|~)(?: (twice|three times|x times)| for each (.+?))?(?:,? (?:and )?you may choose new targets for the cop(?:y|ies))?$/)) || (m = line.match(/^(you may )?copy (target .+? spell(?: you control| an opponent controls)?|that spell|it|~)(?: (twice|three times|x times)| for each (.+?))? and may choose (?:a )?new targets? for (?:the|that) copy$/))) {
      let target;
      if (m[2].startsWith('target')) {
        if (env.targets.length) return null;
        const ctl = m[2].match(/^target (.+?spell)(?: (you control|an opponent controls))?$/);
        const q = ctl && p.noun(ctl[1], { zone: 'stack' });
        if (!q) return null;
        env.targets.push(query({ ...q, ...(ctl[2] ? { ctl: ctl[2] === 'you control' ? 'you' : 'opp' } : {}) }));
        target = 'chosen0';
      } else if (m[2] === '~') { if (env.permanent) return null; target = 'this'; } else if (env.trigger && env.on === 'cast' && !env.targets.length) target = 'subject'; else return null;
      let retarget = /new targets?/.test(line);
      let used = 1;
      if (!retarget && /^you may choose (?:a )?new targets? for (?:the|that|those) cop(?:y|ies)$/.test(next)) { retarget = true; used = 2; }
      let extra = {};
      if (m[3]) extra = m[3] === 'x times' ? (env.hasX ? { per: { n: 'x' } } : null) : { count: m[3] === 'twice' ? 2 : 3 };
      if (m[4]) { const per = p.each(m[4]); extra = per ? { per } : null; }
      if (!extra) return null;
      const e = { kind: 'copySpell', target, ...extra, ...(retarget ? { retarget: true } : {}) };
      return { effects: m[1] ? [{ kind: 'may', prompt: 'Copy that spell?', effects: [e] }] : [e], used };
    }
    // "If that creature would die this turn, exile it instead."
    if ((m = line.match(/^if (?:that creature|it|that permanent|that creature or planeswalker) would die this turn, (?:exile it instead|instead exile it)$/)) || (m = line.match(/^if a creature dealt damage this way would die this turn, exile it instead$/))) {
      const dealt = /dealt damage/.test(line);
      if (dealt || env.itKind !== 'perm') {
        const t = env.targets.length === 1 && /^(?:anyTarget|q:\{"t":\["creature"\])/.test(env.targets[0]) ? 'chosen0' : null;
        return t ? { effects: [{ kind: 'exileIfDies', target: t }], used: 1 } : null;
      }
      // "That creature" after a second target that is something else, such as an Equipment.
      if (/^if that creature would/.test(line) && /^chosen\d$/.test(env.it ?? '') && /^q:/.test(env.targets[Number(env.it.slice(6))] ?? '') && !/"creature"/.test(env.targets[Number(env.it.slice(6))])) {
        const list = env.targets.map((t, i) => [t, i]).filter(([t]) => /"t":\["creature"\]/.test(t));
        return list.length === 1 ? { effects: [{ kind: 'exileIfDies', target: `chosen${list[0][1]}` }], used: 1 } : null;
      }
      return env.it && env.it !== 'self' ? { effects: [{ kind: 'exileIfDies', target: env.it }], used: 1 } : null;
    }
    // "When you do, ...": an ability of its own, with targets chosen then.
    if ((m = line.match(/^when you do, (.+)$/)) && out.length && ['take', 'may', 'sacrifice', 'named', 'cond'].includes(out.at(-1).kind) === false) return null;
    if ((m = line.match(/^when you do, (.+)$/)) && ['sacrifice', 'named'].includes(out.at(-1)?.kind)) { const e = reflex([m[1], ...list.slice(1)].join('. '), env); return e ? { effects: e, used: list.length } : null; }
    if ((m = line.match(/^you may (.+)$/)) && /^when you do, /.test(next)) {
      const then = [next.replace(/^when you do, /, ''), ...list.slice(2)].join('. ');
      const cost = m[1].match(/^pay ((?:\{(?:[wubrgc]|\d+|[wubrg]\/[wubrg])\})+)$/);
      const own2 = m[1].match(/^pay (?:(\d+) life|((?:\{e\})+))$/);
      const what = p.sentence(`${m[1]}: ${then}`, env);
      if (cost || own2) {
        const e = reflex(then, env);
        if (!e) return null;
        if (cost) return { effects: [{ kind: 'may', prompt: what, cost: cost[1].toUpperCase(), effects: e }], used: list.length };
        const en = own2[2]?.length / 3;
        return { effects: [{ kind: 'cond', if: own2[1] ? { k: 'life', min: Number(own2[1]) } : { k: 'energy', min: en }, effects: [{ kind: 'may', prompt: what, effects: [own2[1] ? { kind: 'loseLife', player: 'you', amount: Number(own2[1]) } : { kind: 'energy', count: -en }, ...e] }] }], used: list.length };
      }
      const sac = m[1].match(/^sacrifice (an?|another) (.+)$/);
      const disc = m[1].match(/^discard (an?|two) (.*?cards?)$/);
      const q = sac && !/~/.test(sac[2]) ? p.noun((sac[1] === 'another' ? 'other ' : '') + sac[2]) : null;
      const c = disc ? card(disc[2], env) : null;
      if ((q && !q.ctl) || (c && !c.mv)) {
        const e = reflex(then, env);
        const look = q ? { kind: 'gather', from: ['battlefield'], q: query({ ...q, ctl: 'you' }) } : { kind: 'gather', from: ['hand'], ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) };
        const n = disc ? num(disc[1]) : 1;
        if (!e || n !== 1) return null;
        return { effects: [look, { kind: 'take', min: 0, max: 1, to: q ? 'none' : 'discard' }, { kind: 'cond', if: got, effects: [...(q ? [{ kind: 'sacrifice', target: 'mem' }] : []), ...e] }], used: list.length };
      }
      const slots = env.targets.length;
      const first = p.clause(m[1], env);
      if (!first || env.targets.length !== slots || !first.every((x) => ['draw', 'mill', 'loseLife', 'sacrifice', 'addCounters', 'tap'].includes(x.kind) && !(x.count < 0))) {
        const e2 = snap(env);
        const mine = own(m[1], e2);
        const t = mine?.at(-1);
        if (!mine || t.kind !== 'take' || t.random || e2.targets.length !== slots) return null;
        back(env, e2);
        const e = reflex(then, env);
        if (!e) return null;
        if (several(mine)) { const all = allOrNone(mine, e, m[1], env); return all && { effects: all, used: list.length }; }
        t.min = 0;
        return { effects: [...mine, { kind: 'cond', if: got, effects: e }], used: list.length };
      }
      const e = reflex(then, env);
      return e ? { effects: [{ kind: 'may', prompt: what, effects: [...first, ...e] }], used: list.length } : null;
    }
    // Leaving and coming back.
    for (const joined of [`${line}. `, `${line}. ${next}`]) if ((m = joined.match(/^exile (.+?)(?:, then return|\. (?:then )?return|, then|, and return| and return) (?:it|that card|them|those cards|~|the exiled cards?) to the battlefield( tapped)?(?: under (its owner's|your|their owners'|their owner's) control)?( tapped)?((?: with .+?)?)( at the beginning of the next end step)?(\.? ?)$/)) && flick(m, env)) return { effects: flick(m, env, true), used: m[0].length > line.length + 2 ? 2 : 1 };
    if (next && (m = `${line}. ${next}`.match(/^exile (.+?)\. at the beginning of (the next|your next) end step, return (?:it|that card|them|those cards|~) to the battlefield( tapped)?(?: under (its owner's|your|their owners'|their owner's) control)?( tapped)?((?: with .+?)?)$/)) && m[2] === 'the next') {
      const mm = [m[0], m[1], m[3], m[4], m[5], m[6], ' delayed'];
      if (flick(mm, env)) return { effects: flick(mm, env, true), used: 2 };
    }
    if ((m = line.match(/^at the beginning of the next end step, (sacrifice|exile|return|destroy) (it|that creature|that card|that token|the token|them|those creatures|those tokens|~)( to (?:its owner's|their owners'|your) hands?)?$/))) { const e = later(m[1], m[2], env); return e ? { effects: e, used: 1 } : null; }
    // "You may pay / do something. If you do, ..." with one of these effects.
    if ((m = line.match(/^you may (.+)$/)) && /^if you do, /.test(next)) {
      const e2 = snap(env);
      const first = single(m[1], e2) ?? (() => { const r = start(m[1], [m[1]], e2); return r && r.used === 1 ? r.effects : null; })();
      if (!first || e2.targets.length !== env.targets.length || !['take', 'place'].includes(first.at(-1)?.kind) || first.at(-1).to === 'none') return null;
      // Choosing nothing is already a way to decline.
      const chooses = first.length <= 2 && first.at(-1).kind === 'take';
      const e3 = { ...e2 };
      const then = p.effects([next.replace(/^(?:if|when) you do, /, ''), ...list.slice(2)].join('. '), e3);
      if (!then || (e3.targets.length !== env.targets.length && /^when/.test(next) === false && env.targets.length)) return null;
      env.targets = e3.targets;
      if (e3.targets.length !== e2.targets.length && !env.trigger) return null;
      if (several(first)) { const all = chooses && allOrNone(first, then, m[1], env); return all ? { effects: all, used: list.length } : null; }
      if (chooses) { const t = first.at(-1); t.min = 0; return { effects: [...first, { kind: 'cond', if: got, effects: then }], used: list.length }; }
      return { effects: [{ kind: 'may', prompt: p.sentence(m[1], env), effects: [...first, { kind: 'cond', if: got, effects: then }] }], used: list.length };
    }
    // Playing exiled cards.
    if (env.it === 'mem' && env.itKind === 'card') {
      const joined = line.replace(/,? and (?:mana of any type can be spent to cast (?:it|them|those spells|that spell)|you may spend mana as though it were mana of any (?:color|type) to cast (?:it|them|those spells|that spell))$/, '');
      const e = mayPlay(joined);
      if (e) {
        let used = 1;
        if (joined !== line) e.anyMana = true;
        else if (/^(?:mana of any type can be spent|you may spend mana as though it were mana of any (?:color|type)) to cast (?:it|them|those spells|that spell|spells this way)$/.test(next)) { e.anyMana = true; used = 2; }
        return { effects: [e], used };
      }
      if ((m = line.match(/^(?:you may )?cast (?:it|that card|the exiled card) without paying its mana cost( this turn)?$/)) && line.startsWith('you may')) {
        if (m[1]) return { effects: [{ kind: 'mayPlay', until: 'turn', free: true, castOnly: true }], used: 1 };
        const more = /^if you (?:don't|do not)(?: cast (?:it|that card) this way)?, (.+)$/;
        const k = next.match(more);
        const out = [{ kind: 'castFree', from: 'mem' }];
        if (k) return null;
        return { effects: out, used: 1 };
      }
      if ((m = line.match(/^you may cast (?:any number of|one of|up to (one|two|three)) (?:spells?|cards?)?(?: from among )?(?:them|those cards|the exiled cards|cards exiled this way|those exiled cards)?(?: with mana value (\d+) or less)? without paying (?:its|their) mana costs?$/)) && !/ of (?:spell|card)/.test(line)) {
        const n = /any number/.test(line) ? 99 : /one of/.test(line) ? 1 : num(m[1]);
        return { effects: [{ kind: 'castFree', from: 'mem', ...(m[2] ? { q: query({ mvmax: Number(m[2]) }) } : {}), ...(n > 1 ? { count: n } : {}) }], used: 1 };
      }
    }
    return null;
  }

  /** The part after "when you do". Targets named earlier are out of its reach. */
  function reflex(text, env) {
    const e2 = { ...env, targets: [], trigger: true, upTo: undefined };
    if (/^chosen/.test(env.it ?? '')) { e2.it = undefined; e2.itKind = undefined; }
    if (/^(?:chosen|controllerOf\d)/.test(env.who ?? '')) e2.who = undefined;
    const effects = p.effects(text, e2);
    if (!effects || /"n":"x"/.test(JSON.stringify(effects)) || env.hasX) return null;
    return [{ kind: 'reflex', text: p.sentence(text, env).replace(/\?$/, ''), targets: e2.targets, ...(e2.upTo ? { upTo: true } : {}), effects }];
  }

  /** "you may play that card this turn" and its many durations. */
  function mayPlay(s) {
    let m;
    const what = "(?:it|that card|those cards|them|the exiled cards?|cards exiled this way|cards from among them)";
    if ((m = s.match(new RegExp(`^(?:until (end of turn|the end of your next turn), )?you may (play|cast) ${what}(?: from exile)?(?: (this turn|until the end of your next turn|until end of turn|until your next end step|for as long as (?:it|they) remains? exiled))?$`)))) {
      const t = m[1] ?? m[3];
      if (!t || (m[1] && m[3]) || t === 'until your next end step') return null;
      return { kind: 'mayPlay', until: /as long/.test(t) ? 'always' : /next turn/.test(t) ? 'next' : 'turn', ...(m[2] === 'cast' ? { castOnly: true } : {}) };
    }
    if ((m = s.match(/^for as long as (?:that card|those cards|it|they) remains? exiled, you may (play|cast) (?:it|them|that card|those cards)$/))) return { kind: 'mayPlay', until: 'always', ...(m[1] === 'cast' ? { castOnly: true } : {}) };
    return null;
  }

  /** Exile something and return it now or later. */
  function flick(m, env, commit = false) {
    const e2 = commit ? env : snap(env);
    const [, what, tap1, under, tap2, withs, delayed] = m;
    if (!under && !/~/.test(what)) return null;
    const how = { ...(tap1 || tap2 ? { tapped: true } : {}), ...(under === 'your' ? {} : { ownerControls: true }) };
    if (withs) { const w = words.withs(withs.trim(), e2); if (!w) return null; Object.assign(how, w); }
    const before = [...env.targets];
    const target = p.obj(what, e2);
    // Only trying: a player the words aim at must not stay behind as a target.
    if (!commit) env.targets = before;
    if (!target || target === 'attachedTo') return null;
    let first;
    let what2;
    if (target.startsWith('q:') || target === 'subject') { first = { kind: 'place', what: target, from: 'battlefield', to: 'exile' }; what2 = 'mem'; } else if (/^(?:chosen\d|self)$/.test(target)) { first = target === 'self' ? { kind: 'place', what: 'self', from: 'battlefield', to: 'exile' } : { kind: 'exile', target }; what2 = target === 'self' ? 'mem' : target; } else return null;
    const ret = { kind: 'place', what: what2, from: 'exile', to: 'battlefield', ...(Object.keys(how).length ? { how } : {}) };
    if (!delayed) those(e2, 'battlefield');
    return [first, delayed ? { kind: 'delay', effects: [ret] } : ret];
  }

  /** Something that happens to the remembered objects at the next end step. */
  function later(verb, what, env) {
    if (/^(?:them|those )/.test(what) && env.it === 'self') return null;
    const o = what === '~' ? (env.permanent ? 'self' : null) : env.itKind === 'perm' ? env.it : null;
    if (!o || !/^(?:mem|self|chosen\d|subject|attachedTo)$/.test(o) || (verb === 'sacrifice' && !['self', 'mem', 'attachedTo'].includes(o))) return null;
    if (verb === 'return') return [{ kind: 'delay', effects: [{ kind: 'returnToHand', target: o }] }];
    return [{ kind: 'delay', effects: [{ kind: verb, target: o }] }];
  }

  // -------------------------------------------------------------------------
  // Single clauses
  // -------------------------------------------------------------------------
  function clause(text, env) {
    const before = snap(env);
    const e = single(text, env);
    if (!e) back(env, before);
    return e;
  }

  /** Clauses phrased with "your", which also serve "each player ... their". */
  function own(s, env) {
    let m;
    // "put a land card from your hand onto the battlefield tapped", "put two cards from your hand on top of your library in any order"
    if ((m = s.match(/^(?:put|return|exile) (.+?) from your (hand|graveyard)(?: (.+))?$/)) && !/\btarget\b/.test(m[1]) && !/^~$/.test(m[1])) {
      const exile = s.startsWith('exile');
      const d = exile ? (m[3] ? null : { to: 'exile' }) : m[3] ? dest(m[3].replace(/^to /, 'to '), env) : null;
      if (!d) return null;
      const all = m[1].match(/^(?:all|each) (.+)$/);
      if (all) {
        const c = card(all[1], env);
        if (!c || c.mv) return null;
        those(env, d.to);
        return [{ kind: 'gather', from: [m[2]], ...forActor(env), ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) }, { kind: 'place', what: 'pool', to: d.to, ...howFor(env, d.how) }];
      }
      const random = / at random$/.test(m[1]);
      const q = qty(m[1].replace(/ at random$/, ''), env);
      const c = q && (q.rest === '' ? null : card(q.rest, env));
      if (!c) return null;
      those(env, d.to);
      if (PAIR.test(m[1]) && q.max === 1 && c.q.any?.length === 2 && !c.mv && !q.per) return [{ kind: 'gather', from: [m[2]], ...forActor(env), q: query(c.q) },
        ...c.q.any.map((x, i) => ({ kind: 'take', q: query(x), min: 0, max: 1, ...byActor(env), to: d.to, ...howFor(env, d.how), ...(i ? { add: true } : {}) }))];
      return [{ kind: 'gather', from: [m[2]], ...forActor(env), ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) },
        { kind: 'take', ...(c.mv ? { mv: c.mv } : {}), ...(q.upTo ? { min: 0 } : {}), max: q.max, ...(q.per ? { per: q.per } : {}), ...byActor(env), to: d.to, ...howFor(env, d.how), ...(random ? { random: true } : {}), ...(d.ordered && q.max !== 1 ? { ordered: true } : {}) }];
    }
    if ((m = s.match(/^shuffle (your graveyard|your hand|your hand and graveyard|your hand and your graveyard|your graveyard and hand|(?:all )?(.+? cards) from your graveyard) into your library$/))) {
      const c = m[2] ? card(m[2], env) : { q: {} };
      if (!c || c.mv) return null;
      return [{ kind: 'moveAll', player: env.actor ?? 'you', from: m[2] ? ['graveyard'] : ['hand', 'graveyard'].filter((z) => m[1].includes(z)), ...(Object.keys(c.q).length ? { q: query(c.q) } : {}), to: 'library' }];
    }
    if (/^exile (?:your|all cards from your) graveyard$/.test(s)) return [{ kind: 'exileGraveyard', player: env.actor ?? 'you' }];
    // "return a land you control to its owner's hand"
    if ((m = s.match(/^(return|put|exile) (.+?) you control(?: to (?:its|their) owners?'s?'? hands?| (on top|on the bottom) of (?:its|their) owners?'s?'? librar(?:y|ies))?$/)) && !/\btarget\b|~/.test(m[2]) && (m[3] || s.startsWith('return') ? / (?:hands?|librar(?:y|ies))$/.test(s) : s.startsWith('exile') && / you control$/.test(s))) {
      if (!/^(?:an?|another|one|two|three|up to|any number|x) /.test(m[2])) return null;
      const q = qty(m[2], env);
      const n = q && q.rest && p.noun(`${q.rest} you control`);
      if (!n || q.all) return null;
      those(env, 'hand');
      if (n.oth && !env.permanent) return null;
      return [{ kind: 'gather', from: ['battlefield'], ...forActor(env), q: query(n) }, { kind: 'take', ...(q.upTo ? { min: 0 } : {}), max: q.max, ...(q.per ? { per: q.per } : {}), ...byActor(env), to: m[3] === 'on top' ? 'top' : m[3] ? 'bottom' : s.startsWith('exile') ? 'exile' : 'hand' }];
    }
    return null;
  }

  function single(text, env) {
    const s = text.trim().replace(/^then /, '');
    let m;
    if (quoted.test(s)) return null;
    // "you may ..." where choosing no card already declines.
    if ((m = s.match(/^you may (.+)$/))) {
      const e = own(m[1], env);
      if (!e) return null;
      const t = e.at(-1);
      if (several(e)) return allOrNone(e, [], m[1], env);
      if (t.kind === 'take' && !t.random) { t.min = 0; return e; }
      return [{ kind: 'may', prompt: p.sentence(m[1], env), effects: e }];
    }
    const mine = own(s, env);
    if (mine) return mine;
    // The resolving spell itself.
    if (!env.permanent && !env.fromGraveyard) {
      if (/^exile ~$/.test(s)) return [{ kind: 'place', what: 'card', to: 'exile', keep: true }];
      if (/^return ~ to its owner's hand$/.test(s)) return [{ kind: 'place', what: 'card', to: 'hand', keep: true }];
      if (/^shuffle ~ into its owner's library$/.test(s)) return [{ kind: 'place', what: 'card', to: 'library', keep: true }];
      if ((m = s.match(/^put ~ on (top|the bottom) of its owner's library$/))) return [{ kind: 'place', what: 'card', to: m[1] === 'top' ? 'top' : 'bottom', keep: true }];
    }
    if ((m = s.match(/^put ~ into its owner's library (second|third) from the top$/)) && m[1] === 'second') return [{ kind: 'place', what: env.permanent ? 'self' : 'card', to: 'second', keep: true }];
    if (/^shuffle ~ into its owner's library$/.test(s) && env.selfGone) return [{ kind: 'place', what: 'self', from: 'graveyard', to: 'library' }];
    if ((m = s.match(/^put ~ on (?:the )?(top|bottom) of its owner's library$/)) && env.selfGone) return [{ kind: 'place', what: 'self', from: 'graveyard', to: m[1] }];
    if ((m = s.match(/^put ~ on (?:the )?(top|bottom) of your library$/)) && env.fromGraveyard) return [{ kind: 'place', what: 'self', from: 'graveyard', to: m[1] }];
    if (/^return ~ to its owner's hand$/.test(s) && env.selfGone && !env.left) return [{ kind: 'place', what: 'self', from: 'graveyard', to: 'hand' }];
    // Auras and Equipment that come back attached.
    if ((m = s.match(/^return (~|(?:up to one )?target .+?) from your graveyard to the battlefield attached to (~|that creature|target creature(?: you control)?)$/)) && !(m[1] === '~' && m[2] === '~')) {
      if (m[2] === 'that creature' && !(env.it === 'subject' || (env.on && env.permanent === false && env.trigger))) return null;
      let from;
      if (m[1] === '~') { if (!env.fromGraveyard && !env.selfGone) return null; from = 'self'; } else {
        const c = card(m[1].replace(/^(?:up to one )?target /, ''), env);
        if (!c || c.mv || c.q.any) return null;
        from = p.addTarget(env, query({ ...c.q, z: 'gy', ctl: 'you', ...(/^up/.test(m[1]) ? { opt: true } : {}) }));
      }
      const host = m[2] === '~' ? (env.permanent ? 'self' : null) : m[2] === 'that creature' ? 'subject' : p.obj(m[2], env);
      if (!from || !host) return null;
      return [{ kind: 'place', what: from, from: 'graveyard', to: 'battlefield', how: { attach: host } }];
    }
    // Itself, from the graveyard.
    if ((m = s.match(/^return (?:~|it) from your graveyard to (.+)$/)) || (m = s.match(/^return (?:~|it) (to the battlefield.*|to its owner's hand|to your hand)$/)) || (m = s.match(/^put ~ from your graveyard (onto the battlefield.*)$/))) {
      const gone = env.fromGraveyard || (env.selfGone && (/~/.test(s) || env.it === 'self'));
      const other = !gone && /^return it to the battlefield/.test(s) && env.subjectGone && env.it === 'subject';
      const placed = /^return it /.test(s) && env.it === 'mem' && env.itKind === 'card';
      if (!gone && !other && !placed) return null;
      const d = dest(m[1].replace(/^(?!to |onto )/, 'to '), env);
      if (!d || (d.to !== 'hand' && d.to !== 'battlefield') || (other && !d.under)) return null;
      if (d.to === 'battlefield') { env.it = gone ? 'self' : other ? 'subject' : 'mem'; env.itKind = 'perm'; env.back = true; }
      const attack = d.attachedTo;
      if (attack) return null;
      return [{ kind: 'place', what: gone ? 'self' : other ? 'subject' : 'mem', ...(placed ? {} : { from: 'graveyard' }), to: d.to, ...(d.how ? { how: d.how } : {}) }];
    }
    if (/^return (?:that card|it) to its owner's hand$/.test(s) && env.subjectGone && env.it === 'subject') return [{ kind: 'place', what: 'subject', from: 'graveyard', to: 'hand' }];
    if (/^exile (?:it|that card)$/.test(s) && env.subjectGone && env.it === 'subject') return [{ kind: 'place', what: 'subject', from: 'graveyard', to: 'exile' }];
    // Targeted graveyard cards.
    if ((m = s.match(/^(return|put|exile|shuffle) (up to one |another )?target (.+?) from (your|a|an opponent's|target player's|target opponent's|defending player's) graveyard(?: (.+))?$/))) {
      if (/^target/.test(m[4]) || (m[4] === "defending player's" && !(env.trigger && env.on === 'attacks'))) return null;
      const c = card(m[3], env);
      if (!c || c.mv || c.q.any) return null;
      const d = m[1] === 'exile' ? (m[5] ? null : { to: 'exile' }) : m[1] === 'shuffle' ? (/^into (?:its owner's|your) library$/.test(m[5] ?? '') ? { to: 'library' } : null) : dest((m[5] ?? '').replace(/^(?!to |on|in)/, 'to '), env);
      if (!d) return null;
      const t = p.addTarget(env, query({ ...c.q, z: 'gy', ...(m[2] === 'another ' ? (env.targets.length ? { diff: true } : { oth: true }) : {}), ...(m[2] === 'up to one ' ? { opt: true } : {}), ...(m[4] === 'your' ? { ctl: 'you' } : m[4] === 'a' ? {} : { ctl: 'opp' }) }));
      if (!t) return null;
      env.itKind = d.to === 'battlefield' ? 'perm' : 'card';
      env.mine = d.to === 'battlefield' && !d.how?.ownerControls;
      return [{ kind: 'place', what: t, from: 'graveyard', to: d.to, ...(d.how ? { how: d.how } : {}) }];
    }
    if ((m = s.match(/^(?:return|put) (?:all|each) (.+?) (?:from|in) (your graveyard|all graveyards) (.+)$/)) || (m = s.match(/^exile (?:all|each) (.+?) (?:from|in) (your graveyard|all graveyards)()$/))) {
      const c = card(m[1], env);
      const d = m[3] ? dest(m[3], env) : { to: 'exile' };
      if (!c || c.mv || !d) return null;
      those(env, d.to);
      return [{ kind: 'place', what: query({ ...c.q, z: 'gy', ...(m[2] === 'your graveyard' ? { ctl: 'you' } : {}) }), to: d.to, ...(d.how ? { how: d.how } : {}) }];
    }
    // The remembered card: "put it into your hand".
    if (env.it === 'mem' && env.itKind === 'card' && new RegExp(`^(?:put|exile) ${PRON}(?: |$)`).test(s)) return poolStep(s, env);
    // Lasting changes to something that just entered.
    if ((m = s.match(/^(?:it|that creature|that token|the token|those tokens|they|those creatures|the tokens) (?:gains?|has|have) (haste)$/))) {
      if (env.itKind !== 'perm' || !(env.it === 'mem' || env.back || /^chosen/.test(env.it ?? '')) || !/^(?:mem|chosen\d|self|subject)$/.test(env.it ?? '')) return null;
      return [{ kind: 'haste', target: env.it }];
    }
    if ((m = s.match(/^(sacrifice|exile|return|destroy) (it|that creature|that card|that token|the token|them|those creatures|those tokens|~)( to (?:its owner's|their owners'|your) hands?)? at the beginning of the next end step$/)) && (m[1] === 'return') === !!m[3]) return later(m[1], m[2], env);
    if ((m = s.match(/^(?:exile it|exile that creature|exile ~) if it would leave the battlefield$/))) return null;
    if ((m = s.match(/^(~|it) deals damage to (.+?) equal to (.+)$/))) return p.clause(`${m[1]} deals damage equal to ${m[3]} to ${m[2]}`, env);
    if ((m = s.match(/^(its controller|that creature's controller|that permanent's controller|that spell's controller|target opponent|target player|that player) may (draw|gain|discard) (.+)$/))) {
      const w = p.player(m[1], env);
      const e = w && p.clause(`that player ${m[2]}s ${m[3]}`, Object.assign(env, { who: w }));
      return e ? [{ kind: 'playerMay', who: w, prompt: p.sentence(`${m[2]} ${m[3]}`, env), effects: e }] : null;
    }
    if ((m = s.match(new RegExp(`^(its controller|that creature's controller|that permanent's controller|that spell's controller|target opponent|target player|that player|each opponent|each player) creates (${N}) (tapped )?(treasure|food|clue|blood) tokens?$`)))) {
      const w = p.player(m[1], env);
      return w ? [{ kind: 'namedToken', name: m[5][0].toUpperCase() + m[5].slice(1), forPlayer: w, count: num(m[2]), ...(m[4] ? { tapped: true } : {}) }] : null;
    }
    // Graveyards.
    if ((m = s.match(/^exile (target (?:player|opponent)|that player|each opponent|defending player)'s graveyard$/))) { const w = p.player(m[1], env); return w ? [{ kind: 'exileGraveyard', player: w }] : null; }
    if ((m = s.match(new RegExp(`^exile (up to )?(one|two|three) target (.*?cards?) from (a single graveyard|graveyards|a graveyard|your graveyard|an opponent's graveyard)$`)))) {
      const c = card(m[3], env);
      if (!c || c.mv || env.targets.length || (m[1] && env.trigger && m[2] === 'one')) return null;
      const n = num(m[2]);
      for (let i = 0; i < n; i++) env.targets.push(query({ ...c.q, z: 'gy', ...(m[4] === 'your graveyard' ? { ctl: 'you' } : /opponent/.test(m[4]) ? { ctl: 'opp' } : {}), ...(i ? { diff: true } : {}), ...(i && /single/.test(m[4]) ? { one: true } : {}), ...(m[1] ? { opt: true } : {}) }));
      env.it = undefined; env.itKind = undefined;
      return Array.from({ length: n }, (_x, i) => ({ kind: 'fromGraveyard', target: `chosen${i}`, to: 'exile' }));
    }
    if ((m = s.match(/^exile (an?|up to one) (.*?card) from (a graveyard|an opponent's graveyard|graveyards)$/))) {
      const c = card(m[2], env);
      if (!c || c.mv) return null;
      those(env, 'exile');
      return [{ kind: 'gather', from: ['graveyard'], player: m[3].startsWith('an ') ? 'opponent' : 'eachPlayer', ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) }, { kind: 'take', ...(m[1] === 'up to one' ? { min: 0 } : {}), max: 1, to: 'exile' }];
    }
    if (/^look at (?:its|that spell's) controller's hand$/.test(s)) { const w = p.player(env.itKind === 'spell' ? "that spell's controller" : 'its controller', env); return w ? [{ kind: 'gather', from: ['hand'], player: w }, { kind: 'take', max: 0, to: 'none' }] : null; }
    if (/^~'s owner shuffles it into their library$/.test(s) && env.permanent && !env.selfGone) return [{ kind: 'toLibrary', target: 'self', shuffle: true }];
    if ((m = s.match(/^you may have (target (?:player|opponent)|that player|each opponent|its controller) (discard|lose|mill|draw)s? (.+)$/))) {
      const e = p.clause(`${m[1]} ${m[2]}s ${m[3]}`, env);
      return e ? [{ kind: 'may', prompt: p.sentence(`have ${m[1]} ${m[2]} ${m[3]}`, env), effects: e }] : null;
    }
    if ((m = s.match(/^(target player|target opponent|that player|each player|each opponent|defending player) discards (a|an|two) (.+? cards?)$/)) && !/^(?:additional )?cards?$/.test(m[3])) {
      const c = card(m[3], env);
      const w = c && !c.mv && p.player(m[1], env);
      if (!w) return null;
      const group = w === 'eachPlayer' || w === 'eachOpponent';
      const x = group ? 'each' : w;
      const e = [{ kind: 'gather', from: ['hand'], player: x, q: query(c.q) }, { kind: 'take', max: num(m[2]), who: x, to: 'discard' }];
      return group ? [{ kind: 'eachDoes', player: w, effects: e }] : e;
    }
    // Cards exiled with this permanent by another of its abilities.
    if ((m = s.match(/^(?:return|put) (the exiled cards?|(?:all|each)(?: of the)? (?:(.+?) )?cards? exiled with (?:~|it)|the cards exiled with (?:~|it)) (.+)$/)) && env.trigger) {
      const c = m[2] ? card(`${m[2]} card`, env) : null;
      const d = dest(m[3].replace(/^on(?=to )/, 'on'), env);
      if (!d || (m[2] && (!c || c.mv)) || !['hand', 'battlefield', 'graveyard', 'library'].includes(d.to)) return null;
      const gone = env.left || env.selfGone;
      env.linked = true;
      return [{ kind: 'recall', ...(gone ? { gone: true } : {}), ...(c ? { q: query(c.q) } : {}) }, { kind: 'place', what: 'mem', from: 'exile', to: d.to, ...(d.how ? { how: d.how } : {}) }];
    }
    // Explore, connive and friends.
    if ((m = s.match(/^(.+?) explores?$/))) {
      const o = /^(?:it|~|he|she)$/.test(m[1]) ? (env.permanent && env.it === 'self' ? 'self' : p.obj(m[1], env)) : p.obj(m[1], env);
      return o && o !== 'attachedTo' ? [{ kind: 'explore', target: o }] : null;
    }
    if ((m = s.match(new RegExp(`^(.+?) connives?(?: (\\d+|x))?$`)))) {
      const me = /^(?:it|~|he|she)$/.test(m[1]) && env.permanent && env.it === 'self';
      const o = me ? 'self' : p.obj(m[1], env);
      if (!o || (m[2] === 'x' && !env.hasX)) return null;
      const kind = env.targets.at(-1);
      // The conniving creature's controller draws and discards.
      if (o !== 'self' && !(o.startsWith('chosen') && /"ctl":"you"/.test(kind ?? '')) && !(o === 'subject' && env.subjectMine)) return null;
      const n = m[2] === 'x' ? { count: 1, per: { n: 'x' } } : { count: Number(m[2] ?? 1) };
      return [{ kind: 'draw', player: 'you', ...n }, { kind: 'gather', from: ['hand'] }, { kind: 'take', max: n.count, ...(n.per ? { per: n.per } : {}), to: 'discard' }, { kind: 'addCounters', target: o, count: 1, per: { n: 'mem', q: query({ nt: ['land'] }) } }];
    }
    if (/^venture into the dungeon$/.test(s)) return [{ kind: 'venture' }];
    if (/^you take the initiative$/.test(s)) return [{ kind: 'initiative' }];
    if ((m = s.match(/^fateseal (\d+)$/))) return [{ kind: 'gather', from: ['top'], player: 'opponent', count: Number(m[1]) }, { kind: 'take', min: 0, max: 99, to: 'bottom' }];
    // Copies.
    if ((m = s.match(new RegExp(`^create (${N}|x) (tapped )?tokens? that(?:'s a copy| are copies|'re copies) of (~|it|target .+?|another target .+?|up to one (?:other )?target .+?|that creature|that permanent|that artifact|that land|that token|enchanted \\w+|equipped creature)(?:, except (.+?))?( that's tapped and attacking)?$`)))) {
      const ex = m[5] ? exceptOf(m[5], env) : undefined;
      if (m[5] && !ex) return null;
      const o = m[4] === '~' && env.permanent ? 'self' : p.obj(m[4], env, { group: false });
      if (!o || (m[2] === 'x' && !env.hasX) || o === 'mem') return null;
      const e = { kind: 'copyToken', of: o, count: m[1] === 'x' ? 1 : num(m[1]), ...(m[3] || m[6] ? { tapped: true } : {}), ...(m[6] ? { attacking: true } : {}), ...(ex ? { except: ex } : {}) };
      if (m[1] === 'x') return null;
      env.it = 'mem'; env.itKind = 'perm';
      return [e];
    }
    if ((m = s.match(/^(?:you may have )?(~|it|target .+?|that creature|enchanted creature|equipped creature) becomes? a copy of (another target .+?|target .+?|that creature|it|that artifact)( until end of turn)?(?:, except (.+?))?( until end of turn)?$/)) && !/^you may/.test(s)) {
      const ex = m[4] ? exceptOf(m[4], env) : undefined;
      if (m[4] && !ex) return null;
      const self = /^(?:~|it)$/.test(m[1]) && env.permanent && (m[1] === '~' || env.it === 'self');
      const it = env.it;
      const a = self ? 'self' : p.obj(m[1], env, { group: false });
      if (/^(?:that|it)/.test(m[2]) && m[1] !== '~') return null;
      if (/^(?:that|it)/.test(m[2])) env.it = it;
      const b = a && p.obj(m[2], env, { group: false });
      if (!b || a === b) return null;
      const eot = !!(m[3] || m[5]);
      return [{ kind: 'becomeCopy', target: a, of: b, ...(eot ? { endOfTurn: true } : {}), ...(ex ? { except: ex } : {}) }];
    }
    if ((m = s.match(/^return target (.*?spell)(?: you control| an opponent controls)? to its owner's hand$/))) {
      const q = p.noun(m[1], { zone: 'stack' });
      if (!q || env.targets.length) return null;
      env.targets.push(query({ ...q, ...(/ you control /.test(s) ? { ctl: 'you' } : / an opponent controls /.test(s) ? { ctl: 'opp' } : {}) }));
      return [{ kind: 'returnSpell', target: 'chosen0', to: 'hand' }];
    }
    // Casting for free.
    if ((m = s.match(/^you may cast (an?|any number of|up to (?:two|three)) (.*?)spells?(?: with mana value (.+?))? from your (hand|graveyard) without paying (?:its|their) mana costs?$/))) return null;
    if (/^shuffle all cards from your graveyard into your library$/.test(s)) return [{ kind: 'moveAll', player: 'you', from: ['graveyard'], to: 'library' }];
    if ((m = s.match(/^(target player|target opponent|that player|each player|each opponent) (?:shuffles|puts) (their graveyard|their hand|their hand and graveyard) (?:into their library)$/))) {
      const w = p.player(m[1], env);
      return w ? [{ kind: 'moveAll', player: w, from: ['hand', 'graveyard'].filter((z) => m[2].includes(z)), to: 'library' }] : null;
    }
    if ((m = s.match(new RegExp(`^put (${N}) (${COUNTERS}|finality|stun) counters? on (?:it|that creature)$`))) && env.itKind === 'perm' && (m[3] === 'finality') && env.it !== 'self') return null;
    return null;
  }

  /** "you may cast a spell with mana value 4 or less from your hand without paying its mana cost" */
  function freeFromHand(s, env) {
    const m = s.match(/^you may cast (an?|any number of|up to two|up to three) (.*?)spells?(?: with mana value ((?:x|\d+) or less|less than or equal to .+?))? from your (hand|graveyard) without paying (?:its|their) mana costs?$/);
    if (!m) return null;
    const q = m[2] === '' ? {} : p.noun(`${m[2]}spell`, { zone: 'stack' });
    if (!q) return null;
    delete q.z;
    let mv;
    if (m[3]) {
      const k = m[3].match(/^(\d+) or less$/);
      if (k) q.mvmax = Number(k[1]);
      else { const a = /^x or/.test(m[3]) ? (env.hasX ? { n: 'x' } : null) : p.amount(m[3].replace(/^less than or equal to /, ''), env); if (!a) return null; mv = { max: a }; }
    }
    const n = /^an?$/.test(m[1]) ? 1 : m[1] === 'any number of' ? 99 : num(m[1].slice(6));
    return [{ kind: 'castFree', from: m[4], ...(Object.keys(q).length ? { q: query(q) } : {}), ...(mv ? { mv } : {}), ...(n > 1 ? { count: n } : {}) }];
  }

  // -------------------------------------------------------------------------
  // Conditions, amounts, events, costs, statics
  // -------------------------------------------------------------------------
  function condition(s, env) {
    let m;
    if ((m = s.match(new RegExp(`^there are ${N} or more card types among cards in your graveyard$`)))) return amt({ n: 'cardTypes' }, num(m[1]));
    if ((m = s.match(new RegExp(`^(?:there are )?${N} or more (.*?cards) (?:are )?in your graveyard$`))) || (m = s.match(new RegExp(`^(?:you have )?${N} or more (.*?cards) in your graveyard$`)))) { const c = card(m[2], env); return c && !c.mv ? amt({ n: 'cardsIn', zone: 'graveyard', of: 'you', ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) }, num(m[1])) : null; }
    if ((m = s.match(/^there(?: is|'s) an? (.+? card) in your graveyard$/)) || (m = s.match(/^an? (.+? card) is in your graveyard$/))) { const c = card(m[1], env); return c && !c.mv ? amt({ n: 'cardsIn', zone: 'graveyard', of: 'you', ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) }, 1) : null; }
    if (/^~ is in your graveyard$/.test(s)) return { k: 'inGraveyard' };
    if ((m = s.match(new RegExp(`^an opponent has ${N} or more cards in (?:their|his or her) graveyard$`)))) return amt({ n: 'cardsIn', zone: 'graveyard', of: 'opponent' }, num(m[1]));
    if (/^there are no cards in your graveyard$/.test(s)) return amt({ n: 'cardsIn', zone: 'graveyard', of: 'you' }, undefined, 0);
    if ((m = s.match(new RegExp(`^(you have|an opponent has|that player has) ${N} or (more|fewer) cards in hand$`)))) { const of = { 'you have': 'you', 'an opponent has': 'opponent' }[m[1]] ?? env.who ?? env.eventPlayer; return of ? amt({ n: 'cardsIn', zone: 'hand', of }, m[3] === 'more' ? num(m[2]) : undefined, m[3] === 'fewer' ? num(m[2]) : undefined) : null; }
    if ((m = s.match(/^(an opponent|that player) has no cards in hand$/))) { const of = m[1] === 'an opponent' ? 'opponent' : env.who ?? env.eventPlayer; return of ? amt({ n: 'cardsIn', zone: 'hand', of }, undefined, 0) : null; }
    if ((m = s.match(/^an opponent has more cards in hand than you$/))) return { k: 'amt', a: { n: 'cardsIn', zone: 'hand', of: 'opponent' }, cmp: { n: 'cardsIn', zone: 'hand', of: 'you' }, min: 1 };
    if (env?.itKind === 'perm' && /^(?:self|subject|mem|chosen\d)$/.test(env.it ?? '') && (m = s.match(/^(?:it's|it was|that creature is|that creature was|that permanent is|that permanent was|that land was|that artifact was|the sacrificed (?:creature|permanent) was) (not )?(?:an? )?(.+)$/)) && !/counter|kicked|attack|block|tapped|turn|dealt/.test(m[2])) {
      const q = p.noun(m[2]) ?? p.noun(`${m[2]} creature`);
      if (q && Object.keys(q).every((x) => ['t', 'st', 'all', 'c', 'nc', 'nt', 'nst', 'sup', 'nsup', 'mc', 'cl', 'mvmin', 'mvmax'].includes(x))) { const of = /^the sacrificed/.test(s) ? (env.paidOne === 'sac' ? 'paid' : env.it === 'self' ? null : env.it) : /^that /.test(s) && env.it === 'self' && !env.selfToo ? (env.targets?.length === 1 ? 'chosen0' : env.evIt === 'subject' ? 'subject' : null) : env.it; if (!of) return null; const c = { k: 'objIs', of, q: query(q) }; return m[1] ? { k: 'not', c } : c; }
    }
    if (env?.it === 'mem' && env.itKind === 'card') {
      if ((m = s.match(/^(?:it's|that card is|the card is|the revealed card is|it is|the milled card was|the discarded card was) (not )?(?:an? )?(.+?)(?: card)?$/)) || (m = s.match(/^(?:it|that card) (isn't) an? (.+?)(?: card)?$/)) || (m = s.match(/^an? ()(.+?) card (?:was|is) (?:revealed|milled|exiled|put into (?:your|their) graveyard) this way$/))) {
        const c = card(`${m[2]} card`, env);
        if (!c || c.mv) return null;
        return amt({ n: 'mem', q: query(c.q), ...(/ milled this way$/.test(s) ? { seen: true } : {}) }, m[1] ? undefined : 1, m[1] ? 0 : undefined);
      }
    }
    if (/^you won$/.test(s) && env?.on === 'clash') return amt({ n: 'wins' }, 1);
    return null;
  }

  function amountOf(s, env) {
    let m;
    if (env?.it === 'mem' && (m = s.match(/^(?:its|that (?:creature )?card's|the (?:revealed|exiled|milled|discarded) (?:creature )?card's) (power|toughness)$/)) && env.itKind === 'card') return { n: 'mem', sum: m[1] };
    if ((env?.it === 'mem' || env?.shown) && (m = s.match(/^the number of (.*?cards) (?:revealed|discarded|exiled|milled|returned) this way$/))) { const c = card(m[1], env); return c && !c.mv ? { n: 'mem', ...(env.until ? { all: true } : {}), ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) } : null; }
    if ((m = s.match(/^the number of (.*?cards) in (your graveyard|all graveyards|(?:your|target|an|each) opponents?'?s?'? graveyards?|your hand|(?:that|target) player's hand|their hand|their graveyard|(?:that|target) player's graveyard|target opponent's hand|your library)$/))) {
      const c = card(m[1], env);
      if (!c || c.mv || c.q.any) return null;
      const where = m[2];
      if (/graveyard/.test(where) && !/player|their|target/.test(where)) return { n: 'count', q: query({ ...c.q, z: 'gy', ...(where === 'your graveyard' ? { ctl: 'you' } : where === 'all graveyards' ? {} : { ctl: 'opp' }) }) };
      const of = /^your/.test(where) ? 'you' : /^target/.test(where) ? (env.targets?.length ? null : p.player(where.replace(/'s .*$/, ''), env)) : env.who ?? env.eventPlayer;
      return of ? { n: 'cardsIn', zone: /graveyard/.test(where) ? 'graveyard' : /library/.test(where) ? 'library' : 'hand', of, ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) } : null;
    }
    if (/^the number of card types among cards in your graveyard$/.test(s)) return { n: 'cardTypes' };
    if (env?.it === 'mem' && (m = s.match(/^(?:its|that card's|the revealed card's|the exiled card's|the milled card's|the discarded card's) mana value$/))) return { n: 'mem', sum: 'mv' };
    if (env?.it === 'mem' && /^the total mana value of (?:those cards|cards (?:revealed|exiled|milled) this way)$/.test(s)) return { n: 'mem', sum: 'mv' };
    return null;
  }

  function eachOf(s, env) {
    let m;
    if (/^card type among cards in your graveyard$/.test(s)) return { n: 'cardTypes' };
    if ((m = s.match(/^(.*?card) in (your graveyard|all graveyards|their graveyard|your opponents' graveyards|your hand|their hand|target opponent's hand|that player's hand)$/))) return amountOf(`the number of ${m[1]}s in ${m[2]}`, env ?? { targets: [] });
    if ((env?.it === 'mem' || env?.shown) && (m = s.match(/^(.*?card) (?:revealed|milled|exiled|discarded|returned|put into (?:your|their|a) (?:hand|graveyard)) this way$/))) { const c = card(m[1], env); return c && !c.mv ? { n: 'mem', ...(env.until ? { all: true } : {}), ...(Object.keys(c.q).length ? { q: query(c.q) } : {}) } : null; }
    return null;
  }

  function eventOf(s) {
    let m;
    if (/^you win a coin flip$/.test(s)) return [{ on: 'coinWon', player: 'you' }];
    if (/^~ explores$/.test(s)) return [{ on: 'explored', who: 'self', it: 'self' }];
    if ((m = s.match(/^an? (.+?) explores$/))) { const q = p.noun(m[1]); return q ? [{ on: 'explored', who: query(q), it: 'subject' }] : null; }
    return null;
  }

  /** One part of a cost. Fills in `cost`; returns false when it is not understood. */
  function costPart(s, cost, state) {
    let m;
    if (s === 'exile ~') { cost.exileHere = true; return true; }
    if (s === "return ~ to its owner's hand") { cost.bounceSelf = true; return true; }
    if ((m = s.match(new RegExp(`^return (another|${N}) (.+?)(?: you control)? to (?:its|their) owner's hand$`))) && !cost.sac && !cost.discard && !cost.bounce && / you control /.test(s)) {
      const q = p.noun((m[1] === 'another' ? 'other ' : '') + m[3]);
      if (!q) return false;
      cost.bounce = { q: query({ ...q, ctl: 'you' }), count: m[1] === 'another' ? 1 : num(m[2]) };
      return true;
    }
    if ((m = s.match(new RegExp(`^exile (another|${N})( other)? (.*?cards?) from your graveyard$`))) && !cost.sac && !cost.discard && !cost.bounce && !cost.exileGy) {
      const c = card(m[4].replace(/^cards$/, 'card'), {});
      if (!c || c.mv) return false;
      cost.exileGy = { q: query(c.q), count: m[1] === 'another' ? 1 : num(m[2]) };
      return true;
    }
    if ((m = s.match(new RegExp(`^discard ${N} (.+? cards?)$`))) && !/random/.test(s) && !cost.sac && !cost.discard && !cost.bounce && !cost.exileGy) {
      const c = card(m[2], {});
      if (!c || c.mv || !Object.keys(c.q).length) return false;
      cost.discard = num(m[1]);
      cost.discardQ = query(c.q);
      return true;
    }
    if ((m = s.match(new RegExp(`^discard ${N} cards? at random$`))) && !cost.discard && !cost.discardRandom) { cost.discardRandom = num(m[1]); return true; }
    if ((m = s.match(/^exile an? (.+?) you control$/)) && !cost.sac && !cost.discard && !cost.bounce && !cost.exileGy) {
      const q = p.noun(m[1]);
      if (!q) return false;
      cost.bounce = { q: query({ ...q, ctl: 'you' }), count: 1, exile: true };
      return true;
    }
    void state;
    return false;
  }

  function statics(s, cond, base) {
    let m;
    void base;
    const iff = cond ? { if: cond } : {};
    if (!cond && /^play with the top card of your library revealed$/.test(s)) return [{ kind: 'topCard', who: 'all' }];
    if (!cond && /^players play with the top cards? of their libraries revealed$/.test(s)) return [{ kind: 'topCard', who: 'each' }];
    if (!cond && (m = s.match(/^(players|your opponents) play with their hands revealed$|^play with your hand revealed$/))) return [{ kind: 'openHand', who: m[1] === 'players' ? 'all' : m[1] ? 'opp' : 'you' }];
    if ((m = s.match(/^you may cast ~ from (exile|your graveyard)(?: if (.+))?$/))) {
      const c = m[2] ? p.condition(m[2], {}) : cond;
      if (m[2] && (!c || cond) || /kicked/.test(JSON.stringify(c ?? ''))) return null;
      return [{ kind: 'castSelf', zone: m[1] === 'exile' ? 'exile' : 'graveyard', ...(c ? { if: c } : {}) }];
    }
    if (!cond && /^you may look at the top card of your library any time$/.test(s)) return [{ kind: 'topCard', who: 'you' }];
    if ((m = s.match(/^(once (?:during )?each of your turns, )?you may ((?:play|cast) .+?) from (your graveyard|the top of your library)$/))) {
      const zone = m[3] === 'your graveyard' ? 'graveyard' : 'top';
      if (/^play snow /.test(m[2])) return null;
      const parts = m[2].split(/ and (?=cast |play )/);
      const out = [];
      for (const part of parts) {
        const k = part.match(/^(play|cast) (.+)$/);
        let q;
        if (!k) return null;
        if (k[1] === 'play' && /^(?:lands|a land)$/.test(k[2])) q = { t: ['land'] };
        else if (k[1] === 'play' && /^cards$/.test(k[2])) q = {};
        else if (k[1] === 'cast' && /^(?:.+?) spells and (?:.+?) spells(?: with .+)?$/.test(k[2]) && !/ with /.test(k[2])) {
          const both = k[2].split(' and ').map((x) => p.noun(x, { zone: 'stack' }));
          if (both.length !== 2 || both.some((x) => !x)) return null;
          for (const x of both) { delete x.z; out.push({ kind: 'playFrom', zone, q: query({ ...x, nt: [...new Set([...(x.nt ?? []), 'land'])] }), ...iff, ...(m[1] ? { oncePerTurn: true } : {}) }); }
          continue;
        } else if (k[1] === 'cast') { q = /^spells$|^a spell$/.test(k[2]) ? { nt: ['land'] } : p.noun(k[2].replace(/^an? /, '').replace(/^instant and sorcery /, 'instant or sorcery ').replace(/ spells? /, ' ').replace(/^(.*)$/, (x) => (/spells?$/.test(x) ? x : x.replace(/^(.+?)( with .+)$/, '$1$2'))), { zone: 'stack' }) ?? spellWith(k[2]); } else return null;
        if (!q) return null;
        delete q.z;
        if (k[1] === 'cast') q.nt = [...new Set([...(q.nt ?? []), 'land'])];
        out.push({ kind: 'playFrom', zone, q: query(q), ...iff, ...(m[1] ? { oncePerTurn: true } : {}) });
      }
      return m[1] && out.length > 1 ? null : out;
    }
    if (!cond && /^you may cast spells from your hand without paying their mana costs$/.test(s)) return [{ kind: 'playFrom', zone: 'hand', q: query({ nt: ['land'] }), free: true }];
    return null;
  }
  /** "a creature spell with mana value 2 or less" */
  function spellWith(t) {
    const m = t.replace(/^an? /, '').match(/^(.*?)spells?( with (?:mana value|power) \d+ or (?:less|greater))$/);
    if (!m) return null;
    return card(`${m[1]}card${m[2]}`, {})?.q ?? null;
  }

  /** Lets the abilities that exile something remember it for the ones that speak of "the exiled card". */
  function linkUp(def, spell) {
    if (!/"kind":"recall"|"of":"linked"|"zone":"linked"/.test(JSON.stringify(def))) return true;
    if (spell) return false;
    let found = 0;
    const walk = (list) => {
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        for (const k of ['effects', 'otherwise']) if (Array.isArray(e[k])) walk(e[k]);
        if (list.some((x) => x.kind === 'recall' || x.of === 'linked')) continue;
        const of = e.kind === 'exile' && /^chosen/.test(e.target) ? e.target : e.kind === 'fromGraveyard' && e.to === 'exile' && /^chosen/.test(e.target) ? e.target : (e.kind === 'take' || e.kind === 'place') && e.to === 'exile' ? 'mem' : null;
        if (!of) { if (e.kind === 'exile' || e.kind === 'exileGraveyard' || (e.kind === 'fromGraveyard' && e.to === 'exile')) found = -99; continue; }
        if (list[list[i + 1]?.kind === 'veil' ? i + 2 : i + 1]?.kind !== 'link') list.splice(i + 1, 0, { kind: 'link', of });
        found++;
      }
    };
    for (const a of [...(def.triggers ?? []), ...(def.activated ?? [])]) { walk(a.effects); for (const x of a.modes ?? []) walk(x.effects); }
    return found > 0;
  }

  /** Whole lines of a permanent: entering as a copy. */
  function line(bare, def, base) {
    let m;
    if ((m = bare.match(/^(you may have )?~ (enter|enters) as a copy of (?:any|an?) (.+?)(?:, except (.+))?$/)) && !def.cloneOf && !!m[1] === (m[2] === 'enter')) {
      const q = p.noun(m[3]);
      const ex = m[4] ? exceptOf(m[4], {}) : undefined;
      if (!q || (m[4] && !ex)) return false;
      def.cloneOf = { q: query({ ...q, oth: true }), ...(ex ? { except: ex } : {}), ...(m[1] ? {} : { must: true }) };
      return true;
    }
    void base;
    return false;
  }

  const WORDS = /^(?:will of the council|council's dilemma|kinship|imprint|grandeur|parley|sweep|inspired|radiance|cohort|rally|adamant|addendum|eminence|paradox|descend \d|fathomless descent|void|secret council|bloodrush) — /;
  /** Dice tables are printed as lines of their own; join them to the line that rolls. */
  function joinRows(lines) {
    const out = [];
    for (const raw of lines) {
      const l = raw.replace(WORDS, '');
      const m = l.match(/^(\d+)(?:[—–-](\d+))? \| (.+)$/);
      if (m && out.length) out[out.length - 1] += ` [[${m[1]}|${m[2] ?? m[1]}|${m[3].replace(/\.$/, '')}]]`;
      else out.push(l);
    }
    return out;
  }
  function table(text, env) {
    const at = text.indexOf(' [[');
    if (at < 0) return undefined;
    const rows = [...text.slice(at).matchAll(/ \[\[(\d+)\|(\d+)\|(.+?)\]\]/g)];
    const head = text.slice(0, at).replace(/\.$/, '').match(/^(?:(.+?)(?:\. (?:then )?|, then ))?roll a d(\d+)$/);
    if (!head || rows.map((r) => r[0]).join('') !== text.slice(at)) return null;
    const pre = head[1] ? p.effects(head[1], env) : [];
    if (!pre) return null;
    const out = [...pre, { kind: 'roll', sides: Number(head[2]) }];
    let want = 1;
    for (const r of rows) {
      if (Number(r[1]) !== want) return null;
      want = Number(r[2]) + 1;
      const e = branch(r[3], env);
      if (!e) return null;
      out.push({ kind: 'cond', if: amt({ n: 'rolled' }, Number(r[1]), Number(r[2])), effects: e });
    }
    return want === Number(head[2]) + 1 ? out : null;
  }

  /** "A creature card and/or a land card": up to one of each, chosen one after the other. */
  const PAIR = /\ban? [^.,]+? cards? and\/or an? [^.,]+? card\b/;
  function pairs(text, effects) {
    if (!PAIR.test(text)) return effects;
    let split = 0;
    const walk = (list) => list.flatMap((e) => {
      if (Array.isArray(e.effects)) return [{ ...e, effects: walk(e.effects) }];
      const any = e.kind === 'take' && e.max === 1 && e.q ? JSON.parse(e.q.slice(2)).any : null;
      if (any?.length !== 2) return [e];
      split++;
      return [{ ...e, min: 0, q: query(any[0]) }, { ...e, min: 0, q: query(any[1]), add: true }];
    });
    const done = walk(effects);
    return split === 1 ? done : null;
  }
  const paired = (text, r) => { const effects = r && pairs(text, r.effects); return effects ? { ...r, effects } : null; };
  return { multi: (list, env, out) => { const r = multi(list, env, out); return r && paired(list.slice(0, r.used).join('. '), r); }, clause: (s, env) => freeFromHand(s.replace(/^then /, ''), env) ?? clause(s, env), condition, amount: amountOf, each: eachOf, eventOf, costPart, statics, line, linkUp, joinRows, table };
}
