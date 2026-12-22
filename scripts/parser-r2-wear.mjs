// What Equipment says of the creature wearing it when that depends on the creature or the game, and a few families of
// sentences about energy, mana spent and commanders. Used by parser-r2-mana.mjs.

const query = (o) => `q:${JSON.stringify(o)}`;
const not = (c) => ({ k: 'not', c });

export function makeR2Wear(t) {
  const { num, N, effects } = t;
  const EQ = { creature: false, equipment: true, attaches: true, cardName: 'This Equipment' };
  /** One plain sentence about the equipped creature. */
  const plain = (s) => t.staticLine(s, EQ);
  const cond = (s) => t.condition(s, {});
  /** What the wearer has to be: "legendary", "red", "a Warrior". */
  function being(s) {
    const st = plain(`as long as equipped creature is ${s}, it gets +1/+1`);
    return st?.length === 1 && st[0].if?.k === 'host' ? st[0].if : null;
  }
  const when = (list, c) => list?.map((x) => ({ ...x, if: x.if ? { k: 'and', all: [x.if, c] } : c }));

  /** Statics of an Equipment line the older rules could not read. */
  function worn(line) {
    const s = line.trim().replace(/\.$/, '');
    let m;
    if (!/equipped creature/.test(s)) return null;
    // An amount read from the wearer itself.
    const own = { 'for each counter on it': { n: 'countersOn', name: 'any', of: 'attachedTo' }, 'for each of its colors': { n: 'colorsOf', of: 'attachedTo' } };
    if ((m = s.match(/^equipped creature gets \+(\d+)\/\+(\d+) (for each counter on it|for each of its colors)(?:,? and has ([a-z ,]+))?$/))) {
      const more = m[4] ? plain(`equipped creature has ${m[4]}`) : [];
      return more && [{ kind: 'bonus', to: 'attached', power: Number(m[1]), toughness: Number(m[2]), per: own[m[3]] }, ...more];
    }
    if (/^equipped creature gets \+x\/\+x, where x is its mana value$/.test(s)) return [{ kind: 'bonus', to: 'attached', power: 1, toughness: 1, per: { n: 'mv', of: 'attachedTo' } }];
    if ((m = s.match(/^equipped creature gets \+x\/\+(\d+), where x is (.+)$/))) {
      const a = plain(`equipped creature gets +x/+0, where x is ${m[2]}`);
      const b = a && plain(`equipped creature gets +0/+${m[1]}`);
      return b ? [...a, ...b] : null;
    }
    if ((m = s.match(/^(equipped creature gets [^,.]+ for each [^,.]+?) and (is an? .+ in addition to its other types)$/))) {
      const a = plain(m[1]);
      const b = a && plain(`equipped creature ${m[2]}`);
      return b ? [...a, ...b] : null;
    }
    if ((m = s.match(/^equipped creature (.+?) and has protection from (white|blue|black|red|green), (white|blue|black|red|green), and (white|blue|black|red|green)$/))) {
      const all = [plain(`equipped creature ${m[1]}`), ...[m[2], m[3], m[4]].map((c) => plain(`equipped creature has protection from ${c}`))];
      return all.every(Boolean) ? all.flat() : null;
    }
    if (/^as long as equipped creature has defender, it can attack as though it didn't have defender$/.test(s)) return plain('equipped creature can attack as though it didn\'t have defender');
    if ((m = s.match(/^equipped creature can't be blocked as long as its (power|toughness) is (\d+) or (less|greater)$/))) {
      return when(plain("equipped creature can't be blocked"), { k: 'host', q: query({ [`${m[1][0]}${m[3] === 'less' ? 'max' : 'min'}`]: Number(m[2]) }) });
    }
    if ((m = s.match(new RegExp(`^equipped creature has (.+?) as long as ${N} or more equipment are attached to it$`)))) return when(plain(`equipped creature has ${m[1]}`), { k: 'amt', a: { n: 'attachments', on: 'host', st: ['Equipment'] }, min: num(m[2]) });
    if ((m = s.match(/^equipped creature has (nonbasic|artifact|legendary|snow) landwalk$/))) {
      const q = { nonbasic: { t: ['land'], nsup: ['basic'] }, artifact: { all: ['artifact', 'land'] }, legendary: { t: ['land'], sup: ['legendary'] }, snow: { t: ['land'], sup: ['snow'] } }[m[1]];
      return [{ kind: 'bonus', to: 'attached', power: 0, toughness: 0, keywords: [`walk:${JSON.stringify(q)}`] }];
    }
    if ((m = s.match(/^equipped creature has ([a-z ]+) during your turn\. otherwise, it has ([a-z ]+)$/))) {
      const a = plain(`equipped creature has ${m[1]}`);
      const b = a && plain(`equipped creature has ${m[2]}`);
      return b ? [...when(a, { k: 'yourTurn' }), ...when(b, not({ k: 'yourTurn' }))] : null;
    }
    // "lifelink if you control a Cleric, deathtouch if you control a Rogue, and ..."
    if ((m = s.match(/^equipped creature has ([a-z ]+ if [^,.]+(?:, (?:and )?[a-z ]+ if [^,.]+)+)$/))) {
      const out = m[1].split(/, (?:and )?/).map((p) => { const [, kw, c] = p.match(/^([a-z ]+?) if (.+)$/) ?? []; const w = kw && cond(c); return w ? when(plain(`equipped creature has ${kw}`), w) : null; });
      return out.every(Boolean) ? out.flat() : null;
    }
    // "Equipped creature gets +1/+1. As long as it's legendary, ... As long as it's red, ..."
    const list = s.split(/\. /);
    if (list.length < 2 || !/^equipped creature /.test(list[0])) return null;
    let out = plain(list[0]);
    if (!out) return null;
    for (const [i, x] of list.slice(1).entries()) {
      let c = null;
      let does;
      if ((m = x.match(/^(?:as long as|if) it's ([^,]+), it (.+)$/))) { c = being(m[1]); does = m[2]; } else if ((m = x.match(/^it (.+?) as long as (.+)$/))) { c = /\bit\b/.test(m[2]) ? null : cond(m[2]); does = m[1]; }
      if (!c) return null;
      const instead = / instead$/.test(does);
      if (instead && i) return null;
      const more = plain(`equipped creature ${does.replace(/ instead$/, '').replace(/^gets an additional /, 'gets ')}`);
      if (!more) return null;
      out = [...(instead ? when(out, not(c)) : out), ...when(more, c)];
    }
    return out;
  }

  /** Other lines of permanents. */
  function statics(line, base) {
    const s = line.trim().replace(/\.$/, '');
    let m;
    if (base.equipment) { const e = worn(s); if (e) return e; }
    if ((m = s.match(/^(during your turn, )?you may activate equip abilities any time you could cast an instant$/))) return [{ kind: 'rule', rule: 'equipFlash', who: 'you', ...(m[1] ? { turn: 'own' } : {}) }];
    if ((m = s.match(/^((?:as long as [^,]+, )?)each creature you control that's an? ([a-z]+) or an? ([a-z]+) (.+)$/))) return t.staticLine(`${m[1]}each ${m[2]} or ${m[3]} you control ${m[4]}`, base);
    return null;
  }

  /** "Crew 1. Activate only once each turn." */
  function ability(line) {
    const m = line.match(/^crew (\d+)\. activate only once each turn\.?$/);
    return m ? [{ name: 'Crew', cost: { crew: Number(m[1]) }, effects: [{ kind: 'animate', target: 'self' }], once: true }] : null;
  }

  // -------------------------------------------------------------------------
  // Clauses
  // -------------------------------------------------------------------------
  function clause(text, env) {
    const s = text.trim();
    let m;
    // Any spell cast by someone else may be gone by then; that is checked when it happens.
    if (env.trigger && env.on === 'cast' && !env.targets.length && env.it !== 'self' && /^counter that spell$/.test(s)) return [{ kind: 'counterSpell', target: 'subject' }];
    if ((m = s.match(/^you and target (opponent|player) each (draw (?:an?|\w+) cards?|gain \d+ life|lose \d+ life|mill (?:an?|\w+) cards?)$/)) && !env.targets.length) {
      const a = t.clause(`you ${m[2]}`, env) ?? t.clause(m[2], env);
      const b = a && t.clause(`target ${m[1]} ${m[2].replace(/^\w+/, (x) => `${x}s`)}`, env);
      return b ? [...a, ...b] : null;
    }
    if ((m = s.match(/^(you may )?put an? (.+?) card from your hand or graveyard onto the battlefield$/))) {
      const q = t.noun(`${m[2]} card`, { zone: 'card' });
      return q ? [{ kind: 'gather', from: ['hand', 'graveyard'], q: query(q) }, { kind: 'take', ...(m[1] ? { min: 0 } : {}), max: 1, to: 'battlefield' }] : null;
    }
    if ((m = s.match(/^counter up to one target (?:([a-z]+) )?spell$/)) && !env.targets.length) {
      const q = t.noun(`${m[1] ? `${m[1]} ` : ''}spell`, { zone: 'spell' });
      if (!q) return null;
      env.targets.push(query({ z: 'stack', ...q, opt: true }));
      return [{ kind: 'counterSpell', target: 'chosen0' }];
    }
    if ((m = s.match(/^create a number of (.+? tokens?(?: named [a-z' -]+?)?) equal to (.+)$/))) return t.clause(`create x ${m[1]}, where x is ${m[2]}`, env);
    if ((m = s.match(/^for each (.+? spent to cast .+?), draw a card$/))) { const per = t.each(m[1], env); return per && [{ kind: 'draw', player: 'you', count: 1, per }]; }
    // Nobody has a commander here.
    if (/^put .+ \+1\/\+1 counters? on a commander creature you control(?:, where x is .+)?$/.test(s)) return [];
    if ((m = s.match(/^it becomes an artifact creature until end of turn$/)) && env.trigger && env.q?.st?.length === 1 && env.q.st[0] === 'Vehicle') return [{ kind: 'animate', target: 'subject' }];
    return null;
  }

  /** Several sentences that belong together. */
  function wholes(text, env) {
    const s = text.trim().replace(/\.$/, '');
    let m;
    // "You may pay an amount of {E} equal to its mana value. If you do, ..."
    if ((m = s.match(/^(?:(.+?)(?:\. then |, then |\. ))?you may pay an amount of \{e\} equal to (.+?)\. (if|when) you do, (.+)$/))) {
      const first = m[1] ? effects(m[1], env) : [];
      if (!first) return null;
      if (/\btarget\b/.test(m[2])) return null;
      const it = env.targets.length === 1 && /^that (?:permanent|card|creature|artifact)'s mana value$/.test(m[2]) ? { n: 'mv', of: 'chosen0' } : t.amount(m[2], env);
      if (!it || (m[3] === 'when' && /\btarget\b/.test(m[4]))) return null;
      const e2 = { ...env, targets: [...env.targets] };
      const then = effects(m[4], e2);
      if (!then || e2.targets.length !== env.targets.length || e2.upTo !== env.upTo) return null;
      return [...first, { kind: 'unless', who: 'you', pay: { energy: 0, energyPer: it }, prompt: 'Pay the energy?', effects: [], then }];
    }
    return null;
  }

  /** Conditions. */
  function whether(text, env = {}) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^it was an? (legendary) spell$/)) && env.targets?.length === 1 && /"z":"stack"/.test(env.targets[0])) return { k: 'is', of: 'chosen0', q: query({ z: 'stack', sup: [m[1]] }) };
    return null;
  }

  function event(text) {
    if (/^you choose a creature as your ring-bearer$/.test(text)) return [{ on: 'ringTempts', player: 'you', it: 'subject', def: { when: { k: 'is', of: 'subject', q: query({ t: ['creature'] }) } } }];
    return null;
  }

  function reword(text) {
    let out = text
      // "Threshold — Add {B}{B}{B}{B}{B} instead if ...": it changes the line before it.
      .replace(/^(Add (?:\{[WUBRGC]\})+)\.\n[A-Z][a-z]+ — (Add (?:\{[WUBRGC]\})+ instead if [^\n]+)$/m, '$1. $2')
      .replace(/^(Whenever you attack with) ~ and\/or your commander,/gm, '$1 ~,')
;
    // Things only a commander could make happen.
    out = out.split('\n').filter((l) => !/^(?:[A-Z][^—\n]* — )?Whenever (?:you attack with your commander|your commander (?:attacks|enters|dies))\b/.test(l)).join('\n');
    return out.trim() ? out : text;
  }
  return { statics, ability, clause, effects: wholes, condition: whether, event, reword };
}
