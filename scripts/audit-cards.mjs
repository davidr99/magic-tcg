import { ALL_CARDS } from '../packages/cards/dist/index.js';
const issues = [];
for (const c of ALL_CARDS) {
  const specs = (c.targets ?? []).length;
  const check = (effs, where) => {
    if (!effs) return;
    for (const e of effs) {
      for (const k of ['target']) {
        const v = e[k];
        if (v === 'chosen0' && specs < 1) issues.push(`${c.name} (${where}): ${e.kind} uses chosen0 but has ${specs} target specs`);
        if (v === 'chosen1' && specs < 2) issues.push(`${c.name} (${where}): ${e.kind} uses chosen1 but has ${specs} target specs`);
      }
      if (e.kind === 'fight') { if (specs < 2) issues.push(`${c.name} (${where}): fight needs 2 targets`); }
      if (e.kind === 'counterSpell' || e.kind === 'counterUnlessPay') { if (specs < 1) issues.push(`${c.name}: counter needs target`); }
      if (e.kind === 'discard' && (e.player === 'chosen0')) { /* target player */ }
    }
  };
  check(c.spellEffects, 'spell');
  check(c.etb, 'etb');
  check(c.attackTrigger, 'attack');
  check(c.dies, 'dies');
  check(c.lifeGainTrigger, 'lifeGain');
  (c.activated ?? []).forEach((a, i) => {
    const aspecs = (a.targets ?? []).length;
    for (const e of a.effects) if ((e.target === 'chosen0' && aspecs < 1) || (e.target === 'chosen1' && aspecs < 2)) issues.push(`${c.name} activated[${i}]: ${e.kind} uses target but has ${aspecs} specs`);
  });
  for (const e of c.spellEffects ?? []) {
    if ((e.player === 'chosen0' || e.target === 'chosen0') && specs === 0) issues.push(`${c.name}: chosen0 player effect without target`);
  }
  // targets that are never used (spell) for auto cards
  if (c.autoConverted && specs > 0 && !(c.spellEffects ?? []).some(e => e.target === 'chosen0' || e.player === 'chosen0' || e.a === 'chosen0')) {
    issues.push(`${c.name}: targets ${c.targets.map(t=>t.kind).join(',')} but no chosen0 use (${JSON.stringify(c.spellEffects)})`);
  }
  if (c.cardTypes.includes('land') && !c.mana && !(c.activated?.length)) issues.push(`${c.name}: land without mana or activated`);
}
console.log('issues', issues.length); console.log(issues.slice(0, 60).join('\n'));
