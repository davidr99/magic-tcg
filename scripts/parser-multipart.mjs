// Cards with several parts: Sagas, Classes, Cases, level-up creatures, and every layout with more
// than one face. Each part's text is converted by the ordinary clause parser; if any part does not
// convert completely the whole card is rejected. See `faces` in packages/engine/src/types.ts.

const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];
import { COST } from './parser-r2-mana.mjs';
const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
import { isStation, stationCard } from './parser-r2-mana-station.mjs';

const MULTI_LAYOUTS = new Set(['saga', 'class', 'case', 'leveler', 'prototype', 'adventure', 'split', 'transform', 'modal_dfc', 'flip', 'prepare']);

export const isMultipart = (card) => MULTI_LAYOUTS.has(card.layout) || isStation(card);

const colorsOf = (cost) => COLOR_ORDER.filter((c) => (cost ?? '').includes(c));
const union = (a, b) => COLOR_ORDER.filter((c) => a.includes(c) || b.includes(c));

/** `tools`: the build script's parseTypeLine, computeManaValue and stripReminder. */
export function makeMultipart(parser, tools) {
  const { parseTypeLine, computeManaValue, stripReminder } = tools;
  let why = null;
  const reject = (line) => { why ??= line; return null; };

  /** Printed characteristics of one part. */
  function metaOf(card, part, n) {
    const parsed = parseTypeLine(part.type_line ?? card.type_line);
    const cost = part.mana_cost || '';
    const num = (v) => (v !== undefined && /^-?\d+$/.test(v) ? Number(v) : undefined);
    const power = num(part.power), toughness = num(part.toughness);
    return {
      id: n ? `${card.id}#${n}` : card.id, name: part.name, manaCost: cost || null, manaValue: computeManaValue(cost),
      colors: [...(part.colors ?? colorsOf(cost))], typeLine: part.type_line ?? card.type_line,
      cardTypes: parsed.cardTypes, supertypes: parsed.supertypes, subtypes: parsed.subtypes,
      keywords: [], oracleText: part.oracle_text ?? '', rarity: card.rarity,
      ...(power !== undefined ? { power } : {}), ...(toughness !== undefined ? { toughness } : {}),
      ...(n ? { faceOf: card.id, art: card.id } : {}),
    };
  }

  /** Convert one part's rules text. Structural subtypes are hidden from the clause parser and put back afterwards. */
  function convert(card, part, n, text, extra = {}) {
    const meta = metaOf(card, part, n);
    if (meta.manaCost && !COST.test(meta.manaCost)) return reject(`mana cost ${meta.manaCost}`);
    if (meta.cardTypes.some((t) => t === 'planeswalker' || t === 'battle')) return reject('planeswalker or battle face');
    const hidden = { ...meta, subtypes: meta.subtypes.filter((s) => !['Saga', 'Class', 'Case', 'Room', 'Adventure', 'Omen', 'Spacecraft'].includes(s)) };
    parser.part = extra.part ?? { layout: card.layout, n };
    const def = parser.convert({ name: part.name, power: part.power, toughness: part.toughness }, hidden, stripReminder(text ?? part.oracle_text ?? ''));
    parser.part = null;
    if (!def) return reject(parser.rejected ?? 'whole-card check');
    def.subtypes = meta.subtypes;
    return def;
  }

  const linesOf = (text) => stripReminder(text).split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);

  // --- One face, abilities added in stages ---------------------------------
  /** `stages[i]` replaces the card while it has at least `min` of the counter. */
  const staged = (base, name, stages) => ({ ...base, stages: { counter: name, at: stages.map((s) => s.min) }, faces: stages.map((s) => s.def) });

  function saga(card) {
    const lines = linesOf(card.oracle_text);
    const def = sagaPart(card, card, 0, lines);
    return def;
  }
  function sagaPart(card, part, n, lines) {
    let last = 0;
    const text = lines.map((l) => {
      const m = l.match(/^([IVX]+(?:, [IVX]+)*) — (.*)$/);
      if (!m) return l;
      const at = m[1].split(', ').map((r) => ROMAN[r]);
      last = Math.max(last, ...at);
      // Chapters may be named ("Sonic Wings — ..."), which has no rules meaning.
      const body = m[2].replace(/^[A-Z][A-Za-z' ,!-]* — /, '');
      return `When chapter ${at.join('+')} is reached, ${body}`;
    }).filter(Boolean).join('\n');
    if (!last) return reject('saga without chapters');
    const def = convert(card, part, n, text);
    return def && { ...def, saga: { last } };
  }

  function classCard(card) {
    const parts = [{ text: [] }];
    for (const l of linesOf(card.oracle_text)) {
      const m = l.match(/^((?:\{[^}]+\})+): Level (\d+)$/);
      if (m) parts.push({ cost: m[1], text: [] }); else parts.at(-1).text.push(l);
    }
    if (parts.length < 2 || parts.some((p) => p.cost && !COST.test(p.cost))) return reject('class levels');
    let text = [];
    const defs = [];
    for (let i = 0; i < parts.length; i++) {
      text = [...text, ...parts[i].text];
      const def = convert(card, card, i, text.join('\n'), { part: { layout: 'class', level: i + 1 } });
      if (!def) return null;
      const next = parts[i + 1];
      if (next) (def.activated ??= []).push({ name: `Level ${i + 2}`, cost: { mana: next.cost }, effects: [{ kind: 'mark', name: 'classLevel', to: i + 2 }], sorcery: true });
      defs.push(def);
    }
    return staged(defs[0], 'classLevel', defs.slice(1).map((def, i) => ({ min: i + 2, def })));
  }

  function caseCard(card) {
    const lines = linesOf(card.oracle_text);
    const solve = lines.find((l) => l.startsWith('To solve — '));
    const solved = lines.filter((l) => l.startsWith('Solved — ')).map((l) => l.slice(9));
    const own = lines.filter((l) => !/^(?:To solve|Solved) — /.test(l));
    if (!solve || !solved.length) return reject('case layout');
    const cond = solve.slice(11).replace(/\.$/, '');
    const c0 = cond[0].toLowerCase() + cond.slice(1);
    const base = convert(card, card, 0, [...own, `At the beginning of your end step, if ${c0}, solve this Case.`].join('\n'));
    const done = base && convert(card, card, 1, [...own, ...solved].join('\n'));
    return done && staged(base, 'solved', [{ min: 1, def: done }]);
  }

  function leveler(card) {
    const lines = linesOf(card.oracle_text);
    const up = lines.shift()?.match(/^Level up ((?:\{[^}]+\})+)$/);
    if (!up || !COST.test(up[1])) return reject('level up cost');
    const levels = [{ min: 0, text: [], power: card.power, toughness: card.toughness }];
    for (const l of lines) {
      const m = l.match(/^LEVEL (\d+)(?:-\d+|\+)$/);
      const pt = l.match(/^(\d+)\/(\d+)$/);
      if (m) levels.push({ min: Number(m[1]), text: [] }); else if (pt) Object.assign(levels.at(-1), { power: pt[1], toughness: pt[2] }); else levels.at(-1).text.push(l);
    }
    const defs = [];
    for (const [i, lv] of levels.entries()) {
      const def = convert(card, { ...card, power: lv.power, toughness: lv.toughness }, i, [...levels[0].text, ...(i ? lv.text : [])].join('\n'));
      if (!def) return null;
      def.activated = [{ name: 'Level up', cost: { mana: up[1] }, effects: [{ kind: 'named', name: 'level', count: 1 }], sorcery: true }, ...(def.activated ?? [])];
      defs.push(def);
    }
    return staged(defs[0], 'level', defs.slice(1).map((def, i) => ({ min: levels[i + 1].min, def })));
  }

  // --- Two ways to cast one card --------------------------------------------
  function prototype(card) {
    const lines = linesOf(card.oracle_text);
    const m = lines.shift()?.match(/^Prototype ((?:\{[^}]+\})+) — (\d+)\/(\d+)$/);
    if (!m) return reject('prototype line');
    const text = lines.join('\n');
    const base = convert(card, card, 0, text);
    const small = base && convert(card, { ...card, mana_cost: m[1], power: m[2], toughness: m[3], colors: colorsOf(m[1]) }, 1, text);
    return small && { ...base, faces: [{ ...small, castFrom: 'hand', way: 'Prototype' }] };
  }

  function adventure(card) {
    const [front, back] = card.card_faces;
    const omen = /\bOmen\b/.test(back.type_line);
    const base = convert(card, front, 0);
    const spell = base && convert(card, back, 1);
    return spell && { ...base, faces: [{ ...spell, castFrom: 'hand', way: omen ? 'Omen' : 'Adventure', after: omen ? 'shuffle' : 'adventure' }] };
  }

  function prepare(card) {
    const [front, back] = card.card_faces;
    const base = convert(card, front, 0);
    const spell = base && convert(card, back, 1);
    if (!spell || !/"entersPrepared"|"prepared"/.test(JSON.stringify(base))) return spell && reject('never prepared');
    return { ...base, faces: [{ ...spell, castFrom: 'prepared', way: 'Prepared spell' }] };
  }

  /** Targets of the second list follow the first's. */
  const rebase = (x, by) => (by ? JSON.parse(JSON.stringify(x).replace(/"(chosen|controllerOf)(\d)"/g, (_m, w, d) => `"${w}${Number(d) + by}"`)) : x);

  function split(card) {
    const [a, b] = card.card_faces;
    const rooms = /\bRoom\b/.test(a.type_line);
    const fuse = /^Fuse\b/m.test(a.oracle_text) && /^Fuse\b/m.test(b.oracle_text);
    const after = /^Aftermath\b/m.test(b.oracle_text);
    const strip = (t) => linesOf(t).filter((l) => !/^(?:Fuse|Aftermath)$/.test(l)).join('\n');
    const left = convert(card, a, 1, strip(a.oracle_text), { part: { layout: 'split', door: 1 } });
    const right = left && convert(card, b, 2, strip(b.oracle_text), { part: { layout: 'split', door: 2 } });
    if (!right) return null;
    const cost = `${a.mana_cost}${b.mana_cost}`;
    const whole = {
      ...metaOf(card, { ...a, name: card.name, type_line: card.type_line, mana_cost: cost, oracle_text: `${a.oracle_text}\n//\n${b.oracle_text}` }, 0),
      cardTypes: [...new Set([...left.cardTypes, ...right.cardTypes])], supertypes: [...new Set([...left.supertypes, ...right.supertypes])],
      subtypes: [...new Set([...left.subtypes, ...right.subtypes])], colors: union(left.colors, right.colors), autoConverted: true,
    };
    whole.typeLine = card.type_line;
    delete whole.power; delete whole.toughness;
    if (rooms) return room(card, whole, left, right);
    const faces = [{ ...left, castFrom: 'hand', way: 'Cast' }, { ...right, castFrom: after ? 'graveyard' : 'hand', way: after ? 'Aftermath' : 'Cast', ...(after ? { after: 'exile' } : {}) }];
    if (fuse) {
      if ([left, right].some((x) => x.cast || /\{X\}/.test(x.manaCost))) return reject('fused spell with extra casting options');
      const n = left.targets?.length ?? 0;
      if (n + (right.targets?.length ?? 0) > 3) return reject('too many fused targets');
      const targets = [...(left.targets ?? []), ...(right.targets ?? [])];
      faces.push({
        ...whole, id: `${card.id}#3`, faceOf: card.id, art: card.id, castFrom: 'handOnly', way: 'Fuse',
        spellEffects: [...left.spellEffects, ...rebase(right.spellEffects, n)], ...(targets.length ? { targets } : {}),
      });
    }
    return { ...whole, split: true, faces };
  }

  function room(card, whole, left, right) {
    const unlock = (door, part) => ({ name: `Unlock ${part.name}`, cost: { mana: part.manaCost }, effects: [{ kind: 'unlock', door }], sorcery: true });
    const has = (d) => ({ activated: d.activated ?? [], triggers: d.triggers ?? [], static: d.static ?? [] });
    const l = has(left), r = has(right);
    const join = (k) => { const v = [...l[k], ...r[k]]; return v.length ? { [k]: v } : {}; };
    const allowed = new Set(['activated', 'triggers', 'static', 'autoConverted', 'cast']);
    for (const d of [left, right]) {
      const plain = new Set(['id', 'name', 'manaCost', 'manaValue', 'colors', 'typeLine', 'cardTypes', 'supertypes', 'subtypes', 'keywords', 'oracleText', 'rarity', 'faceOf', 'art']);
      const odd = Object.keys(d).find((k) => !plain.has(k) && !allowed.has(k));
      if (odd || d.keywords.length || d.cast) return reject(`room half with ${odd ?? 'keywords or casting options'}`);
    }
    const both = { ...whole, id: `${card.id}#3`, faceOf: card.id, art: card.id, ...join('activated'), ...join('triggers'), ...join('static') };
    const locked = { ...whole, name: `${card.name} (locked)`, id: `${card.id}#4`, faceOf: card.id, art: card.id, manaCost: null, manaValue: 0, colors: [], activated: [unlock(1, left), unlock(2, right)] };
    return {
      ...whole, split: true, room: true,
      faces: [
        { ...left, castFrom: 'hand', way: 'Cast', activated: [...l.activated, unlock(2, right)] },
        { ...right, castFrom: 'hand', way: 'Cast', activated: [...r.activated, unlock(1, left)] },
        both, locked,
      ],
    };
  }

  /** Double-faced cards whose back is reached by transforming (or by disturb). */
  function transform(card) {
    const [front, back] = card.card_faces;
    let text = linesOf(front.oracle_text);
    let disturb;
    text = text.filter((l) => { const m = l.match(/^Disturb ((?:\{[^}]+\})+)$/); if (m) disturb = m[1]; return !m; });
    if (disturb && !COST.test(disturb)) return reject(`disturb ${disturb}`);
    const one = (part, n, lines, fall) => (/\bSaga\b/.test(part.type_line) ? sagaPart(card, part, n, lines) : convert(card, part, n, fall ?? lines.join('\n')));
    const base = one(front, 0, text);
    const other = base && one(back, 1, linesOf(back.oracle_text));
    if (!other) return null;
    // Becoming an Aura without being cast would need something to attach to.
    if (other.subtypes.includes('Aura') && /"kind":"(?:transform|flickerBack)"|"transformed"/.test(JSON.stringify(base))) return reject('transforms into an Aura');
    // The back has no mana cost of its own; its mana value is the front's.
    other.manaValue = base.manaValue;
    if (!disturb && !/"kind":"(?:transform|flickerBack)"|"transformed"|"daybound"/.test(JSON.stringify(base))) return reject('never transforms');
    return { ...base, transforms: true, faces: [{ ...other, art: `${card.id}#back`, transforms: true, ...(disturb ? { castFrom: 'graveyard', way: 'Disturb', castCost: disturb } : {}) }] };
  }

  function modal(card) {
    const [front, back] = card.card_faces;
    const base = convert(card, front, 0);
    const other = base && convert(card, back, 1);
    if (!other) return null;
    // Some modal double-faced cards also transform; the engine then needs to know they may.
    const turns = /"kind":"(?:transform|flickerBack)"/.test(JSON.stringify([base, other]));
    return { ...base, ...(turns ? { transforms: true } : {}), faces: [{ ...other, art: `${card.id}#back`, castFrom: 'hand', way: 'Cast', ...(turns ? { transforms: true } : {}) }] };
  }

  function flip(card) {
    const [front, back] = card.card_faces;
    const base = convert(card, front, 0);
    const other = base && convert(card, { ...back, mana_cost: front.mana_cost, colors: base.colors }, 1);
    if (!other) return null;
    if (!JSON.stringify(base).includes('"kind":"transform"')) return reject('never flips');
    return { ...base, flips: true, faces: [other] };
  }

  const BY_LAYOUT = { saga, class: classCard, case: caseCard, leveler, prototype, adventure, split, transform, modal_dfc: modal, flip, prepare };

  /** The whole card, or null with `rejected` set to the line that stopped it. */
  function convertCard(card) {
    why = null;
    api.rejected = null;
    const def = isStation(card) ? stationCard(card, { convert, staged, reject, linesOf }) : BY_LAYOUT[card.layout](card);
    if (!def) { api.rejected = why ?? 'not understood'; return null; }
    return def;
  }

  const api = { convert: (card) => parser.twice(() => convertCard(card)), rejected: null };
  return api;
}
