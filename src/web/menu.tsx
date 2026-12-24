import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

/** One entry: an icon, its name, what it does, the key that does the same if there is one, and whether it is the page you are on. null draws a line. */
export type Item = [icon: ReactNode, name: string, run: () => void, key?: string, current?: boolean] | null;

/** The right-click menu, also used for the More pages. A popover, so the browser closes it on Escape and on a click elsewhere. */
export function Menu({ x, y, label, items, close }: { x: number; y: number; label: string; items: Item[]; close(): void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = box.current!;
    const before = document.activeElement as HTMLElement | null;
    menu.showPopover();
    // Near the right or bottom edge it opens to the other side of the pointer.
    const left = x + menu.offsetWidth + 8 > innerWidth,
      up = y + menu.offsetHeight + 8 > innerHeight;
    menu.style.left = Math.max(8, left ? x - menu.offsetWidth : x) + 'px';
    menu.style.top = Math.max(8, up ? y - menu.offsetHeight : y) + 'px';
    menu.style.transformOrigin = `${left ? 'right' : 'left'} ${up ? 'bottom' : 'top'}`;
    menu.querySelector('button')!.focus({ preventScroll: true });
    return () => {
      if (menu.contains(document.activeElement)) before?.focus({ preventScroll: true });
    };
  }, []);
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Tab') return close();
    const all = [...box.current!.querySelectorAll('button')];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all.at(to % all.length)!.focus();
  };
  return (
    <div
      className="menu"
      popover="auto"
      role="menu"
      aria-label={label}
      ref={box}
      onKeyDown={keys}
      onToggle={(e) => e.newState === 'closed' && close()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) => {
        if (!item) return <hr key={i} />;
        const [icon, name, run, key, current] = item;
        return (
          <button
            className="quiet"
            role="menuitem"
            aria-current={current ? 'page' : undefined}
            key={name}
            onPointerMove={(e) => e.currentTarget.focus({ preventScroll: true })}
            onClick={() => {
              close();
              run();
            }}
          >
            {icon}
            <span className="grow">{name}</span>
            {key && <kbd>{key}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
