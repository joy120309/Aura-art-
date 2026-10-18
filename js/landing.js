(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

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

  // Runs `start` while the element is on screen and `stop` when it leaves, so
  // looping animations don't burn battery off-screen.
  function whileVisible(el, start, stop) {
    if (!el || !('IntersectionObserver' in window)) return;
    new IntersectionObserver(([entry]) => (entry.isIntersecting ? start() : stop()), { threshold: 0.2 }).observe(el);
  }

  if (!reduceMotion) {
    // The word mark rises one letter at a time.
    const title = $('.store-title');
    if (title && !title.querySelector('.ch')) {
      const word = title.textContent.trim();
      title.setAttribute('aria-label', word);
      title.textContent = '';
      [...word].forEach((letter, i) => {
        const span = document.createElement('span');
        span.className = 'ch';
        span.setAttribute('aria-hidden', 'true');
        span.style.setProperty('--i', i);
        span.textContent = letter;
        title.appendChild(span);
      });
    }

    // The AI Draw card's prompt bar types out a few ideas, and the artwork's
    // colors shift to match.
    const typed = $('.ai-typed');
    const prompts = [
      ['A fox in the snow, watercolor', 0],
      ['A castle above the clouds, anime', 70],
      ['Neon city in the rain, cyberpunk', 190],
      ['A quiet lake at dawn, Monet', 300]
    ];
    if (typed) {
      let p = 0, n = 0, dir = 1, timer = null, running = false;
      const step = () => {
        if (!running) return;
        const [text] = prompts[p];
        n += dir;
        typed.textContent = text.slice(0, n);
        let delay = dir > 0 ? 55 : 24;
        if (dir > 0 && n >= text.length) {
          dir = -1;
          delay = 1700;
        } else if (dir < 0 && n <= 0) {
          dir = 1;
          p = (p + 1) % prompts.length;
          const art = $('.v-ai .ai-art');
          if (art) art.style.setProperty('--hue', prompts[p][1] + 'deg');
          delay = 380;
        }
        timer = setTimeout(step, delay);
      };
      whileVisible($('.v-ai'),
        () => { if (!running) { running = true; step(); } },
        () => { running = false; clearTimeout(timer); });
    }

    // Cards: artwork drifts against the pointer and a sheen follows it.
    if (finePointer) {
      $$('.card').forEach(card => {
        card.addEventListener('pointermove', e => {
          const r = card.getBoundingClientRect();
          const x = (e.clientX - r.left) / r.width;
          const y = (e.clientY - r.top) / r.height;
          card.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
          card.style.setProperty('--my', (y * 100).toFixed(1) + '%');
          card.style.setProperty('--tx', ((x - 0.5) * -14).toFixed(1) + 'px');
          card.style.setProperty('--ty', ((y - 0.5) * -10).toFixed(1) + 'px');
        });
        card.addEventListener('pointerleave', () => {
          card.style.setProperty('--tx', '0px');
          card.style.setProperty('--ty', '0px');
        });
      });
    }

    // The studio mock: tools and layers take turns being selected.
    const mock = $('.mock');
    if (mock) {
      const cycle = (items, ms) => {
        let i = Math.max(0, items.findIndex(el => el.classList.contains('on')));
        let timer = null;
        return {
          start() {
            if (timer) return;
            timer = setInterval(() => {
              items[i].classList.remove('on');
              i = (i + 1) % items.length;
              items[i].classList.add('on');
            }, ms);
          },
          stop() { clearInterval(timer); timer = null; }
        };
      };
      const tools = cycle($$('.mock-rail > span', mock), 1700);
      const layers = cycle($$('.ml', mock), 2300);
      whileVisible(mock, () => { tools.start(); layers.start(); }, () => { tools.stop(); layers.stop(); });
    }

    // Scroll parallax: the glow drifts behind the mock as you pass it.
    const stage = $('.show-stage');
    const glow = $('.aura-glow');
    const mockEl = $('.mock');
    if (stage && glow && mockEl) {
      let queued = false;
      const update = () => {
        queued = false;
        const r = stage.getBoundingClientRect();
        const vh = window.innerHeight;
        if (r.bottom < -200 || r.top > vh + 200) return;
        const p = Math.max(-1, Math.min(1, (r.top + r.height / 2 - vh / 2) / vh));
        glow.style.transform = `translate3d(0, ${(p * 44).toFixed(1)}px, 0)`;
        mockEl.style.transform = `translate3d(0, ${(p * -14).toFixed(1)}px, 0)`;
      };
      window.addEventListener('scroll', () => {
        if (!queued) {
          queued = true;
          requestAnimationFrame(update);
        }
      }, { passive: true });
      update();
    }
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
