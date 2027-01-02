import { usePreferences } from '../../context/preferencesContext';
import { Icon } from '../Icon';
import { usePreferenceSaver } from '../Settings/usePreferenceSaver';

/* Swaps light and dark. "Match my device" is in Settings; pressing this while
   that is on picks the other theme for good. */
export function ThemeToggle() {
  const { shownTheme } = usePreferences();
  const { choose } = usePreferenceSaver();
  const other = shownTheme === 'dark' ? 'light' : 'dark';

  return (
    <button type="button" className="sidebar__link" onClick={() => choose('theme', other)}>
      <Icon name={other === 'light' ? 'sun' : 'moon'} className="sidebar__icon" />
      <span className="sidebar__label">{other === 'light' ? 'Light theme' : 'Dark theme'}</span>
    </button>
  );
}
