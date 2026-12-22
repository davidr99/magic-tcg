// Rules text for planeswalkers: loyalty abilities, emblems, tokens with quoted abilities, "until your
// next turn", and damage to players or planeswalkers. card-parser.mjs calls these before its own rules.
// Each hook returns undefined for text it does not know, null to reject it, or the converted data.

const NUMS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const n = (w) => (/^\d+$/.test(w) ? Number(w) : NUMS[w] ?? null);
const COUNT = '(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';
/** Effects that can be limited to one player's permanents. */
const SIDED = ['damage', 'destroy', 'exile', 'returnToHand', 'pump', 'tap', 'untap', 'gainControl'];

/** Quoted abilities ("...") are swapped for ⟨0⟩, ⟨1⟩... so that their full stops and commas stay out of the way. */
export function maskQuotes(raw) {
  const quotes = [];
  const text = raw.replace(/[“”]/g, '"').replace(/"([^"\n]+)"(\s+[A-Z])?/g, (_all, q, next) => {
    quotes.push(q);
    return `⟨${quotes.length - 1}⟩${next && /[.!]$/.test(q) ? '.' : ''}${next ?? ''}`;
  });
  return { text, quotes };
}

/** Planeswalkers call themselves by first name and pronoun: "Gideon", "him". Words for others of the same type stay. */
export function walkerNames(card, raw) {
  const word = card.name.split(/[ ,]/)[0];
  const first = (/^(?:The|Lord|Nicol|Mr)$/.test(word) ? card.name.split(',')[0] : word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return raw.replace(/\bnamed [A-Z][\w'’]*(?: [A-Z][\w'’]*)*/g, (x) => x.toLowerCase()).replaceAll(card.name, '~~')
    .replace(new RegExp(`\\b([Ee]ach|[Aa]nother|[Oo]ther|[Tt]arget|[Aa]n?|[Nn]on-?) ?${first}\\b(?! deals)`, 'g'), (x) => x.toLowerCase())
    .replace(new RegExp(`\\b${first}(?= planeswalkers?\\b)`, 'g'), (x) => x.toLowerCase())
    .replaceAll(card.name.split(',')[0], '~~')
    .replace(new RegExp(`\\b${first}\\b`, 'g'), '~~')
    .replace(/\b(?:himself|herself|themself)\b/g, '~~')
    .replace(/\b(on|dealt to|exile|to) (?:him|her)\b(?= this turn|[.,]| and |$)/gm, '$1 ~~')
    .replace(/\b(?:he|she)(?:'s| is)\b/gi, "it's")
    .replace(/\bhis or her\b/g, 'their')
    .replace(/\b(?:his|her) loyalty abilities\b/g, 'its loyalty abilities')
    .replace(/\b(?:he|she) (gains|gets|deals|has|becomes)\b/gi, 'it $1')
    .replaceAll('~~', card.name);
}

export function makeWalkerRules(api) {
  const { noun, clause, parseSentence, effects, obj, player, statics, trigger, activated, condition, amount, token, addTarget, query, snapshot, restore, singular, pretty, sentence, keywordList } = api;
  const COUNTERS = api.COUNTERS;

  /** Run `fn`, putting the environment back when it does not work out. */
  const attempt = (env, fn) => { const before = snapshot(env); const out = fn(); if (!out) restore(env, before); return out; };

  // An emblem is not the card that made it: "~", "another" and counters "on it" would mean the wrong object.
  const usesSelf = (o) => {
    let own = false;
    JSON.stringify(o, (_, v) => { if (v?.kind === 'named' && !v.target) own = true; return v; });
    return own || JSON.stringify(o).includes('"self"');
  };
  const usesOther = (o) => /\\"oth\\"/.test(JSON.stringify(o));

  /** ⟨0⟩ and ⟨1⟩: the abilities behind those quotes, as parts of a definition. */
  function quoted(text, env, base) {
    const ids = [...text.matchAll(/⟨(\d+)⟩/g)].map((m) => Number(m[1]));
    if (!ids.length || !env.quotes || text.replace(/⟨\d+⟩/g, '').replace(/\b(?:and|with)\b|,/g, '').trim()) return null;
    const out = {};
    const words = [];
    for (const id of ids) {
      const { raw, low } = env.quotes[id];
      words.push(raw);
      const t = trigger(low, [], base);
      if (t) { (out.triggers ??= []).push(...t); continue; }
      const st = statics(low, base);
      if (st) { (out.static ??= []).push(...st); continue; }
      const a = base.token ? activated(low, base) : null;
      if (a?.ability) { (out.activated ??= []).push(a.ability); continue; }
      if (a?.abilities) { (out.activated ??= []).push(...a.abilities); continue; }
      if (a?.mana && !out.mana) { out.mana = a.mana; continue; }
      return null;
    }
    return { parts: out, text: words.join('\n') };
  }

  function emblemOf(m, env) {
    const q = quoted(m[2], env, { cardName: 'This emblem', creature: false, emblem: true });
    // An emblem is not a permanent: nothing in it may refer to "this" except as the source of damage.
    if (!q || usesSelf(q.parts) || usesOther(q.parts)) return null;
    const who = m[1] === 'you' ? 'you' : player(m[1], env);
    return who ? [{ kind: 'emblem', text: q.text, ...(who !== 'you' ? { player: who } : {}), ...q.parts }] : null;
  }

  /** "Until your next turn, whenever ...": an emblem that goes away. */
  function lastingTrigger(line, until, env) {
    const t = trigger(line, [], { cardName: 'This effect', creature: false, emblem: true });
    if (!t || usesSelf(t) || usesOther(t) || line.includes('~')) return null;
    return [{ kind: 'emblem', text: pretty(line, { cardName: env.cardName ?? 'This' }), until, triggers: t }];
  }

  const nextTurn = (effs) => {
    if (effs?.length === 1 && effs[0].kind === 'becomeCopy' && effs[0].endOfTurn) { const { endOfTurn, ...e } = effs[0]; void endOfTurn; return [{ ...e, yourNextTurn: true }]; }
    if (!effs?.length || !effs.every((e) => (e.kind === 'pump' || e.kind === 'animate') && !e.duration)) return null;
    return effs.map((e) => ({ ...e, duration: 'yourNextTurn' }));
  };

  function clauseHook(text, env) {
    const s = text.trim().replace(/^then /, '');
    let m;
    if ((m = s.match(/^(you|target opponent|target player|each opponent) gets? an emblem with (.+)$/))) return emblemOf(m, env);
    if ((m = s.match(/^until (your next turn|end of turn), (when(?:ever)? .+|at the beginning .+)$/))) return lastingTrigger(m[2], m[1] === 'end of turn' ? 'endOfTurn' : 'yourNextTurn', env);
    if ((m = s.match(/^(when(?:ever)? [^,]+) this turn, (.+)$/)) && !env.trigger) return lastingTrigger(`${m[1]}, ${m[2]}`, 'endOfTurn', env);
    if ((m = s.match(/^that player or that planeswalker's controller (discards|sacrifices|loses|draws|mills) (.+)$/)) && env.walkerTarget) {
      env.who = env.walkerTarget;
      return clause(`that player ${m[1]} ${m[2]}`, env);
    }
    // One X for both halves: "you gain X life and draw X cards, where X is ...".
    if ((m = s.match(/^(.+ and .+), where x is (.+)$/)) && !env.hasX) {
      const inner = { ...env, hasX: true, targets: [...env.targets] };
      const effs = parseSentence(m[1], inner);
      const per = effs && effs.length > 1 && !JSON.stringify(m[2]).includes('that') && amount(m[2], { ...env, targets: inner.targets });
      if (!per || /"(?:xl|need)\\?"/.test(JSON.stringify(inner.targets)) || !effs.every((e) => JSON.stringify(e).includes('{"n":"x"}'))) return undefined;
      Object.assign(env, inner, { hasX: env.hasX });
      return JSON.parse(JSON.stringify(effs).replaceAll('{"n":"x"}', JSON.stringify(per)));
    }
    if ((m = s.match(/^until your next turn, (.+)$/)) || (m = s.match(/^(.+) until your next turn$/))) {
      // "It can't attack" and "it gets -2/-0" last; anything else is not a lasting change.
      return nextTurn(clause(`${m[1]} until end of turn`, env));
    }
    // A token with abilities of its own.
    if ((m = s.match(new RegExp(`^create ${COUNT} (.+? creature tokens?(?: named [a-z' ]+?)?)( with (?:[a-z, ]+ and )?)((?:⟨\\d+⟩(?: and )?)+)$`)))) {
      const keywords = m[3].trim() === 'with' ? '' : m[3].replace(/,? and $/, '');
      const named = m[2].match(/^(.+ creature tokens?) named ([a-z' ]+)$/);
      const sized = /^\d+\/\d+ /.test(m[2].replace(/^tapped /, ''));
      const t = token((sized ? '' : '0/0 ') + (named ? named[1] : m[2]) + keywords);
      const q = t && quoted(m[4], env, { cardName: 'This token', creature: true, token: true, equipment: false });
      if (q && named) t.name = named[2].replace(/(^| )[a-z]/g, (x) => x.toUpperCase());
      // Without a printed size, one of its abilities must set it.
      if (q && !sized && !(q.parts.static ?? []).some((x) => x.to === 'self' && x.per && x.power === 1 && x.toughness === 1)) return null;
      return q ? [{ ...t, count: n(m[1]), abilities: q.parts, text: q.text }] : null;
    }
    // Limited to one player's side: "each creature target player controls".
    if ((m = s.match(/^(.*\b(?:each|all) [^,]*?) (target (?:player|opponent)|that player or that planeswalker's controller|that player) controls\b(.*)$/)) && !/ and each /.test(s) && !/\btarget\b/.test(m[1] + m[3]) && !/^(?:draw|create|you gain|for each)/.test(s) && !/ for each /.test(s)) {
      const who = sideOf(m[2], env);
      if (!who) return undefined;
      const effs = clause(m[1] + m[3], env);
      if (!effs || !effs.every((e) => SIDED.includes(e.kind) && String(e.target).startsWith('q:') && !e.per)) return null;
      return effs.map((e) => ({ ...e, side: who }));
    }
    if ((m = s.match(/^(~|it) deals (x|\d+) damage to (target .+? or planeswalker) and (?:each creature|(\d+|x) damage to each creature) (?:that player or that planeswalker's controller|they) controls?$/))) {
      const first = clause(`${m[1]} deals ${m[2]} damage to ${m[3]}`, env);
      if (!first || first.length !== 1 || (m[4] && m[4] !== m[2] && !/^\d+$/.test(m[4]))) return null;
      const all = { ...first[0], target: query({ t: ['creature'] }), side: `controllerOf${first[0].target.slice(6)}` };
      if (m[4] && m[4] !== m[2]) { all.amount = Number(m[4]); delete all.per; }
      return [first[0], all];
    }
    if ((m = s.match(/^(~|it) deals (x|\d+) damage to target (player|opponent) and each (creature|creature and planeswalker|creature and each planeswalker) (?:that player controls|they control)$/))) {
      const first = clause(`${m[1]} deals ${m[2]} damage to target ${m[3]}`, env);
      return first?.length === 1 ? [first[0], { ...first[0], target: query({ t: m[4] === 'creature' ? ['creature'] : ['creature', 'planeswalker'] }), side: first[0].target }] : null;
    }
    // Taking control, for good (a loyalty ability has no "for as long as") or for a turn.
    if ((m = s.match(/^gain control of (.+?)( until end of turn)?$/)) && (env.manual || !env.permanent || env.trigger || m[2])) {
      const o = obj(m[1], env);
      return o && o !== 'self' && o !== 'attachedTo' ? [{ kind: 'gainControl', target: o, ...(m[2] ? { untilEndOfTurn: true } : {}) }] : undefined;
    }
    if ((m = s.match(/^(.+?) doesn't untap during its controller's next untap step$/)) && /^(?:up to one )?target /.test(m[1])) {
      const o = obj(m[1], env);
      return o ? [{ kind: 'tap', target: o, stun: true, keep: true }] : null;
    }
    if ((m = s.match(/^prevent all damage that would be dealt to and dealt by (.+?) this turn$/)) || (m = s.match(/^prevent all damage that would be dealt to and dealt by (.+?) until end of turn$/))) {
      const o = obj(m[1], env);
      return o ? [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords: ['unharmed', 'harmless'] }] : null;
    }
    if ((m = s.match(/^prevent all damage (target .+?) would deal (?:this turn|until end of turn)$/))) {
      const o = obj(m[1], env);
      return o ? [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords: ['harmless'] }] : null;
    }
    if ((m = s.match(/^(that player|target player|target opponent) loses the game$/))) { const p = player(m[1], env); return p ? [{ kind: 'loseGame', player: p }] : null; }
    if ((m = s.match(/^(target player|target opponent|your)(?:'s)? life total becomes (\d+)$/))) { const p = m[1] === 'your' ? 'you' : player(m[1], env); return p ? [{ kind: 'setLife', player: p, amount: Number(m[2]) }] : null; }
    // "Artifacts you control become artifact creatures with base power and toughness 5/5".
    if ((m = s.match(/^(.+?) becomes? (?:an )?artifact creatures? with base power and toughness (\d+)\/(\d+)( until end of turn)?$/)) && /artifact/.test(m[1])) {
      const o = obj(m[1], env);
      return o ? [{ kind: 'animate', target: o, power: Number(m[2]), toughness: Number(m[3]), artifact: true, ...(m[4] ? {} : { duration: 'permanent' }) }] : null;
    }
    // "Those creatures gain ...": the group just mentioned.
    if (env.groupText && !env.many && (m = s.match(/^(untap )?(?:them|they|those creatures|those permanents)\b(.*)$/))) return clause(`${m[1] ?? ''}${env.groupText}${m[2]}`, env);
    // The amount may come last: "deals damage to target player or planeswalker equal to the number of ...".
    if ((m = s.match(/^(~|it) deals damage to (.+?) equal to (.+)$/)) && !/\b(?:its|that|their)\b/.test(m[3])) return clause(`${m[1]} deals damage equal to ${m[3]} to ${m[2]}`, env) ?? undefined;
    if ((m = s.match(/^(?:~|it) deals that much damage to (.+)$/)) && env.eventAmount && (/^~/.test(s) || env.it === 'self')) {
      const effs = clause(`~ deals 1 damage to ${m[1]}`, env);
      return effs?.length === 1 && !effs[0].per ? [{ ...effs[0], per: { n: 'event' } }] : null;
    }
    if ((m = s.match(/^(you may )?have (~|it) deal (.+)$/))) {
      const effs = clause(`${m[2]} deals ${m[3]}`, env);
      return effs && (m[1] ? [{ kind: 'may', prompt: sentence(s.replace(/^you may /, ''), env), effects: effs }] : effs);
    }
    // Damage to what a creature is attacking.
    if ((m = s.match(/^(?:~|it) deals (\d+) damage to the player or planeswalker (it's|that creature is) attacking$/))) {
      if (m[2] === "it's" ? env.it !== 'self' && env.it !== 'subject' : env.it !== 'subject') return null;
      return [{ kind: 'damage', target: env.it === 'subject' ? 'subjectAttacked' : 'attacked', amount: Number(m[1]) }];
    }
    // Loyalty (and other) counters on something else.
    if ((m = s.match(new RegExp(`^(put|remove) ${COUNT} (${COUNTERS}) counters? (?:on|from) (.+)$`))) && !/^(?:~|it)$/.test(m[4])) {
      const to = obj(m[4], env);
      return to ? [{ kind: 'named', name: m[3], count: n(m[2]) * (m[1] === 'put' ? 1 : -1), target: to }] : undefined;
    }
    if (/^prevent all damage that would be dealt to ~ this turn$/.test(s)) return env.permanent ? [{ kind: 'pump', target: 'self', power: 0, toughness: 0, keywords: ['unharmed'] }] : null;
    // "becomes a 4/4 Human Soldier creature until end of turn": the parser wants the duration last.
    if ((m = s.match(/^(~|target .+?|up to one target .+?|it) becomes an? (\d+)\/(\d+) (.*?)creature(?: with (.+?))?(?: that's still a (?:planeswalker|land)| in addition to its other types)*( until end of turn)?$/)) && (/ that's still| in addition/.test(s) || !m[6])) {
      if (/still|addition|until end of turn/.test(m[4] + (m[5] ?? ''))) return null;
      const lasting = !m[6];
      // Losing its other types for good is for the other rules.
      if (lasting && !/ in addition| still a land/.test(s)) return undefined;
      const effs = clause(`${m[1]} becomes a ${m[2]}/${m[3]} ${m[4]}creature${m[5] ? ` with ${m[5]}` : ''} until end of turn`, env);
      if (!effs || effs.length !== 1 || effs[0].kind !== 'animate') return null;
      return lasting ? [{ ...effs[0], duration: 'permanent' }] : effs;
    }
    if ((m = s.match(/^double the number of loyalty counters on ~$/))) return [{ kind: 'named', name: 'loyalty', count: 1, per: { n: 'named', name: 'loyalty' } }];
    if ((m = s.match(new RegExp(`^take ${COUNT} extra turns after this one$`)))) return Array.from({ length: n(m[1]) }, () => ({ kind: 'extraTurn' }));
    if (/^you gain (?:\d+|x) life, /.test(s)) return undefined;
    return undefined;
  }

  function sideOf(text, env) {
    if (text === "that player or that planeswalker's controller") return env.walkerTarget;
    return player(text, env);
  }

  /** Remember a group so that "those creatures" can mean it, when doing the first thing leaves its members the same. */
  function remember(text, effs, env) {
    delete env.groupText;
    // After "create a ... token", "it" is the token.
    const last = effs.at(-1);
    if (['createTokens', 'namedToken'].includes(last?.kind) && (!last.forPlayer || last.forPlayer === 'you') && !last.attachSource) {
      env.made = { it: env.it, itKind: env.itKind, many: last.count !== 1 || !!last.per };
      env.it = 'mem';
      env.itKind = 'perm';
    }
    const e = effs.length === 1 ? effs[0] : null;
    if (!e || e.side || !['addCounters', 'untap', 'gainControl', 'pump'].includes(e.kind) || !String(e.target).startsWith('q:')) return effs;
    const m = text.match(/\b(?:each|all) (?:other )?[a-z]+(?: [a-z]+)??(?: you control| your opponents control)?(?= until|$| gets? | gains? )/);
    if (!m || /\b(?:tapped|untapped|with|target)\b/.test(m[0]) || (e.kind === 'gainControl' && / control/.test(m[0]))) return effs;
    env.groupText = m[0];
    return effs;
  }

  /** Wordings that mean the same in a two-player game, or that the main rules know in another form. */
  function normalize(text) {
    return text
      .replace(/\bfor each (?:opponent|other player), (return|exile|destroy|tap) up to one target ([^,.]+?) that player controls\b/g, '$1 up to one target $2 an opponent controls')
      .replace(/( card from among them and put )that card( into your hand)/g, '$1it$2')
      .replace(/( becomes an? \d+\/\d+ (?:(?!until)[^.])*creature(?:(?!until)[^.])*)\. it's still a land\b/g, '$1 in addition to its other types')
      .replace(/ and (a|one|two|three|four|five) loyalty counters? on each /g, ' and put $1 loyalty counters on each ')
      .replace(/\b(on|to) each of (up to )?(two|three) (other )?target /g, '$1 $2$3 $4target ')
      .replace(/ creature token\. it has (⟨\d+⟩)/g, ' creature token with $1')
      .replace(/\ball other permanents except for lands and tokens\b/g, 'all other nonland nontoken permanents')
      .replace(/\byou take an extra turn\b/g, 'take an extra turn')
      .replace(/\bsearch your library for any number of /g, 'search your library for up to 99 ');
  }

  /** Events about planeswalkers. */
  function event(text) {
    let m;
    if (text === 'you activate a loyalty ability') return [{ on: 'loyaltyAbility', who: query({ t: ['planeswalker'], ctl: 'you' }), it: 'subject' }];
    if ((m = text.match(/^you activate (?:a loyalty|an) ability of (an? [a-z]+ planeswalker)$/))) { const q = noun(m[1].replace(/^an? /, '')); return q ? [{ on: 'loyaltyAbility', who: query({ ...q, ctl: 'you' }), it: 'subject' }] : null; }
    return null;
  }

  /** Looking at cards from the top of the library, in ways the main rules lack. Returns the effect and the text after it. */
  function look(text) {
    let m;
    if ((m = text.match(/^(?:look at|reveal) the top card of your library\. if it's an? ([^.]+? card), (?:you may )?(?:reveal it and )?put it into your hand(?:\. (.+))?$/)) && /you may|^reveal/.test(text)) {
      const q = noun(m[1], { zone: 'card' });
      return q ? { effect: { kind: 'dig', count: 1, take: 1, q: query(q), ...(/you may/.test(text) ? { optional: true } : {}), rest: 'top', reveal: /^reveal/.test(text) ? 'all' : 'taken' }, rest: m[2] } : null;
    }
    if ((m = text.match(new RegExp(`^reveal the top ${COUNT} cards of your library\\. put all ([^.]+? cards) (?:revealed this way|from among them) into your hand and the rest (on the bottom of your library(?: in (?:any|a random) order)?|into your graveyard)(?:\\. (.+))?$`)))) {
      const q = noun(m[2], { zone: 'card' });
      return q ? { effect: { kind: 'dig', count: n(m[1]), take: n(m[1]), q: query(q), rest: m[3].startsWith('into') ? 'graveyard' : 'bottom', reveal: 'all' }, rest: m[4] } : null;
    }
    if ((m = text.match(new RegExp(`^(?:look at|reveal) the top ${COUNT} cards of your library\\. you may reveal up to ${COUNT} ([^.]+? cards) from among them and put them into your hand\\. put the rest (on the bottom of your library(?: in (?:any|a random) order)?|into your graveyard)(?:\\. (.+))?$`)))) {
      const q = noun(m[3], { zone: 'card' });
      return q ? { effect: { kind: 'dig', count: n(m[1]), take: n(m[2]), q: query(q), optional: true, rest: m[4].startsWith('into') ? 'graveyard' : 'bottom', reveal: /^reveal/.test(text) ? 'all' : 'taken' }, rest: m[5] } : null;
    }
    return undefined;
  }

  /** Sentences about the tokens just created. */
  function follow(line, prev) {
    if (prev?.kind !== 'createTokens') return false;
    const one = prev.count === 1 && !prev.per;
    let m;
    if ((m = line.match(/^(it|that token|they|those tokens) gains? haste until end of turn$/)) && one === /^(?:it|that token)$/.test(m[1])) { prev.hasteNow = true; return true; }
    if ((m = line.match(/^(exile|sacrifice) (it|that token|them|those tokens) at the beginning of the next end step$/)) && one === /^(?:it|that token)$/.test(m[2])) { prev.atEnd = m[1]; return true; }
    return false;
  }

  /** What damage can be dealt to, beyond the usual: returns undefined when it is an ordinary phrase. */
  function damageTarget(t, env) {
    let m;
    if (t === 'any other target') {
      if (env.targets.length) return addTarget(env, query({ t: ['creature', 'planeswalker'], pl: 'any', diff: true }));
      return env.permanent ? addTarget(env, query({ t: ['creature', 'planeswalker'], pl: 'any', oth: true })) : null;
    }
    if ((m = t.match(/^(up to one )?target (player|opponent) or planeswalker$/)) && !m[1]) {
      if (env.upTo) return null;
      const to = addTarget(env, query({ t: ['planeswalker'], pl: m[2] === 'opponent' ? 'opp' : 'any' }));
      if (!to) return null;
      env.who = undefined;
      env.walkerTarget = to === 'chosen2' ? undefined : `controllerOf${to.slice(6)}`;
      return to;
    }
    if (/^each opponent and each (?:creature|planeswalker)/.test(t)) return null;
    return undefined;
  }

  /** Several things at once: "each opponent and each creature and planeswalker they control". */
  function damageGroups(text) {
    const them = "(?:they control|your opponents control|you don't control)";
    if (new RegExp(`^each opponent and each creature and planeswalker ${them}$`).test(text)) return ['eachOpponent', query({ t: ['creature', 'planeswalker'], ctl: 'opp' })];
    if (new RegExp(`^each opponent and each planeswalker ${them}$`).test(text)) return ['eachOpponent', query({ t: ['planeswalker'], ctl: 'opp' })];
    if (new RegExp(`^each opponent and each creature ${them}$`).test(text)) return ['eachOpponent', query({ t: ['creature'], ctl: 'opp' })];
    const m = text.match(/^(each creature without flying) and (each planeswalker)$/);
    if (m) return [query({ t: ['creature'], nk: 'flying' }), query({ t: ['planeswalker'], nt: ['creature'] })];
    return undefined;
  }

  /** "+1: Draw a card." */
  function loyalty(line, base) {
    const m = line.match(/^\[?([+-]?\d+|-x)\]?: (.+)$/);
    if (!m) return undefined;
    const body = m[2].replace(/\.$/, '');
    const choice = body.match(/\badd one mana of any color\b|\badd (\{[wubrgc]\}) or (\{[wubrgc]\})(?=\.|$)/);
    if (choice) {
      // One ability per colour; only one loyalty ability can be used each turn anyway.
      const colors = choice[1] ? [choice[1], choice[2]] : ['{w}', '{u}', '{b}', '{r}', '{g}'];
      const out = colors.map((c) => loyalty(line.replace(choice[0], `add ${c}`), base));
      return out.every(Boolean) ? out.flat() : null;
    }
    const env = { targets: [], permanent: true, manual: true, cardName: base.cardName, hasX: m[1] === '-x', it: 'self', itKind: 'perm', quotes: base.quotes };
    const effs = effects(body, env);
    if (!effs || env.upTo) return null;
    if (env.hasX && !JSON.stringify(effs).includes('{"n":"x"}') && !/"(?:xl|need)\\?"/.test(JSON.stringify(env.targets))) return null;
    let name = pretty(body, base);
    for (let i = 0; i < (base.quotes?.length ?? 0); i++) name = name.replace(`⟨${i}⟩`, `"${base.quotes[i].raw}"`);
    return [{ name, cost: { loyalty: m[1] === '-x' ? 'X' : Number(m[1]) }, ...(env.targets.length ? { targets: env.targets } : {}), effects: effs, sorcery: true }];
  }

  /** "You may activate loyalty abilities of ~ ... any time you could cast an instant." */
  function instantLoyalty(line) {
    if (/^you may activate loyalty abilities of ~ on any player's turn any time you could cast an instant\.?$/.test(line)) return {};
    const m = line.match(/^as long as (.+?), you may activate its loyalty abilities any time you could cast an instant\.?$/);
    if (!m) return null;
    return /^(?:~|it) entered this turn$/.test(m[1]) ? { if: { k: 'entered' } } : null;
  }

  void parseSentence; void condition; void amount; void singular; void sentence; void keywordList;
  return { clause: clauseHook, remember, normalize, look, event, follow, damageTarget, damageGroups, loyalty, instantLoyalty };
}
