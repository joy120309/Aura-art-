(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  // Carousel arrows scroll their row by most of a screenful.
  $$('[data-scroll]').forEach(btn => {
    btn.addEventListener('click', () => {
      const row = $(btn.dataset.scroll);
      if (!row) return;
      const dir = Number(btn.dataset.dir) || 1;
      row.scrollBy({ left: dir * Math.max(240, row.clientWidth * 0.7), behavior: 'smooth' });
    });
  });

  // A hairline appears under the nav once the page has scrolled.
  const nav = $('.gnav');
  const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 4);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Gentle fade-up as sections come into view. Without IntersectionObserver
  // (or without JS) everything is simply visible.
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        io.unobserve(entry.target);
      });
    }, { threshold: 0.12 });
    $$('.latest-title, .card, .show-head, .show-stage, .steps-title, .step, .cta-title, .cta-sub, .cta-row')
      .forEach(el => {
        el.classList.add('reveal');
        io.observe(el);
      });
  }

  // "Sign in" becomes "Open Studio" for people who are already signed in.
  try {
    firebase.auth().onAuthStateChanged(user => {
      const key = user ? 'lpOpenStudio' : 'lpSignIn';
      ['navCta', 'footCta'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.dataset.i18n = key;
        el.textContent = window.AuraI18n.t(key);
        el.href = user ? 'draw.html' : 'login.html';
      });
    });
  } catch (err) {
    // Firebase didn't load: the default "Sign in" link still works.
  }
})();
