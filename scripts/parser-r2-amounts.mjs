// Wordings and keyword actions that belong to no larger family; see packages/engine/src/r2-amounts.ts for the rules.
// `early` rewrites a card's text into words the other parsers know; the rest are fallbacks tried after them.

const up = (s) => s.replace(/\{([a-z\d/]+)\}/g, (x) => x.toUpperCase());
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const COST = '((?:\\{(?:\\d+|[wubrgcx]|[wubrg]/[wubrg])\\})+)';

/** Text changes that keep the meaning. [pattern, replacement]; applied to each lower-cased line. */
const SAME_WORDS = [
  [/\blearn\b(?=[.,]|$| and )/g, 'you may discard a card. if you do, draw a card'],
  [/\b(?:the city's blessing|the city’s blessing)\b/g, "the city's blessing"],
  [/\bphases? out\b/g, 'phases out'],
  [/\brecruit\b(?=[.,]|$)/g, 'draw a card, then discard a card. if a nonland card is discarded this way, create a 1/1 white human soldier creature token'],
  [/ for the rest of the game\b/g, ''],
];

import { makeMore } from './parser-r2-more.mjs';

export function makeR2(h) {
  const { N, num, query, noun, obj, player, clause, effects, condition, amount, each, eventOf, keywordAbility, keywordList, singular, nested, snapshot, restore, sentence, addTarget, COLORS } = h;
  let card = null; // the card being converted: { card, meta, raw }
  const missed = new Set();
  /** Phrases the usual rules only take in another form stand in the text as "grouped3s". */
  const groups = [];
  const group = (q) => { const text = JSON.stringify(q); let i = groups.indexOf(text); if (i < 0) i = groups.push(text) - 1; return `grouped${i}s`; };

  const isCreature = { t: ['creature'] };
  const mine = (q) => query({ ...q, ctl: 'you' });
  const attempt = (env, fn) => { const before = snapshot(env); const out = fn(); if (!out) restore(env, before); return out; };
  /** Several clauses one after the other. */
  const seq = (env, ...texts) => attempt(env, () => {
    const out = [];
    for (const t of texts) { const e = clause(t, env); if (!e) return null; out.push(...e); }
    return out;
  });
  const push = (def, t) => { (def.triggers ??= []).push(t); return true; };
  const active = (def, a) => { (def.activated ??= []).push(a); return true; };
  const choice = (def, c) => { (def.choose ??= []).push(c); return true; };

  // -------------------------------------------------------------------------
  // The whole text
  // -------------------------------------------------------------------------
  function setCard(c) { const was = card; card = c; return was; }

  const HEADER = /^(?!(?:max speed|solved|to solve|visit|prize|companion|boast|exhaust|eminence|forecast|channel|mono eminence|paradigm|power-up|[ivx, ]+) —)[a-zà-ü'!?,.\- ]{3,40} — (?=(?:when|whenever|at the beginning|as long as|during|other|creatures|\{|pay |sacrifice |discard |tap |until |artifacts? |~|exile |remove )[^—]*)/;
  /** Lines rewritten for a card of this kind. */
  function wording(l, meta) {
    const spell = meta.cardTypes.some((t) => t === 'instant' || t === 'sorcery');
    if (!spell) l = l.replace(HEADER, '');
    // Recent cards call the card itself he, she or him.
    if (!spell && meta.supertypes.includes('legendary') && !/\b(?:he or she|him or her|his or her)\b/.test(l) && !/\btarget\b.*\b(?:he|she|him|his|her)\b/.test(l)) {
      l = l.replace(/\b(?:he|she)'s\b/g, "~ is").replace(/\b(?:he|she)\b/g, '~').replace(/\bhim\b/g, '~').replace(/\bhis\b/g, "~'s").replace(/\bher\b(?= (?:power|toughness|owner|controller|base))/g, "~'s").replace(/\bher\b(?=[.,]| (?:to|from|onto|until|tapped)\b|$)/g, '~');
    }
    // Something other than this card.
    l = l.replace(/\b(up to (?:one|two|three)) target ([^,.]+?) other than ~/g, '$1 other target $2')
      .replace(/(?<!another |other )\btarget ([^,.]+?) other than ~/g, 'another target $1')
      .replace(/\ban? ([a-z ]+?) other than ~/g, 'another $1')
      .replace(/\b(all|each) ([a-z, ]+?) other than ~/g, (_m, w, q) => (w === 'all' ? `all other ${q}` : `each other ${q}`));
    l = l.replace(/\b(sacrifices? (?:an?|x|two|three) [a-z, -]+?) of (their|your|his or her) choice (with (?:the )?[a-z ]+?)(?=[.,]|$)/g, '$1 $3 of $2 choice')
      .replace(/\b(gets?) an additional (?=[+-])/g, '$1 ')
      .replace(/\b(it|they|that creature|those creatures|creatures you control|you control) also (gains?|gets?)\b/g, '$1 $2')
      .replace(/\b(proliferate|explores)( the second time)?, then (?:proliferate|it explores) again\b/g, (m, v) => `${v}, then ${v === 'explores' ? 'it ' : ''}${v}`)
      .replace(/\bwith \+1\/\+1 counters on (it|them)\b/g, 'with one or more +1/+1 counters on $1')
      .replace(/\bcreate a number of ([^.]+? tokens?)( with [a-z ,]+?)? equal to ([^.]+)/g, 'create x $1$2, where x is $3')
      ;
    // In a two-player game "that player" is the opponent when the event is about something of theirs.
    if (/^when(?:ever)? (?:an?|another|one or more) [^,]*?(?:an opponent controls|your opponents control)[^,]*, /.test(l) && !/\btarget (?:player|opponent)\b/.test(l)) {
      l = l.replace(/\bthat player (?=loses?\b|sacrifices?\b|discards?\b|mills?\b)/g, 'each opponent ').replace(/\bhave that player (?=lose\b)/g, 'have each opponent ');
    }
    return l;
  }

  function early(text, c, meta, raw) {
    card = { card: c, meta, raw };
    missed.clear();
    groups.length = 0;
    return text.split('\n').map((line) => {
      let l = extra.wording(wording(line, meta));
      for (const [re, to] of SAME_WORDS) l = l.replace(re, to);
      return l;
    }).reduce(spellJoin(meta), []).join('\n');
  }
  /** A spell's second paragraph that goes on about the first is part of it. */
  const spellJoin = (meta) => (out, l, i, all) => (i ? out : meta.cardTypes.some((t) => t === 'instant' || t === 'sorcery') ? extra.join(all) : extra.whole([...all]));

  // -------------------------------------------------------------------------
  // Keywords
  // -------------------------------------------------------------------------
  /** The abilities a keyword stands for, as a piece of a definition; null when it is not one. */
  function fragment(p) {
    const def = { keywords: [], power: 1, toughness: 1 };
    const base = { cardName: '~', creature: true, vehicle: false, spell: false, equipment: false, attaches: false, hasX: false, colors: [], subtypes: [], fragment: true };
    if (!keywordAbility(p, def, base) && !h.countKeyword(p, def, base)) return null;
    delete def.power; delete def.toughness;
    if (Object.keys(def).some((k) => !['keywords', 'triggers', 'activated', 'static'].includes(k))) return null;
    if (def.activated?.some((a) => a.zone)) return null;
    return def;
  }
  /** Keywords such as "undying and exalted" that need more than a keyword flag: { keywords, change }. */
  function grant(words) {
    const out = { keywords: [], change: {} };
    const text = [];
    for (const p of words.split(/,? and |, /)) {
      const plain = keywordList(p);
      if (p.trim() === 'exploit') { (out.change.triggers ??= []).push({ on: 'enters', who: 'self', text: 'Exploit', effects: [{ kind: 'exploit' }] }); text.push('Exploit'); continue; }
      if (plain) { out.keywords.push(...plain); continue; }
      if (/["«]/.test(p)) return null;
      const f = fragment(p.trim());
      if (!f) return null;
      out.keywords.push(...f.keywords);
      text.push(cap(up(p.trim())));
      for (const [k, to] of [['triggers', 'triggers'], ['activated', 'activated'], ['static', 'statics']]) if (f[k]) (out.change[to] ??= []).push(...f[k]);
    }
    if (text.length) out.change.text = text.join(', ');
    return out;
  }

  function keyword(p, def, base) {
    let m;
    if (extra.keyword(p, def, base)) return true;
    const fixed = (s) => new RegExp(`^${s}$`);
    if (p === 'ascend' || p === 'storied') {
      if (base.spell) { (base.pre ??= []).push({ kind: 'gainHonor', name: p === 'ascend' ? 'blessing' : 'story' }); return true; }
      def.keywords.push(p);
      return true;
    }
    if (p === 'split second') { def.keywords.push('splitSecond'); return true; }
    if (p === 'phasing' && !base.spell) { def.keywords.push('phasing'); return true; }
    if (p === 'undaunted') { ((def.cast ??= {}).less ??= []).push({ n: 1 }); return true; }
    if ((m = p.match(/^dredge (\d+)$/))) { def.dredge = Number(m[1]); return true; }
    if ((m = p.match(fixed(`miracle ${COST}`)))) { def.miracle = up(m[1]); return true; }
    if ((m = p.match(fixed(`transmute ${COST}`))) && !/x/.test(m[1])) {
      const mv = card.meta.manaValue;
      return active(def, { name: `Transmute ${up(m[1])}`, cost: { mana: up(m[1]), discardSelf: true }, zone: 'hand', sorcery: true, effects: [{ kind: 'search', q: query({ mvmin: mv, mvmax: mv }), count: 1, to: 'hand' }] });
    }
    if ((m = p.match(fixed(`reinforce (\\d+)—${COST}`))) && !/x/.test(m[2])) return active(def, { name: `Reinforce ${m[1]}`, cost: { mana: up(m[2]), discardSelf: true }, zone: 'hand', targets: [query(isCreature)], effects: [{ kind: 'addCounters', target: 'chosen0', count: Number(m[1]) }] });
    if ((m = p.match(fixed(`(cycling|basic landcycling|landcycling|(?:[a-z]+)cycling) ${COST}`))) && !/x/.test(m[2])) {
      const word = m[1].replace(/ ?cycling$/, '');
      const q = word === '' ? null : word === 'basic land' ? { t: ['land'], sup: ['basic'] } : word === 'land' ? { t: ['land'] } : word === 'artifact land' ? { all: ['artifact', 'land'] } : singular.has(word) ? { st: [singular.get(word)] } : undefined;
      if (q === undefined) return false;
      return active(def, { name: cap(m[1]), cost: { mana: up(m[2]), discardSelf: true }, zone: 'hand', effects: [q ? { kind: 'search', q: query(q), count: 1, to: 'hand' } : { kind: 'draw', player: 'you', count: 1 }] });
    }
    if ((m = p.match(fixed(`recover ${COST}`))) && !/x/.test(m[1])) {
      return push(def, {
        on: 'dies', who: query({ ...isCreature, own: 'you' }), zone: 'graveyard', text: `Recover ${up(m[1])}`,
        effects: [{ kind: 'may', prompt: `Pay ${up(m[1])} to return this card to your hand? Otherwise it is exiled.`, cost: up(m[1]), effects: [{ kind: 'fromGraveyard', target: 'self', to: 'hand' }], otherwise: [{ kind: 'fromGraveyard', target: 'self', to: 'exile' }] }],
      });
    }
    if ((m = p.match(/^ripple (\d+)$/))) {
      return push(def, {
        on: 'castSelf', who: 'self', text: `Ripple ${m[1]}`,
        effects: [{ kind: 'may', prompt: `Reveal the top ${m[1]} cards of your library?`, effects: [{ kind: 'gather', from: ['top'], count: Number(m[1]), reveal: true }, { kind: 'castFree', from: 'pool', q: query({ name: [card.meta.name ?? card.card.name] }), count: Number(m[1]) }, { kind: 'place', what: 'pool', from: 'library', to: 'bottom' }] }],
      });
    }
    if (base.spell) return false;
    // Ward with something other than plain mana.
    if ((m = p.match(/^ward—(.+)$/))) {
      const pay = wardCost(m[1]);
      if (pay) { (def.wardPay ??= []).push(pay); return true; }
      return false;
    }
    if (/^(?:exalted|extort)$/.test(p) && !base.creature) return keywordAbility(p, def, { ...base, creature: true });
    if (/^unearth /.test(p) && !base.creature) return keywordAbility(p, def, { ...base, creature: true });
    if ((m = p.match(fixed(`(eternalize|embalm) ${COST}`))) && !/x/.test(m[2])) return rise(def, m[1], { mana: up(m[2]) });
    if ((m = p.match(/^(eternalize|embalm)—(.+)$/))) { const c = h.costOf(m[2]); return !!c && !c.zone && rise(def, m[1], c.cost); }
    if ((m = p.match(fixed(`encore ${COST}`))) && !/x/.test(m[1])) return active(def, {
      name: `Encore ${up(m[1])}`, cost: { mana: up(m[1]), exileSelf: true }, zone: 'graveyard', sorcery: true,
      effects: [{ kind: 'copyToken', of: 'self', count: 1, haste: true, atEnd: 'sacrifice' }, { kind: 'pump', target: 'mem', power: 0, toughness: 0, keywords: ['mustAttack'] }],
    });
    if ((m = p.match(/^hideaway (\d+)$/))) return push(def, {
      on: 'enters', who: 'self', text: `Hideaway ${m[1]}`,
      effects: [{ kind: 'gather', from: ['top'], count: Number(m[1]) }, { kind: 'take', max: 1, min: 1, to: 'exile' }, { kind: 'veil' }, { kind: 'link', of: 'mem' }, { kind: 'place', what: 'pool', from: 'library', to: 'bottomRandom' }],
    });
    if (!base.creature) return false;
    if (p === 'exploit') return push(def, { on: 'enters', who: 'self', text: 'Exploit', effects: [{ kind: 'exploit' }] });
    if (p === 'enlist') return push(def, { on: 'attacks', who: 'self', text: 'Enlist', effects: [{ kind: 'enlistTap' }] });
    if (p === 'soulbond') {
      push(def, { on: 'enters', who: 'self', text: 'Soulbond', effects: [{ kind: 'pairUp' }] });
      return push(def, { on: 'enters', who: mine({ ...isCreature, oth: true }), if: { k: 'not', c: { k: 'paired' } }, text: 'Soulbond', effects: [{ kind: 'pairUp', other: 'subject' }] });
    }
    if (p === 'unleash') {
      choice(def, { c: 'unleash' });
      (def.static ??= []).push({ kind: 'bonus', to: 'self', power: 0, toughness: 0, keywords: ['cantBlock'], if: { k: 'amt', a: { n: 'counters', of: 'self' }, min: 1 } });
      return true;
    }
    if ((m = p.match(/^tribute (\d+)$/))) return choice(def, { c: 'tribute', n: Number(m[1]) });
    if ((m = p.match(/^amplify (\d+)$/))) return choice(def, { c: 'amplify', n: Number(m[1]) });
    if ((m = p.match(/^devour (?:(land|artifact|food) )?(\d+)$/))) return choice(def, { c: 'devour', n: Number(m[2]), q: query(m[1] === 'food' ? { st: ['Food'] } : { t: [m[1] ?? 'creature'] }) });
    if (p === 'ravenous') {
      if (!base.hasX || def.entersCounters) return false;
      def.entersCounters = { count: 1, per: { n: 'x' } };
      return push(def, { on: 'enters', who: 'self', if: { k: 'amt', a: { n: 'x' }, min: 5 }, text: 'Draw a card', effects: [{ kind: 'draw', player: 'you', count: 1 }] });
    }
    if ((m = p.match(/^firebending (\d+)$/))) return firebend(def, { n: 'const', v: Number(m[1]) }, m[1]);
    if ((m = p.match(/^firebending x, where x is (.+)$/))) { const per = amount(m[1], { permanent: true, trigger: true, targets: [], it: 'self', itKind: 'perm' }); return !!per && firebend(def, per, 'X'); }
    if (p === 'increment') return push(def, {
      on: 'cast', player: 'you', text: 'Increment', if: { k: 'or', any: [{ k: 'more', a: { n: 'castMana' }, b: { n: 'power', of: 'self' } }, { k: 'more', a: { n: 'castMana' }, b: { n: 'toughness', of: 'self' } }] }, effects: [{ kind: 'addCounters', target: 'self', count: 1 }],
    });
    if ((m = p.match(/^champion an? (.+)$/))) {
      const q = m[1] === 'creature' ? isCreature : singular.has(m[1]) ? { st: [singular.get(m[1])] } : noun(m[1]);
      if (!q) return false;
      push(def, {
        on: 'enters', who: 'self', text: `Champion a ${m[1]}`,
        effects: [{ kind: 'chooseFromSide', q: mine({ ...q, oth: true }), min: 0, max: 1, prompt: `Champion: exile another ${m[1]} you control, or this is sacrificed.` }, {
          kind: 'cond', if: { k: 'amt', a: { n: 'mem' }, min: 1 }, effects: [{ kind: 'place', what: 'mem', to: 'exile' }, { kind: 'link', of: 'mem' }], otherwise: [{ kind: 'sacrifice', target: 'self' }],
        }],
      });
      return push(def, { on: 'leaves', who: 'self', text: 'Return the championed card', effects: [{ kind: 'recall' }, { kind: 'place', what: 'mem', to: 'battlefield', how: { ownerControls: true } }] });
    }
    return false;
  }

  function firebend(def, per, n) {
    return push(def, { on: 'attacks', who: 'self', text: `Firebending ${n}`, effects: [{ kind: 'combatMana', mana: ['R'], per, until: 'endCombat' }, { kind: 'keywordDone', name: 'firebend' }] });
  }
  function rise(def, word, cost) {
    const big = word === 'eternalize';
    return active(def, {
      name: `${cap(word)}${cost.mana ? ` ${cost.mana}` : ''}`, cost: { ...cost, exileSelf: true }, zone: 'graveyard', sorcery: true,
      effects: [{ kind: 'copyToken', of: 'self', count: 1, except: { colors: [big ? 'B' : 'W'], addSubtypes: ['Zombie'], noCost: true, ...(big ? { power: 4, toughness: 4 } : {}) } }],
    });
  }
  function wardCost(text) {
    let m;
    if ((m = text.match(/^pay (\d+) life$/))) return { life: Number(m[1]) };
    if ((m = text.match(/^((?:\{(?:\d+|[wubrg])\})+), pay (\d+) life$/))) return { mana: m[1].toUpperCase(), life: Number(m[2]) };
    if ((m = text.match(/^collect evidence (\d+)$/))) return { take: evidence(Number(m[1])) };
    if ((m = text.match(/^waterbend (\{\d+\})$/))) return { mana: m[1], waterbend: true };
    if ((m = text.match(new RegExp(`^sacrifice ${N} (.+)$`)))) { const q = noun(m[2]); return q ? { sac: { q: query(q), count: num(m[1]) } } : null; }
    if ((m = text.match(new RegExp(`^discard ${N} (.*?)cards?( at random)?$`)))) { const q = m[2] ? noun(`${m[2].trim()} card`, { zone: 'card' }) : null; return m[2] && !q ? null : { discard: { count: num(m[1]), ...(q ? { q: query(q) } : {}), ...(m[3] ? { random: true } : {}) } }; }
    return null;
  }

  // -------------------------------------------------------------------------
  // Lines
  // -------------------------------------------------------------------------
  /** Lines about a permanent as a whole. True when the definition was changed. */
  function line(bare, def, base) {
    let m;
    if (/\. as long as [^.]+, they also have [^."]+\.?$/.test(bare)) return extra.line(bare.replace(/\.$/, ''), def, base);
    // Phyrexian mana in an activation cost: two life instead, as a second way to activate it.
    if (!base.spell && (m = bare.match(/^([^:"]*\{[wubrg]\/p\}[^:"]*): (.+)$/))) {
      const costs = [m[1]];
      for (let i = 0; i < costs.length;) {
        const x = costs[i].match(/\{([wubrg])\/p\}/);
        if (!x) { i++; continue; }
        const paid = costs[i].replace(x[0], '');
        costs.splice(i, 1, costs[i].replace(x[0], `{${x[1]}}`), life(paid));
      }
      const all = [...new Set(costs)].map((c) => h.activated(`${c}: ${m[2]}`, base));
      if (all.some((a) => !a?.ability || a.ability.once || a.ability.times || a.ability.onceEver)) return false;
      (def.activated ??= []).push(...all.map((a, i) => ({ ...a.ability, name: i && a.ability.cost.life ? `${a.ability.name} (paying ${a.ability.cost.life} life)` : a.ability.name })));
      return true;
    }
    if ((m = bare.match(/^backup (\d+)$/)) && base.creature) {
      const rest = card.raw.split('\n').map((l) => l.trim());
      const at = rest.findIndex((l) => /^Backup \d+/i.test(l));
      const text = rest.slice(at + 1).filter(Boolean).join('\n');
      const own = text && nested({ ...card.card, oracle_text: text }, { ...card.meta }, text);
      if (!own) return false;
      const extra = Object.keys(own).filter((k) => own[k] !== undefined && !['keywords', 'triggers', 'activated', 'static', 'autoConverted'].includes(k) && JSON.stringify(own[k]) !== JSON.stringify(card.meta[k]));
      if (extra.length) return false;
      const change = { ...(own.triggers ? { triggers: own.triggers } : {}), ...(own.activated ? { activated: own.activated } : {}), ...(own.static ? { statics: own.static } : {}) };
      const gains = [
        ...(own.keywords.length ? [{ kind: 'pump', target: 'chosen0', power: 0, toughness: 0, keywords: own.keywords }] : []),
        ...(Object.keys(change).length ? [{ kind: 'change', target: 'chosen0', change: { ...change, text } }] : []),
      ];
      return push(def, {
        on: 'enters', who: 'self', text: `Backup ${m[1]}`, targets: [query(isCreature)],
        effects: [{ kind: 'addCounters', target: 'chosen0', count: Number(m[1]) }, { kind: 'cond', if: { k: 'not', c: { k: 'isSource', of: 'chosen0' } }, effects: gains }],
      });
    }
    if (base.creature && (m = bare.match(/^as long as ~ is paired with another creature, (?:each of those creatures|both creatures) (?:has|have|gets?) (.+)$/))) {
      const own = h.statics(`soulbound creatures ${/ gets? /.test(bare) ? 'get' : 'have'} ${m[1]}`, base);
      if (!own) return false;
      (def.static ??= []).push(...own);
      return true;
    }
    return false;
  }
  /** Add two life to the cost left after taking out one mana symbol. */
  function life(cost) {
    const parts = cost.split(', ').map((x) => x.trim()).filter(Boolean);
    const at = parts.findIndex((x) => /^pay \d+ life$/.test(x));
    if (at >= 0) parts[at] = `pay ${Number(parts[at].match(/\d+/)[0]) + 2} life`; else parts.push('pay 2 life');
    return parts.join(', ');
  }

  // -------------------------------------------------------------------------
  // Object phrases
  // -------------------------------------------------------------------------
  let plain = false;
  const TAIL = / (?:you control|an opponent controls|your opponents control|you don't control|cards?|spells?)$/;
  /** undefined: read it the usual way; null: not understood. */
  function nounOf(text, zone) {
    const s = text.trim();
    if (plain) return undefined;
    { const g = s.match(/^(?:other )?grouped(\d+)s( you control)?$/); if (g) return JSON.parse(groups[Number(g[1])]); }
    if (s === 'soulbound creatures') return { t: ['creature'], pair: true };
    const usual = (t) => { plain = true; try { return noun(t, { zone }); } finally { plain = false; } };
    const q = usual(s);
    if (q) return q;
    const key = `${zone}|${s}`;
    if (missed.has(key)) return null;
    const out = wider(s, zone);
    if (!out) missed.add(key);
    return out;
  }
  function wider(s, zone) {
    let m;
    const own1 = extra.noun(s, zone, (rest, x) => more(rest, x));
    if (own1 !== undefined) return own1;
    function more(rest, extra) { const q = rest.trim() && noun(rest.replace(/ {2,}/g, ' ').trim(), { zone }); return q && !Object.keys(extra).some((k) => q[k] !== undefined) ? { ...q, ...extra } : null; };
    if ((m = s.match(/ with power or toughness (\d+) or (less|greater)(?= |$)/))) return more(s.replace(m[0], ''), { any: m[2] === 'less' ? [{ pmax: +m[1] }, { tmax: +m[1] }] : [{ pmin: +m[1] }, { tmin: +m[1] }] });
    if ((m = s.match(/ with (?:total|combined) power and toughness (\d+) or (less|greater)(?= |$)/))) return more(s.replace(m[0], ''), m[2] === 'less' ? { sizemax: +m[1] } : { sizemin: +m[1] });
    if ((m = s.match(/ with power and toughness each (\d+) or (less|greater)(?= |$)/))) return more(s.replace(m[0], ''), m[2] === 'less' ? { pmax: +m[1], tmax: +m[1] } : { pmin: +m[1], tmin: +m[1] });
    if (!zone && (m = s.match(/ you (?:both )?own(?: and control)?(?= |$)/))) return more(s.replace(m[0], ''), { own: 'you', ...(/control/.test(m[0]) ? { ctl: 'you' } : {}) });
    if (!zone && (m = s.match(/ (?:you own but don't control|you don't own)(?= |$)/))) return more(s.replace(m[0], ''), /but/.test(m[0]) ? { own: 'you', ctl: 'opp' } : { own: 'opp' });
    if (!zone && (m = s.match(/ that shares? a (creature type|color|card type) with (?:~|it)(?= |$)/))) return more(s.replace(m[0], ''), { kin: { 'creature type': 'type', color: 'color', 'card type': 'card' }[m[1]] });
    if ((m = s.match(/ (?:that aren't|that isn't|that aren’t) of the chosen (type|color)(?= |$)/))) return more(s.replace(m[0], ''), m[1] === 'type' ? { nst: ['$type'] } : { nc: ['$color'] });
    if ((m = s.match(/ (?:that aren't|that isn't) (?:an? )?([a-z-]+)(?= you control| an opponent controls|$)/))) { const k = kindOf(m[1]); return k?.st ? more(s.replace(m[0], ''), { nst: k.st }) : k?.c ? more(s.replace(m[0], ''), { nc: k.c }) : null; }
    if ((m = s.match(/(?:^| )(\d+)\/(\d+) (?=creatures?\b)/))) return more(s.replace(m[0], ' '), { pmin: +m[1], pmax: +m[1], tmin: +m[2], tmax: +m[2] });
    if ((m = s.match(/ (?:that are|that's|that're) one or more colors(?= |$)/))) return more(s.replace(m[0], ''), { c: Object.values(COLORS) });
    if ((m = s.match(/ with (?:one or more counters|counters) on (?:it|them)(?= |$)/))) return more(s.replace(m[0], ''), { anyctr: true });
    if (!zone && (m = s.match(/^suspected /))) return more(s.slice(10), { susp: true });
    if ((m = s.match(/^(.+?) (?:that's|that is|that are|that're) (?:neither (.+) nor (.+))$/))) { const a = kindOf(m[2]); const b = kindOf(m[3]); return a?.st && b?.st ? more(m[1], { nst: [...a.st, ...b.st] }) : null; }
    // "Creature that's a Zombie or a Vampire", "creatures that are red and\/or have flying".
    if ((m = s.match(/^(.+?) (?:that's|that is|that are|that're) (?:both )?(?:an? )?(.+?)( you control| an opponent controls| you don't control)?$/)) && !/ that | with /.test(m[1])) {
      const base = noun(m[1] + (m[3] ?? ''), { zone });
      const parts = m[2].split(/, and\/or | and\/or |,? or |, /).map((x) => kindOf(x.replace(/^(?:an? |has |have |that's |are |is )+/, '')));
      if (!base || base.any || parts.some((x) => !x)) return null;
      return parts.length === 1 ? (Object.keys(parts[0]).some((k) => base[k] !== undefined) ? null : { ...base, ...parts[0] }) : { ...base, any: parts };
    }
    if (/ attached to /.test(s)) return null;
    // Lists the usual way does not take: each part on its own.
    const tail = s.match(TAIL)?.[0] ?? '';
    let rest = tail ? s.slice(0, -tail.length) : s;
    if (/ you control (?:and|or) .+ you control$/.test(s)) { const two = s.split(/ (?:and|or) (?=(?:other |another )?[a-z-]+ you control)/); if (two.length < 2) return null; const qs = two.map((x) => noun(x, { zone })); if (qs.some((x) => !x || x.any)) return null; for (const x of qs) delete x.ctl; return { ctl: 'you', any: qs }; }
    const oth = /^(?:another|other) /.test(rest);
    if (oth) rest = rest.replace(/^(?:another|other) /, '');
    const list = rest.split(/, and\/or | and\/or |,? or |, (?:and )?| and (?:each |all )?/).map((x) => x.trim()).filter(Boolean);
    if (list.length < 2 || list.length > 8) return null;
    const own = list.some((x, i) => i && /^an? /.test(x));
    // "A creature card and/or a land card" is one of each; cards are read by the zone rules.
    if (zone === 'card' || (own && / and /.test(rest.replace(/and\/or/g, ' and ')))) return null;
    if (!own && /^(?:legendary|basic|nontoken|token|tapped|untapped|attacking|blocking|nonland|noncreature|colorless|multicolored|white|blue|black|red|green|non-?[a-z]+|enchanted|equipped|modified|snow|historic|face-down) /.test(list[0]) && list.slice(1).some((x) => !/ /.test(x))) return null;
    const parts = list.map((x) => { const t = x.replace(/^an? /, ''); const at = TAIL.test(t) ? '' : tail; return noun(t + (/cards?$/.test(at) && / /.test(t) && /s$/.test(at) ? at : at), { zone }); });
    if (parts.some((x) => !x || x.oth || x.diff || x.any)) return null;
    const out = oth ? { oth: true } : {};
    for (const k of Object.keys(parts[0])) if (parts.every((x) => JSON.stringify(x[k]) === JSON.stringify(parts[0][k]))) { out[k] = parts[0][k]; for (const x of parts) delete x[k]; }
    if (parts.some((x) => !Object.keys(x).length) || out.any) return null;
    // Plain lists of subtypes need no alternatives.
    if (parts.every((x) => Object.keys(x).join() === 'st')) return { ...out, st: [...new Set(parts.flatMap((x) => x.st))] };
    return { ...out, any: parts };
  }
  /** "Zombie", "red", "flying", "legendary": one quality. */
  function kindOf(w) {
    if (COLORS[w]) return { c: [COLORS[w]] };
    if (w === 'colorless') return { cl: true };
    if (w === 'multicolored') return { mc: true };
    if (/^(?:legendary|basic|snow)$/.test(w)) return { sup: [w] };
    if (w === 'token') return { tok: true };
    if (/^(?:attacking|blocking)$/.test(w)) return w[0] === 'a' ? { atk: true } : { blk: true };
    if (w === 'tapped') return { tap: true };
    if (/^(?:enchanted|equipped|modified)$/.test(w)) return { [{ enchanted: 'ench', equipped: 'eqp', modified: 'mod' }[w]]: true };
    if (singular.has(w)) return { st: [singular.get(w)] };
    const t = h.typeWord(w);
    if (t) return { t: [t] };
    const m = w.match(/^non-?([a-z]+)$/);
    if (m && COLORS[m[1]]) return { nc: [COLORS[m[1]]] };
    if (m && singular.has(m[1])) return { nst: [singular.get(m[1])] };
    const k = h.keywordList(w);
    return k?.length === 1 ? { k: k[0] } : null;
  }

  /** Object phrases tried last: groups whose plural has no "s", "the creature you control". */
  function objOf(s, env, grouped) {
    const m = s.match(/^the (creature|artifact|land|permanent)s? (you control|you don't control|an opponent controls)$/);
    if (m) {
      const at = env.targets.map((k, i) => [k, i]).filter(([k]) => String(k).includes(m[2] === 'you control' ? '"ctl":"you"' : '"ctl":"opp"'));
      if (at.length !== 1) return null;
      env.it = `chosen${at[0][1]}`; env.itKind = 'perm';
      return env.it;
    }
    if (/^(?:those creatures|those permanents|those lands|they|them)$/.test(s) && env.lastGroup) return env.lastGroup;
    if (grouped && /^[a-z][a-z, -]+ (?:you control|your opponents control|an opponent controls)$/.test(s) && !/^(?:target|up to|an?|one|two|three|any|the|that|those|another) /.test(s)) { const q = noun(s.replace(/^(?:all|each) /, '')); return q && !q.z ? query(q) : null; }
    return null;
  }

  const evidence = (n) => [{ from: 'graveyard', do: 'exile', q: query({}), count: 1, mv: n, text: `Exile cards with total mana value ${n} or more from your graveyard` }];
  function costPart(p, cost) {
    { const c = p.match(/^collect evidence (\d+)$/); if (c && !cost.take) { cost.take = evidence(Number(c[1])); return true; } }
    if (p === '{q}') { cost.untap = true; return true; }
    { const w = p.match(/^waterbend (\{(?:\d+|x)\})$/); if (w && cost.mana === undefined) { cost.mana = up(w[1]); cost.waterbend = true; return true; } }
    return false;
  }

  // -------------------------------------------------------------------------
  // Several sentences
  // -------------------------------------------------------------------------
  const BACK = /\b(?:if you do|if you don't|if a player does|otherwise|this way|when you do|if they do|if that player does|if no one does|that many)\b/;
  function effectsOf(text, env) {
    const s = text.trim().replace(/\.$/, '');
    if (!s.includes('. ')) return null;
    // Lands that become creatures "are still lands": animating never takes a type away.
    if (/\bbecomes? /.test(s) && /(^|\. )(?:they're|it's) still (?:lands?|a land)(?=\. |$)/.test(s)) { const e = effects(s.replace(/\. (?:they're|it's) still (?:lands?|a land)(?=\. |$)/, ''), env); return e?.some((x) => x.kind === 'animate') ? e : null; }
    const list = s.split('. ');
    // "A gets +1/+1 until end of turn. If C, it gets +2/+2 until end of turn instead."
    for (let i = 1; i < list.length; i++) {
      const alt = instead(list[i]);
      if (!alt || (list[i + 1] && BACK.test(list[i + 1]))) continue;
      const out = attempt(env, () => {
        const head = i > 1 ? effects(list.slice(0, i - 1).join('. '), env) : [];
        if (!head) return null;
        const base = effects(list[i - 1], env);
        if (!base?.length) return null;
        noteGroup(list[i - 1], base, env);
        const c = condition(alt.if, { ...env });
        if (!c) return null;
        const n = env.targets.length;
        const it = [env.it, env.itKind];
        const other = effects(alt.text, env);
        if (!other || env.targets.length !== n) return null;
        if (base.length > 1 && !base.every((e) => other.some((x) => x.kind === e.kind))) return null;
        if (other.length !== base.length && base.length > 1) return null;
        [env.it, env.itKind] = it;
        const rest = i + 1 < list.length ? effects(list.slice(i + 1).join('. '), env) : [];
        return rest && [...head, { kind: 'cond', if: c, effects: other, otherwise: base }, ...rest];
      });
      if (out) return out;
    }
    // Sentence by sentence, remembering the group the last one was about.
    const at = list.findIndex((x, i) => i && /^(?:those (?:creatures|lands|permanents)|they)\b/.test(x));
    if (at > 0 && !list.slice(at).some((x) => BACK.test(x))) return attempt(env, () => {
      const head = effects(list.slice(0, at).join('. '), env);
      if (!head) return null;
      noteGroup(list[at - 1], head, env);
      if (!env.lastGroup) return null;
      const rest = effects(list.slice(at).join('. '), env);
      return rest && [...head, ...rest];
    });
    return null;
  }
  /** { if, text } of a sentence that replaces the one before it. */
  function instead(s) {
    let m;
    if ((m = s.match(/^(?:then )?if ([^,]+(?:, [^,]+)*?), (?:instead )?(.+?)$/)) && /\binstead\b/.test(s)) return { if: m[1], text: m[2].replace(/^instead /, '').replace(/ instead\b/, '') };
    if ((m = s.match(/^(.+?) instead if (.+)$/))) return { if: m[2], text: m[1] };
    return null;
  }
  function noteGroup(sentenceText, effs, env) {
    delete env.lastGroup;
    const t = [...new Set(effs.map((e) => e.target))];
    if (t.length === 1 && isGroup(t[0]) && !env.targets.length) env.lastGroup = t[0];
    void sentenceText;
  }
  const isGroup = (t) => typeof t === 'string' && t.startsWith('q:');

  /** Lines tried when nothing else took them. */
  function lastLine(bare, bullets, def, base) {
    if (bullets.length || base.spell) return false;
    let s = bare.trim();
    let cond;
    let m;
    const add = (x) => { (def.static ??= []).push(...x); return true; };
    if ((m = s.match(/^during your turn, (.+)$/))) { cond = { k: 'yourTurn' }; s = m[1]; } else if ((m = s.match(/^as long as (.+?), (.+)$/))) { cond = condition(m[1], { static: true, permanent: true }); if (!cond) return false; s = m[2]; } else if ((m = s.match(/^(.+) as long as (.+)$/)) && !/["«]/.test(m[2])) { cond = condition(m[2], { static: true, permanent: true }); if (!cond) return false; s = m[1]; }
    if (cond && /kicked|"k":"died"|inGraveyard/.test(JSON.stringify(cond))) return false;
    const withIf = (list) => list.map((x) => ({ ...x, ...(cond ? { if: x.if ? { k: 'and', all: [cond, x.if] } : cond } : {}) }));
    // Abilities that trigger an additional time.
    if ((m = s.match(/^if a triggered ability of (.+?) triggers, (?:that ability|it) triggers an additional time$/))) {
      const q = m[1] === 'a permanent you control' ? {} : noun(m[1].replace(/^an? /, '').replace(/^another /, 'other '));
      if (q) return add(withIf([{ kind: 'extraTrigger', src: query({ ...q, ctl: 'you' }) }]));
      return !cond && extra.line(s, def, base);
    }
    if ((m = s.match(/^if (.+?) (entering|dying)(?: the battlefield)? causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time$/))) {
      const q = m[1] === 'a permanent' ? {} : noun(m[1].replace(/^an? /, ''));
      return !!q && add(withIf([{ kind: 'extraTrigger', ev: query(q), on: m[2] === 'entering' ? ['enters'] : ['dies'] }]));
    }
    if (/^the "legend rule" doesn't apply$/.test(s)) return add(withIf([{ kind: 'rule', rule: 'noLegendRule', who: 'any' }]));
    if ((m = s.match(/^the "legend rule" doesn't apply to (.+)$/))) { const q = noun(m[1]); return !!q && add(withIf([{ kind: 'rule', rule: 'noLegendRule', who: 'you', q: query(q) }])); }
    const own = staticOf(s, cond, base);
    if (own) return add(own);
    if (!cond && extra.line(s, def, base)) return true;
    // Groups whose words the usual rules do not take as plural.
    if ((m = s.match(/^((?:other |all |each |each other )?[a-z][a-z, '-]*?) (gets?|has|have|can't|attacks?|are|is) (.+)$/)) && !/^(?:~|it|enchanted|equipped|you|target)\b/.test(m[1]) && !/grouped/.test(s)) {
      const q = noun(m[1].replace(/^(?:all|each) /, ''));
      if (q && !q.z) {
        const verb = { gets: 'get', has: 'have', attacks: 'attack', is: 'are' }[m[2]] ?? m[2];
        const x = h.statics(`${group(q)} ${verb} ${m[3]}`, base) ?? staticOf(`${group(q)} ${verb} ${m[3]}`, undefined, base);
        if (x) return add(withIf(x));
      }
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Conditions, amounts, events
  // -------------------------------------------------------------------------
  function conditionOf(s, env = {}) {
    if (/^you have the city's blessing$/.test(s)) return { k: 'honor', name: 'blessing' };
    if (/^you have an enduring story$/.test(s)) return { k: 'honor', name: 'story' };
    if (/^~ is paired with another creature$/.test(s)) return { k: 'paired' };
    if (/^tribute wasn't paid$/.test(s)) return { k: 'counters', name: 'tribute', max: 0 };
    let m;
    const all = (x) => x && query({ ...x, ctl: 'you' });
    if (/^you have a full party$/.test(s)) return { k: 'amt', a: { n: 'party' }, min: 4 };
    if (/^each player has no cards in hand$/.test(s)) return { k: 'and', all: [{ k: 'hand', max: 0 }, { k: 'amt', a: { n: 'hand', who: 'opponent' }, max: 0 }] };
    if ((m = s.match(/^each player has (\d+) or less life$/))) return { k: 'and', all: [{ k: 'life', max: +m[1] }, { k: 'oppLife', max: +m[1] }] };
    if ((m = s.match(/^a library has (\w+) or fewer cards in it$/)) && num(m[1])) return { k: 'or', any: ['you', 'opponent'].map((who) => ({ k: 'amt', a: { n: 'library', who }, max: num(m[1]) })) };
    if ((m = s.match(/^you attacked with (\w+) or more creatures this turn$/)) && num(m[1])) return { k: 'turn', f: 'attackers', who: 'you', min: num(m[1]) };
    if ((m = s.match(/^creatures you control have total power (\d+) or greater$/))) return { k: 'totalPower', min: +m[1] };
    if ((m = s.match(/^you control (\w+) or more creatures with different powers$/)) && num(m[1])) return { k: 'powers', min: num(m[1]) };
    if ((m = s.match(/^you had a creature enter(?: the battlefield)? under your control this turn$/))) return { k: 'turn', f: 'inCreature', who: 'you', min: 1 };
    if ((m = s.match(/^(another )?creature entered(?: the battlefield)? under your control this turn$/))) return null;
    if ((m = s.match(/^all (.+?) you control are (white|blue|black|red|green)$/))) { const q = noun(m[1]); return q ? { k: 'count', q: query({ ...q, nc: [COLORS[m[2]]], ctl: 'you' }), max: 0 } : null; }
    if ((m = s.match(new RegExp(`^you control at least ${N} (other )?(.+)$`)))) { const q = noun((m[2] ?? '') + m[3]); return q ? { k: 'count', q: all(q), min: num(m[1]) } : null; }
    if ((m = s.match(/^you control (an?|another) (.+?) (?:and|or) (an?) (.+)$/))) { const [a, b] = [condition(`you control ${m[1]} ${m[2]}`, env), condition(`you control ${m[3]} ${m[4]}`, env)]; return a && b ? (/ and an? /.test(s) ? { k: 'and', all: [a, b] } : { k: 'or', any: [a, b] }) : null; }
    if ((m = s.match(/^there (?:are|is) (\w+) or more (.+) (?:on the battlefield|among permanents you control)$/)) && num(m[1])) { const q = noun(m[2]); return q ? { k: 'count', q: query({ ...q, ...(/you control$/.test(s) ? { ctl: 'you' } : {}) }), min: num(m[1]) } : null; }
    if ((m = s.match(/^(?:its|that creature's) (power|toughness) is (\d+)( or (?:less|greater))?$/)) && env.itKind === 'perm' && /^(?:chosen\d|subject)$/.test(env.it)) return { k: 'amt', a: { n: m[1], of: env.it }, ...(m[3] !== ' or less' ? { min: +m[2] } : {}), ...(m[3] !== ' or greater' ? { max: +m[2] } : {}) };
    if ((m = s.match(/^you don't have (.+)$/))) { const c = condition(`you have ${m[1]}`, env); return c && { k: 'not', c }; }
    if ((m = s.match(/^(.+?) (?:and|, and) (.+)$/)) && /^(?:you|it|that|there|an opponent|~)\b/.test(m[2])) { const a = condition(m[1], env); const b = a && condition(m[2], env); if (b) return { k: 'and', all: [a, b] }; }
    return null;
  }
  function amountOf(s, env) {
    if (/^the number of creatures (?:it|~) devoured$/.test(s) && !env.selfGone) return { n: 'named', name: 'devoured' };
    void env;
    return null;
  }
  function eachOf(s) {
    if (/^creature (?:it|~) devoured$/.test(s)) return { n: 'named', name: 'devoured' };
    return null;
  }
  const acting = (action, who) => ({ on: 'keywordAction', who, it: who === 'self' ? 'self' : 'subject', def: { action } });
  function event(s) {
    let m;
    if (/^~ exploits a creature$/.test(s)) return [acting('exploit', 'self')];
    if ((m = s.match(/^(?:a|an) (.+? you control) exploits a creature$/))) { const q = noun(m[1]); return q && [acting('exploit', query(q))]; }
    if ((m = s.match(/^(?:a|an) (.+? you control) exploits an? (.+)$/))) { const q = noun(m[1]), b = noun(m[2]); return q && b && !b.ctl && !b.z && [{ ...acting('exploit', query(q)), def: { action: 'exploit', other: query(b) } }]; }
    if ((m = s.match(/^(?:a|an) (.+? you control) exploits an? (.+)$/))) { const q = noun(m[1]), b = noun(m[2]); return q && b && !b.ctl && !b.z && [{ ...acting('exploit', query(q)), def: { action: 'exploit', other: query(b) } }]; }
    if ((m = s.match(/^(?:a|an) (.+? you control) enlists a creature$/))) { const q = noun(m[1]); return q && [acting('enlist', query(q))]; }
    if (/^~ enlists a creature$/.test(s)) return [acting('enlist', 'self')];
    if (/^you empower jace$/.test(s)) return [{ on: 'keywordAction', player: 'you', def: { action: 'empower' } }];
    return null;
  }

  // -------------------------------------------------------------------------
  // Clauses
  // -------------------------------------------------------------------------
  const DUR = '(until end of turn|until your next turn)';
  function clauseOf(text, env) {
    const s = text.trim().replace(/^then /, '');
    let m;
    // "Creatures you control gain trample and get +X/+X until end of turn, where X is ...": the size first.
    if ((m = s.match(new RegExp(`^(until end of turn, )?(.+?) (gains?|has|have) ([a-z ,]+?),? and (gets? [+-]\\w+\\/[+-]\\w+)(?: ${DUR})?(, where x is .+| for each .+)?$`))) && (m[1] || m[6])) {
      const words = keywordList(m[4]) ? `${m[2]} ${m[5]} and ${m[3]} ${m[4]} ${m[6] ?? 'until end of turn'}${m[7] ?? ''}` : null;
      if (words && words !== s) return clause(words, env);
    }
    // "gets +1/+1 for each creature you control and gains reach until end of turn"
    if ((m = s.match(new RegExp(`^(.+?) (gets? [+-]\\w+\\/[+-]\\w+) (?:${DUR} )?for each (.+?) and (gains? .+?)(?: ${DUR})?$`))) && (m[3] || m[6])) {
      const how = m[3] ?? m[6];
      return seq(env, `${m[1]} ${m[2]} ${how} for each ${m[4]}`, /target /.test(m[1]) ? `it ${m[5].replace(/^gain /, 'gains ')} ${how}` : `${m[1]} ${m[5]} ${how}`);
    }
    if ((m = s.match(/^until end of turn, (.+)$/)) && !/until end of turn/.test(m[1])) {
      const reach = m[1].match(/^(.+?)(, where x is .+| for each .+)$/);
      const e = reach ? clause(`${reach[1]} until end of turn${reach[2]}`, env) : null;
      if (e) return e;
      const list = m[1].split(/(?:, and | and |, )(?=(?:(?:up to one )?(?:another |other )?target |creatures? |other |each |all ))/);
      if (list.length > 1) { const all = seq(env, ...list.map((x) => `${x} until end of turn`)); if (all) return all; }
    }
    // Undying, exalted and the like, given to something for a while.
    if ((m = s.match(new RegExp(`^(?:(.+?) )?(?:(gets?) ([+-]\\d+)/([+-]\\d+) and )?gains? ([a-z ,{}\\d/]+?) ${DUR}$`))) && !/\blife\b/.test(m[5]) && !keywordList(m[5])) {
      const g = grant(m[5]);
      const o = g && (m[1] ? obj(m[1], env) : env.itKind === 'perm' ? env.it : null);
      if (o && Object.keys(g.change).length && m[6] === 'until end of turn') return [...(g.keywords.length || m[2] ? [{ kind: 'pump', target: o, power: Number(m[3] ?? 0), toughness: Number(m[4] ?? 0), ...(g.keywords.length ? { keywords: g.keywords } : {}) }] : []), { kind: 'change', target: o, change: g.change }];
    }
    if ((m = s.match(/^(?:(.+?) )?gains your choice of (.+?) until end of turn$/))) return pickKeyword(m[1], m[2], '', env);
    if ((m = s.match(/^(.+?) (gets [+-]\d+\/[+-]\d+) and gains your choice of (.+?) until end of turn$/))) return pickKeyword(m[1], m[3], m[2], env);
    if ((m = s.match(/^(.+?) loses? ([a-z ,]+?) until end of turn$/)) && !/\blife\b|\babilities\b/.test(m[2])) {
      const words = keywordList(m[2]);
      const o = words && obj(m[1], env);
      return o ? [{ kind: 'change', target: o, change: { lose: words } }] : null;
    }
    if ((m = s.match(/^detain (.+)$/))) return targetsOf(m[1], env, (t) => [{ kind: 'pump', target: t, power: 0, toughness: 0, keywords: ['cantAttack', 'cantBlock', 'noActivate'], duration: 'yourNextTurn' }]);
    if ((m = s.match(/^suspect (.+)$/))) return targetsOf(m[1], env, (t) => [{ kind: 'suspect', target: t }]);
    if ((m = s.match(/^(?:you may have )?(.+?) becomes? no longer suspected$/)) || (m = s.match(/^(it)(?:'s| is) no longer suspected$/))) { const o = obj(m[1], env); const e = o && [{ kind: 'suspect', target: o, off: true }]; return e && /^you may/.test(s) ? [{ kind: 'may', prompt: sentence(s.replace(/^you may /, ''), env), effects: e }] : e; }
    if ((m = s.match(/^airbend (.+)$/))) return targetsOf(m[1], env, (t) => [{ kind: 'airbend', target: t }]);
    if ((m = s.match(/^earthbend (\d+|x)$/))) {
      if (m[1] === 'x' && !env.hasX) return null;
      if (env.targets.length >= 3) return null;
      env.targets.push(mine({ t: ['land'] }));
      env.it = `chosen${env.targets.length - 1}`;
      env.itKind = 'perm';
      return [{ kind: 'earthbend', target: env.it, count: m[1] === 'x' ? 1 : Number(m[1]), ...(m[1] === 'x' ? { per: { n: 'x' } } : {}) }];
    }
    if ((m = s.match(/^empower jace (\d+|x)$/))) return m[1] === 'x' && !env.hasX ? null : [{ kind: 'empowerJace', count: m[1] === 'x' ? 1 : Number(m[1]), ...(m[1] === 'x' ? { per: { n: 'x' } } : {}) }];
    if ((m = s.match(/^(.+?) phases out$/))) return targetsOf(m[1], env, (t) => [{ kind: 'phaseOut', target: t }]);
    if (/^end the turn$/.test(s)) return [{ kind: 'endTurn' }];
    if (/^exploit$/.test(s)) return [{ kind: 'exploit' }];
    if ((m = s.match(/^goad (.+)$/))) return targetsOf(m[1], env, (t) => [{ kind: 'pump', target: t, power: 0, toughness: 0, keywords: ['mustAttack'], duration: 'yourNextTurn' }]);
    if ((m = s.match(/^(?:its|that creature's|that permanent's) (controller|owner) (.+)$/)) && env.itKind === 'perm') {
      const who = player(`its controller`, env);
      const e = who && m[1] === 'controller' ? theirs(m[2], who, env) : null;
      if (e) return e;
    }
    if ((m = s.match(/^(target (?:player|opponent)) (creates?|investigates|manifests dread|proliferates|populates|scries|surveils) ?(.*)$/))) {
      const who = player(m[1], env);
      return who && theirs(`${m[2]}${m[3] ? ` ${m[3]}` : ''}`, who, env);
    }
    return null;
  }
  const VERB = { investigates: 'investigate', 'manifests dread': 'manifest dread', proliferates: 'proliferate', populates: 'populate', scries: 'scry', surveils: 'surveil', creates: 'create' };
  /** Another player does what the text says: "its controller investigates". */
  function theirs(text, who, env) {
    const m = text.match(/^(investigates|manifests dread|proliferates|populates|scries|surveils|creates)\b(.*)$/);
    if (!m) return null;
    const inner = { ...env, targets: [], trigger: false, it: undefined, itKind: undefined, who: undefined };
    const e = clause(VERB[m[1]] + m[2], inner);
    if (!e || inner.targets.length) return null;
    if (e.every((x) => (x.kind === 'createTokens' || x.kind === 'namedToken') && !x.forPlayer)) return e.map((x) => ({ ...x, forPlayer: who }));
    return null;
  }
  function pickKeyword(what, list, size, env) {
    const words = list.split(/, or | or |, /).map((x) => x.trim());
    const ids = words.map((w) => keywordList(w));
    if (words.length < 2 || ids.some((x) => !x)) return null;
    const o = what ? obj(what, env) : env.itKind === 'perm' ? env.it : null;
    if (!o) return null;
    const p = size.match(/([+-]\d+)\/([+-]\d+)/);
    return [...(p ? [{ kind: 'pump', target: o, power: Number(p[1]), toughness: Number(p[2]) }] : []), { kind: 'choose', prompt: 'Choose a keyword.', options: ids.map((k, i) => ({ text: cap(words[i]), effects: [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords: k }] })) }];
  }

  // -------------------------------------------------------------------------
  // Targets in unusual numbers
  // -------------------------------------------------------------------------
  /** Do something to each object of a phrase, whatever number of targets it stands for. */
  function targetsOf(text, env, make) {
    const m = text.match(new RegExp(`^(?:(up to) (two|three|four|five|six)|(one or two|one, two, or three)|(two|three|four)) (other )?target (.+)$`));
    if (!m) { const o = obj(text, env); return o ? make(o) : null; }
    if (env.targets.length || env.upTo || (m[5] && !env.permanent)) return null;
    const q = noun(m[6]);
    if (!q) return null;
    const [least, most] = m[1] ? [0, num(m[2])] : m[3] ? [1, m[3] === 'one or two' ? 2 : 3] : [num(m[4]), num(m[4])];
    const out = [];
    for (let i = 0; i < most; i++) {
      env.targets.push(query({ ...q, ...(m[5] ? { oth: true } : {}), ...(i ? { diff: true } : {}), ...(i >= least ? { opt: true } : {}) }));
      out.push(...make(`chosen${i}`));
    }
    env.it = env.itKind = undefined;
    env.many = true;
    return out;
  }
  /** "One or two target creatures each get +2/+1 until end of turn": the clause once for each. */
  function several(text, env) {
    const m = text.match(/^(.*?)(?:each of )?\b(up to (?:two|three|four|five|six)|one or two|one, two, or three|four|five|six) (other )?target (.+?)(?= (?:each )?(?:gets?|gains?|to their|to its|can't|until|deals?|phase|becomes?|loses?|on|onto|don't)\b|$)(.*)$/);
    if (!m || env.targets.length || env.upTo || /\btarget\b/.test(m[1] + m[5])) return null;
    if (m[3] && !env.permanent) return null;
    const from = m[5].match(/^ from (your|a single|graveyards|a) ?graveyard/);
    void from;
    const one = { ...env, targets: [], it: undefined, itKind: undefined, multi: true };
    const single = m[4].replace(/\b(creature|artifact|enchantment|land|permanent|planeswalker|spell|card|opponent|player)s\b/g, '$1').replace(/ and\/or | and (?=[a-z]+(?: |$))/g, ' or ');
    const rest = m[5].replace(/^ each /, ' ').replace(/^ (get|gain|deal|become|lose|phase)(?= )/, ' $1s').replace(/^ don't /, " doesn't ").replace(/ and gain /, ' and gains ').replace(/their owners?'s? hands?/, "its owner's hand").replace(/\btheir controllers?'?s?\b/, "its controller's");
    const effs = clause(`${m[1]}target ${single}${rest}`, one);
    if (!effs || one.targets.length !== 1 || !one.targets[0].startsWith('q:') || /controllerOf|"mem"/.test(JSON.stringify(effs))) return null;
    const kind = JSON.parse(one.targets[0].slice(2));
    const [least, most] = m[2].startsWith('up to') ? [0, num(m[2].slice(6))] : m[2] === 'one or two' ? [1, 2] : m[2] === 'one, two, or three' ? [1, 3] : [num(m[2]), num(m[2])];
    const out = [];
    for (let i = 0; i < most; i++) {
      out.push(...JSON.parse(JSON.stringify(effs).replaceAll('chosen0', `chosen${i}`)));
      env.targets.push(query({ ...kind, ...(m[3] ? { oth: true } : {}), ...(i ? { diff: true } : {}), ...(i >= least ? { opt: true } : {}) }));
    }
    env.it = env.itKind = undefined;
    env.many = true;
    return out;
  }

  // -------------------------------------------------------------------------
  // Static abilities
  // -------------------------------------------------------------------------
  /** "Other creatures you control have exalted": abilities that are more than a keyword flag. */
  const subject = (t, base) => {
    if (t === '~' || t === 'it') return base.creature ? 'self' : null;
    if (/^(?:enchanted|equipped) (?:creature|permanent|land|artifact)$/.test(t)) return base.attaches ? 'attached' : null;
    if (/^(?:each|all) /.test(t)) t = t.replace(/^(?:each|all) /, '');
    else if (!/s( |$)/.test(t)) return null;
    const q = noun(t);
    return q ? query(q) : null;
  };
  function staticOf(s, cond, base) {
    let m;
    if ((m = s.match(/^(.+?) (?:(gets?) ([+-]\d+)\/([+-]\d+) and )?(?:has|have) ([^"«]+)$/))) {
      const g = grant(m[5].replace(/\.$/, ''));
      const t = g && subject(m[1], base);
      if (!t || !Object.keys(g.change).length) return null;
      const iff = cond ? { if: cond } : {};
      return [
        ...(g.keywords.length || m[2] ? [{ kind: 'bonus', to: t, power: Number(m[3] ?? 0), toughness: Number(m[4] ?? 0), ...(g.keywords.length ? { keywords: g.keywords } : {}), ...iff }] : []),
        ...(Object.keys(g.change).length ? [{ kind: 'change', to: t, ...g.change, ...iff }] : []),
      ];
    }
    return null;
  }

  /** Corrections once every line has been read. False: not playable. */
  function finish(def, base, spellEffects) {
    if (base.pre && spellEffects) spellEffects.unshift(...base.pre);
    if (!extra.finish(def, base, spellEffects)) return false;
    void each; void effects; void eventOf; void addTarget; void COLORS;
    return true;
  }

  const extra = makeMore({ ...h, sentenceOf: h.parseSentence }, { keyword: (p, def, base) => keyword(p, def, base), group, grant, attempt, seq, pickKeyword, kindOf, noteGroup });
  const either = (a, b) => (...x) => a(...x) ?? b(...x);
  const kept = (a, b) => (t, env, ...x) => { const before = snapshot(env); const out = a(t, env, ...x); if (out) return out; restore(env, before); const two = b(t, env, ...x); if (!two) restore(env, before); return two; };
  return { readsX: extra.readsX, whereX: extra.whereX, obj: either(objOf, extra.obj), cost: costPart, effects: kept(effectsOf, extra.effects), setCard, early, noun: nounOf, last: lastLine, keyword, line, condition: either(conditionOf, (s, env) => extra.condition(s, env ?? {})), amount: either(amountOf, (s, env) => extra.amount(s, env ?? {})), each: either(eachOf, (s, env) => extra.each(s, env ?? {})), event: either(event, extra.event), clause: kept(kept(clauseOf, several), extra.clause), statics: staticOf, finish, grant, attempt };
}
