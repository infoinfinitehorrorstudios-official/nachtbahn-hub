import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_CONFIG } from './config.js';

const STORAGE_KEYS = {
  mods: 'nb_hub_mods_v1',
  versions: 'nb_hub_versions_v1',
  profiles: 'nb_hub_profiles_v1',
  session: 'nb_hub_session_v1'
};

const MOD_CATEGORIES = [
  'Bikes', 'Map', 'Environment', 'Physics', 'ECU / Tuning',
  'Audio', 'Liveries', 'HUD', 'Camera', 'Scripts', 'Tools', 'Other'
];

const MOD_STATUSES = {
  active: { label: 'Active', css: 'status-active', note: null },
  wip: { label: 'WIP', css: 'status-wip', note: 'Work in progress — expect bugs or breaking changes.' },
  deprecated: { label: 'Deprecated', css: 'status-deprecated', note: 'Deprecated — use with caution.' },
  archived: { label: 'Archived', css: 'status-archived', note: 'Archived — no further updates planned.' },
  discontinued: { label: 'Discontinued', css: 'status-discontinued', note: 'Discontinued — no longer maintained.' }
};

const ALLOWED_EXT = [
  '.zip', '.7z', '.rar', '.tar', '.gz', '.tgz', '.xz', '.bz2', '.zst',
  '.js', '.json', '.ogg', '.wav', '.glb'
];

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_MEDIA_FILES = 6;
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const IMAGE_AUTO_ADVANCE_MS = 5000;
const AVATAR_SIZE = 250;

const SEED_MODS = [
  {
    id: 'demo-h2r',
    author_id: 'demo-yvaine',
    title: 'Kawasaki Ninja H2R Ultimate',
    category: 'Bikes',
    categories: ['Bikes', 'ECU / Tuning'],
    status: 'active',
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

// Preview carousel state
let previewItems = [];
let previewIndex = 0;
let imageTimerId = null;
let previewHoverPaused = false;

// Upload & Edit media queues (max 6 total each)
let uploadMediaQueue = [];
let updateMediaQueue = [];

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function normalizeStatus(status) {
  return Object.prototype.hasOwnProperty.call(MOD_STATUSES, status) ? status : 'active';
}

function renderStatusBadge(status) {
  const key = normalizeStatus(status);
  const cfg = MOD_STATUSES[key];
  return `<span class="status-pill ${cfg.css}" data-status="${esc(key)}">${esc(cfg.label)}</span>`;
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
      if (inList) { html.push('</ul>'); inList = false; }
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      if (!inList) { html.push('<ul>'); inList = true; }
      html.push(`<li>${formatInline(trimmed.replace(/^[-*]\s+/, ''))}</li>`);
    } else {
      if (inList) { html.push('</ul>'); inList = false; }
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

function detectMediaType(item, fileName = '') {
  if (item?.type === 'video' || item?.type === 'image') return item.type;
  const src = `${item?.path || ''} ${item?.url || ''} ${fileName}`.toLowerCase();
  if (/\.(mp4|webm|mov|m4v)(\?|#|$)/.test(src)) return 'video';
  if (String(item?.mime || '').startsWith('video/')) return 'video';
  return 'image';
}

function getPreviewItems(mod) {
  if (!Array.isArray(mod.preview_media)) return [];
  return mod.preview_media
    .map((item) => {
      if (item?.url) return { ...item, type: detectMediaType(item) };
      if (sb && item?.path) {
        const { data } = sb.storage.from('mods').getPublicUrl(item.path);
        return { ...item, url: data.publicUrl, type: detectMediaType(item) };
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

function canManageMod(mod) {
  if (!mod) return false;
  if (!sb) return Boolean(currentUserId && mod.author_id === currentUserId);
  return Boolean(currentUserId && mod.author_id && mod.author_id === currentUserId);
}

async function ensureOwnProfile() {
  if (!currentUserId) return null;
  if (sb) {
    const { data } = await sb.from('profiles').select('*').eq('id', currentUserId).maybeSingle();
    if (data) { profilesCache.set(data.id, data); return data; }
    const initial = { id: currentUserId, display_name: defaultDisplayName(currentUserEmail, currentUserId), bio: '', avatar_path: '' };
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
      bio: '', avatar_path: '', avatar_data_url: '', updated_at: new Date().toISOString()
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
    if (!error && Array.isArray(data)) data.forEach((p) => profilesCache.set(p.id, p));
  } else {
    Object.values(getLocalProfiles()).forEach((p) => profilesCache.set(p.id, p));
  }
  return profilesCache;
}

function getAuthorDisplay(mod) {
  const p = mod.author_id ? profilesCache.get(mod.author_id) : null;
  return { name: p?.display_name || mod.author || 'Unknown', avatar: getAvatarUrl(p) };
}

function renderAuthUI() {
  const badge = document.getElementById('backendBadge');
  if (badge) badge.textContent = sb ? 'SUPABASE' : 'LOCAL';

  const me = currentUserId ? profilesCache.get(currentUserId) : null;
  const myName = me?.display_name || currentUserEmail || currentUserId;

  const uploadStatus = document.getElementById('uploadAuthStatus');
  if (uploadStatus) uploadStatus.textContent = currentUserId ? `Signed in as ${myName}` : 'Signed out';

  const submitBtn = document.getElementById('uploadSubmitBtn');
  if (submitBtn) submitBtn.textContent = currentUserId ? 'Publish Mod' : 'Sign in to Upload';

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

async function deleteModCompletely(mod) {
  if (!mod) throw new Error('Mod not found.');
  if (!canManageMod(mod)) throw new Error('Only the author can delete this mod.');

  if (!sb) {
    const localMods = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
    localStorage.setItem(
      STORAGE_KEYS.mods,
      JSON.stringify(localMods.filter((m) => String(m.id) !== String(mod.id)))
    );
    const versions = getLocalVersions();
    delete versions[String(mod.id)];
    saveLocalVersions(versions);
    return;
  }

  const paths = new Set();
  if (mod.file_path) paths.add(mod.file_path);
  if (Array.isArray(mod.preview_media)) {
    for (const item of mod.preview_media) {
      if (item?.path) paths.add(item.path);
    }
  }

  if (!String(mod.id).startsWith('demo-')) {
    const { data: vers } = await sb.from('mod_versions').select('file_path').eq('mod_id', mod.id);
    if (Array.isArray(vers)) {
      for (const v of vers) {
        if (v?.file_path) paths.add(v.file_path);
      }
    }
  }

  const { error } = await sb.from('mods').delete().eq('id', mod.id).eq('author_id', currentUserId);
  if (error) throw error;

  if (paths.size > 0) {
    await sb.storage.from('mods').remove([...paths]);
  }
}

function renderMediaManageList(containerId, queueRef, onChanged) {
  const box = document.getElementById(containerId);
  if (!box) return;
  const items = queueRef();

  if (!items.length) {
    box.innerHTML = `<span class="card-meta">0 / ${MAX_MEDIA_FILES} preview files</span>`;
    return;
  }

  box.innerHTML = items.map((item, idx) => {
    const isVid = detectMediaType(item) === 'video';
    const mediaHtml = isVid
      ? `<video src="${esc(item.url)}" muted playsinline preload="metadata"></video>`
      : `<img src="${esc(item.url)}" alt="Preview ${idx + 1}" />`;
    return `
      <div class="media-manage-card">
        ${mediaHtml}
        <div class="media-manage-actions">
          <span class="pill">${isVid ? 'VIDEO' : 'IMAGE'} #${idx + 1}</span>
          <button type="button" class="btn btn-ghost" data-rm-idx="${idx}" style="padding:4px 8px;font-size:12px;">Remove</button>
        </div>
      </div>
    `;
  }).join('');

  box.querySelectorAll('[data-rm-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.rmIdx);
      const next = queueRef().filter((_, i) => i !== idx);
      onChanged(next);
    });
  });
}

function populateUpdateModSelect(preferredId = '') {
  const sel = document.getElementById('updateModSelect');
  if (!sel) return;

  const mine = currentUserId ? modsCache.filter((m) => m.author_id === currentUserId) : [];
  if (!mine.length) {
    sel.innerHTML = '<option value="">Sign in to manage your mods</option>';
    updateMediaQueue = [];
    renderMediaManageList('updateMediaList', () => updateMediaQueue, (next) => {
      updateMediaQueue = next;
    });
    return;
  }

  sel.innerHTML = mine
    .map((m) => `<option value="${esc(m.id)}">${esc(m.title)} (v${esc(m.version)})</option>`)
    .join('');

  if (preferredId && mine.some((m) => String(m.id) === String(preferredId))) {
    sel.value = String(preferredId);
  }

  syncUpdateFormFromSelected();
}

function syncUpdateFormFromSelected() {
  const sel = document.getElementById('updateModSelect');
  if (!sel) return;
  const mod = modsCache.find((m) => String(m.id) === sel.value);
  if (!mod) return;

  document.getElementById('updateVersion').value = mod.version || '1.0.0';
  document.getElementById('updateStatus').value = normalizeStatus(mod.status);
  document.getElementById('updateRepoUrl').value = mod.repo_url || '';
  document.getElementById('updateDesc').value = mod.description || '';
  renderCategoryCheckboxes('updateCategories', getModCategories(mod));

  updateMediaQueue = getPreviewItems(mod);
  const rerenderUpdate = (next) => {
    updateMediaQueue = next;
    renderMediaManageList('updateMediaList', () => updateMediaQueue, rerenderUpdate);
  };
  rerenderUpdate(updateMediaQueue);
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
      [JSON.stringify({ title: mod.title, version: mod.version, status: normalizeStatus(mod.status), author: getAuthorDisplay(mod).name }, null, 2)],
      { type: 'application/json' }
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${String(mod.title || 'mod').toLowerCase().replaceAll(/\s+/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
}

function clearImageAutoTimer() {
  if (imageTimerId) {
    clearTimeout(imageTimerId);
    imageTimerId = null;
  }
}

function clearPreviewStage() {
  clearImageAutoTimer();
  const stage = document.getElementById('previewStage');
  if (!stage) return;
  const video = stage.querySelector('video');
  if (video) {
    video.onended = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  stage.innerHTML = '';
}

function stepPreview(delta) {
  if (previewItems.length <= 1) return;
  previewIndex = (previewIndex + delta + previewItems.length) % previewItems.length;
  renderPreviewSlide();
}

function scheduleAutoAdvance(item) {
  clearImageAutoTimer();
  if (previewItems.length <= 1 || previewHoverPaused) return;
  if (item.type === 'image') {
    imageTimerId = setTimeout(() => stepPreview(1), IMAGE_AUTO_ADVANCE_MS);
  }
}

function renderPreviewSlide() {
  const stage = document.getElementById('previewStage');
  const thumbs = document.getElementById('previewThumbs');
  if (!stage || !thumbs) return;

  clearImageAutoTimer();
  const item = previewItems[previewIndex];

  if (!item) {
    stage.innerHTML = `<span class="muted">No preview image or video attached.</span>`;
    thumbs.innerHTML = '';
    return;
  }

  const navHtml = previewItems.length > 1
    ? `
      <button type="button" class="preview-nav-btn preview-nav-prev" id="previewPrevBtn" aria-label="Previous preview">&lsaquo;</button>
      <button type="button" class="preview-nav-btn preview-nav-next" id="previewNextBtn" aria-label="Next preview">&rsaquo;</button>
    `
    : '';

  if (item.type === 'video') {
    stage.innerHTML = `
      ${navHtml}
      <video id="previewVideoEl" src="${esc(item.url)}" controls autoplay muted playsinline preload="metadata"></video>
    `;
    const vid = document.getElementById('previewVideoEl');
    if (vid) {
      vid.onended = () => {
        if (previewItems.length > 1) stepPreview(1);
      };
      void vid.play().catch(() => {});
    }
  } else {
    stage.innerHTML = `
      ${navHtml}
      <img src="${esc(item.url)}" alt="Mod preview ${previewIndex + 1}" />
    `;
    scheduleAutoAdvance(item);
  }

  document.getElementById('previewPrevBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stepPreview(-1);
  });
  document.getElementById('previewNextBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    stepPreview(1);
  });

  if (previewItems.length > 1) {
    thumbs.innerHTML = previewItems.map((it, i) => `
      <button type="button" class="preview-thumb ${i === previewIndex ? 'active' : ''}" data-idx="${i}">
        ${it.type === 'video' ? 'VIDEO' : `<img src="${esc(it.url)}" alt="" />`}
      </button>
    `).join('');
    thumbs.querySelectorAll('[data-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        previewIndex = Number(btn.dataset.idx);
        renderPreviewSlide();
      });
    });
  } else {
    thumbs.innerHTML = '';
  }
}

async function openPreviewModal(modId) {
  if (!modsCache.length) await fetchMods();
  const mod = modsCache.find((m) => String(m.id) === String(modId));
  if (!mod) return;

  const authorInfo = getAuthorDisplay(mod);
  const cats = getModCategories(mod);
  const statusKey = normalizeStatus(mod.status);
  const statusCfg = MOD_STATUSES[statusKey];
  const safeRepo = normalizeHttpsUrl(mod.repo_url);

  previewItems = getPreviewItems(mod);
  previewIndex = 0;
  previewHoverPaused = false;

  document.getElementById('previewTitle').textContent = mod.title || 'Mod Preview';
  document.getElementById('previewVersion').textContent = `v${mod.version || '1.0.0'}`;
  const badgeEl = document.getElementById('previewStatusBadge');
  if (badgeEl) badgeEl.innerHTML = renderStatusBadge(statusKey);

  const bannerEl = document.getElementById('previewStatusBanner');
  if (bannerEl) {
    if (statusCfg.note) {
      bannerEl.textContent = statusCfg.note;
      bannerEl.classList.remove('hidden');
    } else {
      bannerEl.classList.add('hidden');
    }
  }

  document.getElementById('previewDesc').innerHTML = renderRichText(mod.description || '');
  document.getElementById('previewAuthorName').textContent = authorInfo.name;
  document.getElementById('previewAuthorAvatar').src = authorInfo.avatar;
  document.getElementById('previewDownloads').textContent = `${mod.downloads || 0} downloads`;
  document.getElementById('previewCategories').innerHTML = cats.map((c) => `<span class="pill">${esc(c)}</span>`).join('');

  const stage = document.getElementById('previewStage');
  stage.onmouseenter = () => {
    previewHoverPaused = true;
    clearImageAutoTimer();
  };
  stage.onmouseleave = () => {
    previewHoverPaused = false;
    scheduleAutoAdvance(previewItems[previewIndex]);
  };

  renderPreviewSlide();

  document.getElementById('previewAuthorBtn').onclick = () => {
    clearPreviewStage();
    document.getElementById('modPreviewModal')?.close();
    if (mod.author_id) openProfileModal(mod.author_id);
  };

  document.getElementById('previewDownloadBtn').onclick = async () => {
    await triggerModDownload(mod);
    if (PAGE === 'hub') await renderMods();
  };

  document.getElementById('previewVersionsBtn').onclick = () => {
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

  const editLink = document.getElementById('previewEditLink');
  const deleteBtn = document.getElementById('previewDeleteBtn');
  const canManage = canManageMod(mod);

  if (editLink) {
    editLink.href = `upload.html?edit=${encodeURIComponent(mod.id)}`;
    editLink.classList.toggle('hidden', !canManage);
  }
  if (deleteBtn) {
    deleteBtn.classList.toggle('hidden', !canManage);
    deleteBtn.disabled = false;
    deleteBtn.onclick = async () => {
      if (!confirm(`Delete "${mod.title}" permanently?`)) return;
      deleteBtn.disabled = true;
      try {
        await deleteModCompletely(mod);
        clearPreviewStage();
        document.getElementById('modPreviewModal')?.close();
        if (PAGE === 'hub') await renderMods();
      } catch (err) {
        alert(`Delete failed: ${err.message}`);
        deleteBtn.disabled = false;
      }
    };
  }

  document.getElementById('modPreviewModal')?.showModal();
}

document.addEventListener('keydown', (e) => {
  const dlg = document.getElementById('modPreviewModal');
  if (!dlg?.open) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); stepPreview(-1); }
  if (e.key === 'ArrowRight') { e.preventDefault(); stepPreview(1); }
});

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
    const { data } = await sb.from('mod_versions').select('*').eq('mod_id', mod.id).order('created_at', { ascending: false });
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
  const st = document.getElementById('statusFilter')?.value || 'all';
  const grid = document.getElementById('modGrid');
  if (!grid) return;

  const allMods = await fetchMods();
  if (sb && lastModsError) {
    grid.innerHTML = `<p class="muted">Supabase error: ${esc(lastModsError)}</p>`;
    return;
  }

  const mods = allMods.filter((m) => {
    const cats = getModCategories(m);
    const statusKey = normalizeStatus(m.status);
    const authorName = getAuthorDisplay(m).name.toLowerCase();
    return (
      (cat === 'all' || cats.includes(cat)) &&
      (st === 'all' || statusKey === st) &&
      (!q || `${m.title || ''} ${cats.join(' ')} ${statusKey} ${authorName} ${m.author || ''} ${m.description || ''}`.toLowerCase().includes(q))
    );
  });

  if (!mods.length) {
    grid.innerHTML = `<p class="muted">No mods found${q || cat !== 'all' || st !== 'all' ? ' for this filter' : ''}.</p>`;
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
        ? `<video class="card-cover" src="${esc(cover.url)}" muted playsinline preload="metadata"></video>`
        : `<img class="card-cover" src="${esc(cover.url)}" alt="${esc(m.title)}" loading="lazy" />`
      : '';

    return `
      <article class="card" id="mod-${esc(m.id)}" data-mod-id="${esc(m.id)}">
        ${coverHtml}
        <div class="card-top">
          <div class="chip-row">
            ${renderStatusBadge(m.status)}
            ${cats.map((c) => `<span class="pill">${esc(c)}</span>`).join('')}
          </div>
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
  grid.querySelectorAll('[data-profile]').forEach((btn) => btn.addEventListener('click', () => openProfileModal(btn.dataset.profile)));
  grid.querySelectorAll('[data-ver]').forEach((btn) => btn.addEventListener('click', () => openVersionsModal(btn.dataset.ver)));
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

async function uploadSinglePreviewFile(file, msgEl) {
  const isImg = file.type.startsWith('image/');
  const isVid = file.type.startsWith('video/');
  if (!isImg && !isVid) {
    if (msgEl) msgEl.textContent = 'Only PNG, JPG, WebP, MP4, or WebM are allowed.';
    return null;
  }
  if (file.size > MAX_MEDIA_BYTES) {
    if (msgEl) msgEl.textContent = 'Preview file exceeds 25 MB limit.';
    return null;
  }

  if (sb) {
    if (!currentUserId) {
      if (msgEl) msgEl.textContent = 'Sign in first to upload preview media.';
      return null;
    }
    const safeName = file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
    const path = `${currentUserId}/media/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`;
    const up = await sb.storage.from('mods').upload(path, file, {
      upsert: false,
      contentType: file.type || (isVid ? 'video/mp4' : 'image/png')
    });
    if (up.error) {
      if (msgEl) msgEl.textContent = `Preview upload failed: ${up.error.message}`;
      return null;
    }
    const { data } = sb.storage.from('mods').getPublicUrl(path);
    return { path, url: data.publicUrl, type: isVid ? 'video' : 'image', mime: file.type };
  }

  const url = await blobToDataUrl(file);
  return { url, type: isVid ? 'video' : 'image', mime: file.type };
}

function bindSingleMediaInput(inputId, queueRefGetter, queueRefSetter, listId, msgId) {
  onId(inputId, 'change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const msgEl = document.getElementById(msgId);
    const current = queueRefGetter();
    if (current.length >= MAX_MEDIA_FILES) {
      if (msgEl) msgEl.textContent = `Maximum of ${MAX_MEDIA_FILES} preview files reached.`;
      return;
    }

    const uploaded = await uploadSinglePreviewFile(file, msgEl);
    if (!uploaded) return;

    const next = [...current, uploaded].slice(0, MAX_MEDIA_FILES);
    queueRefSetter(next);
    if (msgEl) msgEl.textContent = '';

    const rerender = (updated) => {
      queueRefSetter(updated);
      renderMediaManageList(listId, queueRefGetter, rerender);
    };
    rerender(next);
  });
}

bindSingleMediaInput(
  'modMedia',
  () => uploadMediaQueue,
  (v) => { uploadMediaQueue = v; },
  'uploadMediaList',
  'uploadMsg'
);

bindSingleMediaInput(
  'updateMedia',
  () => updateMediaQueue,
  (v) => { updateMediaQueue = v; },
  'updateMediaList',
  'updateMsg'
);

async function openProfileModal(userId) {
  if (!userId) return;
  if (!modsCache.length) await fetchMods();
  await fetchProfilesMap([userId]);

  const profile = profilesCache.get(userId) || { id: userId, display_name: defaultDisplayName('', userId), bio: '', avatar_path: '' };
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
      if (PAGE !== 'hub') { window.location.href = `index.html#preview-${encodeURIComponent(modId)}`; return; }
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
    const editParam = new URLSearchParams(window.location.search).get('edit') || '';
    populateUpdateModSelect(editParam);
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
  sb.auth.onAuthStateChange((_event, session) => { void setCurrentSession(session); });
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
      const up = await sb.storage.from('avatars').upload(avatarPath, pendingAvatarBlob.blob, { upsert: true, contentType: pendingAvatarBlob.mime });
      if (up.error) { msg.textContent = up.error.message; return; }
    } else {
      avatarDataUrl = await blobToDataUrl(pendingAvatarBlob.blob);
    }
  }

  if (sb) {
    const { data, error } = await sb.from('profiles')
      .upsert({ id: currentUserId, display_name: displayName, bio, avatar_path: avatarPath, updated_at: updatedAt })
      .select().single();
    if (error) { msg.textContent = error.message; return; }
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
    if (res.error) { msg.textContent = res.error.message; return; }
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
  if (!currentUserId) { msg.textContent = 'Sign in required.'; document.getElementById('authModal')?.showModal(); return; }

  const title = document.getElementById('modTitle').value.trim();
  const version = document.getElementById('modVersion').value.trim() || '1.0.0';
  const status = normalizeStatus(document.getElementById('modStatus')?.value);
  const rawRepo = document.getElementById('modRepoUrl').value.trim();
  const repoUrl = normalizeHttpsUrl(rawRepo);
  if (rawRepo && !repoUrl) { msg.textContent = 'Repository URL must start with https://.'; return; }

  const categories = getSelectedCategories('uploadCategories');
  const description = document.getElementById('modDesc').value.trim();
  const file = document.getElementById('modFile')?.files?.[0];
  if (file && (!isAllowedModFile(file) || file.size > MAX_FILE_BYTES)) {
    msg.textContent = 'Invalid file type or exceeds 50 MB limit.';
    return;
  }

  const profile = await ensureOwnProfile();
  const authorName = profile?.display_name || currentUserEmail || 'Rider';
  const previewMedia = uploadMediaQueue.slice(0, MAX_MEDIA_FILES).map(({ path, type, mime, url }) =>
    sb ? { path, type, mime } : { url, type, mime }
  );

  if (sb) {
    let filePath = '';
    if (file) {
      const safeName = file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
      filePath = `${currentUserId}/${Date.now()}_${safeName}`;
      const up = await sb.storage.from('mods').upload(filePath, file, { upsert: false });
      if (up.error) { msg.textContent = up.error.message; return; }
    }
    const ins = await sb.from('mods').insert({
      author_id: currentUserId, title, category: categories[0], categories, status, version,
      author: authorName, description, repo_url: repoUrl, preview_media: previewMedia, file_path: filePath
    });
    if (ins.error) { msg.textContent = ins.error.message; return; }
  } else {
    const localMods = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
    localMods.unshift({
      id: String(Date.now()), author_id: currentUserId, title, category: categories[0], categories, status,
      version, author: authorName, description, repo_url: repoUrl, preview_media: previewMedia, downloads: 0, file_path: ''
    });
    localStorage.setItem(STORAGE_KEYS.mods, JSON.stringify(localMods));
  }

  e.target.reset();
  uploadMediaQueue = [];
  renderMediaManageList('uploadMediaList', () => uploadMediaQueue, (next) => { uploadMediaQueue = next; });
  renderCategoryCheckboxes('uploadCategories', ['Bikes']);
  msg.textContent = 'Published.';
  await fetchMods();
  populateUpdateModSelect();
});

onId('updateModSelect', 'change', syncUpdateFormFromSelected);

onId('deleteModBtn', 'click', async () => {
  const msg = document.getElementById('updateMsg');
  const btn = document.getElementById('deleteModBtn');
  if (!currentUserId) {
    if (msg) msg.textContent = 'Sign in required.';
    document.getElementById('authModal')?.showModal();
    return;
  }

  const modId = document.getElementById('updateModSelect')?.value;
  const mod = modsCache.find((m) => String(m.id) === String(modId));
  if (!mod || !canManageMod(mod)) {
    if (msg) msg.textContent = 'Select one of your own mods to delete.';
    return;
  }

  if (!confirm(`Delete "${mod.title}" permanently? This cannot be undone.`)) return;
  if (btn) btn.disabled = true;

  try {
    await deleteModCompletely(mod);
    await fetchMods();
    populateUpdateModSelect();
    if (msg) msg.textContent = `Deleted "${mod.title}".`;
  } catch (err) {
    if (msg) msg.textContent = `Delete failed: ${err.message}`;
  } finally {
    if (btn) btn.disabled = false;
  }
});

onId('updateModForm', 'submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('updateMsg');
  if (!currentUserId) { msg.textContent = 'Sign in required.'; document.getElementById('authModal')?.showModal(); return; }

  const mode = e.submitter?.dataset?.mode || 'release';
  const createHistory = mode === 'release';

  const modId = document.getElementById('updateModSelect').value;
  const mod = modsCache.find((m) => String(m.id) === modId);
  if (!mod || !canManageMod(mod)) {
    msg.textContent = 'Select one of your own mods (missing author_id?).';
    return;
  }

  const newVersion = document.getElementById('updateVersion').value.trim() || mod.version;
  const status = normalizeStatus(document.getElementById('updateStatus')?.value);
  const rawRepo = document.getElementById('updateRepoUrl').value.trim();
  const repoUrl = normalizeHttpsUrl(rawRepo);
  if (rawRepo && !repoUrl) { msg.textContent = 'Repository URL must start with https://.'; return; }

  const categories = getSelectedCategories('updateCategories');
  const description = document.getElementById('updateDesc').value.trim();
  const file = document.getElementById('updateFile')?.files?.[0];
  if (file && (!isAllowedModFile(file) || file.size > MAX_FILE_BYTES)) {
    msg.textContent = 'Invalid file type or exceeds 50 MB limit.';
    return;
  }

  const mergedMedia = updateMediaQueue.slice(0, MAX_MEDIA_FILES).map(({ path, type, mime, url }) =>
    sb ? { path, type, mime } : { url, type, mime }
  );

  let newFilePath = mod.file_path || '';
  if (sb && file) {
    const safeName = file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
    newFilePath = `${currentUserId}/${Date.now()}_${safeName}`;
    const up = await sb.storage.from('mods').upload(newFilePath, file, { upsert: false });
    if (up.error) { msg.textContent = up.error.message; return; }
  }

  if (sb) {
    if (createHistory && (mod.version !== newVersion || mod.file_path)) {
      const hist = await sb.from('mod_versions').insert({
        mod_id: mod.id, version: mod.version, changelog: mod.description || '',
        file_path: mod.file_path || '', downloads: mod.downloads || 0
      });
      if (hist.error) { msg.textContent = `History error: ${hist.error.message}`; return; }
    }

    const upd = await sb.from('mods').update({
      version: newVersion, status, category: categories[0], categories, description,
      repo_url: repoUrl, preview_media: mergedMedia, file_path: newFilePath, updated_at: new Date().toISOString()
    }).eq('id', mod.id).eq('author_id', currentUserId);
    if (upd.error) { msg.textContent = upd.error.message; return; }
  } else {
    if (createHistory) {
      const allVersions = getLocalVersions();
      allVersions[mod.id] = allVersions[mod.id] || [];
      allVersions[mod.id].unshift({ id: String(Date.now()), version: mod.version, changelog: mod.description, file_path: '', downloads: mod.downloads || 0 });
      saveLocalVersions(allVersions);
    }
    const localMods = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
    const idx = localMods.findIndex((x) => String(x.id) === String(mod.id));
    if (idx >= 0) {
      localMods[idx] = { ...localMods[idx], version: newVersion, status, category: categories[0], categories, description, repo_url: repoUrl, preview_media: mergedMedia };
      localStorage.setItem(STORAGE_KEYS.mods, JSON.stringify(localMods));
    }
  }

  msg.textContent = createHistory
    ? `Updated to v${newVersion}. Previous version kept in history.`
    : `Saved changes to v${newVersion} (no new version created).`;
  await fetchMods();
  populateUpdateModSelect(mod.id);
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
onId('statusFilter', 'change', renderMods);

renderCategoryCheckboxes('uploadCategories', ['Bikes']);
renderCategoryCheckboxes('updateCategories', ['Bikes']);
renderMediaManageList('uploadMediaList', () => uploadMediaQueue, (next) => { uploadMediaQueue = next; });

await refreshSession();
if (PAGE === 'hub' && window.location.hash) {
  if (window.location.hash.startsWith('#preview-')) {
    await openPreviewModal(decodeURIComponent(window.location.hash.slice('#preview-'.length)));
  } else if (window.location.hash.startsWith('#mod-')) {
    document.querySelector(window.location.hash)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}
