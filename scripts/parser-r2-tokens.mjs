// Rules text about tokens and copies that the older parsers do not know: any description of a token, lists of tokens,
// amounts and players worked out as they are made, tokens attached to things, and copies with exceptions.
// card-parser.mjs asks these functions last; each returns null when it does not know the text.

import { makeR2Copies } from './parser-r2-copies.mjs';
import { makeR2Words } from './parser-r2-tokens-words.mjs';
import { makeR2More } from './parser-r2-tokens-more.mjs';

const clone = (x) => JSON.parse(JSON.stringify(x));
const COLOR_WORDS = 'white|blue|black|red|green';
const COLOR_LIST = `(?:all colors|colorless|(?:${COLOR_WORDS})(?:(?:, and |, | and )(?:${COLOR_WORDS}))*)`;
/** Tokens the rules define, with the name the engine knows them by. */
const DEFINED = { powerstone: 'Powerstone', vibranium: 'Vibranium', heartwood: 'Heartwood', shard: 'Shard', incubator: 'Incubator', map: 'Map', gold: 'Gold', lander: 'Lander', junk: 'Junk', mutagen: 'Mutagen', treasure: 'Treasure', food: 'Food', clue: 'Clue', blood: 'Blood' };
const DEFINED_WORDS = Object.keys(DEFINED).join('|');
const ROLES = { monster: 'Monster', sorcerer: 'Sorcerer', wicked: 'Wicked', royal: 'Royal', cursed: 'Cursed', virtuous: 'Virtuous', 'young hero': 'Young Hero', huntsman: 'Huntsman', chef: 'Chef' };
const CARD_TYPES = ['artifact', 'enchantment', 'land', 'creature'];
/** Types of noncreature tokens the other lists lack. */
const OTHER_TYPES = ['Aura', 'Blood', 'Junk', 'Map', 'Powerstone', 'Gold', 'Incubator', 'Lander', 'Mutagen', 'Equipment', 'Vehicle', 'Clue', 'Food', 'Treasure', 'Forest', 'Plains', 'Island', 'Swamp', 'Mountain', 'Shrine', 'Shard', 'Curse', 'Role', 'Sliver', 'Dryad', 'Halfling', 'Kobold', 'Stangg', 'Drake', 'Wurm', 'Wall', 'Minion', 'Angel', 'Demon', 'Monster', 'Tentacle', 'Trilobite', 'Rabbit', 'Raccoon', 'Otter', 'Mount', 'Glimmer', 'Toy', 'Robot', 'Alien', 'Gamer', 'Performer', 'Child', 'Dalek', 'Cyberman', 'Sontaran', 'Detective', 'Sable', 'Oyster', 'Reveler', 'Lamia', 'Hippo', 'Elemental', 'Shapeshifter', 'Fish', 'Whale', 'Kraken', 'Ally', 'Spy', 'Eye', 'Hyena', 'Seal', 'Kavu', 'Insect', 'Homunculus', 'Clown', 'Carnivore', 'Tyranid', 'Astartes', 'Primarch', 'Necron', 'Snake'];
const SMALL = new Set(['of', 'the', 'and', 'a', 'an', 'to', 'in', 'on', 'for', 'from', 'with', 'by']);
const title = (t) => t.split(' ').map((w, i) => (i && SMALL.has(w) ? w : w.replace(/(^|-)([a-zà-ü])/g, (_x, a, b) => a + b.toUpperCase()))).join(' ');

/** Creature types that only tokens have. */
export const TOKEN_SUBTYPES = ['Pincher', 'Gorilla', 'Deserter', 'Sand', 'Attendee', 'Officer'];

export function makeR2Tokens(h) {
  const { N, num, query, COLORS, singular, A } = h;
  const COUNT = `(?:${N}|(x)|(that many)|(twice that many|twice x)|(a number of))`;

  const typeOf = (w) => A.tokenType(w) ?? OTHER_TYPES.find((t) => t.toLowerCase() === w) ?? (wideNow() ? singular.get(w) : null) ?? null;
  let wideNow = () => false;

  // --- one token description ----------------------------------------------
  /** "a legendary 4/2 green and white Wolf creature token with ..." without its count. */
  function describe(text, env) {
    let s = ` ${text.trim()} `;
    let m;
    const out = {};
    const take = (re) => { const x = s.match(re); if (x) s = s.replace(re, ' '); return x; };
    if (take(/ (?:that's|that are|and) (?:tapped and attacking|attacking and tapped)(?= )/) || take(/^ tapped and attacking(?= )/) || take(/ tapped and attacking $/)) { out.tapped = true; out.attacking = true; }
    if (take(/ (?:that's|that are|and) attacking(?= )/)) out.attacking = true;
    m = s.match(/^ ([^«]*?\btokens?)\b(.*)$/);
    if (!m) return null;
    let head = ` ${m[1].replace(/ ?tokens?$/, '')} `, tail = m[2];
    const pull = (re) => { const x = head.match(re); if (x) head = head.replace(re, ' '); return x; };
    if (pull(/^ tapped(?= )/)) out.tapped = true;
    const supers = [];
    if (pull(/ legendary(?= )/)) out.legendary = true;
    if (pull(/ snow(?= )/)) supers.push('snow');
    const size = pull(/ (\d+|x)\/(\d+|x)(?= )/);
    let colors = pull(new RegExp(` (${COLOR_LIST})(?= )`))?.[1];
    // What follows the word "token".
    let name;
    const ids = [];
    let keywords = [];
    let late;
    if ((m = tail.match(/ (?:that's|that are) (all colors|colorless|[a-z, ]+?)(?= $| with | named )/)) && new RegExp(`^${COLOR_LIST}$`).test(m[1])) { if (colors) return null; colors = m[1]; tail = tail.replace(m[0], ''); }
    const named = tail.match(/ named ([^«»]+?)(?= with | that's | that are | $)/);
    if (named) {
      name = named[1];
      // "Koma's Coil": the card's short name inside the token's name is read from the printed text.
      if (/~/.test(name)) {
        const shown = [...new Set([...A.raw().matchAll(/\btokens? named ([A-Z][^."“]*?)(?= with | that's | that are |[.,]|$)/gm)].map((x) => x[1]))].filter((x) => new RegExp(`^${name.split('~').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`, 'i').test(x));
        if (shown.length !== 1) return null;
        name = shown[0];
      }
      tail = tail.replace(named[0], '');
    }
    if ((m = tail.match(/^ with (.+?) $/)) || (m = tail.match(/^ (?:and it has|that has|that have) (.+?) $/))) {
      const rest = m[1].replace(/,? ?(?:and )?«(\d+)»/g, (_x, i) => { ids.push(Number(i)); return ''; }).trim();
      late = rest;
    } else if (tail.trim()) return null;
    const words = head.trim().split(/\s+/).filter(Boolean);
    const types = CARD_TYPES.filter((t) => words.includes(t));
    const sub = words.filter((w) => !CARD_TYPES.includes(w));
    // A defined token: "Treasure token", "Powerstone token".
    if (sub.length === 1 && DEFINED[sub[0]] && !size && (!colors || colors === 'colorless') && !name && !ids.length && !late && (!types.length || (types.length === 1 && types[0] === 'artifact')) && !out.legendary) {
      return { kind: 'namedToken', name: DEFINED[sub[0]], ...(out.tapped ? { tapped: true } : {}), ...(out.attacking ? { nope: true } : {}) };
    }
    if (sub.length === 1 && sub[0] === 'walker' && !size && !types.length) return { ...out, kind: 'createTokens', power: 2, toughness: 2, colors: ['B'], subtypes: ['Zombie'], name: 'Walker' };
    if (!types.length) return null;
    const subtypes = sub.map(typeOf);
    if (subtypes.some((x) => !x)) return null;
    const creature = types.includes('creature');
    const vehicle = subtypes.includes('Vehicle');
    if (!creature && size && !vehicle) return null;
    if (!subtypes.length && !creature && !name) return null;
    if (!colors) { if (creature || !(types.includes('artifact') || types.includes('land'))) return null; colors = 'colorless'; }
    Object.assign(out, { kind: 'createTokens', power: 0, toughness: 0, colors: colors === 'colorless' ? [] : colors === 'all colors' ? ['W', 'U', 'B', 'R', 'G'] : colors.split(/, and |, | and /).map((c) => COLORS[c]), subtypes });
    if (creature && !types.includes('land')) { if (types.includes('artifact')) out.artifact = true; if (types.includes('enchantment')) out.enchantment = true; } else out.types = types;
    if (supers.length) out.supers = supers;
    if (name) {
      if (/~/.test(name)) name = name.replaceAll('~', env.cardName ?? '');
      out.name = title(name.trim());
    }
    if (late) { const k = words2keywords(late, out); if (!k) return null; keywords = k; }
    if (ids.length) {
      const abilities = A.tokenAbilities(ids, subtypes, { types, name: out.name ?? env.tokenName });
      if (!abilities) return null;
      out.abilities = out.abilities ? join(out.abilities, abilities) : abilities;
    }
    if (keywords.length) out.keywords = keywords;
    const cda = (out.abilities?.static ?? []).filter((x) => x.kind === 'bonus' && x.to === 'self' && x.per && !x.if && (x.power === 1 || x.toughness === 1));
    if (size) {
      if (cda.some((x) => x.cda && x.power === 1 && x.toughness === 1 && Number(size[1]) === 1 && /power and toughness are each/.test(out.abilities.text))) return null;
      const X = { n: 'x' };
      if ((size[1] === 'x' || size[2] === 'x') && !env.hasX) return null;
      if (size[1] === 'x' && size[2] === 'x') Object.assign(out, { power: 1, toughness: 1, perPower: X });
      else {
        out.power = size[1] === 'x' ? 0 : Number(size[1]);
        out.toughness = size[2] === 'x' ? 0 : Number(size[2]);
        if (size[1] === 'x' || size[2] === 'x') out.sizes = { ...(size[1] === 'x' ? { power: X } : {}), ...(size[2] === 'x' ? { toughness: X } : {}) };
      }
    } else if (creature) {
      // Its own ability must say how big it is.
      if (!cda.some((x) => x.power === 1) || !cda.some((x) => x.toughness === 1)) return null;
    }
    return out;
  }
  const join = (a, b) => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = Array.isArray(v) ? [...(a[k] ?? []), ...v] : k === 'text' && a.text ? `${a.text}\n${v}` : v;
    return out;
  };
  /** Keywords of a token, including the ones that stand for a longer ability. */
  function words2keywords(text, out) {
    const list = [], more = [];
    for (const p of text.split(/,? and |, /).map((x) => x.trim()).filter(Boolean)) {
      const k = h.keywordList(p);
      if (k) { list.push(...k); continue; }
      if (/^(?:prowess|changeling|flash)$/.test(p)) { list.push(p); continue; }
      more.push(p);
    }
    if (more.length) {
      const abilities = A.tokenAbilities(more, out.subtypes, { types: ['creature'], words: true });
      if (!abilities) return null;
      list.push(...(abilities.keywords ?? []));
      delete abilities.keywords;
      if (Object.keys(abilities).length > 1) out.abilities = abilities;
    }
    return [...new Set(list)];
  }

  // --- how many, and lists -------------------------------------------------
  const countWord = new RegExp(`^${COUNT} `);
  /** "two 1/1 ... tokens", "a number of ... equal to ...", with everything after the count. */
  function counted(text, env) {
    let s = text.trim(), eq;
    const m = s.match(countWord);
    if (!m) return null;
    const [, n1, isX, many, twice, number] = m;
    s = s.slice(m[0].length);
    let count = n1 ? num(n1) : 1, per;
    if (number || (n1 === 'a' && /^number of /.test(s))) {
      const q = s.match(/^(?:number of )?(.+? tokens?(?: with (?:[a-z, ]|«\d+»)+?)?(?: named [a-z' ,-]+?)?(?: that are tapped and attacking)?) equal to (.+)$/);
      if (!q) return null;
      [, s, eq] = q;
      count = 1;
      per = h.amount(eq, env);
      if (!per) return null;
    } else if (isX || twice === 'twice x') { if (!env.hasX) return null; per = { n: 'x' }; if (twice) count = 2; } else if (many || twice) { per = env.eventAmount ? { n: 'event' } : wideNow() && !env.trigger ? more.thatMany(env) : null; if (!per) return null; if (twice) count = 2; }
    const t = describe(s, env);
    if (!t || t.nope) return null;
    return { ...t, count, ...(per ? { per } : {}) };
  }
  /** One or several descriptions: "a 1/1 A token, a 2/2 B token, and a 3/3 C token". */
  function list(text, env) {
    const one = counted(text, env);
    if (one) return [one];
    for (const sep of [', and ', ' and ', ', ', ' and/or ']) {
      for (let at = text.indexOf(sep); at > 0; at = text.indexOf(sep, at + 1)) {
        const rest = text.slice(at + sep.length);
        if (!countWord.test(rest)) continue;
        const a = counted(text.slice(0, at).replace(/,$/, ''), env) ?? short(text.slice(0, at).replace(/,$/, ''), rest, env);
        const b = a && list(rest, env);
        if (b) return [a, ...b];
      }
    }
    return null;
  }
  /** "create a Food and a Treasure token", "X Food and X Clue tokens": the word "token" comes once. */
  const short = (text, rest, env) => (!/\btokens?\b/.test(text) && / tokens?\b/.test(rest) && new RegExp(` (?:${DEFINED_WORDS})$`).test(text) ? counted(`${text} token`, env) : null);

  const WHO = "you and target opponent each|you and that player each|you and defending player each|each player other than target player|each other player|its controller|its owner|that player|the player|each player|you|target opponent|target player|each opponent|that [a-z]+'s controller|that [a-z]+'s owner|that opponent|defending player|an opponent|they|each of those players|enchanted player|that spell's controller|the chosen player";
  /** The players a "... creates" is about, as effect targets. */
  function creators(w, env) {
    if (!w || w === 'you') return ['you'];
    if (w === 'you and target opponent each') { const p = h.player('target opponent', env); return p ? ['you', p] : null; }
    if (w === 'you and that player each') { const p = h.player('that player', env); return p ? ['you', p] : null; }
    if (w === 'you and defending player each') { const p = h.player('defending player', env); return p ? ['you', p] : null; }
    if (w === 'each other player') return ['eachOpponent'];
    if (w === 'each player other than target player') return null;
    if (w === 'that opponent') { const p = h.player('that player', env); return p && [p]; }
    if (w === 'they') {
      if (env.who && !/^each/.test(env.who)) return [env.who];
      if (env.trigger && /^(?:triggerPlayer|opponent)$/.test(env.eventPlayer ?? '')) return [env.eventPlayer];
      // "Destroy target permanent an opponent controls. They create ...".
      return env.targets.length === 1 && /"ctl":"opp"/.test(env.targets[0]) && env.it === 'chosen0' ? ['controllerOf0'] : null;
    }
    if (/owner$/.test(w)) return /^chosen[01]$/.test(env.it ?? '') ? [`ownerOf${env.it.slice(6)}`] : env.it === 'subject' ? ['ownerOfSubject'] : null;
    if (w === 'an opponent' || w === 'the player' || w === 'enchanted player' || w === 'the chosen player' || w === 'each of those players' || /owner$/.test(w)) return null;
    const p = h.player(w, env);
    return p && [p];
  }

  function create(s, env) {
    let m;
    // Roles and other tokens that enter attached.
    if ((m = s.match(/^(?:you )?create (an?|two) ([a-z ]+?) role tokens? (?:attached to|and attach it to) (.+)$/)) && ROLES[m[2]] && num(m[1]) === 1) {
      const before = h.snapshot(env);
      const o = h.obj(m[3], env);
      if (o) return [{ kind: 'roleToken', role: ROLES[m[2]], target: o }];
      h.restore(env, before);
      return null;
    }
    m = s.match(new RegExp(`^(?:(${WHO}) )?creates? (.+)$`));
    if (!m) return null;
    const [, w, what] = m;
    if (/token.* attached to /.test(what)) {
      const at = what.lastIndexOf(' attached to ');
      const t = counted(what.slice(0, at), env);
      if (!t || t.kind !== 'createTokens' || !t.types || (w && w !== 'you')) return null;
      const o = h.obj(what.slice(at + 13), env);
      return o ? [{ ...t, attachTo: o }] : null;
    }
    const before = h.snapshot(env);
    const who = creators(w, env);
    if (!who) { h.restore(env, before); return null; }
    let toks = list(what, env);
    let voja;
    if (!toks && (voja = what.match(/^([a-zà-ü',. -]+?), (an? .+)$/))) {
      // "create Voja, a legendary 4/2 ... token"
      toks = counted(voja[2].replace(/\b(legendary )/, '$1'), wideNow() ? { ...env, tokenName: voja[1] } : env);
      // The part of the name the card shares with the token: "Tuktuk the Returned" of Tuktuk the Explorer.
      const full = /~/.test(voja[1]) && wideNow() ? A.raw().match(/\bcreate ([A-Z][^."“]*?), an? legendary /i)?.[1] : null;
      toks = toks && toks.kind === 'createTokens' && !toks.name ? [{ ...toks, name: full ?? title(voja[1].replaceAll('~', env.cardName ?? '')) }] : null;
    }
    if (!toks) {
      // "for each ..." after a list belongs to the last one only; leave it to a reader.
      h.restore(env, before);
      return null;
    }
    if (toks.length > 1) toks = toks.map((t, i) => ({ ...t, note: true, ...(i ? { noteMore: true } : {}) }));
    if (toks.some((t) => t.attacking) && w && w !== 'you' && !(wideNow() && /controller$/.test(w) && env.on === 'attacks')) return null;
    const out = who.flatMap((p) => toks.map((t) => ({ ...clone(t), ...(p === 'you' ? {} : { forPlayer: p }) })));
    if (toks.length > 1 && !w) { env.made = { it: env.it, itKind: env.itKind, many: true, kept: true }; env.it = 'mem'; env.itKind = 'perm'; }
    return out;
  }

  const copies = makeR2Copies(h, { choosePerm: (...a) => more.choosePerm(...a), title, words2keywords, typeOf, creators, WHO, join });

  /** Planeswalkers keep quoted abilities aside in a list of their own. */
  const unmask = (s, env) => (wideNow() && /⟨\d+⟩/.test(s) && env.quotes && /\btokens?\b/.test(s) ? A.stash(s.replace(/⟨(\d+)⟩/g, (_x, i) => `"${env.quotes[i].raw ?? env.quotes[i]}"`)) : s);

  // --- clauses -------------------------------------------------------------
  function clause(text, env) {
    const s = unmask(text.trim().replace(/^then /, ''), env);
    let m;
    { const before = h.snapshot(env); const c = copies.clause(s, env); if (c) return c; h.restore(env, before); }
    if (/\bcreates? /.test(s)) { const c = create(s, env); if (c) return c; }
    if (isWide()) { const before = h.snapshot(env); const c = more.clause(s, env); if (c) return c; h.restore(env, before); }
    if ((m = s.match(/^attach (~|it) to (.+)$/)) && (m[1] === '~' || env.equipment)) {
      if (!env.permanent || env.selfGone || !(env.equipment || env.aura)) return null;
      const o = h.obj(m[2], env, { group: false });
      return o && o !== 'self' ? [{ kind: 'attach', target: o }] : null;
    }
    return null;
  }

  function effects() { return null; }

  /** A sentence about what the one before did. Returns how many sentences it took in (0: not known). */
  function follow(list, prev, out, env) { return copies.follow(list, out, env); }

  const words3 = makeR2Words(h, { typeOf, copies, title });
  const { condition, amount, each, eventOf, noun, widen, isWide } = words3;
  wideNow = isWide;
  let cards = null;
  const more = makeR2More(h, { copies, words: words3, describe, list, isWide, creators, title, WHO, card: (name) => !!cards?.(name) });
  /** "Threshold - Create four of them instead if ..." on a line of its own changes the line before it. */
  const joinInstead = (lines) => (isWide() ? lines.reduce((all, l) => {
    if (all.length && /^(?:[^.]+ instead if [^.]+|if [^.]+?, (?:instead [^.]+|[^.]+ instead))\.?$/.test(l) && !/\bwould\b/.test(l) && !/^•|—|:/.test(all.at(-1))) all[all.length - 1] = `${all.at(-1).replace(/\.?$/, '.')} ${l}`;
    else all.push(l);
    return all;
  }, []) : lines);
  /** Copying a spell again and again for nothing need never end (Chain of Smog): the computer could not stop. One that destroys something each time runs out (Chain of Acid). */
  const endless = (def) => !def.spellEffects?.some((e) => e.kind === 'destroy') && !!def.spellEffects?.some((e) => e.kind === 'may' && !e.cost && e.effects.some((x) => x.kind === 'copySpell' && x.target === 'this'));
  /** Sentences read before anything else, on the second try. */
  const first = (l, out, env) => (isWide() ? more.first(l, out, env) : 0);
  const line = (bare, def, base) => copies.line(bare, def, base) || (isWide() && more.line(bare, def, base));
  const cost = (p, c) => isWide() && more.cost(p, c);
  const words = (l) => (isWide() ? more.unlabel(l) : l);
  void singular;
  return { printed: more.printed, setCards: (f) => { cards = f; }, xIs: (b) => (isWide() ? more.xIs(b) : null), nicknames: more.nicknames, payment: more.payment, clause, effects, first, follow, condition: (s, env) => condition(s, env) ?? (isWide() ? more.condition(s, env) : null), amount, each, eventOf: (s) => eventOf(s) ?? (isWide() ? more.eventOf(s) : null), line, cost, words, noun, widen, isWide, joinInstead, finish: (def) => copies.finish(def) && !endless(def) };
}
