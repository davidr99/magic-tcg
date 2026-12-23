// The game board: battlefields, stack, combat, hand, prompts and log/chat.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Action, PermanentView, PlayerId, PlayerSideView, PlayerView } from '@magic-tcg/engine';
import type { ServerMessage } from '@magic-tcg/protocol';
import { STEP_LABELS, cardName, cardImageUrl, getDef } from '../cards';
import { keywordLabel, keywordShort } from '../keywords';
import { actionsFor, matching, nextTargets, waysOf, wayLabel, type CardAction } from '../choices';
import { act, markChatRead, send, update, type AppState } from '../store';
import { CardBack, ManaCost, MiniCard, OtherParts } from './CardView';
import { Chat } from './Chat';
import { Modal } from './Modal';
import { ChoicePrompt, EndSummary, SetupPanel } from './Prompts';

const other = (p: PlayerId): PlayerId => (p === 'p1' ? 'p2' : 'p1');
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

const MANA_ORDER = ['W', 'U', 'B', 'R', 'G', 'C'];
const MANA_NAMES: Record<string, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green', C: 'colorless' };

/** A player's unspent mana: one orb for each colour they have, with how much. */
function ManaPool({ side }: { side: PlayerSideView }) {
  const orbs = (list: readonly string[] | undefined, special: boolean) => MANA_ORDER.map((c) => {
    const n = (list ?? []).filter((m) => m === c).length;
    if (!n) return null;
    const text = `${n} ${MANA_NAMES[c]} mana${special ? ' with a restriction, a bonus or a longer life' : ''}`;
    // Keyed by the amount too, so that it pops when the number changes.
    return <span key={`${c}${special ? '*' : ''}${n}`} class={`mana-orb orb-${c.toLowerCase()} ${special ? 'special' : ''}`} role="img" title={text} aria-label={text}>{n}</span>;
  });
  return <span class="mana-pool" aria-live="polite">{orbs(side.mana, false)}{orbs(side.tiedMana, true)}</span>;
}

function PlayerBar({ side, playerId, name, mine, active, away, targetable, onClick, onPile }: {
  side: PlayerSideView; playerId: PlayerId; name: string; mine: boolean; active: boolean; away?: number | null;
  targetable?: boolean; onClick?: () => void; onPile: (zone: 'graveyard' | 'exile') => void;
}) {
  return (
    <div class={`player-bar ${mine ? 'mine' : 'theirs'} ${active ? 'active' : ''} ${targetable ? 'targetable' : ''}`} onClick={targetable ? onClick : undefined} role={targetable ? 'button' : undefined} title={targetable ? `Target ${name}` : undefined}>
      <span class="pname">{active && <span class="turn-dot" aria-label="Active player">●</span>} {name}{away != null && <span class="away"> · disconnected ({away}s)</span>}</span>
      <span class="life-total" title={`${name} life total`}>
        <span class="life-label">LIFE</span>
        <b class={side.life <= 5 ? 'low' : ''}>{side.life}</b>
      </span>
      <ManaPool side={side} />
      <span class="counts">
        {!!side.poison && <span class="count" title="Poison counters: ten lose the game">Poison <b class="low">{side.poison}/10</b></span>}
        {!!side.energy && <span class="count" title="Energy counters">Energy <b>{side.energy}</b></span>}
        {!!side.experience && <span class="count" title="Experience counters">Experience <b>{side.experience}</b></span>}
        {side.monarch && <span class="count" title="The monarch draws an extra card each turn">♛ Monarch</span>}
        {(side.emblems ?? []).map((x) => <span key={x.id} class="count emblem" title={x.text}>✦ Emblem</span>)}
        {!!side.phased?.length && <span class="count" title={side.phased.map((c) => cardName(c.cardId)).join(', ')}>Phased out <b>{side.phased.length}</b></span>}
        {side.initiative && <span class="count" title="Ventures into the Undercity each upkeep">Initiative</span>}
        {side.dungeon && <span class="count" title={side.dungeon.name}>Dungeon: {side.dungeon.room}</span>}
        {!!side.speed && <span class="count" title="Speed: goes up once on each of your turns when an opponent loses life; 4 is max speed">Speed <b>{side.speed}</b></span>}
        {!!side.ring && <span class="count" title="Times the Ring has tempted this player">Ring <b>{side.ring}</b></span>}
        <span class="count" title="Cards in library">Library <b>{side.libraryCount}</b></span>
        {!mine && <span class="count" title={side.hand?.map((c) => cardName(c.cardId)).join(', ') || 'Cards in hand'}>Hand <b>{side.handCount}</b>{side.hand?.length ? `: ${side.hand.map((c) => cardName(c.cardId)).join(', ')}` : ''}</span>}
        {!mine && side.top && <span class="count" title="Top card of the library">Top: {cardName(side.top.cardId)}</span>}
        <button type="button" class="count link" onClick={(e) => { e.stopPropagation(); onPile('graveyard'); }} title="Browse graveyard">Graveyard <b>{side.graveyard.length}</b></button>
        <button type="button" class="count link" onClick={(e) => { e.stopPropagation(); onPile('exile'); }} title="Browse exile">Exile <b>{side.exile.length}</b></button>
        {mine && <span class="count" title="Lands played this turn">Lands played <b>{side.landsPlayedThisTurn}</b></span>}
      </span>
    </div>
  );
}

/** Class level, solved, prepared. */
function markLabels(perm: PermanentView): string[] {
  const m = perm.marks ?? {};
  return [...(m.classLevel ? [`Level ${m.classLevel}`] : []), ...(m.solved ? ['Solved'] : []), ...(m.prepared ? ['Prepared'] : []), ...(perm.saddled ? ['Saddled'] : []), ...(perm.bearer ? ['Ring-bearer'] : [])];
}

function BattlefieldCard({ perm, defs, fx, selected, targetable, attackPickable, blockerPickable, attacking, blocking, selectedAsBlocker, onClick, small }: {
  perm: PermanentView; defs: Record<string, import('@magic-tcg/engine').CardDef>; fx: AppState['fx'];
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

function targetName(v: PlayerView, me: PlayerId, opp: PlayerId, names: Record<PlayerId, string>, id: string): string {
  if (id === '') return 'no target';
  if (id === 'p1' || id === 'p2') return id === me ? 'yourself' : names[id];
  const stack = v.stack.find((s) => s.id === id);
  if (stack) return stack.name;
  for (const p of ['p1', 'p2'] as const) {
    const b = v.players[p].battlefield.find((x) => x.id === id);
    if (b) return `${getDef(b.cardId, v.defs)?.name ?? cardName(b.cardId, v.defs)}${b.controller === me ? '' : ` (${names[opp]})`}`;
    const c = [...v.players[p].graveyard, ...v.players[p].exile, ...(v.players[p].hand ?? [])].find((x) => x.instanceId === id);
    if (c) return cardName(c.cardId, v.defs);
  }
  return 'target';
}

/** How an exiled card is set aside: "Foretold", "Suspended: 2". */
function asideLabel(side: PlayerSideView, id: string): string {
  const a = side.aside?.[id];
  return a ? `${a.how[0]!.toUpperCase()}${a.how.slice(1)}${a.time !== undefined ? `: ${a.time}` : ''}` : 'Exile';
}

export function Game({ s }: { s: AppState }) {
  const meta = s.meta!;
  const game = s.game!;
  const me = meta.you;
  const opp = other(me);
  const v = game.view;
  const mine = v.players[me];
  const theirs = v.players[opp];
  const legal = game.legalActions;
  const pending = game.pending;
  const myChoice = pending && pending.player === me;

  // The card being used: first the way to use it (mode, X, kicker, which ability), then its targets one by one.
  const [sel, setSel] = useState<{ id: string; way: string | null; picked: string[] } | null>(null);
  const selCard = sel?.id ?? null;
  const setSelCard = (id: string | null) => setSel(id === null ? null : { id, way: null, picked: [] });
  const [selPerm, setSelPerm] = useState<string | null>(null);
  const [pile, setPile] = useState<{ player: PlayerId; zone: 'graveyard' | 'exile' } | null>(null);
  const [selectedAttackers, setSelectedAttackers] = useState<string[]>([]);
  /** Attackers sent at a planeswalker instead of the player. */
  const [attackTargets, setAttackTargets] = useState<Record<string, string>>({});
  const [selBlocker, setSelBlocker] = useState<string | null>(null);
  const [blocks, setBlocks] = useState<Record<string, string>>({});
  const [confirmConcede, setConfirmConcede] = useState(false);
  const [choiceHidden, setChoiceHidden] = useState(false);
  const [sideTab, setSideTab] = useState<'log' | 'chat'>('log');
  const [sideOpen, setSideOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const logRef = useRef<HTMLDivElement>(null);

  /** The attack or block being picked; what was picked so far stays while it is the same one, such as after tapping a land. */
  const picking = useRef('');
  useEffect(() => {
    setSelCard(null);
    setSelPerm(null);
    setConfirmConcede(false);
    const now = canDeclareAttackers || canDeclareBlockers ? `${v.turn} ${v.step}` : '';
    const same = now !== '' && picking.current === now;
    picking.current = now;
    if (same) {
      setSelectedAttackers((cur) => cur.filter((id) => mine.battlefield.some((p) => p.id === id && p.canAttack)));
      const canStillBlock = (key: string) => !!combat?.canBlock?.[key.split('+')[0]!];
      setSelBlocker((cur) => (cur && canStillBlock(cur) ? cur : null));
      setBlocks((cur) => Object.fromEntries(Object.entries(cur).filter(([key, a]) => canStillBlock(key) && !!combat?.attackers.includes(a))));
      return;
    }
    setSelectedAttackers(canDeclareAttackers ? mine.battlefield.filter((p) => p.canAttack && p.keywords.includes('mustAttack')).map((p) => p.id) : []);
    setAttackTargets({});
    setSelBlocker(null);
    setBlocks({});
  }, [game.seq]);
  useEffect(() => { setChoiceHidden(false); }, [pending?.id]);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [s.log.length, sideTab, sideOpen]);
  useEffect(() => {
    if (!s.opponentAway) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [s.opponentAway]);
  useEffect(() => { if (sideTab === 'chat') markChatRead(); }, [sideTab, s.chat.length]);

  const myPriority = v.phase === 'play' && !pending && v.priority === me;
  const isActive = v.activePlayer === me;
  const inSetup = v.phase === 'setup';
  const canDeclareAttackers = myPriority && isActive && v.step === 'declareAttackers' && v.combat === null;
  const canDeclareBlockers = myPriority && !isActive && v.step === 'declareBlockers' && !!v.combat && !v.combat.blocksDeclared;
  const passAction = legal.find((a): a is Extract<Action, { type: 'pass' }> => a.type === 'pass');
  const combat = v.combat;

  const names: Record<PlayerId, string> = { [me]: 'You', [opp]: meta.opponentName } as Record<PlayerId, string>;
  const playerName = (p: PlayerId) => (p === me ? 'You' : meta.opponentName);

  // Hand card actions.
  const cardActions = (id: string) => actionsFor(legal, id);
  const ways = sel ? waysOf(cardActions(sel.id)) : [];
  // A permanent always shows its menu first; a card with only one way to use it goes straight to that.
  const selOnField = sel ? mine.battlefield.find((b) => b.id === sel.id) : undefined;
  const way = ways.length === 1 && !selOnField ? ways[0] : ways.find((w) => w.key === sel?.way);
  const targetChoices = sel && way ? nextTargets(way.actions, sel.picked) : [];
  const onBoard = (id: string) => v.players.p1.battlefield.some((b) => b.id === id) || v.players.p2.battlefield.some((b) => b.id === id);
  const targetPlayerIds = new Set(targetChoices.filter((id) => id === 'p1' || id === 'p2'));
  const targetIds = new Set(targetChoices.filter(onBoard));

  // Planeswalkers that can be attacked instead of the player.
  const theirWalkers = theirs.battlefield.filter((x) => x.loyalty !== undefined);
  const permLabel = (id: string) => {
    const b = [...theirs.battlefield, ...mine.battlefield].find((x) => x.id === id);
    return b ? getDef(b.cardId, v.defs)?.name ?? cardName(b.cardId, v.defs) : 'a planeswalker';
  };

  // Blocker helpers.
  const attackingIds = new Set(combat?.attackers ?? []);
  const blockedBy = new Map<string, string[]>();
  for (const [key, a] of Object.entries(combat?.blocks ?? {})) {
    const b = key.split('+')[0]!;
    const arr = blockedBy.get(a) ?? [];
    arr.push(b);
    blockedBy.set(a, arr);
  }
  const blockingIds = new Set(Object.keys(combat?.blocks ?? {}).map((key) => key.split('+')[0]!));
  const selectedBlockPairs = Object.entries(blocks);
  const mustBlock = canDeclareBlockers ? combat?.mustBlock : undefined;
  const menaceOk = (() => {
    if (!canDeclareBlockers) return true;
    const counts: Record<string, number> = {};
    for (const a of Object.values(blocks)) counts[a] = (counts[a] ?? 0) + 1;
    for (const aId of combat?.attackers ?? []) {
      const a = theirs.battlefield.find((x) => x.id === aId);
      if (a && a.keywords.includes('menace') && counts[aId] === 1) return false;
    }
    return true;
  })();

  const clickHand = (id: string, cardId = mine.hand?.find((c) => c.instanceId === id)?.cardId ?? '') => {
    if (pending) return;
    const acts = cardActions(id);
    if (acts.length === 0) {
      update({ inspect: { cardId, pinned: true } });
      return;
    }
    setSelPerm(null);
    setSelCard(selCard === id ? null : id);
  };

  const perform = (a: CardAction) => { act(a); setSel(null); };
  const pickWay = (id: string, key: string) => {
    const w = waysOf(cardActions(id)).find((x) => x.key === key);
    if (!w) return;
    if (w.actions.length === 1 && nextTargets(w.actions, []).length === 0) perform(w.actions[0]!);
    else setSel({ id, way: key, picked: [] });
  };
  // Acts right away once the picked targets settle the choice; otherwise asks for the next one.
  const pickTarget = (id: string) => {
    if (!sel || !way) return;
    const picked = [...sel.picked, id];
    const left = matching(way.actions, picked);
    if (left.length === 1) perform(left[0]!);
    else if (left.length > 1) setSel({ ...sel, picked });
  };

  const openMenu = (id: string) => { setSelPerm(null); setSelCard(selCard === id ? null : id); };
  const toggleAttacker = (id: string) => setSelectedAttackers((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const toggleBlocker = (id: string) => setSelBlocker((cur) => (cur === id ? null : id));
  /** Does a creature that may attack or block have anything else to offer, now or at another time? */
  const hasAbilities = (perm: PermanentView) => cardActions(perm.id).length > 0 || !!getDef(perm.cardId, v.defs)?.activated?.some((a) => !a.zone);
  /** Taps a permanent for mana, asks which mana, or takes the tap back. False when it has no mana to give. */
  const clickForMana = (perm: PermanentView): boolean => {
    if (!myPriority) return false;
    const undo = legal.find((a) => a.type === 'untapMana' && a.permanent === perm.id);
    if (undo) { act(undo); return true; }
    const acts = cardActions(perm.id);
    const mana = acts.filter((a) => a.type === 'tapForMana');
    if (mana.length === 0) return false;
    if (acts.length === 1) perform(mana[0]!);
    else openMenu(perm.id);
    return true;
  };

  const clickPermanent = (perm: PermanentView, owner: PlayerId) => {
    if (pending) return;
    // Targeting with the selected spell/ability from hand.
    if (selCard && targetIds.has(perm.id)) {
      pickTarget(perm.id);
      return;
    }
    // Attackers: click own creatures to toggle.
    if (canDeclareAttackers && owner === me) {
      if (!perm.canAttack) {
        if (clickForMana(perm)) return;
        update({ inspect: { cardId: perm.cardId, pinned: true } });
        return;
      }
      if (hasAbilities(perm)) openMenu(perm.id); else toggleAttacker(perm.id);
      return;
    }
    // Blockers: click own creature to select a blocker, then click an attacking creature to pair them.
    if (canDeclareBlockers) {
      if (owner === me) {
        if (!combat?.canBlock?.[perm.id] && clickForMana(perm)) return;
        if (!perm.canBlock || perm.tapped) {
          update({ inspect: { cardId: perm.cardId, pinned: true } });
          return;
        }
        if (hasAbilities(perm)) openMenu(perm.id); else toggleBlocker(perm.id);
        return;
      }
      if (selBlocker && attackingIds.has(perm.id)) {
        if (combat?.canBlock?.[selBlocker]?.includes(perm.id)) {
          // A creature that can block several attackers has a key for each: "c5", "c5+2"...
          setBlocks((cur) => {
            const limit = combat.blockLimits?.[selBlocker] ?? 1;
            const keys = [selBlocker, ...Array.from({ length: Math.min(limit, 60) - 1 }, (_, i) => `${selBlocker}+${i + 2}`)];
            if (keys.some((k) => cur[k] === perm.id)) return cur;
            return { ...cur, [keys.find((k) => !cur[k]) ?? selBlocker]: perm.id };
          });
          setSelBlocker(null);
          return;
        }
      }
      update({ inspect: { cardId: perm.cardId, pinned: true } });
      return;
    }
    if (owner === me && clickForMana(perm)) return;
    if (owner === me && cardActions(perm.id).length > 0) { openMenu(perm.id); return; }
    // Normal board click.
    if (owner === me && !selCard) {
      setSelPerm(perm.id);
    } else {
      update({ inspect: { cardId: perm.cardId, pinned: true } });
    }
  };

  const clickPlayerTarget = (p: PlayerId) => {
    if (!selCard || !targetPlayerIds.has(p)) return;
    pickTarget(p);
  };

  const status = (() => {
    if (v.phase === 'setup') {
      if (pending) return pending.player === me ? `Your choice: ${pending.prompt}` : `Waiting for ${meta.opponentName} to choose…`;
      return mine.hand ? (legal.some((a) => a.type === 'keepHand') ? 'Choose your opening hand: keep or mulligan' : 'Hand kept — waiting for your opponent…') : '';
    }
    if (v.phase === 'ended') return 'Game over';
    if (pending) return pending.player === me ? `Your choice: ${pending.prompt}` : `${meta.opponentName} is choosing…`;
    if (s.busy) return 'Working…';
    if (canDeclareAttackers) return selectedAttackers.length ? `${selectedAttackers.length} attacker${selectedAttackers.length === 1 ? '' : 's'} selected — click creatures to toggle, then attack` : 'Your turn — choose which creatures attack (click them), or skip combat';
    if (canDeclareBlockers) return selBlocker ? 'Now click an attacking creature to block with the selected creature' : 'Declare blockers: click one of your creatures, then an attacking creature (or take no blocks)';
    if (myPriority) {
      if (legal.some((a) => a.type === 'untapMana')) return 'Mana ready: spend it before this step ends';
      if (v.stack.length > 0) return v.stack[v.stack.length - 1]!.controller === me ? 'Your spell is on the stack — pass priority to let it resolve (or respond with another instant)' : `${meta.opponentName} cast ${v.stack[v.stack.length - 1]!.name} — you may respond with an instant, or pass`;
      if (isActive && (v.step === 'main1' || v.step === 'main2')) return v.step === 'main1' ? 'Your turn — play a land, cast spells, then head to combat' : 'Your second main phase — cast more spells, then end your turn';
      if (isActive) return `Your turn — ${STEP_LABELS[v.step] ?? v.step}`;
      return `${meta.opponentName}'s turn — you have priority${v.stack.length ? '' : ''}`;
    }
    return `Waiting for ${meta.opponentName}…`;
  })();

  const passLabel = (() => {
    if (v.step === 'main1' && isActive && v.stack.length === 0) return 'To combat';
    if (v.step === 'main2' && isActive && v.stack.length === 0) return 'End turn';
    if (v.step === 'declareAttackers' && isActive) return 'Skip combat';
    if (v.step === 'declareBlockers' && !isActive) return 'No blocks';
    return 'Pass priority';
  })();

  const declareAttackersNow = () => {
    if (selectedAttackers.length === 0) return;
    picking.current = '';
    const targets = Object.fromEntries(Object.entries(attackTargets).filter(([id, at]) => selectedAttackers.includes(id) && theirWalkers.some((w) => w.id === at)));
    act({ type: 'declareAttackers', attackers: selectedAttackers, ...(Object.keys(targets).length ? { targets } : {}) });
  };
  const confirmBlocksNow = () => {
    picking.current = '';
    act({ type: 'declareBlockers', blocks });
  };

  const awaySecs = s.opponentAway ? Math.max(0, Math.round((s.opponentAway.until - now) / 1000)) : null;
  const selectedCardId = selCard
    ? [...(mine.hand ?? []), ...mine.graveyard, ...mine.exile].find((c) => c.instanceId === selCard)?.cardId ?? mine.battlefield.find((b) => b.id === selCard)?.cardId
    : undefined;
  const selectedCardDef = getDef(selectedCardId, v.defs);
  /** What the open menu offers besides abilities: joining the attack or block being picked, or leaving it. */
  const combatChoice = !selOnField ? null
    : canDeclareAttackers && selOnField.canAttack ? { text: selectedAttackers.includes(selOnField.id) ? 'Remove from attackers' : 'Choose as attacker', pick: () => toggleAttacker(selOnField.id) }
      : canDeclareBlockers && selOnField.canBlock && !selOnField.tapped ? { text: selBlocker === selOnField.id ? 'Do not block with this' : 'Choose as blocker', pick: () => toggleBlocker(selOnField.id) } : null;
  /** Its abilities that cannot be used at the moment, and why. */
  const idleAbilities = !selOnField ? [] : (selectedCardDef?.activated ?? []).flatMap((a, ability) => {
    if (a.zone || cardActions(selOnField.id).some((x) => x.type === 'activateAbility' && x.ability === ability)) return [];
    const mainPhase = isActive && (v.step === 'main1' || v.step === 'main2') && v.stack.length === 0;
    const why = a.sorcery && !mainPhase ? 'only in your main phase' : a.cost.tap && selOnField.tapped ? 'already tapped' : 'not possible right now';
    return [{ ability, label: wayLabel({ type: 'activateAbility', permanent: selOnField.id, ability }, selectedCardDef), why }];
  });
  // Cards usable from the graveyard (flashback, unearth…) or exile sit next to the hand.
  const fromPiles = pending ? [] : [...mine.graveyard.map((c) => ({ ...c, from: 'Graveyard' })), ...[...mine.exile, ...v.players[me === 'p1' ? 'p2' : 'p1'].exile].map((c) => ({ ...c, from: asideLabel(mine, c.instanceId) })), ...(mine.top ? [{ ...mine.top, from: 'Top of library' }] : [])]
    .filter((c) => cardActions(c.instanceId).length > 0 || c.from === 'Top of library' || !!mine.aside?.[c.instanceId] || (c.from === 'Exile' && mine.playable?.includes(c.instanceId)));
  const selPermObj = selPerm ? mine.battlefield.find((b) => b.id === selPerm) : null;
  const renderRow = (side: PlayerSideView, owner: PlayerId, landsOnly: boolean) => {
    const perms = side.battlefield.filter((p) => {
      const d = getDef(p.cardId, v.defs);
      const isLand = !!d?.cardTypes.includes('land');
      return landsOnly ? isLand : !isLand;
    });
    return (
      <div class={`bf-row ${landsOnly ? 'lands-row' : 'nonlands-row'} ${owner === me ? 'mine' : 'theirs'}`} aria-label={`${owner === me ? 'Your' : "Opponent's"} ${landsOnly ? 'lands' : 'permanents'}`}>
        {perms.length === 0 && <span class="bf-empty">{landsOnly ? (owner === me ? 'Lands you play appear here' : '') : (owner === me ? 'Creatures and other permanents you control appear here' : '')}</span>}
        {perms.map((p) => {
          const targetable = targetIds.has(p.id);
          const attackPickable = canDeclareAttackers && owner === me && p.canAttack && !p.tapped;
          const blockerPickable = canDeclareAttackers && owner === me && p.canAttack && !p.tapped;
          const blockPick = canDeclareBlockers && owner === me && !!combat?.canBlock?.[p.id];
          const isSelectedBlocker = selBlocker === p.id;
          const validTargetForBlocker = canDeclareBlockers && owner === opp && !!selBlocker && !!combat?.canBlock?.[selBlocker]?.includes(p.id);
          return (
            <BattlefieldCard
              key={p.id}
              perm={p} defs={v.defs} fx={s.fx} small={landsOnly}
              selected={selectedAttackers.includes(p.id) || targetable || validTargetForBlocker}
              targetable={targetable || validTargetForBlocker}
              attackPickable={attackPickable}
              blockerPickable={blockPick}
              attacking={attackingIds.has(p.id)}
              blocking={blockingIds.has(p.id)}
              selectedAsBlocker={isSelectedBlocker || (blockPick && !!blocks[p.id])}
              onClick={() => clickPermanent(p, owner)}
            />
          );
        })}
      </div>
    );
  };

  return (
    <div class={`game ${myPriority ? 'my-turn' : ''}`}>
      <div class="board">
        <PlayerBar
          side={theirs} playerId={opp} name={meta.opponentName} mine={false} active={v.activePlayer === opp && v.phase === 'play'}
          away={awaySecs} targetable={targetPlayerIds.has(opp)} onClick={() => clickPlayerTarget(opp)}
          onPile={(zone) => setPile({ player: opp, zone })}
        />
        <div class="opp-hand" aria-label={`Opponent's hand: ${theirs.handCount} cards`}>
          {Array.from({ length: Math.min(theirs.handCount, 12) }, (_, i) => <CardBack key={i} small />)}
          {theirs.handCount > 12 && <span class="muted">+{theirs.handCount - 12}</span>}
        </div>
        {renderRow(theirs, opp, false)}
        {renderRow(theirs, opp, true)}

        <div class="center-bar">
          <div class="turn-info">
            <div class="turn-num">{v.phase === 'setup' ? 'Setup' : `Turn ${v.turn}${v.day ? ` · ${v.day === 'day' ? 'Day' : 'Night'}` : ''}`}</div>
            <div class={`whose ${isActive && v.phase === 'play' ? 'you' : ''}`}>{v.phase === 'play' ? (isActive ? 'Your turn' : `${meta.opponentName}'s turn`) : ''}</div>
            <div class="step-name">{v.phase === 'play' ? (STEP_LABELS[v.step] ?? v.step) : ''}</div>
          </div>
          <div class="stack-zone" aria-label="The stack">
            <div class="zone-label">Stack {v.stack.length > 0 ? `(${v.stack.length})` : ''}</div>
            {v.stack.length === 0 ? <div class="stack-empty">Empty</div> : (
              <div class="stack-items">
                {[...v.stack].reverse().map((item, idx) => (
                  <div class={`stack-item ${idx === 0 ? 'top' : ''}`} key={item.id}>
                    {item.kind === 'spell' ? (
                      <MiniCard cardId={item.cardId} extraDefs={v.defs} class="stack-card" onClick={() => update({ inspect: { cardId: item.cardId, pinned: true } })} />
                    ) : (
                      <span class="stack-ability">{item.name}</span>
                    )}
                    <div class="stack-meta">
                      <span>{idx === 0 ? 'TOP' : ''} {item.controller === me ? 'You' : meta.opponentName}</span>
                      {item.targets.length > 0 && <span class="stack-targets">→ {item.targets.map((t) => targetName(v, me, opp, names, t)).join(', ')}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div class="combat-zone" aria-label="Combat">
            <div class="zone-label">Combat</div>
            {!combat || combat.attackers.length === 0 ? <div class="stack-empty">{v.phase === 'play' ? 'No attackers' : ''}</div> : (
              <div class="combat-summary">
                {combat.attackers.map((aId) => {
                  const all = [...theirs.battlefield, ...mine.battlefield];
                  const a = all.find((x) => x.id === aId);
                  const bs = (blockedBy.get(aId) ?? []).map((id) => all.find((x) => x.id === id)).filter(Boolean) as PermanentView[];
                  return (
                    <div class="combat-attacker" key={aId}>
                      <b>{a ? (getDef(a.cardId, v.defs)?.name ?? cardName(a.cardId, v.defs)) : 'Attacker'}</b>
                      {combat.targets?.[aId] && <span class="small">→ {permLabel(combat.targets[aId]!)}</span>}
                      <span class="muted small">{bs.length ? `blocked by ${bs.map((b) => getDef(b.cardId, v.defs)?.name ?? 'creature').join(', ')}` : 'unblocked'}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {renderRow(mine, me, true)}
        {renderRow(mine, me, false)}
        <PlayerBar
          side={mine} playerId={me} name={s.room?.players.find((p) => p.seat === me)?.name ?? 'You'} mine active={isActive && v.phase === 'play'}
          targetable={targetPlayerIds.has(me)} onClick={() => clickPlayerTarget(me)} onPile={(zone) => setPile({ player: me, zone })}
        />

        <div class="status-bar" role="status" aria-live="polite">
          <span class={`status-text ${myPriority || (myChoice && !choiceHidden) || inSetup ? 'go' : 'wait'}`}>{status}</span>
          <span class="status-actions">
            <button type="button" class="ghost only-narrow" onClick={() => setSideOpen(!sideOpen)} aria-expanded={sideOpen}>
              Log &amp; chat{s.unreadChat > 0 ? ` (${s.unreadChat})` : ''}
            </button>
            {myChoice && choiceHidden && <button type="button" class="primary" onClick={() => setChoiceHidden(false)}>Make your choice</button>}
            {canDeclareAttackers && (
              <>
                <button type="button" class="ghost" onClick={() => selectedAttackers.length ? setSelectedAttackers([]) : undefined} disabled={selectedAttackers.length === 0}>Clear</button>
                <button type="button" class="primary" disabled={selectedAttackers.length === 0 || s.busy} onClick={declareAttackersNow}>Attack with {selectedAttackers.length || ''}</button>
                <button type="button" onClick={() => act({ type: 'pass' })} disabled={s.busy}>Skip combat</button>
              </>
            )}
            {canDeclareBlockers && (
              <>
                <button type="button" class="ghost" onClick={() => { setBlocks({}); setSelBlocker(null); }} disabled={selectedBlockPairs.length === 0 && !selBlocker}>Clear</button>
                <button type="button" class="primary" disabled={selectedBlockPairs.length === 0 || !menaceOk || s.busy} onClick={confirmBlocksNow} title={!menaceOk ? 'A creature with menace must be blocked by two or more creatures' : undefined}>Confirm blocks ({selectedBlockPairs.length})</button>
                {mustBlock
                  ? <button type="button" onClick={() => { setBlocks(mustBlock); setSelBlocker(null); }} disabled={s.busy} title="A creature has to block, or has to be blocked">Fill in required blocks</button>
                  : <button type="button" onClick={() => act({ type: 'pass' })} disabled={s.busy}>No blocks</button>}
              </>
            )}
            {!canDeclareAttackers && !canDeclareBlockers && v.phase === 'play' && v.priority === me && passAction && (
              <button type="button" class="primary" disabled={s.busy} onClick={() => act({ type: 'pass' })} title={v.step === 'main1' || v.step === 'main2' ? 'Pass priority; if nothing else happens the phase ends' : 'Pass priority'}>
                {passLabel}
              </button>
            )}
            {v.phase !== 'ended' && (
              <button type="button" class={confirmConcede ? 'danger' : 'ghost'} onClick={() => {
                if (!confirmConcede) { setConfirmConcede(true); setTimeout(() => setConfirmConcede(false), 3500); }
                else act({ type: 'concede' });
              }}>{confirmConcede ? 'Really concede?' : 'Concede'}</button>
            )}
          </span>
        </div>

        {canDeclareAttackers && theirWalkers.length > 0 && selectedAttackers.length > 0 && (
          <div class="block-planner" role="group" aria-label="What each creature attacks">
            <span class="muted small">Choose what each creature attacks:</span>
            {selectedAttackers.map((id) => (
              <label class="block-pair attack-pair" key={id}>
                {permLabel(id)} →
                <select value={attackTargets[id] ?? opp} onChange={(e) => { const at = (e.currentTarget as HTMLSelectElement).value; setAttackTargets((cur) => ({ ...cur, [id]: at })); }}>
                  <option value={opp}>{meta.opponentName}</option>
                  {theirWalkers.map((w) => <option key={w.id} value={w.id}>{permLabel(w.id)} (loyalty {w.loyalty})</option>)}
                </select>
              </label>
            ))}
          </div>
        )}

        {(canDeclareBlockers && (selectedBlockPairs.length > 0 || selBlocker)) && (
          <div class="block-planner">
            {selBlocker && <span class="muted small">Selected blocker: <b>{getDef(mine.battlefield.find((b) => b.id === selBlocker)?.cardId ?? '', v.defs)?.name}</b> — click an attacker</span>}
            {selectedBlockPairs.map(([b, a]) => {
              const bd = mine.battlefield.find((x) => x.id === b.split('+')[0]);
              const ad = theirs.battlefield.find((x) => x.id === a);
              return (
                <span class="block-pair" key={b}>
                  {getDef(bd?.cardId ?? '', v.defs)?.name ?? 'Blocker'} → {getDef(ad?.cardId ?? '', v.defs)?.name ?? 'Attacker'}
                  <button type="button" class="icon-btn" onClick={() => setBlocks((cur) => { const n = { ...cur }; delete n[b]; const id = b.split('+')[0]!; const more = Object.keys(n).find((k) => k.startsWith(`${id}+`)); if (b === id && more) { n[id] = n[more]!; delete n[more]; } return n; })} aria-label="Remove block">×</button>
                </span>
              );
            })}
            {!menaceOk && <span class="warn-text small">Menace: a menacing attacker needs two blockers (or none).</span>}
          </div>
        )}

        <div class="hand" aria-label="Your hand">
          <span class="hand-label">Your hand <b>{mine.handCount}</b></span>
          {(mine.hand ?? []).map((c) => {
            const acts = cardActions(c.instanceId);
            const playable = !pending && myPriority && acts.length > 0;
            return (
              <MiniCard
                key={c.instanceId} cardId={c.cardId} extraDefs={v.defs}
                onClick={() => clickHand(c.instanceId)}
                selected={selCard === c.instanceId}
                playable={playable}
                dim={!pending && myPriority && acts.length === 0}
              />
            );
          })}
          {fromPiles.map((c) => (
            <span class="from-pile" key={c.instanceId}>
              <MiniCard cardId={c.cardId} extraDefs={v.defs} label={c.from} selected={selCard === c.instanceId} playable={myPriority && cardActions(c.instanceId).length > 0}
                dim={cardActions(c.instanceId).length === 0} onClick={() => clickHand(c.instanceId, c.cardId)} />
            </span>
          ))}
          {(mine.hand ?? []).length === 0 && <span class="muted">Your hand is empty.</span>}
        </div>

        {sel && (ways.length > 0 || combatChoice) && selectedCardId && !pending && (
          <div class="action-pop" role="dialog" aria-label="Card actions">
            <div class="pop-title">{selectedCardDef?.name ?? cardName(selectedCardId, v.defs)} <ManaCost cost={selectedCardDef?.manaCost} size={14} /></div>
            {selectedCardDef?.cardTypes.includes('creature') && <div class="muted small">{selectedCardDef.power}/{selectedCardDef.toughness} · {selectedCardDef.typeLine}</div>}
            {selectedCardDef?.oracleText && <div class="pop-rules">{selectedCardDef.oracleText}</div>}
            <OtherParts def={selectedCardDef} extraDefs={v.defs} textClass="pop-rules" />
            {!way && combatChoice && <button type="button" class="primary" disabled={s.busy} onClick={() => { combatChoice.pick(); setSel(null); }}>{combatChoice.text}</button>}
            {!way && ways.map((w) => (
              <button type="button" key={w.key} class="primary" disabled={s.busy} onClick={() => pickWay(sel.id, w.key)}>{wayLabel(w.actions[0]!, selectedCardDef)}{w.actions[0]!.type === 'tapForMana' && <> <ManaCost cost={[...w.actions[0]!.mana].map((c) => `{${c}}`).join('')} size={16} /></>}</button>
            ))}
            {!way && idleAbilities.map((x) => <button type="button" key={`idle ${x.ability}`} disabled>{x.label} ({x.why})</button>)}
            {way && targetChoices.length === 0 && (
              <button type="button" class="primary" disabled={s.busy} onClick={() => perform(way.actions[0]!)}>
                {way.actions[0]!.type === 'castSpell' && wayLabel(way.actions[0]!, selectedCardDef) === 'Cast' ? `Cast ${selectedCardDef?.name ?? 'spell'}` : wayLabel(way.actions[0]!, selectedCardDef)}
              </button>
            )}
            {way && targetChoices.length > 0 && (
              <>
                <div class="muted small">{wayLabel(way.actions[0]!, selectedCardDef)}</div>
                {sel.picked.length > 0 && <div class="muted small">Chosen: {sel.picked.map((t) => targetName(v, me, opp, names, t)).join(', ')}. Now the next target.</div>}
                {(targetIds.size > 0 || targetPlayerIds.size > 0) && <div class="muted small">Click a highlighted card or player on the board, or pick a target below.</div>}
                {targetChoices.map((t) => (
                  <button type="button" key={t} class="primary" disabled={s.busy} onClick={() => pickTarget(t)}>{t === '' ? 'No target' : `→ ${targetName(v, me, opp, names, t)}`}</button>
                ))}
              </>
            )}
            {(sel.picked.length > 0 || (sel.way && (ways.length > 1 || selOnField))) && (
              <button type="button" class="ghost" onClick={() => setSel(sel.picked.length ? { ...sel, picked: sel.picked.slice(0, -1) } : { ...sel, way: null })}>Back</button>
            )}
            {selOnField && !way && <button type="button" class="ghost" onClick={() => { setSelPerm(selOnField.id); setSelCard(null); }}>Details</button>}
            <button type="button" class="ghost" onClick={() => setSelCard(null)}>Cancel</button>
          </div>
        )}
        {s.banner && <div class="turn-banner" key={s.banner.id}>{s.banner.text}</div>}
      </div>

      <aside class={`side ${sideOpen ? 'open' : ''}`}>
        <div class="side-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={sideTab === 'log'} class={sideTab === 'log' ? 'on' : ''} onClick={() => setSideTab('log')}>Log</button>
          <button type="button" role="tab" aria-selected={sideTab === 'chat'} class={sideTab === 'chat' ? 'on' : ''} onClick={() => setSideTab('chat')}>
            Chat{s.unreadChat > 0 && sideTab !== 'chat' ? ` (${s.unreadChat})` : ''}
          </button>
          <button type="button" class="ghost" onClick={() => update({ showRules: true })}>Rules</button>
          <button type="button" class="ghost only-narrow" onClick={() => setSideOpen(false)} aria-label="Close panel">✕</button>
        </div>
        {sideTab === 'log' ? (
          <div class="log" ref={logRef} aria-live="polite">
            {s.log.map((l) => <div key={l.id} class={`log-line ${l.kind}`}>{l.text}</div>)}
          </div>
        ) : (
          <Chat s={s} />
        )}
      </aside>

      {inSetup && !pending && <div class="overlay-center"><SetupPanel view={v} me={me} legal={legal} busy={s.busy} opponentName={meta.opponentName} /></div>}
      {inSetup && pending && !myChoice && <div class="overlay-center"><div class="setup-wait panel"><h2>Waiting for {meta.opponentName}…</h2><p class="muted">{pending.player === opp ? 'They are putting cards on the bottom of their library.' : ''}</p><div class="spinner" aria-hidden="true" /></div></div>}
      {myChoice && pending && !choiceHidden && <ChoicePrompt choice={pending} view={v} me={me} busy={s.busy} onHide={() => setChoiceHidden(true)} />}

      {selPermObj && (
        <PermanentPanel perm={selPermObj} defs={v.defs} legal={legal} v={v} busy={s.busy}
          onClose={() => setSelPerm(null)} onInspect={() => update({ inspect: { cardId: selPermObj.cardId, pinned: true } })}
          onWay={(key) => { setSelPerm(null); pickWay(selPermObj.id, key); }} />
      )}
      {pile && (
        <Modal title={`${pile.player === me ? 'Your' : `${meta.opponentName}'s`} ${pile.zone} (${v.players[pile.player][pile.zone].length})`} onClose={() => setPile(null)} wide>
          {v.players[pile.player][pile.zone].length === 0 ? <p class="muted">Empty.</p> : (
            <div class="choice-grid">
              {[...v.players[pile.player][pile.zone]].reverse().map((c) => <MiniCard key={c.instanceId} cardId={c.cardId} extraDefs={v.defs} label={v.players[pile.player].aside?.[c.instanceId] ? asideLabel(v.players[pile.player], c.instanceId) : undefined} onClick={() => update({ inspect: { cardId: c.cardId, pinned: true } })} />)}
            </div>
          )}
        </Modal>
      )}
      {s.ended && !s.summaryDismissed && <EndSummary room={s.room} view={v} me={me} ended={s.ended} profile={s.profile} />}
    </div>
  );
}

function PermanentPanel({ perm, defs, legal, v, busy, onClose, onInspect, onWay }: {
  perm: PermanentView; defs: Record<string, import('@magic-tcg/engine').CardDef>; legal: Action[]; v: PlayerView;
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

// Re-exported for components/tests that need the card back image path.
export function cardBackUrl(): string {
  return cardImageUrl('');
}

// Keep a reference so TypeScript does not drop the type-only import used by the dev-only helper above.
export type { ServerMessage };
