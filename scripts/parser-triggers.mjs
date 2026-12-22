// Triggered abilities, combat text and per-player effects for the rules text parser. card-parser.mjs calls these
// when its own patterns do not match; like it, every function returns null for text it does not fully understand.

const OUTLAWS = ['Assassin', 'Mercenary', 'Pirate', 'Rogue', 'Warlock'];
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
const EVENT = { n: 'event' };
const SELF_REF = /^(?:self|subject|chosen\d|attachedTo)$/;

export function makeTriggers(h) {
  const { query, num, N, singular, KEYWORDS } = h;
  const creature = (o) => query({ t: ['creature'], ...o });

  /** Run a parse; put `env` back when it fails. */
  function attempt(env, fn) {
    const before = h.snapshot(env);
    const r = fn();
    if (!r) h.restore(env, before);
    return r;
  }

  // -------------------------------------------------------------------------
  // Noun phrases
  // -------------------------------------------------------------------------
  /** Take relative clauses the noun parser does not know out of ` text `, adding them to the query. */
  function nounPre(s, q) {
    const take = (re, set) => { if (re.test(s)) { s = s.replace(re, ' '); Object.assign(q, set); } };
    take(/ (?:that was|that were) dealt damage this turn(?= )/, { hurt: true });
    take(/ (?:that|which) entered(?: the battlefield)? this turn(?= )/, { ent: true });
    take(/ blocking or blocked by ~(?= )/, { opposing: true });
    take(/ blocked by ~(?= )/, { opposing: true, atk: true });
    take(/ defending player controls(?= )/, { def: true });
    take(/ blocking ~(?= )/, { opposing: true, blk: true });
    take(/ with (?:a counter|one or more counters|counters) on (?:it|them)(?= )/, { cnt: true });
    take(/ with power less than ~'s power(?= )/, { pcmp: 'lt' });
    take(/ with (?:power greater than ~'s power|greater power than ~)(?= )/, { pcmp: 'gt' });
    take(/ that's attacking you(?= )/, { atk: true, ctl: 'opp' });
    take(/ historic(?= )/, { hist: true });
    take(/ creatures?(?:,? (?:and\/)?or|,? and) vehicles?(?= )/, { veh: true });
    if (q.veh) s = ` ${s.trim()} creature `;
    const two = s.match(/ ([a-z'-]+) or ([a-z'-]+) (?=creatures? )/);
    if (two && !q.st && singular.has(two[1]) && singular.has(two[2]) && singular.get(two[1]).toLowerCase() === two[1]) { q.st = [singular.get(two[1]), singular.get(two[2])]; s = s.replace(two[0], ' '); }
    if (/ outlaws? /.test(s) && !q.st) { s = s.replace(/ outlaws? /, ' creature '); q.st = OUTLAWS; }
    return s;
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------
  const PLAYERS = { you: 'you', 'an opponent': 'opp', 'a player': 'any', 'one or more players': 'any' };
  const that = { eventPlayer: 'triggerPlayer' };
  const notYours = { k: 'not', c: { k: 'yourTurn' } };

  const STEPS = {
    'your draw step': ['drawStep', 'you'], "each player's draw step": ['drawStep', 'any'], "each opponent's draw step": ['drawStep', 'opp'],
    'your first main phase': ['main1', 'you'], 'your precombat main phase': ['main1', 'you'], 'each of your precombat main phases': ['main1', 'you'], 'each of your first main phases': ['main1', 'you'],
    "each player's first main phase": ['main1', 'any'], "each player's precombat main phase": ['main1', 'any'],
    'your second main phase': ['main2', 'you'], 'your postcombat main phase': ['main2', 'you'], 'each of your postcombat main phases': ['main2', 'you'],
    "combat on each opponent's turn": ['beginCombat', 'opp'], "combat on each player's turn": ['beginCombat', 'any'],
    "each player's end step": ['endStep', 'any'], 'each of your end steps': ['endStep', 'you'], 'each of your upkeeps': ['upkeep', 'you'],
  };

  /** What a player does: "you cast a spell with mana value 5 or greater". */
  function playerEvent(s) {
    let m;
    if (/^you cast or cycle ~$/.test(s)) return [...playerEvent('you cast ~'), ...playerEvent('you cycle ~')];
    if ((m = s.match(/^an opponent is dealt noncombat damage$/))) return [{ on: 'playerDamaged', player: 'opp', ...that, eventAmount: true, def: { noncombat: true, batch: true } }];
    if ((m = s.match(/^a source (you control|an opponent controls) deals (noncombat )?damage to (an opponent|you|a player)$/))) return [{ on: 'playerDamaged', player: { you: 'you', 'an opponent': 'opp', 'a player': 'any' }[m[3]], eventAmount: true, def: { from: m[1] === 'you control' ? 'you' : 'opp', ...(m[2] ? { noncombat: true } : {}) }, ...(m[3] === 'you' ? {} : that) }];
    if (/^you cast ~$/.test(s) || /^you cast this spell$/.test(s)) return [{ on: 'castSelf', who: 'self', env: { permanent: false } }];
    if (/^you cycle ~$/.test(s)) return [{ on: 'cycle', who: 'self', env: { permanent: false } }];
    if (/^you're dealt damage$/.test(s)) return [{ on: 'playerDamaged', player: 'you', eventAmount: true, def: { batch: true } }];
    if (!(m = s.match(/^(you|an opponent|a player) (.+)$/))) return null;
    const player = PLAYERS[m[1]];
    const ev = (on, extra = {}) => [{ on, player, ...that, ...extra }];
    const v = m[2];
    if ((m = v.match(/^casts? (?:your|their) (first|second|third|fourth|fifth) (.*?)spell each turn$/))) {
      if (!m[2]) return ev('cast', { nth: ORD[m[1]], spell: true });
      const f = { 'creature ': 'castCreature', 'noncreature ': 'castNoncreature', 'instant or sorcery ': 'castSpell' }[m[2]];
      const q = f && player !== 'any' && h.noun(`${m[2]}spell`, { zone: 'stack' });
      if (!q) return null;
      delete q.z;
      return ev('cast', { who: query(q), spell: true, def: { when: { k: 'turn', f, who: player, min: ORD[m[1]], max: ORD[m[1]] } } });
    }
    if ((m = v.match(/^casts? (?:your|their) (first|second) spell during each opponent's turn$/)) && player === 'you') return ev('cast', { nth: ORD[m[1]], spell: true, def: { when: notYours } });
    if ((m = v.match(/^casts? (an? .+?) during (an opponent's|your) turn$/)) && player === 'you') {
      const base = playerEvent(`you cast ${m[1]}`);
      return base?.length === 1 && !base[0].def && base[0].on === 'cast' ? [{ ...base[0], def: { when: m[2] === 'your' ? { k: 'yourTurn' } : notYours } }] : null;
    }
    if ((m = v.match(/^casts? (an? .+?) that targets (.+)$/))) {
      const q = m[1] === 'a spell' ? {} : h.noun(m[1].replace(/^an? /, ''), { zone: 'stack' });
      if (!q) return null;
      delete q.z;
      const def = { by: 'spell', ...(Object.keys(q).length ? { spell: query(q) } : {}) };
      if (m[2] === '~') return ev('targeted', { who: 'self', def });
      if (/^enchanted creature$/.test(m[2])) return ev('targeted', { who: 'attachedTo', def });
      const t = /^(?:an?|one or more|another) /.test(m[2]) && h.noun(m[2].replace(/^(?:an?|one or more) /, '').replace(/^another /, 'other '));
      return t ? ev('targeted', { who: query(t), def: { ...def, batch: true } }) : null;
    }
    // Copying is not a cast: `copies` marks these for whoever adds spell copies.
    if ((m = v.match(/^casts? or cop(?:y|ies) (an? .+)$/)) && player === 'you') { const base = playerEvent(`you cast ${m[1]}`); return base?.[0].on === 'cast' && !base[0].def ? [{ ...base[0], def: { copies: true } }] : null; }
    if (player !== 'any' && /^casts? a kicked spell$/.test(v)) return ev('cast', { spell: true, def: { how: 'kicked' } });
    if (/^casts? a spell from (?:your|their) graveyard$/.test(v)) return ev('cast', { spell: true, def: { how: 'graveyard' } });
    if (/^casts? a spell from anywhere other than (?:your|their) hand$/.test(v)) return ev('cast', { spell: true, def: { how: 'notHand' } });
    if (/^casts? a spell$/.test(v)) return ev('cast', { spell: true });
    if ((m = v.match(/^casts? an? (.+ spell(?: with .+)?)$/))) {
      const q = h.noun(m[1].replace(/ spell( with .+)$/, '$1 spell'), { zone: 'stack' });
      if (!q || q.ctl || q.oth) return null;
      delete q.z;
      return ev('cast', { who: query(q), spell: true });
    }
    if ((m = v.match(/^draws? (?:your|their) (first|second|third|fourth|fifth) card each turn$/))) return ev('draw', { nth: ORD[m[1]] });
    if ((m = v.match(/^(?:discards?|cycles? or discards?) (a|another|one or more) (.*?)cards?$/)) || (m = v.match(/^cycles? (a|another)() card$/))) {
      const on = /^cycles? (?!or )/.test(v) ? 'cycle' : 'discard';
      const q = m[2] ? h.noun(`${m[2]}card`, { zone: 'card' }) : {};
      if (!q) return null;
      const many = m[1] === 'one or more';
      return ev(on, { ...(on === 'discard' && !many ? h.cardIt?.() ?? {} : {}), ...(Object.keys(q).length ? { who: query(q) } : {}), ...(many ? { eventAmount: true, def: { batch: true } } : {}) });
    }
    if ((m = v.match(/^(gain|lose)s? life( for the first time each turn)?$/))) return ev(m[1] === 'gain' ? 'gainLife' : 'loseLife', { eventAmount: true, ...(m[2] ? { nth: 1 } : {}) });
    if (/^(?:is|are) dealt damage$/.test(v)) return ev('playerDamaged', { eventAmount: true, def: { batch: true } });
    if ((m = v.match(/^sacrifices? (an?|another|one or more) (.+)$/))) {
      const q = h.noun((m[1] === 'another' ? 'other ' : '') + m[2]);
      if (!q || q.ctl) return null;
      const who = query({ ...q, ...(player === 'any' ? {} : { ctl: player }) });
      return m[1] === 'one or more' ? [{ on: 'sacrificed', who, eventAmount: true, def: { batch: true } }] : [{ on: 'sacrificed', who, it: 'subject', subjectGone: true }];
    }
    if (/^scry$/.test(v)) return ev('scry');
    if (/^surveil$/.test(v)) return ev('surveil');
    if (/^scry or surveil$/.test(v)) return [...ev('scry'), ...ev('surveil')];
    if (/^commits? a crime$/.test(v)) return ev('crime');
    if ((m = v.match(/^expend (\d+|\w+)$/)) && num(m[1])) return ev('expend', { nth: num(m[1]) });
    if ((m = v.match(/^attacks?(?: a player| you)?$/))) return ev('youAttack', { ...combat(player), ...(/ (?:a player|you)$/.test(v) ? { atPlayer: true } : {}) });
    if (player === 'you' && (m = v.match(new RegExp(`^attack with ${N} or more (.+)$`)))) {
      const q = h.noun(m[2]);
      return q ? ev('youAttack', { ...combat('you'), def: { when: { k: 'count', q: query({ ...q, atk: true, ctl: 'you' }), min: num(m[1]) } } }) : null;
    }
    if (player === 'you' && (m = v.match(/^attack while (.+)$/))) { const c = h.condition(m[1], {}); return c ? ev('youAttack', { ...combat('you'), def: { when: c } }) : null; }
    if (/^creates? one or more tokens$/.test(v)) return [{ on: 'enters', who: query({ tok: true, ...(player === 'any' ? {} : { ctl: player }) }), eventAmount: true, def: { batch: true } }];
    return null;
  }

  /** "Defending player" is the opponent when the attackers are yours. */
  const combat = (whose) => (whose === 'you' ? { defender: 'opp' } : {});

  function subjectOf(text) {
    let m;
    if (text === '~') return [{ who: 'self', it: 'self', mine: true }];
    if (/^(?:enchanted|equipped) (?:creature|permanent|land|artifact)$/.test(text)) return [{ who: 'attachedTo', it: 'subject', mine: text.startsWith('equipped') && 'equipped' }];
    if ((m = text.match(/^~ or ((?:another|enchanted|equipped) .+)$/))) { const o = subjectOf(m[1]); return o && [...subjectOf('~'), ...o]; }
    if ((m = text.match(/^(an? .+?) dealt damage by ~ this turn$/))) { const o = subjectOf(m[1]); return o && [{ ...o[0], def: { when: { k: 'hurtByMe' } } }]; }
    if ((m = text.match(/^(an?|another|one or more(?: other)?) (.+)$/))) {
      const q = h.noun((/other$/.test(m[1]) ? 'other ' : '') + m[2]);
      if (!q) return null;
      const many = m[1].startsWith('one');
      return [{ who: query(q), q, mine: q.ctl === 'you', ...(many ? { eventAmount: true, def: { batch: true } } : { it: 'subject' }) }];
    }
    return null;
  }

  /** What happened to the subject. Returns the events with how pronouns resolve, or null. */
  function verbOf(v) {
    let m;
    const dmg = { ...that, eventAmount: true, damage: true };
    const FIXED = [
      [/^enters?$/, { on: 'enters' }], [/^dies?$/, { on: 'dies', gone: true }], [/^attacks?$/, { on: 'attacks', combat: true }], [/^attacks? alone$/, { on: 'attacksAlone', combat: true }],
      [/^blocks?$/, { on: 'blocks' }], [/^becomes? blocked$/, { on: 'becomesBlocked', combat: true }], [/^leaves? the battlefield$/, { on: 'leaves', left: true }],
      [/^(?:is|are) put into a graveyard from the battlefield$/, { on: 'toGraveyard', gone: true }], [/^becomes? tapped$/, { on: 'taps' }], [/^becomes? untapped$/, { on: 'untaps' }],
      [/^(?:is|are) dealt damage$/, { on: 'dealtDamage', eventAmount: true, damage: true }], [/^(?:is|are) dealt combat damage$/, { on: 'dealtCombatDamage', eventAmount: true, damage: true }],
      [/^deals? combat damage$/, { on: 'dealsCombatDamage', eventAmount: true, damage: true }], [/^deals? damage$/, { on: 'dealsDamage', eventAmount: true, damage: true }],
      [/^attacks? and isn't blocked$/, { on: 'unblocked', combat: true }], [/^becomes? monstrous$/, { on: 'countersPut', def: { counter: 'monstrous' } }],
      [/^attacks? you$/, { on: 'attacks', by: 'opp' }], [/^attacks? for the first time each turn$/, { on: 'attacks', combat: true, once: true }],
    ];
    for (const [re, e] of FIXED) if (re.test(v)) return [e];
    if ((m = v.match(/^deals? (combat )?damage to (a player|an opponent|you|one of your opponents)$/))) return [{ on: m[1] ? 'combatDamagePlayer' : 'damagePlayer', ...(m[2] === 'a player' ? {} : { player: m[2] === 'you' ? 'you' : 'opp' }), ...dmg, combat: !!m[1] }];
    if ((m = v.match(/^deals? (combat )?damage to (an? .+)$/))) { const q = h.noun(m[2].replace(/^an? /, '')); return q && [{ on: m[1] ? 'combatDamageCreature' : 'damageCreature', def: { other: query(q) }, eventAmount: true, damage: true, pair: true }]; }
    if ((m = v.match(/^blocks (an? .+)$/)) && !/ or /.test(m[1])) { const q = h.noun(m[1].replace(/^an? /, '')); return q && [{ on: 'blocksCreature', def: { other: query(q) }, pair: true }]; }
    if ((m = v.match(/^(blocks or )?becomes blocked by (an? .+)$/))) {
      const q = h.noun(m[2].replace(/^an? /, ''));
      return q && [...(m[1] ? [{ on: 'blocksCreature', def: { other: query(q) }, pair: true }] : []), { on: 'blockedBy', def: { other: query(q) }, pair: true }];
    }
    if ((m = v.match(/^becomes? the target of (an?) (.*?)spell( or ability)?( you control| an opponent controls)?( for the first time each turn)?$/))) {
      const q = m[2] ? h.noun(`${m[2]}spell`, { zone: 'stack' }) : {};
      if (!q || (m[2] && m[3])) return null;
      delete q.z;
      return [{ on: 'targeted', ...(m[4] ? { player: / you /.test(m[4]) ? 'you' : 'opp' } : { player: 'any' }), ...that, ...(m[5] ? { once: true } : {}), def: { ...(m[3] ? {} : { by: 'spell' }), ...(m[2] ? { spell: query(q) } : {}) } }];
    }
    if ((m = v.match(/^attacks? while (.+)$/))) { const c = h.condition(m[1], {}); return c && [{ on: 'attacks', combat: true, def: { when: c } }]; }
    if ((m = v.match(/^have? (one or more|an?) \+1\/\+1 counters? put on (?:it|them)$/))) return null;
    if (/ or /.test(v)) {
      for (let at = v.indexOf(' or '); at > 0; at = v.indexOf(' or ', at + 4)) {
        const a = verbOf(v.slice(0, at)); const b = a && verbOf(v.slice(at + 4));
        if (b) return [...a, ...b];
      }
    }
    return null;
  }

  function subjectEvent(s) {
    const words = s.split(' ');
    for (let i = 1; i < words.length; i++) {
      const subs = subjectOf(words.slice(0, i).join(' '));
      const verbs = subs && verbOf(words.slice(i).join(' '));
      if (!verbs) continue;
      const out = [];
      for (const v of verbs) for (const sub of subs) {
        const { gone, pair, combat: fight, by, once, damage, def: vdef, ...ev } = v;
        const { q, mine, def: sdef, ...who } = sub;
        const batch = !!sdef?.batch;
        const x = { ...who, ...ev };
        if (by === 'opp') { if (!q || q.ctl === 'you') return null; x.who = query({ ...q, ctl: 'opp' }); }
        if (batch) {
          // "That many" is how many there were; a total amount of damage is not kept.
          if (damage) delete x.eventAmount; else x.eventAmount = true;
          if (pair) return null;
        }
        if (pair) { x.it = 'subject'; x.pair = true; }
        if (gone) Object.assign(x, x.who === 'self' ? { selfGone: true } : { subjectGone: true });
        if (v.left && x.who !== 'self') { delete x.left; x.subjectGone = false; x.it = undefined; }
        // Whoever controls enchanted creature may be attacking you.
        if (fight && (mine === true || mine === 'equipped')) x.defender = 'opp';
        if (once) x.once = true;
        const def = { ...sdef, ...vdef };
        if (sdef?.when && vdef?.when) def.when = { k: 'and', all: [sdef.when, vdef.when] };
        if (Object.keys(def).length) x.def = def;
        out.push(x);
      }
      return out;
    }
    return null;
  }

  function event(text) {
    const s = text.trim().replace(/\b(?:a player|an opponent) or (?:a )?(?:planeswalker|battle)$/, (x) => x.replace(/ or .*$/, '')).replace(/\byou or a planeswalker you control$/, 'you');
    let m;
    // "... during your turn"
    if ((m = s.match(/^(.+) during (your turn|combat)$/)) && !/^you cast|^the beginning/.test(m[1])) {
      const c = m[2] === 'combat' ? { k: 'inCombat' } : { k: 'yourTurn' };
      const evs = c.k === 'yourTurn' ? h.eventOf(m[1]) ?? event(m[1]) : null;
      return evs && !evs.some((x) => x.def?.when || x.on === 'state') ? evs.map((x) => ({ ...x, def: { ...x.def, when: c } })) : null;
    }
    if (/^a card leaves your graveyard$/.test(s)) return [{ on: 'gyLeave', player: 'you' }];
    if (/^(?:you (?:control|have)|~ has|there are|an opponent has) /.test(s)) { const c = h.condition(s, {}); return c && !/"k":"(?:turn|kicked)"/.test(JSON.stringify(c)) ? [{ on: 'state', it: 'self', def: { when: c } }] : null; }
    const parts = s.split(/ and (?:when|whenever|at) /);
    if (parts.length === 2) { const a = h.eventOf(parts[0]) ?? event(parts[0]); const b = a && (h.eventOf(parts[1]) ?? event(parts[1])); return b ? [...a, ...b] : null; }
    if (s === 'end of combat') return [{ on: 'endCombat', player: 'any', ...that, it: 'self' }];
    if ((m = s.match(/^the beginning of (.+)$/))) {
      if (STEPS[m[1]]) return [{ on: STEPS[m[1]][0], player: STEPS[m[1]][1], ...that, it: 'self' }];
      if ((m = m[1].match(/^the (upkeep|end step) of enchanted (?:creature|permanent|land|artifact|enchantment)'s controller$/))) return [{ on: m[1] === 'upkeep' ? 'upkeep' : 'endStep', player: 'host', ...that, it: 'attachedTo' }];
      return null;
    }
    if ((m = s.match(/^~ and at least (\w+) other creatures attack$/)) && num(m[1])) return [{ on: 'attacks', who: 'self', it: 'self', defender: 'opp', def: { when: { k: 'count', q: creature({ atk: true, ctl: 'you' }), min: num(m[1]) + 1 } } }];
    if ((m = s.match(/^one or more \+1\/\+1 counters are put on (.+)$/))) {
      const sub = m[1] === '~' ? [{ who: 'self', it: 'self' }] : subjectOf(m[1]);
      return sub?.length === 1 && !sub[0].def ? [{ on: 'countersPut', who: sub[0].who, it: sub[0].it, eventAmount: true }] : null;
    }
    if ((m = s.match(/^one or more (.*?)cards leave your graveyard$/))) { const q = m[1] ? h.noun(`${m[1]}cards`, { zone: 'card' }) : {}; return q && [{ on: 'gyLeave', player: 'you', ...(m[1] ? { who: query(q) } : {}), eventAmount: true, def: { batch: true } }]; }
    return playerEvent(s) ?? subjectEvent(s);
  }

  /** Drop an ability word or flavour name in front of a triggered ability; those with rules meaning stay. */
  const unword = (l) => l.replace(/^(?!max speed|solved|to solve|visit|prize|companion|[ivx, ]+ —)[a-zà-ü'!?,.\- ]+ — (?=(?:when|whenever|at the beginning of) )/, '');

  /** "Choose one or both" becomes one mode for each combination. */
  function modes(words, list) {
    if (list.some((x) => !x) || list.length < 2) return null;
    const n = list.length;
    const range = { one: [1, 1], 'up to one': [0, 1], two: [2, 2], 'one or both': [1, 2], 'one or more': [1, n], 'any number': [0, n] }[words.replace(/^choose | —$/g, '')];
    if (range[1] === 1 && range[0] === 1) return list;
    if (n > 4) return null;
    const out = [];
    for (let mask = 0; mask < 1 << n; mask++) {
      const picked = list.filter((_x, i) => mask & (1 << i));
      if (picked.length < range[0] || picked.length > range[1]) continue;
      if (picked.length === 1) { out.push(picked[0]); continue; }
      const targets = []; const effs = [];
      for (const x of picked) {
        if (JSON.stringify(x.effects).includes('reflex')) return null;
        effs.push(...JSON.parse(JSON.stringify(x.effects).replace(/("chosen|controllerOf)(\d)/g, (_m, a, i) => `${a}${Number(i) + targets.length}`)));
        targets.push(...(x.targets ?? []));
      }
      if (targets.length > 2 && /controllerOf[2-9]/.test(JSON.stringify(effs))) return null;
      if (targets.length > 3) return null;
      out.push({ text: picked.map((x) => x.text).join('; ') || 'None', ...(targets.length ? { targets } : {}), effects: effs });
    }
    return out.sort((a, b) => b.effects.length - a.effects.length).reverse();
  }

  /** Rewrite the ability's text for its event; may set where it works from. */
  function body(text, ev) {
    let t = text;
    const attacker = ['attacks', 'attacksAlone', 'becomesBlocked', 'blockedBy', 'unblocked', 'youAttack'].includes(ev.on);
    if (attacker && !ev.defender && (ev.who === 'self' || (ev.on === 'youAttack' && (ev.player ?? 'you') === 'you') || /"ctl":"you"/.test(ev.who ?? ''))) ev.defender = 'opp';
    // In a two-player game the player your creature hit, or who did something as an opponent, is the opponent.
    if ((ev.on === 'combatDamagePlayer' && (ev.who === 'self' || /"ctl":"you"/.test(ev.who ?? ''))) || ev.player === 'opp') t = t.replace(/\bthat player controls\b/g, 'an opponent controls');
    // "They" is the player the event is about when it is about a player.
    if (ev.eventPlayer === 'triggerPlayer' && !ev.it) t = t.replace(/(^|, |\. )they (discard|draw|sacrifice|mill|(?:lose|gain)(?= [^.]*\blife\b))\b/g, '$1that player $2s').replace(/ to them(?=$|[.,])/g, ' to that player');
    t = t.replace(/\beach other player\b/g, 'each opponent').replace(/\beach of your opponents\b/g, 'each opponent');
    if (ev.defender === 'opp') t = t.replace(/\bdefending player controls\b/g, 'an opponent controls').replace(/\bdefending player\b(?!')/g, 'each opponent');
    if (ev.who !== 'self' && !ev.selfGone) {
      const m = t.match(/^if ~ is in your graveyard, (.+)$/);
      if (m || /\breturn ~ from your graveyard to\b/.test(t)) {
        t = m ? m[1] : t;
        ev.def = { ...ev.def, zone: 'graveyard' };
        ev.env = { ...ev.env, permanent: false, fromGraveyard: true, ...(ev.it === 'self' ? { it: undefined, itKind: undefined } : {}) };
      }
    }
    return t;
  }

  /** "If CONDITION, EFFECT": the condition may itself contain commas. */
  function ifClause(text, env) {
    if (!/^if /.test(text)) return null;
    for (let at = text.indexOf(', '); at > 0; at = text.indexOf(', ', at + 1)) {
      const c = h.condition(text.slice(3, at), env);
      if (!c) continue;
      if (/^if ~ /.test(text) && env.permanent && env.itKind !== 'perm') { env.it = 'self'; env.itKind = 'perm'; }
      return [c, text.slice(at + 2)];
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Conditions and amounts
  // -------------------------------------------------------------------------
  const turn = (f, who, min = 1) => ({ k: 'turn', f, who, min });
  const never = (f, who) => ({ k: 'turn', f, who, max: 0 });

  function condition(text, env) {
    const s = text.trim();
    let m;
    const gy = (o, min) => ({ k: 'count', q: query({ z: 'gy', ctl: 'you', ...o }), min });
    const FIXED = {
      'you cast it': { k: 'wasCast' }, 'it was cast': { k: 'wasCast' }, 'you cast ~': { k: 'wasCast' }, 'you cast it from your hand': { k: 'wasCast', hand: true }, 'you cast ~ from your hand': { k: 'wasCast', hand: true },
      'you gained life this turn': turn('gained', 'you'), 'you lost life this turn': turn('lost', 'you'), 'you gained or lost life this turn': { k: 'or', any: [turn('gained', 'you'), turn('lost', 'you')] },
      'you gained and lost life this turn': { k: 'and', all: [turn('gained', 'you'), turn('lost', 'you')] }, 'an opponent lost life this turn': turn('lost', 'opp'), 'an opponent gained life this turn': turn('gained', 'opp'),
      'a permanent left the battlefield under your control this turn': turn('left', 'you'), 'a permanent you controlled left the battlefield this turn': turn('left', 'you'),
      'you descended this turn': turn('descended', 'you'), 'a card left your graveyard this turn': turn('gyLeft', 'you'), 'you committed a crime this turn': turn('crime', 'you'), "you've committed a crime this turn": turn('crime', 'you'),
      'a creature died under your control this turn': turn('died', 'you'), 'a creature you controlled died this turn': turn('died', 'you'), "you haven't cast a spell from your hand this turn": never('castHand', 'you'),
      'you created a token this turn': turn('tokens', 'you'), 'you discarded a card this turn': turn('discarded', 'you'), "you've discarded a card this turn": turn('discarded', 'you'), 'a player discarded a card this turn': turn('discarded', 'any'), 'an opponent discarded a card this turn': turn('discarded', 'opp'),
      "you've cast a noncreature spell this turn": turn('castNoncreature', 'you'), "you've cast a creature spell this turn": turn('castCreature', 'you'), "you've cast an instant or sorcery spell this turn": turn('castSpell', 'you'),
      "you've cast both a creature spell and a noncreature spell this turn": { k: 'and', all: [turn('castCreature', 'you'), turn('castNoncreature', 'you')] }, "you've cast another spell this turn": turn('cast', 'you', 2),
      'you sacrificed a permanent this turn': turn('sacrificed', 'you'), "you've sacrificed a permanent this turn": turn('sacrificed', 'you'), 'you had a land enter the battlefield under your control this turn': turn('inLand', 'you'),
      'there are four or more card types among cards in your graveyard': { k: 'delirium', min: 4 }, 'you control three or more creatures with different powers': { k: 'powers', min: 3 },
      'no spells were cast this turn': never('cast', 'any'), 'no creatures died this turn': { k: 'not', c: { k: 'died' } }, 'you have more life than an opponent': { k: 'more', a: { n: 'life', who: 'you' }, b: { n: 'life', who: 'opponent' } },
      'you have more life than each opponent': { k: 'more', a: { n: 'life', who: 'you' }, b: { n: 'life', who: 'opponent' } }, 'an opponent has more life than you': { k: 'more', a: { n: 'life', who: 'opponent' }, b: { n: 'life', who: 'you' } },
      'you have more cards in hand than each opponent': { k: 'more', a: { n: 'hand', who: 'you' }, b: { n: 'hand', who: 'opponent' } }, 'an opponent has more cards in hand than you': { k: 'more', a: { n: 'hand', who: 'opponent' }, b: { n: 'hand', who: 'you' } },
      "it's an opponent's turn": notYours, "it isn't your turn": notYours, "it's not their turn": null,
      '~ attacked this turn': { k: 'iAttacked' }, "~ didn't attack this turn": { k: 'not', c: { k: 'iAttacked' } }, '~ attacked or blocked this turn': { k: 'iAttacked', orBlocked: true }, '~ attacked or blocked this combat': { k: 'iAttacked', orBlocked: true },
      "you didn't attack this turn": { k: 'not', c: { k: 'attacked' } }, "you didn't attack with a creature this turn": { k: 'not', c: { k: 'attacked' } },
      '~ entered this turn': { k: 'is', of: 'self', q: query({ ent: true }) }, "~ wasn't kicked": { k: 'not', c: { k: 'kicked' } },
    };
    if (s in FIXED) return FIXED[s];
    if (/^(?:it's|it is|~'s) attacking$/.test(s)) return { k: 'attacking' };
    if (/^(?:it's|~'s|it is) (tapped|untapped)$/.test(s) && env.it && env.it !== 'self') return null;
    if ((m = s.match(/^(?:~ is|it's|~'s) (tapped|untapped|blocking)$/)) && (s.startsWith('~') || env.it === 'chosen0' || !/^(?:chosen|mem)/.test(env.it ?? '')) && (env.permanent !== false || 'targets' in env)) return { k: 'is', of: !s.startsWith('~') && (env.it === 'chosen0' || (!env.permanent && env.targets?.length === 1)) ? 'chosen0' : 'self', q: query(m[1] === 'blocking' ? { blk: true } : { tap: m[1] === 'tapped' }) };
    if ((m = s.match(/^enchanted (?:creature|permanent|land) is (tapped|untapped|attacking|blocking)$/))) return { k: 'is', of: 'attachedTo', q: query({ tapped: { tap: true }, untapped: { tap: false }, attacking: { atk: true }, blocking: { blk: true } }[m[1]]) };
    if ((m = s.match(/^(?:enchanted|equipped) (?:creature|permanent) is an? (.+)$/))) { const q = h.noun(m[1]) ?? (/^(white|blue|black|red|green)$/.test(m[1]) ? null : null); return q && !q.ctl ? { k: 'is', of: 'attachedTo', q: query(q) } : null; }
    if ((m = s.match(/^enchanted (?:creature|permanent) is (white|blue|black|red|green)$/))) return { k: 'is', of: 'attachedTo', q: query({ c: [{ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[m[1]]] }) };
    if ((m = s.match(/^(it|that creature|that permanent|it was|that creature was) (?:is |was |'s )?(an? .+|not a token|tapped)$/) ?? s.match(/^(it)'s (an? .+|tapped|white|blue|black|red|green)$/)) && env.it === 'subject') {
      const colour = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[m[2]];
      const q = m[2] === 'not a token' ? { tok: false } : m[2] === 'tapped' ? { tap: true } : colour ? { c: [colour] } : h.noun(m[2].replace(/^an? /, ''));
      return q && !q.ctl ? { k: 'is', of: 'subject', q: query(q) } : null;
    }
    if ((m = s.match(/^you gained (\d+) or more life this turn$/))) return turn('gained', 'you', Number(m[1]));
    if ((m = s.match(/^(an opponent|you) lost (\d+) or more life this turn$/))) return turn('lost', m[1] === 'you' ? 'you' : 'opp', Number(m[2]));
    if ((m = s.match(new RegExp(`^you've drawn ${N} or more cards this turn$`)))) return turn('drawn', 'you', num(m[1]));
    if ((m = s.match(new RegExp(`^(you've|an opponent has|a player has) cast ${N} or more spells this turn$`))) && m[1] !== 'a player has') return turn('cast', m[1] === "you've" ? 'you' : 'opp', num(m[2]));
    if ((m = s.match(new RegExp(`^${N} or more creatures died this turn$`)))) return turn('died', 'any', num(m[1]));
    if ((m = s.match(/^(an?|another|two or more|three or more|one or more) (creature|artifact|enchantment|land|nonland permanent)s? entered(?: the battlefield)? under your control this turn$/))) {
      const f = { creature: 'inCreature', artifact: 'inArtifact', enchantment: 'inEnchantment', land: 'inLand', 'nonland permanent': 'inNonland' }[m[2]];
      if (m[1] === 'another') return null;
      return turn(f, 'you', { two: 2, three: 3 }[m[1].split(' ')[0]] ?? 1);
    }
    if ((m = s.match(/^creatures you control have total power (\d+) or greater$/))) return { k: 'totalPower', min: Number(m[1]) };
    if ((m = s.match(/^you attacked with creatures with total power (\d+) or greater this combat$/))) return { k: 'totalPower', min: Number(m[1]), atk: true };
    if ((m = s.match(new RegExp(`^there (?:are|is) ${N}(?: or more)? (.+?) cards? in your graveyard$`))) && (/or more/.test(s) || /^there is/.test(s))) { const q = h.noun(`${m[2]} card`, { zone: 'card' }); return q && gy(q, num(m[1])); }
    if ((m = s.match(/^there's an? (.+? card) in your graveyard$/))) { const q = h.noun(m[1], { zone: 'card' }); return q && gy(q, 1); }
    if ((m = s.match(new RegExp(`^you have ${N} or more (.+?) cards in your graveyard$`)))) { const q = h.noun(`${m[2]} cards`, { zone: 'card' }); return q && gy(q, num(m[1])); }
    if ((m = s.match(new RegExp(`^${N} or more cards are in your graveyard$`)))) return gy({}, num(m[1]));
    if ((m = s.match(new RegExp(`^that player has ${N} or (fewer|more) cards in hand$`))) && refersToEventPlayer(env)) return { k: 'theirHand', [m[2] === 'more' ? 'min' : 'max']: num(m[1]) };
    if (/^that player has no cards in hand$/.test(s) && refersToEventPlayer(env)) return { k: 'theirHand', max: 0 };
    if ((m = s.match(new RegExp(`^you have ${N} or (more|fewer) cards in hand$`)))) return m[2] === 'fewer' ? { k: 'hand', max: num(m[1]) } : { k: 'not', c: { k: 'hand', max: num(m[1]) - 1 } };
    if ((m = s.match(/^an opponent controls (more|fewer) (.+) than you$/)) || (m = s.match(/^you control (more|fewer) (.+?) than (?:an|each) opponent$/))) {
      const q = h.noun(m[2]);
      if (!q || q.ctl) return null;
      const mine = { n: 'count', q: query({ ...q, ctl: 'you' }) }; const theirs = { n: 'count', q: query({ ...q, ctl: 'opp' }) };
      return (s.startsWith('you') === (m[1] === 'more')) ? { k: 'more', a: mine, b: theirs } : { k: 'more', a: theirs, b: mine };
    }
    if ((m = s.match(/^you control an? (white|blue|black|red|green) or (white|blue|black|red|green) permanent$/))) return { k: 'count', q: query({ ctl: 'you', c: [m[1], m[2]].map((x) => ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[x]) }), min: 1 };
    if ((m = s.match(/^no (.+?) are on the battlefield$/))) { const q = h.noun(m[1]); return q && !q.ctl ? { k: 'count', q: query(q), max: 0 } : null; }
    if ((m = s.match(/^(?:your opponents|an opponent) controls? no (.+)$/))) { const q = h.noun(m[1]); return q && !q.ctl ? { k: 'count', q: query({ ...q, ctl: 'opp' }), max: 0 } : null; }
    if ((m = s.match(/^defending player controls (an? .+|no .+)$/))) { const q = h.noun(m[1].replace(/^(?:an?|no) /, '')); return q && !q.ctl ? { k: 'count', q: query({ ...q, ctl: 'opp' }), ...(m[1].startsWith('no ') ? { max: 0 } : { min: 1 }) } : null; }
    if ((m = s.match(/^you control exactly (\w+) (.+)$/)) && num(m[1])) { const q = h.noun(m[2]); return q && !q.ctl ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: num(m[1]), max: num(m[1]) } : null; }
    if ((m = s.match(/^~ is an? (.+)$/))) { const q = h.noun(m[1]); return q && !q.ctl ? { k: 'is', of: 'self', q: query(q) } : null; }
    if ((m = s.match(/^~ (?:has a|has one or more) \+1\/\+1 counters? on it$/))) return { k: 'is', of: 'self', q: query({ ctr: true }) };
    if (/^it had (?:a|one or more) \+1\/\+1 counters? on it$/.test(s) && (env.it === 'subject' || env.it === 'self')) return { k: 'is', of: env.it, q: query({ ctr: true }) };
    if (/^it had (?:a counter|counters|one or more counters) on it$/.test(s) && (env.it === 'subject' || env.it === 'self')) return { k: 'is', of: env.it, q: query({ cnt: true }) };
    if (/^it was a creature$/.test(s) && env.it === 'self') return { k: 'is', of: 'self', q: query({ t: ['creature'] }) };
    return null;
  }

  /** Is "that player" the player the event is about? */
  const refersToEventPlayer = (env) => env.eventPlayer === 'triggerPlayer' && (!env.who || env.who === 'triggerPlayer');

  function amount(text, env) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^(\d+|\w+) minus (.+)$/)) && num(m[1])) { const b = h.amount(m[2], env); return b && b.n !== 'x' ? { n: 'minus', a: num(m[1]), b } : null; }
    if ((m = s.match(/^(.+) minus (\d+|\w+)$/)) && num(m[2])) { const a = h.amount(m[1], env); return a && a.n !== 'x' ? { n: 'minus', a, b: num(m[2]) } : null; }
    const them = refersToEventPlayer(env);
    if (them && /^(?:the number of )?cards in (?:that player's|their) hand$/.test(s)) return { n: 'theirHand' };
    if (them && (m = s.match(/^(?:the number of )?(.+?) (?:that player controls|they control)$/))) { const q = h.noun(m[1]); return q && !q.ctl && !q.oth ? { n: 'count', q: query({ ...q, ctl: 'you' }), whose: 'them' } : null; }
    if (/^the amount of life you gained this turn$/.test(s)) return { n: 'turn', f: 'gained', who: 'you' };
    if (/^the number of creatures that died this turn$/.test(s)) return { n: 'turn', f: 'died', who: 'any' };
    if (/^the number of cards you've drawn this turn$/.test(s)) return { n: 'turn', f: 'drawn', who: 'you' };
    if (/^the number of cards in (?:your opponents' hands|target opponent's hand)$/.test(s) && s.includes('your')) return { n: 'hand', who: 'opponent' };
    if ((/^that spell's mana value$/.test(s) || (/^its mana value$/.test(s) && env.itKind === 'spell')) && env.itKind === 'spell' && env.it === 'subject') return { n: 'mv', of: 'subject' };
    if (/^(?:that damage|the damage dealt)$/.test(s) && env.eventAmount) return EVENT;
    return null;
  }

  function each(text, env = {}) {
    const s = text.trim();
    if (/^creature blocking (?:it|~)$/.test(s) && env.it === 'self') return { n: 'blockers' };
    if (/^creature blocking (?:it|~) beyond the first$/.test(s) && env.it === 'self') return { n: 'blockers', over: 1 };
    if (/^creature that died this turn$/.test(s)) return { n: 'turn', f: 'died', who: 'any' };
    if (/^card you've drawn this turn$/.test(s)) return { n: 'turn', f: 'drawn', who: 'you' };
    return amount(s, env);
  }

  // -------------------------------------------------------------------------
  // Payments
  // -------------------------------------------------------------------------
  const MANA = /^\{(?:[wubrgc]|\d+|[wubrg]\/[wubrg])\}(?:\{(?:[wubrgc]|\d+|[wubrg]\/[wubrg])\})*$/;

  /** Something a player can pay: "pay {2}", "discards a land card", "return a land you control to its owner's hand". */
  function payment(text, env) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^pays? (\{.+\})$/))) return MANA.test(m[1]) ? { mana: m[1].toUpperCase() } : /^(?:\{e\})+$/.test(m[1]) ? { energy: m[1].length / 3 } : null;
    if ((m = s.match(/^pays? (\d+) life$/))) return { life: Number(m[1]) };
    if (/^sacrifices? ~$/.test(s) || (s === 'sacrifice it' && env.it === 'self')) return env.permanent && !env.selfGone ? { sacSelf: true } : null;
    if ((m = s.match(/^discards? (an?|one|two|three) (.*?)cards?( at random)?$/))) {
      const q = m[2] ? h.noun(`${m[2]}card`, { zone: 'card' }) : null;
      if ((m[2] && !q) || (m[3] && m[2])) return null;
      return { discard: { count: num(m[1]), ...(q ? { q: query(q) } : {}), ...(m[3] ? { random: true } : {}) } };
    }
    if ((m = s.match(/^exiles? (an?|one|two|three|four|five) (.*?)cards? from (?:your|their) graveyard$/))) { const q = m[2] ? h.noun(`${m[2]}card`, { zone: 'card' }) : null; return m[2] && !q ? null : { gy: { count: num(m[1]), ...(q ? { q: query(q) } : {}) } }; }
    const things = (t) => { const k = t.match(/^(an?|another|one|two|three|four|five) (.+)$/); const q = k && h.noun((k[1] === 'another' ? 'other ' : '') + k[2]); return q && q.ctl !== 'opp' && (!q.oth || env.permanent) ? { q: query({ ...q, ctl: 'you' }), count: k[1] === 'another' ? 1 : num(k[1]) } : null; };
    if ((m = s.match(/^sacrifices? ((?:an?|another|one|two|three|four|five) .+?)(?: of their choice)?$/))) { const x = things(m[1]); return x && { sac: x }; }
    if ((m = s.match(/^returns? (.+? you control) to (?:its owner's hand|their owner's hand|their owners' hands)$/))) { const x = things(m[1]); return x && { bounce: x }; }
    if ((m = s.match(/^taps? (.+? you control)$/)) && /\buntapped\b/.test(m[1])) { const x = things(m[1]); return x && { tap: x }; }
    return h.payMore?.(s, env) ?? null;
  }

  // -------------------------------------------------------------------------
  // Clauses
  // -------------------------------------------------------------------------
  const cap = (t, env) => h.sentence(t, env);
  /** The permanent an effect acted on, when it was a single one. */
  const actedOn = (effs) => { const t = effs[effs.length - 1]?.target; return typeof t === 'string' && SELF_REF.test(t) ? t : null; };

  function clause(text, env) {
    const s = text.trim().replace(/^then /, '');
    let m;
    const O = (t, o) => h.obj(t, env, o);
    if ((m = s.match(/^you ((?:create|draw|scry|surveil|return|exile|untap|tap|put|mill|sacrifice|investigate|destroy)\b.*)$/))) return h.clause(m[1], env);
    if (/^~ .* blocking it$/.test(s)) return h.clause(s.replace(/ it$/, ' ~'), env);
    if ((m = s.match(/^(target .+?|that creature) can't block (~|it) this (?:turn|combat)$/))) { const mine = env.permanent && !env.selfGone && (m[2] === '~' || env.it === 'self'); const o = mine && O(m[1], { group: false }); return o ? [{ kind: 'cantBlockMe', target: o }] : null; }
    if (/^destroy (?:~|it)$/.test(s) && env.permanent && !env.selfGone && (s.endsWith('~') || env.it === 'self')) return [{ kind: 'destroy', target: 'self' }];
    if ((m = s.match(/^remove (an?|one|two|three) \+1\/\+1 counters? from (it|that creature)$/))) { const o = O(m[2]); return o && [{ kind: 'addCounters', target: o, count: -num(m[1]) }]; }
    if ((m = s.match(new RegExp(`^untap up to ${N} (.+)$`))) && !/target/.test(m[2])) { const q = h.noun(m[2]); return q && [{ kind: 'edict', player: 'you', q: query(q), count: num(m[1]), act: 'untap', upTo: true, any: true }]; }
    if ((m = s.match(/^it becomes an? (\d+)\/(\d+) ((?:white|blue|black|red|green) )?([a-z' -]+?) creature(?: with (.+))?$/)) && env.it === 'self' && env.permanent) {
      const st = m[4].split(' ').map((w) => singular.get(w)); const keywords = m[5] ? h.keywordList(m[5]) : [];
      if (st.some((x) => !x) || !keywords || m[3]) return null;
      return [{ kind: 'animate', target: 'self', lasting: true, power: Number(m[1]), toughness: Number(m[2]), subtypes: st, ...(keywords.length ? { keywords } : {}) }];
    }
    if ((m = s.match(/^(.+) if (.+)$/)) && !/^(?:you may|able)/.test(s) && !/^(?:able|you do|they do|possible)\b/.test(m[2])) {
      const c = h.condition(m[2], env);
      const effs = c && h.clause(m[1], env);
      return effs && [{ kind: 'cond', if: c, effects: effs }];
    }
    if ((m = s.match(/^(destroy|exile|tap|untap) (target .+?) and (target .+)$/))) { const a = h.clause(`${m[1]} ${m[2]}`, env); const b = a && h.clause(`${m[1]} ${m[3]}`, env); return b && [...a, ...b]; }
    if ((m = s.match(/^investigate (twice|three times)$/))) return [{ kind: 'namedToken', name: 'Clue', count: m[1] === 'twice' ? 2 : 3 }];
    // The card itself, when it is not a permanent.
    if (!env.permanent && env.trigger && !env.it) { const own = s.replace(/^you may have it (?=deal)/, 'you may have ~ ').replace(/^it (?=deals)/, '~ '); if (own !== s) return h.clause(own, env); }
    // "You may have it deal 3 damage to any target."
    if ((m = s.match(/^you may have (.+?) (deal|get|gain|lose|draw|discard|mill|sacrifice|fight|assign|become)\b (.+)$/))) {
      const effs = h.clause(`${m[1]} ${m[2]}s ${m[3]}`, env);
      return effs && [{ kind: 'may', prompt: cap(`have ${m[1]} ${m[2]} ${m[3]}`, env), effects: effs }];
    }
    if ((m = s.match(/^you may (.+)$/))) { const effs = clause(m[1], env); return effs && [{ kind: 'may', prompt: cap(m[1], env), effects: effs }]; }
    if ((m = s.match(/^(each player|each opponent) may (.+)$/))) return eachMay(m, env);
    if ((m = s.match(/^(that player|its controller|that creature's controller|target player|target opponent) may (.+)$/)) && !/[,.]/.test(m[2])) {
      const who = h.player(m[1], env);
      // Only effects whose "you" cannot be mistaken for the controller of the ability.
      const base = who && /^(draw|discard|mill|gain|lose) /.test(m[2]) && h.clause(`${m[1]} ${m[2].replace(/^(\w+)/, '$1s')}`, { ...env, targets: [...env.targets], who });
      return base ? [{ kind: 'may', who, prompt: cap(m[2], env), effects: base.map((e) => ({ ...e, player: who })) }] : null;
    }
    if ((m = s.match(/^(.+?) unless (.+)$/))) return unless(m[1], m[2], env);
    // --- delayed effects ------------------------------------------------
    if ((m = s.match(/^(.+) at (end of combat|the beginning of the next end step|the beginning of your next upkeep|the beginning of your next end step)$/)) || (m = s.match(/^at (end of combat|the beginning of the next end step|the beginning of your next upkeep|the beginning of your next end step), (.+)$/))) {
      const first = /^at /.test(s);
      const [what, when] = first ? [m[2], m[1]] : [m[1], m[2]];
      const slots = env.targets.length;
      const effs = h.clause(what, env);
      // The objects must be ones the delayed effect still knows; targets are chosen now, not later.
      if (!effs || env.targets.length !== slots || !effs.every((e) => !e.target || SELF_REF.test(e.target)) || JSON.stringify(effs).includes('{"n":"x"}')) return null;
      const at = { 'end of combat': 'endCombat', 'the beginning of your next upkeep': 'yourUpkeep', 'the beginning of your next end step': 'yourEnd' }[when];
      return [{ kind: 'delay', effects: effs, ...(at ? { at } : {}) }];
    }
    // --- combat ---------------------------------------------------------
    const flag = (o, ...keywords) => (o ? [{ kind: 'pump', target: o, power: 0, toughness: 0, keywords }] : null);
    if ((m = s.match(/^(~|it|that creature) (?:deals|assigns) no combat damage this (?:turn|combat)$/)) || (m = s.match(/^prevent all combat damage (~|it|that creature) would deal this turn$/))) return flag(O(m[1]), 'noCombatDamage');
    if ((m = s.match(/^remove (~|it|that creature|target .+?) from combat$/))) { const o = O(m[1], { group: false }); return o && [{ kind: 'removeFromCombat', target: o }]; }
    if ((m = s.match(/^(~|it|that creature|that permanent|target .+?) doesn't untap during (?:your|its controller's) next untap step$/))) { const o = O(m[1]); return o && [{ kind: 'skipUntap', target: o }]; }
    if ((m = s.match(/^(target .+?|that creature) blocks (~|it|this turn) (?:this turn |this combat )?if able$/))) {
      if (m[2] === 'this turn') return flag(O(m[1], { group: false }), 'mustBlock');
      const mine = env.permanent && (m[2] === '~' || env.it === 'self');
      const o = mine && O(m[1], { group: false });
      return o && (o === 'chosen0' || o === 'subject') ? [{ kind: 'provoke', target: o }] : null;
    }
    if ((m = s.match(/^(.+?) attacks? this (?:turn|combat) if able$/))) return flag(O(m[1]), 'mustAttack');
    if ((m = s.match(/^(.+?) must be blocked this (?:turn|combat) if able$/))) return flag(O(m[1], { group: false }), 'mustBeBlocked');
    if ((m = s.match(/^all creatures able to block (target .+?|it|that creature|~) this turn do so$/))) return flag(O(m[1], { group: false }), 'lure');
    if ((m = s.match(/^tap or untap (target .+)$/))) {
      const o = O(m[1], { group: false });
      return o && [{ kind: 'choose', prompt: 'Tap or untap it?', options: [{ text: 'Tap it', effects: [{ kind: 'tap', target: o }] }, { text: 'Untap it', effects: [{ kind: 'untap', target: o }] }] }];
    }
    // --- choices among your own permanents ------------------------------
    const pickOf = (words, act, player = 'you') => {
      const k = words.match(/^(an?|another|one|two|three|four|five) (.+)$/);
      const q = k && h.noun((k[1] === 'another' ? 'other ' : '') + k[2]);
      if (!q || q.ctl === 'opp' || (q.oth && !env.permanent)) return null;
      const { ctl: _ctl, ...rest } = q;
      env.it = undefined; env.itKind = undefined;
      return [{ kind: 'edict', player, q: query(rest), count: k[1] === 'another' ? 1 : num(k[1]), ...(act ? { act } : {}) }];
    };
    if ((m = s.match(/^return (.+ you control) to (?:its owner's hand|their owner's hand|their owners' hands)$/)) && !/target|~/.test(m[1])) return pickOf(m[1], 'hand');
    if ((m = s.match(/^(each player|each opponent|that player) returns (.+?) (?:they control|that player controls) to (?:its|their) owners?'?s? hands?$/)) && !/target|~/.test(m[2])) { const p = h.player(m[1], env); return p && pickOf(m[2], 'hand', p); }
    if ((m = s.match(/^exile (.+ you control)$/)) && !/target|~|^(?:all|each) /.test(m[1])) return pickOf(m[1], 'exile');
    if ((m = s.match(/^sacrifice (another .+)$/))) return pickOf(m[1]);
    if ((m = s.match(/^tap (.+ you control)$/)) && /\buntapped\b/.test(m[1]) && !/target|~/.test(m[1])) return pickOf(m[1], 'tap');
    if ((m = s.match(/^untap (.+ you control)$/)) && !/target|~|^(?:all|each|up to) /.test(m[1])) return pickOf(m[1], 'untap');
    if ((m = s.match(/^put a \+1\/\+1 counter on ((?:an?|another) .+ you control)$/))) return pickOf(m[1], 'counter');
    // --- amounts from the event -----------------------------------------
    if (/\bthat (?:many|much)\b/.test(s) && env.eventAmount && !/that (?:many|much) plus|twice that|half that/.test(s)) {
      const effs = h.clause(s.replace(/\bthat (?:many|much)\b/, '1'), { ...env, targets: [...env.targets], eventAmount: false });
      const n = effs?.length === 1 && (effs[0].count ?? effs[0].amount);
      if (n !== 1 || effs[0].per || !['damage', 'addCounters', 'createTokens', 'namedToken', 'mill', 'gainLife', 'loseLife', 'draw', 'discard', 'edict', 'energy'].includes(effs[0].kind) || /\btarget\b/.test(s)) {
        // Text with targets has to add them to the real environment.
        const again = /\btarget\b/.test(s) && attempt(env, () => { const saved = env.eventAmount; env.eventAmount = false; const r = h.clause(s.replace(/\bthat (?:many|much)\b/, '1'), env); env.eventAmount = saved; return r; });
        return again?.length === 1 && (again[0].count ?? again[0].amount) === 1 && !again[0].per && ['damage', 'addCounters', 'mill', 'gainLife', 'loseLife', 'draw', 'discard'].includes(again[0].kind) ? [{ ...again[0], per: EVENT }] : null;
      }
      return [{ ...effs[0], per: EVENT }];
    }
    if ((m = s.match(/^(~|it|that creature) deals (\d+) damage to (.+)$/)) && (m[1] !== '~' || env.permanent)) {
      const from = m[1] === '~' ? null : env.itKind === 'perm' && env.it === 'subject' ? 'subject' : m[1] === 'it' && env.pair ? undefined : undefined;
      if (from !== 'subject') return null;
      const e = h.clause(`~ deals ${m[2]} damage to ${m[3]}`, env);
      return e?.length === 1 ? [{ ...e[0], from: 'subject' }] : null;
    }
    if ((m = s.match(/^(it|that creature) deals damage equal to its power to (.+)$/)) && env.itKind === 'perm' && env.it === 'subject') {
      const e = h.clause(`~ deals 1 damage to ${m[2]}`, env);
      return e?.length === 1 ? [{ ...e[0], from: 'subject', per: { n: 'power', of: 'subject' } }] : null;
    }
    if (/^that player loses half their life, rounded up$/.test(s)) { const p = h.player('that player', env); return p === 'triggerPlayer' ? [{ kind: 'loseLife', player: p, amount: 1, per: { n: 'theirHalfLife' } }] : null; }
    if ((m = s.match(/^(each player|each opponent) (.+) for each (.+?) they control$/)) || (m = s.match(/^(each player|each opponent) (.+) equal to (the number of .+? they control|the number of cards in their hand)$/))) {
      const inner = { ...env, targets: [...env.targets], who: undefined, eventPlayer: 'triggerPlayer', trigger: true };
      const effs = h.clause(/ for each /.test(s) && !/ equal to /.test(s) ? `that player ${m[2]} for each ${m[3]} they control` : `that player ${m[2]} equal to ${m[3]}`, inner);
      return effs && inner.targets.length === env.targets.length ? [{ kind: 'forPlayers', who: m[1] === 'each player' ? 'eachPlayer' : 'eachOpponent', effects: effs }] : null;
    }
    // --- spells -----------------------------------------------------------
    if ((m = s.match(/^counter (?:that spell|it)(?: unless (?:its controller|that player) pays (?:\{(\d+)\}))?$/)) && env.itKind === 'spell' && env.it === 'subject') return [m[1] ? { kind: 'counterUnlessPay', target: 'subject', amount: Number(m[1]) } : { kind: 'counterSpell', target: 'subject' }];
    if ((m = s.match(/^(that player|each opponent|each player) exiles the top (?:(\w+) cards|card) of their library$/))) { const p = h.player(m[1], env); const n = m[2] ? num(m[2]) : 1; return p && n ? [{ kind: 'mill', player: p, count: n, exile: true }] : null; }
    if ((m = s.match(/^return ~ from your graveyard to (your hand|the battlefield)( tapped)?$/)) && env.fromGraveyard) return [{ kind: 'fromGraveyard', target: 'self', to: m[1] === 'your hand' ? 'hand' : 'battlefield', ...(m[2] ? { tapped: true } : {}) }];
    return null;
  }

  function eachMay(m, env) {
    const inner = { ...env, targets: [...env.targets], who: undefined, eventPlayer: 'triggerPlayer', trigger: true };
    // "Discard their hand and draw seven cards" is one choice with two parts.
    const effs = [];
    for (const part of m[2].split(/ and (?=(?:draw|discard|mill|gain|lose|sacrifice) )/)) {
      const verb = part.match(/^(draw|discard|mill|gain|lose|sacrifice) (.+)$/);
      const one = verb && h.clause(`that player ${verb[1]}s ${verb[2]}`, inner);
      if (!one) return null;
      effs.push(...one);
    }
    if ( inner.targets.length !== env.targets.length || JSON.stringify(effs).includes('"you"')) return null;
    return [{ kind: 'forPlayers', who: m[1] === 'each player' ? 'eachPlayer' : 'eachOpponent', effects: [{ kind: 'may', who: 'triggerPlayer', prompt: cap(m[2], env), effects: effs }] }];
  }

  /** "EFFECT unless someone pays / does something", or "unless CONDITION". */
  function unless(what, how, env) {
    let m;
    const ask = (payText) => cap(payText.replace(/^(\w+?)s /, '$1 '), env);
    if ((m = how.match(/^you ((?:pay|discard|sacrifice|return|tap|exile) .+)$/))) {
      const pay = payment(m[1], env);
      const effs = pay && h.clause(what, env);
      return effs && !env.targets.length ? [{ kind: 'unless', who: 'you', pay, prompt: ask(m[1]), effects: effs }] : null;
    }
    if ((m = how.match(/^(they|that player|its controller|that creature's controller) ((?:pays?|discards?|sacrifices?|returns?) .+)$/))) {
      const pay = payment(m[2], env);
      if (!pay || pay.sacSelf || JSON.stringify(pay).includes('"oth"')) return null;
      const all = what.match(/^(each opponent|each player) (.+)$/);
      if (all) {
        if (m[1] !== 'they' && m[1] !== 'that player') return null;
        const inner = { ...env, targets: [...env.targets], who: undefined, eventPlayer: 'triggerPlayer', trigger: true };
        const effs = h.clause(`that player ${all[2]}`, inner);
        return effs && inner.targets.length === env.targets.length ? [{ kind: 'forPlayers', who: all[1] === 'each player' ? 'eachPlayer' : 'eachOpponent', effects: [{ kind: 'unless', who: 'triggerPlayer', pay, prompt: ask(m[2]), effects: effs }] }] : null;
      }
      const effs = h.clause(what, env);
      const who = effs && (m[1] === 'they' ? env.who ?? (env.trigger ? env.eventPlayer : null) ?? null : h.player(m[1], env));
      return who && who !== 'you' && !/^each/.test(who) ? [{ kind: 'unless', who, pay, prompt: ask(m[2]), effects: effs }] : null;
    }
    const c = h.condition(how, env);
    const effs = c && h.clause(what, env);
    return effs ? [{ kind: 'cond', if: { k: 'not', c }, effects: effs }] : null;
  }

  /** A sentence whose second half leaves out the subject: "~ gets +2/+0 until end of turn and can't be blocked this turn". */
  function sentence(text, env) {
    for (let at = text.indexOf(' and '); at > 0; at = text.indexOf(' and ', at + 5)) {
      const right = text.slice(at + 5);
      if (!/^(?:gains?|gets?|can't|must be|doesn't untap|attacks|blocks|deals no) /.test(right)) continue;
      const r = attempt(env, () => {
        const left = h.parseSentence(text.slice(0, at), env);
        const o = left && actedOn(left);
        if (!o) return null;
        env.it = o; env.itKind = 'perm';
        const more = h.parseSentence(`it ${right}`, env);
        return more && [...left, ...more];
      });
      if (r) return r;
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Effects of several sentences
  // -------------------------------------------------------------------------
  const strip = (s) => s.replace(/\.$/, '');

  /** A reflexive trigger: its targets are chosen when the first part has been done. */
  function reflex(text, env) {
    const inner = { ...env, targets: [], trigger: true, upTo: undefined, eventAmount: false };
    const effs = h.effects(text, inner);
    return effs && [{ kind: 'reflex', text: cap(text, env).replace(/\?$/, '.'), ...(inner.targets.length ? { targets: inner.targets } : {}), ...(inner.upTo ? { upTo: true } : {}), effects: effs }];
  }

  function effects(text, env) {
    const s = strip(text.trim());
    let m;
    if ((m = s.match(/^you may ([^.]+?)\. (if|when) you do, (.+)$/))) {
      const pay = payment(m[1], env);
      if (pay) {
        if (pay.sacSelf) { if (m[2] === 'if') env.selfGone = true; const e2 = m[2] === 'if' ? h.effects(m[3], env) : reflex(m[3], { ...env, selfGone: true }); return e2 && [{ kind: 'unless', who: 'you', pay, prompt: cap(m[1], env), effects: [], then: e2 }]; }
        if (pay.sac?.count === 1) env.paidOne = 'sac';
        const more = m[2] === 'when' ? reflex(m[3], env) : h.effects(m[3], env);
        return more && [{ kind: 'unless', who: 'you', pay, prompt: cap(`${m[1]}: ${m[3]}`, env), effects: [], then: more }];
      }
      const slots = env.targets.length;
      const first = h.clause(`you may ${m[1]}`, env);
      if (first?.length !== 1 || first[0].kind !== 'may' || first[0].cost || env.targets.length !== slots) return null;
      // Things that cannot fail to happen once chosen.
      const sure = (e) => ['draw', 'mill', 'loseLife', 'createTokens', 'namedToken', 'delay'].includes(e.kind) || (e.kind === 'pump' && e.target === 'self');
      if (!first[0].effects.every(sure)) return null;
      const more = m[2] === 'when' ? reflex(m[3], env) : h.effects(m[3], env);
      return more && [{ ...first[0], prompt: cap(`${m[1]}: ${m[3]}`, env), effects: [...first[0].effects, ...more] }];
    }
    if ((m = s.match(/^(that player|its controller|that creature's controller|each opponent|each player) may (pay .+?|discard .+?|sacrifice .+?)\. if (?:they|that player|a player) (?:does|do)(n't)?, (.+)$/))) {
      const pay = payment(m[2], env);
      if (!pay || pay.sacSelf || JSON.stringify(pay).includes('"oth"')) return null;
      const all = /^each/.test(m[1]);
      const who = all ? 'triggerPlayer' : h.player(m[1], env);
      const inner = all ? { ...env, targets: [...env.targets], who: undefined, eventPlayer: 'triggerPlayer', trigger: true } : env;
      const more = who && h.effects(m[4].replace(/^they (\w+?)(e?s?) /, (_x, v) => `that player ${v}s `), inner);
      if (!more || (all && inner.targets.length !== env.targets.length)) return null;
      const e = { kind: 'unless', who, pay, prompt: cap(m[2], env), effects: m[3] ? more : [], ...(m[3] ? {} : { then: more }) };
      return all ? [{ kind: 'forPlayers', who: m[1] === 'each player' ? 'eachPlayer' : 'eachOpponent', effects: [e] }] : [e];
    }
    // Something done only if the source could be sacrificed.
    if ((m = s.match(/^sacrifice (?:~|it)\. if you do, (.+)$/)) && env.permanent && !env.selfGone && (/^sacrifice ~/.test(s) || env.it === 'self')) {
      env.selfGone = true;
      const more = h.effects(m[1], env);
      return more && [{ kind: 'cond', if: { k: 'here' }, effects: [{ kind: 'sacrifice', target: 'self' }, ...more] }];
    }
    if ((m = s.match(/^you may ([^.]*\btarget [^.]+)\. if you do, (.+)$/)) && !env.targets.length) {
      const first = h.clause(m[1], env);
      // The ability only resolves while its one target is legal, so these cannot fail.
      const sure = (e) => ['fromGraveyard', 'exile', 'returnToHand', 'addCounters', 'loseLife', 'toLibrary', 'untap', 'tap', 'damage', 'gainControl'].includes(e.kind) && !(e.count < 0);
      if (!first || env.targets.length !== 1 || env.upTo || /"opt"/.test(env.targets[0]) || !first.every(sure)) return null;
      const more = h.effects(m[2], env);
      return more && env.targets.length === 1 && [{ kind: 'may', prompt: cap(`${m[1]}: ${m[2]}`, env), effects: [...first, ...more] }];
    }
    // Tokens that only stay for a while.
    if ((m = s.match(/^(create .+?)\. (sacrifice|exile) (?:it|them|that token|those tokens|the token|the tokens) at (the beginning of the next end step|end of combat)$/))) {
      const first = h.effects(m[1], env);
      const last = first?.[first.length - 1];
      if (last?.kind !== 'createTokens' || (last.forPlayer && last.forPlayer !== 'you')) return null;
      return [...first.slice(0, -1), { ...last, atEnd: m[2], ...(m[3] === 'end of combat' ? { endAt: 'endCombat' } : {}) }];
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Whole lines and keywords
  // -------------------------------------------------------------------------
  function line(bare, def, base) {
    let m;
    if (!base.creature) return false;
    const kw = (...k) => { def.keywords.push(...k); return true; };
    const FLAGS = {
      '~ must be blocked if able': ['mustBeBlocked'], 'all creatures able to block ~ do so': ['lure'], '~ blocks each combat if able': ['mustBlock'], '~ attacks or blocks each combat if able': ['mustAttack', 'mustBlock'],
      "~ can't attack alone": ['cantAttackAlone'], "~ can't block alone": ['cantBlockAlone'], "~ can't attack or block alone": ['cantAttackAlone', 'cantBlockAlone'], "~ can't block and can't be blocked": ['cantBlock', 'unblockable'],
      "~ can't be blocked and can't block": ['cantBlock', 'unblockable'], "~ can't attack or block": ['cantAttack', 'cantBlock'], "~ can't attack": ['cantAttack'],
    };
    if (FLAGS[bare]) return kw(...FLAGS[bare]);
    if ((m = bare.match(/^~ can't (attack|attack or block|block|be blocked) (unless|if|as long as) (.+)$/))) {
      const c = h.condition(m[3], {});
      if (!c || /kicked|wasCast|theirHand/.test(JSON.stringify(c))) return false;
      const keywords = { attack: ['cantAttack'], block: ['cantBlock'], 'attack or block': ['cantAttack', 'cantBlock'], 'be blocked': ['unblockable'] }[m[1]];
      (def.static ??= []).push({ kind: 'bonus', to: 'self', power: 0, toughness: 0, keywords, if: m[2] === 'unless' ? { k: 'not', c } : c });
      return true;
    }
    const limit = (o) => { if (def.blockLimit) return false; def.blockLimit = o; return true; };
    if ((m = bare.match(/^~ can't be blocked except by (\w+) or more creatures$/)) && num(m[1]) > 2) return limit({ min: num(m[1]) });
    if ((m = bare.match(/^~ can't be blocked except by (.+)$/))) {
      const only = [];
      for (const part of m[1] === 'creatures with flying or reach' ? ['creatures with flying', 'creatures with reach'] : [m[1]].flatMap((x) => (h.noun(x) ? [x] : x.split(/,? and\/or |, | or /)))) { const q = h.noun(part); if (!q || q.ctl) return false; only.push(query(q)); }
      return limit({ only });
    }
    if (/^creatures with (?:power less than ~'s power|less power) can't block (?:it|~)$/.test(bare)) return limit({ weaker: true });
    if (/^~ can't be blocked by creatures with greater power$/.test(bare) || /^creatures with (?:power greater than ~'s power|greater power) can't block (?:it|~)$/.test(bare)) return limit({ stronger: true });
    if ((m = bare.match(/^~ can't block (creatures .+)$/)) && !def.cantBlockQ) { const q = h.noun(m[1]); if (!q || q.ctl) return false; def.cantBlockQ = query(q); return true; }
    if ((m = bare.match(/^you may exert ~ as it attacks\. when you do, (.+)$/))) {
      const env = { targets: [], trigger: true, permanent: true, it: 'self', itKind: 'perm', cardName: base.cardName };
      const effs = h.effects(body(m[1], { who: 'self', defender: 'opp' }), env);
      if (!effs || env.upTo) return false;
      (def.triggers ??= []).push({ on: 'attacks', who: 'self', exert: true, text: h.pretty(m[1], base), ...(env.targets.length ? { targets: env.targets } : {}), effects: effs });
      return true;
    }
    return false;
  }

  function keyword(p, def, base) {
    let m;
    const trig = (t) => { (def.triggers ??= []).push(t); return true; };
    if (!base.creature) return false;
    const grow = (n, t = n) => [{ kind: 'pump', target: 'self', power: n, toughness: t }];
    if (p === 'flanking') { def.keywords.push('flanking'); return trig({ on: 'blockedBy', who: 'self', other: creature({ nk: 'flanking' }), text: 'Flanking', effects: [{ kind: 'pump', target: 'subject', power: -1, toughness: -1 }] }); }
    if ((m = p.match(/^rampage (\d+)$/))) return trig({ on: 'becomesBlocked', who: 'self', text: p, effects: [{ kind: 'pump', target: 'self', power: Number(m[1]), toughness: Number(m[1]), per: { n: 'blockers', over: 1 } }] });
    if (p === 'mentor') return trig({ on: 'attacks', who: 'self', text: 'Mentor', targets: [creature({ atk: true, pcmp: 'lt' })], effects: [{ kind: 'addCounters', target: 'chosen0', count: 1 }] });
    if (p === 'training') return trig({ on: 'attacks', who: 'self', when: { k: 'count', q: creature({ atk: true, ctl: 'you', oth: true, pcmp: 'gt' }), min: 1 }, text: 'Training', effects: [{ kind: 'addCounters', target: 'self', count: 1 }] });
    if (p === 'dethrone') return trig({ on: 'attacks', who: 'self', when: { k: 'more', a: { n: 'life', who: 'opponent' }, b: { n: 'life', who: 'you' }, eq: true }, text: 'Dethrone', effects: [{ kind: 'addCounters', target: 'self', count: 1 }] });
    if ((m = p.match(/^afflict (\d+)$/))) return trig({ on: 'becomesBlocked', who: 'self', text: p, effects: [{ kind: 'loseLife', player: 'opponent', amount: Number(m[1]) }] });
    if ((m = p.match(/^frenzy (\d+)$/))) return trig({ on: 'unblocked', who: 'self', text: p, effects: grow(Number(m[1]), 0) });
    if (p === 'provoke') return trig({ on: 'attacks', who: 'self', text: 'Provoke', targets: [creature({ ctl: 'opp' })], effects: [{ kind: 'may', prompt: 'Untap that creature and have it block this one if able?', effects: [{ kind: 'untap', target: 'chosen0' }, { kind: 'provoke', target: 'chosen0' }] }] });
    if (p === 'ingest') return trig({ on: 'combatDamagePlayer', who: 'self', text: 'Ingest', effects: [{ kind: 'mill', player: 'triggerPlayer', count: 1, exile: true }] });
    if ((m = p.match(/^mobilize (\d+)$/))) return trig({ on: 'attacks', who: 'self', text: p, effects: [{ kind: 'createTokens', count: Number(m[1]), power: 1, toughness: 1, colors: ['R'], subtypes: ['Warrior'], tapped: true, attacking: true, atEnd: 'sacrifice' }] });
    if (p === 'decayed') { def.keywords.push('cantBlock'); return trig({ on: 'attacks', who: 'self', text: 'Decayed: sacrifice it at end of combat', effects: [{ kind: 'delay', at: 'endCombat', effects: [{ kind: 'sacrifice', target: 'self' }] }] }); }
    return false;
  }
  void singular; void KEYWORDS;

  return { unword, modes, nounPre, event, body, ifClause, condition, amount, each, clause, sentence, effects, line, keyword, payment };
}
