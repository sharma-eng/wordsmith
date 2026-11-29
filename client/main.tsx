import { createRoot } from 'react-dom/client';
import { App } from './ui/App.tsx';

const container = document.getElementById('app');
if (!container) throw Error('The canvas application mount point is missing.');
createRoot(container).render(<App />);
