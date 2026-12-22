// Small families of sentences about Equipment, crews, tokens that arrive attached and mana, each used by a few cards.
// Used by parser-r2-mana.mjs.

const query = (o) => `q:${JSON.stringify(o)}`;
const cap = (s) => s[0].toUpperCase() + s.slice(1);

export function makeR2Last(t) {
  const { effects, condition } = t;
  const EQ = { creature: false, equipment: true, attaches: true, cardName: 'This Equipment' };

  /** Sentences that only make sense together. */
  function wholes(text, env) {
    const s = text.trim().replace(/\.$/, '');
    let m;
    // "Create an Equipment token. Attach it to this creature."
    if ((m = s.match(/^(create an? [^.]*\bequipment artifact token\b.+?)\. attach it to ~$/)) && env.permanent) {
      const e = effects(m[1], env);
      const last = e?.at(-1);
      return last?.kind === 'createTokens' && last.count === 1 ? [...e.slice(0, -1), { ...last, note: true }, { kind: 'attachThese', what: 'mem', to: 'self' }] : null;
    }
    if (!env.targets.length && /^choose two target creatures\. tap those creatures, then unattach all equipment from them$/.test(s)) {
      env.targets.push(query({ t: ['creature'] }), query({ t: ['creature'], diff: true }));
      return ['tap', 'gear'].flatMap((k) => ['chosen0', 'chosen1'].map((x) => (k === 'tap' ? { kind: 'tap', target: x } : { kind: 'unattach', target: `worn:${x}:Equipment` })));
    }
    if (!env.targets.length && (m = s.match(/^tap up to two target creatures\. put a stun counter on each of them$/))) {
      const e = effects('tap up to two target creatures', env);
      return e && env.targets.length === 2 ? [...e, ...['chosen0', 'chosen1'].map((x) => ({ kind: 'named', name: 'stun', count: 1, target: x }))] : null;
    }
    // "... Then if this creature has power 7 or greater, ..."
    if ((m = s.match(/^([^.]+)\. then if (~ has power (\d+) or greater|~'s power is (\d+) or greater), ([^.]+)$/)) && env.permanent && !/\btarget\b/.test(s)) {
      const a = effects(m[1], env);
      const b = a && effects(m[5], env);
      return b ? [...a, { kind: 'cond', if: { k: 'self', q: query({ pmin: Number(m[3] ?? m[4]) }) }, effects: b }] : null;
    }
    return null;
  }

  function clause(text, env) {
    const s = text.trim();
    let m;
    // The Equipment that just entered.
    if ((m = s.match(/^(you may )?attach (?:it|that equipment) to target creature you control$/)) && env.trigger && env.on === 'enters' && env.it === 'subject' && env.q?.st?.length === 1 && env.q.st[0] === 'Equipment' && !env.targets.length) {
      env.targets.push(query({ ctl: 'you', t: ['creature'] }));
      const e = [{ kind: 'attachThese', what: 'subject', to: 'chosen0' }];
      return m[1] ? [{ kind: 'may', prompt: 'Attach that Equipment?', effects: e }] : e;
    }
    if ((m = s.match(/^(you may )?attach target equipment you control with mana value (\d) or (\d) to ~$/)) && env.permanent && !env.targets.length && Number(m[3]) === Number(m[2]) + 1) {
      env.targets.push(query({ ctl: 'you', st: ['Equipment'], mvmin: Number(m[2]), mvmax: Number(m[3]) }));
      const e = [{ kind: 'attachThese', what: 'chosen0', to: 'self' }];
      return m[1] ? [{ kind: 'may', prompt: 'Attach that Equipment?', effects: e }] : e;
    }
    // Two targets, each of them optional.
    if ((m = s.match(/^(destroy|exile|tap|untap) up to one target ([a-z ]+?) and up to one target ([a-z ]+)$/)) && !env.targets.length) {
      const qs = [m[2], m[3]].map((x) => t.noun(x));
      if (qs.some((q) => !q || q.z)) return null;
      env.targets.push(...qs.map((q) => query({ ...q, opt: true })));
      return ['chosen0', 'chosen1'].map((target) => ({ kind: m[1], target }));
    }
    if ((m = s.match(/^~ deals (\d+) damage to target creature and x damage to that creature's controller, where x is (.+)$/)) && !env.targets.length) {
      const per = t.amount(m[2], env);
      const e = per && t.clause(`~ deals ${m[1]} damage to target creature`, env);
      return e && env.targets.length === 1 ? [...e, { kind: 'damage', target: 'controllerOf0', amount: 1, per }] : null;
    }
    // With two players, the damaged player is the opponent.
    if ((m = s.match(/^((?:you may )?(?:destroy target [a-z]+|goad each creature)) that player controls$/)) && env.trigger && env.on === 'combatDamagePlayer') return t.clause(`${m[1]} an opponent controls`, env);
    if ((m = s.match(/^it and ([a-z]+ you control) gain ([a-z ]+) until end of turn$/)) && env.trigger && env.it) {
      const a = t.clause(`it gains ${m[2]} until end of turn`, env);
      const b = a && t.clause(`${m[1]} gain ${m[2]} until end of turn`, env);
      return b ? [...a, ...b] : null;
    }
    if (/^unattach enchanted equipment$/.test(s) && env.permanent) return [{ kind: 'unattach', target: 'attachedTo' }];
    if ((m = s.match(/^(target (?:attacking )?)equipped (creature .+)$/)) && !env.targets.length) {
      const e = t.clause(`${m[1]}${m[2]}`, env);
      if (!e || env.targets.length !== 1 || !env.targets[0].startsWith('q:')) return null;
      env.targets[0] = query({ ...JSON.parse(env.targets[0].slice(2)), eqp: true });
      return e;
    }
    if ((m = s.match(/^~ and (another target creature) each (get|gain) (.+)$/)) && env.permanent && !env.targets.length) {
      const a = t.clause(`~ ${m[2]}s ${m[3]}`, env);
      const b = a && t.clause(`${m[1]} ${m[2]}s ${m[3]}`, env);
      return b ? [...a, ...b] : null;
    }
    return null;
  }

  function statics(line, base) {
    const s = line.trim().replace(/\.$/, '');
    let m;
    if ((m = s.match(/^vehicles you control have crew (\d+)$/))) return [{ kind: 'change', to: query({ ctl: 'you', st: ['Vehicle'] }), activated: [{ name: 'Crew', cost: { crew: Number(m[1]) }, effects: [{ kind: 'animate', target: 'self' }, { kind: 'crewed' }] }], text: `Crew ${m[1]}` }];
    if ((m = s.match(/^each creature you control crews vehicles and stations permanents as though its power were (\d+) greater$/))) return [{ kind: 'bonus', to: query({ ctl: 'you', t: ['creature'] }), power: 0, toughness: 0, keywords: [`helps:crew+station=${m[1]}`] }];
    // "Eldrazi you control have "{T}: Add ..."": said of a creature type.
    if ((m = s.match(/^([a-z]+) (you control have <\d+>)$/)) || (m = s.match(/^([a-z]+) (you control have «\d+»)$/)) || (m = s.match(/^([a-z]+) (you control have "\{t\}: add .+)$/))) {
      const q = t.noun(m[1]);
      const st = q?.st?.length === 1 && Object.keys(q).length === 1 ? t.staticLine(`creatures ${m[2]}`, base) : null;
      return st?.length === 1 && st[0].mana && st[0].to === query({ ctl: 'you', t: ['creature'] }) ? [{ ...st[0], to: query({ ctl: 'you', st: q.st }) }] : null;
    }
    if (base.equipment) {
      if ((m = s.match(/^as long as (you have a full party), prevent all damage that would be dealt to equipped creature$/))) { const c = condition(m[1], {}); return c && [{ kind: 'bonus', to: 'attached', power: 0, toughness: 0, keywords: ['unharmed'], if: c }]; }
      if ((m = s.match(/^(equipped creature gets \+\d+\/\+\d+) and has artifact landwalk$/))) {
        const a = t.staticLine(m[1], EQ);
        return a && [...a, { kind: 'bonus', to: 'attached', power: 0, toughness: 0, keywords: [`walk:${JSON.stringify({ all: ['artifact', 'land'] })}`] }];
      }
    }
    return null;
  }

  /** "Equip—{2}, pay 2 life." */
  function ability(line) {
    const m = line.match(/^equip—((?:\{\d+\})+), pay (\d+) life\.?$/);
    return m ? [{ name: 'Equip', cost: { mana: m[1], life: Number(m[2]) }, targets: [query({ t: ['creature'], ctl: 'you' })], effects: [{ kind: 'attach', target: 'chosen0' }], sorcery: true }] : null;
  }

  function whether(text) {
    const m = text.trim().match(/^an? ([a-z]+) crewed (?:it|~) this turn$/);
    const q = m && t.noun(m[1]);
    return q?.st ? { k: 'count', q: query({ ...q, helped: true }), min: 1 } : null;
  }

  function event(text) {
    if (/^equipped creature and at least one other creature attack$/.test(text)) return [{ on: 'attacks', who: 'attachedTo', it: 'subject', def: { when: { k: 'count', q: query({ atk: true, ctl: 'you', t: ['creature'] }), min: 2 } } }];
    if (/^~ enters and whenever it attacks while saddled$/.test(text)) return [{ on: 'enters', who: 'self', it: 'self' }, { on: 'attacks', who: 'self', it: 'self', def: { when: { k: 'self', q: query({ saddled: true }) } } }];
    if (/^a creature you control enters during combat$/.test(text)) return [{ on: 'enters', who: query({ ctl: 'you', t: ['creature'] }), it: 'subject', def: { when: { k: 'step', at: ['beginCombat', 'declareAttackers', 'declareBlockers', 'combatDamage', 'endCombat'] } } }];
    return null;
  }
  void cap;
  return { effects: wholes, clause, statics, ability, condition: whether, event };
}
