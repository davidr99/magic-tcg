import { useEffect, useState } from 'preact/hooks';
import { BOT_DIFFICULTIES, MAX_NAME_LENGTH, ROOM_CODE_LENGTH, ROOM_CODE_ALPHABET, type BotDifficulty } from '@magic-tcg/protocol';
import { CURATED_IDS, TOTAL_CATALOGUE_CARDS, uniqueOwnedCount } from '@magic-tcg/cards';
import { cardImageUrl } from '../cards';
import { openProgress, saveTrainerNow, send, setName, startLocalGame, update, type AppState } from '../store';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const SHOWCASE_NAMES = ['Lightning Bolt', 'Serra Angel', 'Vampire Nighthawk', 'Llanowar Elves', 'Opt'];
const DIFFICULTY_LABEL: Record<BotDifficulty, string> = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };
const DIFFICULTY_INFO: Record<BotDifficulty, string> = {
  easy: 'Relaxed: random plays, loose attacks and blocks, and no combat tricks.',
  normal: 'Balanced: plays lands and spells on curve, blocks profitably, counters key spells and uses combat tricks.',
  hard: 'Tactical: plans mana colours, holds back mana dorks, blocks with the full board in mind and plays around tricks.',
};

function ArcaneMark({ size = 72 }: { size?: number }) {
  return (
    <svg class="hero-mark" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id="amg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#ffe39a" />
          <stop offset="0.5" stop-color="#e09a2e" />
          <stop offset="1" stop-color="#7a3bd6" />
        </linearGradient>
      </defs>
      <circle cx="50" cy="50" r="45" fill="#0c1734" stroke="url(#amg)" stroke-width="4" />
      <path d="M50 10 L58 40 L88 50 L58 60 L50 90 L42 60 L12 50 L42 40 Z" fill="url(#amg)" opacity="0.95" />
      <path d="M50 26 L56 45 L75 50 L56 55 L50 74 L44 55 L25 50 L44 45 Z" fill="#0c1734" />
      <circle cx="50" cy="50" r="7" fill="url(#amg)" />
    </svg>
  );
}

export function Home({ s }: { s: AppState }) {
  const [code, setCode] = useState(s.inviteCode ?? '');
  const [difficulty, setDifficulty] = useState<BotDifficulty>(() => {
    try {
      const saved = localStorage.getItem('mtg.botDifficulty');
      return saved === 'easy' || saved === 'hard' || saved === 'normal' ? saved : 'normal';
    } catch { return 'normal'; }
  });
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [apkUrl, setApkUrl] = useState<string | null>(null);
  useEffect(() => {
    if (s.native) return;
    let cancelled = false;
    const url = new URL('download/MagicTCG-Android.apk', document.baseURI).href;
    const check = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      fetch(url, { method: 'HEAD' })
        .then((r) => {
          const ct = r.headers.get('content-type') ?? '';
          if (!cancelled && r.ok && !ct.includes('text/html')) setApkUrl(url);
        })
        .catch(() => { /* optional download */ });
    };
    check();
    window.addEventListener('online', check);
    return () => {
      cancelled = true;
      window.removeEventListener('online', check);
    };
  }, [s.native]);
  useEffect(() => {
    if (s.native) return;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as InstallPromptEvent);
    };
    const onInstalled = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [s.native]);
  const installApp = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    try { await installPrompt.userChoice; } catch { /* ignore */ }
    setInstallPrompt(null);
  };
  const chooseDifficulty = (d: BotDifficulty) => {
    setDifficulty(d);
    try { localStorage.setItem('mtg.botDifficulty', d); } catch { /* ignore */ }
  };
  const name = s.name;
  const ready = !s.native && s.conn === 'open' && s.welcomed;
  const nameOk = name.trim().length > 0;
  const playOffline = () => startLocalGame(name, difficulty);
  const cleanCode = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const codeOk = cleanCode.length === ROOM_CODE_LENGTH && [...cleanCode].every((c) => ROOM_CODE_ALPHABET.includes(c));
  const join = (c: string) => send({ type: 'joinRoom', code: c, name: name.trim() });
  return (
    <div class="home">
      <header class="hero">
        <ArcaneMark size={78} />
        <div class="hero-kicker">Trading Card Game · Battle Arena</div>
        <h1>Magic <span>TCG</span></h1>
        <p class="tagline">Build a 60-card deck from real Magic: The Gathering cards, summon creatures, cast spells, and reduce your opponent from 20 life to zero.</p>
      </header>
      <div class="showcase" aria-hidden="true">
        {SHOWCASE_NAMES.map((n) => {
          const id = CURATED_IDS[n];
          const src = id ? cardImageUrl(id) : '';
          return src ? <div class="showcase-card" key={n}><img src={src} alt="" draggable={false} /></div> : null;
        })}
      </div>
      <section class="trainer-card-home panel" aria-label="Planeswalker card">
        <div class="tc-id">
          <ArcaneMark size={48} />
          <div>
            <div class="tc-kicker">Planeswalker Card</div>
            <div class="tc-name">{name.trim() || 'New Planeswalker'}</div>
            <div class="muted small">{s.profile.wins} wins · {s.profile.losses} losses{s.profile.streak > 1 ? ` · ${s.profile.streak} win streak` : ''}</div>
          </div>
        </div>
        <div class="tc-stats">
          <div class="tc-money" title="Money earned from battles"><small>MONEY</small><b>$ {s.profile.money}</b></div>
          <div class="tc-collection"><small>COLLECTION</small><b>{uniqueOwnedCount(s.profile.collection).toLocaleString()} <span>/ {TOTAL_CATALOGUE_CARDS.toLocaleString()}</span></b></div>
        </div>
        <div class="tc-actions">
          <button type="button" class="primary" onClick={() => openProgress('shop')}>Shop &amp; Packs</button>
          <button type="button" onClick={() => openProgress('collection')}>Collection</button>
          <button type="button" onClick={() => openProgress('builder')}>Deck Builder</button>
          {installPrompt && <button type="button" onClick={installApp} title="Install this game on your device">Install app</button>}
          <button type="button" class="ghost tc-save" onClick={saveTrainerNow} title="Progress saves automatically in this browser">Saved ✓</button>
        </div>
      </section>
      <div class="home-panels">
        <section class="panel">
          <h2>Start a battle</h2>
          <label class="field">
            <span>Your name</span>
            <input type="text" value={name} maxLength={MAX_NAME_LENGTH} placeholder="e.g. Jace" autoComplete="nickname" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          </label>
          {s.inviteCode && !s.native && (
            <div class="invite">
              <p>You were invited to room <b class="code">{s.inviteCode}</b>.</p>
              <button type="button" class="primary big" disabled={!ready || !nameOk} onClick={() => join(s.inviteCode!)}>Join the battle</button>
            </div>
          )}
          <div class="home-actions">
            {!s.native && (
              <>
                <button type="button" class={s.inviteCode ? '' : 'primary big'} disabled={!ready || !nameOk} onClick={() => send({ type: 'createRoom', name: name.trim() })}>
                  Create a room
                </button>
                {!s.inviteCode && <div class="online-divider"><span>or play solo</span></div>}
              </>
            )}
            <div class="difficulty-row" role="group" aria-label="Computer difficulty">
              <span class="difficulty-label">Computer level</span>
              {BOT_DIFFICULTIES.map((d) => (
                <button type="button" key={d} class={difficulty === d ? 'on' : ''} aria-pressed={difficulty === d} onClick={() => chooseDifficulty(d)}>
                  {DIFFICULTY_LABEL[d]}
                </button>
              ))}
            </div>
            <p class="difficulty-info muted small">{DIFFICULTY_INFO[difficulty]}</p>
            {!s.native && (
              <button type="button" class="vs-computer big" disabled={!ready || !nameOk} onClick={() => send({ type: 'createRoom', name: name.trim(), vsComputer: true, difficulty })}>
                Play vs Computer
                <small>{DIFFICULTY_LABEL[difficulty]} level · online room, win money and packs</small>
              </button>
            )}
            <button type="button" class={`offline-play big${s.native ? ' primary' : ''}`} disabled={!nameOk} onClick={playOffline}>
              {s.native ? 'Play vs Computer' : 'Play offline on this device'}
              <small>{DIFFICULTY_LABEL[difficulty]} level · no server or internet needed</small>
            </button>
            {!s.native && (
              <form class="join-form" onSubmit={(e) => { e.preventDefault(); if (codeOk) join(cleanCode); }}>
                <input type="text" value={code} placeholder="Room code" aria-label="Room code" maxLength={8} autoCapitalize="characters" onInput={(e) => setCode((e.target as HTMLInputElement).value.toUpperCase())} />
                <button type="submit" disabled={!ready || !nameOk || !codeOk}>Join</button>
              </form>
            )}
          </div>
          {!nameOk && <p class="muted small">Enter a name to start.</p>}
          {!s.native && !ready && <p class="muted small">Connecting to the server for online rooms. Offline play works right now.</p>}
          {s.native && <p class="muted small">Offline mode · the whole game runs on this device.</p>}
          {!s.native && apkUrl && (
            <p class="apk-download">
              <a href={apkUrl} download>Download the Android app (APK)</a>
              <span class="muted small">Install once and play without a server or internet.</span>
            </p>
          )}
        </section>
        <section class="panel about">
          <h2>How it works</h2>
          <ol>
            <li>Play solo against the <b>Computer</b>, or create a room and send the invite link to a friend.</li>
            <li>Each player picks a starter deck — or a deck saved in your Deck Builder — and presses Ready.</li>
            <li>Play lands, cast creatures and spells, attack and block. Reduce your opponent from 20 life to 0 to win!</li>
            <li>Winning battles earns money. Spend it in the Shop on booster packs or single cards, then build your own deck from your collection.</li>
          </ol>
          <button type="button" onClick={() => update({ showRules: true })}>Read the rules</button>
          <p class="fan-note">Fan-made browser game using card data and images from Scryfall. Magic: The Gathering is a trademark of Wizards of the Coast. Not affiliated with or endorsed by Wizards of the Coast.</p>
        </section>
      </div>
    </div>
  );
}
