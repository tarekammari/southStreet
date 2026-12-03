// Runs before the page paints, so a dark-mode user never sees a white flash. Light is the default.
(function () {
  var t = 'light';
  try { t = localStorage.getItem('kovo-theme') || 'light'; } catch (e) { /* private mode */ }
  var dark = t === 'dark' || (t === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
