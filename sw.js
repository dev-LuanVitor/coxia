/* Coxia model-download bridge. Scoped to this app only. */
const VERSION = 'v1';
const INDEX_CACHE = `coxia-bg-index-${VERSION}`;
const INDEX_URL = new URL('__coxia_bg_index_v1__', self.registration.scope).href;
const MAX_URLS = 2000;
const CLAIM_LEASE_MS = 90_000;
const PROTOCOL_VERSION = 2;
let transactionQueue = Promise.resolve();

async function readIndex() {
  const cache = await caches.open(INDEX_CACHE);
  const response = await cache.match(INDEX_URL);
  if (!response) return { pending: {}, ready: [], normal: {}, failures: [] };
  const value = await response.json();
  if (!value || typeof value !== 'object' || !value.pending || !Array.isArray(value.ready)) {
    throw new Error('Índice local inválido');
  }
  if (!value.normal || typeof value.normal !== 'object' || Array.isArray(value.normal)) value.normal = {};
  if (!Array.isArray(value.failures)) value.failures = [];
  return value;
}
async function writeIndex(value) {
  const cache = await caches.open(INDEX_CACHE);
  await cache.put(INDEX_URL, new Response(JSON.stringify(value), {
    headers: { 'Content-Type': 'application/json' }
  }));
}
function transaction(mutator) {
  const run = transactionQueue.then(async () => {
    const index = await readIndex();
    const result = await mutator(index);
    await writeIndex(index);
    return result;
  });
  transactionQueue = run.catch(() => {});
  return run;
}
function sweepExpiredClaims(index) {
  const now = Date.now();
  for (const [token, claim] of Object.entries(index.normal)) {
    if (!claim || !Number.isFinite(claim.heartbeatAt) || now - claim.heartbeatAt > CLAIM_LEASE_MS) {
      delete index.normal[token];
    }
  }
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
function recordFailure(index, job, detail) {
  if (!job?.modelId) return;
  index.failures = (index.failures || []).filter(item => item.id !== job.id);
  index.failures.push({ id: job.id, modelId: job.modelId, failedAt: Date.now(), detail: String(detail || 'Falha no download').slice(0, 300) });
  index.failures = index.failures.slice(-20);
}
function statusPayload(index) {
  return {
    ok: true,
    ready: index.ready.map(job => ({ modelId: job.modelId, completedAt: job.completedAt, urls: job.urls?.length || 0 })),
    pending: Object.values(index.pending).map(job => ({
      id: job.id, modelId: job.modelId, startedAt: job.startedAt || job.preparedAt || null,
      phase: job.phase || 'downloading', urls: job.urls?.length || 0
    })),
    normal: Object.values(index.normal).map(claim => ({
      modelId: claim.modelId, startedAt: claim.startedAt, progress: claim.progress,
      text: claim.text || 'Preparando download'
    })),
    failures: index.failures || []
  };
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('message', event => {
  const message = event.data || {};
  event.waitUntil((async () => {
    try {
      if (message.type === 'HELLO') {
        await reply(event, { ok: true, protocol: PROTOCOL_VERSION });
        return;
      }
      if (message.type === 'STATUS') {
        const payload = await transaction(index => {
          sweepExpiredClaims(index);
          return statusPayload(index);
        });
        await reply(event, payload);
        return;
      }
      if (message.type === 'CLEAR_FAILURES') {
        if (typeof message.modelId !== 'string') throw new Error('Modelo inválido');
        await transaction(index => { index.failures = index.failures.filter(item => item.modelId !== message.modelId); });
        await reply(event, { ok: true }); return;
      }
      if (message.type === 'RECONCILE_ORPHAN') {
        if (!safeId(message.id)) throw new Error('ID de download inválido');
        // Never infer absence from an unavailable/partial API, and never reclaim a
        // PREPARE reservation: fetch() may still be in flight before STARTED.
        const manager = self.registration.backgroundFetch;
        if (typeof manager?.get !== 'function') {
          await reply(event, { ok: true, cleaned: false, reason: 'inspection-unavailable' }); return;
        }
        let browserJob;
        try { browserJob = await manager.get(message.id); }
        catch {
          await reply(event, { ok: true, cleaned: false, reason: 'inspection-failed' }); return;
        }
        if (browserJob) {
          await reply(event, { ok: true, cleaned: false, reason: 'still-registered' }); return;
        }
        const result = await transaction(index => {
          const job = index.pending[message.id];
          if (!job || job.phase !== 'downloading') return { ok: true, cleaned: false, reason: 'not-confirmed-started' };
          const age = Date.now() - (job.startedAt || Date.now());
          if (age < 120_000) return { ok: true, cleaned: false, reason: 'too-young' };
          delete index.pending[message.id];
          recordFailure(index, job, 'O navegador confirmou que a tarefa não existe. A reserva órfã foi liberada; arquivos temporários removidos.');
          return { ok: true, cleaned: true, job };
        });
        if (result.cleaned) await cleanJob(result.job);
        delete result.job;
        await reply(event, result); return;
      }
      if (message.type === 'PREPARE') {
        const payload = await transaction(index => {
          sweepExpiredClaims(index);
          const urls = message.urls;
          if (!safeId(message.id) || typeof message.modelId !== 'string' || !message.modelId ||
              message.modelId.length > 180 || !Array.isArray(urls) || !urls.length || urls.length > MAX_URLS ||
              urls.some(url => !safeUrl(url)) || new Set(urls).size !== urls.length) {
            throw Object.assign(new Error('Lista de arquivos inválida'), { code: 'invalid' });
          }
          if (Object.values(index.normal).some(claim => claim.modelId === message.modelId)) {
            throw Object.assign(new Error('O modelo já está baixando com a página aberta'), { code: 'model-busy' });
          }
          if (Object.values(index.pending).some(job => job.modelId === message.modelId)) {
            throw Object.assign(new Error('Já existe um download em segundo plano deste modelo'), { code: 'model-busy' });
          }
          if (index.ready.some(job => job.modelId === message.modelId)) {
            return { ok: true, alreadyReady: true };
          }
          if (index.pending[message.id] || index.ready.some(job => job.id === message.id)) {
            throw Object.assign(new Error('ID de download já usado'), { code: 'duplicate-id' });
          }
          index.failures = index.failures.filter(item => item.modelId !== message.modelId);
          index.pending[message.id] = {
            id: message.id, modelId: message.modelId, urls,
            cacheName: `coxia-bg-stage-${VERSION}-${message.id}`,
            preparedAt: Date.now(), phase: 'prepared'
          };
          return { ok: true };
        });
        await reply(event, payload);
        return;
      }
      if (message.type === 'STARTED') {
        const payload = await transaction(index => {
          const job = index.pending[message.id];
          if (!job) throw new Error('Manifesto do download não encontrado');
          job.phase = 'downloading'; job.startedAt = Date.now();
          return { ok: true };
        });
        await reply(event, payload); return;
      }
      if (message.type === 'CLAIM_NORMAL') {
        const payload = await transaction(index => {
          sweepExpiredClaims(index);
          if (!safeId(message.token) || typeof message.modelId !== 'string' || !message.modelId || message.modelId.length > 180) {
            throw Object.assign(new Error('Identificação de modelo inválida'), { code: 'invalid' });
          }
          if (Object.values(index.pending).some(job => job.modelId === message.modelId)) {
            throw Object.assign(new Error('Este modelo ainda está baixando em segundo plano'), { code: 'model-busy' });
          }
          if (Object.values(index.normal).some(claim => claim.modelId === message.modelId)) {
            throw Object.assign(new Error('Este modelo já está sendo carregado em outra aba'), { code: 'model-busy' });
          }
          index.normal[message.token] = {
            token: message.token, modelId: message.modelId, startedAt: Date.now(),
            heartbeatAt: Date.now(), progress: 0, text: 'Preparando o WebLLM'
          };
          return { ok: true, alreadyReady: index.ready.some(job => job.modelId === message.modelId) };
        });
        await reply(event, payload); return;
      }
      if (message.type === 'NORMAL_PROGRESS') {
        const payload = await transaction(index => {
          sweepExpiredClaims(index);
          const claim = index.normal[message.token];
          if (!claim) throw new Error('A reserva do carregamento expirou; tente novamente');
          claim.heartbeatAt = Date.now();
          if (Number.isFinite(message.progress)) claim.progress = Math.max(0, Math.min(1, message.progress));
          if (typeof message.text === 'string') claim.text = message.text.slice(0, 180);
          return { ok: true };
        });
        await reply(event, payload); return;
      }
      if (message.type === 'RELEASE_NORMAL') {
        const payload = await transaction(index => {
          delete index.normal[message.token];
          return { ok: true };
        });
        await reply(event, payload); return;
      }
      if (message.type === 'CANCEL') {
        const payload = await transaction(async index => {
          const job = index.pending[message.id];
          delete index.pending[message.id];
          index.ready = index.ready.filter(item => item.id !== message.id);
          await cleanJob(job);
          return { ok: true };
        });
        await caches.delete(`coxia-bg-stage-${VERSION}-${message.id}`);
        await reply(event, payload); return;
      }
      if (message.type === 'CONSUMED') {
        if (typeof message.modelId !== 'string') throw new Error('Modelo inválido');
        const removed = await transaction(index => {
          const remove = index.ready.filter(job => job.modelId === message.modelId);
          index.ready = index.ready.filter(job => job.modelId !== message.modelId);
          index.failures = index.failures.filter(item => item.modelId !== message.modelId);
          return remove;
        });
        for (const job of removed) await cleanJob(job);
        await reply(event, { ok: true }); return;
      }
      throw new Error('Comando desconhecido');
    } catch (error) {
      await reply(event, { ok: false, code: error?.code || 'error', error: error?.message || 'Erro no service worker' });
    }
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith((async () => {
    let index;
    try { index = await readIndex(); } catch { return fetch(event.request); }
    for (const job of index.ready) {
      if (!job.urls?.includes(event.request.url)) continue;
      const cache = await caches.open(job.cacheName);
      const response = await cache.match(event.request);
      if (response?.ok) return response;
      // An evicted/incomplete artifact is never represented as ready.
      const removed = await transaction(current => {
        const found = current.ready.find(item => item.id === job.id);
        if (!found) return null;
        current.ready = current.ready.filter(item => item.id !== job.id);
        return found;
      });
      await cleanJob(removed).catch(() => {});
      break;
    }
    return fetch(event.request);
  })());
});

async function finishBackgroundFetch(event, succeeded) {
  const id = event.registration.id;
  let job;
  try {
    job = await transaction(index => index.pending[id] || null);
    if (!job) throw new Error('Manifesto do download não encontrado');
    if (!succeeded) throw new Error('Download interrompido ou incompleto; pode tentar novamente');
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
    const committed = await transaction(index => {
      if (!index.pending[id]) throw new Error('Download cancelado antes da validação final');
      delete index.pending[id];
      const previous = index.ready.filter(item => item.modelId === job.modelId);
      index.ready = index.ready.filter(item => item.modelId !== job.modelId);
      index.ready.push({ ...job, completedAt: Date.now() });
      index.failures = index.failures.filter(item => item.modelId !== job.modelId);
      return previous;
    });
    for (const old of committed) await cleanJob(old).catch(() => {});
    try { await event.updateUI({ title: 'Coxia: download pronto' }); } catch {}
    await notify(id, 'ready', job.modelId).catch(() => {});
  } catch (error) {
    const detail = error?.message || 'Download incompleto; tente novamente ou use Carregar com a página aberta.';
    try {
      const removed = await transaction(index => {
        const pending = index.pending[id];
        delete index.pending[id];
        index.ready = index.ready.filter(item => item.id !== id);
        const failedJob = pending || job;
        recordFailure(index, failedJob, detail);
        return failedJob;
      });
      await cleanJob(removed);
    } catch {}
    try { await caches.delete(job?.cacheName || `coxia-bg-stage-${VERSION}-${id}`); } catch {}
    try { await event.updateUI({ title: 'Coxia: download incompleto' }); } catch {}
    await notify(id, 'failed', detail).catch(() => {});
  }
}

self.addEventListener('backgroundfetchsuccess', event => event.waitUntil(finishBackgroundFetch(event, true)));
self.addEventListener('backgroundfetchfail', event => event.waitUntil(finishBackgroundFetch(event, false)));
self.addEventListener('backgroundfetchabort', event => event.waitUntil(finishBackgroundFetch(event, false)));
self.addEventListener('backgroundfetchclick', event => event.waitUntil(self.clients.openWindow(self.registration.scope)));
