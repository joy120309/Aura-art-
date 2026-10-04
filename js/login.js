(() => {
  const t = window.AuraI18n.t;

  const authForm = document.getElementById('authForm');
  const emailInput = document.getElementById('emailInput');
  const passwordInput = document.getElementById('passwordInput');
  const confirmInput = document.getElementById('confirmInput');
  const confirmGroup = document.getElementById('confirmGroup');
  const submitBtn = document.getElementById('submitBtn');
  const authError = document.getElementById('authError');
  const tabs = document.querySelectorAll('.auth-tab');
  const googleBtn = document.getElementById('googleBtn');

  let mode = 'login';

  const ERROR_KEYS = {
    'auth/invalid-email': 'err_invalid_email',
    'auth/user-not-found': 'err_user_not_found',
    'auth/wrong-password': 'err_wrong_password',
    'auth/invalid-credential': 'err_invalid_credential',
    'auth/email-already-in-use': 'err_email_already_in_use',
    'auth/weak-password': 'err_weak_password',
    'auth/popup-closed-by-user': 'err_popup_closed_by_user',
    'auth/popup-blocked': 'err_popup_blocked',
    'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'err_config_invalid'
  };

  function showError(err) {
    const key = ERROR_KEYS[err.code];
    authError.textContent = key ? t(key) : (err.message || t('err_unknown'));
  }

  function updateSubmitLabel() {
    submitBtn.textContent = mode === 'login' ? t('loginSubmit') : t('signupSubmit');
  }

  tabs.forEach(tabEl => {
    tabEl.addEventListener('click', () => {
      mode = tabEl.dataset.mode;
      tabs.forEach(el => el.classList.toggle('active', el === tabEl));
      confirmGroup.classList.toggle('hidden', mode === 'login');
      confirmInput.required = mode === 'signup';
      updateSubmitLabel();
      authError.textContent = '';
    });
  });

  document.addEventListener('aura-lang-changed', updateSubmitLabel);

  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    authError.textContent = '';
    const email = emailInput.value.trim();
    const password = passwordInput.value;

    if (mode === 'signup' && password !== confirmInput.value) {
      authError.textContent = t('passwordMismatch');
      return;
    }

    submitBtn.disabled = true;
    try {
      if (mode === 'login') {
        await firebase.auth().signInWithEmailAndPassword(email, password);
      } else {
        await firebase.auth().createUserWithEmailAndPassword(email, password);
      }
      window.location.href = 'index.html';
    } catch (err) {
      showError(err);
    } finally {
      submitBtn.disabled = false;
    }
  });

  googleBtn.addEventListener('click', async () => {
    authError.textContent = '';
    googleBtn.disabled = true;
    googleBtn.classList.add('loading');
    const provider = new firebase.auth.GoogleAuthProvider();
    try {
      await firebase.auth().signInWithPopup(provider);
      window.location.href = 'index.html';
    } catch (err) {
      if (err.code === 'auth/popup-blocked' || err.code === 'auth/cancelled-popup-request') {
        showError(err);
        firebase.auth().signInWithRedirect(provider);
        return;
      }
      showError(err);
      googleBtn.disabled = false;
      googleBtn.classList.remove('loading');
    }
  });

  // signInWithRedirect finishes here after the browser navigates back.
  firebase.auth().getRedirectResult().catch(showError);

  firebase.auth().onAuthStateChanged(user => {
    if (user) window.location.href = 'index.html';
  });
})();
