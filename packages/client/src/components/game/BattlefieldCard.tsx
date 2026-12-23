// One permanent on the battlefield, with its badges.
import type { CardDef, PermanentView } from '@magic-tcg/engine';
import { getDef } from '../../cards';
import { keywordShort } from '../../keywords';
import type { AppState } from '../../store';
import { MiniCard } from '../CardView';

const KW_SHORT: Record<string, string> = {
  flying: 'Fly', reach: 'Reach', vigilance: 'Vig', haste: 'Haste', trample: 'Trmp', firstStrike: 'FS', doubleStrike: 'DS',
  deathtouch: 'DT', lifelink: 'LL', hexproof: 'Hex', shroud: 'Shroud', defender: 'Def', menace: 'Men', flash: 'Flash',
  indestructible: 'Ind', prowess: 'Prow', unblockable: 'Unblk', cantBlock: "Can't block",
  cantAttack: "Can't attack", mustAttack: 'Must attack', doesntUntap: "Won't untap", blocksOnlyFlying: 'Blocks fliers', uncounterable: 'Uncounterable', unharmed: 'Protected', harmless: 'Harmless',
  fear: 'Fear', intimidate: 'Intim', shadow: 'Shadow', horsemanship: 'Horse', skulk: 'Skulk', changeling: 'Changeling', infect: 'Infect', wither: 'Wither',
  noCombatDamage: 'No combat dmg', mustBlock: 'Must block', mustBeBlocked: 'Must be blocked', lure: 'Lure', flanking: 'Flank',
  cantAttackAlone: 'No lone attack', cantBlockAlone: 'No lone block',
  proW: 'Pro W', proU: 'Pro U', proB: 'Pro B', proR: 'Pro R', proG: 'Pro G',
};

/** Class level, solved, prepared. */
export function markLabels(perm: PermanentView): string[] {
  const m = perm.marks ?? {};
  return [...(m.classLevel ? [`Level ${m.classLevel}`] : []), ...(m.solved ? ['Solved'] : []), ...(m.prepared ? ['Prepared'] : []), ...(perm.saddled ? ['Saddled'] : []), ...(perm.bearer ? ['Ring-bearer'] : [])];
}

export function BattlefieldCard({ perm, defs, fx, selected, targetable, attackPickable, blockerPickable, attacking, blocking, selectedAsBlocker, onClick, small }: {
  perm: PermanentView; defs: Record<string, CardDef>; fx: AppState['fx'];
  selected?: boolean; targetable?: boolean; attackPickable?: boolean; blockerPickable?: boolean;
  attacking?: boolean; blocking?: boolean; selectedAsBlocker?: boolean; onClick: () => void; small?: boolean;
}) {
  const def = getDef(perm.cardId, defs);
  const isCreature = !!def?.cardTypes.includes('creature');
  const isLand = !!def?.cardTypes.includes('land');
  const kws = perm.keywords.filter((k) => k !== 'cantBlock' || true);
  const shortKws = kws.slice(0, 3).map((k) => KW_SHORT[k] ?? keywordShort(k));
  const secret = perm.trueCard ? getDef(perm.trueCard, defs) : undefined;
  const cls = [
    'perm', isLand ? 'perm-land' : isCreature ? 'perm-creature' : 'perm-other',
    perm.tapped ? 'tapped' : '', selected ? 'selected' : '', targetable ? 'targetable' : '',
    attackPickable ? 'attack-pickable' : '', blockerPickable ? 'blocker-pickable' : '',
    attacking ? 'attacking' : '', blocking ? 'blocking' : '', selectedAsBlocker ? 'selected-blocker' : '',
    perm.summoningSick && isCreature && !perm.keywords.includes('haste') ? 'sick' : '', perm.attachedTo ? 'is-aura' : '',
  ].filter(Boolean).join(' ');
  return (
    <div class={cls} data-perm={perm.id} onClick={onClick} role="button" tabIndex={0} title={`${def?.name ?? 'Permanent'}${secret ? `: ${secret.name}` : ''}${perm.tapped ? ' (tapped)' : ''}`}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }}>
      <MiniCard cardId={perm.cardId} extraDefs={defs} class={small ? 'land-card' : ''} playable={targetable || attackPickable || blockerPickable} selected={selected || selectedAsBlocker} dim={perm.tapped} label={secret?.name} />
      {perm.tapped && <span class="tap-badge" aria-label="Tapped">⟳ TAPPED</span>}
      {isCreature && (
        <span class={`pt-badge ${perm.damage > 0 ? 'hurt' : ''}`} title={`Power / toughness: ${perm.power}/${perm.toughness}${perm.damage ? `, ${perm.damage} damage marked` : ''}`}>
          {perm.power}/{perm.toughness}
        </span>
      )}
      {perm.loyalty !== undefined && <span class={`loyalty-badge ${isCreature ? 'above-pt' : ''}`} title={`Loyalty: ${perm.loyalty}`} aria-label={`Loyalty ${perm.loyalty}`}>{perm.loyalty}</span>}
      {perm.damage > 0 && <span class="damage-badge" title={`${perm.damage} damage marked`}>{perm.damage}</span>}
      {perm.plus1Counters > 0 && <span class="counter-badge" title={`${perm.plus1Counters} +1/+1 counter${perm.plus1Counters === 1 ? '' : 's'}`}>+{perm.plus1Counters}</span>}
      {perm.plus1Counters < 0 && <span class="counter-badge" title={`${-perm.plus1Counters} -1/-1 counters`}>{perm.plus1Counters}</span>}
      {!perm.plus1Counters && perm.counters && Object.entries(perm.counters).filter(([name, n]) => n > 0 && !(name === 'loyalty' && perm.loyalty !== undefined)).slice(0, 1).map(([name, n]) => <span key={name} class="counter-badge" title={`${n} ${name} counter${n === 1 ? '' : 's'}`}>{n} {name}</span>)}
      {!perm.plus1Counters && !Object.values(perm.counters ?? {}).some((n) => n > 0) && markLabels(perm).slice(0, 1).map((x) => <span key={x} class="counter-badge" title={x}>{x}</span>)}
      {perm.summoningSick && isCreature && !isLand && !perm.keywords.includes('haste') && <span class="sick-badge" title="Summoning sickness: cannot attack or use tap abilities yet">zZ</span>}
      {perm.chosen && <span class="chosen-badge" title={`Chosen: ${perm.chosen.join(', ')}`}>{perm.chosen.join(', ')}</span>}
      {shortKws.length > 0 && <span class="kw-badges">{shortKws.map((k) => <span key={k} class="kw-chip" title={k}>{k}</span>)}</span>}
      {attacking && <span class="combat-badge attack">ATTACKING</span>}
      {blocking && <span class="combat-badge block">BLOCKING</span>}
      {perm.attachedTo && <span class="aura-badge" title="Attached to a permanent">{def?.subtypes.includes('Equipment') ? 'EQUIPPED' : 'AURA'}</span>}
      {perm.isToken && <span class="token-badge">TOKEN</span>}
      {fx.some((f) => f.target === perm.id) && (
        <span class="fx-layer" aria-live="polite">
          {fx.filter((f) => f.target === perm.id).map((f) => <span key={f.id} class={`fx fx-${f.kind}`}>{f.text}</span>)}
        </span>
      )}
    </div>
  );
}
