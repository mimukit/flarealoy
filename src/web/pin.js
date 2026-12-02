// The show PIN button of the PIN screen. The button is hidden in the HTML, so a page without
// scripts shows no button that does nothing. A deferred classic script, because the CSP forbids
// inline script.
(function () {
  var input = document.getElementById('pin');
  var toggle = document.querySelector('.pin-toggle');
  if (!input || !toggle) return;
  toggle.hidden = false;
  toggle.addEventListener('click', function () {
    var show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(show));
    toggle.setAttribute('aria-label', show ? 'Hide PIN' : 'Show PIN');
    input.focus();
  });
})();
