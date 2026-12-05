import { useCallback, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { formatClock } from '../lib/format';
import { bifImageAt, type BifIndex } from './bif';

interface Props {
  duration: number;
  current: number;
  bufferedEnd: number;
  markers: number[];
  bif: BifIndex | null;
  onSeek: (t: number) => void;
  onScrub: (t: number | null) => void;
  onRequestBif: () => void;
}

export function SeekBar({ duration, current, bufferedEnd, markers, bif, onSeek, onScrub, onRequestBif }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);

  const timeAt = useCallback(
    (clientX: number) => {
      const r = ref.current!.getBoundingClientRect();
      const pct = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      return pct * duration;
    },
    [duration],
  );

  const onDown = (e: RPointerEvent) => {
    if (!duration) return;
    e.preventDefault();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const tt = timeAt(e.clientX);
    setDrag(tt);
    onScrub(tt);
    onRequestBif();
  };
  const onMove = (e: RPointerEvent) => {
    if (!duration) return;
    const tt = timeAt(e.clientX);
    if (drag !== null) {
      setDrag(tt);
      onScrub(tt);
    } else if (e.pointerType === 'mouse') {
      setHover(tt);
      onRequestBif();
    }
  };
  const onUp = (e: RPointerEvent) => {
    if (drag === null) return;
    const tt = timeAt(e.clientX);
    setDrag(null);
    onScrub(null);
    onSeek(tt);
  };

  const shown = drag ?? current;
  const preview = drag ?? hover;
  const pct = duration ? (shown / duration) * 100 : 0;
  const bufPct = duration ? (Math.max(bufferedEnd, shown) / duration) * 100 : 0;
  const previewPct = preview !== null && duration ? (preview / duration) * 100 : 0;
  const thumb = preview !== null && bif ? bifImageAt(bif, preview) : null;

  return (
    <div
      className={`seekbar ${drag !== null ? 'dragging' : ''}`}
      ref={ref}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={() => setHover(null)}
      role="slider"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(shown)}
      aria-valuetext={formatClock(shown)}
      tabIndex={-1}
    >
      <div className="seek-track">
        <div className="seek-buffer" style={{ width: `${Math.min(100, bufPct)}%` }} />
        <div className="seek-fill" style={{ width: `${pct}%` }} />
        {markers.map((m, i) => (
          <span key={i} className="seek-marker" style={{ left: `${(m / duration) * 100}%` }} />
        ))}
      </div>
      <div className="seek-thumb" style={{ left: `${pct}%` }} />
      {preview !== null && (
        <div className="seek-preview" style={{ left: `clamp(${thumb ? 90 : 30}px, ${previewPct}%, calc(100% - ${thumb ? 90 : 30}px))` }}>
          {thumb && <img src={thumb} alt="" />}
          <span>{formatClock(preview)}</span>
        </div>
      )}
    </div>
  );
}
