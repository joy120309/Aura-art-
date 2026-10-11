(() => {
  const userMenu = document.getElementById('userMenu');
  const userBtn = document.getElementById('userBtn');
  const avatarEl = document.getElementById('userAvatar');

  // Render immediately instead of hiding the page until Firebase Auth
  // resolves — that wait (even when cached/fast) made every Draw<->Gallery
  // navigation feel slow. We only redirect if it turns out there's no user,
  // which almost never happens during normal same-session navigation.
  firebase.auth().onAuthStateChanged(user => {
    if (!user) {
      window.location.href = 'login.html';
      return;
    }
    const label = user.email || user.displayName || '';
    const emailEl = document.getElementById('userEmail');
    if (emailEl) emailEl.textContent = label;
    if (userBtn) userBtn.setAttribute('aria-label', label);

    if (avatarEl) {
      avatarEl.textContent = (user.displayName || user.email || '?').trim().charAt(0).toUpperCase();
      // Only swap in the profile photo once it has actually loaded, so a
      // broken/blocked image never leaves an empty circle.
      if (user.photoURL && /^https:\/\//.test(user.photoURL)) {
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.onload = () => {
          avatarEl.style.backgroundImage = 'url(' + JSON.stringify(user.photoURL) + ')';
          avatarEl.textContent = '';
        };
        img.src = user.photoURL;
      }
    }
  });

  function setMenuOpen(open) {
    if (!userMenu) return;
    userMenu.classList.toggle('open', open);
    userBtn?.setAttribute('aria-expanded', String(open));
  }

  userBtn?.addEventListener('click', () => {
    setMenuOpen(!userMenu.classList.contains('open'));
  });
  document.addEventListener('click', (e) => {
    if (userMenu && !userMenu.contains(e.target)) setMenuOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setMenuOpen(false);
  });

  document.getElementById('logoutBtn')?.addEventListener('click', () => {
    firebase.auth().signOut().then(() => {
      window.location.href = 'login.html';
    });
  });
})();
