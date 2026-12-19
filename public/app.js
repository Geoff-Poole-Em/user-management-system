// --- API base: same origin as this static file ---
const API = '/api';

// --- Token storage ---
const storage = {
  get accessToken() { return localStorage.getItem('accessToken'); },
  set accessToken(v) { v ? localStorage.setItem('accessToken', v) : localStorage.removeItem('accessToken'); },
  get refreshToken() { return localStorage.getItem('refreshToken'); },
  set refreshToken(v) { v ? localStorage.setItem('refreshToken', v) : localStorage.removeItem('refreshToken'); },
  clear() { localStorage.removeItem('accessToken'); localStorage.removeItem('refreshToken'); }
};

let pendingTwoFactorToken = null;
let currentUser = null;
let usersPage = 1;
let usersSearch = '';
let editingUserId = null;
let deletingUserId = null;

// If another application sent the user here to log in (via ?redirect=...),
// this holds that trusted target URL for the rest of the session. Once set,
// a successful register/login/2FA sends the browser there with fresh tokens
// instead of entering the dashboard. The backend independently re-validates
// this against ALLOWED_REDIRECT_URIS before ever honoring it.
let ssoRedirect = null;

// --- Avatar helpers: deterministic color + initials per user ---
const AVATAR_COLORS = ['#3454D1', '#7C3AED', '#0EA5A0', '#DB6E2C', '#DC2662', '#2563EB', '#059669', '#B45309'];

function colorForString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = str.charCodeAt(i) + ((hash << 5) - hash);
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function initialsFor(name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || name[0].toUpperCase();
}

function paintAvatar(el, name) {
  el.textContent = initialsFor(name);
  el.style.background = colorForString(name || '?');
}

// --- Generic API helper ---
async function api(path, { method = 'GET', body, auth = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && storage.accessToken) headers.Authorization = `Bearer ${storage.accessToken}`;

  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data.error || (data.errors && data.errors[0]?.msg) || 'Something went wrong';
    throw new Error(message);
  }
  return data;
}

async function apiAuth(path, opts = {}) {
  try {
    return await api(path, { ...opts, auth: true });
  } catch (err) {
    if (storage.refreshToken) {
      try {
        const refreshed = await api('/auth/refresh', { method: 'POST', body: { refreshToken: storage.refreshToken } });
        storage.accessToken = refreshed.accessToken;
        storage.refreshToken = refreshed.refreshToken;
        return await api(path, { ...opts, auth: true });
      } catch {
        storage.clear();
        showAuthScreen();
      }
    }
    throw err;
  }
}

function setError(elId, message) { document.getElementById(elId).textContent = message || ''; }
function setSuccess(elId, message) { document.getElementById(elId).textContent = message || ''; }

// ============================================================
// AUTH SCREEN (logged out)
// ============================================================

function showAuthScreen() {
  document.getElementById('app-shell').hidden = true;
  document.getElementById('auth-screen').hidden = false;
  goToAuthView('login');
}

function goToAuthView(name) {
  ['login', 'register', '2fa-challenge'].forEach((v) => {
    document.getElementById(`view-${v}`).hidden = v !== name;
  });
  document.querySelectorAll('.auth-tab').forEach((t) => {
    t.classList.toggle('is-active', t.dataset.goto === name);
  });
}

document.getElementById('auth-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-goto]');
  if (btn) goToAuthView(btn.dataset.goto);
});

document.addEventListener('click', (e) => {
  const link = e.target.closest('#view-2fa-challenge [data-goto]');
  if (link) { e.preventDefault(); goToAuthView(link.dataset.goto); }
});

// After a successful auth, either hand off to the app that sent the user
// here (if a trusted `redirect` was present) or show the dashboard.
async function completeAuth(data) {
  storage.accessToken = data.accessToken;
  storage.refreshToken = data.refreshToken;
  if (data.redirectTo) {
    window.location.href = `${data.redirectTo}?accessToken=${data.accessToken}&refreshToken=${data.refreshToken}`;
    return;
  }
  await enterApp();
}

document.getElementById('form-register').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('register-error', '');
  const fd = new FormData(e.target);
  try {
    const data = await api('/auth/register', {
      method: 'POST',
      body: { name: fd.get('name'), email: fd.get('email'), password: fd.get('password'), redirect: ssoRedirect || undefined }
    });
    await completeAuth(data);
  } catch (err) {
    setError('register-error', err.message);
  }
});

document.getElementById('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('login-error', '');
  const fd = new FormData(e.target);
  try {
    const data = await api('/auth/login', {
      method: 'POST',
      body: { email: fd.get('email'), password: fd.get('password'), redirect: ssoRedirect || undefined }
    });

    if (data.twoFactorRequired) {
      pendingTwoFactorToken = data.pendingToken;
      goToAuthView('2fa-challenge');
      return;
    }

    await completeAuth(data);
  } catch (err) {
    setError('login-error', err.message);
  }
});

document.getElementById('form-2fa-challenge').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('challenge-error', '');
  const fd = new FormData(e.target);
  try {
    const data = await api('/auth/login/2fa', {
      method: 'POST',
      body: { pendingToken: pendingTwoFactorToken, code: fd.get('code'), redirect: ssoRedirect || undefined }
    });
    pendingTwoFactorToken = null;
    await completeAuth(data);
  } catch (err) {
    setError('challenge-error', err.message);
  }
});

// ============================================================
// APP SHELL (logged in)
// ============================================================

async function enterApp() {
  const { user } = await apiAuth('/users/me');
  currentUser = user;

  document.getElementById('auth-screen').hidden = true;
  document.getElementById('app-shell').hidden = false;

  paintAvatar(document.getElementById('topbar-avatar'), user.name);
  document.getElementById('topbar-name').textContent = user.name;
  document.getElementById('topbar-role').textContent = user.role;

  document.getElementById('nav-users').hidden = user.role !== 'admin';

  fillProfileForm(user);
  paintSecurityView(user);
  goToPage('profile');
}

function goToPage(name) {
  const titles = { profile: 'My profile', security: 'Security', users: 'Users' };
  ['profile', 'security', 'users'].forEach((p) => {
    document.getElementById(`view-${p}`).hidden = p !== name;
  });
  document.querySelectorAll('.nav__item').forEach((el) => {
    el.classList.toggle('is-active', el.dataset.view === name);
  });
  document.getElementById('topbar-title').textContent = titles[name];

  if (name === 'users') loadUsersTable();
}

document.querySelectorAll('.nav__item').forEach((btn) => {
  btn.addEventListener('click', () => goToPage(btn.dataset.view));
});

document.getElementById('btn-logout-all').addEventListener('click', async () => {
  try { await apiAuth('/auth/logout-all', { method: 'POST' }); } catch { /* ignore */ }
  storage.clear();
  currentUser = null;
  showAuthScreen();
});

// ---------------- Profile page ----------------

function fillProfileForm(user) {
  const form = document.getElementById('form-profile');
  form.name.value = user.name;
  form.email.value = user.email;
  form.password.value = '';
}

document.getElementById('form-profile').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('profile-error', '');
  setSuccess('profile-success', '');
  const fd = new FormData(e.target);
  const body = { name: fd.get('name'), email: fd.get('email') };
  if (fd.get('password')) body.password = fd.get('password');

  try {
    const data = await apiAuth(`/users/${currentUser._id || currentUser.id}`, { method: 'PATCH', body });
    currentUser = data.user;
    paintAvatar(document.getElementById('topbar-avatar'), currentUser.name);
    document.getElementById('topbar-name').textContent = currentUser.name;
    fillProfileForm(currentUser);
    setSuccess('profile-success', 'Changes saved.');
  } catch (err) {
    setError('profile-error', err.message);
  }
});

// ---------------- Security page (2FA) ----------------

function paintSecurityView(user) {
  const enabled = !!user.twoFactor?.enabled;
  const pill = document.getElementById('security-2fa-pill');
  pill.textContent = enabled ? 'Enabled' : 'Not enabled';
  pill.className = 'pill ' + (enabled ? 'pill--active' : 'pill--neutral');
  document.getElementById('btn-open-2fa-setup').hidden = enabled;
  document.getElementById('btn-disable-2fa').hidden = !enabled;
  document.getElementById('security-2fa-setup').hidden = true;
  document.getElementById('security-backup-codes').hidden = true;
}

document.getElementById('btn-open-2fa-setup').addEventListener('click', async () => {
  setError('setup-error', '');
  try {
    const data = await apiAuth('/2fa/setup', { method: 'POST' });
    document.getElementById('qr-image').src = data.qrCodeDataUrl;
    document.getElementById('qr-manual-key').textContent = data.manualEntryKey;
    document.getElementById('security-2fa-setup').hidden = false;
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById('btn-cancel-2fa-setup').addEventListener('click', () => {
  document.getElementById('security-2fa-setup').hidden = true;
});

document.getElementById('form-2fa-verify').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('setup-error', '');
  const fd = new FormData(e.target);
  try {
    const data = await apiAuth('/2fa/verify', { method: 'POST', body: { code: fd.get('code') } });
    const grid = document.getElementById('backup-codes-grid');
    grid.innerHTML = '';
    data.backupCodes.forEach((code) => {
      const el = document.createElement('code');
      el.textContent = code;
      grid.appendChild(el);
    });
    document.getElementById('security-2fa-setup').hidden = true;
    document.getElementById('security-backup-codes').hidden = false;
  } catch (err) {
    setError('setup-error', err.message);
  }
});

document.getElementById('btn-backup-done').addEventListener('click', async () => {
  const { user } = await apiAuth('/users/me');
  currentUser = user;
  paintSecurityView(user);
});

document.getElementById('btn-disable-2fa').addEventListener('click', async () => {
  const password = prompt('Enter your password to confirm turning off two-factor authentication:');
  if (password === null) return;
  try {
    await apiAuth('/2fa/disable', { method: 'POST', body: { password } });
    const { user } = await apiAuth('/users/me');
    currentUser = user;
    paintSecurityView(user);
  } catch (err) {
    alert(err.message);
  }
});

// ---------------- Users page (admin only) ----------------

function fmtDate(iso) {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function userRowHtml(u) {
  const id = u._id || u.id;
  const enabled2fa = !!u.twoFactor?.enabled;
  return `
    <tr data-id="${id}">
      <td>
        <div class="table-user">
          <span class="avatar" style="background:${colorForString(u.name)}">${initialsFor(u.name)}</span>
          <div>
            <div class="table-user-name">${escapeHtml(u.name)}</div>
            <div class="table-user-email">${escapeHtml(u.email)}</div>
          </div>
        </div>
      </td>
      <td><span class="pill ${u.role === 'admin' ? 'pill--admin' : 'pill--user'}">${u.role}</span></td>
      <td><span class="pill ${u.isActive ? 'pill--active' : 'pill--inactive'}">${u.isActive ? 'Active' : 'Disabled'}</span></td>
      <td><span class="pill pill--neutral">${enabled2fa ? 'On' : 'Off'}</span></td>
      <td>${fmtDate(u.createdAt)}</td>
      <td>
        <div class="row-actions">
          <button data-action="edit" data-id="${id}">Edit</button>
          <button data-action="delete" data-id="${id}" class="is-danger">Delete</button>
        </div>
      </td>
    </tr>`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

async function loadUsersTable() {
  const tbody = document.getElementById('users-table-body');
  const empty = document.getElementById('users-empty');
  try {
    const query = new URLSearchParams({ page: usersPage, limit: 10 });
    if (usersSearch) query.set('search', usersSearch);
    const data = await apiAuth(`/users?${query.toString()}`);

    tbody.innerHTML = data.users.map(userRowHtml).join('');
    empty.hidden = data.users.length > 0;
    renderPagination(data.pagination);
  } catch (err) {
    tbody.innerHTML = '';
    empty.hidden = false;
    empty.textContent = err.message;
  }
}

function renderPagination(pagination) {
  const el = document.getElementById('users-pagination');
  el.innerHTML = '';
  if (!pagination || pagination.pages <= 1) return;

  const prev = document.createElement('button');
  prev.textContent = '‹';
  prev.disabled = pagination.page <= 1;
  prev.addEventListener('click', () => { usersPage = Math.max(1, pagination.page - 1); loadUsersTable(); });
  el.appendChild(prev);

  for (let p = 1; p <= pagination.pages; p++) {
    const btn = document.createElement('button');
    btn.textContent = p;
    if (p === pagination.page) btn.classList.add('is-active');
    btn.addEventListener('click', () => { usersPage = p; loadUsersTable(); });
    el.appendChild(btn);
  }

  const next = document.createElement('button');
  next.textContent = '›';
  next.disabled = pagination.page >= pagination.pages;
  next.addEventListener('click', () => { usersPage = Math.min(pagination.pages, pagination.page + 1); loadUsersTable(); });
  el.appendChild(next);
}

let searchDebounce;
document.getElementById('users-search').addEventListener('input', (e) => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    usersSearch = e.target.value;
    usersPage = 1;
    loadUsersTable();
  }, 300);
});

document.getElementById('users-table-body').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;

  if (btn.dataset.action === 'edit') {
    try {
      const { user } = await apiAuth(`/users/${id}`);
      openEditUserModal(user);
    } catch (err) {
      alert(err.message);
    }
  }

  if (btn.dataset.action === 'delete') {
    const row = tbodyRowUser(id);
    deletingUserId = id;
    document.getElementById('delete-user-name').textContent = row?.name || 'this user';
    setError('delete-user-error', '');
    openModal('modal-delete-user');
  }
});

function tbodyRowUser(id) {
  const row = document.querySelector(`#users-table-body tr[data-id="${id}"]`);
  if (!row) return null;
  return {
    name: row.querySelector('.table-user-name')?.textContent,
    email: row.querySelector('.table-user-email')?.textContent
  };
}

// ---------------- Modals: generic open/close ----------------

function openModal(id) { document.getElementById(id).hidden = false; }
function closeModal(id) { document.getElementById(id).hidden = true; }

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.modal-backdrop').forEach((m) => { m.hidden = true; });
  });
});

document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) backdrop.hidden = true;
  });
});

// ---------------- Create user ----------------

document.getElementById('btn-open-create-user').addEventListener('click', () => {
  document.getElementById('form-create-user').reset();
  setError('create-user-error', '');
  openModal('modal-create-user');
});

document.getElementById('form-create-user').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('create-user-error', '');
  const fd = new FormData(e.target);
  try {
    await apiAuth('/users', {
      method: 'POST',
      body: {
        name: fd.get('name'),
        email: fd.get('email'),
        password: fd.get('password'),
        role: fd.get('role')
      }
    });
    closeModal('modal-create-user');
    usersPage = 1;
    loadUsersTable();
  } catch (err) {
    setError('create-user-error', err.message);
  }
});

// ---------------- Edit user ----------------

function openEditUserModal(user) {
  editingUserId = user._id || user.id;
  const form = document.getElementById('form-edit-user');
  form.id.value = editingUserId;
  form.name.value = user.name;
  form.email.value = user.email;
  form.password.value = '';
  form.role.value = user.role;
  form.isActive.checked = !!user.isActive;
  setError('edit-user-error', '');
  openModal('modal-edit-user');
}

document.getElementById('form-edit-user').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('edit-user-error', '');
  const fd = new FormData(e.target);
  const body = {
    name: fd.get('name'),
    email: fd.get('email'),
    role: fd.get('role'),
    isActive: fd.get('isActive') === 'on'
  };
  if (fd.get('password')) body.password = fd.get('password');

  try {
    await apiAuth(`/users/${editingUserId}`, { method: 'PATCH', body });
    closeModal('modal-edit-user');
    loadUsersTable();
  } catch (err) {
    setError('edit-user-error', err.message);
  }
});

// ---------------- Delete user ----------------

document.getElementById('btn-confirm-delete').addEventListener('click', async () => {
  setError('delete-user-error', '');
  try {
    await apiAuth(`/users/${deletingUserId}`, { method: 'DELETE' });
    closeModal('modal-delete-user');
    loadUsersTable();
  } catch (err) {
    setError('delete-user-error', err.message);
  }
});

// ============================================================
// Bootstrap
// ============================================================

// Points the Google/GitHub buttons at the right endpoint, carrying the SSO
// redirect along (if one is set) so the whole federated-login round trip
// ends back at the calling application.
function wireOAuthLinks() {
  const suffix = ssoRedirect ? `?redirect=${encodeURIComponent(ssoRedirect)}` : '';
  document.querySelectorAll('a[href^="/api/auth/google"]').forEach((el) => { el.href = `/api/auth/google${suffix}`; });
  document.querySelectorAll('a[href^="/api/auth/github"]').forEach((el) => { el.href = `/api/auth/github${suffix}`; });
}

(async function init() {
  const params = new URLSearchParams(window.location.search);

  // Tokens arriving from an OAuth callback.
  if (params.get('accessToken') && params.get('refreshToken')) {
    storage.accessToken = params.get('accessToken');
    storage.refreshToken = params.get('refreshToken');
    window.history.replaceState({}, '', window.location.pathname);
  }

  // Another application sending its users here to log in.
  if (params.get('redirect')) {
    ssoRedirect = params.get('redirect');
  }
  wireOAuthLinks();

  if (storage.accessToken) {
    try {
      await enterApp();
      return;
    } catch {
      // fall through to auth screen
    }
  }

  showAuthScreen();

  // Deep link straight into the register tab, e.g. /app?view=register
  if (params.get('view') === 'register') {
    goToAuthView('register');
  }
})();
