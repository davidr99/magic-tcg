import { useEffect, useRef, useState } from 'preact/hooks';
import { MAX_CHAT_LENGTH } from '@magic-tcg/protocol';
import { send, type AppState } from '../store';

export function Chat({ s }: { s: AppState }) {
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [s.chat.length]);
  const submit = (e: Event) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    if (send({ type: 'chat', text: t })) setText('');
  };
  return (
    <div class="chat">
      <div class="chat-list" ref={listRef} aria-live="polite">
        {s.chat.length === 0 && <div class="muted small">No messages yet. Say hello!</div>}
        {s.chat.map((l, i) => (
          <div key={i} class={`chat-line ${l.from === 'system' ? 'system' : l.from === s.room?.you ? 'me' : 'them'}`}>
            {l.from !== 'system' && <b>{l.name}: </b>}
            <span>{l.text}</span>
          </div>
        ))}
      </div>
      <form class="chat-form" onSubmit={submit}>
        <input
          type="text" value={text} maxLength={MAX_CHAT_LENGTH} placeholder="Message…" aria-label="Chat message"
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
        />
        <button type="submit" disabled={!text.trim()}>Send</button>
      </form>
    </div>
  );
}
