import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anek-latin/wdth.css';
import './app.css';
import App from './App.jsx';

// The Mac app has no title bar of its own, so the page leaves room for the window buttons.
document.documentElement.classList.toggle('mac', Boolean(window.webkit?.messageHandlers?.pickFolder));
createRoot(document.getElementById('root')).render(<App />);
