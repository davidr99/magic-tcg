// Rules text about copies: token copies of any object with any exceptions, permanents that enter as or become a copy,
// copies of spells, abilities and cards. parser-r2-tokens.mjs asks these functions; each returns null for unknown text.

const CARD_TYPES = ['artifact', 'enchantment', 'creature', 'land', 'planeswalker'];
const QUOTE = /«(\d+)»/g;
const RETARGET = '(?:you )?(?:may )?choose (?:a )?new targets? for (?:the|that|those|their) cop(?:y|ies)';

export function makeR2Copies(h, lib) {
  const { num, query, COLORS, singular, A } = h;
  const N = h.N.replace(/^\((?!\?)/, '(?:');
  const { title, words2keywords, typeOf, creators, WHO } = lib;
  const X = { n: 'x' };

  // --- exceptions ----------------------------------------------------------
  /** "it's 1/1, isn't legendary and has «0»" -> CopyExcept, or null. */
  function exceptOf(text, env) {
    const s = text.trim()
      .replace(/^(?:the copy|the copies|that copy|the tokens?|that token)\b/, 'it')
      .replace(/\b(?:he|she|they|the tokens?|that token|the copy|the copies|those tokens|those creatures)(?='s\b|'re\b| (?:is|are|has|have|gains?|isn't|aren't|enters?|loses?)\b)/g, 'it')
      .replace(/\b(?:his|her|their) (name|power|toughness)\b/g, 'its $1')
      .replace(/\bit(?:'s|'re| are)\b/g, 'it is').replace(/\bisn't\b|\baren't\b/g, 'is not').replace(/\bit (?:have|gains?)\b/g, 'it has').replace(/\bit enter\b/g, 'it enters').replace(/\bit lose\b/g, 'it loses').replace(/\bin addition to their other\b/g, 'in addition to its other');
    const out = {};
    const parts = s.split(/(?:, and |,? and |, )(?=(?:it (?:is|has|enters|loses)|its (?:name|power|toughness)|is (?:not |an? |\d)|has|enters|loses|gains)(?:\b| ))/);
    let types;
    let extra = false;
    if (/^it has (?:~'s|its) other abilities$/.test(s)) return { abilities: 'OTHERS' };
    if (env.it && /^its power is half that creature's power and its toughness is half that creature's toughness$/.test(s)) {
      const [p, t] = ['power', 'toughness'].map((x) => h.amount(`that creature's ${x}`, env));
      return p && t ? { sizes: { power: { n: 'half', a: p, up: true }, toughness: { n: 'half', a: t, up: true } } } : null;
    }
    const others = s.match(/^(.+) and it has its other abilities$/);
    if (others) { const e = exceptOf(others[1], env); return e && !e.abilities ? { ...e, abilities: 'OTHERS' } : null; }
    for (const p0 of parts) {
      const p = p0.trim().replace(/^it /, '').replace(/^gains /, 'has ');
      let m;
      if (/^is not legendary(?: if (?:the|that) spell is legendary)?$/.test(p)) { out.nonlegendary = true; continue; }
      if (/^loses all other card types$/.test(p)) { if (!types) return null; out.onlyTypes = types; delete out.addTypes; extra = true; continue; }
      if ((m = p.match(/^its name is (.+)$/))) { out.name = m[1] === '~' ? env.cardName : title(m[1].replaceAll('~', env.cardName ?? '')); if (!out.name) return null; continue; }
      if ((m = p.match(new RegExp(`^enters with (${N}) (?:additional )?([a-z-]+|\\+1/\\+1) counters? on it(?: if (?:it is an? ([a-z]+)|(you control (?:that|the copied) (?:creature|permanent)))?)?$`)))) {
        if (m[3] && !CARD_TYPES.includes(m[3])) return null;
        const c = { name: m[2] === '+1/+1' ? '+1' : m[2], count: num(m[1]), ...(m[3] ? { t: [m[3]] } : {}), ...(m[4] ? { mine: true } : {}) };
        if (!/^(?:\+1|loyalty|shield|flying|stun|vigilance|trample|finality)$/.test(c.name)) return null;
        (out.enterCounters ??= []).push(c);
        continue;
      }
      if ((m = p.match(/^has (.+)$/))) { if (!abilities(m[1], out)) return null; continue; }
      if ((m = p.match(/^is (?:an? )?(.+)$/))) { const t = kinds(m[1], out); if (!t) return null; if (t !== true) types = t; continue; }
      return null;
    }
    // "It's an artifact" without "in addition" must say what happens to the other types.
    if (types && !extra) { if (types.includes('creature')) out.onlyTypes = types; else return null; delete out.addTypes; }
    return Object.keys(out).length ? out : null;
  }
  /** What a copy "has": keywords, quoted abilities, "this ability". */
  function abilities(text, out) {
    const ids = [];
    let own = false;
    const rest = text.replace(/,? ?(?:and )?«(\d+)»/g, (_x, i) => { ids.push(Number(i)); return ''; })
      .replace(/(?:^|,? and |, )(?:this ability|this)$/, () => { own = true; return ''; }).trim();
    if (own) out.keep = 'KEEP';
    const holder = { subtypes: [] };
    if (rest) { const k = words2keywords(rest, holder); if (!k) return false; if (k.length) out.keywords = [...(out.keywords ?? []), ...k]; }
    if (ids.length) {
      const a = A.tokenAbilities(ids, [], { types: ['creature'] });
      if (!a) return false;
      holder.abilities = holder.abilities ? lib.join(holder.abilities, a) : a;
    }
    if (holder.abilities) out.abilities = out.abilities ? lib.join(out.abilities, holder.abilities) : holder.abilities;
    return true;
  }
  /** What a copy "is": size, colours, supertypes, types. Returns the card types when they replace the others, true otherwise. */
  function kinds(text, out) {
    let s = text;
    const more = s.match(/^(.*?),? in addition to its other ((?:creature |card )?types|colors and types|types and colors|colors)$/);
    if (more) s = more[1];
    let m;
    if ((m = s.match(/^(.*?) with ((?:[a-z ,]|«\d+»)+),?$/))) { if (!abilities(m[2].replace(/,$/, ''), out)) return null; s = m[1]; }
    if ((m = s.match(/^(\d+)\/(\d+)(?: |$)/))) { out.power = Number(m[1]); out.toughness = Number(m[2]); s = s.slice(m[0].length); }
    if (!s) return more ? null : true;
    const colors = [], subs = [], cards = [];
    for (const w of s.replace(/,? and |, /g, ' ').split(' ').filter(Boolean)) {
      const one = w.replace(/s$/, '');
      if (COLORS[w]) colors.push(COLORS[w]);
      else if (w === 'colorless') { if (more) return null; out.colors = []; } else if (w === 'legendary' || w === 'snow') (out.addSupers ??= []).push(w);
      else if (CARD_TYPES.includes(w) || CARD_TYPES.includes(one)) cards.push(CARD_TYPES.includes(w) ? w : one);
      else if (typeOf(w) ?? singular.get(w)) subs.push(typeOf(w) ?? singular.get(w));
      else return null;
    }
    if (more) {
      if (colors.length) { if (/colors/.test(more[2])) out.addColors = colors; else out.colors = colors; }
      if (subs.length) out.addSubtypes = subs;
      if (cards.length) out.addTypes = cards;
      return true;
    }
    if (colors.length) out.colors = colors;
    const land = subs.length && !cards.length && !out.power && !colors.length;
    if (land) return null;
    if (subs.length) { if (cards.length && !cards.includes('creature')) out.addSubtypes = subs; else out.onlySubtypes = subs; }
    if (cards.length) { out.addTypes = cards; return cards; }
    return true;
  }

  // --- what is copied ------------------------------------------------------
  /** The object a copy is made of. */
  function sourceOf(text, env) {
    const w = text.trim();
    let m;
    if (/^(?:~|this (?:creature|permanent|artifact|enchantment|land|token))$/.test(w)) return env.permanent || env.fromGraveyard ? 'self' : null;
    if (w === 'it' && (env.on === 'castSelf' || (env.on === 'cast' && env.trigger && !env.permanent && env.it !== 'subject'))) return 'self';
    if (env.chosenPerm && env.it === 'mem' && /^(?:it|that (?:creature|permanent|token|artifact|land|enchantment))$/.test(w)) return 'mem';
    if (env.aimsOne && /^that (?:creature|permanent|artifact|artifact or creature|creature or planeswalker|land)$/.test(w)) return 'aimed';
    if (/^the sacrificed [a-z]+$/.test(w)) return env.paidOne === 'sac' ? 'paid' : null;
    if (/^(?:the exiled|the discarded|the milled|the revealed|that|the chosen) (?:[a-z]+ )?card$/.test(w)) {
      if (env.itKind === 'card' && env.it) return env.it;
      if (/^the exiled/.test(w) && env.paidCard) return 'paid';
      if (/^the exiled/.test(w) && env.permanent && !env.targets.length) return 'linked';
      return null;
    }
    if (/^(?:it|that (?:creature|permanent|artifact|enchantment|land|token|planeswalker|equipment|aura|vehicle|artifact or creature|creature or planeswalker))$/.test(w) || (/^that [a-z]+$/.test(w) && singular.has(w.slice(5)))) {
      if (w === 'it' && env.itKind === 'card' && env.it) return env.it;
      const known = env.itKind === 'card' ? null : h.obj(w === 'it' ? 'it' : 'that creature', env, { group: false });
      if (known === 'mem' && w !== 'it' && w !== 'that token') return null;
      return known ?? (env.itKind === 'card' && env.it && w !== 'that token' ? env.it : env.subjectGone && env.it === 'subject' ? 'subject' : w === 'it' && env.selfGone && env.it === 'self' ? 'self' : null);
    }
    if ((m = w.match(/^(up to one )?target (.+? card) (?:in|from) (your|a|an opponent's) graveyard$/))) {
      if (m[1] && env.trigger) return null;
      const q = h.noun(m[2], { zone: 'gy' });
      if (!q) return null;
      const t = h.addTarget(env, query({ ...q, ...(m[1] ? { opt: true } : {}), ...(m[3] === 'your' ? { ctl: 'you' } : m[3] === 'a' ? {} : { ctl: 'opp' }) }));
      if (t) env.itKind = 'card';
      return t;
    }
    if (/^(?:another |up to one (?:other )?|a second )?target /.test(w) || /^(?:enchanted|equipped) /.test(w)) return h.obj(w.replace(/^a second target/, 'another target'), env, { group: false });
    return null;
  }

  // --- token copies --------------------------------------------------------
  const COUNT = `(${N}|x|that many|a number of|an? number of)`;
  function createCopies(s, env) {
    const m = s.match(new RegExp(`^(?:(${WHO}) )?creates? ${COUNT} (tapped and attacking |tapped )?(?:additional )?tokens? that(?:'s| is| are|'re) (?:a copy|copies) of (.+)$`));
    if (!m) return null;
    const [, w, n, tap, tail] = m;
    let s2 = tail, attacking = tap === 'tapped and attacking ', tapped = !!tap, ex, per, on;
    let k;
    if ((k = s2.match(/^(.+?) equal to (.+)$/)) && /number/.test(n)) { per = h.amount(k[2], env); if (!per) return null; s2 = k[1]; } else if (/number/.test(n)) return null;
    if ((k = s2.match(/^(.+?),? (?:and )?(?:that's |that are |the tokens? enters? )?(tapped and attacking|attacking)$/)) && !/ except .* is /.test(k[1])) { if (k[2] === 'attacking' && !tapped) return null; tapped = attacking = true; s2 = k[1]; }
    if ((k = s2.match(/^(.+?),? except (?:that )?(.+)$/))) {
      const each = k[2].match(/^(.+?) for each (.+)$/);
      if (each && !/«/.test(each[2])) return null;
      ex = exceptOf(k[2], env);
      if (!ex) return null;
      s2 = k[1];
    }
    if ((k = s2.match(/^(.+?) attached to (.+)$/)) && !/target/.test(k[2])) { on = k[2]; s2 = k[1]; if (on) return null; }
    if ((k = s2.match(/^(.+?) for each (.+)$/)) && !per) { per = h.each(k[2], env); if (!per) return null; s2 = k[1]; }
    if (n === 'x') { if (!env.hasX) return null; per = X; } else if (n === 'that many') { if (!env.eventAmount) return null; per = { n: 'event' }; }
    const was = { it: env.it, itKind: env.itKind };
    const of = sourceOf(s2, env);
    if (!of) return null;
    const src = { it: env.it, itKind: env.itKind };
    const besides = w === 'each player other than its controller' && /^(?:chosen0|subject)$/.test(of);
    const who = besides ? ['you'] : creators(w, env);
    if (!who || (attacking && w && w !== 'you')) return null;
    const count = num(n) ?? 1;
    const out = who.map((p, i) => ({ kind: 'copyToken', of, count, ...(tapped ? { tapped: true } : {}), ...(attacking ? { attacking: true } : {}), ...(ex ? { except: ex } : {}), ...(per ? { per } : {}), ...(p === 'you' ? {} : { forPlayer: p }), ...(i ? { noteMore: true } : {}) }));
    if (besides) {
      const [e] = out;
      return [{ kind: 'cond', if: { k: 'objs', of, q: query({ ctl: 'you' }) }, effects: [{ ...e, forPlayer: 'opponent' }], otherwise: [e] }];
    }
    if (!w || w === 'you') { env.made = { ...(src.it ? src : was), many: count > 1 || !!per }; env.it = 'mem'; env.itKind = 'perm'; }
    return out;
  }

  /** The effect that made the tokens a follow-up sentence is about, inside whatever wraps it. */
  function maker(out) {
    let e = out.at(-1);
    for (let i = 0; e && i < 5; i++) {
      if (['copyToken', 'createTokens', 'namedToken'].includes(e.kind)) return e;
      if (['perObject', 'may', 'cond', 'reflex'].includes(e.kind) && !e.otherwise?.length) e = e.effects.at(-1);
      else if (e.kind === 'unless' && e.then && !e.effects.length) e = e.then.at(-1);
      else return null;
    }
    return null;
  }
  const THEM = '(?:it|they|them|(?:the|that|those|each of those|each of the) tokens?|the copy|the copies)';
  /** Sentences that go on about tokens just made. */
  function aboutTokens(line, out, env) {
    const e = maker(out);
    if (!e) return false;
    let m;
    if (line === 'round up each time') return !!e.except?.sizes;
    if (e.kind === 'copyToken' && (m = line.match(new RegExp(`^${THEM} (?:gains?|has|have) ((?:[a-z ]+ and )?«\\d+»)$`))) && !e.except?.abilities) {
      const x = exceptOf(`it has ${m[1]}`, env);
      if (!x) return false;
      e.except = { ...e.except, ...x, ...(x.keywords ? { keywords: [...(e.except?.keywords ?? []), ...x.keywords] } : {}) };
      return true;
    }
    if (new RegExp(`^${THEM} gains? haste$`).test(line)) { if (e.kind === 'copyToken') { e.haste = true; return true; } if (e.kind === 'createTokens') { e.keywords = [...new Set([...(e.keywords ?? []), 'haste'])]; return true; } return false; }
    if (new RegExp(`^${THEM} enters? tapped and attacking$`).test(line)) { if (e.kind === 'namedToken' || e.forPlayer) return false; e.tapped = e.attacking = true; return true; }
    if (new RegExp(`^${THEM} enters? tapped$`).test(line)) { e.tapped = true; return true; }
    if (e.kind === 'copyToken' && (m = line.match(new RegExp(`^${THEM} (?:is|are|isn't|aren't) (.+)$`))) && /^(?:isn't|aren't) legendary$/.test(line.replace(new RegExp(`^${THEM} `), ''))) { e.except = { ...e.except, nonlegendary: true }; return true; }
    // Later in the turn (or at end of combat): the tokens are remembered by the delayed ability.
    const last = out.at(-1);
    const where = last === e ? out : last.kind === 'perObject' ? out : (last.kind === 'unless' ? last.then : last.effects);
    const when = { 'the beginning of the next end step': undefined, 'end of combat': 'endCombat', 'the beginning of your next end step': 'yourEnd', 'the beginning of your next upkeep': 'yourUpkeep' };
    if (!e.forPlayer && ((m = line.match(new RegExp(`^(exile|sacrifice) ${THEM} at (${Object.keys(when).join('|')})$`))) || ((m = line.match(new RegExp(`^at (${Object.keys(when).join('|')}), (exile|sacrifice) ${THEM}$`))) && (m = [m[0], m[2], m[1]])))) {
      if (last !== e && last.kind !== 'perObject' && !(where.at(-1) === e || where.at(-1)?.kind === 'perObject')) return false;
      if (e.kind !== 'copyToken') e.note = true;
      where.push({ kind: 'delay', effects: [{ kind: m[1], target: 'mem' }], ...(when[m[2]] ? { at: when[m[2]] } : {}) });
      return true;
    }
    if ((m = line.match(new RegExp(`^${THEM} gains? (.+?) until (end of turn|your next turn)$`))) && !e.forPlayer) {
      const keywords = h.keywordList(m[1]);
      if (!keywords || !(where === out || where.at(-1) === e)) return false;
      if (e.kind !== 'copyToken') e.note = true;
      where.push({ kind: 'pump', target: 'mem', power: 0, toughness: 0, keywords, ...(m[2] === 'your next turn' ? { duration: 'yourNextTurn' } : {}) });
      return true;
    }
    void env;
    return false;
  }

  // --- becoming a copy -----------------------------------------------------
  function becomes(s0, env) {
    let s = s0, m, until;
    if ((m = s.match(/^until (end of turn|your next turn), (.+)$/))) { until = m[1]; s = m[2]; }
    if ((m = s.match(/^you may have (.+?) become (a copy of .+)$/))) {
      const e = becomes(`${until ? `until ${until}, ` : ''}${m[1]} becomes ${m[2]}`, env);
      return e && [{ kind: 'may', prompt: h.sentence(s0.replace(/^you may /, ''), env), effects: e }];
    }
    m = s.match(/^(.+?) becomes? (?:a copy|copies) of (.+)$/);
    if (!m) return null;
    let [, a, b] = m, k, ex;
    if ((k = b.match(/^(.+?),? except (?:that )?(.+)$/))) {
      let x = k[2];
      const d = x.match(/^(.+?),? until (end of turn|your next turn)$/);
      if (d) { if (until) return null; [, x, until] = d; }
      ex = exceptOf(x, env);
      if (!ex) return null;
      b = k[1];
    }
    if ((k = b.match(/^(.+?) until (end of turn|your next turn)$/))) { if (until) return null; [, b, until] = k; }
    const before = { it: env.it, itKind: env.itKind };
    // "... a copy of another creature you control": chosen as this resolves.
    if (/^(?:another|an?) (?!target )/.test(b) && !/\bcard\b/.test(b)) {
      const steps = lib.choosePerm(b, env);
      if (!steps) return null;
      const e = becomes(`${a} becomes a copy of that creature`, Object.assign(env, { it: a === 'it' || a === '~' ? 'self' : env.it, itKind: 'perm', chosenOf: true }));
      delete env.chosenOf;
      if (e?.length !== 1) return null;
      return [...steps, { ...e[0], of: 'mem', ...(until === 'end of turn' ? { endOfTurn: true } : until ? { yourNextTurn: true } : {}), ...(ex ? { except: ex } : {}) }];
    }
    if (env.chosenOf) return [{ kind: 'becomeCopy', target: /^(?:~|it|this (?:creature|artifact|enchantment|land|permanent))$/.test(a) ? 'self' : h.obj(a, env), of: 'mem' }].filter((e) => e.target && e.target !== 'mem');
    const own = /^(?:~|this (?:creature|artifact|enchantment|land|permanent))$/.test(a) || (a === 'it' && env.it === 'self');
    let target, of;
    if (own) {
      if (!env.permanent || env.selfGone) return null;
      target = 'self';
      of = sourceOf(b, env);
    } else if (/^(?:it|that )/.test(b)) {
      // "Each other creature becomes a copy of that creature": the group is not what "that creature" means.
      of = sourceOf(b, env);
      target = of && h.obj(a, env);
      if (/^chosen/.test(of ?? '') && /"oth":true/.test(String(target)) && !env.permanent) { /* other than the chosen creature, which is never changed by itself */ target = target.replace('"oth":true,', '').replace(',"oth":true', ''); }
      Object.assign(env, before);
    } else {
      target = h.obj(a, env);
      of = target && sourceOf(b, env);
    }
    if (!of || !target || target === of || target === 'mem') return null;
    if (own) { env.it = 'self'; env.itKind = 'perm'; }
    return [{ kind: 'becomeCopy', target, of, ...(until === 'end of turn' ? { endOfTurn: true } : until ? { yourNextTurn: true } : {}), ...(ex ? { except: ex } : {}) }];
  }

  // --- entering as a copy --------------------------------------------------
  function line(bare, def, base) {
    const s = A.stash(bare.trim()).replace(/\.$/, '').replace(/ the battlefield (?=tapped|as a copy)/, ' ');
    let m, cond;
    let t = s;
    if ((m = t.match(/^if (.+?), (you may have .+)$/))) { cond = h.condition(m[1], {}); if (!cond) return false; t = m[2]; }
    m = t.match(/^(you may have )?~ enters?( tapped)? as a copy of (?:any|an?|another) (.+?)(?:, except (.+))?$/);
    if (!m || def.cloneOf || (!m[1] && !/ enters /.test(t))) return false;
    const [, may, tapped, what, except] = m;
    let k, q;
    const w = what.replace(/ on the battlefield$/, '');
    if ((k = w.match(/^(.+? card) in (a|your|an opponent's) graveyard$/))) {
      q = h.noun(k[1], { zone: 'gy' });
      if (q && k[2] !== 'a') q.ctl = k[2] === 'your' ? 'you' : 'opp';
    } else { q = h.noun(w); if (q) q.oth = true; }
    if (!q) return false;
    const ex = except ? exceptOf(except, { cardName: base.cardName }) : undefined;
    if (except && !ex) return false;
    def.cloneOf = { q: query(q), ...(ex ? { except: ex } : {}), ...(may ? {} : { must: true }), ...(tapped ? { tapped: true } : {}), ...(cond ? { if: cond } : {}) };
    return true;
  }

  // --- copies of spells and abilities --------------------------------------
  const RE_NEW = new RegExp(`^${RETARGET}$`);
  /** "Copy that spell (twice, for each ..., if ..., except ...)", with the sentence about new targets. Returns { effects, used }. */
  function copySentence(list, env) {
    let s = list[0], used = 1, m;
    const wrap = [];
    if ((m = s.match(/^you may pay ((?:\{[^}]+\})+)$/))) return null;
    let retarget = false;
    if ((m = s.match(new RegExp(`^(.+?),? (?:and )?${RETARGET}$`)))) { retarget = true; s = m[1]; }
    // Who copies it.
    let who, may = false;
    if ((m = s.match(/^(you|that player|they|its controller|that (?:creature|permanent|land|artifact)'s controller|that spell's controller|target opponent) (may )?(cop(?:y|ies) .+)$/))) {
      may = !!m[2];
      if (m[1] !== 'you') {
        who = m[1] === 'they' ? (env.who && !/^each/.test(env.who) ? env.who : null) : h.player(m[1], env);
        if (!who) return null;
      }
      s = m[3].replace(/^copies /, 'copy ');
    }
    if (!/^copy /.test(s)) return null;
    s = s.slice(5);
    let ex, cond, k;
    if ((k = s.match(/^(.+?),? except (?:that )?(.+)$/))) { ex = exceptOf(k[2], env); if (!ex) return null; s = k[1]; }
    if ((k = s.match(/^(.+?) if (.+)$/))) { cond = spellCond(k[2], env) ?? h.condition(k[2], env); if (!cond) return null; s = k[1]; }
    // For each other thing the spell could target.
    if ((k = s.match(/^(.+?) for each other (.+?) (?:that|the) (?:the |that )?(?:spell|ability|spell or ability|it) could target$/)) && /^each copy targets a different one of (?:those|them)/.test(list[1] ?? '')) {
      const target = spellOf(k[1], env);
      const both = k[2].match(/^(permanent) or player$/);
      const q = h.noun((both ? both[1] : k[2]).replace(/ they control$/, ' you control'));
      if (!target || !q || cond || ex) return null;
      return { effects: gate([{ kind: 'copyForEach', target, among: query(q), ...(both ? { players: true } : {}), ...(who ? { who } : {}) }], may, env), used: 2 };
    }
    let count, per;
    if ((k = s.match(new RegExp(`^(.+?) (twice|(?:${N}|x) times)$`)))) { s = k[1]; if (k[2] === 'x times') { if (!env.hasX) return null; per = X; } else count = k[2] === 'twice' ? 2 : num(k[2].replace(/ times$/, '')); } else if ((k = s.match(/^(.+?) for each (.+)$/))) { per = eachSpell(k[2], env) ?? h.each(k[2], env); if (!per) return null; s = k[1]; }
    const target = spellOf(s, env);
    if (!target) return null;
    if (!retarget && RE_NEW.test(list[used] ?? '')) { retarget = true; used++; }
    const e = { kind: 'copySpell', target, ...(count ? { count } : {}), ...(per ? { per } : {}), ...(retarget ? { retarget: true } : {}), ...(ex ? { except: ex } : {}), ...(who ? { who } : {}) };
    void wrap;
    const effs = cond ? [{ kind: 'cond', if: cond, effects: [e] }] : [e];
    return { effects: gate(effs, may, env, who), used };
  }
  const gate = (effs, may, env, who) => (may ? [{ kind: 'may', prompt: 'Copy it?', ...(who ? { who } : {}), effects: effs }] : effs);
  const eachSpell = (text) => {
    if (/^other instant and sorcery spell you've cast (?:before it )?this turn$/.test(text)) return { n: 'sum', all: [{ n: 'spells', q: query({ t: ['instant', 'sorcery'] }), who: 'you' }, { n: 'const', v: -1 }] };
    return null;
  };
  const spellCond = () => null;
  /** The spell or ability on the stack that a phrase means. */
  function spellOf(text, env) {
    const s = text.trim();
    let m;
    if (/^(?:~|this spell)$/.test(s)) return !env.permanent || env.on === 'castSelf' ? 'this' : null;
    if (/^(?:it|that spell|the spell|that instant or sorcery spell|that creature spell)$/.test(s)) {
      if (env.on === 'castSelf') return 'this';
      if (env.onSpell) return env.onSpell;
      if (env.trigger && env.on === 'cast' && (s !== 'it' || env.it === 'subject' || (!env.it && !env.targets.length))) return 'subject';
      if (env.it === 'chosen0' && env.itKind === 'spell') return 'chosen0';
      return null;
    }
    if (/^(?:it|that ability|that spell or ability|the ability)$/.test(s)) return env.onAbility ? 'mem' : null;
    if (env.targets.length) return null;
    if ((m = s.match(/^target (activated|triggered|activated or triggered) ability( you control)?(?: from an? (.+?) source)?( you control)?$/))) {
      let q = {};
      if (m[3]) { q = m[3] === 'colorless' ? { cl: true } : h.noun(`${m[3]} permanent`) ?? h.noun(m[3]); if (!q) return null; }
      env.targets.push(query({ ...q, z: 'stack', abil: m[1] === 'activated or triggered' ? 'any' : m[1], ...(m[2] || m[4] ? { ctl: 'you' } : {}) }));
      env.it = 'chosen0'; env.itKind = 'spell';
      return 'chosen0';
    }
    if ((m = s.match(/^target (.*?spell)(?: (you control|an opponent controls))? with mana value (\d+) or (less|greater)$/))) {
      const q = h.noun(m[1], { zone: 'stack' });
      if (!q) return null;
      env.targets.push(query({ ...q, z: 'stack', [m[4] === 'less' ? 'mvmax' : 'mvmin']: Number(m[3]), ...(m[2] ? { ctl: m[2] === 'you control' ? 'you' : 'opp' } : {}) }));
      env.it = 'chosen0'; env.itKind = 'spell';
      return 'chosen0';
    }
    if ((m = s.match(/^target (.*?spell)(?: (you control|an opponent controls))?$/))) {
      const q = h.noun(m[1], { zone: 'stack' });
      if (!q) return null;
      env.targets.push(query({ ...q, ...(m[2] ? { ctl: m[2] === 'you control' ? 'you' : 'opp' } : {}) }));
      env.it = 'chosen0'; env.itKind = 'spell';
      return 'chosen0';
    }
    return null;
  }

  // --- copies of cards -----------------------------------------------------
  const CAST = /^you may cast (?:the cop(?:y|ies)|the copied cards?|any number of the copies|them|it)( without paying (?:its|their) mana costs?)?$/;
  /** "Copy that card (three times). You may cast the copies without paying ...". */
  function copyCards(list, env) {
    let s = list[0], m, used = 1, may = false, castNow;
    if ((m = s.match(/^(.+?),? (?:and |then )(you may cast .+)$/))) { castNow = m[2]; s = m[1]; }
    if ((m = s.match(/^you may (.+)$/))) { may = true; s = m[1]; }
    m = s.match(new RegExp(`^copy (it|that card|the card|those cards|them|the exiled cards?|each of those cards|the noted card)(?: (twice|(?:${N}|x) times))?$`));
    if (!m) return null;
    const of = /exiled card/.test(m[1]) && env.itKind !== 'card' ? (env.permanent && !env.targets.length ? 'linked' : null) : env.itKind === 'card' ? env.it : null;
    if (!of) return null;
    if (castNow === undefined) { castNow = list[1]?.replace(/^if you do, /, '').replace(/^then /, ''); used = 2; if (may && !/^if you do, /.test(list[1] ?? '')) return null; }
    const c = castNow?.match(CAST);
    if (!c) return null;
    const x = m[2] === 'x times';
    if (x && !env.hasX) return null;
    const count = m[2] === 'twice' ? 2 : m[2] && !x ? num(m[2].replace(/ times$/, '')) : 1;
    const effs = [{ kind: 'copyCard', of, ...(count > 1 ? { count } : {}), ...(x ? { per: X } : {}) }, c[1] ? { kind: 'castFree', from: 'mem', count: 99 } : { kind: 'copyCardCast' }, { kind: 'copyCardEnd' }];
    env.it = undefined; env.itKind = undefined;
    return { effects: may ? [{ kind: 'may', prompt: 'Copy that card?', effects: effs }] : effs, used };
  }

  /** "When you next cast an instant or sorcery spell this turn, ...": a trigger that works once and lasts for the turn. */
  function whenNext(list, env) {
    const m = list[0].match(/^when(?: you next|ever you) cast (.+?) this turn, (.+)$/);
    if (!m || /~/.test(list.join('. '))) return null;
    let used = 1;
    while (used < list.length && (RE_NEW.test(list[used]) || /\b(?:that spell|the cop(?:y|ies)|each copy)\b/.test(list[used]))) used++;
    const body = [m[2], ...list.slice(1, used)].join('. ');
    const always = /^whenever/.test(list[0]);
    if (always && !/^copy that spell/.test(m[2])) return null;
    const text = `whenever you cast ${m[1]}, ${body}`;
    // "that spell X times": X is known now, not when the spell is cast.
    if (/\bx\b/.test(m[2])) return null;
    const t = h.trigger(A.requote ? A.requote(text) : text, [], { cardName: 'This effect', creature: false, emblem: true });
    if (!t || /"self"|\\"oth\\"/.test(JSON.stringify(t))) return null;
    return { effects: [{ kind: 'emblem', text: h.pretty(`${always ? 'whenever you cast' : 'when you next cast'} ${m[1]} this turn, ${body}`, { cardName: env.cardName ?? 'This' }), until: 'endOfTurn', triggers: always ? t : t.map((x) => ({ ...x, once: true })) }], used };
  }

  function clause(s, env) {
    if (/\bcreates? .*\btokens? that(?:'s| is| are|'re) (?:a copy|copies) of /.test(s)) return createCopies(s, env);
    if (/\bbecomes? (?:a copy|copies) of /.test(s)) return becomes(s, env);
    if (/^(?:.* )?cop(?:y|ies) /.test(s)) { const c = copySentence([s], env); if (c) return c.effects; }
    return null;
  }

  /** Sentences, from the one in `list[0]` on. Returns how many were taken in. */
  function follow(list, out, env) {
    if (aboutTokens(list[0], out, env)) return 1;
    for (const f of [whenNext, copyCards, copySentence]) {
      const before = h.snapshot(env);
      const got = f(list.map((l) => l.replace(/^then /, '')), env);
      if (got) { out.push(...got.effects); return got.used; }
      h.restore(env, before);
    }
    return 0;
  }

  /** Mark the abilities a copy keeps ("except it has this ability"). */
  function finish(def) {
    if (def.cloneOf?.except?.abilities === 'OTHERS') {
      if (def.blockLimit || def.cast || def.entersCounters || def.replace) return false;
      const own = {};
      for (const k of ['triggers', 'activated', 'static', 'mana', 'ward', 'toxic']) if (def[k]) own[k] = JSON.parse(JSON.stringify(def[k]));
      def.cloneOf.except.abilities = { text: 'Its other abilities.', ...own };
      if (def.keywords.length) def.cloneOf.except.keywords = [...def.keywords];
    }
    let n = 0;
    const mark = (x) => {
      if (!x || typeof x !== 'object') return;
      for (const list of [x.triggers, x.activated]) if (Array.isArray(list)) for (const a of list) {
        if (!JSON.stringify(a).includes('"keep":"KEEP"')) continue;
        const key = `own${n++}`;
        a.kept = key;
        JSON.stringify(a, (_k, v) => { if (v?.keep === 'KEEP') v.keep = key; return v; });
      }
      Object.values(x).forEach(mark);
    };
    mark(def);
    return !JSON.stringify(def).includes('"KEEP"');
  }

  void QUOTE;
  return { whenNext, clause, becomes, follow, line, exceptOf, sourceOf, finish, maker };
}
