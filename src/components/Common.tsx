import { useEffect, useRef, type ReactNode } from 'react';
import { t } from '../lib/i18n';
import { Icon } from './Icon';

export function Spinner({ size = 36 }: { size?: number }) {
  return <div className="spinner" style={{ width: size, height: size }} role="progressbar" aria-label={t('loading')} />;
}

export function CenterSpinner() {
  return (
    <div className="center-fill">
      <Spinner />
    </div>
  );
}

export function ErrorState({ onRetry, message }: { onRetry?: () => void; message?: string }) {
  return (
    <div className="center-fill error-state">
      <Icon name="info" size={36} />
      <p>{message || t('loadFailed')}</p>
      {onRetry && (
        <button className="btn btn-secondary" onClick={onRetry}>
          {t('retry')}
        </button>
      )}
    </div>
  );
}

export function Empty({ text }: { text?: string }) {
  return (
    <div className="center-fill empty-state">
      <Icon name="film" size={40} />
      <p>{text || t('noItems')}</p>
    </div>
  );
}

/** 底部弹出（手机）/ 居中弹窗（大屏）的选择面板 */
export function Sheet({
  open,
  title,
  onClose,
  children,
  className,
}: {
  open: boolean;
  title?: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    ref.current?.focus();
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className={`sheet ${className || ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={ref}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-handle" />
        {title && (
          <div className="sheet-head">
            <h3>{title}</h3>
            <button className="icon-btn" onClick={onClose} aria-label={t('close')}>
              <Icon name="close" size={20} />
            </button>
          </div>
        )}
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

export function OptionList<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; desc?: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="option-list" role="listbox">
      {options.map((o) => (
        <button
          key={String(o.value)}
          role="option"
          aria-selected={o.value === value}
          className={`option ${o.value === value ? 'selected' : ''}`}
          onClick={() => onChange(o.value)}
        >
          <span className="option-text">
            <span>{o.label}</span>
            {o.desc && <small>{o.desc}</small>}
          </span>
          {o.value === value && <Icon name="check" size={18} />}
        </button>
      ))}
    </div>
  );
}

/** 当元素进入视口时回调（无限滚动） */
export function useInView(cb: () => void, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const cbRef = useRef(cb);
  cbRef.current = cb;
  useEffect(() => {
    if (!enabled || !ref.current) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) cbRef.current();
      },
      { rootMargin: '800px 0px' },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [enabled]);
  return ref;
}
