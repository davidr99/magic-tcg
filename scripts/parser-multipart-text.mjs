// Rules text that only appears on cards with several parts (transforming, day and night, chapters,
// levels, doors, prepared spells). card-parser.mjs asks here first; every function returns null or
// false for text it does not know.

/** `part`: which part of which layout is being read, or null for an ordinary card. */
export function multipartClause(s, env, part, { obj, condition, effects }) {
  let m;
  // "..., then if you control three or more Wizards, transform this."
  if ((m = s.match(/^if (.+?), (?!instead\b)(.+)$/)) && part && !/ instead\b/.test(s)) {
    const c = condition(m[1], env);
    const slots = env.targets.length;
    // "if it has three or more charge counters on it, remove those counters and transform it"
    const off = m[2].match(/^(you may )?remove (?:those counters|them|all of them)(?:,| and) (.+)$/);
    if (off) {
      const e = c?.k === 'counters' && effects(off[2], env);
      if (!e || env.targets.length !== slots) return null;
      const all = [{ kind: 'named', name: c.name, count: -1000 }, ...e];
      return [{ kind: 'cond', if: c, effects: off[1] ? [{ kind: 'may', prompt: `Remove the ${c.name} counters and transform it.`, effects: all }] : all }];
    }
    const e = c && effects(m[2], env);
    return e && env.targets.length === slots ? [{ kind: 'cond', if: c, effects: e }] : null;
  }
  if ((m = s.match(/^(?:transform|flip|convert) (.+)$/))) {
    if ((m[1] === '~ at the beginning of the next upkeep') && part && env.permanent && !env.selfGone) return [{ kind: 'delay', at: 'upkeep', effects: [{ kind: 'transform', target: 'self' }] }];
    if (/^(?:~|it|him|her)$/.test(m[1])) return part && env.permanent && !env.selfGone && (m[1] === '~' || env.it === 'self') ? [{ kind: 'transform', target: 'self' }] : null;
    const o = /^(?:up to one )?target /.test(m[1]) ? obj(m[1], env, { group: false }) : /^all /.test(m[1]) ? obj(m[1], env) : null;
    return o ? [{ kind: 'transform', target: o }] : null;
  }
  if ((m = s.match(/^remove (a|an|one) ([a-z]+) counter from ~$/)) && part && env.permanent && !env.selfGone && m[2] !== 'lore') return [{ kind: 'named', name: m[2], count: -1 }];
  if ((m = (env.it === 'self' ? s.replace(/^exile it/, 'exile ~') : s).match(/^exile ~,? then return (?:it|~|him|her) to the battlefield transformed under (your|its owner's|his owner's|her owner's) control$/))) {
    return part && env.permanent && !env.selfGone ? [{ kind: 'flickerBack', ...(m[1] === 'your' ? {} : { ownerControls: true }) }] : null;
  }
  if (/^exile (?:~|it),? then return/.test(s)) return null;
  if ((m = s.match(/^return (~|it) (?:from your graveyard )?to the battlefield transformed under (your|its owner's) control( at the beginning of the next end step)?$/)) && part && (env.selfGone || (env.subjectGone && m[1] === '~'))) {
    const back = [{ kind: 'fromGraveyard', target: 'self', to: 'battlefield', transformed: true, ...(m[2] === 'your' ? {} : { ownerControls: true }) }];
    return m[3] ? [{ kind: 'delay', effects: back }] : back;
  }
  if ((m = s.match(/^it becomes (day|night)$/))) return [{ kind: 'setDay', to: m[1] }];
  if (/^solve ~$/.test(s) && part) return [{ kind: 'mark', name: 'solved', to: 1 }];
  if ((/^~ becomes prepared$/.test(s) || (/^it becomes prepared$/.test(s) && env.it === 'self')) && part?.layout === 'prepare' && env.permanent && !env.selfGone) return [{ kind: 'mark', name: 'prepared', to: 1 }];
  return null;
}

export function multipartCondition(s, { noun, query, num }) {
  let m;
  if (/^~ (?:is|isn't) prepared$/.test(s)) return / is /.test(s) ? { k: 'mark', name: 'prepared' } : { k: 'not', c: { k: 'mark', name: 'prepared' } };
  if ((m = s.match(/^(?:there are|you have) (\w+) or more (?:(.+) )?cards in your graveyard$/)) && num(m[1])) {
    const q = m[2] ? noun(`${m[2]} card`, { zone: 'gy' }) : { z: 'gy' };
    return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: num(m[1]) } : null;
  }
  if ((m = s.match(/^(?:there's|there is) an? (.+ card) in your graveyard$/))) {
    const q = noun(m[1], { zone: 'gy' });
    return q ? { k: 'count', q: query({ ...q, ctl: 'you' }), min: 1 } : null;
  }
  if (/^no spells were cast last turn$/.test(s)) return { k: 'lastTurnSpells', max: 0 };
  if (/^a player cast two or more spells last turn$/.test(s)) return { k: 'lastTurnSpells', min: 2 };
  if ((m = s.match(/^it's (day|night)$/))) return { k: 'day', is: m[1] };
  if (/^it's neither day nor night$/.test(s)) return { k: 'day' };
  return null;
}

export function multipartEvent(s, part, { noun, query, eventOf, num }) {
  let m;
  if ((m = s.match(/^you attack with (exactly )?(\w+)( or more)? creatures$/)) && part && num(m[2]) > 1 && !!m[1] !== !!m[3]) {
    return [{ on: 'youAttack', attackers: { min: num(m[2]), ...(m[1] ? { max: num(m[2]) } : {}) } }];
  }
  const self = (on, extra = {}) => ({ on, who: 'self', it: 'self', ...extra });
  if ((m = s.match(/^chapter ([\d+]+) is reached$/))) return part ? [self('chapter', { chapters: m[1].split('+').map(Number) })] : null;
  if (/^(?:~|this) transforms into ~$/.test(s)) return part ? [self('transforms')] : null;
  if (/^~ enters or transforms into ~$/.test(s)) return part ? [self('enters'), self('transforms')] : null;
  if ((m = s.match(/^~ becomes level (\d+)$/))) return part?.layout === 'class' ? [self('levels', { nth: Number(m[1]) })] : null;
  if (/^you unlock this door$/.test(s)) return part?.door ? [self('unlocked', { nth: part.door })] : null;
  if (/^equipped creature transforms$/.test(s)) return [{ on: 'transforms', who: 'attachedTo', it: 'subject' }];
  if ((m = s.match(/^(an?|another) (.+?) transforms$/))) {
    const q = noun((m[1] === 'another' ? 'other ' : '') + m[2]);
    return q ? [{ on: 'transforms', who: query(q), it: 'subject' }] : null;
  }
  if ((m = s.match(/^(.+) and whenever you fully unlock a room$/))) {
    const first = eventOf(m[1]);
    return first?.length === 1 ? [{ ...first[0], it: undefined }, { on: 'unlocked', who: query({ st: ['Room'], ctl: 'you' }), nth: 3 }] : null;
  }
  if (/^day becomes night or night becomes day$/.test(s)) return [{ on: 'dayChanges', player: 'any', it: 'self' }];
  if (/^the beginning of your (?:first|precombat) main phase$/.test(s)) return [{ on: 'main1', player: 'you', eventPlayer: 'triggerPlayer', it: 'self' }];
  return null;
}

export function multipartLine(p, def, part, { noun, query }) {
  let m;
  if ((m = p.match(/^craft with ([a-z]+) ((?:\{(?:[wubrgc]|\d+)\})+)$/)) && part?.layout === 'transform' && part.n === 0) {
    const q = noun(m[1]);
    if (!q) return false;
    (def.activated ??= []).push({ name: `Craft with ${m[1]}`, cost: { mana: m[2].toUpperCase(), craft: query(q) }, effects: [{ kind: 'flickerBack', fromExile: true }], sorcery: true });
    return true;
  }
  if ((p === 'daybound' || p === 'nightbound') && part) { def.daybound = p === 'daybound' ? 'day' : 'night'; return true; }
  if (p === '~ enters prepared' && part?.layout === 'prepare') { def.entersPrepared = true; return true; }
  if (/^if it's neither day nor night, it becomes day as ~ enters$/.test(p)) { def.entersDay = true; return true; }
  // On the back of a card this only ever matters while leaving the battlefield or the stack.
  if (/^if ~ would be put into a graveyard from anywhere, exile it instead$/.test(p) && part?.layout === 'transform' && part.n === 1) { def.exileInstead = true; return true; }
  if ((m = p.match(/^as ~ enters, you may pay (\d+) life\. if you don't, it enters tapped$/)) && part?.n === 1 && def.cardTypes.includes('land')) { def.entersPay = Number(m[1]); return true; }
  return false;
}
