import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const STORAGE_KEYS = {
  host: 'nb_hub_host_v1',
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

function getHost() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.host) || '{}'); }
  catch { return {}; }
}

const host = getHost();
const sb = host.url && host.key ? createClient(host.url, host.key) : null;
let currentUser = null;

function esc(s) {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function isAllowedModFile(file) {
  const name = (file?.name || '').toLowerCase();
  return ALLOWED_EXT.some((ext) => name.endsWith(ext));
}

async function refreshSession() {
  if (sb) {
    const { data } = await sb.auth.getUser();
    currentUser = data?.user ? (data.user.email || data.user.id) : null;
  } else {
    currentUser = JSON.parse(localStorage.getItem(STORAGE_KEYS.session) || 'null')?.username || null;
  }

  document.getElementById('backendBadge').textContent = sb ? 'SUPABASE' : 'LOCAL';
  document.getElementById('uploadAuthStatus').textContent = currentUser ? `Signed in as ${currentUser}` : 'Signed out';

  const authBox = document.getElementById('authBox');
  if (currentUser) {
    authBox.innerHTML = `<span class="pill">${esc(currentUser)}</span><button type="button" class="btn btn-ghost" id="outBtn">Sign out</button>`;
    document.getElementById('outBtn').onclick = async () => {
      if (sb) await sb.auth.signOut();
      localStorage.removeItem(STORAGE_KEYS.session);
      await refreshSession();
    };
  } else {
    authBox.innerHTML = `<button type="button" class="btn btn-ghost" id="inBtn">Sign in / Register</button>`;
    document.getElementById('inBtn').onclick = () => document.getElementById('authModal').showModal();
  }
}

async function fetchMods() {
  if (sb) {
    const { data, error } = await sb.from('mods').select('*').order('created_at', { ascending: false });
    if (!error && Array.isArray(data)) return data;
  }
  return JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
}

async function renderMods() {
  const q = (document.getElementById('searchInput').value || '').trim().toLowerCase();
  const cat = document.getElementById('categoryFilter').value;
  const mods = (await fetchMods()).filter((m) =>
    (cat === 'all' || m.category === cat) &&
    (!q || `${m.title} ${m.author} ${m.description}`.toLowerCase().includes(q))
  );

  const grid = document.getElementById('modGrid');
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
        await sb.rpc('increment_downloads', { mod_id: mod.id });
      } else {
        const blob = new Blob([JSON.stringify({ title: mod.title, version: mod.version, author: mod.author }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${mod.title.toLowerCase().replaceAll(/\s+/g, '_')}.json`;
        a.click();
      }
      renderMods();
    };
  });
}

let authTab = 'login';
document.querySelectorAll('[data-auth-tab]').forEach((t) => {
  t.onclick = () => {
    authTab = t.dataset.authTab;
    document.querySelectorAll('[data-auth-tab]').forEach((x) => x.classList.toggle('active', x === t));
    document.getElementById('authTitle').textContent = authTab === 'login' ? 'Sign in' : 'Create account';
  };
});

document.getElementById('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('authUser').value.trim();
  const password = document.getElementById('authPass').value;
  const msg = document.getElementById('authMsg');

  if (sb) {
    const res = authTab === 'register'
      ? await sb.auth.signUp({ email, password })
      : await sb.auth.signInWithPassword({ email, password });
    if (res.error) { msg.textContent = res.error.message; return; }
  } else {
    localStorage.setItem(STORAGE_KEYS.session, JSON.stringify({ username: email }));
  }
  msg.textContent = '';
  document.getElementById('authModal').close();
  await refreshSession();
});

document.getElementById('uploadForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('uploadMsg');
  if (!currentUser) { msg.textContent = 'Sign in required.'; document.getElementById('authModal').showModal(); return; }

  const title = document.getElementById('modTitle').value.trim();
  const category = document.getElementById('modCategory').value;
  const version = document.getElementById('modVersion').value.trim();
  const description = document.getElementById('modDesc').value.trim();
  const file = document.getElementById('modFile').files?.[0];

  if (file) {
    if (!isAllowedModFile(file)) {
      msg.textContent = 'Unsupported file type. Use .zip, .7z, .tar.gz, .tar.xz, .js, .json, .ogg, .wav, or .glb.';
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      msg.textContent = 'File exceeds 50 MB limit.';
      return;
    }
  }

  if (sb && file) {
    const path = `${Date.now()}_${file.name.replaceAll(/[^a-zA-Z0-9._-]/g, '_')}`;
    const up = await sb.storage.from('mods').upload(path, file);
    if (up.error) { msg.textContent = up.error.message; return; }
    const ins = await sb.from('mods').insert({ title, category, version, author: currentUser, description, file_path: path });
    if (ins.error) { msg.textContent = ins.error.message; return; }
  } else {
    const localMods = JSON.parse(localStorage.getItem(STORAGE_KEYS.mods) || 'null') || SEED_MODS;
    localMods.unshift({ id: String(Date.now()), title, category, version, author: currentUser, description, downloads: 0, file_path: '' });
    localStorage.setItem(STORAGE_KEYS.mods, JSON.stringify(localMods));
  }

  e.target.reset();
  msg.textContent = 'Published.';
  renderMods();
});

document.getElementById('openHostBtn').onclick = () => {
  document.getElementById('sbUrl').value = host.url || '';
  document.getElementById('sbKey').value = host.key || '';
  document.getElementById('hostModal').showModal();
};
document.getElementById('hostConfigForm').onsubmit = (e) => {
  e.preventDefault();
  localStorage.setItem(STORAGE_KEYS.host, JSON.stringify({
    url: document.getElementById('sbUrl').value.trim(),
    key: document.getElementById('sbKey').value.trim()
  }));
  location.reload();
};
document.getElementById('clearHostBtn').onclick = () => {
  localStorage.removeItem(STORAGE_KEYS.host);
  location.reload();
};
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => document.getElementById(b.dataset.close).close(); });
document.getElementById('searchInput').oninput = renderMods;
document.getElementById('categoryFilter').onchange = renderMods;

await refreshSession();
await renderMods();
