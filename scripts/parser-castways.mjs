// Card text about how, when or for what cost a card is cast: alternative and additional costs, casting
// from other zones, face-down cards, and copies of spells. Used by card-parser.mjs.

const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const MANA = '((?:\\{(?:\\d+|[wubrgcx]|[wubrg]/[wubrg])\\})+)';
const FIXED = '((?:\\{(?:\\d+|[wubrgc]|[wubrg]/[wubrg])\\})+)';
const query = (o) => `q:${JSON.stringify(o)}`;
const UNBLOCKED = query({ t: ['creature'], unb: true, ctl: 'you' });

/** `tools` are the general parser's own functions. */
export function makeWays(tools) {
  const { noun, num, N, effects, modeOf, trigger, singular, condition, each, amount } = tools;
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const up = (s) => s.replace(/\{([a-z\d/]+)\}/g, (x) => x.toUpperCase());
  const cast = (def) => (def.cast ??= {});
  const way = (def, w) => { (cast(def).ways ??= []).push(w); return true; };
  const extra = (def, x) => { (cast(def).extras ??= []).push(x); return true; };
  const trig = (def, t) => { (def.triggers ??= []).push(t); return true; };
  const fresh = (env) => ({ ...env, targets: [], it: undefined, itKind: undefined, who: undefined, many: undefined });

  // -------------------------------------------------------------------------
  // Costs
  // -------------------------------------------------------------------------

  /** One cost that is not mana: part of an ability cost, or null. */
  function payOne(s) {
    let m;
    const take = (from, verb, q, count, rest = {}) => ({ take: [{ from, do: verb, q: query(q), count, ...rest, text: cap(up(s)) }] });
    const count = (w) => (w === 'another' ? { n: 1, oth: true } : w === 'x' ? { n: 1, x: true } : { n: num(w) });
    const NX = `(another|x|${N.slice(1, -1)})`;
    if ((m = s.match(/^pay (\d+) life$/))) return { life: Number(m[1]) };
    if (s === 'pay x life') return { lifeX: true };
    if ((m = s.match(new RegExp(`^sacrifice ${NX} (.+?)(?: you control)?$`)))) {
      const c = count(m[1]); const q = noun(m[2]);
      return q && !q.ctl ? take('battlefield', 'sacrifice', { ...q, ...(c.oth ? { oth: true } : {}) }, c.n, c.x ? { x: true } : {}) : null;
    }
    if ((m = s.match(new RegExp(`^discard ${NX} (.*?)cards?( at random)?$`)))) {
      const c = count(m[1]); const q = m[2] ? noun(`${m[2].trim()} card`, { zone: 'card' }) : {};
      return q ? take('hand', 'discard', q, c.n, { ...(c.x ? { x: true } : {}), ...(m[3] ? { random: true } : {}) }) : null;
    }
    if ((m = s.match(new RegExp(`^exile ${NX} (?:other )?(.*?)cards? from your (graveyard|hand)$`)))) {
      const c = count(m[1]); const q = m[2] ? noun(`${m[2].trim()} card`, { zone: 'card' }) : {};
      return q ? take(m[3], 'exile', q, c.n, c.x ? { x: true } : {}) : null;
    }
    if ((m = s.match(new RegExp(`^exile ${NX} (.+?) you control$`)))) { const c = count(m[1]); const q = noun(m[2]); return q ? take('battlefield', 'exile', { ...q, ...(c.oth ? { oth: true } : {}) }, c.n, c.x ? { x: true } : {}) : null; }
    if ((m = s.match(new RegExp(`^return ${NX} (.+?) you control to (?:its|their) owner's hand$`)))) { const c = count(m[1]); const q = noun(m[2]); return q ? take('battlefield', 'bounce', { ...q, ...(c.oth ? { oth: true } : {}) }, c.n, c.x ? { x: true } : {}) : null; }
    if ((m = s.match(new RegExp(`^tap ${NX} untapped (.+?) you control$`)))) { const c = count(m[1]); const q = noun(m[2]); return q ? take('battlefield', 'tap', { ...q, tap: false }, c.n, c.x ? { x: true } : {}) : null; }
    if ((m = s.match(new RegExp(`^reveal ${N} (.+?) cards? (?:from|in) your hand$`)))) { const q = noun(`${m[2]} card`, { zone: 'card' }); return q ? take('hand', 'reveal', q, num(m[1])) : null; }
    if ((m = s.match(/^collect evidence (\d+)$/))) return { take: [{ from: 'graveyard', do: 'exile', q: query({}), count: 1, mv: Number(m[1]), text: `Exile cards with total mana value ${m[1]} or more from your graveyard` }] };
    if ((m = s.match(/^behold an? ([a-z' -]+)$/)) && singular.has(m[1])) return { take: [{ from: 'behold', do: 'reveal', q: query({ st: [singular.get(m[1])] }), count: 1, text: `Choose ${/^[aeiou]/.test(m[1]) ? 'an' : 'a'} ${cap(m[1])} you control or reveal one from your hand` }] };
    if ((m = s.match(/^blight (\d+)$/))) return { take: [{ from: 'battlefield', do: 'blight', q: query({ t: ['creature'] }), count: 1, n: Number(m[1]), text: `Put ${m[1] === '1' ? 'a -1/-1 counter' : `${m[1]} -1/-1 counters`} on a creature you control` }] };
    if (/^put a -1\/-1 counter on a creature you control$/.test(s)) return { take: [{ from: 'battlefield', do: 'blight', q: query({ t: ['creature'] }), count: 1, n: 1, text: 'Put a -1/-1 counter on a creature you control' }] };
    return null;
  }

  /** "{2}{B}, pay 2 life" or "pay {1} and return a basic land you control to its owner's hand". */
  function costs(text) {
    let mana;
    let pay;
    for (const p of text.replace(/\.$/, '').split(/, (?:and )?| and (?=(?:pay|sacrifice|discard|exile|return|tap|reveal)\b)|(?<=\}) and (?=[a-z])/)) {
      const m = p.match(new RegExp(`^(?:pay )?${MANA}$`));
      if (m) { if (mana !== undefined) return null; mana = up(m[1]); continue; }
      const one = payOne(p.trim());
      if (!one) return null;
      if ((pay?.life && one.life) || (pay?.lifeX && one.lifeX)) return null;
      pay = { ...pay, ...one, ...(pay?.take || one.take ? { take: [...(pay?.take ?? []), ...(one.take ?? [])] } : {}) };
    }
    return { ...(mana !== undefined ? { cost: mana } : {}), ...(pay ? { pay } : {}) };
  }
  /** After a keyword: " {2}{B}" or "—{2}{B}, pay 2 life". A missing mana part means none is paid. */
  const after = (rest) => { const c = costs(rest.replace(/^(?: |—|- )/, '').trim()); return c && { cost: c.cost ?? '', ...(c.pay ? { pay: c.pay } : {}) }; };
  const usesX = (c) => /"x":true|"lifeX":true|\{X\}/.test(JSON.stringify(c));

  // -------------------------------------------------------------------------
  // Conditions and amounts
  // -------------------------------------------------------------------------
  const IT = "(?:~|it|he|she|they|this spell|that spell)";
  const OPTIONS = [
    [new RegExp(`^${IT} (?:was|were) kicked$`), 'Kicker'], [new RegExp(`^${IT} was bargained$`), 'Bargain'], [new RegExp(`^${IT}'s bargained$`), 'Bargain'], [/^the gift was promised$/, 'Gift'],
    [new RegExp(`^${IT} was cast using teamwork$`), 'Teamwork'], [/^evidence was collected$/, 'Collect evidence'], [/^(?:this spell's|the|its) additional cost was paid$/, 'Additional cost'],
    [/^an? [a-z]+ was beheld$/, 'Behold'],
  ];
  const optionName = (s) => OPTIONS.find(([re]) => re.test(s))?.[1];

  function wayCondition(s, env = {}) {
    let m;
    if (new RegExp(`^${IT} (?:wasn't|weren't) `).test(s) || s === "the gift wasn't promised") { const c = wayCondition(s.replace(/wasn't/, 'was').replace(/weren't/, 'were')); return c && { k: 'not', c }; }
    const opt = optionName(s);
    if (opt) return opt === 'Kicker' ? { k: 'kicked' } : { k: 'used', name: opt };
    if ((m = s.match(new RegExp(`^${IT} was kicked with its ${FIXED} kicker$`)))) return { k: 'used', name: `Kicker ${up(m[1])}` };
    if (new RegExp(`^${IT} was kicked twice$`).test(s)) return { k: 'used', name: 'Multikicker', min: 2 };
    if ((m = s.match(/^(?:~'s|its|his|her|their|this spell's) (sneak|surge|prowl|madness|warp|mayhem|emerge|freerunning|escape|foretell|bestow) cost was paid$/))) return { k: 'used', name: { foretell: 'Foretold' }[m[1]] ?? cap(m[1]) };
    if (new RegExp(`^${IT} (?:was|were) cast using web-slinging$`).test(s)) return { k: 'used', name: 'Web-slinging' };
    if (new RegExp(`^${IT} was foretold$`).test(s)) return { k: 'used', name: 'Foretold' };
    if (new RegExp(`^${IT} escaped$`).test(s)) return { k: 'used', name: 'Escape' };
    if ((m = s.match(/^at least three (white|blue|black|red|green) mana was spent to cast (?:it|~|this spell)$/))) return { k: 'spent', c: COLORS[m[1]], min: 3 };
    if ((m = s.match(/^((?:\{[wubrg]\})+) was spent to cast (?:it|~|this spell)$/))) {
      const all = [...m[1].toUpperCase().matchAll(/\{(.)\}/g)].map((x) => x[1]);
      return all.every((c) => c === all[0]) ? { k: 'spent', c: all[0], min: all.length } : null;
    }
    if ((m = s.match(new RegExp(`^(?:you cast ${IT}|${IT} was cast)(?: from (your hand|a graveyard|your graveyard|exile))?$`)))) return { k: 'castFrom', zone: !m[1] ? 'any' : /hand/.test(m[1]) ? 'hand' : /exile/.test(m[1]) ? 'exile' : 'graveyard' };
    if (/^you've cast another spell this turn$/.test(s)) return env.trigger ? null : { k: 'castCount', min: env.targets ? 2 : 1 };
    if (/^a creature is attacking you$/.test(s)) return { k: 'count', q: query({ t: ['creature'], atk: true, ctl: 'opp' }), min: 1 };
    return null;
  }

  function wayEach(s) {
    if (new RegExp(`^time ${IT} was kicked$`).test(s)) return { n: 'used', name: 'Multikicker' };
    if (/^color of mana spent to cast (?:it|~|this spell)$/.test(s)) return { n: 'spent', c: 'colors' };
    return null;
  }
  function wayAmount(s) {
    let m;
    if (new RegExp(`^the number of times ${IT} was kicked$`).test(s)) return { n: 'used', name: 'Multikicker' };
    if (/^the number of colors of mana spent to cast (?:it|~|this spell)$/.test(s)) return { n: 'spent', c: 'colors' };
    if (/^the amount of mana spent to cast (?:it|~|this spell)$/.test(s)) return { n: 'spent' };
    if ((m = s.match(/^the (greatest|total) power (?:among|of) (.+)$/))) { const q = noun(m[2]); return q ? { n: m[1] === 'total' ? 'total' : 'greatest', of: 'power', q: query(q) } : null; }
    return null;
  }

  // -------------------------------------------------------------------------
  // Events and clauses
  // -------------------------------------------------------------------------
  function wayEvent(s) {
    if (s === '~ is turned face up') return [{ on: 'turnedUp', who: 'self', it: 'self' }];
    if (s === '~ enters or is turned face up') return [{ on: 'enters', who: 'self', it: 'self' }, { on: 'turnedUp', who: 'self', it: 'self' }];
    if (s === '~ or enchanted creature attacks') return [{ on: 'attacks', who: 'self', it: 'self' }, { on: 'attacks', who: 'attachedTo', it: 'subject' }];
    if (s === '~ or enchanted creature deals combat damage to a player') return [{ on: 'combatDamagePlayer', who: 'self', it: 'self', eventPlayer: 'triggerPlayer', eventAmount: true }, { on: 'combatDamagePlayer', who: 'attachedTo', it: 'subject', eventPlayer: 'triggerPlayer', eventAmount: true }];
    if (s === 'you cast this spell') return [{ on: 'cast', who: 'self', onStack: true }];
    const m = s.match(/^(an?|another) (.+?) is turned face up$/);
    if (m) { const q = noun((m[1] === 'another' ? 'other ' : '') + m[2]); return q ? [{ on: 'turnedUp', who: query(q), it: 'subject' }] : null; }
    return null;
  }

  /** "That creature" is then what was put onto the battlefield face down. */
  function faceDowns(env, effs) { env.it = 'mem'; env.itKind = 'perm'; return effs; }

  function wayClause(s, env) {
    let m;
    if ((m = s.match(new RegExp(`^(manifest|cloak) the top (?:card|${N} cards) of your library$`)))) return faceDowns(env, [{ kind: 'manifest', count: m[2] ? num(m[2]) : 1, ...(m[1] === 'cloak' ? { cloak: true } : {}) }]);
    if ((m = s.match(/^copy target (.*?spell)$/)) && !env.targets.length) {
      const q = noun(m[1], { zone: 'stack' });
      if (!q || !/^(?:instant|sorcery|instant or sorcery) spell(?: you control| you don't control)?$/.test(m[1])) return null;
      env.targets.push(query(q));
      env.it = undefined;
      return [{ kind: 'copySpell', target: 'chosen0', retarget: true }];
    }
    if (s === 'manifest dread, then attach ~ to that creature' && env.permanent) return faceDowns(env, [{ kind: 'manifest', count: 1, dread: true, attach: true }]);
    if (s === 'manifest dread') return faceDowns(env, [{ kind: 'manifest', count: 1, dread: true }]);
    if (s === 'manifest dread twice') return faceDowns(env, [{ kind: 'manifest', count: 1, dread: true }, { kind: 'manifest', count: 1, dread: true }]);
    if ((m = s.match(/^discover (\d+)$/))) return [{ kind: 'cascade', discover: Number(m[1]) }];
    if (s === 'counter that spell' && env.itKind === 'spell' && env.it === 'chosen0') return [{ kind: 'counterSpell', target: 'chosen0' }];
    if (env.onStack && /^copy (?:it|this spell)$/.test(s)) return [{ kind: 'copySpell', target: 'this', retarget: true }];
    return null;
  }

  /** Whole effects that need their context. */
  function wayEffects(s, env) {
    let m;
    if ((m = s.match(/^sacrifice (?:~|it) unless (.+)$/)) && env.permanent && !env.selfGone && !/^you /.test(m[1])) {
      const c = wayCondition(m[1]);
      return c ? [{ kind: 'cond', if: { k: 'not', c }, effects: [{ kind: 'sacrifice', target: 'self' }] }] : null;
    }
    if (env.onStack && (m = s.match(/^(you may )?copy (?:it|this spell)(?: for each (.+?))?(?:\. you may choose (?:a )?new targets? for the cop(?:y|ies))?$/))) {
      const per = m[2] ? each(m[2]) : undefined;
      if (m[2] && !per) return null;
      const copy = [{ kind: 'copySpell', target: 'this', retarget: true, ...(per ? { per } : {}) }];
      return m[1] ? [{ kind: 'may', prompt: 'Copy this spell?', effects: copy }] : copy;
    }
    if ((m = s.match(/^(copy target .*?spell(?: you control)?)\. you may choose new targets for the copy(?:\. (.+))?$/))) {
      const copy = wayClause(m[1], env);
      const more = copy && m[2] ? effects(m[2], env) : [];
      return copy && more ? [...copy, ...more] : null;
    }
    // "~ deals 3 damage to any target. If ..., it deals 5 damage instead": the same with another number.
    if ((m = s.match(/^((?:.+ )?deals )(\d+)( damage to [^.]+)\. if ([^,]+), (?:it|~|this spell) deals (\d+) damage(?: to (?:that (?:creature|permanent|player|creature or planeswalker|permanent or player)|it))? instead$/))) {
      const c = conditionAfter(m[1] + m[2] + m[3], m[4], env);
      const before = JSON.stringify(env);
      const first = c && effects(m[1] + m[2] + m[3], env);
      const more = first && effects(m[1] + m[5] + m[3], JSON.parse(before));
      return more ? [{ kind: 'cond', if: c, effects: more, otherwise: first }] : null;
    }
    // "A. If it was kicked, instead B" / "... B instead": B takes the place of A and may speak of A's target.
    if ((m = s.match(/^([^.]+)\. if ([^,]+), (instead )?(.+?)( instead)?$/)) && !!m[3] !== !!m[5]) {
      const c = conditionAfter(m[1], m[2], env);
      if (!c || /\binstead\b/.test(m[4]) || /\btarget\b/.test(m[4])) return null;
      const first = effects(m[1], env);
      const slots = env.targets.length;
      const alt = first && effects(m[4], env);
      return alt && env.targets.length === slots ? [{ kind: 'cond', if: c, effects: alt, otherwise: first }] : null;
    }
    return null;
  }

  /** A condition on "it" or "that creature" is about what the sentence before it spoke of. */
  function conditionAfter(sentence, text, env) {
    if (!/^(?:it\b|that )/.test(text)) return condition(text, env);
    const probe = JSON.parse(JSON.stringify(env));
    return effects(sentence, probe) && condition(text, probe);
  }

  /**
   * A spell whose optional cost changes its targets: "A. If it was kicked, B", with a target of B's own, or
   * "... instead B". The paid version is a whole other set of targets and effects.
   */
  function spellText(line, env, def, base) {
    const s = line.replace(/\.$/, '');
    let m;
    if (!(m = s.match(/^(?:(.+?)\. )?if ([^,]+), (instead )?(.+?)( instead)?$/)) || !m[1] || env.targets.length) return null;
    const name = optionName(m[2]);
    if (!name || !/\btarget\b/.test(m[4]) || /\binstead\b/.test(m[4])) return null;
    const plain = fresh(env);
    const first = effects(m[1], plain);
    const paid = fresh(env);
    const other = first && (m[3] || m[5] ? effects(m[4], paid) : effects(`${m[1]}. ${m[4]}`, paid));
    if (!other || plain.upTo || paid.upTo || paid.targets.length > 3) return null;
    env.targets.push(...plain.targets);
    base.paidSpell = { name, spell: { targets: paid.targets.map((kind) => ({ for: 'spell', kind })), effects: other } };
    return first;
  }

  // -------------------------------------------------------------------------
  // Lines and keywords
  // -------------------------------------------------------------------------

  /** Card text before it is read line by line. */
  function prepare(lines, base) {
    // "If ..., ... instead" on a line of its own changes what the line before it does.
    if (base.spell) lines = lines.reduce((out, l) => { if (out.length && /^if [^,]+, (?:instead .+|.+ instead\.)$/.test(l) && /^[^•+].*\.$/.test(out.at(-1)) && !/^(?:as an additional|this spell|you may cast|if )/.test(out.at(-1))) out[out.length - 1] += ` ${l}`; else out.push(l); return out; }, []);
    // A bestowed creature speaks of the creature it enchants.
    if (base.creature && lines.some((l) => /^bestow[ —]/.test(l))) base.attaches = true;
    if (lines.some((l) => /^cleave /.test(l))) {
      base.cleave = lines.filter((l) => !/^cleave /.test(l)).map((l) => l.replace(/\s*\[[^\]]*\]/g, '').replace(/^\s+/, ''));
      return lines.map((l) => l.replace(/[[\]]/g, ''));
    }
    return lines;
  }

  /** A keyword of this group within a list of keywords. True if understood, false if not (yet) known. */
  function keyword(p, def, base) {
    let m;
    const c = (re) => { const x = p.match(new RegExp(`^${re}((?: |—).+)$`)); return x ? after(x[1]) : undefined; };
    let k;
    if (p === 'cascade') return trig(def, { on: 'cast', who: 'self', text: 'Cascade', effects: [{ kind: 'cascade' }] });
    if (p === 'storm') return trig(def, { on: 'cast', who: 'self', text: 'Storm', effects: [{ kind: 'copySpell', target: 'this', retarget: true, per: { n: 'event' } }] });
    if (p === 'demonstrate') return trig(def, { on: 'cast', who: 'self', text: 'Demonstrate', effects: [{ kind: 'may', prompt: 'Copy this spell? Your opponent then copies it too.', effects: [{ kind: 'copySpell', target: 'this', retarget: true }, { kind: 'copySpell', target: 'this', retarget: true, who: 'opponent' }] }] });
    if (p === 'delve' && !def.cast?.help) { cast(def).help = 'delve'; return true; }
    if (p === 'rebound' && base.spell) { cast(def).rebound = true; return true; }
    if (p === 'retrace') return way(def, { name: 'Retrace', from: 'graveyard', pay: { take: [{ from: 'hand', do: 'discard', q: query({ t: ['land'] }), count: 1, text: 'Discard a land card' }] } });
    if (p === 'jump-start' && base.spell) return way(def, { name: 'Jump-start', from: 'graveyard', exile: true, pay: { take: [{ from: 'hand', do: 'discard', q: query({}), count: 1, text: 'Discard a card' }] } });
    if (p === 'bargain') return extra(def, { name: 'Bargain', pay: { take: [{ from: 'battlefield', do: 'sacrifice', q: query({ t: ['artifact', 'enchantment'] }), or: query({ tok: true }), count: 1, text: 'Sacrifice an artifact, enchantment or token' }] } });
    if ((m = p.match(/^casualty (\d+)$/))) {
      extra(def, { name: 'Casualty', pay: { take: [{ from: 'battlefield', do: 'sacrifice', q: query({ t: ['creature'], pmin: Number(m[1]) }), count: 1, text: `Sacrifice a creature with power ${m[1]} or greater` }] } });
      return trig(def, { on: 'cast', who: 'self', if: { k: 'used', name: 'Casualty' }, text: 'Casualty: copy this spell', effects: [{ kind: 'copySpell', target: 'this', retarget: true }] });
    }
    if (p === 'conspire' && base.colors.length) {
      extra(def, { name: 'Conspire', pay: { take: [{ from: 'battlefield', do: 'tap', q: query({ t: ['creature'], c: base.colors, tap: false }), count: 2, text: 'Tap two creatures that share a colour with this spell' }] } });
      return trig(def, { on: 'cast', who: 'self', if: { k: 'used', name: 'Conspire' }, text: 'Conspire: copy this spell', effects: [{ kind: 'copySpell', target: 'this', retarget: true }] });
    }
    if ((m = p.match(/^teamwork (\d+)$/))) return extra(def, { name: 'Teamwork', pay: { take: [{ from: 'battlefield', do: 'tap', q: query({ t: ['creature'], tap: false }), count: 1, power: Number(m[1]), text: `Tap creatures with total power ${m[1]} or more` }] } });
    if ((m = p.match(new RegExp(`^kicker ((?:\\{\\d+\\})?\\{c\\})$`)))) return extra(def, { name: 'Kicker', cost: up(m[1]) });
    if ((m = p.match(new RegExp(`^kicker ${FIXED} and/or ${FIXED}$`)))) { for (const x of [m[1], m[2]]) extra(def, { name: `Kicker ${up(x)}`, cost: up(x) }); base.kickers = true; return true; }
    if ((m = p.match(/^kicker—(.+)$/)) && (k = after(m[0].slice(6)))) return extra(def, { name: 'Kicker', ...k });
    if ((k = c('multikicker'))) return extra(def, { name: 'Multikicker', ...k, many: true });
    if ((k = c('replicate'))) {
      extra(def, { name: 'Replicate', ...k, many: true });
      return trig(def, { on: 'cast', who: 'self', if: { k: 'used', name: 'Replicate' }, text: 'Replicate', effects: [{ kind: 'copySpell', target: 'this', retarget: true, per: { n: 'used', name: 'Replicate' } }] });
    }
    if ((k = c('squad')) && !base.spell) {
      extra(def, { name: 'Squad', ...k, many: true });
      return trig(def, { on: 'enters', who: 'self', if: { k: 'used', name: 'Squad' }, text: 'Squad', effects: [{ kind: 'copyToken', of: 'self', count: 1, per: { n: 'used', name: 'Squad' } }] });
    }
    if ((k = c('offspring')) && base.creature) {
      extra(def, { name: 'Offspring', ...k });
      return trig(def, { on: 'enters', who: 'self', if: { k: 'used', name: 'Offspring' }, text: 'Offspring', effects: [{ kind: 'copyToken', of: 'self', count: 1, except: { power: 1, toughness: 1 } }] });
    }
    if ((k = c('entwine'))) { base.entwine = true; return extra(def, { name: 'Entwine', ...k }); }
    if ((m = p.match(new RegExp(`^escalate ${FIXED}$`)))) { base.escalate = up(m[1]); return true; }
    if ((m = p.match(/^buyback—(.+)$/)) && base.spell && (k = after(m[0].slice(7)))) return extra(def, { name: 'Buyback', ...k });
    if ((k = c('flashback')) && base.spell) return way(def, { name: 'Flashback', from: 'graveyard', exile: true, ...k });
    if ((k = c('harmonize')) && base.spell) {
      way(def, { name: 'Harmonize', from: 'graveyard', exile: true, ...k });
      return way(def, { name: 'Harmonize, tapping a creature', from: 'graveyard', exile: true, ...k, pay: { ...k.pay, take: [...(k.pay?.take ?? []), { from: 'battlefield', do: 'harmonize', q: query({ t: ['creature'], tap: false }), count: 1, text: 'Tap a creature; its power comes off the cost' }] } });
    }
    if ((k = c('escape'))) return way(def, { name: 'Escape', from: 'graveyard', ...k });
    if ((k = c('mayhem'))) return way(def, { name: 'Mayhem', from: 'graveyard', if: { k: 'discardedNow' }, ...k });
    if ((k = c('surge'))) return way(def, { name: 'Surge', if: { k: 'castCount', min: 1 }, ...k });
    if ((k = c('prowl')) && base.subtypes.length) return way(def, { name: 'Prowl', if: { k: 'hitBy', st: base.subtypes }, ...k });
    if ((k = c('freerunning'))) return way(def, { name: 'Freerunning', if: { k: 'hitBy', st: ['Assassin'] }, ...k });
    if ((k = c('warp')) && !base.spell) return way(def, { name: 'Warp', from: 'hand', ...k });
    if ((m = p.match(new RegExp(`^emerge( from artifact)? ${FIXED}$`)))) return way(def, { name: 'Emerge', cost: up(m[2]), pay: { take: [{ from: 'battlefield', do: 'emerge', q: query({ t: [m[1] ? 'artifact' : 'creature'] }), count: 1, text: `Sacrifice ${m[1] ? 'an artifact' : 'a creature'}; its mana value comes off the cost` }] } });
    if ((k = c('web-slinging'))) return way(def, { name: 'Web-slinging', ...k, pay: { take: [{ from: 'battlefield', do: 'bounce', q: query({ t: ['creature'], tap: true }), count: 1, text: 'Return a tapped creature you control to its owner\'s hand' }] } });
    if ((k = c('sneak'))) return way(def, { name: 'Sneak', timing: 'blocks', attacking: true, ...k, pay: { take: [{ from: 'battlefield', do: 'bounce', q: UNBLOCKED, count: 1, text: 'Return an unblocked attacker you control to its owner\'s hand' }] } });
    if ((m = p.match(new RegExp(`^(?:commander )?ninjutsu ${FIXED}$`))) && base.creature) {
      (def.activated ??= []).push({ name: 'Ninjutsu', cost: { mana: up(m[1]), take: [{ from: 'battlefield', do: 'bounce', q: UNBLOCKED, count: 1, text: 'Return an unblocked attacker you control to its owner\'s hand' }] }, zone: 'hand', effects: [{ kind: 'ninja' }] });
      return true;
    }
    if ((k = c('foretell'))) { cast(def).foretell = true; return way(def, { name: 'Foretold', aside: 'foretold', from: 'exile', ...k }); }
    if ((m = p.match(new RegExp(`^plot ${FIXED}$`)))) { cast(def).plot = up(m[1]); return way(def, { name: 'Plotted', aside: 'plotted', from: 'exile', cost: '', timing: 'sorcery' }); }
    if ((m = p.match(new RegExp(`^suspend (\\d+)—${FIXED}$`)))) { cast(def).suspend = { time: Number(m[1]), cost: up(m[2]) }; return true; }
    if ((m = p.match(new RegExp(`^suspend x—${MANA}\\. x can't be 0$`))) && /\{x\}/.test(m[1])) { cast(def).suspend = { time: 'x', cost: up(m[1]) }; return true; }
    if ((k = c('madness'))) { cast(def).madness = k; return true; }
    if ((k = c('(?:mega)?morph') ?? c('disguise')) && !base.spell && !/\{X\}/.test(k.cost)) { cast(def).morph = { ...k, ...(/^mega/.test(p) ? { mega: true } : {}), ...(/^disguise/.test(p) ? { ward: true } : {}) }; return true; }
    if ((m = p.match(new RegExp(`^bestow ${FIXED}$`))) && base.creature) { base.bestow = up(m[1]); return true; }
    if ((m = p.match(new RegExp(`^reconfigure ${FIXED}$`))) && base.creature && base.equipment) {
      (def.activated ??= []).push(
        { name: 'Reconfigure: attach', cost: { mana: up(m[1]) }, targets: [query({ t: ['creature'], ctl: 'you', oth: true })], effects: [{ kind: 'attach', target: 'chosen0' }, { kind: 'reconfigure' }], sorcery: true },
        { name: 'Reconfigure: unattach', cost: { mana: up(m[1]) }, effects: [{ kind: 'reconfigure', off: true }], sorcery: true, if: { k: 'attached' } },
      );
      return true;
    }
    if ((m = p.match(new RegExp(`^overload ${MANA}$`))) && base.spell) { base.overload = up(m[1]); return true; }
    if ((m = p.match(new RegExp(`^cleave ${MANA}$`))) && base.spell) { base.cleaveCost = up(m[1]); return true; }
    if ((m = p.match(new RegExp(`^awaken (\\d+)—${MANA}$`))) && base.spell) { base.awaken = { n: Number(m[1]), cost: up(m[2]) }; return true; }
    if (p === 'sunburst' && !def.entersCounters) { def.entersCounters = { ...(base.creature ? {} : { name: 'charge' }), count: 1, per: { n: 'spent', c: 'colors' } }; return true; }
    const gift = { 'gift a card': { kind: 'draw', player: 'opponent', count: 1 }, 'gift a food': { kind: 'namedToken', name: 'Food', count: 1, forPlayer: 'opponent' }, 'gift a treasure': { kind: 'namedToken', name: 'Treasure', count: 1, forPlayer: 'opponent' },
      'gift a tapped fish': { kind: 'createTokens', count: 1, power: 1, toughness: 1, colors: ['U'], subtypes: ['Fish'], tapped: true, forPlayer: 'opponent' }, 'gift an octopus': { kind: 'createTokens', count: 1, power: 8, toughness: 8, colors: ['U'], subtypes: ['Octopus'], forPlayer: 'opponent' } }[p];
    if (gift) {
      extra(def, { name: 'Gift' });
      if (base.spell) base.gift = gift;
      else trig(def, { on: 'enters', who: 'self', if: { k: 'used', name: 'Gift' }, text: 'Your opponent gets the gift', effects: [gift] });
      return true;
    }
    return false;
  }

  /**
   * A whole line. True when it has been dealt with, false when the card must be rejected, null when it is
   * not about casting. `next` hands out the lines that follow.
   */
  function line(bare, def, base, env, next) {
    let m;
    let k;
    // Costs may contain commas, which would otherwise split them into several keywords.
    if (/^(?:kicker|multikicker|replicate|squad|entwine|buyback|flashback|escape|mayhem|warp|madness|morph|megamorph|disguise|foretell|harmonize)—/.test(bare) || /^suspend x—/.test(bare)) return keyword(bare, def, base) || null;
    // Commanders do not exist in this game, so these never do anything.
    if (/^if you control a commander, you may cast this spell without paying its mana cost$/.test(bare) || /^when you cast this spell, copy it for each time you've cast your commander from the command zone this game(?:\. you may choose new targets for the copies)?$/.test(bare)) return true;
    if (/^when you cast this spell, /.test(bare)) { const t = trigger(bare, [], base); if (!t) return false; (def.triggers ??= []).push(...t); return true; }
    // Other costs instead of mana.
    if ((m = bare.match(/^(?:if (.+?), )?you may (.+) rather than pay this spell's mana cost$/))) {
      const c = m[1] ? condition(m[1], {}) : undefined;
      k = costs(m[2]);
      if (!k || (m[1] && !c) || usesX(k) !== false) return false;
      return way(def, { name: cap(up(m[2])), cost: '', ...k, ...(c ? { if: c } : {}) });
    }
    if ((m = bare.match(/^if (.+?), you may cast this spell without paying its mana cost$/))) { const c = condition(m[1], {}); return c ? way(def, { name: 'Free', cost: '', if: c }) : false; }
    // Additional costs.
    if ((m = bare.match(/^as an additional cost to cast this spell, (you may )?(.+)$/))) {
      const either = !m[1] && m[2].match(/^(.+?) or (pay .+|sacrifice .+|discard .+)$/);
      if (either && !payOne(m[2])) {
        const [a, b] = [costs(either[1]), costs(either[2])];
        if (!a || !b || usesX([a, b]) || def.cast?.ways) return false;
        cast(def).mustWay = true;
        for (const [t, x] of [[either[1], a], [either[2], b]]) way(def, { name: cap(up(t)), ...(x.cost ? { plus: x.cost } : {}), ...(x.pay ? { pay: x.pay } : {}) });
        base.must = true;
        return true;
      }
      k = costs(m[2]);
      if (!k) return m[1] ? false : null;
      if (m[1]) {
        if (usesX(k)) return false;
        return extra(def, { name: /^collect/.test(m[2]) ? 'Collect evidence' : /^behold/.test(m[2]) ? 'Behold' : 'Additional cost', ...k });
      }
      if (k.cost || def.cast?.additional) return false;
      if (usesX(k)) { if (base.hasX) return false; base.hasX = env.hasX = true; }
      cast(def).additional = k.pay;
      return true;
    }
    // Timing.
    if ((m = bare.match(new RegExp(`^you may cast this spell as though it had flash if you pay ${FIXED} more to cast it$`)))) return way(def, { name: 'Flash', plus: up(m[1]), timing: 'instant' });
    if (/^you may cast this spell as though it had flash\. if you cast it any time a sorcery couldn't have been cast, the controller of the permanent it becomes sacrifices it at the beginning of the next cleanup step$/.test(bare)) return way(def, { name: 'Flash', timing: 'instant', brief: true });
    if ((m = bare.match(/^you may cast this spell as though it had flash if (.+)$/))) { const c = condition(m[1], {}); return c && !/"used"|kicked/.test(JSON.stringify(c)) ? way(def, { name: 'Flash', timing: 'instant', if: c }) : false; }
    // From other zones.
    if (bare === 'you may cast ~ from exile') return way(def, { name: 'From exile', from: 'exile' });
    if ((m = bare.match(/^you may cast ~ from your graveyard(?: by (.+?) (in addition to paying its other costs|rather than paying its mana cost))?(?: (?:if|as long as) (.+))?$/))) {
      const verbs = { paying: 'pay', discarding: 'discard', sacrificing: 'sacrifice', exiling: 'exile', returning: 'return', tapping: 'tap' };
      k = m[1] ? costs(m[1].replace(/\b(paying|discarding|sacrificing|exiling|returning|tapping)\b/g, (w) => verbs[w])) : {};
      const c = m[3] ? condition(m[3], {}) : undefined;
      if (!k || (m[3] && !c) || (/^in/.test(m[2] ?? '') && k.cost)) return false;
      if (/^rather/.test(m[2] ?? '')) k.cost ??= '';
      return way(def, { name: 'From graveyard', from: 'graveyard', ...k, ...(c ? { if: c } : {}) });
    }
    // Price.
    if ((m = bare.match(/^this spell costs \{(\d+)\} less to cast if it targets an? (.+)$/))) {
      const q = / card/.test(m[2]) ? null : noun(m[2]);
      if (!q) return false;
      (cast(def).less ??= []).push({ n: Number(m[1]), aim: query(q) });
      base.aim = true;
      return true;
    }
    if ((m = bare.match(/^this spell costs \{(\d+)\} less to cast during your turn$/))) { (cast(def).less ??= []).push({ n: Number(m[1]), if: { k: 'yourTurn' } }); return true; }
    // Modes with prices.
    if (bare === 'spree' || bare === 'tiered') {
      if (env.targets.length) return false;
      const list = [];
      const prices = [];
      for (let l = next(); l !== undefined; l = next()) {
        const x = l.match(bare === 'spree' ? new RegExp(`^\\+ ${FIXED} — (.+)$`) : new RegExp(`^• (?:[a-z' ,!-]+ — )?${FIXED} — (.+)$`));
        const mode = x && modeOf(x[2], () => ({ targets: [], permanent: false, cardName: base.cardName, hasX: base.hasX }), base);
        if (!mode) return false;
        prices.push(up(x[1]).replace(/^\{0\}$/, ''));
        list.push({ ...mode, text: `${up(x[1])}: ${mode.text}` });
      }
      if (list.length < 2 || (bare === 'spree' && list.reduce((n, x) => n + (x.targets?.length ?? 0), 0) > 3)) return false;
      cast(def).modes = { min: 1, max: bare === 'spree' ? list.length : 1, list, costs: prices };
      return true;
    }
    if (/^choose one\. if you control a commander as you cast this spell, you may choose both instead$/.test(bare)) { base.noCommander = true; return null; }
    if ((m = bare.match(/^cast this spell only (.+)$/))) { const c = onlyWhen(m[1]); if (!c || def.cast?.only) return false; cast(def).only = c; return true; }
    if ((m = bare.match(/^choose one\. if ([^,]+), (?:choose|you may choose) (both|two|any number|one or both|one or more)(?: instead)?$/)) && optionName(m[1])) { base.modesPaid = [optionName(m[1]), m[2]]; return null; }
    if (/^if .+, it enters with /.test(bare) || /^if .+, ~ enters with /.test(bare) || /^~ (?:enters|escapes) with /.test(bare)) return enters(bare, def, base);
    return null;
  }

  const COMBAT = ['beginCombat', 'declareAttackers', 'declareBlockers', 'combatDamage', 'endCombat'];
  /** "Cast this spell only ..." */
  function onlyWhen(s) {
    let m;
    const mine = { k: 'yourTurn' };
    const theirs = { k: 'not', c: mine };
    const all = (...c) => ({ k: 'and', all: c });
    if (s === "during the declare attackers step and only if you've been attacked this step") return all({ k: 'during', steps: ['declareAttackers'] }, theirs, { k: 'count', q: query({ t: ['creature'], atk: true, ctl: 'opp' }), min: 1 });
    if (s === 'during your turn') return mine;
    if (s === "during an opponent's turn") return theirs;
    if ((m = s.match(/^during the declare (attackers|blockers) step( on an opponent's turn)?$/))) { const c = { k: 'during', steps: [m[1] === 'attackers' ? 'declareAttackers' : 'declareBlockers'], ...(m[1] === 'blockers' ? { blocked: true } : {}) }; return m[2] ? all(c, theirs) : c; }
    if ((m = s.match(/^during combat( on (?:your|an opponent's) turn)?( before blockers are declared| after blockers are declared)?$/))) {
      const c = { k: 'during', steps: COMBAT, ...(m[2] ? { blocked: / after /.test(m[2]) } : {}) };
      return m[1] ? all(c, / your /.test(m[1]) ? mine : theirs) : c;
    }
    if (s === 'before the combat damage step') return { k: 'during', steps: ['upkeep', 'draw', 'main1', 'beginCombat', 'declareAttackers', 'declareBlockers'] };
    if (s === 'after combat') return { k: 'during', steps: ['main2', 'end'] };
    if (s === 'before attackers are declared') return { k: 'during', steps: ['upkeep', 'main1', 'beginCombat'] };
    if (s === "during an opponent's turn, before attackers are declared") return all({ k: 'during', steps: ['upkeep', 'main1', 'beginCombat'] }, theirs);
    if (s === 'before blockers are declared' || s === 'before combat or during combat before blockers are declared') return { k: 'during', steps: ['upkeep', 'draw', 'main1', 'beginCombat', 'declareAttackers', 'declareBlockers'], blocked: false };
    if (s === "during an opponent's upkeep") return all({ k: 'during', steps: ['upkeep'] }, theirs);
    if (s === 'during your end step') return all({ k: 'during', steps: ['end'] }, mine);
    if ((m = s.match(/^if (.+)$/))) { const c = /named/.test(m[1]) ? null : condition(m[1], {}); return c && !/"used"|"kicked"|"castFrom"/.test(JSON.stringify(c)) ? c : null; }
    return null;
  }

  /** "Enters with counters" that depends on how it was cast. */
  function enters(bare, def, base) {
    let m = bare.match(/^if (.+?), (?:it|~) enters with (.+)$/);
    let cond;
    let what;
    if (m) { cond = wayCondition(m[1]); what = m[2]; } else if ((m = bare.match(/^~ escapes with (.+)$/))) { cond = { k: 'used', name: 'Escape' }; what = m[1]; } else if ((m = bare.match(/^~ enters with (.+?) if (.+)$/))) { cond = wayCondition(m[2]); what = m[1]; } else if ((m = bare.match(/^~ enters with (.+)$/))) what = m[1];
    if (/^a number of \+1\/\+1 counters on it equal to the amount of mana spent to cast it$/.test(what ?? '') && base.creature && !def.entersCounters) { def.entersCounters = { count: 1, per: { n: 'spent' } }; return true; }
    if ((/^if |^~ escapes| if /.test(bare) && !cond) || def.entersCounters) return null;
    if (cond?.k === 'kicked' && !base.kickers && !def.cast?.extras) return null;
    const c = what.match(new RegExp(`^${N} (\\+1/\\+1|charge|divinity|time|loyalty) counters? on it(?: for each (.+))?$`));
    if (!c) return null;
    const per = c[3] ? wayEach(c[3]) : undefined;
    if ((c[3] && !per) || (!cond && !per) || (c[2] === '+1/+1' && !base.creature)) return null;
    def.entersCounters = { ...(c[2] === '+1/+1' ? {} : { name: c[2] }), count: num(c[1]), ...(per ? { per } : {}), ...(cond ? { if: cond } : {}) };
    return true;
  }

  // -------------------------------------------------------------------------
  // Putting it together
  // -------------------------------------------------------------------------

  /** The spell once more with other words; null if that is not understood. */
  function again(lines, base, change) {
    const env = { targets: [], permanent: false, cardName: base.cardName, hasX: base.hasX };
    const out = [];
    for (const l of lines) { const e = effects(change(l), env); if (!e || env.upTo) return null; out.push(...e); }
    return out.length && env.targets.length <= 3 ? { targets: env.targets.map((kind) => ({ for: 'spell', kind })), effects: out } : null;
  }

  /** Finish a definition. Returns false when something about it does not add up. */
  function finish(def, base, spellLines) {
    if (base.overload) {
      const spell = again(spellLines, base, (l) => l.replace(/\btarget\b/g, 'each'));
      if (!spell || spell.targets.length || !spellLines.some((l) => /\btarget\b/.test(l))) return false;
      way(def, { name: 'Overload', cost: base.overload, spell });
    }
    if (base.cleave) {
      const spell = base.cleaveCost && again(base.cleave, base, (l) => l);
      if (!spell) return false;
      way(def, { name: 'Cleave', cost: base.cleaveCost, spell });
    }
    if (base.awaken) {
      const at = def.targets?.length ?? 0;
      if (at > 2 || def.cast?.modes || !def.spellEffects) return false;
      way(def, { name: 'Awaken', cost: base.awaken.cost, spell: { targets: [...(def.targets ?? []), { for: 'spell', kind: query({ t: ['land'], ctl: 'you' }) }], effects: [...def.spellEffects,
        { kind: 'addCounters', target: `chosen${at}`, count: base.awaken.n }, { kind: 'animate', target: `chosen${at}`, power: 0, toughness: 0, keywords: ['haste'], subtypes: ['Elemental'], duration: 'permanent' }] } });
    }
    if (base.bestow) {
      if (def.targets || (def.static ?? []).some((s) => s.kind === 'attachedCantAttackOrBlock')) return false;
      def.static = (def.static ?? []).map((s) => (s.kind === 'attachedPump' ? { kind: 'bonus', to: 'attached', power: s.power, toughness: s.toughness, ...(s.keywords ? { keywords: s.keywords } : {}) } : s));
      way(def, { name: 'Bestow', cost: base.bestow, as: { cardTypes: def.cardTypes.filter((t) => t !== 'creature'), subtypes: ['Aura'], targets: [{ for: 'spell', kind: query({ t: ['creature'] }) }] } });
    }
    if (base.gift) { def.spellEffects = [{ kind: 'cond', if: { k: 'used', name: 'Gift' }, effects: [base.gift] }, ...(def.spellEffects ?? [])]; if (def.cast.modes) return false; }
    /** The optional cost of that name; a plain kicker becomes one of them. */
    const option = (name) => {
      if (name === 'Kicker' && def.cast?.kicker) { extra(def, { name, cost: def.cast.kicker }); delete def.cast.kicker; }
      return def.cast?.extras?.find((x) => x.name === name);
    };
    if (base.paidSpell) {
      const o = option(base.paidSpell.name);
      if (!o) return false;
      o.spell = base.paidSpell.spell;
      if (base.gift) o.spell.effects = [base.gift, ...o.spell.effects];
    }
    const modes = def.cast?.modes;
    if (base.entwine) { if (!modes) return false; modes.paid = { name: 'Entwine', min: modes.list.length, max: modes.list.length }; }
    if (base.escalate) { if (!modes || modes.max === 1) return false; modes.each = base.escalate; }
    if (base.modesPaid) {
      const [name, how] = base.modesPaid;
      if (!modes || !option(name)) return false;
      const n = modes.list.length;
      modes.paid = { name, ...({ both: { min: 2, max: 2 }, two: { min: 2, max: 2 }, 'one or both': { min: 1, max: 2 } }[how] ?? { min: 1, max: n }) };
    }
    if (modes && modes.list.map((x) => x.targets?.length ?? 0).sort((a, b) => b - a).slice(0, Math.max(modes.max, modes.paid?.max ?? 0)).reduce((a, b) => a + b, 0) > 3 && (modes.paid || modes.each || modes.costs)) return false;
    if (base.must && (def.cast.ways.length !== 2 || def.cast.flashback || def.cast.alt)) return false;
    if (base.aim && !def.targets && !modes) return false;
    const names = (def.cast?.ways ?? []).map((w) => w.name);
    if (new Set(names).size !== names.length || new Set((def.cast?.extras ?? []).map((x) => x.name)).size !== (def.cast?.extras ?? []).length) return false;
    const all = JSON.stringify(def);
    for (const x of def.cast?.extras ?? []) {
      if (x.spell || x.name === 'Buyback' || modes?.paid?.name === x.name) continue;
      if (x.name === 'Kicker' ? !all.includes('{"k":"kicked"}') : !all.includes(`"used","name":"${x.name}"`)) return false;
    }
    // Every named cost a condition reads must exist.
    for (const m of all.matchAll(/"[kn]":"used","name":"([^"]+)"/g)) {
      if (![...(def.cast?.extras ?? []), ...(def.cast?.ways ?? [])].some((x) => x.name === m[1]) && !(m[1] === 'Madness' && def.cast?.madness)) return false;
    }
    if (all.includes('{"k":"kicked"}') && !def.cast?.kicker && !def.cast?.alt && !def.cast?.extras?.some((x) => /^(?:Kicker|Multikicker)/.test(x.name))) return false;
    if (all.includes('"n":"spent","c":"colors"')) cast(def).spend = 'colors';
    else {
      const want = [...all.matchAll(/"k":"spent","c":"(.)","min":(\d+)/g)].map((m) => `{${m[1]}}`.repeat(Number(m[2])));
      const uniq = [...new Set(want)];
      if (uniq.length) cast(def).spend = [...(uniq.length > 1 ? [uniq.join('')] : []), ...uniq];
    }
    return true;
  }

  return { payOne, prepare, keyword, line, finish, spellText, condition: wayCondition, each: wayEach, amount: wayAmount, event: wayEvent, clause: wayClause, effects: wayEffects };
}
