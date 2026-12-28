// Application state + server message handling.
import { useEffect, useState } from 'preact/hooks';
import type { Action, ChoiceView, EndReason, GameEvent, PlayerId, PlayerView } from '@magic-tcg/engine';
import { PROTOCOL_VERSION, type BotDifficulty, type ChatLine, type ClientMessage, type RoomState, type ServerMessage } from '@magic-tcg/protocol';
import { Connection, socketUrl, type ConnStatus } from './net';
import { LocalGameSession } from './localGame';
import { describeEvent, refreshLogNames, type LogCtx, type LogLine } from './log';
import { cardName } from './cards';
import { loadSettings, saveSettings, type LayoutSettings } from './layout-settings';
import { loadAutoPay, saveAutoPay } from './paying';
import {
  buySingle, deleteDeck, loadProfile, openPack, persistProfile, recordMatch, resetProfile, saveDeck,
  type PackOpenResult, type SavedDeck, type SingleBuyResult, type TrainerProfile,
} from './profile';

export type ProgressTab = 'shop' | 'collection' | 'builder';

export interface GameData {
  view: PlayerView;
  legalActions: Action[];
  pending: ChoiceView | null;
  seq: number;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'good' | 'bad';
}

export interface Fx {
  id: number;
  target: string;
  text: string;
  kind: 'damage' | 'heal' | 'status';
}

export interface AppState {
  conn: ConnStatus;
  everConnected: boolean;
  welcomed: boolean;
  fatal: string | null;
  name: string;
  room: RoomState | null;
  chat: ChatLine[];
  unreadChat: number;
  meta: { you: PlayerId; opponentName: string; firstPlayer: PlayerId } | null;
  game: GameData | null;
  ended: { winner: PlayerId; reason: EndReason; youWon: boolean; matchId?: string; reward?: number; duplicate?: boolean } | null;
  summaryDismissed: boolean;
  log: LogLine[];
  toasts: Toast[];
  fx: Fx[];
  banner: { text: string; id: number } | null;
  opponentAway: { until: number } | null;
  busy: boolean;
  showRules: boolean;
  inviteCode: string | null;
  /** The card being read; `at` is the card on the wide board that it opens next to. */
  inspect: { cardId: string; pinned?: boolean; at?: HTMLElement } | null;
  profile: TrainerProfile;
  progressTab: ProgressTab | null;
  localGame: boolean;
  native: boolean;
  /** How the player arranged the wide board. */
  layout: LayoutSettings;
  /** Lands are tapped for the player when they pay for something. */
  autoPay: boolean;
}

function detectNative(): boolean {
  try {
    return typeof window !== 'undefined' && !!(window as unknown as { MTGCAndroid?: unknown }).MTGCAndroid;
  } catch {
    return false;
  }
}

const NAME_KEY = 'mtg.name';
const TOKEN_KEY = 'mtg.session';

function initialInvite(): string | null {
  try {
    const code = new URLSearchParams(location.search).get('room');
    return code ? code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) : null;
  } catch {
    return null;
  }
}

function storedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

let state: AppState = {
  conn: 'connecting',
  everConnected: false,
  welcomed: false,
  fatal: null,
  name: storedName(),
  room: null,
  chat: [],
  unreadChat: 0,
  meta: null,
  game: null,
  ended: null,
  summaryDismissed: false,
  log: [],
  toasts: [],
  fx: [],
  banner: null,
  opponentAway: null,
  busy: false,
  showRules: false,
  inviteCode: initialInvite(),
  inspect: null,
  profile: loadProfile(),
  progressTab: null,
  localGame: false,
  native: detectNative(),
  layout: loadSettings(),
  autoPay: loadAutoPay(),
};

const listeners = new Set<() => void>();

export function getState(): AppState {
  return state;
}

export function update(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  for (const l of listeners) l();
}

export function useAppState(): AppState {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    l();
    return () => { listeners.delete(l); };
  }, []);
  return state;
}

// ---------------------------------------------------------------------------
// Toasts, effects, log
// ---------------------------------------------------------------------------

let nextId = 1;

export function toast(text: string, kind: Toast['kind'] = 'info', ms = 3200): void {
  const t: Toast = { id: nextId++, text, kind };
  update((s) => ({ toasts: [...s.toasts.slice(-4), t] }));
  setTimeout(() => update((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) })), ms);
}

function fx(target: string, text: string, kind: Fx['kind']): void {
  const f: Fx = { id: nextId++, target, text, kind };
  update((s) => ({ fx: [...s.fx.slice(-30), f] }));
  setTimeout(() => update((s) => ({ fx: s.fx.filter((x) => x.id !== f.id) })), 2400);
}

function banner(text: string): void {
  const b = { text, id: nextId++ };
  update({ banner: b });
  setTimeout(() => update((s) => (s.banner?.id === b.id ? { banner: null } : {})), 1700);
}

const logCtx: LogCtx = { me: 'p1', names: { p1: 'Player 1', p2: 'Player 2' }, permNames: new Map() };

function refreshNamesFromView(view: PlayerView): void {
  refreshLogNames(view, logCtx);
}

function tokenNameFromDefId(defId: string): string {
  const parts = defId.split(':');
  return parts[1] ? `${parts[1]} Token` : 'a token';
}

function pushLog(lines: Omit<LogLine, 'id'>[]): void {
  if (!lines.length) return;
  update((s) => ({ log: [...s.log, ...lines.map((l) => ({ ...l, id: nextId++ }))].slice(-500) }));
}

function processEvents(events: GameEvent[]): void {
  const lines: Omit<LogLine, 'id'>[] = [];
  const me = logCtx.me;
  for (const e of events) {
    // Make sure names referenced by events exist before describing them.
    if (e.type === 'permanentEntered') {
      logCtx.permNames.set(e.permanentId, e.token ? tokenNameFromDefId(e.card) : cardName(e.card));
    } else if (e.type === 'spellCast') {
      logCtx.permNames.set(e.stackId, cardName(e.card));
    }
    const d = describeEvent(e, logCtx);
    if (d) lines.push({ ...d, text: d.text.charAt(0).toUpperCase() + d.text.slice(1) });
    switch (e.type) {
      case 'damageDealt':
        if (e.amount > 0 && e.target !== 'p1' && e.target !== 'p2') fx(e.target, `−${e.amount}`, 'damage');
        break;
      case 'creatureDestroyed':
        if (e.controller === me) toast(`${cardName(e.card, state.game?.view.defs)} was destroyed!`, 'bad', 3000);
        break;
      case 'turnStarted':
        banner(e.player === me ? 'Your turn' : `${logCtx.names[e.player]}'s turn`);
        break;
      case 'turnLimitReached':
        toast('Turn limit reached — the healthier player wins.', 'info', 4000);
        break;
      default:
        break;
    }
  }
  pushLog(lines);
}

// ---------------------------------------------------------------------------
// Server messages
// ---------------------------------------------------------------------------

let resuming = false;
const chatKeys = new Set<string>();

function setUrlRoom(code: string | null): void {
  try {
    const url = new URL(location.href);
    if (code) url.searchParams.set('room', code);
    else url.searchParams.delete('room');
    history.replaceState(null, '', url.toString());
  } catch { /* ignore */ }
}

function handle(m: ServerMessage): void {
  switch (m.type) {
    case 'welcome':
      try { sessionStorage.setItem(TOKEN_KEY, m.sessionToken); } catch { /* ignore */ }
      update({ welcomed: true, ...(m.name && m.name !== 'Planeswalker' && !state.name ? { name: m.name } : {}) });
      return;
    case 'roomState': {
      const prev = state.room;
      logCtx.me = m.room.you;
      for (const p of m.room.players) logCtx.names[p.seat] = p.name;
      const isLocal = m.room.code === 'LOCAL';
      const patch: Partial<AppState> = { room: m.room, inviteCode: null, ...(isLocal ? { localGame: true } : {}) };
      if (m.room.status === 'waiting' && prev?.status === 'playing') patch.busy = false;
      if (m.room.status === 'waiting') resuming = false;
      update(patch);
      if (isLocal) setUrlRoom(null);
      else setUrlRoom(m.room.code);
      return;
    }
    case 'leftRoom': {
      resuming = false;
      const hadRoom = state.room !== null;
      localSession = null;
      update({ room: null, game: null, meta: null, ended: null, chat: [], log: [], busy: false, opponentAway: null, localGame: false });
      chatKeys.clear();
      setUrlRoom(null);
      if (m.reason && hadRoom) toast(m.reason, 'info', 5000);
      return;
    }
    case 'gameStarted': {
      logCtx.me = m.you;
      logCtx.names[m.you] = state.room?.players.find((p) => p.seat === m.you)?.name ?? 'You';
      logCtx.names[m.you === 'p1' ? 'p2' : 'p1'] = m.opponentName;
      const resumingSame = resuming && state.meta !== null;
      resuming = false;
      if (!resumingSame) {
        logCtx.permNames.clear();
        update({ meta: { you: m.you, opponentName: m.opponentName, firstPlayer: m.firstPlayer }, game: null, ended: null, summaryDismissed: false, log: [], fx: [], busy: false });
      } else {
        update({ meta: { you: m.you, opponentName: m.opponentName, firstPlayer: m.firstPlayer } });
        pushLog([{ text: 'Reconnected.', kind: 'neutral' }]);
      }
      return;
    }
    case 'gameView':
      refreshNamesFromView(m.view);
      update({ game: { view: m.view, legalActions: m.legalActions, pending: m.pendingChoice, seq: m.seq }, busy: false, ...(state.inspect && !state.inspect.pinned ? { inspect: null } : {}) });
      return;
    case 'events':
      processEvents(m.events);
      return;
    case 'gameEnded': {
      const result = recordMatch(state.profile, m.matchId, m.youWon, m.reason);
      applyProfile(result.profile, {
        ended: { winner: m.winner, reason: m.reason, youWon: m.youWon, matchId: m.matchId, reward: result.reward, duplicate: result.duplicate },
        summaryDismissed: false, opponentAway: null,
      });
      toast(m.youWon ? `Victory! +$${result.reward}` : `Defeat · +$${result.reward} consolation`, m.youWon ? 'good' : 'bad', 4000);
      return;
    }
    case 'opponentDisconnected':
      update({ opponentAway: { until: Date.now() + m.graceSeconds * 1000 } });
      toast('Your opponent lost connection.', 'info');
      return;
    case 'opponentReconnected':
      update({ opponentAway: null });
      toast('Your opponent is back.', 'info');
      return;
    case 'chat': {
      const key = `${m.line.at}|${m.line.from}|${m.line.text}`;
      if (chatKeys.has(key)) return;
      chatKeys.add(key);
      update((s) => ({ chat: [...s.chat, m.line].slice(-200), unreadChat: s.unreadChat + (m.line.from === s.room?.you ? 0 : 1) }));
      return;
    }
    case 'error':
      update({ busy: false });
      if (m.code === 'badSession') {
        try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
        resuming = false;
        if (state.room) update({ room: null, game: null, meta: null, ended: null });
        send({ type: 'hello', protocolVersion: PROTOCOL_VERSION });
        if (m.reason.includes('another window')) update({ fatal: 'This game was opened in another window or tab.' });
        return;
      }
      if (m.code === 'versionMismatch') {
        update({ fatal: 'The server was updated. Please reload the page.' });
        return;
      }
      toast(m.reason, 'error', 4500);
      return;
    case 'pong':
      return;
  }
}

// ---------------------------------------------------------------------------
// Connection + outgoing
// ---------------------------------------------------------------------------

let conn: Connection | null = null;
let localSession: LocalGameSession | null = null;

export function startLocalGame(name: string, difficulty: BotDifficulty): void {
  localSession?.dispose();
  const session = new LocalGameSession(difficulty, {
    deliver: (m) => {
      try { handle(m); } catch (e) { console.error('failed to handle local message', m, e); }
    },
  });
  localSession = session;
  update({ localGame: true, fatal: null, busy: false, ended: null, summaryDismissed: false });
  session.open(name.trim() || 'Planeswalker');
}

export function connect(): void {
  if (conn || state.native) return;
  conn = new Connection(socketUrl(), {
    onOpen: () => {
      let token: string | null = null;
      try { token = sessionStorage.getItem(TOKEN_KEY); } catch { /* ignore */ }
      if (token) {
        resuming = true;
        conn!.send({ type: 'reconnect', sessionToken: token });
      } else conn!.send({ type: 'hello', protocolVersion: PROTOCOL_VERSION });
    },
    onMessage: (m) => {
      try { handle(m); } catch (e) { console.error('failed to handle', m, e); }
    },
    onStatus: (s) => update((st) => ({ conn: s, everConnected: st.everConnected || s === 'open', ...(s !== 'open' ? { busy: false, welcomed: false } : {}) })),
  });
  conn.start();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') conn?.nudge();
  });
  window.addEventListener('online', () => conn?.nudge());
}

export function send(m: ClientMessage): boolean {
  if (state.localGame && localSession) {
    localSession.send(m);
    return true;
  }
  const ok = conn?.send(m) ?? false;
  if (!ok) toast(state.native ? 'Offline game is not ready yet.' : 'Not connected to the server. Reconnecting…', 'error');
  return ok;
}

/** False when it could not be saved for the next visit. */
export function changeLayout(change: (now: LayoutSettings) => LayoutSettings): boolean {
  const layout = change(state.layout);
  update({ layout });
  return saveSettings(layout);
}

/** The game is told by the game screen, which also does that for each new game. */
export function setAutoPay(on: boolean): void {
  update({ autoPay: on });
  saveAutoPay(on);
}

export function setName(name: string): void {
  applyProfile(persistProfile({ ...state.profile, name }), { name });
  try { localStorage.setItem(NAME_KEY, name); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Profile, money, shop and saved decks
// ---------------------------------------------------------------------------

function applyProfile(profile: TrainerProfile, patch: Partial<AppState> = {}): boolean {
  update({ ...patch, profile });
  if (!profile.unsaved) return true;
  toast('Could not save to browser storage. Changes are in memory only. Retry with Save now in the Planeswalker Hub before leaving.', 'error', 7000);
  return false;
}

export function saveTrainerNow(): void {
  if (applyProfile(persistProfile(state.profile))) toast('Planeswalker Card saved', 'good', 2200);
}

export function openProgress(tab: ProgressTab): void {
  update({ progressTab: tab });
}

export function closeProgress(): void {
  update({ progressTab: null });
}

export function purchasePack(packId: string): PackOpenResult {
  const result = openPack(state.profile, packId);
  if (result.ok) applyProfile(result.profile);
  else if (result.reason) toast(result.reason, 'error');
  return result;
}

export function purchaseSingle(cardId: string): SingleBuyResult {
  const result = buySingle(state.profile, cardId);
  if (result.ok) applyProfile(result.profile);
  else if (result.reason) toast(result.reason, 'error');
  return result;
}

export function persistDeck(deck: { id?: string; name: string; cards: string[] }, announce = true): SavedDeck {
  const res = saveDeck(state.profile, deck);
  if (applyProfile(res.profile) && announce) toast(`Saved “${res.deck.name}” to your Planeswalker Card`, 'good', 2400);
  return res.deck;
}

export function removeSavedDeck(deckId: string): void {
  if (applyProfile(deleteDeck(state.profile, deckId))) toast('Saved deck deleted', 'info');
}

export function resetTrainer(): void {
  if (applyProfile(resetProfile(), { ended: null })) toast('Planeswalker Card reset', 'info');
}

let busyTimer: ReturnType<typeof setTimeout> | null = null;

/** Send an engine action (routes resolveChoice / concede to their own messages). */
export function act(a: Action): void {
  if (state.busy) return;
  let ok: boolean;
  if (a.type === 'resolveChoice') {
    const { choiceId, selected, yes, option } = a;
    ok = send({ type: 'resolveChoice', choiceId, ...(selected ? { selected } : {}), ...(yes !== undefined ? { yes } : {}), ...(option !== undefined ? { option } : {}) });
  } else if (a.type === 'concede') ok = send({ type: 'concede' });
  else ok = send({ type: 'gameAction', action: a });
  if (!ok) return;
  // Offline games answer synchronously, so the response has already arrived (and cleared busy) by now.
  if (state.localGame) return;
  update({ busy: true });
  if (busyTimer) clearTimeout(busyTimer);
  busyTimer = setTimeout(() => update({ busy: false }), 6000);
}

export function markChatRead(): void {
  if (state.unreadChat) update({ unreadChat: 0 });
}

export function dismissSummary(): void {
  update({ summaryDismissed: true });
}
