// Card text about commanders and partners, speed, the Ring, saddling and crewing, equip abilities, attaching and
// energy. Used by parser-r2-mana.mjs.

const query = (o) => `q:${JSON.stringify(o)}`;
const NUMBERS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const WEAR = { equipment: ['Equipment'], equipments: ['Equipment'], aura: ['Aura'], auras: ['Aura'] };

export function makeR2Rules(t) {
  const { noun, num, N, amount, condition, effects, trigger, singular, keywordList } = t;
  let raw = '';

  // -------------------------------------------------------------------------
  // Whole texts, before they are read
  // -------------------------------------------------------------------------
  /** Wordings with the same meaning in a game between two players without commanders. */
  function reword(text, card) {
    raw = text;
    const lines = text.split('\n').filter((l) => {
      const s = l.replace(/^[A-Z][A-Za-z' ]+ — (?=(?:If|As|Before|[A-Z][^—]* can be your commander|You may have) )/, '');
      if (/^(?:Rulebreaker|Companion|Partner) ?—/.test(l)) return false;
      if (/^(?:As|Before) the game begins, if [^,]*(?:,[^,]*)? is your commander, (?!or )/.test(s) || /^If [^.]*? is your commander, /.test(s)) return false;
      if (/^[^.]* can be your commander\. If (?:he|she|it|they)(?:'s| is| are)[, ]/.test(s)) return false;
      return !/^You may have [A-Z][a-z]+ as your commander alongside /.test(s);
    });
    const self = [card?.name, card?.name?.split(',')[0]].filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    return lines.join('\n')
      .replace(new RegExp(`\\b((?:${self || 'This creature'}|This creature) deals [^.,]* damage to [^.,]*?) and gains `, 'g'), '$1 and this creature gains ')
      .replace(/Choose one\. If you control a commander(?: as you cast this spell)?, you may choose both instead\./g, 'Choose one —')
      .replace(/choose one\. If you control a commander, you may choose both instead\./g, 'choose one —')
      .replace(/, then draw another card if the sacrificed permanent was a commander\b/g, '')
      .replace(/ If that spell targets a commander you control, instead [^.]*\./g, '')
      .replace(/ unless they control a commander\b/g, '').replace(/ except for commanders\b/g, '')
      .replace(/ and at the beginning of the first upkeep in a game where it's your commander,/g, ',')
      .replace(new RegExp(`\\b(${Object.keys(NUMBERS).join('|')}) \\{E\\}`, 'g'), (_m, n) => '{E}'.repeat(NUMBERS[n]))
      .replace(/\b(you gain \d+ life) and get ((?:\{E\})+)/gi, '$1 and you get $2')
      .replace(/^You draw (\w+) cards, lose (\d+) life, and get /gm, 'You draw $1 cards, you lose $2 life, and you get ')
      .replace(/you get an amount of \{E\} +equal to /gi, (x) => `${x[0]}ou get x {E}, where x is `)
      .replace(/^((?:At|When|Whenever) .*?, )you may pay ((?:\{E\})+)\. When you do, /gm, '$1you may pay $2. When you do, ')
      .replace(/ — Equip ((?:\{[^}]+\})+)/g, (x, cost, at, all) => (/^[^\n]*$/.test(all.slice(all.lastIndexOf('\n', at) + 1, at)) ? `\u0000Equip ${cost}` : x))
      .replace(/^[^\n]*\u0000/gm, '');
  }

  // -------------------------------------------------------------------------
  // Whole cards
  // -------------------------------------------------------------------------
  const and = (a, b) => (a ? { k: 'and', all: [a, b] } : b);
  const MAX = { k: 'amt', a: { n: 'speed' }, min: 4 };

  /** Everything `part` has beyond `bare`, working only at max speed. */
  function gated(part, bare) {
    const out = {};
    for (const k of Object.keys(part)) {
      const v = part[k];
      if (JSON.stringify(v) === JSON.stringify(bare?.[k]) || k === 'oracleText') continue;
      if (k === 'triggers') out.triggers = v.map((x) => ({ ...x, when: and(x.when, MAX) }));
      else if (k === 'activated') out.activated = v.map((x) => ({ ...x, if: and(x.if, MAX) }));
      else if (k === 'static') out.static = v.map((x) => ({ ...x, if: and(x.if, MAX) }));
      else if (k === 'mana' && !bare?.mana) out.mana = { ...v, if: and(v.if, MAX) };
      else if (k === 'keywords' && v.length) (out.static ??= []).unshift({ kind: 'bonus', to: 'self', power: 0, toughness: 0, keywords: v, if: MAX });
      else if (k !== 'keywords') return null;
    }
    return Object.keys(out).length ? out : null;
  }

  /** "Max speed — ...": those lines are read as cards of their own, then limited and added. */
  function speeding(convert, joinInto) {
    return (card, meta, text) => {
      if (!/^Max speed — /m.test(text)) return convert(card, meta, text);
      const lines = text.split('\n');
      const fast = lines.filter((l) => l.startsWith('Max speed — '));
      const def = convert(card, meta, lines.filter((l) => !fast.includes(l)).join('\n'));
      if (!def) return null;
      const bare = convert(card, meta, 'Start your engines!');
      for (const l of fast) {
        const own = bare && convert(card, meta, `Start your engines!\n${l.slice(12)}`);
        const more = own && gated(own, bare);
        if (!more) return null;
        for (const k of ['triggers', 'activated', 'static']) if (more[k]) def[k] = [...(def[k] ?? []), ...more[k]];
        if (more.mana && def.mana) { if (!joinInto(def, more.mana)) return null; } else if (more.mana) def.mana = more.mana;
      }
      return def;
    };
  }

  /** The Crew ability only announces itself on cards that care. */
  function finish(def) {
    if (!def || !/"becomesCrewed"/.test(JSON.stringify(def))) return def;
    for (const a of def.activated ?? []) if (a.name === 'Crew') a.effects = [...a.effects, { kind: 'crewed' }];
    return def;
  }

  // -------------------------------------------------------------------------
  // Keywords
  // -------------------------------------------------------------------------
  const costPart = (text) => { const c = t.costOf(text); return c && !c.zone ? c.cost : null; };

  /** The abilities "equip [quality] [cost]" stands for; [] when it can never be used. */
  function equip(text) {
    let s = text.replace(/\.$/, '');
    const flags = {};
    if (/\. this ability costs /.test(s)) { const p = t.abilityPrice?.(s); if (!p) return null; s = p.body; Object.assign(flags, p.flags); }
    if (/\. activate only once each turn$/.test(s)) { flags.once = true; s = s.replace(/\. activate only once each turn$/, ''); }
    const m = s.match(/^equip ?(?: ([a-z][a-z, ]*?))? ?(—.+|(?:\{[^}]+\})+(?: or .+)?)$/);
    if (!m) return null;
    if (m[1] === 'commander') return [];
    const q = m[1] ? noun(m[1]) : { t: ['creature'] };
    if (!q || q.ctl || q.t?.some((x) => x !== 'creature')) return null;
    const price = m[2].replace(/^—(?:pay )?(?=\{\d+\} or )/, '').replace(/^—/, '');
    const out = [];
    for (const p of price.split(' or ')) {
      const cost = costPart(p);
      if (!cost) return null;
      out.push({ name: 'Equip', cost, targets: [query({ ...q, t: ['creature'], ctl: 'you' })], effects: [{ kind: 'attach', target: 'chosen0' }], sorcery: true, ...flags });
    }
    return out;
  }

  /** One keyword of a list. */
  function keyword(p, def, base) {
    if (p === 'compleated' && base.walker !== false && !base.creature && !base.spell) return true;
    if (p === 'start your engines!') { def.keywords.push('startEngines'); return true; }
    if (/^equip\b/.test(p) && base.equipment) { const e = equip(p); if (e?.length) (def.activated ??= []).push(...e); return !!e; }
    let m;
    if (base.creature && (m = p.match(/^saddle (\d+)$/))) {
      (def.activated ??= []).push({ name: 'Saddle', cost: { crew: Number(m[1]), saddle: true }, effects: [{ kind: 'saddle', target: 'self' }], sorcery: true });
      return true;
    }
    return upkeepCost(p, def, base);
  }

  /** Cumulative upkeep and echo with something other than plain mana. */
  function upkeepCost(p, def, base) {
    if (base.spell) return false;
    let m;
    const trig = (o) => { (def.triggers ??= []).push(o); return true; };
    if ((m = p.match(/^cumulative upkeep—(.+)$/)) || (m = p.match(/^cumulative upkeep (\{.+)$/))) {
      const o = { on: 'upkeep', player: 'you', text: 'Cumulative upkeep' };
      const cum = (x) => trig({ ...o, effects: [{ kind: 'cumulative', ...x }] });
      const text = t.pretty(m[1], { cardName: base.cardName });
      let k;
      if ((k = m[1].match(/^pay ((?:\{[^}]+\})+) and (\d+) life$/))) return cum({ cost: k[1].toUpperCase(), life: Number(k[2]) });
      const cost = costPart(m[1].replace(/^(?=\{)/, ''));
      if (cost && Object.keys(cost).length === 1) {
        if (cost.mana) return cum({ cost: cost.mana });
        if (cost.life) return cum({ life: cost.life });
        if (cost.sac) return cum({ pay: { sac: cost.sac }, text });
        if (cost.energy) return cum({ pay: { energy: cost.energy }, text });
        if (cost.discard && !cost.discardQ) return cum({ pay: { discard: { count: cost.discard } }, text });
      }
      // Something that can always be done.
      if (/^(?:draw a card|(?:an opponent gains|you gain|gain) \d+ life|add (?:\{[wubrgc]\})+|put an? .+ counter on ~|put a .+ token .*|have an opponent create .*|an opponent creates? .+|~ deals \d+ damage to you|flip a coin)$/.test(m[1])) {
        const e = effects(m[1].replace(/^(?:an opponent) /, 'target opponent ').replace(/^have an opponent create /, 'target opponent creates ').replace(/^gain /, 'you gain '), { targets: [], permanent: true, trigger: true, cardName: base.cardName, it: 'self', itKind: 'perm', on: 'upkeep' });
        const plain = e && JSON.parse(JSON.stringify(e).replaceAll('"chosen0"', '"opponent"'));
        if (plain && !/chosen/.test(JSON.stringify(plain))) return cum({ does: plain, text });
      }
      return false;
    }
    if ((m = p.match(/^echo—(.+)$/)) || (m = p.match(/^echo (\{.+)$/))) {
      const cost = costPart(m[1]);
      if (!cost || Object.keys(cost).length !== 1) return false;
      const lose = [{ kind: 'sacrifice', target: 'self' }];
      const o = { on: 'upkeep', player: 'you', if: { k: 'recent' }, text: 'Echo' };
      if (cost.mana && !/X/.test(cost.mana)) return trig({ ...o, effects: [{ kind: 'may', prompt: `Pay echo ${cost.mana} to keep it?`, cost: cost.mana, effects: [], otherwise: lose }] });
      const pay = cost.discard && !cost.discardQ ? { discard: { count: cost.discard } } : cost.sac ? { sac: cost.sac } : null;
      return pay ? trig({ ...o, effects: [{ kind: 'unless', who: 'you', pay, prompt: `Echo: ${m[1]} to keep it?`, effects: lose }] }) : false;
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Whole lines
  // -------------------------------------------------------------------------
  const HELP = /^~ ((?:(?:crews vehicles|saddles mounts|stations (?:permanents|spacecraft))(?:, | and |, and )?)+) (?:as though (?:its|his|her|their) power were (?:(\d+) greater|(doubled|tripled))|using (?:its|his|her|their) toughness rather than (?:its|his|her|their) power)$/;
  function helps(s) {
    const m = s.match(HELP);
    if (!m) return null;
    const kinds = [/crews/.test(m[1]) && 'crew', /saddles/.test(m[1]) && 'saddle', /stations/.test(m[1]) && 'station'].filter(Boolean);
    return `helps:${kinds.join('+')}=${m[2] ?? (m[3] ? { doubled: 'x2', tripled: 'x3' }[m[3]] : 'toughness')}`;
  }

  function own(line, def, base) {
    let m;
    const h = base.creature && helps(line);
    if (h) { def.keywords.push(h); return true; }
    if ((m = line.match(/^equip .+$/)) && base.equipment) { const e = equip(line); if (e?.length) (def.activated ??= []).push(...e); return !!e; }
    if (/^partner with /.test(line)) {
      const name = raw.match(/^Partner with ([^(\n]+?)\s*(?:\(|$)/m)?.[1];
      if (!name || !base.creature && base.spell) return false;
      const asked = [{ kind: 'may', who: 'chosen0', prompt: `Search your library for ${name}?`, effects: [{ kind: 'search', who: 'chosen0', q: query({ name: [name] }), count: 1, to: 'hand' }] }];
      (def.triggers ??= []).push({ on: 'enters', who: 'self', text: `Target player may put ${name} into their hand from their library, then shuffle`, targets: ['player'], effects: asked });
      return true;
    }
    if (/^your speed can increase beyond 4$/.test(line)) { (def.static ??= []).push({ kind: 'rule', rule: 'overdrive', who: 'you' }); return true; }
    if ((m = line.match(/^if you would get one or more \{e\}, you get (?:that many plus (\w+) \{e\}|(twice) that many \{e\}) instead$/))) {
      const plus = m[1] && num(m[1]);
      if (!m[2] && !plus) return false;
      (def.static ??= []).push({ kind: 'replace', on: 'energy', who: 'you', ...(m[2] ? { times: 2 } : { plus }) });
      return true;
    }
    if ((m = line.match(/^equipment you control have equip (?:([a-z ]+) )?(\{\d+\})(?: as long as (.+))?$/))) {
      const e = equip(`equip ${m[1] ? `${m[1]} ` : ''}${m[2]}`);
      const c = m[3] ? condition(m[3], {}) : undefined;
      if (!e?.length || c === null) return false;
      (def.static ??= []).push({ kind: 'change', to: query({ st: ['Equipment'], ctl: 'you' }), activated: e, text: `Equip ${m[1] ? `${m[1]} ` : ''}${m[2]}`, ...(c ? { if: c } : {}) });
      return true;
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Nouns, conditions and events
  // -------------------------------------------------------------------------
  /** Phrases about commanders, Ring-bearers and crews: the text without them and what they stand for. */
  function nouns(text) {
    let s = ` ${text.trim()} `;
    const q = {};
    const take = (re, by, fn) => { if (re.test(s)) { s = s.replace(re, by); fn(); } };
    take(/ noncommander(?= )/, '', () => {});
    take(/ commanders? (?=creatures?|you control|an opponent controls|$)/, ' ', () => { q.t = ['commander']; });
    if (q.t && !/creature|permanent/.test(s)) s = ` permanent${s}`;
    take(/ your ring-bearers? /, ' creature you control ', () => { q.bearer = true; });
    take(/ ring-bearers?(?= )/, ' creature', () => { q.bearer = true; });
    take(/ that (?:saddled|crewed) (?:it|~) this turn(?= )/, '', () => { q.helped = true; });
    take(/ with \{(?:x|h)\} in (?:its|their) mana costs?(?= )/, '', () => { if (/\{x\}/.test(text)) q.xcost = true; else q.sym = 'P'; });
    take(/ saddled(?= )/, '', () => { q.saddled = true; });
    take(/ (?:that's|that are|that is) enchanted or equipped(?= )/, '', () => { q.dressed = true; });
    s = s.trim();
    return s !== text.trim() ? { text: s, q } : null;
  }

  function whether(text) {
    const s = text.trim();
    let m;
    if (/^you (?:don't have|have) max speed$/.test(s)) return /don't/.test(s) ? { k: 'not', c: MAX } : MAX;
    if ((m = s.match(/^your speed is (\d+) or (higher|greater|less)$/))) return { k: 'amt', a: { n: 'speed' }, [m[2] === 'less' ? 'max' : 'min']: Number(m[1]) };
    if (/^(?:it's|~ is) saddled$/.test(s)) return { k: 'self', q: query({ saddled: true }) };
    if (/^you don't control a ring-bearer$/.test(s)) return { k: 'count', q: query({ bearer: true, ctl: 'you' }), max: 0 };
    if (/^you control a ring-bearer$/.test(s)) return { k: 'count', q: query({ bearer: true, ctl: 'you' }), min: 1 };
    if (/^~ is your ring-bearer$/.test(s)) return { k: 'self', q: query({ bearer: true }) };
    if (/^you chose a creature other than ~ as your ring-bearer$/.test(s)) return { k: 'is', of: 'subject', q: query({ oth: true, t: ['creature'] }) };
    if ((m = s.match(new RegExp(`^the ring has tempted you ${N} or more times this game$`)))) return { k: 'amt', a: { n: 'ringTempted' }, min: num(m[1]) };
    if (/^all your commanders have been revealed$/.test(s)) return null;
    return null;
  }

  function howMuch(text) {
    const s = text.trim();
    if (s === 'your speed') return { n: 'speed' };
    if (s === "your ring-bearer's power") return { n: 'greatest', of: 'power', q: query({ bearer: true, ctl: 'you' }) };
    return null;
  }

  function event(text) {
    let m;
    const s = text.trim();
    if ((m = s.match(/^(~ .+?) while saddled$/))) return t.eventOf(m[1])?.map((e) => ({ ...e, def: { ...e.def, when: and(e.def?.when, { k: 'self', q: query({ saddled: true }) }) } })) ?? null;
    if (s === 'the ring tempts you') return [{ on: 'ringTempts', player: 'you', it: 'subject' }];
    if (/^you get (?:one or more )?\{e\}$/.test(s)) return [{ on: 'getEnergy', player: 'you', it: 'self', eventAmount: true }];
    if ((m = s.match(/^~ becomes (crewed|saddled)( for the first time each turn)?$/))) return [{ on: m[1] === 'crewed' ? 'becomesCrewed' : 'becomesSaddled', who: 'self', it: 'self', ...(m[2] ? { once: true } : {}) }];
    if ((m = s.match(/^~ (crews a vehicle|saddles a mount)(?: or (crews a vehicle|saddles a mount))?( during your main phase)?$/))) {
      return [m[1], m[2]].filter(Boolean).map((x) => ({ on: x[0] === 'c' ? 'crews' : 'saddles', who: 'self', it: 'subject', pair: true, def: { other: query({ st: [x[0] === 'c' ? 'Vehicle' : 'Mount'] }), ...(m[3] ? { when: { k: 'and', all: [{ k: 'yourTurn' }, { k: 'step', at: ['main1', 'main2'] }] } } : {}) } }));
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Clauses
  // -------------------------------------------------------------------------
  const wear = (s) => { const out = s.split(/,? (?:and\/or|and|or) /).flatMap((x) => WEAR[x] ?? [null]); return out.every(Boolean) ? [...new Set(out)] : null; };
  const one = (text, env) => { const o = t.obj(text.replace(/^(?:her|him)$/, 'it').replace(/^the (creature)$/, 'that $1'), env, { group: false }); return o && /^(?:chosen\d|self|subject|attachedTo|mem)$/.test(o) ? o : null; };

  /** "a colorless equipment artifact token named X with "..." and equip {2}", or the same for a Vehicle. */
  function thing(text) {
    const s = t.A.stash(text);
    let m = s.match(/^(legendary )?(?:(white|blue|black|red|green|colorless) )?([a-z]+ )?equipment (?:artifact )?token(?: named (.+?))? with ((?:«\d+»,? ?(?:and )?)+)((?:,? ?(?:and )?equip [^,]+)+)$/);
    const color = (c) => (c && c !== 'colorless' ? [{ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[c]] : []);
    if (m) {
      const type = m[3] ? singular.get(m[3].trim()) : undefined;
      if (m[3] && !type) return null;
      const said = [...t.A.requote(m[5]).matchAll(/"([^"]*)"/g)].map((x) => x[1]).concat(m[6].split(/,? ?(?:and )?(?=equip )/).filter(Boolean).map((x) => x.trim())).join('\n');
      const abilities = t.nested({ name: 'This token' }, { cardTypes: ['artifact'], supertypes: [], subtypes: ['Equipment'], manaCost: null, keywords: [] }, said);
      if (!abilities) return null;
      return { power: 0, toughness: 0, noncreature: true, artifact: true, colors: color(m[2]), subtypes: [...(type ? [type] : []), 'Equipment'], ...(m[4] ? { name: title(m[4]) } : {}), ...(m[1] ? { legendary: true } : {}), abilities, said };
    }
    m = s.match(/^(legendary )?(\d+)\/(\d+) (white|blue|black|red|green|colorless) (?:vehicle artifact|artifact vehicle) token(?: named ([a-z ]+?))? with (?:([a-z ,]+?),? and )?(?:(«\d+»),? and )?crew (\d+)$/);
    if (!m) return null;
    const keywords = m[6] ? keywordList(m[6]) : [];
    if (!keywords) return null;
    const said = [...(m[7] ? [t.A.requote(m[7]).slice(1, -1)] : []), `Crew ${m[8]}`].join('\n');
    const abilities = t.nested({ name: 'This token', power: m[2], toughness: m[3] }, { cardTypes: ['artifact'], supertypes: [], subtypes: ['Vehicle'], manaCost: null, keywords: [], power: Number(m[2]), toughness: Number(m[3]) }, said);
    return abilities && { power: Number(m[2]), toughness: Number(m[3]), noncreature: true, artifact: true, colors: color(m[4]), subtypes: ['Vehicle'], ...(m[5] ? { name: title(m[5]) } : {}), ...(m[1] ? { legendary: true } : {}), ...(keywords.length ? { keywords } : {}), abilities, said };
  }
  const title = (s) => s.replace(/(^|[ -])([a-z])/g, (_x, a, b) => a + b.toUpperCase()).replace(/\b(Of|The|And)\b(?!^)/g, (x, w, at) => (at ? x.toLowerCase() : x));
  const OWN = ['triggers', 'activated', 'static', 'mana', 'keywords', 'blockLimit', 'ward'];
  function abilitiesOf(def, text) {
    const rest = Object.fromEntries(Object.entries(def).filter(([k, v]) => OWN.includes(k) && !(Array.isArray(v) && !v.length)));
    const odd = Object.keys(def).filter((k) => !OWN.includes(k) && !['cardTypes', 'supertypes', 'subtypes', 'manaCost', 'power', 'toughness', 'autoConverted', 'id', 'name'].includes(k));
    return odd.length ? null : { text: text.split('\n').map((l) => l[0].toUpperCase() + l.slice(1).replace(/~/g, 'this token').replace(/\{[a-z\d/]+\}/g, (x) => x.toUpperCase())).join('\n'), ...rest };
  }

  function clause(text, env) {
    const s = text.trim();
    let m;
    if (/^the ring tempts you$/.test(s)) return [{ kind: 'ringTempts' }];
    if ((m = s.match(/^you get x \{e\}, where x is (.+)$/))) { const per = amount(m[1], env); return per ? [{ kind: 'energy', count: 1, per }] : null; }
    if (/^put your commander into your hand from the command zone$/.test(s)) return [{ kind: 'named', name: 'commander', count: 0 }];
    if ((m = s.match(/^(.+?) becomes saddled(?: until end of turn)?$/))) { const o = one(m[1], env); return o ? [{ kind: 'saddle', target: o }] : null; }
    if ((m = s.match(/^(increase|decrease) your speed by (\d+)$/))) return [{ kind: 'speed', count: Number(m[2]) * (m[1] === 'increase' ? 1 : -1) }];
    // Tokens that are not creatures.
    if ((m = s.match(/^create (an?|two|three) ((?:legendary )?.*?\b(?:equipment|vehicle)\b.*)$/))) {
      const x = thing(m[2]);
      const abilities = x && abilitiesOf(x.abilities, x.said);
      if (!abilities) return null;
      const { said, ...spec } = x;
      void said;
      return [{ kind: 'createTokens', count: m[1].startsWith('a') ? 1 : num(m[1]), ...spec, abilities }];
    }
    // Attaching.
    if ((m = s.match(/^(you may )?attach (all|any number of|an?|up to one) ((?:[a-z]+(?: and |\/| and\/or ))?equipment)( you control)?(?: on the battlefield)? to (.+)$/)) && !/ target /.test(` ${m[3]}`)) {
      const st = wear(m[3]);
      const host = st && one(m[5], env);
      if (!host || (m[2] === 'all' && m[1])) return null;
      const q = query({ st, ...(m[4] ? { ctl: 'you' } : {}) });
      if (m[2] === 'all') return [{ kind: 'attachThese', what: q, to: host }];
      if (!m[4]) return null;
      const many = m[2] === 'any number of';
      return [{ kind: 'edict', player: 'you', q, count: many ? 99 : 1, ...(many || m[1] || m[2] === 'up to one' ? { upTo: true } : {}), act: 'attach', host }];
    }
    if ((m = s.match(/^attach ((?:up to one )?(?:other )?target .+?) to (.+)$/)) && / equipment\b| aura\b/.test(m[1])) {
      const what = one(m[1], env);
      const at = env.targets.length;
      const host = what && one(/^(?:it|him|her)$/.test(m[2]) && env.permanent && !/^chosen/.test(env.it ?? '') ? m[2] : m[2], /^(?:it|her|him|that creature|~)$/.test(m[2]) ? { ...env, ...(env.before ?? {}) } : env);
      if (!host || host === what) return null;
      void at;
      return [{ kind: 'attachThese', what, to: host }];
    }
    if ((m = s.match(/^unattach (?:all )?(.+?) from (.+)$/)) && wear(m[1])) { const host = one(m[2], env); return host ? [{ kind: 'unattach', target: `worn:${host}:${wear(m[1]).join('+')}` }] : null; }
    if ((m = s.match(/^unattach (.+)$/))) { const o = one(m[1], env); return o ? [{ kind: 'unattach', target: o }] : null; }
    if ((m = s.match(/^(destroy|gain control of|tap|untap|exile) all (.+?) (?:that were )?attached to (.+)$/)) && wear(m[2])) {
      const host = one(m[3], env);
      const kind = { destroy: 'destroy', 'gain control of': 'gainControl', tap: 'tap', untap: 'untap', exile: 'exile' }[m[1]];
      return host ? [{ kind, target: `worn:${host}:${wear(m[2]).join('+')}` }] : null;
    }
    // "Destroy target creature and all Equipment attached to it."
    if ((m = s.match(/^(destroy|exile) (target .+?) and all (.+?) attached to (?:it|that creature)$/)) && wear(m[3])) {
      const o = one(m[2], env);
      return o ? [{ kind: m[1], target: `worn:${o}:${wear(m[3]).join('+')}` }, { kind: m[1], target: o }] : null;
    }
    return null;
  }

  /** "You may pay any amount of {E}. ~ deals that much damage to it": the amount paid is X for what follows. */
  function wholes(text, env) {
    const s = text.trim().replace(/\.$/, '');
    const m = s.match(/^(?:(.+?)(?:\. |, )(?:then )?)?you may pay (any amount of|one or more) \{e\}\. (?:(if|when) you do, )?(.+)$/);
    if (!m || env.hasX || (m[2] === 'one or more') !== !!m[3]) return null;
    if (/\btarget\b/.test(m[4]) || (m[3] === 'when' && /^when/.test(m[4]))) return null;
    const first = m[1] ? effects(m[1], env) : [];
    if (!first) return null;
    const before = env.targets.length;
    const inner = { ...env, hasX: true };
    const said = m[4].replace(/for each \{e\} paid this way/g, 'for each x').replace(/where x is the amount of \{e\} paid this way/g, '').replace(/the amount of \{e\} paid this way/g, 'x')
      .replace(/deals that much damage/g, 'deals x damage').replace(/\bthat many\b/g, 'x');
    const swapped = said.replace(/\{1\} for each x/g, '{x}').replace(/gets ([+-])1\/([+-])1 until end of turn for each x/g, 'gets $1x/$2x until end of turn').replace(/, $/, '');
    if (/for each x|\{e\}/.test(swapped)) return null;
    const then = effects(swapped, inner);
    if (!then || inner.targets.length !== before || !JSON.stringify(then).includes('{"n":"x"}')) return null;
    return [...first, { kind: 'payX', prompt: 'Pay energy?', cost: '', energy: true, effects: then }];
  }

  return { reword, speeding, finish, keyword, line: own, noun: nouns, condition: whether, amount: howMuch, event, clause, effects: wholes, trigger, title, abilitiesOf, equip };
}
