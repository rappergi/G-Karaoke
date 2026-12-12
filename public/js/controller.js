const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
let ws = null;
let currentState = {
  queue: [],
  history: [],
  favorites: [],
  currentSong: null,
  isPlaying: false,
  volume: 85,
  isMuted: false,
  currentTime: 0,
  duration: 0,
  allowGuestQueue: false
};

let karaokeMode = true;
let authToken = localStorage.getItem('gkaraoke_admin_token') || '';
let isAdmin = false;
let leftTab = 'search'; // 'search' | 'history' | 'favorites'
let serverInfo = { lanUrl: '', currentIp: '', allIps: [], qrSvg: '', allowGuestQueue: false };

// Search pagination state
let lastSearchQuery = '';
let searchPage = 1;
let searchResults = [];
let searchHasMore = false;
let isLoadingMore = false;

let dragFromIndex = null;
let isSeeking = false;
let toastTimer = null;

function showToast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m]));
}

function sanitizeImageUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? escapeHtml(url) : '';
}

function canPickSongs() {
  return isAdmin || Boolean(currentState.allowGuestQueue);
}

function updateRoleClasses() {
  document.body.classList.toggle('guest-mode', !isAdmin);
  document.body.classList.toggle('guest-locked', !canPickSongs());

  const banner = document.getElementById('guestBanner');
  const bannerText = document.getElementById('guestBannerText');
  if (isAdmin) {
    banner.style.display = 'none';
  } else {
    banner.style.display = 'flex';
    bannerText.textContent = currentState.allowGuestQueue
      ? 'Chế độ Khách: Bạn có thể tìm và thêm bài vào cuối hàng chờ.'
      : 'Chế độ Khách (Chỉ xem). Đăng nhập Quản trị để chọn bài & điều khiển.';
  }

  const seekSlider = document.getElementById('seekSlider');
  seekSlider.disabled = !isAdmin || !currentState.currentSong;
}

async function checkAuth() {
  if (!authToken) {
    setAdminUI(false);
    return;
  }
  try {
    const res = await fetch('/api/auth-check', { headers: { 'x-auth-token': authToken } });
    const data = await res.json();
    setAdminUI(Boolean(data.isAdmin));
    if (!data.isAdmin) localStorage.removeItem('gkaraoke_admin_token');
  } catch {
    setAdminUI(false);
  }
}

function setAdminUI(status) {
  isAdmin = status;
  const authBtn = document.getElementById('authBtn');
  if (status) {
    authBtn.textContent = '👤 Đăng xuất';
    authBtn.className = 'btn btn-dark';
    authBtn.onclick = logoutAdmin;
  } else {
    authBtn.textContent = '🔒 Đăng nhập';
    authBtn.className = 'btn btn-gold';
    authBtn.onclick = openLoginModal;
    if (leftTab !== 'search') switchLeftTab('search');
  }
  updateRoleClasses();
  renderState();
}

function openLoginModal() {
  document.getElementById('loginError').textContent = '';
  document.getElementById('loginPass').value = '';
  document.getElementById('loginModal').classList.add('show');
  setTimeout(() => {
    const u = document.getElementById('loginUser');
    if (!u.value) u.focus();
    else document.getElementById('loginPass').focus();
  }, 100);
}

function closeModal(id) {
  document.getElementById(id).classList.remove('show');
}

async function submitLogin() {
  const username = document.getElementById('loginUser').value.trim();
  const password = document.getElementById('loginPass').value;
  const errEl = document.getElementById('loginError');

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (data.success) {
      authToken = data.token;
      localStorage.setItem('gkaraoke_admin_token', authToken);
      closeModal('loginModal');
      setAdminUI(true);
      showToast('Đăng nhập Quản trị thành công!');
    } else {
      errEl.textContent = data.message || 'Đăng nhập thất bại!';
    }
  } catch {
    errEl.textContent = 'Lỗi kết nối máy chủ!';
  }
}

async function logoutAdmin() {
  await fetch('/api/logout', { method: 'POST', headers: { 'x-auth-token': authToken } }).catch(() => {});
  authToken = '';
  localStorage.removeItem('gkaraoke_admin_token');
  setAdminUI(false);
}

document.getElementById('loginPass').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitLogin();
});

async function refreshServerInfo() {
  try {
    const res = await fetch('/api/info');
    serverInfo = await res.json();
    document.getElementById('lanUrl').textContent = serverInfo.lanUrl || '';
    document.getElementById('qrUrlBox').textContent = serverInfo.lanUrl || '';
    document.getElementById('qrPreview').innerHTML = serverInfo.qrSvg || '';

    const ipsText = (serverInfo.allIps || [])
      .map((item) => `${escapeHtml(item.name)}: ${escapeHtml(item.address)}`)
      .join(' | ');
    document.getElementById('qrAllIps').textContent = ipsText ? `Các IP phát hiện: ${ipsText}` : '';
  } catch {
    // ignore
  }
}

function openQrModal() {
  refreshServerInfo();
  document.getElementById('qrModal').classList.add('show');
}

async function copyLanUrl() {
  if (!serverInfo.lanUrl) return;
  try {
    await navigator.clipboard.writeText(serverInfo.lanUrl);
    showToast('Đã sao chép địa chỉ LAN!');
  } catch {
    showToast(serverInfo.lanUrl);
  }
}

function openSettingsModal() {
  if (!isAdmin) return openLoginModal();
  refreshServerInfo().then(() => {
    document.getElementById('allowGuestCheckbox').checked = Boolean(currentState.allowGuestQueue);
    const select = document.getElementById('preferredIpSelect');
    select.innerHTML = '<option value="">Tự động chọn IP tốt nhất</option>';
    (serverInfo.allIps || []).forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item.address;
      opt.textContent = `${item.address} (${item.name})`;
      if (item.address === serverInfo.currentIp) {
        opt.textContent += ' [Đang dùng]';
      }
      select.appendChild(opt);
    });
  });
  document.getElementById('settingsStatus').textContent = '';
  document.getElementById('settingsStatus').className = 'form-status';
  document.getElementById('curPassInput').value = '';
  document.getElementById('newPassInput').value = '';
  document.getElementById('settingsModal').classList.add('show');
}

async function saveGeneralSettings() {
  const statusEl = document.getElementById('settingsStatus');
  const allowGuestQueue = document.getElementById('allowGuestCheckbox').checked;
  const preferredIp = document.getElementById('preferredIpSelect').value || null;

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-auth-token': authToken
      },
      body: JSON.stringify({ allowGuestQueue, preferredIp })
    });
    const data = await res.json();
    if (data.success) {
      if (data.info) {
        serverInfo = data.info;
        document.getElementById('lanUrl').textContent = serverInfo.lanUrl;
      }
      statusEl.className = 'form-status ok';
      statusEl.textContent = 'Đã lưu cài đặt!';
      showToast('Đã cập nhật cài đặt G-Karaoke');
    } else {
      statusEl.className = 'form-status';
      statusEl.textContent = data.message || 'Không thể lưu cài đặt';
    }
  } catch {
    statusEl.className = 'form-status';
    statusEl.textContent = 'Lỗi kết nối máy chủ!';
  }
}

async function runUpdateYtDlp() {
  const btn = document.getElementById('updateYtdlpBtn');
  const statusEl = document.getElementById('settingsStatus');
  btn.disabled = true;
  btn.textContent = '⏳ Đang cập nhật...';
  statusEl.className = 'form-status';
  statusEl.textContent = '';
  try {
    const res = await fetch('/api/update-ytdlp', {
      method: 'POST',
      headers: { 'x-auth-token': authToken }
    });
    const data = await res.json();
    statusEl.className = data.success ? 'form-status ok' : 'form-status';
    statusEl.textContent = data.message;
  } catch {
    statusEl.className = 'form-status';
    statusEl.textContent = 'Lỗi khi cập nhật yt-dlp!';
  } finally {
    btn.disabled = false;
    btn.textContent = '🔄 Cập nhật yt-dlp';
  }
}

async function submitPasswordChange() {
  const currentPassword = document.getElementById('curPassInput').value;
  const newPassword = document.getElementById('newPassInput').value;
  const statusEl = document.getElementById('settingsStatus');

  try {
    const res = await fetch('/api/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-auth-token': authToken
      },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    const data = await res.json();
    if (data.success) {
      authToken = data.token;
      localStorage.setItem('gkaraoke_admin_token', authToken);
      document.getElementById('curPassInput').value = '';
      document.getElementById('newPassInput').value = '';
      statusEl.className = 'form-status ok';
      statusEl.textContent = 'Đổi mật khẩu thành công!';
    } else {
      statusEl.className = 'form-status';
      statusEl.textContent = data.message || 'Đổi mật khẩu thất bại!';
    }
  } catch {
    statusEl.className = 'form-status';
    statusEl.textContent = 'Lỗi kết nối máy chủ!';
  }
}

function switchMobileTab(tab) {
  const left = document.getElementById('leftPane');
  const right = document.getElementById('rightPane');
  const tSearch = document.getElementById('tabSearch');
  const tQueue = document.getElementById('tabQueue');

  if (tab === 'search') {
    left.classList.remove('mobile-hidden');
    right.classList.add('mobile-hidden');
    tSearch.classList.add('active');
    tQueue.classList.remove('active');
  } else {
    left.classList.add('mobile-hidden');
    right.classList.remove('mobile-hidden');
    tSearch.classList.remove('active');
    tQueue.classList.add('active');
  }
}

function switchLeftTab(tab) {
  leftTab = tab;
  document.getElementById('leftTabSearch').classList.toggle('active', tab === 'search');
  document.getElementById('leftTabHistory').classList.toggle('active', tab === 'history');
  document.getElementById('leftTabFavorites').classList.toggle('active', tab === 'favorites');
  document.getElementById('quickTagsRow').style.display = tab === 'search' ? 'flex' : 'none';
  renderLeftList();
}

function connectWS() {
  ws = new WebSocket(`${wsProtocol}//${location.host}`);
  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'AUTH_REQUIRED') {
      setAdminUI(false);
      openLoginModal();
      return;
    }
    if (msg.type === 'ERROR_TOAST' && msg.payload?.text) {
      showToast(msg.payload.text);
      return;
    }
    if (msg.type === 'OSD' && msg.payload?.text) {
      showToast(msg.payload.text);
    }
    if (msg.type === 'PROGRESS' && msg.payload) {
      currentState.currentTime = msg.payload.currentTime || 0;
      currentState.duration = msg.payload.duration || 0;
      renderProgress();
      return;
    }
    if (msg.state) {
      currentState = msg.state;
      updateRoleClasses();
      renderState();
    }
  };
  ws.onclose = () => setTimeout(connectWS, 1500);
}

function sendAction(type, payload = {}) {
  const isGuestAllowedAction = type === 'GUEST_ADD_SONG';
  if (!isAdmin && !(isGuestAllowedAction && currentState.allowGuestQueue)) {
    openLoginModal();
    return;
  }
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type, payload, token: authToken }));
  }
}

function pickSong(song, priority = false) {
  if (isAdmin) {
    sendAction('ADD_SONG', { song, priority });
  } else if (currentState.allowGuestQueue) {
    sendAction('GUEST_ADD_SONG', { song });
  } else {
    openLoginModal();
  }
}

function changeVolume(delta) {
  sendAction('SET_VOLUME', { volume: (currentState.volume || 0) + delta });
}

const seekSlider = document.getElementById('seekSlider');
seekSlider.addEventListener('input', () => {
  isSeeking = true;
  document.getElementById('currentTimeLabel').textContent = formatTime(Number(seekSlider.value));
});
seekSlider.addEventListener('change', () => {
  isSeeking = false;
  sendAction('SEEK_TO', { time: Number(seekSlider.value) });
});

const karaokeToggle = document.getElementById('karaokeToggle');
karaokeToggle.onclick = () => {
  karaokeMode = !karaokeMode;
  karaokeToggle.textContent = karaokeMode ? 'Karaoke: BẬT' : 'Karaoke: TẮT';
  karaokeToggle.className = karaokeMode ? 'btn btn-active' : 'btn btn-dark';
};

async function fetchSearchPage(q, page) {
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&karaoke=${karaokeMode}&page=${page}`, {
    headers: { 'x-auth-token': authToken }
  });
  if (res.status === 403) {
    setAdminUI(false);
    openLoginModal();
    return null;
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Lỗi tìm kiếm YouTube');
  }
  return res.json();
}

function mergeSearchResults(newVideos) {
  const seen = new Set(searchResults.map((v) => v.videoId));
  for (const v of newVideos) {
    if (!seen.has(v.videoId)) {
      seen.add(v.videoId);
      searchResults.push(v);
    }
  }
}

async function doSearch() {
  if (!canPickSongs()) {
    openLoginModal();
    return;
  }
  const q = document.getElementById('searchInput').value.trim();
  if (!q) return;

  switchMobileTab('search');
  switchLeftTab('search');

  lastSearchQuery = q;
  searchPage = 1;
  searchResults = [];
  searchHasMore = false;

  const list = document.getElementById('resultsList');
  document.getElementById('loadMoreWrap').style.display = 'none';
  document.getElementById('resultsHeader').style.display = 'none';
  list.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:40px; color:var(--cyan);">Đang tìm kiếm trên YouTube...</div>';

  try {
    const data = await fetchSearchPage(q, 1);
    if (!data) return;
    searchResults = data.videos || [];
    searchHasMore = Boolean(data.hasMore);
    renderLeftList();

    // Auto-expand with page 2 in background so users get 40-60+ results effortlessly
    if (searchHasMore && lastSearchQuery === q) {
      autoExpandSearchResults(q);
    }
  } catch (err) {
    list.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:40px; color:var(--red);">${escapeHtml(err.message)}</div>`;
  }
}

async function autoExpandSearchResults(querySnapshot) {
  if (isLoadingMore) return;
  isLoadingMore = true;
  const loadMoreBtn = document.getElementById('loadMoreBtn');
  if (loadMoreBtn) loadMoreBtn.textContent = '⏳ Đang tải thêm bài hát...';
  try {
    const data = await fetchSearchPage(querySnapshot, 2);
    if (!data || lastSearchQuery !== querySnapshot) return;
    searchPage = 2;
    mergeSearchResults(data.videos || []);
    searchHasMore = Boolean(data.hasMore);
    if (leftTab === 'search') renderLeftList();
  } catch {
    // keep initial page results
  } finally {
    isLoadingMore = false;
    if (loadMoreBtn) loadMoreBtn.textContent = '⬇️ Tải thêm nhiều kết quả hơn';
  }
}

async function loadMoreSearchResults() {
  if (!lastSearchQuery || isLoadingMore || !searchHasMore) return;
  isLoadingMore = true;
  const btn = document.getElementById('loadMoreBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Đang tải thêm...';
  try {
    const nextPage = searchPage + 1;
    const data = await fetchSearchPage(lastSearchQuery, nextPage);
    if (data) {
      searchPage = nextPage;
      mergeSearchResults(data.videos || []);
      searchHasMore = Boolean(data.hasMore);
      renderLeftList();
    }
  } catch (err) {
    showToast(err.message || 'Không thể tải thêm kết quả');
  } finally {
    isLoadingMore = false;
    btn.disabled = false;
    btn.textContent = '⬇️ Tải thêm nhiều kết quả hơn';
  }
}

function quickSearch(query) {
  document.getElementById('searchInput').value = query;
  doSearch();
}

document.getElementById('searchBtn').onclick = doSearch;
document.getElementById('searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doSearch();
});

function isFavorite(videoId) {
  return (currentState.favorites || []).some((f) => f.videoId === videoId);
}

function renderSongCards(items, emptyMessage) {
  const list = document.getElementById('resultsList');
  list.innerHTML = '';

  if (!items || items.length === 0) {
    list.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:44px 20px; color:var(--muted);">${escapeHtml(emptyMessage)}</div>`;
    return;
  }

  items.forEach((v) => {
    const favActive = isFavorite(v.videoId);
    const thumb = sanitizeImageUrl(v.thumbnail);
    const card = document.createElement('div');
    card.className = 'song-card';
    card.innerHTML = `
      <img class="song-thumb" src="${thumb}" alt="" loading="lazy" />
      <div class="song-info">
        <div class="song-title">${escapeHtml(v.title)}</div>
        <div class="song-meta">${escapeHtml(v.author)} • ${escapeHtml(v.duration)}</div>
      </div>
      <div class="song-actions">
        <div class="song-actions-row">
          <button class="btn btn-cyan">+ Chọn</button>
          <button class="btn fav-btn admin-only ${favActive ? 'active' : ''}" title="Yêu thích">${favActive ? '♥' : '♡'}</button>
        </div>
        <button class="btn btn-gold admin-only">★ Ưu tiên</button>
      </div>
    `;
    const [btnAdd, btnFav, btnPrio] = card.querySelectorAll('button');
    btnAdd.onclick = () => pickSong(v, false);
    btnFav.onclick = () => sendAction('TOGGLE_FAVORITE', { song: v });
    btnPrio.onclick = () => pickSong(v, true);
    list.appendChild(card);
  });
}

function renderLeftList() {
  const header = document.getElementById('resultsHeader');
  const countText = document.getElementById('resultsCountText');
  const clearHistBtn = document.getElementById('clearHistoryBtn');
  const loadMoreWrap = document.getElementById('loadMoreWrap');

  if (leftTab === 'search') {
    clearHistBtn.style.display = 'none';
    if (!lastSearchQuery && searchResults.length === 0) {
      header.style.display = 'none';
      loadMoreWrap.style.display = 'none';
      return;
    }
    header.style.display = 'flex';
    countText.textContent = `Tìm thấy ${searchResults.length} bài hát cho "${lastSearchQuery}"`;
    loadMoreWrap.style.display = searchHasMore ? 'flex' : 'none';
    renderSongCards(searchResults, 'Không tìm thấy bài hát phù hợp.');
  } else if (leftTab === 'history') {
    const history = currentState.history || [];
    header.style.display = 'flex';
    countText.textContent = `Lịch sử đã phát (${history.length} bài)`;
    clearHistBtn.style.display = history.length > 0 ? 'inline-flex' : 'none';
    loadMoreWrap.style.display = 'none';
    renderSongCards(history, 'Chưa có bài hát nào trong lịch sử.');
  } else if (leftTab === 'favorites') {
    const favorites = currentState.favorites || [];
    header.style.display = 'flex';
    countText.textContent = `Danh sách yêu thích (${favorites.length} bài)`;
    clearHistBtn.style.display = 'none';
    loadMoreWrap.style.display = 'none';
    renderSongCards(favorites, 'Chưa có bài hát yêu thích nào. Bấm ♡ trên bài hát để lưu.');
  }
}

function renderProgress() {
  const cur = currentState.currentTime || 0;
  const dur = currentState.duration || 0;
  document.getElementById('durationLabel').textContent = formatTime(dur);

  if (!isSeeking) {
    document.getElementById('currentTimeLabel').textContent = formatTime(cur);
    seekSlider.max = dur > 0 ? Math.floor(dur) : 100;
    seekSlider.value = dur > 0 ? Math.min(Math.floor(cur), Math.floor(dur)) : 0;
  }
}

function renderState() {
  document.getElementById('nowPlayingTitle').textContent =
    currentState.currentSong ? currentState.currentSong.title : 'Chưa có bài hát nào';

  document.getElementById('queueCount').textContent = currentState.queue.length;
  document.getElementById('mobileQueueCount').textContent = currentState.queue.length;
  document.getElementById('historyCount').textContent = (currentState.history || []).length;
  document.getElementById('favoritesCount').textContent = (currentState.favorites || []).length;

  document.getElementById('volDisplay').textContent = currentState.isMuted ? 'MUTE' : `${currentState.volume}%`;

  const muteBtn = document.getElementById('muteBtn');
  muteBtn.classList.toggle('muted', Boolean(currentState.isMuted));
  muteBtn.innerHTML = currentState.isMuted ? '<span>🔇</span>Đã tắt' : '<span>🔊</span>Tiếng';

  const ppBtn = document.getElementById('playPauseBtn');
  ppBtn.innerHTML = currentState.isPlaying ? '<span>⏸</span>Dừng' : '<span>▶</span>Phát';

  renderProgress();

  const qList = document.getElementById('queueList');
  qList.innerHTML = '';

  if (currentState.queue.length === 0) {
    qList.innerHTML = '<div style="text-align:center; padding:30px; color:var(--muted); font-size:13px;">Hàng chờ đang trống</div>';
  } else {
    currentState.queue.forEach((song, idx) => {
      const item = document.createElement('div');
      item.className = 'queue-item' + (isAdmin ? ' draggable' : '');
      item.draggable = isAdmin;
      item.dataset.index = String(idx);
      item.innerHTML = `
        <div class="q-index">${idx + 1}</div>
        <div class="q-title" title="${escapeHtml(song.title)}">${escapeHtml(song.title)}</div>
        <div class="q-controls admin-only">
          <button class="q-btn prio" title="Ưu tiên">★</button>
          <button class="q-btn" title="Lên">↑</button>
          <button class="q-btn" title="Xuống">↓</button>
          <button class="q-btn del" title="Xóa">✕</button>
        </div>
      `;

      if (isAdmin) {
        item.addEventListener('dragstart', () => {
          dragFromIndex = idx;
          item.classList.add('dragging');
        });
        item.addEventListener('dragend', () => {
          dragFromIndex = null;
          item.classList.remove('dragging');
          qList.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
        });
        item.addEventListener('dragover', (e) => {
          e.preventDefault();
          if (dragFromIndex !== null && dragFromIndex !== idx) {
            item.classList.add('drag-over');
          }
        });
        item.addEventListener('dragleave', () => {
          item.classList.remove('drag-over');
        });
        item.addEventListener('drop', (e) => {
          e.preventDefault();
          item.classList.remove('drag-over');
          if (dragFromIndex !== null && dragFromIndex !== idx) {
            sendAction('REORDER_QUEUE', { fromIndex: dragFromIndex, toIndex: idx });
          }
        });
      }

      const [btnPrio, btnUp, btnDown, btnDel] = item.querySelectorAll('.q-btn');
      btnPrio.onclick = () => sendAction('PRIORITIZE_QUEUE_ITEM', { uid: song.uid });
      btnUp.onclick = () => sendAction('MOVE_QUEUE_ITEM', { index: idx, direction: -1 });
      btnDown.onclick = () => sendAction('MOVE_QUEUE_ITEM', { index: idx, direction: 1 });
      btnDel.onclick = () => sendAction('REMOVE_QUEUE_ITEM', { uid: song.uid });

      qList.appendChild(item);
    });
  }

  if (leftTab === 'history' || leftTab === 'favorites' || searchResults.length > 0) {
    renderLeftList();
  }
}

refreshServerInfo();
checkAuth();
connectWS();
