// More card text around mana, commanders, energy and Equipment: mana at the next main phase, "when you next cast a
// spell", noncreature tokens with abilities, granted affinity, and wordings that mean something simpler in a game
// between two players without commanders. Used by parser-r2-mana.mjs.

const query = (o) => `q:${JSON.stringify(o)}`;
const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const FIVE = ['W', 'U', 'B', 'R', 'G'];
const LABEL = "(?:[A-Z][A-Za-z' ,-]* — )?";
const cap = (s) => s[0].toUpperCase() + s.slice(1);

export function makeR2More(t) {
  const { noun, num, N, amount, condition, effects, trigger } = t;

  // -------------------------------------------------------------------------
  // Whole texts, before they are read
  // -------------------------------------------------------------------------
  /** Lines that can never do anything because nobody has a commander. */
  const NEVER = [
    new RegExp(`^${LABEL}As long as you control your commander, `),
    new RegExp(`^${LABEL}As long as (?:~|this creature|[A-Z][^,]*) is your commander, `),
    new RegExp(`^${LABEL}(?:At|When|Whenever) [^.]*?, if you control your commander, `),
    new RegExp(`^${LABEL}Commander spells you cast have `),
    new RegExp(`^${LABEL}Commanders you control have `),
    new RegExp(`^${LABEL}When(?:ever)? (?:you cast )?your commander `),
    new RegExp(`^${LABEL}When(?:ever)? you cast (?:your commander|a commander spell)\\b`),
    new RegExp(`^${LABEL}Whenever a commander you control `),
    new RegExp(`^${LABEL}When you cast this spell while you control your commander, `),
    /^[^.]* enters? with [^.]* counters? on (?:it|him|her|them) for each time you've cast (?:your|a) commander from the command zone this game\.(?: \([^)]*\))?$/,
    /^When [^,.]* enters, create [^.]* token for each time you've cast your commander from the command zone this game\.$/,
    /^[^.]* gets [+-]\d+\/[+-]\d+ as long as you control a commander that's [^.]*\.$/,
    /^You may cast this spell as though it had flash if it targets a commander\.$/,
    /^As long as you control ~ or it's your commander, /,
  ];

  function reword(text) {
    return text.split('\n').filter((l) => !NEVER.some((r) => r.test(l))).join('\n')
      .replace(/ This spell costs \{X\} less to cast this way, where X is the greatest mana value of a commander you own on the battlefield or in the command zone\./g, '')
      .replace(/ or a commander you control attacks alone/g, ' attacks alone')
      // A team of one.
      .replace(/\byour team controls\b/g, 'you control').replace(/\byour team gained\b/g, 'you gained').replace(/\bYour team may\b/g, 'You may')
      .replace(/\bone of your opponents\b/g, 'an opponent')
      // Mana of one colour chosen as it is made.
      .replace(/([Cc])hoose a color\. Add an amount of mana of that color equal to (?!your devotion to that color)([^.]+)\./g, (_x, c, n) => `${c === 'C' ? 'A' : 'a'}dd X mana of any one color, where X is ${n}.`)
      .replace(/[Aa]dd an amount of (\{[WUBRGC]\}) equal to ([^.]+?)(?= at the beginning of your next main phase)/g, 'add X $1, where X is $2')
      // The same permission to spend any mana, said in fewer ways.
      .replace(/\bfor as long as it remains exiled, you may play it, and mana of any type can be spent to cast that spell\b/gi, 'you may play that card for as long as it remains exiled, and mana of any type can be spent to cast that spell')
      .replace(/\. If you cast (?:a spell|it) this way, (?:mana of any type can be spent|you may spend mana as though it were mana of any (?:color|type)) to cast (?:it|that spell)\./g, ', and mana of any type can be spent to cast them.')
      .replace(/\. Mana of any type can be spent to cast spells this way\./g, ', and mana of any type can be spent to cast them.')
      .replace(/,? and (?:you|they) may spend mana as though it were mana of any (?:color|type) to cast (it|them|those spells|that spell|that card)\b/g, ', and mana of any type can be spent to cast $1')
      .replace(/\b([Yy])ou may (?:look at and )(play|cast) (that card|those cards|it)/g, '$1ou may $2 $3')
      .replace(/\band look at them for as long as\b/g, 'for as long as');
  }

  // -------------------------------------------------------------------------
  // Lines
  // -------------------------------------------------------------------------
  function line(text, def, base) {
    const s = text.replace(/\.$/, '').replace(/^[a-z' ,-]+ — /, '');
    const st = (...x) => { (def.static ??= []).push(...x); return true; };
    let m;
    if (base.spell) return false;
    // "Artifact creature spells you cast have affinity for artifacts."
    if ((m = s.match(/^(?:(.+) )?spells you cast have affinity for ([a-z ]+)$/))) {
      const q = m[1] ? noun(`${m[1].replace(/^(\S+) and (\S+)$/, '$1 or $2')} spell`, { zone: 'stack' }) : {};
      const w = noun(m[2]);
      if (!q || !w || w.ctl) return false;
      delete q.z;
      return st({ kind: 'costLess', q: query(q), n: 1, who: 'you', per: { n: 'count', q: query({ ...w, ctl: 'you' }) } });
    }
    if ((m = s.match(/^enchanted (creature|permanent) can't attack, block, or crew vehicles(?:(?:, and|\.) its activated abilities can't be activated( unless they're mana abilities)?)?$/))) {
      return st({ kind: 'bonus', to: 'attached', power: 0, toughness: 0, keywords: ['cantAttack', 'cantBlock', 'cantCrew', ...(/activated/.test(s) ? [m[2] ? 'noActivateNonMana' : 'noActivate'] : [])] });
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Costs
  // -------------------------------------------------------------------------
  function cost(p, c) {
    let m;
    if ((m = p.match(new RegExp(`^mill ${N} cards?$`)))) { if (c.millCards) return false; c.millCards = num(m[1]); return true; }
    if (p === 'exert ~') { c.exertThis = true; return true; }
    if (p === '{q}') { c.untapThis = true; return true; }
    return false;
  }

  // -------------------------------------------------------------------------
  // Conditions, amounts and nouns
  // -------------------------------------------------------------------------
  const PARTS = { "urza's mine": 'Mine', "urza's power-plant": 'Power-Plant', "urza's tower": 'Tower' };
  function whether(text, env = {}) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^you control an (urza's [a-z-]+)((?:,? and an urza's [a-z-]+|, an urza's [a-z-]+)*)$/))) {
      const all = [m[1], ...[...m[2].matchAll(/urza's [a-z-]+/g)].map((x) => x[0])].map((x) => PARTS[x]);
      return all.every(Boolean) ? { k: 'and', all: all.map((x) => ({ k: 'count', q: query({ st: [x], ctl: 'you' }), min: 1 })) } : null;
    }
    if (/^you played a land this turn$/.test(s)) return { k: 'playedLand' };
    if (env.counted && (m = s.match(/^this ability has been activated (four) or more times this turn$/))) return { k: 'resolvedNth', n: 4, orMore: true };
    if (env.counted && (m = s.match(/^this is the (first|second|third|fourth) time this ability has resolved this turn$/))) return { k: 'resolvedNth', n: { first: 1, second: 2, third: 3, fourth: 4 }[m[1]] };
    if ((m = s.match(/^(it|that creature|that permanent)'s (power|toughness|mana value) is (less than or equal to|greater than or equal to|less than|greater than) (.+)$/)) || (m = s.match(/^(its) (power|toughness|mana value) is (less than or equal to|greater than or equal to|less than|greater than) (.+)$/))) {
      const of = /^(?:chosen\d|subject|self)$/.test(env.it ?? '') ? env.it : null;
      if (!of || env.itKind === 'player') return null;
      const a = { n: m[2] === 'mana value' ? 'mv' : m[2], of };
      const b = amount(m[4], env);
      if (!b) return null;
      return m[3].startsWith('less') ? { k: 'more', a: b, b: a, ...(/equal/.test(m[3]) ? { eq: true } : {}) } : { k: 'more', a, b, ...(/equal/.test(m[3]) ? { eq: true } : {}) };
    }
    return null;
  }

  function howMuch(text, env = {}) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^(?:its|that (?:spell|permanent|creature|card)'s) mana value$/)) && !env.trigger && env.targets?.length === 1 && env.it !== 'self') return { n: 'mv', of: 'chosen0' };
    if ((m = s.match(/^(?:that (?:creature|permanent)|it)'s (power|toughness|mana value)$/)) && env.trigger && env.it === 'subject' && !env.targets?.length) return { n: m[1] === 'mana value' ? 'mv' : m[1], of: 'subject' };
    if ((m = s.match(/^the number of counters on (?:~|it|her|him)$/)) && env.it === 'self') return { n: 'countersOn', name: 'any', of: 'self' };
    if ((m = s.match(/^(\d+) plus (.+)$/))) { const a = amount(m[2], env); return a && { n: 'plus', a, plus: Number(m[1]) }; }
    return null;
  }

  // -------------------------------------------------------------------------
  // Tokens that are not creatures
  // -------------------------------------------------------------------------
  const TITLE = t.rules.title;
  /** "a tapped colorless artifact token named lotus with "..."" */
  function token(text, env) {
    const s = t.A.stash(text);
    const m = s.match(new RegExp(`^(${N}|x|that many)? ?(tapped )?(?:(white|blue|black|red|green|colorless) )?((?:snow |planet |artifact |land |enchantment )*)tokens?(?: named ([a-z' -]+?))? with ((?:«\\d+»(?:,? and |, )?)+)$`));
    if (!m) return null;
    const [, count, , tapped, color, kinds, name, quotes] = m;
    void count;
    const words = kinds.trim().split(' ');
    if (!words.includes('artifact') && !words.includes('land')) return null;
    const said = [...t.A.requote(quotes).matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('\n');
    const abilities = t.nested({ name: 'This token' }, { cardTypes: [words.includes('land') ? 'land' : 'artifact'], supertypes: [], subtypes: [], manaCost: null, keywords: [] }, said);
    const own = abilities && t.rules.abilitiesOf(abilities, said);
    if (!own) return null;
    const n = m[2] ? num(m[2]) : m[1] === 'x' ? null : 1;
    if (!n) return null;
    void env;
    return { count: n, power: 0, toughness: 0, noncreature: true, ...(words.includes('artifact') ? { artifact: true } : {}), ...(words.includes('land') ? { land: true } : {}), ...(words.includes('snow') ? { snow: true } : {}), colors: color && color !== 'colorless' ? [COLORS[color]] : [], subtypes: words.includes('planet') ? ['Planet'] : [], ...(name ? { name: TITLE(name) } : {}), ...(tapped ? { tapped: true } : {}), abilities: own };
  }

  // -------------------------------------------------------------------------
  // Clauses
  // -------------------------------------------------------------------------
  function clause(text, env) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^create (.+)$/))) { const x = token(m[1], env); if (x) return [{ kind: 'createTokens', ...x }]; }
    if ((m = s.match(/^(that player|target player|target opponent|you|each player|each opponent|they) loses? all unspent mana$/))) {
      const who = m[1] === 'they' ? null : t.player(m[1], env);
      return who ? [{ kind: 'emptyMana', player: who }] : null;
    }
    // Mana later.
    if ((m = s.match(/^at the beginning of your next (first )?main phase(?: this turn)?, (.+)$/)) || (m = s.match(/^((?:you )?add .+)()? at the beginning of your next main phase(?: this turn)?$/))) {
      const first = m[1] === 'first ';
      const what = m[2] ?? m[1];
      let x;
      let inner = what;
      const w = what.match(/^(.+?), where x is (.+)$/) ?? (/^(?:you may )?add an amount of (\{[wubrgc]\}) equal to (.+)$/.test(what) ? (() => { const k = what.match(/^((?:you may )?)add an amount of (\{[wubrgc]\}) equal to (.+)$/); return [0, `${k[1]}add x ${k[2]}`, k[3]]; })() : null);
      if (w) { x = amount(w[2], env); if (!x) return null; inner = w[1]; }
      const e2 = { ...env, targets: [], hasX: !!x, it: undefined, trigger: true };
      const e = effects(inner, e2);
      if (!e || e2.targets.length) return null;
      return [{ kind: 'delay', effects: e, at: first ? 'yourFirstMain' : 'yourMain', ...(x ? { fix: x } : {}) }];
    }
    // "The next spell you cast this turn has affinity for artifacts."
    if ((m = s.match(/^the next (?:(.+) )?spell you cast this turn has affinity for ([a-z ]+)$/))) {
      const q = m[1] ? noun(`${m[1]} spell`, { zone: 'stack' }) : {};
      const w = noun(m[2]);
      if (!q || !w) return null;
      delete q.z;
      return [{ kind: 'emblem', text: t.pretty(s, { cardName: env.cardName ?? 'This' }), until: 'endOfTurn', static: [{ kind: 'costLess', q: query(q), n: 1, who: 'you', per: { n: 'count', q: query({ ...w, ctl: 'you' }) }, next: true }] }];
    }
    // The spell of a "whenever you cast" trigger becomes a better permanent.
    if (env.trigger && env.on === 'cast' && (m = s.match(new RegExp(`^(?:that creature|it) enters with ${N} additional \\+1/\\+1 counters? on it(?:, where x is (.+))?$`))) ) return [{ kind: 'spellEnters', plus1: num(m[1]) }];
    if (env.trigger && env.on === 'cast' && (m = s.match(/^(?:that creature|it) enters with x additional \+1\/\+1 counters on it, where x is (.+)$/))) { const per = amount(m[1], env); return per && [{ kind: 'spellEnters', plus1: 1, per }]; }
    if (env.trigger && env.on === 'cast' && env.it === 'subject' && /^counter that spell$/.test(s)) return [{ kind: 'counterSpell', target: 'subject' }];
    return null;
  }

  /** Texts of several sentences. */
  function wholes(text, env) {
    const s = text.trim().replace(/\.$/, '');
    let m;
    // "When you next cast a creature spell this turn, ..."
    if ((m = s.match(/^(?:(.+?)\. )?(when you next cast (an? .+? spell|a spell) this turn, (.+))$/))) {
      const first = m[1] ? effects(m[1], env) : [];
      const tr = first && trigger(`whenever you cast ${m[3]}, ${m[4]}`, [], { cardName: env.cardName });
      if (!tr || tr.length !== 1 || /"self"/.test(JSON.stringify(tr[0].effects))) return null;
      return [...first, { kind: 'emblem', text: t.pretty(m[2], { cardName: env.cardName ?? 'This' }), until: 'endOfTurn', triggers: [{ ...tr[0], onlyNext: true }] }];
    }
    // "If this is the second time this ability has resolved this turn, ..."
    if (/time this ability has resolved this turn|if this ability has been activated four or more times this turn/.test(s) && !env.counted) {
      const inner = { ...env, counted: true };
      const plain = s.replace(/\bif it's the (first|second|third|fourth) time\b/g, 'if this is the $1 time this ability has resolved this turn')
        .replace(/([^.]+?) if this is the first time this ability has resolved this turn(?=\.|$)/, 'if this is the first time this ability has resolved this turn, $1');
      const e = effects(plain, inner);
      if (!e || !JSON.stringify(e).includes('"resolvedNth"')) return null;
      Object.assign(env, inner, { counted: undefined });
      delete env.counted;
      return [{ kind: 'noteResolved', key: String(s.length) }, ...e];
    }
    return null;
  }

  /** "For each color among permanents you control, add one mana of that color." */
  function production(body, env, sets) {
    let m;
    if ((m = body.match(/^for each color among (.+? you control), add one mana of that color$/))) {
      const q = noun(m[1]);
      return q && [{ colors: [], from: { who: 'you', q: query(q), ofColors: true, colorsOnly: true, every: true } }];
    }
    // "Choose a color of a permanent you control": only those can be added.
    if (/^choose a color of a permanent you control\. add one mana of that color$/.test(body)) return sets('one mana of any color among permanents you control', env);
    if (/^choose a color of a card in your graveyard\. add one mana of that color$/.test(body)) return sets('one mana of any color among cards in your graveyard', env);
    if (!(m = body.match(/^choose a color\. add (one mana|an amount of mana) of that color (for each|equal to) (.+)$/)) || (m[1] === 'one mana') !== (m[2] === 'for each')) return null;
    if (/^your devotion to that color$/.test(m[3])) return FIVE.map((c) => ({ colors: [c], per: { n: 'devotion', c: [c] } }));
    if (/\bthat color\b|\. /.test(m[3])) return null;
    const per = m[2] === 'for each' ? t.each(m[3], env) : amount(m[3], env);
    return per && FIVE.map((c) => ({ colors: [c], per }));
  }
  void condition;
  return { reword, line, cost, condition: whether, amount: howMuch, clause, effects: wholes, production };
}
