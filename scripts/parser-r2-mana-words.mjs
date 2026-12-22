// Conditions and amounts the older rules do not know, mostly from texts about costs and mana.

const query = (o) => `q:${JSON.stringify(o)}`;

export function makeR2Words(t) {
  const { noun, num, N, condition, each, amount } = t;
  const turn = (f, who, min = 1, max) => ({ k: 'turn', f, who, min, ...(max !== undefined ? { max } : {}) });
  const amt = (a, min, max) => ({ k: 'amt', a, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });
  const WHO = { you: 'you', "you've": 'you', 'an opponent': 'opp', 'an opponent has': 'opp', 'a player': 'any' };
  const count = (q, min = 1, max) => ({ k: 'count', q: query(q), min, ...(max !== undefined ? { max } : {}) });

  function whether(text, env = {}) {
    const s = text.trim();
    let m;
    // No commanders, teams or attractions in this game.
    if (/^(?:you control (?:a|your) commander|your commander is on the battlefield|~ is your commander|you control one or more commanders|you control your commander|your commander entered or attacked this turn)$/.test(s)) return { k: 'never' };
    if (/^you weren't the starting player$/.test(s)) return { k: 'wentSecond' };
    if ((m = s.match(/^you control an? (.+?),? or an? (.+)$/))) { const q = noun(`${m[1]} or ${m[2]}`) ?? noun(`${m[1]}s or ${m[2]}s`); if (q) return count({ ...q, ctl: 'you' }); const a = noun(m[1]); const b = noun(m[2]); return a && b ? { k: 'or', any: [count({ ...a, ctl: 'you' }), count({ ...b, ctl: 'you' })] } : null; }
    if ((m = s.match(/^there are no (.+? cards) in your hand$/)) || (m = s.match(/^you have no (.+? cards) in (?:your )?hand$/))) { const q = noun(m[1], { zone: 'card' }); return q && amt({ n: 'cardsIn', zone: 'hand', of: 'you', q: query(q) }, undefined, 0); }
    if (/^a creature left the battlefield under your control this turn$/.test(s)) return turn('leftCreature', 'you');
    if (/^(?:one or more cards|a card|cards) left your graveyard this turn$/.test(s)) return turn('gyLeft', 'you');
    if (/^a creature card was put into your graveyard from anywhere this turn$/.test(s)) return turn('gyCreature', 'you');
    if (/^a nonland permanent left the battlefield this turn$/.test(s)) return turn('leftNonland', 'any');
    if (/^a nonland permanent left the battlefield this turn or a spell was warped this turn$/.test(s)) return { k: 'or', any: [turn('leftNonland', 'any'), turn('warped', 'any')] };
    if ((m = s.match(new RegExp(`^(you've|an opponent has|an opponent) (?:cast|drawn|drew) ${N} or more (spells|cards) this turn$`)))) return turn(m[3] === 'spells' ? 'cast' : 'drawn', WHO[m[1]], num(m[2]));
    if ((m = s.match(/^you've cast another instant or sorcery spell this turn$/))) return turn('castSpell', 'you', env.cost ? 1 : 2);
    if ((m = s.match(/^you've sacrificed an? (.+) this turn$/)) && /^[a-z]+$/.test(m[1])) return turn(`sac:${m[1]}`, 'you');
    if ((m = s.match(/^(?:your life total is (\d+) or (less|greater)|you have at least (\d+) life)$/))) return { k: 'life', ...(m[2] === 'less' ? { max: Number(m[1]) } : { min: Number(m[1] ?? m[3]) }) };
    if (/^a player's life total is less than or equal to half their starting life total$/.test(s)) return { k: 'or', any: [{ k: 'life', max: 10 }, { k: 'oppLife', max: 10 }] };
    if ((m = s.match(new RegExp(`^there are ${N} or more (.+? cards)(?: total)? in all graveyards$`)))) { const q = noun(m[2], { zone: 'gy' }); return q && count(q, num(m[1])); }
    if ((m = s.match(new RegExp(`^an opponent controls at least ${N} more (.+) than you$`)))) { const q = noun(m[2]); return q && amt({ n: 'minus', a: { n: 'count', q: query({ ...q, ctl: 'opp' }) }, b: { n: 'count', q: query({ ...q, ctl: 'you' }) } }, num(m[1])); }
    if ((m = s.match(new RegExp(`^you control (?:at least )?${N}(?: or more)? creatures that share a creature type$`)))) return amt({ n: 'commonType', q: query({ t: ['creature'], ctl: 'you' }) }, num(m[1]));
    if ((m = s.match(new RegExp(`^you control ${N} or more lands with the same name$`)))) return null;
    if (/^your deck contains no land cards$/.test(s)) return null;
    if ((m = s.match(/^(~ entered this turn) or if (you control .+)$/))) { const a = condition(m[1], env); const b = condition(m[2], env); return a && b ? { k: 'or', any: [a, b] } : null; }
    if (/^you have more energy than each opponent$/.test(s)) return null;
    if (/^an opponent lost (?:\d+ or more )?life last turn$/.test(s)) return null;
    return null;
  }

  function per(text, env = {}) {
    const s = text.trim();
    let m;
    if (/^opponent (?:you attacked|who was attacked by you) this turn$/.test(s)) return { n: 'when', if: { k: 'attacked' } };
    if (/^opponent who was dealt damage this turn$/.test(s)) return { n: 'when', if: { k: 'oppDamaged' } };
    if (/^opponent you're attacking$/.test(s)) return { n: 'when', if: { k: 'count', q: query({ t: ['creature'], atk: true, ctl: 'you' }), min: 1 } };
    if (/^creature attacking you$/.test(s)) return { n: 'count', q: query({ t: ['creature'], atk: true, ctl: 'opp' }) };
    if (/^permanent sacrificed this turn$/.test(s)) return { n: 'turn', f: 'sacrificed', who: 'any' };
    if ((m = s.match(/^([a-z]+) you've sacrificed this turn$/)) && m[1] !== 'permanent') return { n: 'turn', f: `sac:${m[1]}`, who: 'you' };
    if (/^card type among permanents you've sacrificed this turn$/.test(s)) return { n: 'sum', all: ['artifact', 'creature', 'enchantment', 'land', 'planeswalker'].map((x) => ({ n: 'when', if: turn(`sac:${x}`, 'you') })) };
    if (/^card you've (?:cycled or )?discarded this turn$/.test(s)) return { n: 'turn', f: 'discarded', who: 'you' };
    if (/^(other )?spell cast this turn$/.test(s) && (env.cost || !s.startsWith('other'))) return { n: 'turn', f: 'cast', who: 'any' };
    if (/^time you've cast (?:a|your) commander from the command zone this game$/.test(s)) return { n: 'const', v: 0 };
    if ((m = s.match(/^(.+? you control) with ([a-z-]+) counters? on (?:it|them)$/))) { const q = noun(m[1]); return q && { n: 'count', q: query({ ...q, cn: m[2] }) }; }
    if ((m = s.match(/^(.+? cards?) in your library$/))) { const q = noun(m[1], { zone: 'card' }); return q && { n: 'cardsIn', zone: 'library', of: 'you', q: query(q) }; }
    if ((m = s.match(/^(.+? cards?) in your hand$/))) { const q = noun(m[1], { zone: 'card' }); return q && { n: 'cardsIn', zone: 'hand', of: 'you', q: query(q) }; }
    if ((m = s.match(/^(.+? cards?) you own in exile and in your graveyard$/))) { const q = noun(m[1], { zone: 'card' }); return q && { n: 'sum', all: ['exile', 'graveyard'].map((zone) => ({ n: 'cardsIn', zone, of: 'you', q: query(q) })) }; }
    if ((m = s.match(/^(.+?) and each (.+)$/))) { const a = each(m[1], env); const b = a && each(m[2], env); return b ? { n: 'sum', all: [a, b] } : null; }
    return null;
  }

  function howMuch(text, env = {}) {
    const s = text.trim();
    let m;
    if ((m = s.match(/^the greatest number of (.+? an opponent controls)$/))) { const q = noun(m[1]); return q && { n: 'count', q: query(q) }; }
    if (/^the greatest number of creatures you control that have a creature type in common$/.test(s)) return { n: 'commonType', q: query({ t: ['creature'], ctl: 'you' }) };
    if (/^the total amount of noncombat damage dealt to your opponents this turn$/.test(s)) return { n: 'turn', f: 'noncombat', who: 'opp' };
    if (/^the (?:greatest )?mana value (?:of a commander you own on the battlefield or in the command zone|among (?:your )?commanders(?: you control)?)$|^the greatest mana value among commanders you control$/.test(s)) return { n: 'const', v: 0 };
    if ((m = s.match(/^(equipped|enchanted) creature's (power|toughness|mana value)$/))) return { n: m[2] === 'mana value' ? 'mv' : m[2], of: 'attachedTo' };
    if ((m = s.match(/^the number of (.+)$/))) return per(m[1], env) ?? per(m[1].replace(/^([a-z' ]+?)s\b/, '$1'), env);
    void amount;
    return null;
  }
  return { condition: whether, each: per, amount: howMuch };
}
