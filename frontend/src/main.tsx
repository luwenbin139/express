import React, { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useLocation } from 'react-router-dom';
import App from './App';
import AppNavigation from './AppNavigation';
import './styles.css';

const ImageEditor = lazy(() => import('./ImageEditor'));
const MiniMaxVideo = lazy(() => import('./MiniMaxVideo'));

function Page({ path }: { path: string }) {
  if (path === '/video') return <MiniMaxVideo />;
  if (path === '/editor') return <ImageEditor />;
  if (path === '/generator' || path === '/tools') return <App isToolsPage={path === '/tools'} />;
  return <main>页面不存在</main>;
}

function Studio() {
  const path = useLocation().pathname.toLowerCase().replace(/\/+$/, '') || '/generator';
  return (
    <div className="app-shell">
      <AppNavigation currentPath={path} />
      <Suspense fallback={<p role="status">正在加载工作台…</p>}>
        <Page path={path} />
      </Suspense>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Studio />
    </BrowserRouter>
  </React.StrictMode>,
);
