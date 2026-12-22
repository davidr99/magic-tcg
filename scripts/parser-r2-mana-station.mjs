// Cards with station: Spacecraft and Planets that collect charge counters and have more abilities ("8+ | Flying") while
// they have enough of them. Each stage is converted as a card of its own; the engine swaps them (see multipart.ts).

export const isStation = (card) => card.layout === 'normal' && /(?:^|\n)Station(?: \(|\n|$)/.test(card.oracle_text ?? '') && /(?:^|\n)\d+\+ \| /.test(card.oracle_text);

/** Tapping another creature charges it with that creature's power. */
const STATION = () => ({
  name: 'Station', cost: { tapOther: { q: 'q:{"oth":true,"t":["creature"]}', count: 1 } },
  effects: [{ kind: 'named', name: 'charge', count: 1, per: { n: 'paid', of: 'station' } }], sorcery: true,
});

/** `tools`: convert(card, part, n, text), staged(base, counter, stages) and reject(line) of parser-multipart.mjs. */
export function stationCard(card, { convert, staged, reject, linesOf }) {
  const creatureAt = Number(card.oracle_text.match(/It's an artifact creature at (\d+)\+/)?.[1] ?? Infinity);
  if ((card.power !== undefined) !== Number.isFinite(creatureAt)) return reject('station creature level');
  const levels = [{ min: 0, text: [] }];
  for (const l of linesOf(card.oracle_text)) {
    const m = l.match(/^(\d+)\+ \| (.+)$/);
    if (l === 'Station') continue;
    if (m) levels.push({ min: Number(m[1]), text: [m[2]] }); else levels.at(-1).text.push(l);
  }
  if (levels.some((lv, i) => i && lv.min <= levels[i - 1].min)) return reject('station levels');
  if (Number.isFinite(creatureAt) && !levels.some((lv) => lv.min === creatureAt)) return reject('station creature level');
  const defs = [];
  for (let i = 0; i < levels.length; i++) {
    const creature = levels[i].min >= creatureAt;
    const type = creature ? card.type_line.replace(/\bArtifact\b/, 'Artifact Creature') : card.type_line;
    // Before that it has no power or toughness at all.
    const { power, toughness, ...rest } = card;
    const part = { ...rest, type_line: type, ...(creature ? { power, toughness } : {}) };
    const def = convert(card, part, i, levels.slice(0, i + 1).flatMap((lv) => lv.text).join('\n'));
    if (!def) return null;
    def.activated = [STATION(), ...(def.activated ?? [])];
    defs.push(def);
  }
  return staged(defs[0], 'charge', defs.slice(1).map((def, i) => ({ min: levels[i + 1].min, def })));
}
