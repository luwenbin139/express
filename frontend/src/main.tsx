import React, { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useLocation } from 'react-router-dom';
import App from './App';
import './styles.css';

const EnglishStudio = lazy(() => import('./EnglishStudio'));
const ImageEditor = lazy(() => import('./ImageEditor'));
const MiniMaxVideo = lazy(() => import('./MiniMaxVideo'));

function Page() {
  const path = useLocation().pathname.replace(/\/+$/, '');
  if (path === '/video') return <Suspense fallback={<p>正在加载 MiniMax 视频工作台…</p>}><MiniMaxVideo /></Suspense>;
  if (path === '/editor') return <Suspense fallback={<p>正在加载图片编辑器…</p>}><ImageEditor /></Suspense>;
  return path === '/english' ? <Suspense fallback={<p>正在加载英语工作台…</p>}><EnglishStudio /></Suspense> : <App />;
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Page />
    </BrowserRouter>
  </React.StrictMode>,
);
