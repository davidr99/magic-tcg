// The game board: battlefields, stack, combat, hand, prompts and log/chat.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Action, CardRef, PermanentView, PlayerId, PlayerSideView, PlayerView } from '@magic-tcg/engine';
import type { ServerMessage } from '@magic-tcg/protocol';
import { STEP_LABELS, cardName, cardImageUrl, getDef } from '../cards';
import { actionsFor, matching, nextTargets, wayKey, waysOf, wayLabel, type CardAction } from '../choices';
import { arrowsFor, startOf } from '../arrows';
import type { InUse } from '../layout';
import { act, update, type AppState } from '../store';
import { heldAction, holdFor, toPayOf, withoutCost, type Held } from '../paying';
import { compassFor, tipFor, type Compass, type Picks } from '../turn';
import { CardBack, ManaCost, MiniCard, OtherParts } from './CardView';
import { Modal } from './Modal';
import { ChoicePrompt, EndSummary, SetupPanel } from './Prompts';
import { ArrowList, Arrows } from './game/Arrows';
import { Band, StackView } from './game/Band';
import { BattlefieldCard } from './game/BattlefieldCard';
import { LayoutPanel } from './game/LayoutPanel';
import { PermanentPanel } from './game/PermanentPanel';
import { PlayerBar } from './game/PlayerBar';
import { LogWindow, SidePanel } from './game/SidePanel';
import { CardMenu, WaitingCard, WideBoard, useDismiss, useWide } from './game/WideBoard';
import { asideLabel, targetName } from './game/names';

const other = (p: PlayerId): PlayerId => (p === 'p1' ? 'p2' : 'p1');

/** Takes one block back. A creature's first block has its id as the key and further ones "c5+2", so another one moves up. */
function withoutBlock(blocks: Record<string, string>, key: string): Record<string, string> {
  const { [key]: _, ...rest } = blocks;
  const id = key.split('+')[0]!;
  const more = Object.keys(rest).find((k) => k.startsWith(`${id}+`));
  if (key !== id || !more) return rest;
  const { [more]: moved, ...others } = rest;
  return { ...others, [id]: moved! };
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
  /** Picked by a player who pays by hand, and waiting for the mana. */
  const [held, setHeld] = useState<Held | null>(null);
  const [pile, setPile] = useState<{ player: PlayerId; zone: 'graveyard' | 'exile' } | null>(null);
  const [selectedAttackers, setSelectedAttackers] = useState<string[]>([]);
  /** Attackers sent at a planeswalker instead of the player. */
  const [attackTargets, setAttackTargets] = useState<Record<string, string>>({});
  /** The attackers picked last, which a click on something to attack sends there. The next pick after that starts anew. */
  const latest = useRef<{ ids: string[]; sent: boolean }>({ ids: [], sent: false });
  const [selBlocker, setSelBlocker] = useState<string | null>(null);
  const [blocks, setBlocks] = useState<Record<string, string>>({});
  const [confirmConcede, setConfirmConcede] = useState(false);
  /** Whether the window of a choice was closed or opened by hand; null as long as it was not. */
  const [choiceHidden, setChoiceHidden] = useState<boolean | null>(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  // Phones, small windows and the Android app keep the stacked board.
  const wide = useWide() && !s.native;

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
    const forced = canDeclareAttackers ? mine.battlefield.filter((p) => p.canAttack && p.keywords.includes('mustAttack')).map((p) => p.id) : [];
    setSelectedAttackers(forced);
    latest.current = { ids: forced, sent: false };
    setAttackTargets({});
    setSelBlocker(null);
    setBlocks({});
  }, [game.seq]);
  useEffect(() => { setChoiceHidden(null); }, [pending?.id]);
  useEffect(() => {
    if (!s.opponentAway) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [s.opponentAway]);

  const myPriority = v.phase === 'play' && !pending && v.priority === me;
  const isActive = v.activePlayer === me;
  const inSetup = v.phase === 'setup';
  const canDeclareAttackers = myPriority && isActive && v.step === 'declareAttackers' && v.combat === null;
  const canDeclareBlockers = myPriority && !isActive && v.step === 'declareBlockers' && !!v.combat && !v.combat.blocksDeclared;
  // It lasts as long as the player can go on tapping for it.
  const here = `${v.turn} ${v.step}`;
  const paying = held && myPriority && held.at === here ? held : null;
  const waiting = paying ? heldAction(legal, paying) : undefined;
  useEffect(() => {
    if (!held) return;
    if (!paying) setHeld(null);
    else if (waiting && !toPayOf(waiting) && !s.busy) { setHeld(null); act(waiting); }
  }, [game.seq, held, s.busy]);
  /** Asked to pay for something: they can tap for it before they answer. */
  const askedToPay = !!myChoice && !!pending.pays;
  const canTap = new Set(legal.flatMap((a) => (a.type === 'tapForMana' ? [a.permanent] : [])));
  const tapNow = !!paying || (askedToPay && !!pending.pays!.short);

  // Each new game starts with automatic payment on.
  const told = useRef<boolean | null>(null);
  useEffect(() => {
    if (v.phase === 'ended' || !!mine.paysByHand !== s.autoPay) { told.current = null; return; }
    if (s.busy || told.current === s.autoPay) return;
    told.current = s.autoPay;
    act({ type: 'autoPay', on: s.autoPay });
  }, [game.seq, s.autoPay, s.busy]);

  const passAction = legal.find((a): a is Extract<Action, { type: 'pass' }> => a.type === 'pass');
  const combat = v.combat;

  const names: Record<PlayerId, string> = { [me]: 'You', [opp]: meta.opponentName } as Record<PlayerId, string>;
  const playerName = (p: PlayerId) => (p === me ? 'You' : meta.opponentName);

  // Hand card actions.
  const cardActions = (id: string) => {
    const acts = actionsFor(legal, id);
    // While paying, a permanent only gives mana.
    return paying && canTap.has(id) ? acts.filter((a) => a.type === 'tapForMana') : acts;
  };
  const ways = sel ? waysOf(cardActions(sel.id)) : [];
  // A permanent always shows its menu first; a card with only one way to use it goes straight to that.
  const selOnField = sel ? mine.battlefield.find((b) => b.id === sel.id) : undefined;
  const way = ways.length === 1 && !selOnField ? ways[0] : ways.find((w) => w.key === sel?.way);
  /** The game asks for a target, such as that of an ability that triggered. */
  const aims = wide && myChoice ? pending.aims : undefined;
  const targetChoices = aims ? aims.ids : sel && way ? nextTargets(way.actions, sel.picked) : [];
  const onBoard = (id: string) => v.players.p1.battlefield.some((b) => b.id === id) || v.players.p2.battlefield.some((b) => b.id === id);
  const targetPlayerIds = new Set(targetChoices.filter((id) => id === 'p1' || id === 'p2'));
  const targetIds = new Set(targetChoices.filter(onBoard));
  // The wide board lists only the targets that cannot be clicked on it, and needs no menu if there are none.
  const listedTargets = wide ? targetChoices.filter((id) => !targetIds.has(id) && !targetPlayerIds.has(id as PlayerId)) : targetChoices;
  const aiming = wide && !pending && targetChoices.length > 0 && listedTargets.length === 0;
  // The same for a target that the game asks for; its window opens only if something in it cannot be clicked.
  const aimChoice = !!aims && listedTargets.every((id) => id === '');
  /** A payment to agree to; it takes the lands, so no window covers them. */
  const payChoice = wide && askedToPay && pending.kind === 'yesNo';
  const choiceOpen = !!myChoice && !(choiceHidden ?? (aimChoice || payChoice));
  useDismiss(wide && !!sel, () => setSel(null));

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
    if (paying) { setHeld(null); if (paying.card === id) return; }
    const acts = cardActions(id);
    if (acts.length === 0) {
      update({ inspect: { cardId, pinned: true } });
      return;
    }
    setSelPerm(null);
    setSelCard(selCard === id ? null : id);
  };

  const perform = (a: CardAction) => {
    const toPay = toPayOf(a);
    if (toPay) setHeld(holdFor(a, toPay.cost, here));
    else act(a);
    setSel(null);
  };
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

  /** Takes back the last target, or the way to use the card. */
  const goBack = () => setSel((cur) => cur && (cur.picked.length ? { ...cur, picked: cur.picked.slice(0, -1) } : { ...cur, way: null }));
  const openMenu = (id: string) => { setSelPerm(null); setSelCard(selCard === id ? null : id); };
  const addAttackers = (ids: string[]) => {
    latest.current = { ids: [...(latest.current.sent ? [] : latest.current.ids), ...ids], sent: false };
    setSelectedAttackers((cur) => [...new Set([...cur, ...ids])]);
  };
  const toggleAttacker = (id: string) => {
    if (!selectedAttackers.includes(id)) { addAttackers([id]); return; }
    latest.current.ids = latest.current.ids.filter((x) => x !== id);
    setSelectedAttackers((cur) => cur.filter((x) => x !== id));
    setAttackTargets(({ [id]: _, ...rest }) => rest);
  };
  /** On the wide board a click on a planeswalker or on the opponent's life sends the latest attackers there. */
  const canSend = wide && canDeclareAttackers && !sel && theirWalkers.length > 0 && selectedAttackers.length > 0;
  const sendAttackers = (to: string) => {
    const picked = latest.current.ids.filter((id) => selectedAttackers.includes(id));
    const ids = picked.length ? picked : selectedAttackers.slice(-1);
    latest.current = { ids, sent: true };
    setAttackTargets((cur) => ({ ...cur, ...Object.fromEntries(ids.map((id) => [id, to])) }));
  };
  const blocksOf = (id: string) => Object.keys(blocks).filter((key) => key.split('+')[0] === id);
  const toggleBlocker = (id: string) => {
    // On the wide board, a creature that cannot block any more is picked up again.
    if (wide && selBlocker !== id && blocksOf(id).length >= (combat?.blockLimits?.[id] ?? 1)) setBlocks((cur) => Object.fromEntries(Object.entries(cur).filter(([key]) => key.split('+')[0] !== id)));
    setSelBlocker((cur) => (cur === id ? null : id));
  };
  /** Does a creature that may attack or block have anything else to offer, now or at another time? */
  const hasAbilities = (perm: PermanentView) => cardActions(perm.id).length > 0 || !!getDef(perm.cardId, v.defs)?.activated?.some((a) => !a.zone);
  /** Taps a permanent for mana, asks which mana, or takes the tap back. False when it has no mana to give. */
  const clickForMana = (perm: PermanentView): boolean => {
    if (!myPriority && !askedToPay) return false;
    const undo = legal.find((a) => a.type === 'untapMana' && a.permanent === perm.id);
    if (undo) { act(undo); return true; }
    const acts = cardActions(perm.id);
    const mana = acts.filter((a) => a.type === 'tapForMana');
    if (mana.length === 0) return false;
    if (acts.length === 1) perform(mana[0]!);
    else openMenu(perm.id);
    return true;
  };

  /** Answers the game with a target. */
  const answerAim = (id: string) => {
    const option = aims?.ids.indexOf(id) ?? -1;
    if (pending && option >= 0 && !s.busy) act({ type: 'resolveChoice', choiceId: pending.id, option });
  };

  const clickPermanent = (perm: PermanentView, owner: PlayerId) => {
    if (pending) {
      if (owner !== me || aims?.ids.includes(perm.id) || !clickForMana(perm)) answerAim(perm.id);
      return;
    }
    // Targeting with the selected spell/ability from hand.
    if (selCard && targetIds.has(perm.id)) {
      pickTarget(perm.id);
      return;
    }
    if (paying && owner === me && clickForMana(perm)) return;
    if (canSend && owner === opp && perm.loyalty !== undefined) {
      sendAttackers(perm.id);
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
            const same = keys.find((k) => cur[k] === perm.id);
            if (same) return wide ? withoutBlock(cur, same) : cur;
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
    if (pending) { answerAim(p); return; }
    if (canSend && p === opp) { sendAttackers(opp); return; }
    if (!selCard || !targetPlayerIds.has(p)) return;
    pickTarget(p);
  };

  /** Which card something you can use is, wherever it lies: some cards let you play from the opponent's exile or the top of your library. */
  const cardIdOf = (id: string): string | undefined => [...(mine.hand ?? []), ...mine.graveyard, ...mine.exile, ...theirs.exile, ...(mine.top ? [mine.top] : [])].find((c) => c.instanceId === id)?.cardId ?? mine.battlefield.find((b) => b.id === id)?.cardId;
  /** What to click while the wide board asks for a target. */
  const aimText = (() => {
    if (aimChoice && pending) return `${aims?.picked?.some((id) => id) ? 'Next target. ' : ''}${pending.prompt}`;
    if (!aiming || !sel) return undefined;
    const what = [...(targetIds.size ? ['a highlighted card'] : []), ...(targetPlayerIds.size ? [targetIds.size ? 'life total' : "a player's life total"] : [])].join(' or ');
    const chosen = sel.picked.length ? ` Chosen: ${sel.picked.map((t) => targetName(v, me, opp, names, t)).join(', ')}.` : '';
    return `${getDef(cardIdOf(sel.id), v.defs)?.name ?? 'Choose a target'}: click ${what}.${chosen}`;
  })();

  const payingFor = paying && {
    name: getDef(cardIdOf(paying.card), v.defs)?.name ?? 'this', cost: paying.cost, helped: !!waiting && !toPayOf(waiting)?.short,
    ...(waiting ? {} : { stuck: legal.some((a) => a.type === 'untapMana') ? 'untap' as const : 'lost' as const }),
  };
  /** Goes ahead with less mana than it costs: creatures, artifacts or cards pay the rest. */
  const payNow = () => { if (waiting) { act(withoutCost(waiting)); setHeld(null); } };

  const status = (() => {
    if (v.phase === 'setup') {
      if (pending) return pending.player === me ? `Your choice: ${pending.prompt}` : `Waiting for ${meta.opponentName} to choose…`;
      return mine.hand ? (legal.some((a) => a.type === 'keepHand') ? 'Choose your opening hand: keep or mulligan' : 'Hand kept — waiting for your opponent…') : '';
    }
    if (v.phase === 'ended') return 'Game over';
    if (pending) return pending.player === me ? `Your choice: ${pending.prompt}` : `${meta.opponentName} is choosing…`;
    if (s.busy) return 'Working…';
    if (payingFor) return `${payingFor.cost} — ${tipFor(v, me, meta.opponentName, { paying: payingFor }).text}`.replace('press the compass: other cards pay the rest', 'press Pay now to use other cards for the rest');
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

  const concede = () => {
    if (!confirmConcede) { setConfirmConcede(true); setTimeout(() => setConfirmConcede(false), 3500); }
    else act({ type: 'concede' });
  };

  const awaySecs = s.opponentAway ? Math.max(0, Math.round((s.opponentAway.until - now) / 1000)) : null;
  const selectedCardId = selCard ? cardIdOf(selCard) : undefined;
  const selectedCardDef = getDef(selectedCardId, v.defs);
  /** What the open menu offers besides abilities: joining the attack or block being picked, or leaving it. */
  const combatChoice = !selOnField ? null
    : canDeclareAttackers && selOnField.canAttack ? { text: selectedAttackers.includes(selOnField.id) ? 'Remove from attackers' : 'Choose as attacker', pick: () => toggleAttacker(selOnField.id) }
      : canDeclareBlockers && selOnField.canBlock && !selOnField.tapped ? { text: selBlocker === selOnField.id ? 'Do not block with this' : wide && blocksOf(selOnField.id).length >= (combat?.blockLimits?.[selOnField.id] ?? 1) ? 'Change its block' : 'Choose as blocker', pick: () => toggleBlocker(selOnField.id) } : null;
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
  // What each permanent can do now; equal cards that differ in it get piles of their own.
  const uses = new Map<string, Set<string>>();
  for (const a of legal) if (a.type === 'activateAbility' || a.type === 'tapForMana') uses.set(a.permanent, (uses.get(a.permanent) ?? new Set()).add(wayKey(a)));
  const inUse: InUse = {
    out: new Set([
      ...attackingIds, ...blockingIds, ...selectedBlockPairs.map(([key]) => key.split('+')[0]!), ...(selBlocker ? [selBlocker] : []),
      ...(sel?.picked ?? []), ...(aiming && sel ? [sel.id] : []), ...(aims ? [aims.from, ...(aims.picked ?? [])] : []), ...v.stack.flatMap((x) => [x.instanceId, ...(x.targets ?? [])]),
    ]),
    ...(canDeclareAttackers ? { attackers: new Set(selectedAttackers) } : {}),
    offers: (id) => [...(uses.get(id) ?? []), ...(combat?.canBlock?.[id] ?? [])].sort().join(' '),
  };
  /** The card of a pile that a click on it uses. The last one, so that the pile keeps its place if this card changes. */
  const frontOf = (cards: PermanentView[]): PermanentView => {
    const last = (test: (p: PermanentView) => boolean) => cards.filter(test).at(-1);
    return last((p) => targetIds.has(p.id)) ?? last((p) => p.id === sel?.id || p.id === selPerm)
      ?? last((p) => legal.some((a) => a.type === 'untapMana' && a.permanent === p.id)) ?? last((p) => p.id === selectedAttackers.at(-1))
      ?? last((p) => uses.has(p.id)) ?? cards.at(-1)!;
  };

  /** `pile`: the cards this one stands for. */
  const renderPermanent = (p: PermanentView, small = false, pile: PermanentView[] = [p]) => {
    const owner = p.controller;
    const targetable = targetIds.has(p.id) || (tapNow && owner === me && canTap.has(p.id)) || (canSend && owner === opp && p.loyalty !== undefined);
    const attackPickable = canDeclareAttackers && owner === me && p.canAttack && !p.tapped;
    const blockerPickable = canDeclareAttackers && owner === me && p.canAttack && !p.tapped;
    const blockPick = canDeclareBlockers && owner === me && !!combat?.canBlock?.[p.id];
    const isSelectedBlocker = selBlocker === p.id;
    const validTargetForBlocker = canDeclareBlockers && owner === opp && !!selBlocker && !!combat?.canBlock?.[selBlocker]?.includes(p.id);
    return (
      <BattlefieldCard
        key={pile.length > 1 ? 'pile' : p.id}
        perm={p} defs={v.defs} fx={pile.length > 1 ? s.fx.filter((f) => pile.some((x) => x.id === f.target)).map((f) => ({ ...f, target: p.id })) : s.fx} small={small}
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
  };

  const renderRow = (side: PlayerSideView, owner: PlayerId, landsOnly: boolean) => {
    const perms = side.battlefield.filter((p) => {
      const d = getDef(p.cardId, v.defs);
      const isLand = !!d?.cardTypes.includes('land');
      return landsOnly ? isLand : !isLand;
    });
    return (
      <div class={`bf-row ${landsOnly ? 'lands-row' : 'nonlands-row'} ${owner === me ? 'mine' : 'theirs'}`} aria-label={`${owner === me ? 'Your' : "Opponent's"} ${landsOnly ? 'lands' : 'permanents'}`}>
        {perms.length === 0 && <span class="bf-empty">{landsOnly ? (owner === me ? 'Lands you play appear here' : '') : (owner === me ? 'Creatures and other permanents you control appear here' : '')}</span>}
        {perms.map((p) => renderPermanent(p, landsOnly))}
      </div>
    );
  };

  // The parts that both boards show, each in its own place.
  const turnInfo = (
    <div class="turn-info">
      <div class="turn-num">{v.phase === 'setup' ? 'Setup' : `Turn ${v.turn}${v.day ? ` · ${v.day === 'day' ? 'Day' : 'Night'}` : ''}`}</div>
      <div class={`whose ${isActive && v.phase === 'play' ? 'you' : ''}`}>{v.phase === 'play' ? (isActive ? 'Your turn' : `${meta.opponentName}'s turn`) : ''}</div>
      <div class="step-name">{v.phase === 'play' ? (STEP_LABELS[v.step] ?? v.step) : ''}</div>
    </div>
  );
  const stackZone = (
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
  );
  const combatZone = (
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
  );
  const statusBar = (
    <div class="status-bar" role="status" aria-live="polite">
      <span class={`status-text ${myPriority || (myChoice && !choiceHidden) || inSetup ? 'go' : 'wait'}`}>{status}</span>
      <span class="status-actions">
        <button type="button" class="ghost only-narrow" onClick={() => setSideOpen(!sideOpen)} aria-expanded={sideOpen}>
          Log &amp; chat{s.unreadChat > 0 ? ` (${s.unreadChat})` : ''}
        </button>
        {myChoice && choiceHidden && <button type="button" class="primary" onClick={() => setChoiceHidden(false)}>Make your choice</button>}
        {payingFor?.helped && <button type="button" class="primary" disabled={s.busy} onClick={payNow}>Pay now</button>}
        {paying && <button type="button" class="ghost" onClick={() => setHeld(null)}>Cancel</button>}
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
          <button type="button" class={paying ? undefined : 'primary'} disabled={s.busy || !!paying} onClick={() => act({ type: 'pass' })} title={v.step === 'main1' || v.step === 'main2' ? 'Pass priority; if nothing else happens the phase ends' : 'Pass priority'}>
            {passLabel}
          </button>
        )}
        {v.phase !== 'ended' && (
          <button type="button" class={confirmConcede ? 'danger' : 'ghost'} onClick={concede}>{confirmConcede ? 'Really concede?' : 'Concede'}</button>
        )}
      </span>
    </div>
  );
  /** With a planeswalker to attack, each attacker can be sent at it or at the player. */
  const splitAttack = canDeclareAttackers && theirWalkers.length > 0 && selectedAttackers.length > 0;
  const attackRows = selectedAttackers.map((id) => (
    <label class="block-pair attack-pair" key={id}>
      {permLabel(id)} →
      <select value={attackTargets[id] ?? opp} onChange={(e) => { const at = (e.currentTarget as HTMLSelectElement).value; setAttackTargets((cur) => ({ ...cur, [id]: at })); }}>
        <option value={opp}>{meta.opponentName}</option>
        {theirWalkers.map((w) => <option key={w.id} value={w.id}>{permLabel(w.id)} (loyalty {w.loyalty})</option>)}
      </select>
    </label>
  ));
  const attackPlanner = splitAttack && (
    <div class="block-planner" role="group" aria-label="What each creature attacks">
      <span class="muted small">Choose what each creature attacks:</span>
      {attackRows}
    </div>
  );
  const blockPlanner = (canDeclareBlockers && (selectedBlockPairs.length > 0 || selBlocker)) && (
    <div class="block-planner">
      {selBlocker && <span class="muted small">Selected blocker: <b>{getDef(mine.battlefield.find((b) => b.id === selBlocker)?.cardId ?? '', v.defs)?.name}</b> — click an attacker</span>}
      {selectedBlockPairs.map(([b, a]) => {
        const bd = mine.battlefield.find((x) => x.id === b.split('+')[0]);
        const ad = theirs.battlefield.find((x) => x.id === a);
        return (
          <span class="block-pair" key={b}>
            {getDef(bd?.cardId ?? '', v.defs)?.name ?? 'Blocker'} → {getDef(ad?.cardId ?? '', v.defs)?.name ?? 'Attacker'}
            <button type="button" class="icon-btn" onClick={() => setBlocks((cur) => withoutBlock(cur, b))} aria-label="Remove block">×</button>
          </span>
        );
      })}
      {!menaceOk && <span class="warn-text small">Menace: a menacing attacker needs two blockers (or none).</span>}
    </div>
  );
  const handCard = (c: CardRef) => {
    const acts = cardActions(c.instanceId);
    const playable = !pending && myPriority && acts.length > 0;
    return (
      <MiniCard
        key={c.instanceId} cardId={c.cardId} extraDefs={v.defs}
        onClick={() => clickHand(c.instanceId)}
        selected={selCard === c.instanceId || paying?.card === c.instanceId}
        playable={playable}
        dim={!pending && myPriority && acts.length === 0}
      />
    );
  };
  const pileCard = (c: CardRef & { from: string }) => (
    <MiniCard cardId={c.cardId} extraDefs={v.defs} label={c.from} selected={selCard === c.instanceId || paying?.card === c.instanceId} playable={myPriority && cardActions(c.instanceId).length > 0}
      dim={cardActions(c.instanceId).length === 0} onClick={() => clickHand(c.instanceId, c.cardId)} />
  );
  const menu = !aiming && sel && (ways.length > 0 || combatChoice) && selectedCardId && (!pending || askedToPay) ? (
    <>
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
          {listedTargets.map((t) => (
            <button type="button" key={t} class="primary" disabled={s.busy} onClick={() => pickTarget(t)}>{t === '' ? 'No target' : `→ ${targetName(v, me, opp, names, t)}`}</button>
          ))}
        </>
      )}
      {(sel.picked.length > 0 || (sel.way && (ways.length > 1 || selOnField))) && (
        <button type="button" class="ghost" onClick={goBack}>Back</button>
      )}
      {selOnField && !way && <button type="button" class="ghost" onClick={() => { setSelPerm(selOnField.id); setSelCard(null); }}>Details</button>}
      <button type="button" class="ghost" onClick={() => setSelCard(null)}>Cancel</button>
    </>
  ) : null;
  const banner = s.banner && <div class="turn-banner" key={s.banner.id}>{s.banner.text}</div>;

  // The band of the wide board.
  const picks: Picks = {
    aiming: aimText, choiceHidden: !choiceOpen, ...(payingFor ? { paying: payingFor } : {}), manaReady: legal.some((a) => a.type === 'untapMana'), canPlayLand: legal.some((a) => a.type === 'playLand'),
    ...(canDeclareAttackers ? { attackers: selectedAttackers.length, otherTargets: theirWalkers.length > 0 } : {}),
    ...(canDeclareBlockers ? { blocks: { pairs: selectedBlockPairs.length, blocker: !!selBlocker, allowed: menaceOk, required: !!mustBlock } } : {}),
  };
  const pressCompass = (does: NonNullable<Compass['does']>) => {
    if (does === 'pass') act({ type: 'pass' });
    else if (does === 'attack') declareAttackersNow();
    else if (does === 'block') confirmBlocksNow();
    else if (does === 'openChoice') setChoiceHidden(false);
    else if (does === 'pay') payNow();
    else if (mustBlock) { setBlocks(mustBlock); setSelBlocker(null); }
  };
  /** One end of an arrow, for people who cannot see it. */
  const endName = (id: string) => {
    const [place, what] = id.split(':');
    if (what === 'p1' || what === 'p2') return `a card in ${what === me ? 'your' : `${meta.opponentName}'s`} ${place}`;
    return id === me ? 'you' : targetName(v, me, opp, names, what ?? id);
  };
  const arrows = wide ? arrowsFor(v, {
    ...(canDeclareAttackers ? { attackers: selectedAttackers, attackTargets } : {}),
    ...(canDeclareBlockers ? { blocks } : {}),
    ...(aims ? { using: { id: startOf(v, aims.from), picked: aims.picked ?? [] } } : sel ? { using: sel } : {}),
  }) : [];
  const loose = aims ? (choiceOpen || !(targetIds.size + targetPlayerIds.size) ? undefined : { from: startOf(v, aims.from), kind: 'target' as const }) : aiming && sel ? { from: sel.id, kind: 'target' as const } : selBlocker ? { from: selBlocker, kind: 'block' as const } : undefined;

  const wideBoard = wide && (
    <WideBoard
      mine={mine} theirs={theirs} me={me} opp={opp} layout={s.layout} names={names} turn={v.turn} active={v.phase === 'play' ? v.activePlayer : null} defs={v.defs}
      away={awaySecs === null ? null : `Disconnected (${awaySecs}s)`} targets={canSend ? new Set([opp]) : targetPlayerIds} targetHint={canSend ? 'Attack' : 'Target'} onPlayer={clickPlayerTarget} onPile={(player, zone) => setPile({ player, zone })}
      use={inUse} onAll={(cards) => addAttackers(cards.map((p) => p.id))} arrows={<><Arrows arrows={arrows} loose={loose} /><ArrowList arrows={arrows} name={endName} /></>}
      renderPermanent={(cards) => renderPermanent(frontOf(cards), false, cards)}
      renderWaiting={(c, side) => (
        <WaitingCard card={c} side={side} defs={v.defs} selected={selCard === c.instanceId} playable={!pending && myPriority && cardActions(c.instanceId).length > 0}
          onClick={() => (side === mine ? clickHand(c.instanceId, c.cardId) : update({ inspect: { cardId: c.cardId, pinned: true } }))} />
      )}
      autoPay={s.autoPay}
      hand={[
        ...(mine.hand ?? []).map((c) => ({ id: c.instanceId, node: handCard(c) })),
        // Suspended and foretold cards have a place on the board; a known top card lies on the library.
        ...fromPiles.filter((c) => !mine.aside?.[c.instanceId] && (c.from !== 'Top of library' || cardActions(c.instanceId).length > 0)).map((c) => ({ id: c.instanceId, node: pileCard(c), fromPile: true })),
      ]}
    >
      <Band
        v={v} me={me} opponent={meta.opponentName} tip={tipFor(v, me, meta.opponentName, picks)} compass={compassFor(v, me, meta.opponentName, picks)} busy={s.busy}
        unread={s.unreadChat} confirmConcede={confirmConcede} onPress={pressCompass} onLog={() => setLogOpen(true)} layoutOpen={layoutOpen} onLayout={() => setLayoutOpen(!layoutOpen)} onConcede={concede}
        stack={<StackView v={v} me={me} names={names} defs={v.defs} />}
        extra={aiming && sel ? (
          <>
            {(sel.picked.length > 0 || ways.length > 1 || selOnField) && <button type="button" class="ghost" onClick={goBack}>Back</button>}
            <button type="button" onClick={() => setSel(null)}>Cancel</button>
          </>
        ) : paying ? <button type="button" onClick={() => setHeld(null)}>Cancel</button> : payChoice && !choiceOpen ? (
          <>
            <button type="button" class={pending.pays!.short ? undefined : 'primary'} disabled={s.busy} onClick={() => act({ type: 'resolveChoice', choiceId: pending.id, yes: true })}>Pay</button>
            <button type="button" disabled={s.busy} onClick={() => act({ type: 'resolveChoice', choiceId: pending.id, yes: false })}>Don't pay</button>
          </>
        ) : aims ? (
          <>
            {aims.ids.includes('') && <button type="button" disabled={s.busy} onClick={() => answerAim('')}>No target</button>}
            {aims.now && <button type="button" disabled={s.busy} onClick={() => answerAim(aims.now!)}>Keep target</button>}
          </>
        ) : (
          <>
            {canDeclareAttackers && selectedAttackers.length > 0 && <button type="button" onClick={() => { setSelectedAttackers([]); setAttackTargets({}); }}>Clear</button>}
            {canDeclareBlockers && (selectedBlockPairs.length > 0 || selBlocker) && <button type="button" onClick={() => { setBlocks({}); setSelBlocker(null); }}>Clear</button>}
          </>
        )}
      />
      {menu && sel && <CardMenu cardId={sel.id}>{menu}</CardMenu>}
      {banner}
    </WideBoard>
  );

  const stackedBoard = !wide && (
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

      <div class="center-bar">{turnInfo}{stackZone}{combatZone}</div>

      {renderRow(mine, me, true)}
      {renderRow(mine, me, false)}
      <PlayerBar
        side={mine} playerId={me} name={s.room?.players.find((p) => p.seat === me)?.name ?? 'You'} mine autoPay={s.autoPay} active={isActive && v.phase === 'play'}
        targetable={targetPlayerIds.has(me)} onClick={() => clickPlayerTarget(me)} onPile={(zone) => setPile({ player: me, zone })}
      />

      {statusBar}
      {attackPlanner}
      {blockPlanner}

      <div class="hand" aria-label="Your hand">
        <span class="hand-label">Your hand <b>{mine.handCount}</b></span>
        {(mine.hand ?? []).map(handCard)}
        {fromPiles.map((c) => <span class="from-pile" key={c.instanceId}>{pileCard(c)}</span>)}
        {(mine.hand ?? []).length === 0 && <span class="muted">Your hand is empty.</span>}
      </div>

      {menu && <div class="action-pop" role="dialog" aria-label="Card actions">{menu}</div>}
      {banner}
    </div>
  );

  return (
    <div class={`game ${myPriority ? 'my-turn' : ''} ${wide ? 'wide' : ''} ${wide && layoutOpen ? 'with-panel' : ''}`}>
      {wide ? wideBoard : stackedBoard}
      {wide && layoutOpen && <LayoutPanel settings={s.layout} opponent={meta.opponentName} onClose={() => setLayoutOpen(false)} />}

      {wide ? logOpen && <LogWindow s={s} onClose={() => setLogOpen(false)} /> : <SidePanel s={s} open={sideOpen} onClose={() => setSideOpen(false)} />}

      {inSetup && !pending && <div class="overlay-center"><SetupPanel view={v} me={me} legal={legal} busy={s.busy} opponentName={meta.opponentName} /></div>}
      {inSetup && pending && !myChoice && <div class="overlay-center"><div class="setup-wait panel"><h2>Waiting for {meta.opponentName}…</h2><p class="muted">{pending.player === opp ? 'They are putting cards on the bottom of their library.' : ''}</p><div class="spinner" aria-hidden="true" /></div></div>}
      {choiceOpen && pending && <ChoicePrompt choice={pending} view={v} me={me} busy={s.busy} onHide={() => setChoiceHidden(true)} />}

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

// Re-exported for components/tests that need the card back image path.
export function cardBackUrl(): string {
  return cardImageUrl('');
}

// Keep a reference so TypeScript does not drop the type-only import used by the dev-only helper above.
export type { ServerMessage };
