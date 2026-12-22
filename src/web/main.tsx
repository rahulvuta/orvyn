import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import '@fontsource-variable/host-grotesk/wght.css';
import './style.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(<App />);
