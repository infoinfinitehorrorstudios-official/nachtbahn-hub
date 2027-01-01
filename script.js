import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_CONFIG } from './config.js';

const STORAGE_KEYS = {
  mods: 'nb_hub_mods_v1',
  versions: 'nb_hub_versions_v1',
  profiles: 'nb_hub_profiles_v1',
  session: 'nb_hub_session_v1'
};

const MOD_CATEGORIES = [
  'Bikes',
  'Map',
  'Environment',
  'Physics',
  'ECU / Tuning',
  'Audio',
  'Liveries',
  'HUD',
  'Camera',
  'Scripts',
  'Tools',
  'Other'
];

const ALLOWED_EXT = [
  '.zip', '.7z', '.rar',
  '.tar', '.gz', '.tgz', '.xz', '.bz2', '.zst',
  '.js', '.json', '.ogg', '.wav', '.glb'
];

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_MEDIA_FILES = 6;
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const AVATAR_SIZE = 250;

const SEED_MODS = [
  {
    id: 'demo-h2r',
    author_id: 'demo-yvaine',
    title: 'Kawasaki Ninja H2R Ultimate',
    category: 'Bikes',
    categories: ['Bikes', 'ECU / Tuning'],
    version: '3.1.0',
    author: 'Yvaine',
    description: 'Open-exhaust H2R tune with ECU maps (Track, H2R, Quali).',
    repo_url: '',
    preview_media: [],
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

const PAGE = document.body.dataset.page || 'hub';

let currentUserId = null;
let currentUserEmail = null;
let profilesCache = new Map();
let modsCache = [];
let pendingAvatarBlob = null;
let previewObjectUrl = '';
let lastModsError = '';

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatInline(text) {
  return esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function renderRichText(raw) {
  const normalized = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+-\s+(?=\S)/g, '\n- ')
    .replace(/\s+(\*\*[^*]+\*\*)/g, '\n$1');

  const lines = normalized.split('\n');
  const html = [];
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) {
        html.push('</ul>');
        inList = false;
      }
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${formatInline(trimmed.replace(/^[-*]\s+/, ''))}</li>`);
    } else {
      if (inList) {
        html.push('</ul>');
        inList = false;
      }
      html.push(`<p>${formatInline(trimmed)}</p>`);
    }
  }

  if (inList) html.push('</ul>');
  return html.join('') || '<p></p>';
}

function normalizeHttpsUrl(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  try {
    const u = new URL(val);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function getModCategories(mod) {
  if (Array.isArray(mod.categories) && mod.categories.length) {
    return mod.categories.filter((c) => MOD_CATEGORIES.includes(c));
  }
  return mod.category ? [mod.category] : ['Other'];
}

function renderCategoryCheckboxes(containerId, selected = ['Bikes']) {
  const box = document.getElementById(containerId);
  if (!box) return;
  const set = new Set(selected);
  box.innerHTML = MOD_CATEGORIES.map((cat) => `
    <label class="chip-option">
      <input type="checkbox" name="${esc(containerId)}" value="${esc(cat)}" ${set.has(cat) ? 'checked' : ''} />
      <span>${esc(cat)}</span>
    </label>
  `).join('');
}

function getSelectedCategories(containerId) {
  const box = document.getElementById(containerId);
  if (!box) return ['Other'];
  const picked = [...box.querySelectorAll('input[type="checkbox"]:checked')].map((i) => i.value);
  return picked.length ? picked : ['Other'];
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

function getPreviewItems(mod) {
  if (!Array.isArray(mod.preview_media)) return [];
  return mod.preview_media
    .map((item) => {
      if (item?.url) return item;
      if (sb && item?.path) {
        const { data } = sb.storage.from('mods').getPublicUrl(item.path);
        return { ...item, url: data.publicUrl };
      }
      return null;
    })
    .filter(Boolean);
}

function getLocalProfiles() {
  return JSON.parse(localStorage.getItem(STORAGE_KEYS.profiles) || '{}');
}

function saveLocalProfiles(obj) {
  localStorage.setItem(STORAGE_KEYS.profiles, JSON.stringify(obj));
}

function getLocalVersions() {
  return JSON.parse(localStorage.getItem(STORAGE_KEYS.versions) || '{}');
}

function saveLocalVersions(obj) {
  localStorage.setItem(STORAGE_KEYS.versions, JSON.stringify(obj));
}

async function ensureOwnProfile() {
  if (!currentUserId) return null;

  if (sb) {
    const { data } = await sb.from('profiles').select('*').eq('id', currentUserId).maybeSingle();
    if (data) {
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
    const record = ins.data || initial;
    profilesCache.set(record.id, record);
    return record;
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

async function fetchMods() {
  lastModsError = '';

  if (sb) {
    const ordered = await sb.from('mods').select('*').order('created_at', { ascending: false });
    const res = ordered.error ? await sb.from('mods').select('*') : ordered;
    if (!res.error && Array.isArray(res.data)) {
      modsCache = res.data;
      await fetchProfilesMap(modsCache.map((m) => m.author_id));
      return modsCache;
    }
    lastModsError = res.error?.message || 'Failed to load mods.';
    modsCache = [];
    return [];
  }

  modsCache = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
  await fetchProfilesMap(modsCache.map((m) => m.author_id));
  return modsCache;
}

function populateUpdateModSelect() {
  const sel = document.getElementById('updateModSelect');
  if (!sel) return;

  const mine = currentUserId ? modsCache.filter((m) => m.author_id === currentUserId) : [];
  if (!mine.length) {
    sel.innerHTML = '<option value="">Sign in to manage your mods</option>';
    return;
  }

  sel.innerHTML = mine
    .map((m) => `<option value="${esc(m.id)}">${esc(m.title)} (v${esc(m.version)})</option>`)
    .join('');

  syncUpdateFormFromSelected();
}

function syncUpdateFormFromSelected() {
  const sel = document.getElementById('updateModSelect');
  if (!sel) return;
  const mod = modsCache.find((m) => String(m.id) === sel.value);
  if (!mod) return;

  document.getElementById('updateVersion').value = mod.version || '1.0.0';
  document.getElementById('updateRepoUrl').value = mod.repo_url || '';
  document.getElementById('updateDesc').value = mod.description || '';
  renderCategoryCheckboxes('updateCategories', getModCategories(mod));
}

async function triggerModDownload(mod) {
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
}

function renderPreviewStage(item) {
  const stage = document.getElementById('previewStage');
  if (!stage) return;

  if (!item) {
    stage.innerHTML = `<span class="muted">No preview image or video attached.</span>`;
    return;
  }

  if (item.type === 'video') {
    stage.innerHTML = `<video src="${esc(item.url)}" controls playsinline preload="metadata"></video>`;
  } else {
    stage.innerHTML = `<img src="${esc(item.url)}" alt="Mod preview" />`;
  }
}

function clearPreviewStage() {
  const stage = document.getElementById('previewStage');
  if (!stage) return;
  const video = stage.querySelector('video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  stage.innerHTML = '';
}

async function openPreviewModal(modId) {
  if (!modsCache.length) await fetchMods();
  const mod = modsCache.find((m) => String(m.id) === String(modId));
  if (!mod) return;

  const authorInfo = getAuthorDisplay(mod);
  const cats = getModCategories(mod);
  const media = getPreviewItems(mod);
  const safeRepo = normalizeHttpsUrl(mod.repo_url);

  document.getElementById('previewTitle').textContent = mod.title || 'Mod Preview';
  document.getElementById('previewVersion').textContent = `v${mod.version || '1.0.0'}`;
  document.getElementById('previewDesc').innerHTML = renderRichText(mod.description || '');
  document.getElementById('previewAuthorName').textContent = authorInfo.name;
  document.getElementById('previewAuthorAvatar').src = authorInfo.avatar;
  document.getElementById('previewDownloads').textContent = `${mod.downloads || 0} downloads`;

  document.getElementById('previewCategories').innerHTML = cats
    .map((c) => `<span class="pill">${esc(c)}</span>`)
    .join('');

  const thumbs = document.getElementById('previewThumbs');
  renderPreviewStage(media[0] || null);

  if (media.length > 1) {
    thumbs.innerHTML = media
      .map((item, i) => `
        <button type="button" class="preview-thumb ${i === 0 ? 'active' : ''}" data-idx="${i}">
          ${item.type === 'video' ? 'VIDEO' : `<img src="${esc(item.url)}" alt="" />`}
        </button>
      `)
      .join('');
    thumbs.querySelectorAll('[data-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        thumbs.querySelectorAll('.preview-thumb').forEach((b, j) => b.classList.toggle('active', j === idx));
        renderPreviewStage(media[idx]);
      });
    });
  } else {
    thumbs.innerHTML = '';
  }

  const authorBtn = document.getElementById('previewAuthorBtn');
  authorBtn.onclick = () => {
    clearPreviewStage();
    document.getElementById('modPreviewModal')?.close();
    if (mod.author_id) openProfileModal(mod.author_id);
  };

  const dlBtn = document.getElementById('previewDownloadBtn');
  dlBtn.onclick = async () => {
    await triggerModDownload(mod);
    if (PAGE === 'hub') await renderMods();
  };

  const verBtn = document.getElementById('previewVersionsBtn');
  verBtn.onclick = () => {
    clearPreviewStage();
    document.getElementById('modPreviewModal')?.close();
    openVersionsModal(mod.id);
  };

  const repoLink = document.getElementById('previewRepoLink');
  if (safeRepo) {
    repoLink.href = safeRepo;
    repoLink.classList.remove('hidden');
  } else {
    repoLink.classList.add('hidden');
  }

  document.getElementById('modPreviewModal')?.showModal();
}

async function openVersionsModal(modId) {
  const mod = modsCache.find((m) => String(m.id) === String(modId));
  if (!mod) return;

  document.getElementById('versionsModalTitle').textContent = `${mod.title} — Versions`;
  const repoBox = document.getElementById('versionsRepoBox');
  const safeRepo = normalizeHttpsUrl(mod.repo_url);
  repoBox.innerHTML = safeRepo
    ? `Source repo: <a href="${esc(safeRepo)}" target="_blank" rel="noopener noreferrer">${esc(safeRepo)}</a>`
    : 'No external source repository linked.';

  let versions = [];
  if (sb && !String(mod.id).startsWith('demo-')) {
    const { data } = await sb
      .from('mod_versions')
      .select('*')
      .eq('mod_id', mod.id)
      .order('created_at', { ascending: false });
    versions = Array.isArray(data) ? data : [];
  } else {
    versions = getLocalVersions()[mod.id] || [];
  }

  const list = document.getElementById('versionsList');
  list.innerHTML = `
    <div class="profile-mod-item">
      <div>
        <strong>Current: v${esc(mod.version)}</strong>
        <div class="rich-desc">${renderRichText(mod.description)}</div>
        <div class="card-meta">${mod.downloads || 0} downloads</div>
      </div>
      <button type="button" class="btn btn-primary" id="dlCurrentVersionBtn">Download</button>
    </div>
    ${versions.map((v) => `
      <div class="profile-mod-item">
        <div>
          <strong>v${esc(v.version)}</strong>
          <div class="rich-desc">${renderRichText(v.changelog || 'Previous release')}</div>
          <div class="card-meta">${v.downloads || 0} downloads</div>
        </div>
        ${v.file_path
          ? `<button type="button" class="btn btn-ghost" data-dl-ver="${esc(v.id)}" data-path="${esc(v.file_path)}">Download</button>`
          : '<span class="card-meta">Metadata only</span>'}
      </div>
    `).join('')}
  `;

  document.getElementById('dlCurrentVersionBtn')?.addEventListener('click', async () => {
    await triggerModDownload(mod);
    if (PAGE === 'hub') await renderMods();
  });

  list.querySelectorAll('[data-dl-ver]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const path = btn.dataset.path;
      const vid = btn.dataset.dlVer;
      if (sb && path) {
        const { data } = sb.storage.from('mods').getPublicUrl(path);
        window.open(data.publicUrl, '_blank', 'noopener');
        await sb.rpc('increment_version_downloads', { version_id: vid });
        await openVersionsModal(mod.id);
      }
    });
  });

  document.getElementById('versionsModal')?.showModal();
}

async function renderMods() {
  if (PAGE !== 'hub') return;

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
    const cats = getModCategories(m);
    const authorName = getAuthorDisplay(m).name.toLowerCase();
    return (
      (cat === 'all' || cats.includes(cat)) &&
      (!q || `${m.title || ''} ${cats.join(' ')} ${authorName} ${m.author || ''} ${m.description || ''}`.toLowerCase().includes(q))
    );
  });

  if (!mods.length) {
    grid.innerHTML = `<p class="muted">No mods found${q || cat !== 'all' ? ' for this filter' : ''}.</p>`;
    return;
  }

  grid.innerHTML = mods.map((m) => {
    const cats = getModCategories(m);
    const authorInfo = getAuthorDisplay(m);
    const profileAttr = m.author_id ? `data-profile="${esc(m.author_id)}"` : '';
    const safeRepo = normalizeHttpsUrl(m.repo_url);
    const media = getPreviewItems(m);
    const cover = media.find((item) => item.type === 'image') || media[0];
    const coverHtml = cover
      ? cover.type === 'video'
        ? `<div class="card-cover card-actions" style="justify-content:center;align-items:center;"><span class="pill">VIDEO PREVIEW</span></div>`
        : `<img class="card-cover" src="${esc(cover.url)}" alt="${esc(m.title)}" loading="lazy" />`
      : '';

    return `
      <article class="card" id="mod-${esc(m.id)}" data-mod-id="${esc(m.id)}">
        ${coverHtml}
        <div class="card-top">
          <div class="chip-row">${cats.map((c) => `<span class="pill">${esc(c)}</span>`).join('')}</div>
          <span class="card-meta">v${esc(m.version)}</span>
        </div>
        <h3>${esc(m.title)}</h3>
        <div class="rich-desc">${renderRichText(m.description)}</div>
        <button type="button" class="author-btn" ${profileAttr}>
          <img class="avatar avatar-sm" src="${esc(authorInfo.avatar)}" alt="" />
          <span>${esc(authorInfo.name)}</span>
        </button>
        <div class="card-meta">${m.downloads || 0} downloads</div>
        <div class="card-actions">
          <button type="button" class="btn btn-primary" data-dl="${esc(m.id)}">Download</button>
          <button type="button" class="btn btn-ghost" data-ver="${esc(m.id)}">Versions</button>
          ${safeRepo ? `<a class="btn btn-ghost" href="${esc(safeRepo)}" target="_blank" rel="noopener noreferrer">Source</a>` : ''}
        </div>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('.card[data-mod-id]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      void openPreviewModal(card.dataset.modId);
    });
  });

  grid.querySelectorAll('[data-profile]').forEach((btn) => {
    btn.addEventListener('click', () => openProfileModal(btn.dataset.profile));
  });

  grid.querySelectorAll('[data-ver]').forEach((btn) => {
    btn.addEventListener('click', () => openVersionsModal(btn.dataset.ver));
  });

  grid.querySelectorAll('[data-dl]').forEach((btn) => {
    btn.onclick = async () => {
      const mod = mods.find((x) => String(x.id) === btn.dataset.dl);
      if (!mod) return;
      await triggerModDownload(mod);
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
  const side = Math.min(bitmap.width, bitmap.height);
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  bitmap.close();

  const webp = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.86));
  if (webp) return { blob: webp, ext: 'webp', mime: 'image/webp' };
  const png = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  return { blob: png, ext: 'png', mime: 'image/png' };
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function uploadPreviewMedia(fileList) {
  const files = [...(fileList || [])].slice(0, MAX_MEDIA_FILES);
  const items = [];

  for (const file of files) {
    const isImg = file.type.startsWith('image/');
    const isVid = file.type.startsWith('video/');
    if (!isImg && !isVid) continue;
    if (file.size > MAX_MEDIA_BYTES) continue;

    if (sb) {
      const safeName = file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${currentUserId}/media/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`;
      const up = await sb.storage.from('mods').upload(path, file, { upsert: false });
      if (!up.error) {
        items.push({ path, type: isVid ? 'video' : 'image', mime: file.type });
      }
    } else if (isImg) {
      const url = await blobToDataUrl(file);
      items.push({ url, type: 'image', mime: file.type });
    }
  }
  return items;
}

async function openProfileModal(userId) {
  if (!userId) return;
  if (!modsCache.length) await fetchMods();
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
        <button type="button" class="profile-mod-item profile-mod-btn" data-open-mod="${esc(m.id)}">
          <div>
            <strong>${esc(m.title)}</strong>
            <div class="card-meta">${esc(getModCategories(m).join(', '))} &bull; v${esc(m.version)} &bull; ${m.downloads || 0} downloads</div>
          </div>
          <span class="pill">Preview</span>
        </button>
      `).join('')
    : '<p class="muted">No mods published yet.</p>';

  modsList.querySelectorAll('[data-open-mod]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const modId = btn.dataset.openMod;
      document.getElementById('profileModal')?.close();
      if (PAGE !== 'hub') {
        window.location.href = `index.html#preview-${encodeURIComponent(modId)}`;
        return;
      }
      const target = document.getElementById(`mod-${modId}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('card-highlight');
        setTimeout(() => target.classList.remove('card-highlight'), 1600);
      }
      await openPreviewModal(modId);
    });
  });

  document.getElementById('profileModal')?.showModal();
}

async function setCurrentSession(session) {
  currentUserId = session?.user?.id || null;
  currentUserEmail = session?.user?.email || null;

  if (currentUserId) await ensureOwnProfile();
  renderAuthUI();
  if (PAGE === 'hub') {
    await renderMods();
  } else {
    await fetchMods();
    populateUpdateModSelect();
  }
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

onId('profileAvatarInput', 'change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const processed = await cropAvatarTo250(file);
    pendingAvatarBlob = processed;
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = URL.createObjectURL(processed.blob);
    document.getElementById('avatarPreview').src = previewObjectUrl;
    document.getElementById('avatarInfo').textContent = `250×250 px (${Math.ceil(processed.blob.size / 1024)} KB)`;
  } catch {
    document.getElementById('profileMsg').textContent = 'Could not read image file.';
  }
});

onId('profileEditForm', 'submit', async (e) => {
  e.preventDefault();
  if (!currentUserId) return;

  const displayName = document.getElementById('profileNameInput').value.trim().slice(0, 32);
  const bio = document.getElementById('profileBioInput').value.trim().slice(0, 200);
  const msg = document.getElementById('profileMsg');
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
        msg.textContent = up.error.message;
        return;
      }
    } else {
      avatarDataUrl = await blobToDataUrl(pendingAvatarBlob.blob);
    }
  }

  if (sb) {
    const { data, error } = await sb
      .from('profiles')
      .upsert({ id: currentUserId, display_name: displayName, bio, avatar_path: avatarPath, updated_at: updatedAt })
      .select()
      .single();
    if (error) {
      msg.textContent = error.message;
      return;
    }
    profilesCache.set(currentUserId, data);
  } else {
    const localProfiles = getLocalProfiles();
    const record = { id: currentUserId, display_name: displayName, bio, avatar_path: avatarPath, avatar_data_url: avatarDataUrl, updated_at: updatedAt };
    localProfiles[currentUserId] = record;
    saveLocalProfiles(localProfiles);
    profilesCache.set(currentUserId, record);
  }

  pendingAvatarBlob = null;
  msg.textContent = 'Profile saved.';
  renderAuthUI();
  if (PAGE === 'hub') await renderMods();
  await openProfileModal(currentUserId);
});

let authTab = 'login';
document.querySelectorAll('[data-auth-tab]').forEach((t) => {
  t.onclick = () => {
    authTab = t.dataset.authTab;
    document.querySelectorAll('[data-auth-tab]').forEach((x) => x.classList.toggle('active', x === t));
    document.getElementById('authTitle').textContent = authTab === 'login' ? 'Sign in' : 'Create account';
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
      msg.textContent = res.error.message;
      return;
    }
    if (authTab === 'register' && !res.data?.session) {
      msg.textContent = 'Account created. Check your email to confirm your login.';
      return;
    }
    await setCurrentSession(res.data?.session || null);
  } else {
    const localSession = { id: email, email };
    localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(localSession));
    await setCurrentSession({ user: localSession });
  }

  msg.textContent = '';
  document.getElementById('authModal')?.close();
});

onId('uploadForm', 'submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('uploadMsg');
  if (!currentUserId) {
    msg.textContent = 'Sign in required.';
    document.getElementById('authModal')?.showModal();
    return;
  }

  const title = document.getElementById('modTitle').value.trim();
  const version = document.getElementById('modVersion').value.trim() || '1.0.0';
  const rawRepo = document.getElementById('modRepoUrl').value.trim();
  const repoUrl = normalizeHttpsUrl(rawRepo);
  if (rawRepo && !repoUrl) {
    msg.textContent = 'Repository URL must start with https://.';
    return;
  }

  const categories = getSelectedCategories('uploadCategories');
  const description = document.getElementById('modDesc').value.trim();
  const file = document.getElementById('modFile')?.files?.[0];
  const mediaFiles = document.getElementById('modMedia')?.files;

  if (file && (!isAllowedModFile(file) || file.size > MAX_FILE_BYTES)) {
    msg.textContent = 'Invalid file type or exceeds 50 MB limit.';
    return;
  }

  const profile = await ensureOwnProfile();
  const authorName = profile?.display_name || currentUserEmail || 'Rider';
  const previewMedia = await uploadPreviewMedia(mediaFiles);

  if (sb) {
    let filePath = '';
    if (file) {
      const safeName = file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
      filePath = `${currentUserId}/${Date.now()}_${safeName}`;
      const up = await sb.storage.from('mods').upload(filePath, file, { upsert: false });
      if (up.error) {
        msg.textContent = up.error.message;
        return;
      }
    }

    const ins = await sb.from('mods').insert({
      author_id: currentUserId,
      title,
      category: categories[0],
      categories,
      version,
      author: authorName,
      description,
      repo_url: repoUrl,
      preview_media: previewMedia,
      file_path: filePath
    });
    if (ins.error) {
      msg.textContent = ins.error.message;
      return;
    }
  } else {
    const localMods = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
    localMods.unshift({
      id: String(Date.now()),
      author_id: currentUserId,
      title,
      category: categories[0],
      categories,
      version,
      author: authorName,
      description,
      repo_url: repoUrl,
      preview_media: previewMedia,
      downloads: 0,
      file_path: ''
    });
    localStorage.setItem(STORAGE_KEYS.mods, JSON.stringify(localMods));
  }

  e.target.reset();
  renderCategoryCheckboxes('uploadCategories', ['Bikes']);
  msg.textContent = 'Published.';
  await fetchMods();
  populateUpdateModSelect();
});

onId('updateModSelect', 'change', syncUpdateFormFromSelected);

onId('updateModForm', 'submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('updateMsg');
  if (!currentUserId) {
    msg.textContent = 'Sign in required.';
    document.getElementById('authModal')?.showModal();
    return;
  }

  const mode = e.submitter?.dataset?.mode || 'release';
  const createHistory = mode === 'release';

  const modId = document.getElementById('updateModSelect').value;
  const mod = modsCache.find((m) => String(m.id) === modId);
  if (!mod || mod.author_id !== currentUserId) {
    msg.textContent = 'Select one of your own mods (missing author_id?).';
    return;
  }

  const newVersion = document.getElementById('updateVersion').value.trim() || mod.version;
  const rawRepo = document.getElementById('updateRepoUrl').value.trim();
  const repoUrl = normalizeHttpsUrl(rawRepo);
  if (rawRepo && !repoUrl) {
    msg.textContent = 'Repository URL must start with https://.';
    return;
  }

  const categories = getSelectedCategories('updateCategories');
  const description = document.getElementById('updateDesc').value.trim();
  const file = document.getElementById('updateFile')?.files?.[0];
  const addedMedia = await uploadPreviewMedia(document.getElementById('updateMedia')?.files);
  const existingMedia = Array.isArray(mod.preview_media) ? mod.preview_media : [];
  const mergedMedia = [...existingMedia, ...addedMedia].slice(0, MAX_MEDIA_FILES);

  if (file && (!isAllowedModFile(file) || file.size > MAX_FILE_BYTES)) {
    msg.textContent = 'Invalid file type or exceeds 50 MB limit.';
    return;
  }

  let newFilePath = mod.file_path || '';
  if (sb && file) {
    const safeName = file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
    newFilePath = `${currentUserId}/${Date.now()}_${safeName}`;
    const up = await sb.storage.from('mods').upload(newFilePath, file, { upsert: false });
    if (up.error) {
      msg.textContent = up.error.message;
      return;
    }
  }

  if (sb) {
    if (createHistory && (mod.version !== newVersion || mod.file_path)) {
      const hist = await sb.from('mod_versions').insert({
        mod_id: mod.id,
        version: mod.version,
        changelog: mod.description || '',
        file_path: mod.file_path || '',
        downloads: mod.downloads || 0
      });
      if (hist.error) {
        msg.textContent = `History error: ${hist.error.message}`;
        return;
      }
    }

    const upd = await sb
      .from('mods')
      .update({
        version: newVersion,
        category: categories[0],
        categories,
        description,
        repo_url: repoUrl,
        preview_media: mergedMedia,
        file_path: newFilePath,
        updated_at: new Date().toISOString()
      })
      .eq('id', mod.id)
      .eq('author_id', currentUserId);

    if (upd.error) {
      msg.textContent = upd.error.message;
      return;
    }
  } else {
    if (createHistory) {
      const allVersions = getLocalVersions();
      allVersions[mod.id] = allVersions[mod.id] || [];
      allVersions[mod.id].unshift({
        id: String(Date.now()),
        version: mod.version,
        changelog: mod.description,
        file_path: '',
        downloads: mod.downloads || 0
      });
      saveLocalVersions(allVersions);
    }

    const localMods = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
    const idx = localMods.findIndex((x) => String(x.id) === String(mod.id));
    if (idx >= 0) {
      localMods[idx] = {
        ...localMods[idx],
        version: newVersion,
        category: categories[0],
        categories,
        description,
        repo_url: repoUrl,
        preview_media: mergedMedia
      };
      localStorage.setItem(STORAGE_KEYS.mods, JSON.stringify(localMods));
    }
  }

  msg.textContent = createHistory
    ? `Updated to v${newVersion}. Previous version kept in history.`
    : `Saved changes to v${newVersion} (no new version created).`;
  await fetchMods();
  populateUpdateModSelect();
});

document.querySelectorAll('[data-close]').forEach((b) => {
  b.addEventListener('click', () => {
    const dialogId = b.dataset.close;
    if (dialogId === 'modPreviewModal') clearPreviewStage();
    document.getElementById(dialogId)?.close();
  });
});

document.getElementById('modPreviewModal')?.addEventListener('cancel', clearPreviewStage);

onId('searchInput', 'input', renderMods);
onId('categoryFilter', 'change', renderMods);

renderCategoryCheckboxes('uploadCategories', ['Bikes']);
renderCategoryCheckboxes('updateCategories', ['Bikes']);

await refreshSession();
if (PAGE === 'hub' && window.location.hash) {
  if (window.location.hash.startsWith('#preview-')) {
    const id = decodeURIComponent(window.location.hash.slice('#preview-'.length));
    await openPreviewModal(id);
  } else if (window.location.hash.startsWith('#mod-')) {
    document.querySelector(window.location.hash)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}
