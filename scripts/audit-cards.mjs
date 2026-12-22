// Consistency audit of every playable card: each chosen target an effect refers to must exist, and
// each declared target must be used. Usage: node scripts/audit-cards.mjs [max lines]
import { ALL_CARDS } from '../packages/cards/dist/index.js';

const issues = [];
/** One spell, mode, trigger or ability: its targets and the effects that use them. */
function check(label, targets, effects, aura = false) {
  const n = (targets ?? []).length;
  // Emblems and tokens with abilities, abilities handed out (checked separately below) and a "when you do" part have targets of their own.
  const nested = [];
  const text = JSON.stringify(effects ?? [], (k, v) => {
    if (v?.kind === 'reflex') { check(`${label} (when you do)`, v.targets, v.effects); return undefined; }
    if (k === 'change') return undefined;
    if (k !== 'triggers' && k !== 'abilities') return v;
    nested.push(...(Array.isArray(v) ? v : [...(v.triggers ?? []), ...(v.activated ?? [])]));
    return undefined;
  });
  nested.forEach((x, i) => { for (const part of x.modes ?? [x]) check(`${label} nested ${i + 1}`, part.targets, part.effects); });
  // (A group can speak of a target too: "each other creature that shares a color with it".)
  const used = new Set([...text.matchAll(/"@?(?:worn:)?(?:chosen|controllerOf|ownerOf)(\d)(?:\\*"|:)/g)].map((m) => Number(m[1])));
  // A target may be described by an earlier one.
  for (const m of JSON.stringify(targets ?? []).matchAll(/@chosen(\d)/g)) used.add(Number(m[1]));
  // These effects always act on their targets by position.
  if (/"kind":"fight"/.test(text) && !/"[ab]":"(?:self|subject|attachedTo)"/.test(text)) { used.add(0); used.add(1); }
  if (/"kind":"counter(Spell|UnlessPay)"(?!,"target":"subject")/.test(text)) used.add(0);
  // "The player who is not the target"; "for each of those targets".
  if (/"otherThan0"/.test(text)) used.add(0);
  if (/"of":"targets"/.test(text)) for (let i = 0; i < n; i++) used.add(i);
  // "That player controls" after one targeted opponent: with two players that is the opponent.
  if (/ctl\\*":\\*"opp/.test(text)) for (let i = 0; i < n; i++) if ((targets[i].kind ?? targets[i]) === 'opponent') used.add(i);
  for (const i of used) if (i >= n) issues.push(`${label}: uses target ${i + 1} but declares ${n}`);
  if (!aura) for (let i = 0; i < n; i++) if (!used.has(i)) issues.push(`${label}: target ${i + 1} is never used (${text.slice(0, 160)})`);
}

for (const c of ALL_CARDS.flatMap((x) => [x, ...(x.faces ?? [])])) {
  const aura = c.subtypes.includes('Aura');
  check(c.name, c.targets, [...(c.spellEffects ?? []), ...(c.etb ?? [])], aura);
  for (const [where, effects] of Object.entries({ dies: c.dies, attack: c.attackTrigger, lifeGain: c.lifeGainTrigger, landfall: c.landfallTrigger })) check(`${c.name} (${where})`, [], effects);
  (c.cast?.modes?.list ?? []).forEach((m, i) => check(`${c.name} mode ${i + 1}`, m.targets, m.effects));
  for (const w of [...(c.cast?.ways ?? []), ...(c.cast?.extras ?? [])]) if (w.spell) check(`${c.name} (${w.name})`, w.spell.targets, w.spell.effects);
  (c.activated ?? []).forEach((a, i) => check(`${c.name} ability ${i + 1}`, a.targets, a.effects));
  (c.triggers ?? []).forEach((t, i) => {
    if (t.modes) (t.modes.list ?? t.modes).forEach((m, k) => check(`${c.name} trigger ${i + 1} mode ${k + 1}`, m.targets, m.effects));
    else check(`${c.name} trigger ${i + 1}`, t.targets, t.effects);
  });
  JSON.stringify([c.static, c.spellEffects, c.etb, c.triggers, c.activated, c.cast], (k, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v) && (v.kind === 'change' || k === 'change')) {
      for (const a of [...(v.activated ?? []), ...(v.triggers ?? [])]) check(`${c.name} grants "${a.name ?? a.text}"`, a.targets, a.effects);
    }
    return v;
  });
  if (c.cardTypes.includes('land') && !c.mana && !c.activated?.length && !c.static?.length && !c.triggers?.length && !c.cloneOf) issues.push(`${c.name}: land without mana or abilities`);
}
console.log(`${ALL_CARDS.length} cards audited, ${issues.length} issues`);
console.log(issues.slice(0, Number(process.argv[2] ?? 60)).join('\n'));
if (issues.length) process.exitCode = 1;
