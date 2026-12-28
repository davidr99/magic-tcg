// Everything about one permanent, with the abilities it can use.
import type { Action, CardDef, PermanentView, PlayerView } from '@magic-tcg/engine';
import { getDef } from '../../cards';
import { actionsFor, nextTargets, wayLabel, waysOf } from '../../choices';
import { keywordLabel } from '../../keywords';
import { OtherParts } from '../CardView';
import { Modal } from '../Modal';
import { markLabels } from './BattlefieldCard';

export function PermanentPanel({ perm, defs, legal, v, busy, onClose, onInspect, onWay }: {
  perm: PermanentView; defs: Record<string, CardDef>; legal: Action[]; v: PlayerView;
  busy: boolean; onClose: () => void; onInspect: () => void; onWay: (key: string) => void;
}) {
  const def = getDef(perm.cardId, defs);
  const secret = perm.trueCard ? getDef(perm.trueCard, defs) : undefined;
  const ways = waysOf(actionsFor(legal, perm.id));
  const keywords = perm.keywords.filter((k) => k !== 'cantBlock');
  return (
    <Modal title={`${def?.name ?? 'Permanent'}${perm.isToken ? ' (token)' : ''}`} onClose={onClose}
      footer={<><button type="button" class="ghost" onClick={onInspect}>Read full card</button><button type="button" class="primary" onClick={onClose}>Close</button></>}>
      <div class="perm-panel">
        <div class="pp-stats">
          {def?.cardTypes.includes('creature') && <span><b>{perm.power}</b> / <b>{perm.toughness}</b> power / toughness</span>}
          {perm.loyalty !== undefined && <span>Loyalty: <b>{perm.loyalty}</b></span>}
          {perm.damage > 0 && <span class="bad">Damage marked: <b>{perm.damage}</b></span>}
          {perm.plus1Counters !== 0 && <span>{perm.plus1Counters > 0 ? '+1/+1' : '-1/-1'} counters: <b>{Math.abs(perm.plus1Counters)}</b></span>}
          {Object.entries(perm.counters ?? {}).filter(([name, n]) => n > 0 && !(name === 'loyalty' && perm.loyalty !== undefined)).map(([name, n]) => <span key={name}>{name} counters: <b>{n}</b></span>)}
          {markLabels(perm).map((x) => <span key={x}><b>{x}</b></span>)}
          {perm.chosen && <span>Chosen: <b>{perm.chosen.join(', ')}</b></span>}
          <span>Status: <b>{perm.tapped ? 'Tapped' : 'Untapped'}</b>{perm.summoningSick && def?.cardTypes.includes('creature') ? ' · summoning sick' : ''}</span>
          {perm.holds && <span>Holds in exile: <b>{perm.holds.map((c) => getDef(c.cardId, defs)?.name ?? 'a card').join(', ')}</b></span>}
          <span class="muted small">{def?.typeLine}</span>
          {perm.attachedTo && <span class="muted small">Attached to: {perm.attachedTo === 'p1' || perm.attachedTo === 'p2' ? v.players[perm.attachedTo] === v.players[perm.controller] ? 'the player who controls it' : 'the opponent of the player who controls it' : getDef(v.players.p1.battlefield.concat(v.players.p2.battlefield).find((x) => x.id === perm.attachedTo)?.cardId ?? '', defs)?.name ?? 'a permanent'}</span>}
        </div>
        {def?.oracleText && <p class="pp-rules">{def.oracleText}</p>}
        <OtherParts def={def} extraDefs={defs} textClass="pp-rules" />
        {secret && <p class="pp-rules"><b>{secret.name}</b> (only you can see this)<br />{secret.typeLine}<br />{secret.oracleText}</p>}
        {keywords.length > 0 && <div class="pp-keywords">{keywords.map((k) => <span class="kw-chip" key={k}>{keywordLabel(k)}</span>)}</div>}
        {((def?.activated && def.activated.length > 0) || ways.length > 0 || perm.trueCard) && (
          <section>
            <h3>Abilities</h3>
            {ways.length === 0 && <p class="muted small">{perm.loyalty !== undefined ? 'Use one loyalty ability each turn, in your own main phase.' : perm.tapped ? 'This permanent is tapped.' : 'No ability can be activated right now.'}</p>}
            {ways.map((w) => (
              <button type="button" key={w.key} class="primary ability-btn" disabled={busy} onClick={() => onWay(w.key)}>
                {wayLabel(w.actions[0]!, secret ?? def)}{nextTargets(w.actions, []).length > 0 ? ' → choose target' : ''}
              </button>
            ))}
          </section>
        )}
        {def?.mana && <p class="muted small">Mana ability: taps for {def.mana.colors.map((c) => (c === 'any' ? 'any colour' : c === 'C' ? 'colourless' : c)).join(' or ')}. Click it on the battlefield to tap it for mana yourself; whatever your mana does not cover is paid automatically when you cast spells or activate abilities.</p>}
      </div>
    </Modal>
  );
}
