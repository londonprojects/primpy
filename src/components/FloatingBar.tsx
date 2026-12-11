import type { ReactNode } from 'react';

/**
 * Ink action bar pinned to the bottom. On narrow screens (<760px) it sits above the
 * fixed tab bar; it always clears the device safe area (see `.fbar` in index.css).
 */
export default function FloatingBar({
  title,
  sub,
  cta,
  onCta,
  disabled,
  maxWidth = 780,
  className,
}: {
  title: ReactNode;
  sub: ReactNode;
  cta: ReactNode;
  onCta: () => void;
  disabled?: boolean;
  maxWidth?: number;
  /** Extra class on the outer bar, e.g. `fbar-narrow-only` to hide it where a sidebar takes over. */
  className?: string;
}) {
  return (
    <div className={className ? `fbar ${className}` : 'fbar'} role="region" aria-label="Booking summary">
      <div className="fbar-inner" style={{ maxWidth }}>
        <div className="fbar-text">
          <div className="fbar-title">{title}</div>
          <div className="fbar-sub">{sub}</div>
        </div>
        <button className="fbar-cta" disabled={disabled} onClick={onCta}>
          {cta}
        </button>
      </div>
    </div>
  );
}

/** Leaves room at the end of a page so content clears the floating bar. */
export function BarSpacer({ className }: { className?: string } = {}) {
  return <div className={className ? `bar-spacer ${className}` : 'bar-spacer'} aria-hidden="true" />;
}
