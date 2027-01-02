/*
  localStorage that never throws. A browser can refuse it (all site data
  blocked, or full), and then even reading throws, which used to replace the
  whole site with the error page. Without it the site works, but forgets.
*/
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* not remembered after this visit */
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      /* then there was nothing to remove */
    }
  },
};
