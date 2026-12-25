import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import '@fontsource-variable/host-grotesk/wght.css';
import './style.css';
import { App } from './App.tsx';

/** Whether you use this window right now. */
const look = () => document.documentElement.toggleAttribute('data-away', !document.hasFocus());
for (const e of ['focus', 'blur', 'visibilitychange']) addEventListener(e, look);
look();

createRoot(document.getElementById('root')!).render(<App />);
