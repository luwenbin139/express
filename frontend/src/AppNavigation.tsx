import { Link } from 'react-router-dom';
import workspaces from '../../workspaces.json';

export default function AppNavigation({ currentPath }: { currentPath: string }) {
  return (
    <header className="app-topbar">
      <Link className="app-brand" to="/generator" aria-label="AI Image Studio，前往图片生成">
        <span className="app-brand-mark" aria-hidden="true" />
        <strong>AI Image Studio</strong>
      </Link>
      <nav className="app-nav" aria-label="主导航">
        {Object.entries(workspaces).map(([to, label]) => (
          <Link key={to} to={to} className="app-nav-link" aria-current={currentPath === to ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
