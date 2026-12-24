/* Coxia background-download bridge. Scope is this directory only. */
const VERSION = 'v1';
const INDEX_CACHE = `coxia-bg-index-${VERSION}`;
const INDEX_URL = new URL('__coxia_bg_index_v1__', self.registration.scope).href;
const MAX_URLS = 2000;

async function readIndex() {
  const cache = await caches.open(INDEX_CACHE);
  const response = await cache.match(INDEX_URL);
  if (!response) return { pending: {}, ready: [] };
  const value = await response.json();
  if (!value || typeof value !== 'object' || !value.pending || !Array.isArray(value.ready)) {
    throw new Error('Índice local inválido');
  }
  return value;
}
async function writeIndex(value) {
  const cache = await caches.open(INDEX_CACHE);
  await cache.put(INDEX_URL, new Response(JSON.stringify(value), {
    headers: { 'Content-Type': 'application/json' }
  }));
}
async function notify(id, state, detail = '') {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) client.postMessage({ source: 'coxia-bg', id, state, detail });
}
function safeId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(value);
}
function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      ['huggingface.co', 'raw.githubusercontent.com'].includes(url.hostname) &&
      !url.username && !url.password && !url.hash;
  } catch { return false; }
}
async function cleanJob(job) {
  if (job?.cacheName) await caches.delete(job.cacheName);
}
async function reply(event, payload) {
  const port = event.ports?.[0];
  if (port) port.postMessage(payload);
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('message', event => {
  const message = event.data || {};
  event.waitUntil((async () => {
    try {
      const index = await readIndex();
      if (message.type === 'PREPARE') {
        const urls = message.urls;
        if (!safeId(message.id) || typeof message.modelId !== 'string' ||
            message.modelId.length > 180 || !Array.isArray(urls) ||
            !urls.length || urls.length > MAX_URLS ||
            urls.some(url => !safeUrl(url)) || new Set(urls).size !== urls.length) {
          throw new Error('Lista de arquivos inválida');
        }
        if (index.pending[message.id] || index.ready.some(job => job.id === message.id)) {
          throw new Error('ID de download já usado');
        }
        index.pending[message.id] = {
          id: message.id,
          modelId: message.modelId,
          urls,
          cacheName: `coxia-bg-stage-${VERSION}-${message.id}`
        };
        await writeIndex(index);
        await reply(event, { ok: true });
      } else if (message.type === 'CANCEL') {
        const job = index.pending[message.id];
        delete index.pending[message.id];
        index.ready = index.ready.filter(item => item.id !== message.id);
        await writeIndex(index);
        if (job) await cleanJob(job);
        await caches.delete(`coxia-bg-stage-${VERSION}-${message.id}`);
        await reply(event, { ok: true });
      } else if (message.type === 'STATUS') {
        await reply(event, { ok: true,
          ready: index.ready.map(job => ({ modelId: job.modelId, completedAt: job.completedAt })),
          pending: Object.keys(index.pending) });
      } else if (message.type === 'CONSUMED') {
        if (typeof message.modelId !== 'string') throw new Error('Modelo inválido');
        const remove = index.ready.filter(job => job.modelId === message.modelId);
        index.ready = index.ready.filter(job => job.modelId !== message.modelId);
        await writeIndex(index);
        for (const job of remove) await cleanJob(job);
        await reply(event, { ok: true });
      } else {
        throw new Error('Comando desconhecido');
      }
    } catch (error) {
      await reply(event, { ok: false, error: error?.message || 'Erro no service worker' });
    }
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith((async () => {
    let index;
    try { index = await readIndex(); } catch { return fetch(event.request); }
    for (const job of index.ready) {
      if (!job.urls.includes(event.request.url)) continue;
      const cache = await caches.open(job.cacheName);
      const response = await cache.match(event.request);
      if (response?.ok) return response;
      // An evicted or incomplete staged artifact is never reported as ready.
      index.ready = index.ready.filter(item => item.id !== job.id);
      await writeIndex(index).catch(() => {});
      await cleanJob(job).catch(() => {});
      break;
    }
    return fetch(event.request);
  })());
});

async function finishBackgroundFetch(event, succeeded) {
  const id = event.registration.id;
  let index;
  let job;
  try {
    index = await readIndex();
    job = index.pending[id];
    if (!job) throw new Error('Manifesto do download não encontrado');
    if (!succeeded) throw new Error('Download interrompido ou incompleto');
    const records = await event.registration.matchAll();
    if (records.length !== job.urls.length) throw new Error('Quantidade de arquivos diferente do manifesto');
    const seen = new Set();
    const cache = await caches.open(job.cacheName);
    for (const record of records) {
      const url = record.request.url;
      if (!job.urls.includes(url) || seen.has(url)) throw new Error('Arquivo inesperado ou duplicado');
      seen.add(url);
      const response = await record.responseReady;
      const lengthHeader = response.headers.get('content-length');
      const length = lengthHeader === null ? null : Number(lengthHeader);
      if (response.status !== 200 || response.type === 'opaque' || !response.body ||
          (length !== null && Number.isFinite(length) && length === 0)) {
        throw new Error(`Resposta inválida para ${new URL(url).pathname.split('/').pop()}`);
      }
      await cache.put(new Request(url, { method: 'GET' }), response.clone());
    }
    if (seen.size !== job.urls.length) throw new Error('Faltam arquivos do manifesto');
    for (const url of job.urls) {
      const cached = await cache.match(url);
      if (!cached || !cached.ok) throw new Error('Falha ao validar o cache temporário');
    }
    // Commit the job only after every response has been copied and re-checked.
    index = await readIndex();
    delete index.pending[id];
    const previous = index.ready.filter(item => item.modelId === job.modelId);
    index.ready = index.ready.filter(item => item.modelId !== job.modelId);
    index.ready.push({ ...job, completedAt: Date.now() });
    await writeIndex(index);
    for (const old of previous) await cleanJob(old);
    try { await event.updateUI({ title: 'Coxia: download pronto' }); } catch {}
    await notify(id, 'ready', job.modelId);
  } catch (error) {
    try {
      index = await readIndex();
      const pending = index.pending[id];
      delete index.pending[id];
      index.ready = index.ready.filter(item => item.id !== id);
      await writeIndex(index);
      await cleanJob(pending || job);
    } catch {}
    try { await event.updateUI({ title: 'Coxia: download incompleto' }); } catch {}
    await notify(id, 'failed', error?.message || 'Download incompleto; use Carregar para tentar com a página aberta.');
  }
}

self.addEventListener('backgroundfetchsuccess', event => {
  event.waitUntil(finishBackgroundFetch(event, true));
});
self.addEventListener('backgroundfetchfail', event => {
  event.waitUntil(finishBackgroundFetch(event, false));
});
self.addEventListener('backgroundfetchabort', event => {
  event.waitUntil(finishBackgroundFetch(event, false));
});
self.addEventListener('backgroundfetchclick', event => {
  event.waitUntil(self.clients.openWindow(self.registration.scope));
});
