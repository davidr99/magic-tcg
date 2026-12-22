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
    if (any.every((q) => Object.keys(q).length === 1 && q.t) || any.every((q) => Object.keys(q).length === 1 && q.st)) return null;
    const common = noun(`${lead}${zone ? tail.trim() : 'permanent'}${who}`, { zone });
    if (!common) return null;
    if (zone === 'card') delete common.t;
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
      const out = JSON.parse(json.replace(draw, '{"kind":"sacrifice","target":"id:$by"}').replace(/Draw a card\?/, 'Sacrifice the permanent that grants this?'));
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
  void num; void N; void query;
  return { union, verbs, obj };
}
