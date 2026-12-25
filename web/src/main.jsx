import { createRoot } from 'react-dom/client';
import '@fontsource/khand/latin-600.css';
import '@fontsource/khand/latin-700.css';
import '@fontsource/hind/latin-400.css';
import '@fontsource/hind/latin-600.css';
import './style.css';
import App from './App.jsx';

createRoot(document.getElementById('root')).render(<App />);
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => {});
