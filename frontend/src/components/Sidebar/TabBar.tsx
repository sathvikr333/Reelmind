import { NAV_ITEMS } from './navItems';
import { NavLinks } from './NavLinks';

const TABS = NAV_ITEMS.filter((item) => item.tab);

/* Phones: the main pages, within reach of a thumb. Everything else is in the
   menu that opens from the header. */
export function TabBar({ inert }: { inert: boolean }) {
  return (
    <nav className="tabbar" aria-label="Main" inert={inert}>
      <NavLinks items={TABS} highlightId="tabbar-active" />
    </nav>
  );
}
