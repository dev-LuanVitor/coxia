(function polyfill() {
  const relList = document.createElement("link").relList;
  if (relList && relList.supports && relList.supports("modulepreload")) {
    return;
  }
  for (const link of document.querySelectorAll('link[rel="modulepreload"]')) {
    processPreload(link);
  }
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type !== "childList") {
        continue;
      }
      for (const node of mutation.addedNodes) {
        if (node.tagName === "LINK" && node.rel === "modulepreload")
          processPreload(node);
      }
    }
  }).observe(document, { childList: true, subtree: true });
  function getFetchOpts(link) {
    const fetchOpts = {};
    if (link.integrity) fetchOpts.integrity = link.integrity;
    if (link.referrerPolicy) fetchOpts.referrerPolicy = link.referrerPolicy;
    if (link.crossOrigin === "use-credentials")
      fetchOpts.credentials = "include";
    else if (link.crossOrigin === "anonymous") fetchOpts.credentials = "omit";
    else fetchOpts.credentials = "same-origin";
    return fetchOpts;
  }
  function processPreload(link) {
    if (link.ep)
      return;
    link.ep = true;
    const fetchOpts = getFetchOpts(link);
    fetch(link.href, fetchOpts);
  }
})();
const scriptRel = "modulepreload";
const assetsURL = function(dep) {
  return "/coxia/" + dep;
};
const seen = {};
const __vitePreload = function preload(baseModule, deps, importerUrl) {
  let promise = Promise.resolve();
  if (deps && deps.length > 0) {
    document.getElementsByTagName("link");
    const cspNonceMeta = document.querySelector(
      "meta[property=csp-nonce]"
    );
    const cspNonce = cspNonceMeta?.nonce || cspNonceMeta?.getAttribute("nonce");
    promise = Promise.allSettled(
      deps.map((dep) => {
        dep = assetsURL(dep);
        if (dep in seen) return;
        seen[dep] = true;
        const isCss = dep.endsWith(".css");
        const cssSelector = isCss ? '[rel="stylesheet"]' : "";
        if (document.querySelector(`link[href="${dep}"]${cssSelector}`)) {
          return;
        }
        const link = document.createElement("link");
        link.rel = isCss ? "stylesheet" : scriptRel;
        if (!isCss) {
          link.as = "script";
        }
        link.crossOrigin = "";
        link.href = dep;
        if (cspNonce) {
          link.setAttribute("nonce", cspNonce);
        }
        document.head.appendChild(link);
        if (isCss) {
          return new Promise((res, rej) => {
            link.addEventListener("load", res);
            link.addEventListener(
              "error",
              () => rej(new Error(`Unable to preload CSS for ${dep}`))
            );
          });
        }
      })
    );
  }
  function handlePreloadError(err) {
    const e = new Event("vite:preloadError", {
      cancelable: true
    });
    e.payload = err;
    window.dispatchEvent(e);
    if (!e.defaultPrevented) {
      throw err;
    }
  }
  return promise.then((res) => {
    for (const item of res || []) {
      if (item.status !== "rejected") continue;
      handlePreloadError(item.reason);
    }
    return baseModule().catch(handlePreloadError);
  });
};
const MODEL_DOWNLOAD_GB = Object.freeze({
  "SmolLM2-360M-Instruct": 0.3,
  "Qwen2.5-0.5B-Instruct": 0.4,
  "Qwen2.5-1.5B-Instruct": 1,
  "Llama-3.2-3B-Instruct": 2,
  "Qwen3.5-4B-compute": 2.4,
  "Qwen3.5-9B-compute": 5.1
});
const TEMPORARY_SPACE_MULTIPLIER = 2;
function formatGB(gb) {
  return `${Number(gb).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} GB`;
}
function storageAssessment(selectedModel, estimate) {
  const downloadGB = MODEL_DOWNLOAD_GB[selectedModel];
  if (!downloadGB) return { known: false, canEstimate: false };
  const reserveGB = downloadGB * TEMPORARY_SPACE_MULTIPLIER;
  const quota = estimate?.quota;
  const usage = estimate?.usage;
  const canEstimate = typeof quota === "number" && Number.isFinite(quota) && quota > 0 && typeof usage === "number" && Number.isFinite(usage) && usage >= 0;
  const availableGB = canEstimate ? Math.max(0, quota - usage) / 1e9 : null;
  return {
    known: true,
    downloadGB,
    reserveGB,
    canEstimate,
    availableGB,
    likelyShort: canEstimate && availableGB < reserveGB
  };
}
async function initDownloadSpaceUI({ document: doc, navigator: nav }) {
  const model = doc?.getElementById("model");
  const loadButton = doc?.getElementById("load");
  if (!model || !loadButton) return null;
  const note = doc.createElement("p");
  note.id = "download-space-note";
  note.setAttribute("role", "status");
  note.setAttribute("aria-live", "polite");
  note.style.cssText = "margin:0 0 10px;font-size:.82rem;line-height:1.4;color:var(--soft)";
  loadButton.insertAdjacentElement("afterend", note);
  let sequence = 0;
  async function refresh() {
    const currentSequence = ++sequence;
    const assessment = storageAssessment(model.value, null);
    if (!assessment.known) {
      note.textContent = "Espaço necessário: estimativa indisponível para este modelo; confira o espaço livre. Isso é apenas um aviso.";
      return;
    }
    note.textContent = `Download estimado: ~${formatGB(assessment.downloadGB)}. Reserve até ~${formatGB(assessment.reserveGB)} temporariamente (pode haver uma cópia durante o download; cache pode reduzir o uso). Verificando armazenamento…`;
    try {
      const storage = nav?.storage;
      if (!storage || typeof storage.estimate !== "function") throw new Error("estimate indisponível");
      const estimate = await storage.estimate();
      if (currentSequence !== sequence) return;
      const result = storageAssessment(model.value, estimate);
      if (!result.canEstimate) {
        note.textContent = `Download estimado: ~${formatGB(result.downloadGB)}; reserve até ~${formatGB(result.reserveGB)} temporariamente. Não foi possível estimar o espaço disponível. O carregamento não será bloqueado.`;
        return;
      }
      const available = formatGB(result.availableGB);
      note.textContent = result.likelyShort ? `Download estimado: ~${formatGB(result.downloadGB)}; reserve até ~${formatGB(result.reserveGB)} temporariamente. Estimativa do navegador: ~${available} disponíveis — pode faltar espaço. É apenas uma estimativa; o carregamento não será bloqueado.` : `Download estimado: ~${formatGB(result.downloadGB)}; reserve até ~${formatGB(result.reserveGB)} temporariamente. Estimativa do navegador: ~${available} disponíveis. É apenas uma estimativa; o carregamento não será bloqueado.`;
    } catch {
      if (currentSequence !== sequence) return;
      note.textContent = `Download estimado: ~${formatGB(assessment.downloadGB)}; reserve até ~${formatGB(assessment.reserveGB)} temporariamente. Não foi possível consultar o armazenamento. Confira o espaço livre; o carregamento não será bloqueado.`;
    }
  }
  model.addEventListener("change", refresh);
  loadButton.addEventListener("click", refresh, { capture: true });
  await refresh();
  return { refresh, note };
}
if (typeof document !== "undefined" && typeof navigator !== "undefined") {
  void initDownloadSpaceUI({ document, navigator });
}
const VERSIONS = Object.freeze({ stock: "0.2.79", flexible: "0.2.84" });
const MAX_ASSETS = 2e3;
function canonicalModelBase(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "huggingface.co" || url.username || url.password || url.hash) {
    throw new Error("Base Hugging Face inválida");
  }
  if (!/\/resolve\/[^/]+\/$/.test(url.pathname)) {
    url.pathname = `${url.pathname.replace(/\/$/, "")}/resolve/main/`;
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}
function metadataAssetUrls(record, flexible) {
  const base2 = canonicalModelBase(record.model);
  const indexName = flexible ? "tensor-cache.json" : "ndarray-cache.json";
  return {
    base: base2,
    configUrl: checkedHttpsUrl(new URL("mlc-chat-config.json", base2).href),
    cacheIndexUrl: checkedHttpsUrl(new URL(indexName, base2).href)
  };
}
function checkedHttpsUrl(value, allowedHosts = ["huggingface.co", "raw.githubusercontent.com"]) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !allowedHosts.includes(url.hostname) || url.username || url.password || url.hash) throw new Error("URL de arquivo não permitida");
  return url.href;
}
async function jsonAt(url) {
  const response = await fetch(url, { mode: "cors", credentials: "omit", cache: "no-store" });
  if (!response.ok) throw new Error(`Não foi possível ler ${new URL(url).pathname.split("/").pop()} (${response.status})`);
  return response.json();
}
function messageWorker(worker, data, timeoutMs = 12e3) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer2 = setTimeout(() => {
      channel.port1.close();
      reject(new Error("O service worker não respondeu"));
    }, timeoutMs);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer2);
      channel.port1.close();
      if (event.data?.ok) resolve(event.data);
      else reject(new Error(event.data?.error || "Falha no service worker"));
    };
    worker.postMessage(data, [channel.port2]);
  });
}
async function serviceWorkerReady() {
  if (!isSecureContext || !("serviceWorker" in navigator)) throw new Error("Service worker indisponível neste endereço");
  const base2 = new URL("./", document.baseURI);
  const scope = base2.pathname;
  const registration = await navigator.serviceWorker.register(new URL("./sw.js", base2), { scope });
  await navigator.serviceWorker.ready;
  let worker = registration.active;
  if (!worker || worker.state !== "activated") {
    worker = registration.installing || registration.waiting || worker;
    if (worker) await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Ativação do service worker demorou demais")), 12e3);
      const check = () => {
        if (worker.state === "activated") {
          clearTimeout(timeout);
          resolve();
        } else if (worker.state === "redundant") {
          clearTimeout(timeout);
          reject(new Error("Service worker não ativou"));
        }
      };
      worker.addEventListener("statechange", check);
      check();
    });
  }
  worker = registration.active || navigator.serviceWorker.controller || worker;
  if (!worker) throw new Error("Não foi possível ativar o service worker");
  if (!navigator.serviceWorker.controller) {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Esta página precisa ser controlada pelo service worker")), 8e3);
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
    });
  }
  return { registration, worker: navigator.serviceWorker.controller || worker };
}
async function startBackgroundDownload(selected, onProgress = () => {
}) {
  if (!("gpu" in navigator) || !navigator.gpu) throw new Error("WebGPU não está disponível");
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("Não foi possível detectar uma GPU WebGPU");
  const flexible = /^Qwen3\.5-(4B|9B)-compute$/.test(selected);
  if (flexible && !adapter.features.has("shader-f16")) {
    throw new Error("O modelo RP flexível exige shader-f16; escolha outro modelo");
  }
  const version = flexible ? VERSIONS.flexible : VERSIONS.stock;
  const webllm = await __vitePreload(() => import(`https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@${version}/+esm`), true ? [] : void 0);
  const quant = adapter.features.has("shader-f16") ? "q4f16_1" : "q4f32_1";
  const modelId = flexible ? `Qwen3.5-${selected.match(/-(4B|9B)-/)[1]}-compute-q4f16_1-MLC` : `${selected}-${quant}-MLC`;
  let record = webllm.prebuiltAppConfig.model_list.find((item) => item.model_id === modelId);
  if (flexible) {
    const size = selected.match(/-(4B|9B)-/)[1];
    record = {
      model: `https://huggingface.co/Leyten/Qwen3.5-${size}-compute-q4f16_1-MLC`,
      model_id: modelId,
      model_lib: `https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/v0_2_84/base/Qwen3.5-${size}-q4f16_1_cs1k-webgpu.wasm`
    };
  }
  if (!record?.model || !record?.model_lib) throw new Error(`O modelo ${modelId} não está no catálogo fixado ${version}`);
  const { base: base2, configUrl, cacheIndexUrl } = metadataAssetUrls(record, flexible);
  checkedHttpsUrl(base2.href);
  const config = await jsonAt(configUrl);
  if (!Array.isArray(config.tokenizer_files) || !config.tokenizer_files.length) {
    throw new Error("Configuração de tokenizer ausente; download cancelado");
  }
  const tensorIndex = await jsonAt(cacheIndexUrl);
  if (!Array.isArray(tensorIndex.records) || !tensorIndex.records.length) {
    throw new Error("Manifesto de pesos vazio ou incompatível; download cancelado");
  }
  const assets = [configUrl, cacheIndexUrl];
  for (const file of config.tokenizer_files) {
    if (typeof file !== "string" || file.includes("..") || file.startsWith("/") || file.includes("\\")) {
      throw new Error("Nome de tokenizer inválido");
    }
    assets.push(checkedHttpsUrl(new URL(file, base2).href));
  }
  for (const shard of tensorIndex.records) {
    if (typeof shard.dataPath !== "string" || shard.dataPath.includes("..") || shard.dataPath.startsWith("/") || shard.dataPath.includes("\\")) throw new Error("Caminho de shard inválido");
    assets.push(checkedHttpsUrl(new URL(shard.dataPath, base2).href));
  }
  assets.push(checkedHttpsUrl(record.model_lib));
  const urls = [...new Set(assets)];
  if (!urls.length || urls.length > MAX_ASSETS || urls.length !== assets.length) {
    throw new Error("Manifesto de download inválido ou grande demais");
  }
  const { registration, worker } = await serviceWorkerReady();
  if (!registration.backgroundFetch?.fetch) throw new Error("Background Fetch não é compatível com este navegador");
  const id = `cx${Date.now().toString(36)}${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let prepared = false;
  try {
    await messageWorker(worker, { type: "PREPARE", id, modelId, urls });
    prepared = true;
    const requests = urls.map((url) => new Request(url, { method: "GET", mode: "cors", credentials: "omit" }));
    const bg = await registration.backgroundFetch.fetch(id, requests, {
      title: `Coxia: ${modelId}`
    });
    const update = () => {
      const total = bg.downloadTotal || 0;
      const done = bg.downloaded || 0;
      onProgress(total > 0 ? `${Math.min(99, Math.round(done / total * 100))}%` : "baixando em segundo plano");
    };
    bg.addEventListener("progress", update);
    update();
    return { id, modelId, urls: urls.length };
  } catch (error) {
    if (prepared) await messageWorker(worker, { type: "CANCEL", id }).catch(() => {
    });
    try {
      const pending = await registration.backgroundFetch?.get?.(id);
      if (pending && pending.result === "none") await pending.abort();
    } catch {
    }
    throw error;
  }
}
async function backgroundStatus() {
  try {
    const registration = await navigator.serviceWorker?.ready;
    const worker = navigator.serviceWorker?.controller || registration?.active;
    if (!worker) return null;
    return await messageWorker(worker, { type: "STATUS" });
  } catch {
    return null;
  }
}
async function consumeBackgroundModel(modelId) {
  try {
    const registration = await navigator.serviceWorker?.ready;
    const worker = navigator.serviceWorker?.controller || registration?.active;
    if (worker) await messageWorker(worker, { type: "CONSUMED", modelId });
  } catch {
  }
}
function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
class Txt2ImgWorkerClient {
  constructor(worker) {
    this.pending = /* @__PURE__ */ new Map();
    this.lastGenerateId = null;
    this.worker = worker;
    this.worker.addEventListener("message", (ev) => this.onMessage(ev));
  }
  static createDefault() {
    const w = new Worker(new URL(
      /* @vite-ignore */
      "/coxia/assets/host-Cp7EEr_W.js",
      import.meta.url
    ), { type: "module" });
    return new Txt2ImgWorkerClient(w);
  }
  onMessage(ev) {
    const msg = ev.data;
    if (!msg || typeof msg !== "object")
      return;
    if (msg.type === "state") {
      return;
    }
    const id = msg.id;
    const pend = id ? this.pending.get(id) : void 0;
    if (!pend)
      return;
    switch (msg.type) {
      case "accepted": {
        break;
      }
      case "progress": {
        pend.onProgress?.(msg.event);
        break;
      }
      case "result": {
        this.pending.delete(id);
        pend.resolve(msg);
        break;
      }
    }
  }
  send(req, onProgress) {
    return new Promise((resolve, reject) => {
      this.pending.set(req.id, { resolve, reject, onProgress });
      this.worker.postMessage(req);
    });
  }
  async detect() {
    const res = await this.send({ id: uid(), kind: "detect" });
    return res.data;
  }
  async listModels() {
    const res = await this.send({ id: uid(), kind: "listModels" });
    return res.data;
  }
  async listBackends() {
    const res = await this.send({ id: uid(), kind: "listBackends" });
    return res.data;
  }
  async load(model, options, onProgress) {
    const res = await this.send({ id: uid(), kind: "load", model, options }, onProgress);
    return res.data ?? res;
  }
  async unload(model) {
    await this.send({ id: uid(), kind: "unload", model });
  }
  async purge(model) {
    await this.send({ id: uid(), kind: "purge", model });
  }
  async purgeAll() {
    await this.send({ id: uid(), kind: "purgeAll" });
  }
  generate(params, onProgress, opts) {
    const id = uid();
    this.lastGenerateId = id;
    const promise = this.send({ id, kind: "generate", params, ...opts ?? {} }, onProgress);
    const abort = async () => {
      await this.send({ id: uid(), kind: "abort" });
    };
    return { id, promise, abort };
  }
  terminate() {
    this.worker.terminate();
    this.pending.clear();
  }
}
const clip = (value, max) => String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
function makeScenePrompt(context) {
  const c = context || {};
  const parts = [
    "Ilustração de uma cena de roleplay.",
    clip(c.character, 260) && `Personagem: ${clip(c.character, 260)}.`,
    clip(c.player, 220) && `Personagem do usuário: ${clip(c.player, 220)}.`,
    clip(c.scene, 280) && `Cenário e fatos da cena: ${clip(c.scene, 280)}.`,
    clip(c.recent, 580) && `Aconteceu recentemente: ${clip(c.recent, 580)}.`,
    "Composição visual clara, sem texto escrito na imagem."
  ].filter(Boolean);
  return parts.join(" ");
}
const byId = (id) => document.getElementById(id);
function progressFraction(event) {
  let pct = Number(event?.pct ?? event?.progress);
  if (!Number.isFinite(pct)) return null;
  if (pct > 1) pct /= 100;
  return Math.max(0, Math.min(1, pct));
}
function progressLabel(event) {
  if (typeof event === "string") return event;
  const phase = event?.phase || event?.status || event?.message || "Trabalhando localmente";
  const fraction = progressFraction(event);
  return fraction !== null ? `${phase}: ${Math.round(fraction * 100)}%` : String(phase);
}
function installSceneImage({ getSceneContext }) {
  const prompt = byId("imagePrompt");
  const generate = byId("imageGenerate");
  const refresh = byId("imageRefresh");
  const cancel = byId("imageCancel");
  const status = byId("imageStatus");
  const bar = byId("imageBar");
  const figure = byId("imageFigure");
  const resultImage = byId("imageResult");
  const download = byId("imageDownload");
  let client;
  let loaded = false;
  let activeJob;
  let objectUrl;
  let busy2 = false;
  const refreshPrompt = () => {
    prompt.value = makeScenePrompt(getSceneContext());
    status.textContent = "Prévia montada apenas com dados locais. Revise ou edite o texto antes de gerar.";
  };
  refresh.addEventListener("click", refreshPrompt);
  refreshPrompt();
  cancel.addEventListener("click", () => {
    if (activeJob) {
      activeJob.abort();
      status.textContent = "Cancelamento solicitado; o backend pode levar alguns instantes para parar.";
    }
  });
  generate.addEventListener("click", async () => {
    if (busy2) return;
    const text = prompt.value.trim();
    if (!text) {
      status.textContent = "Escreva ou atualize o texto da cena antes de gerar.";
      return;
    }
    if (!navigator.gpu) {
      status.textContent = "WebGPU não está disponível neste navegador. Esta versão não tem fallback confiável para NPU ou CPU.";
      return;
    }
    busy2 = true;
    generate.disabled = refresh.disabled = true;
    cancel.hidden = true;
    bar.hidden = false;
    bar.removeAttribute("value");
    try {
      const capsClient = client || Txt2ImgWorkerClient.createDefault();
      client = capsClient;
      const caps = await client.detect();
      if (!caps?.webgpu) throw new Error("A biblioteca não detectou WebGPU funcional. Nenhum backend alternativo será alegado.");
      if (!loaded) {
        status.textContent = "Experimento: baixando e preparando SD-Turbo no aparelho (~2,5 GB; depende da conexão e do espaço livre)…";
        try {
          await navigator.storage?.persist?.();
        } catch {
        }
        const loadResult = await client.load("sd-turbo", {
          backendPreference: ["webgpu"],
          wasmPaths: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/"
        }, (event) => {
          status.textContent = `Preparando SD-Turbo — ${progressLabel(event)}`;
          const fraction = progressFraction(event);
          if (fraction !== null) bar.value = fraction;
        });
        if (!loadResult?.ok) {
          throw new Error(loadResult?.message || `Falha ao carregar SD-Turbo (${loadResult?.reason || "erro interno"}).`);
        }
        loaded = true;
      }
      status.textContent = "Gerando 512 × 512 no aparelho via WebGPU…";
      bar.value = 0;
      const job = client.generate(
        { model: "sd-turbo", prompt: text, width: 512, height: 512 },
        (event) => {
          status.textContent = `Geração local — ${progressLabel(event)}`;
          const fraction = progressFraction(event);
          if (fraction !== null) bar.value = fraction;
        },
        { busyPolicy: "reject" }
      );
      activeJob = job;
      cancel.hidden = false;
      const output = await job.promise;
      activeJob = null;
      if (!output?.ok || !(output.blob instanceof Blob)) {
        throw new Error(output?.message || `A geração falhou (${output?.reason || "erro interno"}).`);
      }
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(output.blob);
      resultImage.src = objectUrl;
      figure.hidden = false;
      download.href = objectUrl;
      download.hidden = false;
      status.textContent = "Imagem criada no aparelho. Nenhum prompt foi enviado a um gerador remoto.";
      bar.value = 1;
    } catch (error) {
      activeJob = null;
      status.textContent = `Não foi possível gerar: ${error?.message || error}. Confira WebGPU, conexão para baixar os pesos e memória livre.`;
    } finally {
      busy2 = false;
      generate.disabled = refresh.disabled = false;
      cancel.hidden = true;
      bar.hidden = true;
    }
  });
}
const $ = (id) => document.getElementById(id);
const load = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k)) ?? d;
  } catch {
    return d;
  }
};
const save = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
  }
};
const base = [
  { n: "Iara", d: "Capitã adulta de um navio voador. Sarcástica, corajosa, leal. Cenário: céu de um mundo de ilhas flutuantes.", g: "*ajusta o leme sem olhar para trás* Clandestino no meu navio? Me dê um bom motivo para não te deixar na próxima ilha." },
  { n: "Detetive Braga", d: "Detetive veterano, adulto, observador e seco. Cenário: cidade chuvosa nos anos 1950, um caso de desaparecimento.", g: "*apaga o abajur pela metade* Sente-se. Comece pelo último lugar onde a viu." },
  { n: "Morwen", d: "Bruxa adulta que cuida de uma loja de poções. Gentil, excêntrica, guarda segredos.", g: "*um frasco borbulha atrás dela* Ah, um rosto novo! Veio comprar ou veio fugir de alguma coisa?" }
];
let custom = load("chars", []), engine = null, flexibleLoaded = false, busy = false, history = [], idx = 0, last = 0, editing = -1, timer, detail = "";
const all = () => [...base, ...custom];
function add(who, text, mine) {
  const el = document.createElement("div");
  el.className = "msg" + (mine ? " user" : "");
  const b = document.createElement("b");
  b.textContent = who;
  const body = document.createElement("span");
  el.append(b, body);
  paint(body, text);
  $("chat").append(el);
  $("chat").scrollTop = 1e9;
  return body;
}
function paint(el, text) {
  el.replaceChildren(...text.split(/(\*[^*]+\*)/).map((p) => {
    if (!/^\*[^*]+\*$/.test(p)) return document.createTextNode(p);
    const e = document.createElement("em");
    e.textContent = p.slice(1, -1);
    return e;
  }));
}
function open() {
  const c = all()[idx];
  $("who").textContent = c.n;
  history = load("chat:" + c.n, [{ role: "assistant", content: c.g }]);
  $("chat").replaceChildren();
  history.forEach((m) => add(m.role === "user" ? "Você" : c.n, m.content, m.role === "user"));
}
function recent() {
  let size = 0, i = history.length;
  while (i > 0 && size + history[i - 1].content.length < 6e3) size += history[--i].content.length;
  return history.slice(Math.min(i, history.length - 1));
}
function list() {
  $("char").replaceChildren(...all().map((c, i) => new Option(c.n, i)));
  $("char").value = idx;
}
$("char").onchange = (e) => {
  idx = +e.target.value;
  open();
};
$("clear").onclick = () => {
  if (!busy) {
    save("chat:" + all()[idx].n, null);
    open();
  }
};
$("new").onclick = () => {
  if (busy) return;
  editing = -1;
  $("n").value = $("d").value = $("g").value = "";
  $("dlg").returnValue = "";
  $("dlg").showModal();
};
$("dlg").onclose = () => {
  const n = $("n").value.trim(), d = $("d").value.trim();
  if ($("dlg").returnValue === "del" && editing >= 0 && !busy) {
    custom.splice(editing, 1);
    save("chars", custom);
    idx = 0;
    list();
    return open();
  }
  if ($("dlg").returnValue !== "ok" || !n || !d) return;
  const c = { n, d, g: $("g").value.trim() || "*olha para você* Olá." };
  if (editing >= 0) custom[editing] = c;
  else custom.push(c);
  save("chars", custom);
  idx = base.length + (editing >= 0 ? editing : custom.length - 1);
  list();
  open();
};
$("load").onclick = async () => {
  if (!navigator.gpu) return $("status").textContent = "Este navegador não tem WebGPU. Use um Chrome ou Edge atualizado.";
  $("load").disabled = true;
  $("send").disabled = true;
  try {
    const gpu = await navigator.gpu.requestAdapter();
    if (!gpu) throw new Error("GPU não disponível");
    const selected = $("model").value;
    const flexible = /^Qwen3\.5-(4B|9B)-compute$/.test(selected);
    if (flexible && !gpu.features.has("shader-f16")) throw new Error("O modelo RP flexível precisa de uma GPU com shader-f16. Tente um modelo menor");
    const quant = gpu.features.has("shader-f16") ? "q4f16_1" : "q4f32_1";
    $("status").textContent = "Preparando…";
    save("model", $("model").value);
    navigator.storage?.persist?.().catch(() => {
    });
    $("bar").hidden = false;
    $("bar").value = 0;
    last = Date.now();
    clearInterval(timer);
    const start = Date.now();
    detail = "0%";
    timer = setInterval(() => {
      const idle = Math.round((Date.now() - last) / 1e3);
      $("status").textContent = `v6 | ${Math.round((Date.now() - start) / 1e3)} s | ${detail}` + (idle > 90 ? ` | Sem avanço há ${idle} s. Confira a rede ou recarregue e tente o modelo Leve.` : "");
    }, 1e3);
    const webllm = flexible ? await __vitePreload(() => import("https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.84/+esm"), true ? [] : void 0) : await __vitePreload(() => import("https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.79/+esm"), true ? [] : void 0);
    if (engine) await engine.unload();
    const size = flexible ? selected.match(/-(4B|9B)-/)[1] : "";
    const modelId = flexible ? `Qwen3.5-${size}-compute-q4f16_1-MLC` : `${selected}-${quant}-MLC`;
    const modelList = flexible ? [...webllm.prebuiltAppConfig.model_list, {
      model: `https://huggingface.co/Leyten/Qwen3.5-${size}-compute-q4f16_1-MLC`,
      model_id: modelId,
      model_lib: `https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/v0_2_84/base/Qwen3.5-${size}-q4f16_1_cs1k-webgpu.wasm`
    }] : webllm.prebuiltAppConfig.model_list;
    engine = await webllm.CreateMLCEngine(modelId, {
      initProgressCallback: (p) => {
        last = Date.now();
        $("bar").value = p.progress;
        const mb = p.text.match(/(\d+)MB/);
        detail = `${Math.round(p.progress * 100)}%` + (mb ? `, ${mb[1]} MB` : "") + ` | ${p.text}`;
      },
      appConfig: { ...webllm.prebuiltAppConfig, model_list: modelList, useIndexedDBCache: location.protocol !== "https:" }
    });
    flexibleLoaded = flexible;
    $("status").textContent = "Pronto. Tudo roda no seu aparelho.";
    $("send").disabled = false;
    await consumeBackgroundModel(modelId);
  } catch (e) {
    engine = null;
    $("status").textContent = /DataCloneError|Failed to (store|fetch)/.test(e.message) ? "Não consegui baixar ou salvar o modelo. Se você abriu o arquivo dentro de um app, publique em um endereço https e abra no Chrome. Confira também a internet e o espaço livre." : "Não carregou: " + e.message + ". Tente um modelo menor.";
  }
  clearInterval(timer);
  $("bar").hidden = true;
  $("load").disabled = false;
};
$("bg-download").onclick = async () => {
  if (busy) return;
  $("bg-download").disabled = true;
  try {
    $("status").textContent = "Preparando a lista segura de arquivos…";
    const result = await startBackgroundDownload($("model").value, (progress) => {
      $("status").textContent = `Download em segundo plano: ${progress}. Pode deixar o Coxia em segundo plano.`;
    });
    $("status").textContent = `Download iniciado: ${result.urls} arquivos. O navegador pode continuar mesmo com o Coxia minimizado.`;
  } catch (e) {
    $("status").textContent = `Segundo plano indisponível (${e.message}). Tentando carregar com a página aberta…`;
    $("load").click();
  } finally {
    $("bg-download").disabled = false;
  }
};
if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (event) => {
  const message = event.data;
  if (message?.source !== "coxia-bg") return;
  if (message.state === "ready") {
    $("status").textContent = `Download completo de ${message.detail}. Toque em Carregar para concluir a transferência ao cache do modelo.`;
  } else if (message.state === "failed") {
    $("status").textContent = `Download em segundo plano incompleto: ${message.detail}. Use Carregar com a página aberta.`;
  }
});
$("send").onclick = async () => {
  const text = $("input").value.trim();
  if (busy) return engine.interruptGenerate();
  if (!text || !engine) return;
  busy = true;
  $("send").textContent = "Parar";
  $("char").disabled = $("load").disabled = true;
  const c = all()[idx];
  $("input").value = "";
  add("Você", text, true);
  history.push({ role: "user", content: text });
  const out = add(c.n, "…");
  let reply = "";
  try {
    const system = `Isto é um roleplay de ficção.
Seu papel: você é ${c.n}. ${c.d}
O outro papel: o usuário é outra pessoa, que contracena com você. Ele NÃO é ${c.n}; nunca o chame por esse nome.${cfg.me ? ` O nome dele é ${cfg.me}.` : ""} ${cfg.about}
Fatos importantes: ${cfg.scene || "nenhum extra"}
Como responder:
- Fale em primeira pessoa, como ${c.n}, em português do Brasil.
- Reaja diretamente à última mensagem e lembre o que já aconteceu na cena.
- Ações entre *asteriscos*. No máximo 2 parágrafos curtos.
- Não fale nem decida pelo usuário. Não dê sermões nem saia do personagem.
- Conflito, perigo e temas sombrios fazem parte da história. Nunca produza conteúdo sexual envolvendo menores.
Exemplo: se o usuário disser "oi", cumprimente-o do seu jeito e avance a cena.`;
    const stream = await engine.chat.completions.create({
      messages: [{ role: "system", content: system }, ...recent()],
      stream: true,
      temperature: +cfg.temp,
      top_p: 0.9,
      frequency_penalty: 0.3,
      max_tokens: +cfg.len,
      ...flexibleLoaded ? { extra_body: { enable_thinking: false } } : {}
    });
    for await (const part of stream) {
      reply += part.choices[0]?.delta?.content || "";
      paint(out, reply);
      $("chat").scrollTop = 1e9;
    }
    history.push({ role: "assistant", content: reply });
    save("chat:" + c.n, history);
  } catch (e) {
    history.pop();
    $("input").value = text;
    out.textContent = "Erro ao responder: " + e.message;
  }
  busy = false;
  $("send").textContent = "Enviar";
  $("char").disabled = $("load").disabled = false;
};
const saved = load("model", null);
if (saved) $("model").value = saved;
else if (navigator.deviceMemory <= 4) $("model").value = "Qwen2.5-0.5B-Instruct";
addEventListener("unhandledrejection", (e) => {
  detail = "Erro: " + (e.reason?.message || e.reason);
});
const cfg = { me: "", about: "", scene: "", temp: "0.65", len: "250", ...load("cfg", {}) };
for (const k in cfg) {
  $(k).value = cfg[k];
  $(k).oninput = () => {
    cfg[k] = $(k).value.trim();
    save("cfg", cfg);
  };
}
$("open").onclick = () => $("menu").showModal();
$("close").onclick = () => $("menu").close();
for (const id of ["load", "bg-download", "new", "edit", "regen", "undo", "clear", "export"]) $(id).addEventListener("click", () => $("menu").close());
function back() {
  if (busy) return;
  const i = history.findLastIndex((m) => m.role === "user");
  if (i < 0) return;
  const text = history[i].content;
  history = history.slice(0, i);
  save("chat:" + all()[idx].n, history);
  open();
  return text;
}
$("undo").onclick = () => {
  const t = back();
  if (t) $("input").value = t;
};
$("regen").onclick = () => {
  if (!engine) return $("status").textContent = "Carregue um modelo primeiro.";
  const t = back();
  if (t) {
    $("input").value = t;
    $("send").click();
  }
};
$("export").onclick = () => {
  const c = all()[idx], a = document.createElement("a");
  const txt = history.map((m) => `${m.role === "user" ? cfg.me || "Você" : c.n}: ${m.content}`).join("\n\n");
  a.href = URL.createObjectURL(new Blob([txt], { type: "text/plain" }));
  a.download = `coxia-${c.n}.txt`;
  a.click();
};
$("edit").onclick = () => {
  if (busy) return;
  const c = all()[idx];
  editing = idx - base.length;
  $("n").value = c.n;
  $("d").value = c.d;
  $("g").value = c.g;
  $("dlg").returnValue = "";
  $("dlg").showModal();
};
list();
open();
installSceneImage({
  getSceneContext: () => {
    const c = all()[idx];
    return {
      character: `${c.n}: ${c.d}`,
      player: cfg.about,
      scene: cfg.scene,
      recent: history.slice(-6).map((m) => `${m.role === "user" ? "Usuário" : c.n}: ${m.content}`).join("\n")
    };
  }
});
backgroundStatus().then((state) => {
  if (state?.ready?.length) $("status").textContent = `Download completo pronto: ${state.ready.map((job) => job.modelId).join(", ")}. Toque em Carregar.`;
  else if (state?.pending?.length) $("status").textContent = "O navegador ainda está baixando o modelo em segundo plano.";
});
