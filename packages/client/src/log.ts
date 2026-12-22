// Human-readable log lines for engine events.
import type { GameEvent, PlayerId, PlayerView } from '@magic-tcg/engine';
import { cardName } from './cards';

export interface LogCtx {
  me: PlayerId;
  names: Record<PlayerId, string>;
  permNames: Map<string, string>;
}

export interface LogLine {
  id: number;
  text: string;
  kind: 'neutral' | 'turn' | 'draw' | 'play' | 'attack' | 'damage' | 'destroy' | 'life' | 'good' | 'bad' | 'system';
}

export function refreshLogNames(view: PlayerView, ctx: LogCtx): void {
  for (const p of ['p1', 'p2'] as const) {
    for (const b of view.players[p].battlefield) ctx.permNames.set(b.id, cardName(b.cardId, view.defs));
    for (const c of [...view.players[p].graveyard, ...view.players[p].exile]) ctx.permNames.set(c.instanceId, cardName(c.cardId, view.defs));
  }
  for (const s of view.stack) ctx.permNames.set(s.instanceId, cardName(s.cardId, view.defs));
}

function who(ctx: LogCtx, p: PlayerId): string {
  return p === ctx.me ? 'You' : ctx.names[p] || (p === 'p1' ? 'Player 1' : 'Player 2');
}

/** Conjugate a base verb for "You" (base form) or a named third-person subject. */
function verb(ctx: LogCtx, p: PlayerId, base: string): string {
  if (p === ctx.me) return base;
  if (base === 'go') return 'goes';
  if (base.endsWith('y') && !/[aeiou]y$/.test(base)) return `${base.slice(0, -1)}ies`;
  if (/(s|sh|ch|x|z|o)$/.test(base)) return `${base}es`;
  return `${base}s`;
}

/** Possessive for a player: "your" for the viewer, "Alice's" for anyone else. */
function possessive(ctx: LogCtx, p: PlayerId): string {
  return p === ctx.me ? 'your' : `${who(ctx, p)}'s`;
}

function permName(ctx: LogCtx, id: string | undefined): string {
  if (!id) return 'something';
  if (id === 'p1' || id === 'p2') return who(ctx, id);
  return ctx.permNames.get(id) ?? cardName(id);
}

/** Describe one engine event, or return null when it should not clutter the log. */
export function describeEvent(e: GameEvent, ctx: LogCtx): { text: string; kind: LogLine['kind'] } | null {
  switch (e.type) {
    case 'gameCreated':
      return { text: `A new game begins. ${who(ctx, e.firstPlayer)} ${verb(ctx, e.firstPlayer, 'go')} first (${e.life} life).`, kind: 'turn' };
    case 'keptHand':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'keep')} ${e.mulligans ? `a mulligan hand (${e.mulligans})` : 'an opening hand'}.`, kind: 'neutral' };
    case 'mulliganTaken':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'take')} a mulligan (${e.count}).`, kind: 'neutral' };
    case 'turnStarted': {
      const subject = who(ctx, e.player);
      return { text: subject === 'You' ? `Turn ${e.turn} — Your turn.` : `Turn ${e.turn} — ${subject}'s turn.`, kind: 'turn' };
    }
    case 'turnEnded':
    case 'stepChanged':
    case 'manaPaid':
    case 'combatDamageDone':
    case 'tokenCreated':
    case 'permanentAttached':
    case 'choiceRequested':
    case 'choiceResolved':
    case 'libraryShuffled':
    case 'scryed':
    case 'spellResolved':
      return null;
    case 'cardsDrawn': {
      if (e.player === ctx.me && e.cards.length > 0) {
        return { text: `You draw ${e.cards.map((id) => cardName(id)).join(', ')}.`, kind: 'draw' };
      }
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'draw')} ${e.count} card${e.count === 1 ? '' : 's'}.`, kind: 'draw' };
    }
    case 'cardDiscarded':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'discard')} ${cardName(e.card)}.`, kind: 'destroy' };
    case 'cardsMoved': {
      if (e.from === 'library' && e.to === 'graveyard') return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'mill')} ${e.count} card${e.count === 1 ? '' : 's'}.`, kind: 'destroy' };
      if (e.from === 'graveyard' && e.to === 'hand') return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'return')} ${e.cards.map((id) => cardName(id)).join(', ') || 'a card'} to hand.`, kind: 'play' };
      if (e.to === 'library' && e.from === 'hand') return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'put')} ${e.count} card${e.count === 1 ? '' : 's'} on the bottom of their library.`, kind: 'neutral' };
      return null;
    }
    case 'searched':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'search')} their library${e.card ? ` for ${cardName(e.card)}` : ''}${e.to === 'battlefield' ? ' and puts it onto the battlefield' : ' and puts it into their hand'}.`, kind: 'play' };
    case 'revealed':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'reveal')} ${e.cards.map((id) => cardName(id)).join(', ')}.`, kind: 'neutral' };
    case 'coinFlipped':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'flip')} a coin and ${verb(ctx, e.player, e.won ? 'win' : 'lose')}.`, kind: 'neutral' };
    case 'dieRolled':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'roll')} ${e.result} on a d${e.sides}.`, kind: 'neutral' };
    case 'voted':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'vote')} for ${e.option}.`, kind: 'neutral' };
    case 'keywordAction': {
      const verbs: Record<string, string> = { exploit: 'exploits a creature', enlist: 'enlists another creature', pair: 'is paired with another creature' };
      if (e.permanentId && verbs[e.name]) return { text: `${permName(ctx, e.permanentId)} ${verbs[e.name]}.`, kind: 'play' };
      if (e.name === 'airbend' || e.name === 'earthbend' || e.name === 'waterbend') return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, e.name)}.`, kind: 'play' };
      return null;
    }
    case 'explored':
      return { text: `${permName(ctx, e.permanentId)} explores.`, kind: 'play' };
    case 'spellCopied':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'copy')} ${cardName(e.card)}.`, kind: 'play' };
    case 'dungeonRoom':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'enter')} ${e.room} (${e.dungeon}).`, kind: 'play' };
    case 'dungeonDone':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'complete')} the dungeon.`, kind: 'play' };
    case 'landPlayed':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'play')} ${cardName(e.card)}.`, kind: 'play' };
    case 'spellCast':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'cast')} ${cardName(e.card)}${e.targets.length ? ` targeting ${e.targets.map((t) => permName(ctx, t)).join(' and ')}` : ''}.`, kind: 'play' };
    case 'abilityActivated':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'use')} ${permName(ctx, e.permanent)}${e.name.includes(permName(ctx, e.permanent)) ? '' : ` — ${e.name}`}${e.targets.length ? ` targeting ${e.targets.map((t) => permName(ctx, t)).join(' and ')}` : ''}.`, kind: 'play' };
    case 'abilityTriggered':
      return { text: `${e.name}${e.targets.length ? ` (${e.targets.map((t) => permName(ctx, t)).join(' and ')})` : ''}.`, kind: 'play' };
    case 'setAside': {
      const how = { suspended: 'suspend', foretold: 'foretell', plotted: 'plot', warped: '', rebound: '' }[e.how];
      return how ? { text: `${who(ctx, e.player)} ${verb(ctx, e.player, how)} ${cardName(e.card)}.`, kind: 'play' } : { text: `${cardName(e.card)} is exiled, to be cast again later.`, kind: 'play' };
    }
    case 'turnedFaceUp':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'turn')} ${cardName(e.card)} face up.`, kind: 'play' };
    case 'controlChanged':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'gain')} control of ${permName(ctx, e.permanentId)}.`, kind: 'play' };
    case 'emblemCreated':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'get')} an emblem: ${e.text}`, kind: 'play' };
    case 'regenerated':
      return { text: `${permName(ctx, e.permanentId)} regenerates.`, kind: 'play' };
    case 'spellCountered':
      return { text: `${cardName(e.card)} is countered.`, kind: 'destroy' };
    case 'spellFizzled':
      return { text: `${cardName(e.card)} fizzles (its target is gone).`, kind: 'neutral' };
    case 'permanentEntered':
      if (e.token) return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'create')} ${permName(ctx, e.permanentId)}.`, kind: 'play' };
      return { text: `${cardName(e.card)} enters the battlefield${e.tapped ? ' tapped' : ''}.`, kind: 'play' };
    case 'permanentLeft': {
      const name = permName(ctx, e.permanentId);
      if (e.to === 'graveyard') {
        if (e.token) return { text: `${name} ceases to exist.`, kind: 'destroy' };
        const verbText = e.reason === 'sacrifice' ? 'is sacrificed' : e.reason === 'destroy' ? 'is destroyed' : e.reason === 'loyalty' ? 'has no loyalty left' : e.reason === 'legendRule' ? 'goes to the graveyard (legend rule)' : e.reason === 'damage' || e.reason === 'toughness' ? 'dies' : 'is put into the graveyard';
        return { text: `${name} ${verbText}.`, kind: 'destroy' };
      }
      if (e.to === 'exile') return { text: `${name} is exiled.`, kind: 'destroy' };
      if (e.to === 'hand') return { text: `${name} returns to ${possessive(ctx, e.owner)} hand.`, kind: 'neutral' };
      return null;
    }
    case 'entryChosen':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'choose')} ${e.value} for ${cardName(e.card)}.`, kind: 'neutral' };
    case 'cardsRevealed':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'reveal')} ${e.cards.map((id) => cardName(id)).join(', ')}.`, kind: 'neutral' };
    case 'lifeGained':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'gain')} ${e.amount} life (${e.total}).`, kind: e.player === ctx.me ? 'good' : 'bad' };
    case 'lifeLost':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'lose')} ${e.amount} life (${e.total}).`, kind: e.player === ctx.me ? 'bad' : 'good' };
    case 'damageDealt': {
      const src = e.source ? permName(ctx, e.source) : e.card ? cardName(e.card) : null;
      const tgt = permName(ctx, e.target);
      const subject = src ? `${src} deals` : 'Something deals';
      return { text: `${subject} ${e.amount} damage to ${tgt === 'You' ? 'you' : tgt}.`, kind: 'damage' };
    }
    case 'creatureDestroyed':
      return null;
    case 'attacked':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'attack')} with ${e.attackers.map((id) => (e.targets?.[id] ? `${permName(ctx, id)} (at ${permName(ctx, e.targets[id])})` : permName(ctx, id))).join(', ') || 'no creatures'}.`, kind: 'attack' };
    case 'blocked': {
      const entries = Object.entries(e.blocks);
      if (entries.length === 0) return null;
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'block')}: ${entries.map(([b, a]) => `${permName(ctx, b.split('+')[0]!)} blocks ${permName(ctx, a)}`).join('; ')}.`, kind: 'attack' };
    }
    case 'transformed':
      return { text: `${ctx.permNames.get(e.permanentId) ?? 'A permanent'} transforms into ${cardName(e.card)}.`, kind: 'play' };
    case 'permanentPhased':
      return { text: `${ctx.permNames.get(e.permanentId) ?? 'A permanent'} phases ${e.out ? 'out' : 'in'}.`, kind: 'neutral' };
    case 'becameBlocked':
      return { text: `${permName(ctx, e.permanentId)} becomes blocked.`, kind: 'attack' };
    case 'phaseSkipped':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'skip')} ${{ untap: 'an untap step', turn: 'a turn', combat: 'a combat phase', combats: 'the combat phases of a turn' }[e.what]}.`, kind: 'neutral' };
    case 'goaded':
      return { text: `${permName(ctx, e.permanentId)} is goaded.`, kind: 'neutral' };
    case 'exerted':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'exert')} ${permName(ctx, e.permanentId)}.`, kind: 'attack' };
    case 'lifeSwapped':
      return { text: 'Life totals are exchanged.', kind: 'neutral' };
    case 'dayChanged':
      return { text: `It becomes ${e.to}.`, kind: 'neutral' };
    case 'countReached':
      if (e.to <= e.from) return null;
      return { text: e.name === 'lore' ? `${permName(ctx, e.permanentId)} reaches chapter ${e.to}.` : `${permName(ctx, e.permanentId)} becomes level ${e.to}.`, kind: 'play' };
    case 'doorUnlocked':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'unlock')} a door of ${cardName(e.card)}.`, kind: 'play' };
    case 'speedChanged':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, e.to > e.from ? 'speed' : 'slow')} ${e.to > e.from ? 'up' : 'down'}: speed ${e.to}.`, kind: 'neutral' };
    case 'ringTempted':
      return { text: `The Ring tempts ${who(ctx, e.player).toLowerCase() === 'you' ? 'you' : who(ctx, e.player)}${e.bearer ? `: ${permName(ctx, e.bearer)} is the Ring-bearer` : ''}.`, kind: 'neutral' };
    case 'energyGained':
      return { text: `${who(ctx, e.player)} ${verb(ctx, e.player, 'get')} ${e.count} energy.`, kind: 'neutral' };
    case 'becameReady':
      return { text: `${permName(ctx, e.permanentId)} is ${e.how === 'crew' ? 'crewed' : 'saddled'}.`, kind: 'play' };
    case 'permanentUnattached':
      return { text: `${permName(ctx, e.permanentId)} comes off.`, kind: 'neutral' };
    case 'turnLimitReached':
      return { text: 'The turn limit was reached.', kind: 'system' };
    case 'gameEnded':
      return { text: `${who(ctx, e.winner)} ${verb(ctx, e.winner, 'win')} (${endReasonText(e.reason)}).`, kind: 'turn' };
    default:
      return null;
  }
}

export function endReasonText(reason: string, youWon = true): string {
  switch (reason) {
    case 'life': return youWon ? 'Your opponent was reduced to 0 life.' : 'You were reduced to 0 life.';
    case 'effect': return youWon ? 'A card made your opponent lose the game.' : 'A card made you lose the game.';
    case 'deckOut': return youWon ? 'Your opponent could not draw from an empty library.' : 'You could not draw from an empty library.';
    case 'concede': return youWon ? 'Your opponent conceded.' : 'You conceded the game.';
    case 'turnLimit': return 'The turn limit was reached — the healthier planeswalker wins.';
    default: return 'The game is over.';
  }
}
