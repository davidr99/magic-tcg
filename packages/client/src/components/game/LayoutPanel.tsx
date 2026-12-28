// The settings of the wide board: which zone each kind of card goes to, and the order inside a zone.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { DEFAULT_LAYOUT, ZONES, ZONE_NAMES, type BoardLayout, type Zone } from '../../layout';
import { RULE_NAMES, SORT_NAMES, findMatch, knownSubtypes, moved, ruleName, type LayoutSettings } from '../../layout-settings';
import { changeLayout } from '../../store';

/** A list whose lines can be dragged, or moved with their arrow buttons. */
function OrderList({ label, lines, onMove }: { label: string; lines: { key: string; name: string; faint?: boolean; extra?: ComponentChildren }[]; onMove: (from: number, to: number) => void }) {
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  /** The button that was pressed: it keeps the focus when its line moves. */
  const pressed = useRef<{ key: string; way: string } | null>(null);
  const [said, setSaid] = useState('');
  useLayoutEffect(() => {
    if (!pressed.current) return;
    const { key, way } = pressed.current;
    pressed.current = null;
    list.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(key)}"] [data-way="${way}"]`)?.focus();
  });
  useEffect(() => {
    if (!drag) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setDrag(null); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [!drag]);
  const shown = drag ? moved(lines, drag.from, drag.to) : lines;
  const step = (i: number, way: 'up' | 'down') => {
    const to = i + (way === 'up' ? -1 : 1);
    if (to < 0 || to >= lines.length) return;
    pressed.current = { key: lines[i]!.key, way };
    setSaid(`${lines[i]!.name}: ${to + 1} of ${lines.length}`);
    onMove(i, to);
  };
  return (
    <>
      <ol class={`order-list ${drag ? 'dragging' : ''}`} aria-label={label} ref={list}
        onPointerDown={(e) => {
          const at = e.target as Element;
          const line = at.closest('li');
          // A finger scrolls the window, except on the handle.
          if (!line || e.button !== 0 || at.closest('button, select') || (e.pointerType !== 'mouse' && !at.closest('.grip'))) return;
          const from = lines.findIndex((x) => x.key === line.dataset.line);
          list.current!.setPointerCapture(e.pointerId);
          setDrag({ from, to: from });
        }}
        onPointerMove={(e) => {
          if (!drag) return;
          const panel = list.current!.closest('.layout-panel')!;
          const { top, bottom } = panel.getBoundingClientRect();
          if (e.clientY < top + 30) panel.scrollTop -= 12;
          else if (e.clientY > bottom - 30) panel.scrollTop += 12;
          const others = [...list.current!.children].filter((x) => !x.classList.contains('held'));
          const to = others.filter((x) => { const r = x.getBoundingClientRect(); return r.top + r.height / 2 < e.clientY; }).length;
          if (to !== drag.to) setDrag({ ...drag, to });
        }}
        onPointerUp={() => {
          if (!drag) return;
          setDrag(null);
          if (drag.to !== drag.from) onMove(drag.from, drag.to);
        }}
        onLostPointerCapture={() => setDrag(null)}>
        {shown.map((x, i) => (
          <li key={x.key} data-line={x.key} class={`${drag?.to === i ? 'held' : ''} ${x.faint ? 'faint' : ''}`}>
            <span class="grip" aria-hidden="true">⠿</span>
            <span class="line-name">{x.name}</span>
            {x.extra}
            <button type="button" data-way="up" aria-disabled={i === 0} aria-label={`Move ${x.name} up`} onClick={() => step(i, 'up')}>▲</button>
            <button type="button" data-way="down" aria-disabled={i === lines.length - 1} aria-label={`Move ${x.name} down`} onClick={() => step(i, 'down')}>▼</button>
          </li>
        ))}
      </ol>
      <span class="unseen" role="status">{said}</span>
    </>
  );
}

function ZonePick({ label, value, onPick }: { label: string; value: Zone; onPick: (z: Zone) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onPick(e.currentTarget.value as Zone)}>
      {ZONES.map((z) => <option key={z} value={z}>{ZONE_NAMES[z]}</option>)}
    </select>
  );
}

/** Adds a line for a subtype. */
function NewRule({ layout, onAdd }: { layout: BoardLayout; onAdd: (match: string, zone: Zone) => void }) {
  const [text, setText] = useState('');
  const [zone, setZone] = useState<Zone>('left');
  const [problem, setProblem] = useState('');
  const add = (e: Event) => {
    e.preventDefault();
    if (!text.trim()) return;
    const match = findMatch(text);
    if (!match) setProblem(`No card has the subtype “${text.trim()}”.`);
    else if (layout.rules.some((r) => r.match === match)) setProblem(`${ruleName(match)} already has a line.`);
    else {
      onAdd(match, zone);
      setText('');
      setProblem('');
    }
  };
  return (
    <form class="new-rule" onSubmit={add}>
      <label for="new-subtype">Add a line for a subtype</label>
      <input id="new-subtype" type="text" list="subtypes" maxLength={40} value={text} placeholder="Goblin" onInput={(e) => { setText(e.currentTarget.value); setProblem(''); }} />
      <datalist id="subtypes"><option value="Mana rock">Artifacts that make mana</option>{knownSubtypes().map((x) => <option key={x} value={x} />)}</datalist>
      <ZonePick label="Zone for the new line" value={zone} onPick={setZone} />
      <button type="submit">Add</button>
      {problem && <p class="bad" role="alert">{problem}</p>}
    </form>
  );
}

export function LayoutPanel({ settings, opponent, onClose }: { settings: LayoutSettings; opponent: string; onClose: () => void }) {
  const [side, setSide] = useState<'mine' | 'theirs'>('mine');
  const [unsaved, setUnsaved] = useState(false);
  const [sure, setSure] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => before?.focus?.();
  }, []);
  useEffect(() => setSure(false), [side, settings]);
  const save = (next: (now: LayoutSettings) => LayoutSettings) => setUnsaved(!changeLayout(next));
  const layout = settings[side] ?? settings.mine;
  // Always starts from the latest settings: two quick changes may come before the panel is drawn again.
  const change = (more: (now: BoardLayout) => Partial<BoardLayout>) => save((now) => { const board = now[side] ?? now.mine; return { ...now, [side]: { ...board, ...more(board) } }; });
  const decided = layout.sorts.indexOf('played');
  return (
    <aside class="layout-panel" aria-label="Layout settings" onKeyDown={(e) => { if (e.key === 'Escape' && !(e.target as Element).matches('select, input')) { e.stopPropagation(); onClose(); } }}>
      <div class="layout-head"><h2>Layout settings</h2><button type="button" class="icon-btn" ref={close} onClick={onClose} aria-label="Close layout settings">✕</button></div>
      <div class="side-tabs" role="group" aria-label="Whose side">
        <button type="button" aria-pressed={side === 'mine'} class={side === 'mine' ? 'on' : ''} onClick={() => setSide('mine')}>Your side</button>
        <button type="button" aria-pressed={side === 'theirs'} class={side === 'theirs' ? 'on' : ''} onClick={() => setSide('theirs')}>{opponent}'s side</button>
      </div>
      {side === 'theirs' && <label class="same-side"><input type="checkbox" checked={!settings.theirs} onChange={(e) => { const same = e.currentTarget.checked; save((now) => ({ ...now, theirs: same ? null : now.mine })); }} /> Same as your side</label>}
      {unsaved && <p class="warn-text">Your browser did not save this, so it only lasts until you reload the page.</p>}
      {layout === settings[side] && (
        <>
          <h3>Where cards go</h3>
          <p class="muted">The first line that matches a card decides. Drag to reorder.</p>
          <OrderList label="Where cards go" onMove={(from, to) => change((now) => ({ rules: moved(now.rules, from, to) }))}
            lines={layout.rules.map((r) => ({
              key: r.match, name: ruleName(r.match), extra: (
                <>
                  <ZonePick label={`Zone for ${ruleName(r.match)}`} value={r.zone} onPick={(zone) => change((now) => ({ rules: now.rules.map((x) => (x.match === r.match ? { ...x, zone } : x)) }))} />
                  {!Object.hasOwn(RULE_NAMES, r.match) && <button type="button" aria-label={`Remove ${ruleName(r.match)}`} onClick={() => change((now) => ({ rules: now.rules.filter((x) => x.match !== r.match) }))}>✕</button>}
                </>
              ),
            }))} />
          <NewRule layout={layout} onAdd={(match, zone) => change((now) => ({ rules: [{ match, zone }, ...now.rules] }))} />
          <label class="extras-line"><span>Emblems, poison, dungeons</span><ZonePick label="Zone for emblems, poison and dungeons" value={layout.extras} onPick={(extras) => change(() => ({ extras }))} /></label>
          <h3>Order inside a zone</h3>
          <p class="muted">From left to right, sorted by the top line first.</p>
          <OrderList label="Order inside a zone" onMove={(from, to) => change((now) => ({ sorts: moved(now.sorts, from, to) }))}
            lines={layout.sorts.map((x, i) => ({ key: x, name: SORT_NAMES[x], faint: i > decided }))} />
          {decided < layout.sorts.length - 1 && <p class="muted">Lines below “{SORT_NAMES.played}” change nothing, because it never leaves a tie.</p>}
          <button type="button" class={`to-defaults ${sure ? 'danger' : ''}`} onClick={() => { if (sure) change(() => DEFAULT_LAYOUT); else setSure(true); }}>{sure ? 'Sure? This removes your own lines' : 'Back to defaults'}</button>
        </>
      )}
    </aside>
  );
}
