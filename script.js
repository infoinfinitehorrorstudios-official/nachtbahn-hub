import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_CONFIG } from './config.js';

const STORAGE_KEYS = {
  mods: 'nb_hub_mods_v1',
  session: 'nb_hub_session_v1'
};

const ALLOWED_EXT = [
  '.zip', '.7z', '.rar',
  '.tar', '.gz', '.tgz', '.xz', '.bz2', '.zst',
  '.js', '.json', '.ogg', '.wav', '.glb'
];

const MAX_FILE_BYTES = 50 * 1024 * 1024;

const SEED_MODS = [
  {
    id: 'demo-h2r',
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

let currentUser = null;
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

function renderAuthUI() {
  const badge = document.getElementById('backendBadge');
  if (badge) badge.textContent = sb ? 'SUPABASE' : 'LOCAL';

  const uploadStatus = document.getElementById('uploadAuthStatus');
  if (uploadStatus) {
    uploadStatus.textContent = currentUser ? `Signed in as ${currentUser}` : 'Signed out';
  }

  const submitBtn = document.getElementById('uploadSubmitBtn');
  if (submitBtn) {
    submitBtn.textContent = currentUser ? 'Publish Mod' : 'Sign in to Upload';
  }

  const authBox = document.getElementById('authBox');
  if (!authBox) return;

  if (currentUser) {
    authBox.innerHTML = `<span class="pill">${esc(currentUser)}</span><button type="button" class="btn btn-ghost" id="outBtn">Sign out</button>`;
    const outBtn = document.getElementById('outBtn');
    if (outBtn) {
      outBtn.onclick = async () => {
        if (sb) await sb.auth.signOut();
        localStorage.removeItem(STORAGE_KEYS.session);
        setCurrentUserFromSession(null);
      };
    }
  } else {
    authBox.innerHTML = `<button type="button" class="btn btn-ghost" id="inBtn">Sign in / Register</button>`;
    const inBtn = document.getElementById('inBtn');
    if (inBtn) {
      inBtn.onclick = () => document.getElementById('authModal')?.showModal();
    }
  }
}

function setCurrentUserFromSession(session) {
  currentUser = session?.user ? (session.user.email || session.user.id) : null;
  renderAuthUI();
}

async function refreshSession() {
  if (sb) {
    const { data } = await sb.auth.getSession();
    setCurrentUserFromSession(data?.session || null);
  } else {
    const localSession = JSON.parse(localStorage.getItem(STORAGE_KEYS.session) || 'null');
    setCurrentUserFromSession(localSession?.username ? { user: { email: localSession.username } } : null);
  }
}

if (sb) {
  sb.auth.onAuthStateChange((_event, session) => {
    setCurrentUserFromSession(session);
  });
}

async function fetchMods() {
  lastModsError = '';

  if (sb) {
    const ordered = await sb
      .from('mods')
      .select('*')
      .order('created_at', { ascending: false });

    if (!ordered.error && Array.isArray(ordered.data)) {
      return ordered.data;
    }

    console.warn('Supabase mods order fallback:', ordered.error);
    const fallback = await sb.from('mods').select('*');
    if (!fallback.error && Array.isArray(fallback.data)) {
      return fallback.data;
    }

    lastModsError = fallback.error?.message || ordered.error?.message || 'Failed to load mods from Supabase.';
    console.error('Supabase mods fetch error:', fallback.error || ordered.error);
    return [];
  }

  return JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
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

  const mods = allMods.filter((m) =>
    (cat === 'all' || m.category === cat) &&
    (!q || `${m.title || ''} ${m.author || ''} ${m.description || ''}`.toLowerCase().includes(q))
  );

  if (!mods.length) {
    grid.innerHTML = `<p class="muted">No mods found${q || cat !== 'all' ? ' for this filter' : ''}.</p>`;
    return;
  }

  grid.innerHTML = mods.map((m) => `
    <article class="card">
      <div class="card-top"><span class="pill">${esc(m.category)}</span><span class="card-meta">v${esc(m.version)}</span></div>
      <h3>${esc(m.title)}</h3>
      <p>${esc(m.description)}</p>
      <div class="card-meta">by ${esc(m.author)} &bull; ${m.downloads || 0} downloads</div>
      <button type="button" class="btn btn-primary" data-dl="${esc(m.id)}">Download</button>
    </article>
  `).join('');

  grid.querySelectorAll('[data-dl]').forEach((btn) => {
    btn.onclick = async () => {
      const mod = mods.find((x) => String(x.id) === btn.dataset.dl);
      if (!mod) return;

      if (sb && mod.file_path) {
        const { data } = sb.storage.from('mods').getPublicUrl(mod.file_path);
        window.open(data.publicUrl, '_blank', 'noopener');
        if (!String(mod.id).startsWith('demo-')) {
          const rpcRes = await sb.rpc('increment_downloads', { mod_id: mod.id });
          if (rpcRes.error) console.warn('increment_downloads error:', rpcRes.error);
        }
      } else {
        const blob = new Blob(
          [JSON.stringify({ title: mod.title, version: mod.version, author: mod.author }, null, 2)],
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
    setCurrentUserFromSession(res.data?.session || null);
  } else {
    localStorage.setItem(STORAGE_KEYS.session, JSON.stringify({ username: email }));
    setCurrentUserFromSession({ user: { email } });
  }

  if (msg) msg.textContent = '';
  document.getElementById('authModal')?.close();
});

onId('uploadForm', 'submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('uploadMsg');
  if (!currentUser) {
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

  if (sb) {
    let filePath = '';
    if (file) {
      const safeName = file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_');
      filePath = `${Date.now()}_${safeName}`;
      const up = await sb.storage.from('mods').upload(filePath, file, { upsert: false });
      if (up.error) {
        if (msg) msg.textContent = up.error.message;
        return;
      }
    }

    const ins = await sb.from('mods').insert({
      title,
      category,
      version,
      author: currentUser,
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
      title,
      category,
      version,
      author: currentUser,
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
await renderMods();
