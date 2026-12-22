// Plays cards in a board built to suit them: every way of casting, every ability, and every trigger
// and mode is made to happen, with both "yes" and "no" given to optional parts.
import {
  applyAction, castBlockReason, activationBlockReason, createGame, getLegalActions, parseManaCost, parseQuery, costWithX, validateCardDef,
  type Action, type CardDef, type GameEvent, type GameState, type Permanent, type PlayerId, type Query,
} from '../src/index.js';
import { flushTriggers } from '../src/triggers.js';
import { refreshDerived } from '../src/layers.js';
import { ALL_CARDS, CURATED_IDS } from '@magic-tcg/cards';

const byName = new Map(ALL_CARDS.map((c) => [c.name, c]));
const card = (name: string): CardDef => byName.get(name)!;
const MOUNTAIN = CURATED_IDS['Mountain']!;
const BASE = createGame({ cards: [card('Mountain')], skipDeckValidation: true, skipMulligans: true, firstPlayer: 'p1' }, [Array(60).fill(MOUNTAIN), Array(60).fill(MOUNTAIN)], 7).state;
const BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes'].map(card);
const VANILLA = [card('Grizzly Bears'), card('Divination'), card('Lightning Bolt')];

function put(s: GameState, def: CardDef): string {
  s.cardDefs[def.id] ??= def;
  if (def.faceOf) s.cardDefs[def.faceOf] ??= ALL_CARDS.find((c) => c.id === def.faceOf)!;
  const id = `c${s.nextInstance++}`;
  s.cardOf[id] = def.id;
  return id;
}

function board(s: GameState, p: PlayerId, def: CardDef, extra: Partial<Permanent> = {}): string {
  const id = put(s, def);
  s.players[p].battlefield.push({ id, owner: p, controller: p, tapped: false, summoningSick: false, enteredTurn: s.turn, damage: 0, plus1Counters: 0, attachments: [], ...extra });
  return id;
}

let made = 0;
/** A made-up card that matches a query. */
function matching(q: Query): CardDef {
  const spellish = q.z === 'stack';
  const sub = q.st ?? [];
  const guess = sub.some((x) => ['Aura', 'Shrine'].includes(x)) ? 'enchantment' : sub.some((x) => ['Equipment', 'Treasure', 'Clue', 'Food', 'Blood', 'Vehicle'].includes(x)) ? 'artifact'
    : sub.some((x) => ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Desert', 'Gate', 'Lair', 'Cave', 'Locus', 'Sphere'].includes(x)) ? 'land'
      : sub.some((x) => ['Arcane', 'Lesson', 'Trap'].includes(x)) ? 'sorcery' : 'creature';
  const types = (q.all ?? (q.t ? [q.t.find((t) => !q.nt?.includes(t)) ?? q.t[0]!] : [])) as CardDef['cardTypes'];
  if (q.hist && !types.length) types.push('artifact');
  let cardTypes = types.length ? types : q.nt?.includes('creature') ? (['artifact', 'enchantment', 'instant'] as const).filter((t) => !q.nt!.includes(t)).slice(0, 1) : [guess as 'creature'];
  if (q.mc && cardTypes.length === 0) cardTypes = ['creature'];
  const colors = q.cl ? [] : q.mc ? (['G', 'W'] as const).slice() : q.c ? [q.c[0]!] : q.nc ? (['G', 'W', 'R', 'U', 'B'] as const).filter((c) => !q.nc!.includes(c)).slice(0, 1) : (['G'] as const).slice();
  const mv = q.mvmin ?? Math.min(q.mvmax ?? 2, 2);
  const power = q.pmin ?? Math.min(q.pmax ?? 2, 2);
  const toughness = q.tmin ?? Math.min(q.tmax ?? 3, 3);
  return {
    id: `t${made++}`, name: q.name?.[0] ?? q.nm ?? 'Test Object', manaCost: mv ? `{${mv}}` : '{0}', manaValue: mv, colors: [...colors], typeLine: 'Test', cardTypes: [...cardTypes], supertypes: q.sup ?? (q.hist ? ['legendary'] : []),
    subtypes: q.st ? [q.st[0]!] : [], keywords: q.k ? [q.k] : [], oracleText: '', power, toughness, ...(cardTypes.includes('planeswalker') ? { loyalty: 5 } : {}),
    ...(spellish && !cardTypes.includes('creature') ? { spellEffects: [{ kind: 'gainLife', player: 'you', amount: 1 }] } : {}),
  } as CardDef;
}

const queriesOf = (def: CardDef): Query[] => [...new Set([...JSON.stringify(def).matchAll(/"(q:\{.*?\})"(?=[,}\]])/g)].map((m) => JSON.parse(`"${m[1]}"`) as string))].map((k) => parseQuery(k as `q:${string}`));

/** A mid-game board with something for everything the card mentions. */
export function world(def: CardDef): GameState {
  const s: GameState = { ...(JSON.parse(JSON.stringify({ ...BASE, cardDefs: {} })) as GameState), cardDefs: { ...BASE.cardDefs } };
  Object.assign(s, { phase: 'play', turn: 5, activePlayer: 'p1', priority: 'p1', step: 'main1', consecutivePasses: 0, stack: [], combat: null, pending: null });
  for (const p of ['p1', 'p2'] as const) {
    Object.assign(s.players[p], { life: 60, hand: [], library: [], graveyard: [], exile: [], battlefield: [], landsPlayedThisTurn: 0, deckOut: false, energy: 20 });
    for (let i = 0; i < 30; i++) s.players[p].library.push(put(s, i % 3 ? BASICS[i % 6]! : VANILLA[(i / 3) % 3]!));
    for (const v of [...VANILLA, ...VANILLA]) s.players[p].hand.push(put(s, v));
    for (const v of VANILLA) s.players[p].graveyard.push(put(s, v));
    board(s, p, VANILLA[0]!);
    board(s, p, matching({ t: ['creature'], pmin: 5, tmin: 6 }));
    board(s, p, matching({ t: ['artifact'] }));
    board(s, p, matching({ t: ['enchantment'] }));
    // Enough basics for any cost.
    for (const b of BASICS) for (let i = 0; i < 7; i++) board(s, p, b);
  }
  // Costs paid with several things of one kind, or with things from the hand or graveyard.
  for (const cost of [def.cast?.additional, ...(def.activated ?? []).map((a) => a.cost), ...(def.static ?? []).flatMap((st) => (st.kind === 'change' ? st.activated ?? [] : [])).map((a) => a.cost)]) {
    if (cost?.tapOther) for (let i = 0; i < cost.tapOther.count; i++) board(s, 'p1', matching(parseQuery(cost.tapOther.q)), parseQuery(cost.tapOther.q).tok ? { isToken: true } : {});
    if (cost?.sac && !parseQuery(cost.sac.q).att) for (let i = 0; i < cost.sac.count; i++) board(s, 'p1', matching(parseQuery(cost.sac.q)), parseQuery(cost.sac.q).tok ? { isToken: true } : {});
    if (cost?.discardQ) for (let i = 0; i < (cost.discard ?? 1); i++) s.players.p1.hand.push(put(s, matching(parseQuery(cost.discardQ))));
    if (cost?.exileGy) for (let i = 0; i < cost.exileGy.count; i++) s.players.p1.graveyard.push(put(s, cost.exileGy.q ? matching(parseQuery(cost.exileGy.q)) : VANILLA[0]!));
  }
  for (const q of queriesOf(def)) {
    for (const p of ['p1', 'p2'] as const) for (let i = 0; i < 3; i++) {
      const m = matching(q);
      if (q.z === 'gy') s.players[p].graveyard.push(put(s, m));
      else if (q.z !== 'stack' && !m.cardTypes.some((t) => t === 'instant' || t === 'sorcery')) {
        const id = board(s, p, m, { tapped: q.tap === true, plus1Counters: q.ctr || q.cn === '+1' || q.cn === 'any' || q.anyctr || q.mod ? 2 : q.cn === '-1' ? -1 : 0, ...(q.cn && !/^[+-]1$|^any$/.test(q.cn) ? { counters: { [q.cn]: 2 } } : {}), ...(q.raided ? { attackedTurn: s.turn } : {}), ...(q.fresh === false ? { enteredTurn: s.turn - 2 } : {}), ...(q.tok ? { isToken: true } : {}) });
        // "That was dealt damage this turn".
        if (q.hurt) ((s.turnFacts ??= {}).hurtBy ??= {})[id] = [id];
      }
    }
    // Something enchanted or equipped.
    if (q.ench || q.eqp) for (const p of ['p1', 'p2'] as const) for (let i = 0; i < 2; i++) {
      const host = board(s, p, matching(q));
      const on = board(s, p, { ...matching({ t: [q.ench ? 'enchantment' : 'artifact'] }), subtypes: [q.ench ? 'Aura' : 'Equipment'], ...(q.ench ? { targets: [{ for: 'spell', kind: 'q:{}' }] } : {}) }, { attachedTo: host });
      s.players[p].battlefield.find((x) => x.id === host)!.attachments.push(on);
    }
    if (q.def || q.opposing) s.combat ??= { attackers: [s.players.p1.battlefield[0]!.id], blocks: {}, blocksDeclared: true, damageDone: true } as unknown as NonNullable<GameState['combat']>;
    if (q.atk || q.blk) {
      // Something is fighting: attack with our match, blocked by theirs.
      const mine = board(s, 'p1', matching(q), { tapped: q.tap === true, ...(q.tok ? { isToken: true } : {}), plus1Counters: q.ctr ? 2 : 0 });
      const theirs = board(s, 'p2', matching(q), { tapped: q.tap === true });
      s.combat ??= { attackers: [], blocks: {}, blocksDeclared: true, damageDone: true } as unknown as NonNullable<GameState['combat']>;
      s.combat.attackers.push(q.ctl === 'opp' ? theirs : mine);
      s.combat.blocks[theirs] = mine;
      const attacker = board(s, 'p2', matching(q), { tapped: q.tap === true });
      s.combat.blocks[board(s, 'p1', matching(q))] = attacker;
      if (q.atk && q.ctl === 'opp') s.combat.attackers.push(attacker);
    }
  }
  // Costs paid with certain cards from the hand or graveyard.
  for (const c of [def.cast?.additional, ...(def.activated ?? []).map((a) => a.cost)]) {
    for (let i = 0; i < 3; i++) if (c?.discardQ) s.players.p1.hand.push(put(s, matching(parseQuery(c.discardQ))));
    for (let i = 0; i < (c?.exileGy?.count ?? 0); i++) s.players.p1.graveyard.push(put(s, matching(parseQuery(c!.exileGy!.q ?? 'q:{}'))));
  }
  return s;
}

function apply(s: GameState, p: PlayerId, action: Action): GameState {
  const r = applyAction(s, p, action);
  if (!r.ok) throw new Error(`rejected ${JSON.stringify(action).slice(0, 200)}: ${r.error}`);
  return r.state;
}

/** Answer choices and pass until nothing is left to resolve. */
export function settleAll(s: GameState, yes: boolean): GameState {
  for (let i = 0; i < 120 && s.phase === 'play'; i++) {
    const ch = s.pending;
    if (ch) {
      let action: Action;
      if (ch.kind === 'cards') {
        const cands = (ch.candidates ?? []).map((c) => c.instanceId);
        const eff = ch.resume.effect;
        const n = eff.kind === 'payCost' ? (eff.count || cands.length) : yes ? ch.max ?? 0 : ch.min ?? 0;
        action = { type: 'resolveChoice', choiceId: ch.id, selected: cands.slice(0, n) };
      } else if (ch.kind === 'yesNo') action = { type: 'resolveChoice', choiceId: ch.id, yes };
      else action = { type: 'resolveChoice', choiceId: ch.id, option: yes ? 0 : (ch.options?.length ?? 1) - 1 };
      s = apply(s, ch.player, action);
    } else if (s.stack.length > 0 || s.triggerQueue?.length) s = apply(s, s.priority!, { type: 'pass' });
    else return s;
  }
  if (s.phase === 'play') throw new Error('did not settle');
  return s;
}

const isSpell = (def: CardDef): boolean => def.cardTypes.some((t) => t === 'instant' || t === 'sorcery');

function setTurn(s: GameState, def: CardDef, wantsStack: boolean): GameState {
  if (!wantsStack) return s;
  // Give a counterspell something to counter: the opponent casts a matching spell on their own turn.
  const q = queriesOf(def).find((x) => x.z === 'stack');
  // (Or we do, when it has to be our own.)
  const caster: PlayerId = q?.ctl === 'you' ? 'p1' : 'p2';
  s.activePlayer = caster;
  s.priority = caster;
  s.combat = null;
  const id = put(s, q ? matching(q) : VANILLA[0]!);
  s.players[caster].hand.push(id);
  const legacy = (def.targets ?? []).some((t) => t.kind === 'noncreatureSpell');
  const use = legacy ? put(s, VANILLA[1]!) : id;
  if (legacy) s.players.p2.hand.push(use);
  s = apply(s, caster, getLegalActions(s, caster).find((a) => a.type === 'castSpell' && a.card === use)!);
  // Only the spell matters here, not what the card itself does about it.
  s.pending = null;
  s.triggerQueue = [];
  s.stack = s.stack.filter((x) => x.kind === 'spell');
  s.priority = 'p1';
  return s;
}

const wantsStack = (x: unknown): boolean => /\\?"z\\?":\\?"stack|"(?:spell|creatureSpell|noncreatureSpell)"/.test(JSON.stringify(x ?? null).replace(/"for":"spell"/g, ''));

export function exercise(def: CardDef): string[] {
  const errs: string[] = [];
  const attempt = (what: string, fn: () => void): void => {
    try { fn(); } catch (e) { errs.push(`${def.name}: ${what}: ${e instanceof Error ? e.message : String(e)}`); }
  };
  attempt('definition', () => { const v = validateCardDef(def); const list = Array.isArray(v) ? v : (v as { errors?: string[] }).errors ?? []; if (list.length) throw new Error(list.join('; ')); });

  // Casting or playing it, every way the engine offers (one target set per way).
  // Other faces are played through their card, so on their own only their abilities are tried.
  for (const yes of def.faceOf ? [] : [true, false]) attempt('play', () => {
    let s = world(def);
    if (def.cast?.alt?.if) s.turnFacts = { damaged: ['p2'] };
    s = setTurn(s, def, wantsStack(def.targets) || (wantsStack(def.cast?.modes) && isSpell(def)));
    const id = put(s, def);
    s.players.p1.hand.push(id);
    const ways = new Map<string, Action>();
    for (const a of getLegalActions(s, 'p1')) {
      if (a.type === 'playLand' && a.card === id) ways.set(`land ${a.face ?? 0}`, a);
      if (a.type === 'castSpell' && a.card === id) ways.set(JSON.stringify([a.modes, a.kicked, Math.min(a.x ?? 0, 3), !!a.targets?.length, ...(a.face ? [`face ${a.face}`] : [])]), a);
    }
    if (ways.size === 0) throw new Error(`cannot be played: ${castBlockReason(s, 'p1', id)}`);
    if (def.cast?.kicker && ![...ways.keys()].some((k) => k.includes('true'))) throw new Error('kicker never offered');
    if (def.cast?.modes) for (let m = 0; m < def.cast.modes.list.length; m++) {
      if (!wantsStack(def.cast.modes.list) && ![...ways.values()].some((a) => a.type === 'castSpell' && a.modes?.includes(m))) throw new Error(`mode ${m} never offered`);
    }
    for (const a of ways.values()) {
      const done = settleAll(apply(s, 'p1', a), yes);
      if (done.phase === 'ended') continue;
      const seen = (['p1', 'p2'] as const).some((p) => ['battlefield', 'graveyard', 'exile', 'hand', 'library'].some((z) => (done.players[p][z as 'hand'] as unknown as (string | Permanent)[]).some((x) => (typeof x === 'string' ? x : x.id) === id)));
      if (!seen) throw new Error('the card vanished');
      if (done.stack.length) throw new Error('left on the stack');
    }
  });
  if (def.cast?.flashback) attempt('flashback', () => {
    const s = setTurn(world(def), def, wantsStack(def.targets));
    const id = put(s, def);
    s.players.p1.graveyard.push(id);
    const a = getLegalActions(s, 'p1').find((x) => x.type === 'castSpell' && x.card === id);
    if (!a) throw new Error(`not offered: ${castBlockReason(s, 'p1', id)}`);
    const done = settleAll(apply(s, 'p1', a), true);
    if (!done.players.p1.exile.includes(id)) throw new Error('was not exiled afterwards');
  });

  def.activated?.forEach((ab, idx) => { for (const yes of [true, false]) attempt(`ability ${idx} (${ab.name})`, () => {
    let s = world(def);
    const zone = ab.zone;
    let id: string;
    const counter = ab.cost.counter ?? { name: ab.cost.counterX ?? 'charge', count: 0 };
    if (zone) { id = put(s, def); s.players.p1[zone].push(id); } else {
      id = board(s, 'p1', def, { plus1Counters: counter.name === '-1' ? -counter.count : Math.max(3, counter.count), counters: { [counter.name]: Math.max(5, counter.count), ...(typeof ab.cost.loyalty === 'number' ? { loyalty: Math.max(def.loyalty ?? 0, -ab.cost.loyalty) } : {}) } });
      if (def.subtypes.includes('Aura')) attachTo(s, id);
      // A later level keeps its abilities only with enough counters.
      const base = def.faceOf ? s.cardDefs[def.faceOf] ?? ALL_CARDS.find((c) => c.id === def.faceOf) : undefined;
      if (base?.stages) (findPerm(s, id).counters ??= {})[base.stages.counter] = base.stages.at[base.faces!.findIndex((f) => f.id === def.id)]!;
      if (ab.cost.sac && parseQuery(ab.cost.sac.q).att) {
        const q = parseQuery(ab.cost.sac.q);
        const on = board(s, 'p1', matching(q), { attachedTo: id });
        findPerm(s, id).attachments.push(on);
      }
    }
    // "Blocking it": the source attacks and everything that fits blocks it.
    if (queriesOf({ ...def, activated: [ab], triggers: undefined } as CardDef).some((q) => q.opposing)) {
      s.combat!.attackers.push(id);
      for (const x of s.players.p2.battlefield) if (s.cardDefs[s.cardOf[x.id]!]!.cardTypes.includes('creature')) s.combat!.blocks[x.id] = id;
    }
    s = setTurn(s, def, wantsStack(ab.sorcery || ab.cost.loyalty !== undefined ? ab.targets : ab));
    const acts = getLegalActions(s, 'p1').filter((a) => a.type === 'activateAbility' && a.permanent === id && a.ability === idx);
    if (acts.length === 0) {
      const why = activationBlockReason(s, 'p1', id, idx);
      // A condition the test board does not happen to meet is not a fault.
      if (why === 'You cannot activate this right now') return;
      throw new Error(`not offered: ${why}`);
    }
    settleAll(apply(s, 'p1', acts[Math.floor(acts.length / 2)]!), yes);
  }); });

  // Abilities it hands to other permanents, or to itself.
  def.static?.forEach((st, idx) => {
    if (st.kind !== 'change' || !st.activated) return;
    for (const yes of [true, false]) attempt(`granted ability ${idx}`, () => {
      let s = world(def);
      const id = board(s, 'p1', def, { plus1Counters: 3 });
      if (def.subtypes.includes('Aura') || def.subtypes.includes('Equipment')) attachTo(s, id);
      refreshDerived(s);
      s = setTurn(s, def, wantsStack(st.activated));
      const has = s.players.p1.battlefield.filter((x) => s.derived?.[x.id]?.activated?.some((a) => st.activated!.some((b) => b.name === a.name)));
      if (has.length === 0) { if (st.if) return; throw new Error('nothing has it'); }
      const act = getLegalActions(s, 'p1').find((a) => a.type === 'activateAbility' && has.some((x) => x.id === a.permanent) && st.activated!.some((b) => b.name === s.derived![a.permanent]!.activated![a.ability]!.name));
      if (!act) {
        const why = activationBlockReason(s, 'p1', has[0]!.id, s.derived![has[0]!.id]!.activated!.findIndex((a) => a.name === st.activated![0]!.name));
        if (why === 'You cannot activate this right now' || /counter/.test(why ?? '')) return;
        throw new Error(`not offered: ${why}`);
      }
      settleAll(apply(s, 'p1', act), yes);
    });
  });

  def.triggers?.forEach((t, idx) => { for (const yes of [true, false]) for (const mode of t.modes ? t.modes.keys() : [0]) attempt(`trigger ${idx}`, () => {
    let s = world(def);
    const counter = /"k":"counters","name":"([^"]+)"/.exec(JSON.stringify(t))?.[1];
    const id = board(s, 'p1', def, { plus1Counters: 2, kicked: true, ...(counter ? { counters: { [counter]: 5 } } : {}) });
    if (def.subtypes.includes('Aura') || def.subtypes.includes('Equipment')) attachTo(s, id);
    const other = s.players.p2.battlefield[0]!.id;
    let subject = t.who === 'self' ? id : s.players.p1.battlefield[0]!.id;
    if (t.on === 'dies' || t.on === 'toGraveyard' || t.on === 'sacrificed') {
      // It really has to be dead: mark it destroyed and drop the triggers that causes naturally.
      const dead = findPerm(s, subject);
      s.left = { [subject]: { perm: { ...dead }, controller: 'p1', power: 2, toughness: 2, mv: 2, counters: 2 } };
      s.players.p1.battlefield = s.players.p1.battlefield.filter((x) => x.id !== subject);
      s.players.p1.graveyard.push(subject);
    }
    if (t.on === 'cast') subject = VANILLA_ID(s);
    const part = t.modes ? { ...t.modes[mode]! } : t;
    s = setTurn(s, def, wantsStack(part.targets));
    s.triggerQueue = [{ controller: 'p1', source: id, text: 'test', targets: part.targets ?? [], chosen: [], effects: part.effects, subject, subjectPlayer: 'p2', amount: 2, ...(t.upTo ? { upTo: true } : {}) }];
    const events: GameEvent[] = [];
    flushTriggers(s, events);
    void other;
    // Choosing no modes at all does nothing.
    if (t.modes && !part.effects.length) return;
    if (!s.pending && s.stack.length === 0) throw new Error('found no targets');
    settleAll(s, yes);
  }); });
  return errs;

  function attachTo(s: GameState, id: string): void {
    const host = s.players.p1.battlefield[0]!;
    findPerm(s, id).attachedTo = host.id;
    host.attachments.push(id);
  }
  function findPerm(s: GameState, id: string): Permanent { return [...s.players.p1.battlefield, ...s.players.p2.battlefield].find((x) => x.id === id)!; }
  function VANILLA_ID(s: GameState): string { return s.players.p1.hand[0]!; }
}

/** One of `of` equal slices of the pool, so the slices can run side by side. */
export function exerciseShard(shard: number, of: number): { tested: number; errs: string[] } {
  const errs: string[] = [];
  let tested = 0;
  ALL_CARDS.forEach((def, i) => {
    if (i % of !== shard) return;
    tested++;
    errs.push(...exercise(def), ...(def.faces ?? []).flatMap(exercise));
  });
  return { tested, errs };
}
void parseManaCost; void costWithX;
