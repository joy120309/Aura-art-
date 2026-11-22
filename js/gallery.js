(() => {
  const t = window.AuraI18n.t;
  const PAGE_SIZE = 12;

  const grid = document.getElementById('galleryGrid');
  const emptyEl = document.getElementById('galleryEmpty');
  const loadingEl = document.getElementById('galleryLoading');
  const loadMoreBtn = document.getElementById('loadMoreBtn');

  const modal = document.getElementById('postDetailModal');
  const closeBtn = document.getElementById('postDetailCloseBtn');
  const detailImage = document.getElementById('postDetailImage');
  const detailAuthor = document.getElementById('postDetailAuthor');
  const detailAiBadge = document.getElementById('postDetailAiBadge');
  const detailLikeBtn = document.getElementById('postDetailLikeBtn');
  const detailLikeCount = document.getElementById('postDetailLikeCount');
  const commentsList = document.getElementById('commentsList');
  const commentForm = document.getElementById('commentForm');
  const commentInput = document.getElementById('commentInput');

  let lastDoc = null;
  let reachedEnd = false;
  let currentPostId = null;
  let likedPostIds = new Set();

  function authorName(email) {
    return email ? email.split('@')[0] : 'Anonymous';
  }

  function formatCount(n) {
    // Never trust this straight through to innerHTML — likeCount/commentCount
    // come from a shared Firestore doc that any signed-in user can write to
    // (rules only restrict which fields change, not their type), so a
    // malicious value could otherwise inject HTML into the like button.
    const num = Number(n);
    return String(Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : 0);
  }

  async function checkLiked(postId) {
    const user = firebase.auth().currentUser;
    if (!user) return false;
    const doc = await firebase.firestore()
      .collection('posts').doc(postId).collection('likes').doc(user.uid).get();
    return doc.exists;
  }

  async function toggleLike(postId, heartEl, countEl) {
    const user = firebase.auth().currentUser;
    if (!user) return;
    const db = firebase.firestore();
    const likeRef = db.collection('posts').doc(postId).collection('likes').doc(user.uid);
    const postRef = db.collection('posts').doc(postId);
    const isLiked = likedPostIds.has(postId);

    heartEl.classList.toggle('liked', !isLiked);
    heartEl.querySelector('.heart').textContent = !isLiked ? 'favorite' : 'favorite_border';
    const current = Number(countEl.textContent) || 0;
    countEl.textContent = formatCount(isLiked ? current - 1 : current + 1);

    try {
      if (isLiked) {
        await likeRef.delete();
        await postRef.update({ likeCount: firebase.firestore.FieldValue.increment(-1) });
        likedPostIds.delete(postId);
      } else {
        await likeRef.set({ createdAt: firebase.firestore.FieldValue.serverTimestamp() });
        await postRef.update({ likeCount: firebase.firestore.FieldValue.increment(1) });
        likedPostIds.add(postId);
      }
    } catch (err) {
      window.showToast(t('statusErrorPrefix') + err.message, 'error');
    }
  }

  function renderPostCard(id, data) {
    const card = document.createElement('div');
    card.className = 'post-card';

    const imageWrap = document.createElement('div');
    imageWrap.className = 'post-card-image-wrap';
    const img = document.createElement('img');
    img.src = data.imageUrl;
    img.loading = 'lazy';
    img.alt = '';
    imageWrap.appendChild(img);
    if (data.usedAI) {
      const badge = document.createElement('span');
      badge.className = 'ai-badge';
      badge.innerHTML = `<span class="material-symbols-outlined icon-fill">auto_awesome</span><span>${t('aiBadge')}</span>`;
      imageWrap.appendChild(badge);
    }

    const footer = document.createElement('div');
    footer.className = 'post-card-footer';
    const author = document.createElement('span');
    author.className = 'post-card-author';
    author.textContent = authorName(data.authorEmail);

    const likeBtn = document.createElement('button');
    likeBtn.className = 'like-btn';
    likeBtn.innerHTML = `<span class="material-symbols-outlined heart">favorite_border</span> <span class="like-count">${formatCount(data.likeCount)}</span>`;

    checkLiked(id).then(liked => {
      if (liked) {
        likedPostIds.add(id);
        likeBtn.classList.add('liked');
        likeBtn.querySelector('.heart').textContent = 'favorite';
      }
    });

    likeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleLike(id, likeBtn, likeBtn.querySelector('.like-count'));
    });

    footer.appendChild(author);
    footer.appendChild(likeBtn);
    card.appendChild(imageWrap);
    card.appendChild(footer);

    imageWrap.addEventListener('click', () => openDetail(id, data));

    grid.appendChild(card);
  }

  async function loadPosts() {
    if (reachedEnd) return;
    loadMoreBtn.disabled = true;
    let query = firebase.firestore().collection('posts').orderBy('createdAt', 'desc').limit(PAGE_SIZE);
    if (lastDoc) query = query.startAfter(lastDoc);

    try {
      const snap = await query.get();
      loadingEl.classList.add('hidden');

      if (snap.empty) {
        reachedEnd = true;
        loadMoreBtn.classList.add('hidden');
        if (!lastDoc && grid.children.length === 0) {
          emptyEl.classList.remove('hidden');
        }
        return;
      }

      lastDoc = snap.docs[snap.docs.length - 1];
      snap.forEach(doc => renderPostCard(doc.id, doc.data()));

      if (snap.size < PAGE_SIZE) {
        reachedEnd = true;
        loadMoreBtn.classList.add('hidden');
      } else {
        loadMoreBtn.classList.remove('hidden');
      }
    } catch (err) {
      loadingEl.classList.add('hidden');
      window.showToast(t('statusErrorPrefix') + err.message, 'error');
    } finally {
      loadMoreBtn.disabled = false;
    }
  }

  loadMoreBtn.addEventListener('click', loadPosts);

  // ---- Post detail modal ----
  function closeDetail() {
    modal.classList.add('hidden');
    currentPostId = null;
  }
  closeBtn.addEventListener('click', closeDetail);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeDetail(); });

  function renderComment(data) {
    const li = document.createElement('li');
    li.className = 'comment-item';
    const author = document.createElement('span');
    author.className = 'comment-author';
    author.textContent = authorName(data.authorEmail) + ':';
    li.appendChild(author);
    li.appendChild(document.createTextNode(data.text || ''));
    return li;
  }

  async function loadComments(postId) {
    commentsList.innerHTML = '';
    try {
      const snap = await firebase.firestore()
        .collection('posts').doc(postId).collection('comments')
        .orderBy('createdAt', 'asc').get();
      if (snap.empty) {
        const li = document.createElement('li');
        li.className = 'comment-empty';
        li.textContent = t('noCommentsYet');
        commentsList.appendChild(li);
        return;
      }
      snap.forEach(doc => commentsList.appendChild(renderComment(doc.data())));
      commentsList.scrollTop = commentsList.scrollHeight;
    } catch (err) {
      window.showToast(t('statusErrorPrefix') + err.message, 'error');
    }
  }

  // Your own posts can be deleted from here (Firestore only lets the author do it).
  const detailDeleteBtn = document.getElementById('postDetailDeleteBtn');
  let currentPostData = null;

  async function openDetail(id, data) {
    currentPostId = id;
    currentPostData = data;
    const me = firebase.auth().currentUser;
    detailDeleteBtn.classList.toggle('hidden', !(me && data.authorUid === me.uid));
    detailImage.src = data.imageUrl;
    detailAuthor.textContent = authorName(data.authorEmail);
    detailAiBadge.classList.toggle('hidden', !data.usedAI);
    detailLikeCount.textContent = formatCount(data.likeCount);
    const heart = detailLikeBtn.querySelector('.heart');
    const liked = likedPostIds.has(id) || await checkLiked(id);
    detailLikeBtn.classList.toggle('liked', liked);
    heart.textContent = liked ? 'favorite' : 'favorite_border';
    if (liked) likedPostIds.add(id);

    modal.classList.remove('hidden');
    loadComments(id);
  }

  detailLikeBtn.addEventListener('click', () => {
    if (!currentPostId) return;
    toggleLike(currentPostId, detailLikeBtn, detailLikeCount);
  });

  detailDeleteBtn.addEventListener('click', async () => {
    const id = currentPostId;
    const data = currentPostData;
    const me = firebase.auth().currentUser;
    if (!id || !data || !me || data.authorUid !== me.uid) return;
    if (!confirm(t('postDeleteConfirm'))) return;
    detailDeleteBtn.disabled = true;
    try {
      await firebase.firestore().collection('posts').doc(id).delete();
      // Take its card off the wall (the grid cards carry no id, so match the picture).
      const card = Array.from(grid.querySelectorAll('.post-card')).find((c) => {
        const img = c.querySelector('img');
        return img && img.src === data.imageUrl;
      });
      if (card) card.remove();
      currentPostId = null;
      modal.classList.add('hidden');
      window.showToast(t('postDeleted'), 'success');
    } catch (err) {
      window.showToast(t('statusErrorPrefix') + err.message, 'error');
    } finally {
      detailDeleteBtn.disabled = false;
    }
  });

  commentForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = commentInput.value.trim();
    if (!text || !currentPostId) return;
    const user = firebase.auth().currentUser;
    if (!user) return;

    const submitBtn = commentForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const db = firebase.firestore();
      await db.collection('posts').doc(currentPostId).collection('comments').add({
        authorUid: user.uid,
        authorEmail: user.email || '',
        text,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      await db.collection('posts').doc(currentPostId).update({
        commentCount: firebase.firestore.FieldValue.increment(1)
      });
      commentInput.value = '';
      loadComments(currentPostId);
    } catch (err) {
      window.showToast(t('statusErrorPrefix') + err.message, 'error');
    } finally {
      submitBtn.disabled = false;
    }
  });

  // ---- Init ----
  // Wait for Firebase Auth to actually confirm a signed-in user before reading
  // Firestore — calling it before the auth token is attached can fail with
  // permission-denied even for a persisted/logged-in session.
  let started = false;
  firebase.auth().onAuthStateChanged(user => {
    if (user && !started) {
      started = true;
      loadPosts();
    }
  });
})();
