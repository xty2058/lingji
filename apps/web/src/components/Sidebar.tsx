import { Link, NavLink } from 'react-router-dom';
import { brand } from '../config/brand';
import { navItems } from '../config/nav';
import { useInvite } from '../lib/invite';
import styles from './Sidebar.module.css';

export function Sidebar() {
  const { authorized, requireInvite } = useInvite();
  return (
    <aside className={styles.sidebar} aria-label="主导航">
      <Link className={styles.logo} to="/" aria-label="返回首页">
        <img src={brand.logo} alt="" width={44} height={44} />
      </Link>
      <nav className={styles.navigation} aria-label="功能菜单">
        {navItems.map((item) => (
          <NavLink
            key={item.path}
            to={item.path}
            end={item.path === '/'}
            className={({ isActive }) => `${styles.item} ${isActive ? styles.selected : ''}`}
          >
            <span className={styles.icon}>
              <img className={styles.imageDefault} src={item.icon} alt="" />
              <img className={styles.imageSelected} src={item.activeIcon} alt="" />
            </span>
            <span className={styles.label}>{item.label}</span>
          </NavLink>
        ))}
      </nav>
      {/* 没有账号体系，这里是邀请码入口，验证后隐藏 */}
      {authorized === false && <button className={styles.login} type="button" onClick={() => void requireInvite()}>邀请码</button>}
    </aside>
  );
}
