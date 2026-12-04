import { useEffect, useRef, useState } from 'react';
import { areaPath, chartPoints, linePath } from './machine-view.js';

/**
 * A curve of the last two minutes of one figure, drawn as SVG paths in the design kit's colours.
 *
 * Contract. `values` and `at` are aligned (`null` is a gap, drawn as a break); `max` is the value at the top. Points are placed by their time against one fixed origin, and the
 * drawing slides left by one interval as each new point arrives (a transition of the group's transform), so only the new point moves and nothing is drawn again; the first drawing and a
 * reader who prefers reduced motion get no transition. `size="small"` is a sparkline: the line alone.
 */
const WINDOW_SECONDS = 120;
const GEOMETRY = { large: { width: 240, height: 64 }, small: { width: 72, height: 20 } } as const;

export function MachineChart({ at, values, max, intervalMs, size = 'large', label }: { at: readonly number[]; values: ReadonlyArray<number | null>; max: number; intervalMs: number; size?: 'large' | 'small'; label?: string }) {
  const { width, height } = GEOMETRY[size], perSecond = width / WINDOW_SECONDS;
  const origin = useRef<number>();
  // The origin is the first time the data names, never this page's own clock, which may differ from the Controller's.
  if (origin.current === undefined && at.length) origin.current = at[0];
  const base = origin.current ?? 0;
  const [moving, setMoving] = useState(false);
  useEffect(() => { const frame = requestAnimationFrame(() => setMoving(true)); return () => cancelAnimationFrame(frame); }, []);
  const shift = width - ((at.at(-1) ?? base) - base) / 1000 * perSecond;
  const runs = chartPoints(at, values, { width, height, perSecond, origin: base }, max, intervalMs);
  return <svg className="lab-machine-chart-svg" data-size={size} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={label} focusable="false">
    {size === 'large' ? <line className="lab-machine-chart-mid" x1="0" x2={width} y1={height / 2} y2={height / 2} /> : null}
    <g className="lab-machine-chart-slide" data-moving={moving || undefined} style={{ transform: `translateX(${Math.round(shift * 100) / 100}px)`, transitionDuration: `${intervalMs}ms` }}>
      {size === 'large' ? <path className="lab-machine-chart-area" d={areaPath(runs, height)} /> : null}
      <path className="lab-machine-chart-line" d={linePath(runs)} />
    </g>
  </svg>;
}
