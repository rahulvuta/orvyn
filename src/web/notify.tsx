import { useState } from 'react';
import type { News } from './news.ts';

export const permission = () => ('Notification' in window ? Notification.permission : 'missing');

export function notify(n: News, onOpen: () => void) {
  if (permission() !== 'granted') return;
  // The tag makes a second open tab replace this one instead of showing it twice.
  const shown = new Notification(n.title, { body: n.body.slice(0, 300), tag: `orvyn-${n.id}` });
  shown.onclick = () => { window.focus(); onOpen(); shown.close(); };
}

/** Asks only when clicked. Afterwards the browser owns the choice. */
export function Alerts({ onChange }: { onChange?(): void }) {
  const [now, setNow] = useState(permission);
  return (
    <div className="stack">
      <h3>Browser notifications</h3>
      {now === 'default' && <><p>Hear about approvals, blocked changes and landings while you are in another window.</p><div className="row"><button onClick={async () => { await Notification.requestPermission(); setNow(permission()); onChange?.(); }}>Turn on</button></div></>}
      {now === 'granted' && <p className="muted" role="status">On while Orvyn is open in a tab. Turn them off in your browser's settings for this site.</p>}
      {now === 'denied' && <p className="muted" role="status">Your browser blocks them. Allow notifications in its settings for this site, then reload.</p>}
      {now === 'missing' && <p className="muted">This browser has no notifications.</p>}
    </div>
  );
}
