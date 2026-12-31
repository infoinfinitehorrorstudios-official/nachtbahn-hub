import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_CONFIG } from './config.js';

const STORAGE_KEYS = {
  mods: 'nb_hub_mods_v1',
  profiles: 'nb_hub_profiles_v1',
  session: 'nb_hub_session_v1'
};

const ALLOWED_EXT = [
  '.zip', '.7z', '.rar',
  '.tar', '.gz', '.tgz', '.xz', '.bz2', '.zst',
  '.js', '.json', '.ogg', '.wav', '.glb'
];

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const AVATAR_SIZE = 250;

const SEED_MODS = [
  {
    id: 'demo-h2r',
    author_id: 'demo-yvaine',
    title: 'Kawasaki Ninja H2R Ultimate',
    category: 'Bikes',
    version: '3.1.0',
    author: 'Yvaine',
    description: 'Open-exhaust H2R tune based on solling with ECU maps (Track, H2R, Quali on Y).',
    downloads: 128,
    file_path: ''
  }
];

const hasCloud = Boolean(
  SUPABASE_CONFIG?.url &&
  SUPABASE_CONFIG?.anonKey &&
  !SUPABASE_CONFIG.url.includes('DEIN-PROJEKT')
);

const sb = hasCloud
  ? createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'nb_hub_auth_v1'
      }
    })
  : null;

let currentSession = null;
let currentUserId = null;
let currentUserEmail = null;
let profilesCache = new Map();
let modsCache = [];
let pendingAvatarBlob = null;
let lastModsError = '';

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function isAllowedModFile(file) {
  const name = (file?.name || '').toLowerCase();
  return ALLOWED_EXT.some((ext) => name.endsWith(ext));
}

function onId(id, event, handler) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener(event, handler);
}

function defaultDisplayName(email, id) {
  if (email && email.includes('@')) return email.split('@')[0].slice(0, 32);
  return `Rider_${String(id || 'guest').slice(0, 6)}`;
}

function getAvatarUrl(profile) {
  if (profile?.avatar_data_url) return profile.avatar_data_url;
  if (sb && profile?.avatar_path) {
    const { data } = sb.storage.from('avatars').getPublicUrl(profile.avatar_path);
    const ver = profile.updated_at ? encodeURIComponent(profile.updated_at) : Date.now();
    return `${data.publicUrl}?v=${ver}`;
  }
  return 'icon.png';
}

function getLocalProfiles() {
  return JSON.parse(localStorage.getItem(STORAGE_KEYS.profiles) || '{}');
}

function saveLocalProfiles(obj) {
  localStorage.setItem(STORAGE_KEYS.profiles, JSON.stringify(obj));
}

async function ensureOwnProfile() {
  if (!currentUserId) return null;

  if (sb) {
    const { data, error } = await sb
      .from('profiles')
      .select('*')
      .eq('id', currentUserId)
      .maybeSingle();

    if (!error && data) {
      profilesCache.set(data.id, data);
      return data;
    }

    const initial = {
      id: currentUserId,
      display_name: defaultDisplayName(currentUserEmail, currentUserId),
      bio: '',
      avatar_path: ''
    };
    const ins = await sb.from('profiles').insert(initial).select().maybeSingle();
    if (!ins.error && ins.data) {
      profilesCache.set(ins.data.id, ins.data);
      return ins.data;
    }
    return initial;
  }

  const localProfiles = getLocalProfiles();
  if (!localProfiles[currentUserId]) {
    localProfiles[currentUserId] = {
      id: currentUserId,
      display_name: defaultDisplayName(currentUserEmail, currentUserId),
      bio: '',
      avatar_path: '',
      avatar_data_url: '',
      updated_at: new Date().toISOString()
    };
    saveLocalProfiles(localProfiles);
  }
  profilesCache.set(currentUserId, localProfiles[currentUserId]);
  return localProfiles[currentUserId];
}

async function fetchProfilesMap(userIds = []) {
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (sb) {
    const query = sb.from('profiles').select('*');
    const { data, error } = uniqueIds.length ? await query.in('id', uniqueIds) : await query;
    if (!error && Array.isArray(data)) {
      data.forEach((p) => profilesCache.set(p.id, p));
    }
  } else {
    const localProfiles = getLocalProfiles();
    Object.values(localProfiles).forEach((p) => profilesCache.set(p.id, p));
  }
  return profilesCache;
}

function getAuthorDisplay(mod) {
  const p = mod.author_id ? profilesCache.get(mod.author_id) : null;
  return {
    name: p?.display_name || mod.author || 'Unknown',
    avatar: getAvatarUrl(p)
  };
}

function renderAuthUI() {
  const badge = document.getElementById('backendBadge');
  if (badge) badge.textContent = sb ? 'SUPABASE' : 'LOCAL';

  const me = currentUserId ? profilesCache.get(currentUserId) : null;
  const myName = me?.display_name || currentUserEmail || currentUserId;

  const uploadStatus = document.getElementById('uploadAuthStatus');
  if (uploadStatus) {
    uploadStatus.textContent = currentUserId ? `Signed in as ${myName}` : 'Signed out';
  }

  const submitBtn = document.getElementById('uploadSubmitBtn');
  if (submitBtn) {
    submitBtn.textContent = currentUserId ? 'Publish Mod' : 'Sign in to Upload';
  }

  const authBox = document.getElementById('authBox');
  if (!authBox) return;

  if (currentUserId) {
    authBox.innerHTML = `
      <button type="button" class="author-btn" id="myProfileBtn">
        <img class="avatar avatar-sm" src="${esc(getAvatarUrl(me))}" alt="" />
        <span>${esc(myName)}</span>
      </button>
      <button type="button" class="btn btn-ghost" id="outBtn">Sign out</button>
    `;
    document.getElementById('myProfileBtn')?.addEventListener('click', () => openProfileModal(currentUserId));
    document.getElementById('outBtn')?.addEventListener('click', async () => {
      if (sb) await sb.auth.signOut();
      localStorage.removeItem(STORAGE_KEYS.session);
      await setCurrentSession(null);
    });
  } else {
    authBox.innerHTML = `<button type="button" class="btn btn-ghost" id="inBtn">Sign in / Register</button>`;
    document.getElementById('inBtn')?.addEventListener('click', () => {
      document.getElementById('authModal')?.showModal();
    });
  }
}

async function setCurrentSession(session) {
  currentSession = session || null;
  currentUserId = session?.user?.id || null;
  currentUserEmail = session?.user?.email || null;

  if (currentUserId) {
    await ensureOwnProfile();
  }
  renderAuthUI();
  await renderMods();
}

async function refreshSession() {
  if (sb) {
    const { data } = await sb.auth.getSession();
    await setCurrentSession(data?.session || null);
  } else {
    const localSession = JSON.parse(localStorage.getItem(STORAGE_KEYS.session) || 'null');
    if (localSession?.email) {
      await setCurrentSession({ user: { id: localSession.id || localSession.email, email: localSession.email } });
    } else {
      await setCurrentSession(null);
    }
  }
}

if (sb) {
  sb.auth.onAuthStateChange((_event, session) => {
    void setCurrentSession(session);
  });
}

async function fetchMods() {
  lastModsError = '';

  if (sb) {
    const ordered = await sb.from('mods').select('*').order('created_at', { ascending: false });
    if (!ordered.error && Array.isArray(ordered.data)) {
      modsCache = ordered.data;
      await fetchProfilesMap(modsCache.map((m) => m.author_id));
      return modsCache;
    }

    const fallback = await sb.from('mods').select('*');
    if (!fallback.error && Array.isArray(fallback.data)) {
      modsCache = fallback.data;
      await fetchProfilesMap(modsCache.map((m) => m.author_id));
      return modsCache;
    }

    lastModsError = fallback.error?.message || ordered.error?.message || 'Failed to load mods.';
    modsCache = [];
    return [];
  }

  modsCache = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
  await fetchProfilesMap(modsCache.map((m) => m.author_id));
  return modsCache;
}

async function renderMods() {
  const q = (document.getElementById('searchInput')?.value || '').trim().toLowerCase();
  const cat = document.getElementById('categoryFilter')?.value || 'all';
  const grid = document.getElementById('modGrid');
  if (!grid) return;

  const allMods = await fetchMods();
  if (sb && lastModsError) {
    grid.innerHTML = `<p class="muted">Supabase error: ${esc(lastModsError)}</p>`;
    return;
  }

  const mods = allMods.filter((m) => {
    const authorName = getAuthorDisplay(m).name.toLowerCase();
    return (
      (cat === 'all' || m.category === cat) &&
      (!q || `${m.title || ''} ${authorName} ${m.author || ''} ${m.description || ''}`.toLowerCase().includes(q))
    );
  });

  if (!mods.length) {
    grid.innerHTML = `<p class="muted">No mods found${q || cat !== 'all' ? ' for this filter' : ''}.</p>`;
    return;
  }

  grid.innerHTML = mods.map((m) => {
    const authorInfo = getAuthorDisplay(m);
    const profileAttr = m.author_id ? `data-profile="${esc(m.author_id)}"` : '';
    return `
      <article class="card">
        <div class="card-top"><span class="pill">${esc(m.category)}</span><span class="card-meta">v${esc(m.version)}</span></div>
        <h3>${esc(m.title)}</h3>
        <p>${esc(m.description)}</p>
        <button type="button" class="author-btn" ${profileAttr}>
          <img class="avatar avatar-sm" src="${esc(authorInfo.avatar)}" alt="" />
          <span>${esc(authorInfo.name)}</span>
        </button>
        <div class="card-meta">${m.downloads || 0} downloads</div>
        <button type="button" class="btn btn-primary" data-dl="${esc(m.id)}">Download</button>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('[data-profile]').forEach((btn) => {
    btn.addEventListener('click', () => openProfileModal(btn.dataset.profile));
  });

  grid.querySelectorAll('[data-dl]').forEach((btn) => {
    btn.onclick = async () => {
      const mod = mods.find((x) => String(x.id) === btn.dataset.dl);
      if (!mod) return;

      if (sb && mod.file_path) {
        const { data } = sb.storage.from('mods').getPublicUrl(mod.file_path);
        window.open(data.publicUrl, '_blank', 'noopener');
        if (!String(mod.id).startsWith('demo-')) {
          await sb.rpc('increment_downloads', { mod_id: mod.id });
        }
      } else {
        const blob = new Blob(
          [JSON.stringify({ title: mod.title, version: mod.version, author: getAuthorDisplay(mod).name }, null, 2)],
          { type: 'application/json' }
        );
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${String(mod.title || 'mod').toLowerCase().replaceAll(/\s+/g, '_')}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
      }
      await renderMods();
    };
  });
}

async function cropAvatarTo250(file) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  const ctx = canvas.getContext('2d');

  const srcSide = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - srcSide) / 2;
  const sy = (bitmap.height - srcSide) / 2;

  ctx.clearRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
  ctx.drawImage(bitmap, sx, sy, srcSide, srcSide, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  bitmap.close();

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
  if (blob) return { blob, ext: 'webp', mime: 'image/webp' };

  const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return { blob: pngBlob, ext: 'png', mime: 'image/png' };
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function openProfileModal(userId) {
  if (!userId) return;
  await fetchProfilesMap([userId]);
  const profile = profilesCache.get(userId) || {
    id: userId,
    display_name: defaultDisplayName('', userId),
    bio: '',
    avatar_path: ''
  };

  const userMods = modsCache.filter((m) => m.author_id === userId);
  const isOwner = Boolean(currentUserId && currentUserId === userId);

  document.getElementById('profileModalTitle').textContent = isOwner ? 'My Profile' : 'Rider Profile';
  document.getElementById('profileAvatarView').src = getAvatarUrl(profile);
  document.getElementById('profileNameView').textContent = profile.display_name;
  document.getElementById('profileBioView').textContent = profile.bio || 'No bio yet.';
  document.getElementById('profileModCount').textContent = `${userMods.length} published mod${userMods.length === 1 ? '' : 's'}`;

  const form = document.getElementById('profileEditForm');
  const msg = document.getElementById('profileMsg');
  if (msg) msg.textContent = '';
  pendingAvatarBlob = null;

  if (isOwner) {
    form.classList.remove('hidden');
    form.dataset.userId = userId;
    document.getElementById('profileNameInput').value = profile.display_name || '';
    document.getElementById('profileBioInput').value = profile.bio || '';
    document.getElementById('profileAvatarInput').value = '';
    document.getElementById('avatarPreview').src = getAvatarUrl(profile);
    document.getElementById('avatarInfo').textContent = 'Max 250×250 px';
  } else {
    form.classList.add('hidden');
  }

  const modsList = document.getElementById('profileModsList');
  modsList.innerHTML = userMods.length
    ? userMods.map((m) => `
        <div class="profile-mod-item">
          <div>
            <strong>${esc(m.title)}</strong>
            <div class="card-meta">${esc(m.category)} &bull; v${esc(m.version)} &bull; ${m.downloads || 0} downloads</div>
          </div>
          <span class="pill">${esc(m.category)}</span>
        </div>
      `).join('')
    : '<p class="muted">No mods published yet.</p>';

  document.getElementById('profileModal')?.showModal();
}

onId('profileAvatarInput', 'change', async (e) => {
  const file = e.target.files?.[0];
  const info = document.getElementById('avatarInfo');
  const preview = document.getElementById('avatarPreview');
  if (!file) return;

  const processed = await cropAvatarTo250(file);
  pendingAvatarBlob = processed;
  const url = URL.createObjectURL(processed.blob);
  if (preview) preview.src = url;
  if (info) info.textContent = `250×250 px (${Math.ceil(processed.blob.size / 1024)} KB)`;
});

onId('profileEditForm', 'submit', async (e) => {
  e.preventDefault();
  if (!currentUserId) return;

  const displayName = document.getElementById('profileNameInput').value.trim().slice(0, 32);
  const bio = document.getElementById('profileBioInput').value.trim().slice(0, 200);
  const msg = document.getElementById('profileMsg');

  if (!displayName) {
    if (msg) msg.textContent = 'Display name is required.';
    return;
  }

  const updatedAt = new Date().toISOString();
  let avatarPath = profilesCache.get(currentUserId)?.avatar_path || '';
  let avatarDataUrl = profilesCache.get(currentUserId)?.avatar_data_url || '';

  if (pendingAvatarBlob) {
    if (sb) {
      avatarPath = `${currentUserId}/avatar.${pendingAvatarBlob.ext}`;
      const up = await sb.storage.from('avatars').upload(avatarPath, pendingAvatarBlob.blob, {
        upsert: true,
        contentType: pendingAvatarBlob.mime
      });
      if (up.error) {
        if (msg) msg.textContent = up.error.message;
        return;
      }
    } else {
      avatarDataUrl = await blobToDataUrl(pendingAvatarBlob.blob);
    }
  }

  if (sb) {
    const { data, error } = await sb
      .from('profiles')
      .upsert({
        id: currentUserId,
        display_name: displayName,
        bio,
        avatar_path: avatarPath,
        updated_at: updatedAt
      })
      .select()
      .single();

    if (error) {
      if (msg) msg.textContent = error.message;
      return;
    }
    profilesCache.set(currentUserId, data);
  } else {
    const localProfiles = getLocalProfiles();
    const record = {
      id: currentUserId,
      display_name: displayName,
      bio,
      avatar_path: avatarPath,
      avatar_data_url: avatarDataUrl,
      updated_at: updatedAt
    };
    localProfiles[currentUserId] = record;
    saveLocalProfiles(localProfiles);
    profilesCache.set(currentUserId, record);
  }

  pendingAvatarBlob = null;
  if (msg) msg.textContent = 'Profile saved.';
  renderAuthUI();
  await renderMods();
  await openProfileModal(currentUserId);
});

let authTab = 'login';
document.querySelectorAll('[data-auth-tab]').forEach((t) => {
  t.onclick = () => {
    authTab = t.dataset.authTab;
    document.querySelectorAll('[data-auth-tab]').forEach((x) => x.classList.toggle('active', x === t));
    const titleEl = document.getElementById('authTitle');
    if (titleEl) titleEl.textContent = authTab === 'login' ? 'Sign in' : 'Create account';
  };
});

onId('authForm', 'submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('authUser')?.value.trim() || '';
  const password = document.getElementById('authPass')?.value || '';
  const msg = document.getElementById('authMsg');

  if (sb) {
    const res = authTab === 'register'
      ? await sb.auth.signUp({ email, password })
      : await sb.auth.signInWithPassword({ email, password });
    if (res.error) {
      if (msg) msg.textContent = res.error.message;
      return;
    }
    if (authTab === 'register' && !res.data?.session) {
      if (msg) msg.textContent = 'Account created. Check your email to confirm your login.';
      return;
    }
    await setCurrentSession(res.data?.session || null);
  } else {
    const localSession = { id: email, email };
    localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(localSession));
    await setCurrentSession({ user: localSession });
  }

  if (msg) msg.textContent = '';
  document.getElementById('authModal')?.close();
});

onId('uploadForm', 'submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('uploadMsg');
  if (!currentUserId) {
    if (msg) msg.textContent = 'Sign in required.';
    document.getElementById('authModal')?.showModal();
    return;
  }

  const title = document.getElementById('modTitle')?.value.trim() || '';
  const category = document.getElementById('modCategory')?.value || 'Bikes';
  const version = document.getElementById('modVersion')?.value.trim() || '1.0.0';
  const description = document.getElementById('modDesc')?.value.trim() || '';
  const file = document.getElementById('modFile')?.files?.[0];

  if (file) {
    if (!isAllowedModFile(file)) {
      if (msg) msg.textContent = 'Unsupported file type. Use .zip, .7z, .tar.gz, .tar.xz, .js, .json, .ogg, .wav, or .glb.';
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      if (msg) msg.textContent = 'File exceeds 50 MB limit.';
      return;
    }
  }

  const profile = await ensureOwnProfile();
  const authorName = profile?.display_name || currentUserEmail || 'Rider';

  if (sb) {
    let filePath = '';
    if (file) {
      const safeName = file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
      filePath = `${currentUserId}/${Date.now()}_${safeName}`;
      const up = await sb.storage.from('mods').upload(filePath, file, { upsert: false });
      if (up.error) {
        if (msg) msg.textContent = up.error.message;
        return;
      }
    }

    const ins = await sb.from('mods').insert({
      author_id: currentUserId,
      title,
      category,
      version,
      author: authorName,
      description,
      file_path: filePath
    });
    if (ins.error) {
      if (msg) msg.textContent = ins.error.message;
      return;
    }
  } else {
    const localMods = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
    localMods.unshift({
      id: String(Date.now()),
      author_id: currentUserId,
      title,
      category,
      version,
      author: authorName,
      description,
      downloads: 0,
      file_path: ''
    });
    localStorage.setItem(STORAGE_KEYS.mods, JSON.stringify(localMods));
  }

  e.target.reset();
  const searchEl = document.getElementById('searchInput');
  const catEl = document.getElementById('categoryFilter');
  if (searchEl) searchEl.value = '';
  if (catEl) catEl.value = 'all';
  if (msg) msg.textContent = 'Published.';
  await renderMods();
});

onId('heroUploadBtn', 'click', () => {
  document.getElementById('upload')?.scrollIntoView({ behavior: 'smooth' });
});

document.querySelectorAll('[data-close]').forEach((b) => {
  b.addEventListener('click', () => {
    document.getElementById(b.dataset.close)?.close();
  });
});

onId('searchInput', 'input', renderMods);
onId('categoryFilter', 'change', renderMods);

await refreshSession();
