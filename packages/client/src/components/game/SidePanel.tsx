// The game log and the chat: a column beside the stacked board, a window over the wide one.
import { useEffect, useRef, useState } from 'preact/hooks';
import { markChatRead, update, type AppState } from '../../store';
import { Chat } from '../Chat';
import { Modal } from '../Modal';

function LogAndChat({ s, open, onClose }: { s: AppState; open: boolean; onClose?: () => void }) {
  // Unread messages are the likeliest reason to open the window.
  const [tab, setTab] = useState<'log' | 'chat'>(!onClose && s.unreadChat > 0 ? 'chat' : 'log');
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [s.log.length, tab, open]);
  useEffect(() => { if (tab === 'chat') markChatRead(); }, [tab, s.chat.length]);
  return (
    <>
      <div class="side-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'log'} class={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>Log</button>
        <button type="button" role="tab" aria-selected={tab === 'chat'} class={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>
          Chat{s.unreadChat > 0 && tab !== 'chat' ? ` (${s.unreadChat})` : ''}
        </button>
        <button type="button" class="ghost" onClick={() => update({ showRules: true })}>Rules</button>
        {onClose && <button type="button" class="ghost only-narrow" onClick={() => onClose()} aria-label="Close panel">✕</button>}
      </div>
      {tab === 'log' ? (
        <div class="log" ref={logRef} aria-live="polite">
          {s.log.map((l) => <div key={l.id} class={`log-line ${l.kind}`}>{l.text}</div>)}
        </div>
      ) : (
        <Chat s={s} />
      )}
    </>
  );
}

export function SidePanel({ s, open, onClose }: { s: AppState; open: boolean; onClose: () => void }) {
  return <aside class={`side ${open ? 'open' : ''}`}><LogAndChat s={s} open={open} onClose={onClose} /></aside>;
}

export function LogWindow({ s, onClose }: { s: AppState; onClose: () => void }) {
  return <Modal title="Log and chat" class="log-window" onClose={onClose}><LogAndChat s={s} open /></Modal>;
}
