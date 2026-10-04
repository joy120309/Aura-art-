(() => {
  // Render immediately instead of hiding the page until Firebase Auth
  // resolves — that wait (even when cached/fast) made every Draw<->Gallery
  // navigation feel slow. We only redirect if it turns out there's no user,
  // which almost never happens during normal same-session navigation.
  firebase.auth().onAuthStateChanged(user => {
    if (!user) {
      window.location.href = 'login.html';
      return;
    }
    const emailEl = document.getElementById('userEmail');
    if (emailEl) emailEl.textContent = user.email || user.displayName || '';
  });

  document.getElementById('logoutBtn')?.addEventListener('click', () => {
    firebase.auth().signOut().then(() => {
      window.location.href = 'login.html';
    });
  });
})();
