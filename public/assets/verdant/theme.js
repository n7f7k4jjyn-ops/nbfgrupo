(() => {
  const key = 'verdant-theme';
  const root = document.documentElement;
  const preference = matchMedia('(prefers-color-scheme: light)');
  const savedTheme = localStorage.getItem(key);
  const initialTheme = savedTheme === 'light' || savedTheme === 'dark'
    ? savedTheme
    : preference.matches ? 'light' : 'dark';

  const apply = theme => {
    root.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'light' ? '#f8f7fb' : '#06060f';
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      button.setAttribute('aria-pressed', String(theme === 'light'));
      button.setAttribute('aria-label', `Ativar modo ${theme === 'light' ? 'escuro' : 'claro'}`);
    });
  };

  const createToggle = () => {
    const header = document.querySelector('.top__in, #navigation .nav__in');
    if (!header || header.querySelector('[data-theme-toggle]')) return;

    const isTop = header.classList.contains('top__in');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = isTop ? 'top__theme' : 'nav__theme';
    button.dataset.themeToggle = '';
    button.title = 'Alternar tema';
    button.innerHTML = '<svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg><svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.2 15.4A8.5 8.5 0 0 1 8.6 3.8 8.5 8.5 0 1 0 20.2 15.4Z"/></svg>';
    const menuButton = header.querySelector('.top__burger, .nav__menu');
    header.insertBefore(button, menuButton);
  };

  const initialize = () => {
    createToggle();
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      button.addEventListener('click', () => {
        const theme = root.dataset.theme === 'light' ? 'dark' : 'light';
        localStorage.setItem(key, theme);
        apply(theme);
      });
    });
    apply(root.dataset.theme);
  };

  apply(initialTheme);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
  preference.addEventListener?.('change', event => {
    if (!localStorage.getItem(key)) apply(event.matches ? 'light' : 'dark');
  });
  window.addEventListener('storage', event => {
    if (event.key === key && (event.newValue === 'light' || event.newValue === 'dark')) {
      apply(event.newValue);
    }
  });
})();
