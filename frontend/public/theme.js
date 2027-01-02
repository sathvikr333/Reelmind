/*
  Runs before anything is drawn, so a light-theme page never flashes dark (or
  the other way round). A file of its own because the site's security policy
  allows no inline scripts. src/utils/theme.ts does the same while the page is
  open, and its test checks that the two agree.
*/
(function () {
  var theme = null;
  try {
    theme = localStorage.getItem('reelmind.theme');
  } catch {
    /* storage is blocked: dark, the default */
  }
  if (theme === 'system') theme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  if (theme !== 'light') theme = 'dark';
  var root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme; // the empty page before the stylesheet arrives
  document.querySelector('meta[name="theme-color"]').content = theme === 'light' ? '#f6efe2' : '#050505';
})();
