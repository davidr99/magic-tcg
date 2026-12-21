// Structural validation of untrusted client messages. Game legality is the
// engine's job; this only makes sure shapes and sizes are sane.
import type { Action } from '@magic-tcg/engine';
import type { ClientMessage, DeckSelection } from '@magic-tcg/protocol';

export type Parsed = { ok: true; msg: ClientMessage } | { ok: false; reason: string };

const MAX_ID = 64;
const MAX_LIST = 80;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = MAX_ID): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isInt = (v: unknown, min = 0, max = 1000): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isStrList = (v: unknown, max = MAX_LIST): v is string[] => Array.isArray(v) && v.length <= max && v.every((x) => isStr(x));
const optStrList = (v: unknown, max?: number) => v === undefined || isStrList(v, max);

class Bad extends Error {}
function need(cond: boolean, what: string): asserts cond {
  if (!cond) throw new Bad(what);
}

function choiceFields(a: Obj): { choiceId: string; selected?: string[]; yes?: boolean; option?: number } {
  need(isStr(a.choiceId), 'choiceId');
  need(optStrList(a.selected), 'selected');
  need(a.yes === undefined || typeof a.yes === 'boolean', 'yes');
  need(a.option === undefined || isInt(a.option, 0, 50), 'option');
  const out: { choiceId: string; selected?: string[]; yes?: boolean; option?: number } = { choiceId: a.choiceId };
  if (a.selected !== undefined) out.selected = a.selected as string[];
  if (a.yes !== undefined) out.yes = a.yes as boolean;
  if (a.option !== undefined) out.option = a.option as number;
  return out;
}

export function validateAction(a: unknown): Action {
  need(isObj(a), 'action must be an object');
  need(typeof a.type === 'string', 'action.type missing');
  switch (a.type) {
    case 'keepHand':
      return { type: 'keepHand' };
    case 'mulligan':
      return { type: 'mulligan' };
    case 'pass':
      return { type: 'pass' };
    case 'concede':
      return { type: 'concede' };
    case 'playLand':
      need(isStr(a.card), 'playLand.card');
      return { type: 'playLand', card: a.card };
    case 'castSpell':
      need(isStr(a.card), 'castSpell.card');
      need(optStrList(a.targets, 8), 'castSpell.targets');
      return { type: 'castSpell', card: a.card, ...(a.targets ? { targets: a.targets as string[] } : {}) };
    case 'activateAbility':
      need(isStr(a.permanent), 'activateAbility.permanent');
      need(isInt(a.ability, 0, 50), 'activateAbility.ability');
      need(optStrList(a.targets, 8), 'activateAbility.targets');
      return { type: 'activateAbility', permanent: a.permanent, ability: a.ability as number, ...(a.targets ? { targets: a.targets as string[] } : {}) };
    case 'declareAttackers':
      need(isStrList(a.attackers, 40), 'declareAttackers.attackers');
      return { type: 'declareAttackers', attackers: a.attackers as string[] };
    case 'declareBlockers': {
      need(isObj(a.blocks), 'declareBlockers.blocks');
      const entries = Object.entries(a.blocks);
      need(entries.length <= 60, 'declareBlockers.blocks too large');
      const blocks: Record<string, string> = {};
      for (const [k, v] of entries) {
        need(isStr(k) && isStr(v), 'declareBlockers.blocks entry');
        blocks[k] = v as string;
      }
      return { type: 'declareBlockers', blocks };
    }
    case 'resolveChoice':
      return { type: 'resolveChoice', ...choiceFields(a) };
    default:
      throw new Bad('unknown action type');
  }
}

function deckSelection(d: unknown): DeckSelection {
  need(isObj(d), 'deck must be an object');
  if (d.kind === 'starter') {
    need(isStr(d.deckId), 'deck.deckId');
    return { kind: 'starter', deckId: d.deckId };
  }
  need(d.kind === 'custom', 'deck.kind');
  need(isStrList(d.cards, 60), 'deck.cards');
  return { kind: 'custom', cards: d.cards as string[] };
}

export function parseClientMessage(raw: string): Parsed {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'Message is not valid JSON' };
  }
  try {
    need(isObj(data), 'message must be an object');
    const m = data;
    switch (m.type) {
      case 'hello':
        need(isInt(m.protocolVersion, 0, 1e6), 'protocolVersion');
        return { ok: true, msg: { type: 'hello', protocolVersion: m.protocolVersion } };
      case 'createRoom':
        need(typeof m.name === 'string' && m.name.length <= 200, 'name');
        need(m.vsComputer === undefined || typeof m.vsComputer === 'boolean', 'createRoom.vsComputer');
        need(m.difficulty === undefined || m.difficulty === 'easy' || m.difficulty === 'normal' || m.difficulty === 'hard', 'createRoom.difficulty');
        return {
          ok: true,
          msg: {
            type: 'createRoom', name: m.name,
            ...(m.vsComputer ? { vsComputer: true } : {}),
            ...(m.vsComputer && m.difficulty ? { difficulty: m.difficulty as 'easy' | 'normal' | 'hard' } : {}),
          },
        };
      case 'joinRoom':
        need(typeof m.code === 'string' && m.code.length <= 32, 'code');
        need(typeof m.name === 'string' && m.name.length <= 200, 'name');
        return { ok: true, msg: { type: 'joinRoom', code: m.code, name: m.name } };
      case 'selectDeck':
        return { ok: true, msg: { type: 'selectDeck', deck: deckSelection(m.deck) } };
      case 'ready':
        need(typeof m.ready === 'boolean', 'ready');
        return { ok: true, msg: { type: 'ready', ready: m.ready } };
      case 'gameAction':
        return { ok: true, msg: { type: 'gameAction', action: validateAction(m.action) } };
      case 'resolveChoice':
        return { ok: true, msg: { type: 'resolveChoice', ...choiceFields(m) } };
      case 'concede':
      case 'rematch':
      case 'leaveRoom':
        return { ok: true, msg: { type: m.type } };
      case 'chat':
        need(typeof m.text === 'string' && m.text.length <= 4000, 'text');
        return { ok: true, msg: { type: 'chat', text: m.text } };
      case 'reconnect':
        need(isStr(m.sessionToken, 200), 'sessionToken');
        return { ok: true, msg: { type: 'reconnect', sessionToken: m.sessionToken as string } };
      case 'ping':
        need(typeof m.t === 'number' && Number.isFinite(m.t), 't');
        return { ok: true, msg: { type: 'ping', t: m.t as number } };
      default:
        return { ok: false, reason: 'Unknown message type' };
    }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, reason: `Malformed message: ${e.message}` };
    throw e;
  }
}
