import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import './style.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(<App />);
