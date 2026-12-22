// More card text about Equipment and what wears it: keyword abilities granted to it, granted abilities that speak of the
// permanent granting them ("sacrifice Heartseeker"), and nouns that mix card types with subtypes. Used by parser-r2-mana.mjs.

const query = (o) => `q:${JSON.stringify(o)}`;

export function makeR2Gear(t) {
  const { num, N, rules } = t;

  // -------------------------------------------------------------------------
  // "An Artificer or artifact spell": card types and subtypes side by side
  // -------------------------------------------------------------------------
  const ONLY = new Set(['t', 'all', 'nt', 'st', 'nst', 'sup', 'nsup', 'c', 'nc', 'cl', 'mc', 'mono', 'hist', 'veh']);
  function union(text, { zone } = {}, noun) {
    let s = text.trim();
    let m;
    if (!/ or | and |\/| and\/or /.test(s) || /\b(?:with|that|named|whose|token)\b/.test(s)) return null;
    let who = '';
    if ((m = s.match(/ (you control|you don't control|an opponent controls|your opponents control)$/))) { who = m[0]; s = s.slice(0, m.index); }
    let lead = '';
    if ((m = s.match(/^((?:(?:another|other|nontoken|untapped|tapped|attacking) )+)/))) { lead = m[1]; s = s.slice(lead.length); }
    let tail = '';
    if (zone) { if (!(m = s.match(/ (spells?|cards?)$/))) return null; tail = m[0]; s = s.slice(0, m.index); }
    // "Ninja or Rogue creature" is left to the usual rules; here each part stands alone.
    const parts = s.split(/,? and\/or |,? or |,? and |, /).map((x) => x.trim()).filter(Boolean);
    if (parts.length < 2) return null;
    const any = [];
    for (const p of parts) {
      const q = noun(p + tail, { zone });
      if (!q || !Object.keys(q).length || Object.keys(q).some((k) => !ONLY.has(k) && k !== 'z')) return null;
      const { z, ...rest } = q;
      void z;
      any.push(rest);
    }
    const common = noun(`${lead}${zone ? tail.trim() : 'permanent'}${who}`, { zone });
    if (!common) return null;
    if (zone === 'card') delete common.t;
    // "Ninja and Rogue creatures": the last word is said of all of them.
    const last = any.at(-1);
    if (last.t && last.st && any.slice(0, -1).every((q) => Object.keys(q).length === 1 && q.st)) return { ...common, t: last.t, st: [...new Set(any.flatMap((q) => q.st))] };
    for (const k of ['t', 'st']) if (any.every((q) => Object.keys(q).length === 1 && q[k])) return { ...common, [k]: [...new Set(any.flatMap((q) => q[k]))] };
    return { ...common, any };
  }

  // -------------------------------------------------------------------------
  // Granted abilities
  // -------------------------------------------------------------------------
  const inner = { cardName: 'this permanent', creature: true, vehicle: false, spell: false, equipment: false, attaches: false, hasX: false };
  /** Quoted text with "§", the permanent that grants it. */
  function byGranter(text) {
    const line = text.trim();
    let made;
    const at = line.indexOf(': ');
    if (at > 0 && !/^(?:when|whenever|at) /.test(line)) {
      const parts = line.slice(0, at).split(', ');
      const own = parts.map((p) => p.match(/^(sacrifice|unattach|tap) §$/)?.[1] ?? null);
      if (!own.some(Boolean) && !/§/.test(line.slice(0, at))) {
        // Only the effect speaks of the granter: "Tap target creature. Return § to its owner's hand."
        const says = line.slice(at + 2).split('. ');
        const back = says.pop();
        if (!/^return § to its owner's hand$/.test(back) || !says.length || /§/.test(says.join())) return null;
        const a = t.activated(`${line.slice(0, at)}: ${says.join('. ')}`, inner)?.ability;
        if (!a || a.zone) return null;
        return { activated: [{ ...a, effects: [...a.effects, { kind: 'returnToHand', target: 'id:$by' }] }], named: true };
      }
      if (own.filter(Boolean).length !== 1 || parts.some((p, i) => !own[i] && /§/.test(p))) return null;
      const rest = parts.filter((_p, i) => !own[i]);
      const says = line.slice(at + 2).replace(/^it deals\b/, own.includes('unattach') ? '§ deals' : 'it deals');
      const read = /§/.test(says) ? spoken(says, (s) => t.activated(`${rest.length ? rest.join(', ') : '{0}'}: ${s}`, inner)) : t.activated(`${rest.length ? rest.join(', ') : '{0}'}: ${says}`, inner);
      const a = read?.ability;
      if (!a || a.zone) return null;
      a.cost = { ...a.cost, granter: { id: '$by', act: own.find(Boolean) } };
      if (!rest.length) delete a.cost.mana;
      a.name = t.pretty(line.slice(at + 2).replaceAll('§', 'its source'), inner).replace(/\.$/, '');
      made = { activated: [a] };
    } else {
      const m = line.match(/^(whenever .+?, )(?:you may )?sacrifice §\. (?:(?:when|if) you do), (.+)$/);
      const tr = m && !/§/.test(m[2]) && t.trigger(`${m[1]}you may draw a card. when you do, ${m[2]}`, [], inner);
      if (!tr || tr.length !== 1) return null;
      const json = JSON.stringify(tr[0]);
      const draw = '{"kind":"draw","player":"you","count":1}';
      if (json.split(draw).length !== 2) return null;
      const out = JSON.parse(json.replace(draw, '{"kind":"sacrifice","target":"id:$by"}').replace(/Draw a card(?=[?:])/, 'Sacrifice the permanent that grants this'));
      out.text = t.pretty(line.slice(m[1].length).replaceAll('§', 'its source'), inner);
      made = { triggers: [out] };
    }
    return { ...made, named: true };
  }
  /** Reads "§ deals ..." and "return § to ..." as if the card itself were meant, then points at the granter. */
  function spoken(says, read) {
    if (/~/.test(says)) return null;
    const a = read(says.replaceAll('§', '~'));
    if (!a?.ability) return null;
    const fix = (e) => {
      const x = JSON.parse(JSON.stringify(e).replaceAll('"self"', '"id:$by"'));
      if (x.kind === 'damage' && !x.from) x.from = 'id:$by';
      return x;
    };
    if (a.ability.effects.some((e) => !['damage', 'returnToHand', 'tap'].includes(e.kind) || (e.kind === 'returnToHand' && e.target !== 'self'))) return null;
    return { ability: { ...a.ability, effects: a.ability.effects.map(fix) } };
  }

  const LISTED = new RegExp(`^(?:prowess|mentor|myriad|melee|exalted|battle cry|training|undying|persist|(?:afflict|toxic|bushido|annihilator|afterlife|poisonous|rampage) \\d+|cumulative upkeep.+|equip (?:[a-z]+ )?(?:\\{\\d+\\})+)$`);
  /** Verb phrases the older rules leave out. */
  function verbs(text, said, base, had) {
    const s = text.trim();
    let m;
    if (/^(?:is|are) goaded$/.test(s)) return [{ kind: 'bonus', power: 0, toughness: 0, keywords: ['mustAttack'] }];
    if (/^(?:can't transform)$/.test(s)) return null;
    if (/^can attack as though (?:it|they) (?:didn't have|had no) defender$/.test(s)) return [{ kind: 'bonus', power: 0, toughness: 0, keywords: ['ignoresDefender'] }];
    if (!(m = s.match(/^(?:has|have) (.+)$/)) && !had) return null;
    const p = m ? m[1] : s;
    if ((m = p.match(/^<(\d+)>$/)) && /§/.test(said[Number(m[1])])) {
      const own = said[Number(m[1])].replace(/[.,]$/, '');
      const g = byGranter(own);
      return g && [{ kind: 'change', ...g, text: t.pretty(own.replaceAll('~', 'this creature').replaceAll('§', 'its source'), inner) }];
    }
    if ((m = p.match(/^<(\d+)>$/)) && LISTED.test(said[Number(m[1])].replace(/[.,]$/, ''))) return verbs(`has ${said[Number(m[1])].replace(/[.,]$/, '')}`, said, base, had);
    if ((m = p.match(/^<(\d+)>$/)) && /^equipped creature /.test(said[Number(m[1])])) {
      const own = said[Number(m[1])].replace(/[.,]$/, '');
      const st = t.staticLine(own, { ...inner, creature: false, equipment: true, attaches: true });
      return st?.length && st.every((x) => x.kind === 'bonus' && x.to === 'attached') ? [{ kind: 'change', statics: st, text: t.pretty(own, inner) }] : null;
    }
    if (!LISTED.test(p)) return null;
    if (p === 'prowess') return [{ kind: 'bonus', power: 0, toughness: 0, keywords: ['prowess'] }];
    if ((m = p.match(/^toxic (\d+)$/))) return [{ kind: 'change', addToxic: Number(m[1]) }];
    // Copies for each other opponent: there are none.
    if (p === 'myriad') return [{ kind: 'bonus', power: 0, toughness: 0 }];
    if (/^equip /.test(p)) { const e = rules.equip(p); return e?.length ? [{ kind: 'change', activated: e, text: cap(p) }] : null; }
    const def = t.nested({ name: 'This permanent', power: '1', toughness: '1' }, { cardTypes: ['creature'], supertypes: [], subtypes: [], manaCost: null, keywords: [], power: 1, toughness: 1 }, p);
    if (!def) return null;
    const own = Object.keys(def).filter((k) => !['cardTypes', 'supertypes', 'subtypes', 'manaCost', 'power', 'toughness', 'autoConverted', 'id', 'name', 'oracleText'].includes(k) && !(Array.isArray(def[k]) && !def[k].length));
    if (own.join() !== 'triggers') return null;
    void base;
    return [{ kind: 'change', triggers: def.triggers, text: cap(p) }];
  }
  const cap = (s) => s[0].toUpperCase() + s.slice(1);

  // -------------------------------------------------------------------------
  // Clauses
  // -------------------------------------------------------------------------
  function obj(s, env) {
    if (/^that (?:vehicle|mount|mount or vehicle)$/.test(s) && env.trigger && (env.on === 'crews' || env.on === 'saddles')) return 'subject';
    if (/^that equipment$/.test(s) && env.trigger && env.it === 'subject') return 'subject';
    return null;
  }
  const STAY = /^(?:it|him|her|that creature|~)$/;
  const mine = (env) => ({ it: env.it, itKind: env.itKind });
  const one = (text, env) => { const o = t.obj(text, env, { group: false }); return o && /^(?:chosen\d|self|subject|attachedTo|mem)$/.test(o) ? o : null; };
  const amtOf = (o) => (/^(?:self|subject|attachedTo|chosen[012])$/.test(o) ? o : null);
  const GEAR = /^(?:auras?|equipment|auras? (?:and|or) equipment)\b/;
  const LAND = { forest: 'G', island: 'U', swamp: 'B', mountain: 'R', plains: 'W' };

  function clause(text, env) {
    const s = text.trim();
    let m;
    if (env.trigger && env.on === 'cast' && env.it === 'subject' && !env.targets.length && /^counter that spell$/.test(s)) return [{ kind: 'counterSpell', target: 'subject' }];
    // Attaching up to one target Equipment, whatever "it" was before the target was named.
    if ((m = s.match(/^(you may )?attach (up to one )?target (.+?) to (.+)$/)) && GEAR.test(m[3]) && env.permanent) {
      const q = t.noun(m[3]);
      if (!q || q.z || env.targets.length > 1 || (env.targets.length && !m[2])) return null;
      const was = mine(env);
      let host = null;
      if (STAY.test(m[4])) { host = one(m[4], { ...env, ...was }); if (!host) return null; }
      env.targets.push(query({ ...q, ...(m[2] ? { opt: true } : {}) }));
      const what = `chosen${env.targets.length - 1}`;
      host ??= one(m[4], env);
      if (!host) return null;
      Object.assign(env, STAY.test(m[4]) ? was : {});
      const e = [{ kind: 'attachThese', what, to: host }];
      return m[1] ? [{ kind: 'may', prompt: 'Attach that Equipment?', effects: e }] : e;
    }
    if ((m = s.match(/^double (.+?)(?:'s|(?<=\bits)) (power|toughness)( and toughness)? until end of turn$/)) || (m = s.match(/^double (its) (power|toughness)( and toughness)? until end of turn$/))) {
      const o = one(m[1] === 'its' ? 'it' : m[1], env);
      if (!o || !amtOf(o)) return null;
      const e = (stat) => ({ kind: 'pump', target: o, power: stat === 'power' ? 1 : 0, toughness: stat === 'power' ? 0 : 1, per: { n: stat, of: o } });
      return [e(m[2]), ...(m[3] ? [e('toughness')] : [])];
    }
    // Damage by the creature the event was about.
    if ((m = s.match(/^(?:it|that creature) deals (.+ damage to .+)$/)) && env.trigger && env.it === 'subject' && env.itKind === 'perm') {
      const e2 = { ...env, targets: [...env.targets], it: 'self' };
      const e = t.clause(`~ deals ${m[1]}`, e2);
      if (!e || e.length !== 1 || e[0].kind !== 'damage' || e[0].from || /"self"/.test(JSON.stringify(e))) return null;
      env.targets = e2.targets;
      return [{ ...e[0], from: 'subject' }];
    }
    if ((m = s.match(/^(?:it|that creature) connives x$/)) && env.hasX && env.it) return [{ kind: 'connive', target: env.it, count: 1, per: { n: 'x' } }];
    if ((m = s.match(/^destroy all permanents other than ~$/)) && env.permanent) return [{ kind: 'destroy', target: query({ oth: true }) }];
    // Tokens.
    if ((m = s.match(/^(create .+? tokens?(?: with .+?)?) (?:that's|that are) attacking$/)) && !/tapped/.test(s)) {
      const e = t.clause(m[1], env);
      return e?.length === 1 && e[0].kind === 'createTokens' ? [{ ...e[0], attacking: true }] : null;
    }
    if ((m = s.match(/^(create .+?) (forest|island|swamp|mountain|plains) ([a-z ]+? )?land creature (tokens?.*)$/))) {
      const e = t.clause(`${m[1]} ${m[3] ?? ''}creature ${m[4]}`, env);
      if (e?.length !== 1 || e[0].kind !== 'createTokens' || e[0].abilities) return null;
      return [{ ...e[0], land: true, subtypes: [m[2][0].toUpperCase() + m[2].slice(1), ...e[0].subtypes], abilities: { text: `({T}: Add {${LAND[m[2]]}}.)`, mana: { colors: [LAND[m[2]]] } } }];
    }
    if ((m = s.match(/^create ([a-z' -]+), a legendary (.+? token)( with .+)?$/)) && !/ named /.test(s)) return t.clause(`create a legendary ${m[2]} named ${m[1]}${m[3] ?? ''}`, env);
    if ((m = s.match(/^(create .+? creature tokens?(?: named [a-z' -]+?)?) with (?:(.+?) and )?toxic (\d+)( and «\d+»)?$/))) {
      const e = t.clause(`${m[1]}${m[2] || m[4] ? ` with ${m[2] ?? ''}${m[2] && m[4] ? ' and ' : ''}${m[4]?.slice(5) ?? ''}` : ''}`, env);
      if (e?.length !== 1 || e[0].kind !== 'createTokens') return null;
      return [{ ...e[0], abilities: { ...e[0].abilities, text: `Toxic ${m[3]}${e[0].abilities ? `\n${e[0].abilities.text}` : ''}`, toxic: Number(m[3]) } }];
    }
    // Mana for a player.
    if ((m = s.match(/^(target player|a player of your choice) adds ([a-z]+) mana of any (?:one )?color(?: (?:they choose|of their choice))?$/)) && num(m[2] === 'one' ? 'a' : m[2])) {
      const n = num(m[2] === 'one' ? 'a' : m[2]);
      if (m[1] !== 'target player' && env.permanent && !env.trigger && !env.manual) return null;
      const e = (player) => ({ kind: 'manaChoice', m: { colors: ['any'], ...(n > 1 ? { count: n } : {}) }, ...(player ? { player } : {}) });
      if (m[1] === 'target player') { const who = t.player('target player', env); return who ? [e(who)] : null; }
      return [{ kind: 'choose', prompt: 'Which player adds the mana?', options: [{ text: 'You', effects: [e()] }, { text: 'Your opponent', effects: [e('opponent')] }] }];
    }
    if ((m = s.match(/^(that player|target player|each player|a player of your choice|the active player) adds (.+)$/))) {
      if (/any color/.test(m[2])) return null;
      const who = m[1] === 'the active player' ? 'triggerPlayer' : m[1] === 'a player of your choice' ? 'you' : t.player(m[1], env);
      if (!who || who === 'subject') return null;
      const its = m[2].match(/^(.+?) for each (.+?) they control$/);
      let e;
      if (its) {
        const q = t.noun(its[2]);
        e = q && !q.ctl && who === 'triggerPlayer' && t.clause(`add ${its[1]}`, { ...env, targets: [] });
        if (e?.[0]?.per) return null;
        e = e?.map((x) => ({ ...x, per: { n: 'count', q: query({ ...q, ctl: 'you' }), whose: 'them' } }));
      } else e = t.clause(`add ${m[2]}`, { ...env, targets: [] });
      if (e?.length !== 1 || e[0].kind !== 'addMana') return null;
      if (m[1] === 'a player of your choice') return [{ kind: 'choose', prompt: 'Which player adds the mana?', options: [{ text: 'You', effects: e }, { text: 'Your opponent', effects: [{ ...e[0], player: 'opponent' }] }] }];
      return [{ ...e[0], player: who }];
    }
    // Counters of two kinds.
    if ((m = s.match(/^put (.+? counters?) and (an? [a-z+/\d ]+? counters?) on (.+)$/)) && !/ on /.test(m[1])) {
      const a = t.clause(`put ${m[1]} on ${m[3]}`, env);
      const b = a && t.clause(`put ${m[2]} on ${/target /.test(m[3]) ? 'it' : m[3]}`, env);
      return b ? [...a, ...b] : null;
    }
    // Goaded creatures have only one player to attack here.
    if ((m = s.match(/^goad (all |each )?(.+)$/)) && !/\bthat\b/.test(m[2])) {
      const o = t.obj(`${m[1] ?? ''}${m[2]}`, env);
      return o ? [{ kind: 'untilNextTurn', target: o, power: 0, toughness: 0, keywords: ['mustAttack'] }] : null;
    }
    // Vehicles turned on.
    if ((m = s.match(/^(.+?) becomes? (?:an )?artifact creatures? until end of turn$/))) {
      const o = t.obj(m[1], env);
      const q = o && (o.startsWith('q:') ? o : /^chosen/.test(o) ? env.targets[Number(o.slice(6))] : o === 'subject' ? env.q && query(env.q) : null);
      if (!q?.startsWith('q:')) return null;
      const { st } = JSON.parse(q.slice(2));
      return st?.length === 1 && st[0] === 'Vehicle' ? [{ kind: 'animate', target: o }] : null;
    }
    // "Your choice of": a choice between the same thing said in other words.
    if ((m = s.match(/^(.*?)\byour choice of (an? )?((?:[a-z+/\d ]+, )*(?:or )?[a-z+/\d ]+?(?:,? or [a-z+/\d ]+?)?)( counter on .+| until end of turn)$/)) && !/\btarget\b/.test(m[4]) && (/^ until/.test(m[4]) ? /gains? $/.test(m[1]) : /put $/.test(m[1]))) {
      const list = m[3].split(/,? or |, /).filter(Boolean);
      if (list.length < 2) return null;
      const before = env.targets.length;
      const target = m[1].match(/^((?:another )?target .+?) gains? $/);
      let subject = m[1];
      if (target) { const o = one(target[1], env); if (!o || env.targets.length !== before + 1) return null; subject = 'it gains '; }
      const options = [];
      for (const x of list) {
        const e2 = { ...env, targets: [...env.targets] };
        const an = m[2] ? `${/^[aeiou]/.test(x) ? 'an' : 'a'} ` : '';
        const e = t.clause(`${subject}${an}${x}${m[4]}`, e2);
        if (!e || e2.targets.length !== env.targets.length) return null;
        options.push({ text: cap(x), effects: e });
      }
      return [{ kind: 'choose', prompt: 'Choose one', options }];
    }
    if ((m = s.match(/^(.+?) can attack this turn as though it didn't have defender$/))) { const o = one(m[1], env); return o ? [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords: ['ignoresDefender'] }] : null; }
    if ((m = s.match(/^target opponent gains control of ~$/)) && env.permanent && !env.targets.length) { env.targets.push('opponent'); return [{ kind: 'giveAway', target: 'self', to: 'chosen0' }]; }
    if (/^an opponent gains control of ~$/.test(s) && env.permanent) return [{ kind: 'giveAway', target: 'self' }];
    if ((m = s.match(/^they (mill|draw|discard|lose|gain|sacrifice) (.+)$/)) && env.trigger && env.eventPlayer === 'triggerPlayer') return t.clause(`that player ${m[1]}s ${m[2]}`, env);
    if (env.hasX && (m = s.match(/^you (gain|lose) x life$/))) return [{ kind: m[1] === 'gain' ? 'gainLife' : 'loseLife', player: 'you', amount: 1, per: { n: 'x' } }];
    return null;
  }

  /** Wordings that mean what a more usual one says. */
  function reword(text) {
    return text.replace(/ {2,}/g, ' ')
      .replace(/\b([Cc])hoose a player\. That player adds\b/g, (_x, c) => (c === 'C' ? 'A player of your choice adds' : 'a player of your choice adds'))
      .replace(/^[^\n]+?'s equip ability costs (\{\d+\} less to activate if [^\n]+)\n(Equip \{[^\n.]+)$/m, '$2. This ability costs $1')
      // "has "..., draw a card," and is a Rogue": the comma belongs to the sentence around the quotation.
      .replace(/,"(?= )/g, '",')
      .replace(/\bdraw (a card|two cards|three cards) and lose (\d+) life\b/g, 'draw $1 and you lose $2 life')
      .replace(/ deal damage to your opponents, exile the top card of each of those opponents' libraries\b/, " deal damage to an opponent, exile the top card of that player's library")
      .replace(/ also (deals|gains|gets)\b/g, ' $1')
      .replace(/\battached to (?:him|her)\b/g, 'attached to this creature').replace(/\bif (?:he|she)'s (equipped|enchanted|tapped|untapped)\b/g, 'if this creature is $1')
      .replace(/^((?:Whenever|When) [^,\n]+, )put (.+ counters? on [^.,]+?)\. (?:He|She) (becomes|gains|gets) /gm, '$1put $2. It $3 ')
      .replace(/([Pp]ut (?:a|two|three|four|five) \+1\/\+1 counters?(?: and an? [a-z]+ counter)? on [^.,"]+?)\. (?:He|She) (becomes|gains|fights) /g, '$1. It $2 ')
      .replace(/, where X is the amount of damage it dealt to that player\b/g, ', where X is that damage')
      .replace(/^Cumulative upkeep \{([WUBRG])\} or \{([WUBRG])\}/gm, 'Cumulative upkeep {$1/$2}');
  }
  function howMuch(text, env = {}) {
    if (/^that damage$/.test(text.trim()) && env.eventAmount && env.trigger) return { n: 'event' };
    return null;
  }
  function whether(text, env = {}) {
    const s = text.trim();
    if (/^defending player has more cards in hand than you$/.test(s) && env.trigger !== false) return t.condition('an opponent has more cards in hand than you', env);
    const m = s.match(/^(~|it|that creature)(?:'s| is| was) (not )?enchanted or equipped$/);
    if (m) {
      const of = m[1] === '~' ? 'self' : env.it;
      return /^(?:self|subject|chosen\d)$/.test(of ?? '') ? { k: 'is', of, q: query({ dressed: !m[2] }) } : null;
    }
    return null;
  }
  function event(text) {
    if (/^~ becomes renowned$/.test(text)) return [{ on: 'countersPut', who: 'self', it: 'self', def: { counter: 'renowned' } }];
    if (/^~ attacks a player$/.test(text)) return [{ on: 'attacks', who: 'self', it: 'self', atPlayer: true }];
    if (/^an opponent attacks you and\/or one or more planeswalkers you control$/.test(text)) return [{ on: 'youAttack', player: 'opp', eventPlayer: 'opponent' }];
    return null;
  }
  void num; void N;
  return { union, verbs, obj, clause, reword, amount: howMuch, condition: whether, event };
}
