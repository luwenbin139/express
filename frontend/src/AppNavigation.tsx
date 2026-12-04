import { NavLink, useLocation } from 'react-router-dom';

const pages = [
  ['/generator', '图片生成'],
  ['/tools', '图片工具'],
  ['/editor', '图片编辑'],
  ['/english', '英语工作台'],
  ['/video', 'MiniMax 视频'],
] as const;

export default function AppNavigation() {
  const path = useLocation().pathname.replace(/\/+$/, '') || '/';
  return <nav className="app-nav" aria-label="主导航">
    {pages.map(([to, label]) => {
      const active = path === to || (to === '/generator' && path === '/');
      return <NavLink key={to} to={to} end className={`app-nav-link${active ? ' is-active' : ''}`} aria-current={active ? 'page' : undefined}>{label}</NavLink>;
    })}
  </nav>;
}
