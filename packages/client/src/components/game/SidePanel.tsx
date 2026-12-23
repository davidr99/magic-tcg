// The game log and the chat.
import { useEffect, useRef, useState } from 'preact/hooks';
import { markChatRead, update, type AppState } from '../../store';
import { Chat } from '../Chat';

export function SidePanel({ s, open, onClose }: { s: AppState; open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<'log' | 'chat'>('log');
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [s.log.length, tab, open]);
  useEffect(() => { if (tab === 'chat') markChatRead(); }, [tab, s.chat.length]);
  return (
    <aside class={`side ${open ? 'open' : ''}`}>
      <div class="side-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'log'} class={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>Log</button>
        <button type="button" role="tab" aria-selected={tab === 'chat'} class={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>
          Chat{s.unreadChat > 0 && tab !== 'chat' ? ` (${s.unreadChat})` : ''}
        </button>
        <button type="button" class="ghost" onClick={() => update({ showRules: true })}>Rules</button>
        <button type="button" class="ghost only-narrow" onClick={() => onClose()} aria-label="Close panel">✕</button>
      </div>
      {tab === 'log' ? (
        <div class="log" ref={logRef} aria-live="polite">
          {s.log.map((l) => <div key={l.id} class={`log-line ${l.kind}`}>{l.text}</div>)}
        </div>
      ) : (
        <Chat s={s} />
      )}
    </aside>
  );
}
