import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function Icon({
  name,
  className,
  iconId,
}: {
  name: string;
  className?: string;
  iconId?: string;
}) {
  return (
    <svg className={className} aria-hidden="true">
      <use id={iconId} href={`#i-${name}`} />
    </svg>
  );
}

interface DialogProps {
  id: string;
  titleId: string;
  isOpen: boolean;
  onClose(): void;
  children: ReactNode;
  initialFocus?: string;
}

export function Dialog({ id, titleId, isOpen, onClose, children, initialFocus }: DialogProps) {
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement;
    const firstControl = overlay.current?.querySelector<HTMLElement>(initialFocus || 'button');
    firstControl?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        const menu = previousFocus.closest<HTMLDetailsElement>('#view-menu');
        if (menu && !menu.open) menu.querySelector<HTMLElement>('summary')?.focus();
        else previousFocus.focus();
      }
    };
  }, [isOpen, initialFocus]);

  return (
    <div
      id={id}
      ref={overlay}
      className="connection-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      hidden={!isOpen}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        if (event.key !== 'Tab') return;
        const controls = [
          ...(overlay.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary',
          ) || []),
        ].filter((control) => !control.closest('[hidden]'));
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      {children}
    </div>
  );
}
