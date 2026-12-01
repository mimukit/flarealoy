// Sets the stored theme on <html> before the first paint. With no stored choice the page follows
// the device setting through the prefers-color-scheme rules in style.css. A classic script in
// <head>, because the CSP forbids inline script.
(function () {
  try {
    var theme = window.localStorage.getItem('flarealoy-theme');
    if (theme === 'dark' || theme === 'light') document.documentElement.setAttribute('data-theme', theme);
  } catch (error) {
    // No localStorage (a private window may refuse it): follow the device setting.
  }
})();
