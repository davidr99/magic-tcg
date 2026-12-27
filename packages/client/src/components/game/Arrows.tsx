// Draws the arrows over the wide board, from where things are on the screen right now.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { arrowShape, bundle, type Arrow, type ArrowKind, type Box, type Shape } from '../../arrows';

interface Drawn extends Shape { key: string; look: string; split?: number }

/** The element that stands for one end of an arrow. */
function findEnd(board: Element, id: string): Element | null {
  const x = CSS.escape(id);
  return board.querySelector(`[data-end="${x}"], [data-perm="${x}"], [data-card="${x}"] .card`)
    // A card in exile, under the permanent that holds it.
    ?? board.querySelector(`[data-held~="${x}"] .card`)
    // A card inside a pile is shown by the one in front.
    ?? board.querySelector(`.place[data-ids~="${x}"] .front .perm`)
    // The stack shows only its first few cards.
    ?? (id.startsWith('stack:') ? board.querySelector('.stack-cards') : null);
}

const lookOf = (a: Arrow) => `${a.kind}${a.draft ? ' draft' : ''}${a.faint ? ' faint' : ''}`;

/** `loose`: an arrow that follows the mouse, from something that still needs its target. */
export function Arrows({ arrows, loose }: { arrows: Arrow[]; loose?: { from: string; kind: ArrowKind } }) {
  const ref = useRef<SVGSVGElement>(null);
  const [drawn, setDrawn] = useState<Drawn[]>([]);
  const now = useRef({ arrows, loose });
  now.current = { arrows, loose };
  const mouse = useRef<{ x: number; y: number; over: Element | null } | null>(null);

  const draw = useRef(() => {
    const board = ref.current?.parentElement;
    if (!board) return;
    const origin = board.getBoundingClientRect();
    // A life corner is a quarter of a circle: its number is in the middle of what can be seen.
    const boxOf = (el: Element): Box => { const r = (el.querySelector('.corner-text') ?? el).getBoundingClientRect(); return { left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height }; };
    const next: Drawn[] = [];
    const ends = now.current.arrows.flatMap((arrow) => {
      const from = findEnd(board, arrow.from);
      const to = findEnd(board, arrow.to);
      // Cards on the stack lie on top of each other: no room for an arrow, and the text next to them names the target.
      const stacked = from?.closest('.stack-cards') && to?.closest('.stack-cards');
      return from && to && from !== to && !stacked ? [{ arrow, from, to }] : [];
    });
    for (const x of bundle(ends)) {
      const shape = arrowShape(boxOf(x.from), boxOf(x.to));
      if (shape) next.push({ ...shape, key: `${x.arrow.kind} ${x.arrow.from} ${x.arrow.to}`, look: lookOf(x.arrow), ...(x.split ? { split: x.split } : {}) });
    }
    const free = now.current.loose;
    const from = free && mouse.current && findEnd(board, free.from);
    const over = mouse.current?.over;
    if (free && from && !from.contains(over ?? null) && over?.closest('.wide-board') && !over.closest('.action-pop')) {
      const snap = over.closest('.perm.targetable, .corner.targetable');
      const shape = arrowShape(boxOf(from), snap ? boxOf(snap) : { left: mouse.current!.x - origin.left, top: mouse.current!.y - origin.top, width: 0, height: 0 });
      if (shape) next.push({ ...shape, key: 'loose', look: `${free.kind} draft loose` });
    }
    setDrawn((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
  }).current;

  /** Follows the cards while they glide to a new place. */
  const frame = useRef(0);
  const follow = useRef(() => {
    cancelAnimationFrame(frame.current);
    draw();
    if (!now.current.arrows.length && !now.current.loose) return;
    const end = performance.now() + 450;
    const step = () => { draw(); if (performance.now() < end) frame.current = requestAnimationFrame(step); };
    frame.current = requestAnimationFrame(step);
  }).current;

  useLayoutEffect(follow, [arrows, loose?.from]);
  useEffect(() => {
    const board = ref.current?.parentElement;
    if (!board) return;
    const watch = new ResizeObserver(follow);
    watch.observe(board);
    const move = (e: PointerEvent) => {
      mouse.current = e.pointerType === 'mouse' ? { x: e.clientX, y: e.clientY, over: e.target as Element } : null;
      if (now.current.loose) draw();
    };
    window.addEventListener('pointermove', move);
    return () => { watch.disconnect(); window.removeEventListener('pointermove', move); cancelAnimationFrame(frame.current); };
  }, []);

  return (
    <svg class={`arrows ${drawn.length > 10 ? 'many' : ''}`} ref={ref} aria-hidden="true">
      {drawn.map((x) => (
        <g key={x.key} class={`arrow ${x.look}`}>
          <path class="outline" d={`${x.line}${x.head}`} />
          <path class="shaft" d={x.line} />
          <path class="head" d={x.head} />
          {x.split && <><circle cx={x.spot.x} cy={x.spot.y} r="11" /><text x={x.spot.x} y={x.spot.y}>{x.split}</text></>}
        </g>
      ))}
    </svg>
  );
}

const VERBS: Record<ArrowKind, string> = { attack: 'attacks', block: 'blocks', target: 'targets' };

/** The same in words, for screen readers. */
export function ArrowList({ arrows, name }: { arrows: Arrow[]; name: (id: string) => string }) {
  const lines = new Map<string, number>();
  for (const a of arrows) {
    const line = `${name(a.from)} ${VERBS[a.kind]} ${name(a.to)}${a.draft ? ', not confirmed' : ''}`;
    lines.set(line, (lines.get(line) ?? 0) + 1);
  }
  return <ul class="unseen" aria-label="Attacks, blocks and targets">{[...lines].map(([line, n]) => <li key={line}>{n > 1 ? `${n} times: ` : ''}{line}</li>)}</ul>;
}
