// requestAnimationFrame can stall entirely when the tab/pane is not being
// composited, which freezes pdf.js rendering mid-page. Hybrid shim: use the
// real frame when it arrives, otherwise fall through on a 60ms timer.
{
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCancel = window.cancelAnimationFrame.bind(window);
  const pending = new Map();
  let seq = 1;
  window.requestAnimationFrame = (cb) => {
    const id = seq++;
    const run = (t) => { if (pending.delete(id)) cb(t); };
    const rafId = nativeRaf(run);
    const toId = setTimeout(() => run(performance.now()), 60);
    pending.set(id, { rafId, toId });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    const e = pending.get(id);
    if (e) { pending.delete(id); nativeCancel(e.rafId); clearTimeout(e.toId); }
  };
}

import * as pdfjsLib from "./vendor/pdfjs/build/pdf.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = "./vendor/pdfjs/build/pdf.worker.mjs";

const $ = (sel) => document.querySelector(sel);

const state = {
  pdf: null,
  docId: null,
  fileName: "",
  numPages: 0,
  currentPage: 1,
  scale: 1.15,
  pageTexts: [],          // extracted text per page (1-based index)
  overview: "",           // whole-document flow summary (Korean)
  overviewBusy: false,
  pageSummaryBusy: false,
  model: localStorage.getItem("pr-model") || "exaone3.5:7.8b",
  ollamaOk: false,
  renderTasks: new Map(), // pageNum -> render promise
  summaryAbort: null,
  visionModel: null,      // 그림 설명용 비전 모델 (설치되어 있으면 자동 감지)
  keyTerms: [],           // 이 논문에서 자주 등장하는 핵심 용어 (영어 원문 유지 강제용)
};

const SYSTEM_PROMPT =
  "너는 영어 논문을 읽는 한국인 연구자를 돕는 전문 조수다. 항상 한국어로 답한다. " +
  "단, 주요 전문용어(technical term)는 한국어로 번역하지 말고 영어 원어 그대로 표기한다 " +
  "(예: trace tree, type specialization, loss function). 처음 나올 때만 괄호로 짧은 한국어 설명을 붙일 수 있다. " +
  "간결하고 정확하게 쓴다. " +
  "반드시 제공된 논문 원문·발췌에 근거해서만 설명한다(팩트 기반). " +
  "근거가 없는 내용은 추측하거나 지어내지 말고 '논문에서 확인되지 않는다'고 말한다. " +
  "객관적 사실만 서술하고 과장이나 주관적 평가를 덧붙이지 않는다.";

/* ================= IndexedDB cache ================= */
const db = {
  _db: null,
  async open() {
    if (this._db) return this._db;
    this._db = await new Promise((res, rej) => {
      const req = indexedDB.open("paperreader", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("cache");
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    return this._db;
  },
  async get(key) {
    const d = await this.open();
    return new Promise((res) => {
      const req = d.transaction("cache").objectStore("cache").get(key);
      req.onsuccess = () => res(req.result ?? null);
      req.onerror = () => res(null);
    });
  },
  async set(key, val) {
    const d = await this.open();
    return new Promise((res) => {
      const tx = d.transaction("cache", "readwrite");
      tx.objectStore("cache").put(val, key);
      tx.oncomplete = () => res();
      tx.onerror = () => res();
    });
  },
};

/* ================= Ollama ================= */
async function checkOllama() {
  const chip = $("#ollama-status");
  const text = $("#status-text");
  try {
    const r = await fetch("/ollama/tags");
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    const models = (j.models || []).map((m) => m.name);
    state.ollamaOk = true;
    chip.className = "status-chip ok";
    const sel = $("#model-select");
    sel.innerHTML = "";
    if (models.length === 0) {
      text.textContent = "모델 없음";
      sel.innerHTML = "<option>모델을 설치하세요</option>";
      return;
    }
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      sel.appendChild(opt);
    }
    const preferred = models.find((m) => m === state.model) ||
      models.find((m) => m.startsWith("exaone")) || models[0];
    state.model = preferred;
    sel.value = preferred;
    text.textContent = "AI 준비됨";
    // 비전 모델 감지 (그림 설명 기능)
    state.visionModel =
      models.find((m) => m.startsWith("qwen2.5vl")) ||
      models.find((m) => /llava|vision|gemma3|minicpm-v|moondream/i.test(m)) || null;
    const figBtn = $("#btn-figure");
    if (figBtn) {
      figBtn.title = state.visionModel
        ? `그림 설명 (G): 누른 뒤 그림 위에 박스를 드래그 — ${state.visionModel}`
        : "비전 모델이 없습니다. 'ollama pull qwen2.5vl:7b' 후 사용 가능";
    }
  } catch {
    state.ollamaOk = false;
    chip.className = "status-chip err";
    text.textContent = "Ollama 꺼짐";
  }
}

// 자주 쓰이는 기술 용어의 한글 음차 → 영어 복원 사전 (이 논문에 실제 등장하는 용어에만 적용)
const TRANSLIT_MAP = {
  "키프레임": "keyframe", "키 프레임": "keyframe",
  "파이프라인": "pipeline", "오도메트리": "odometry",
  "포즈 그래프": "pose graph", "포즈그래프": "pose graph",
  "옵티컬 플로우": "optical flow", "번들 어저스트먼트": "bundle adjustment",
  "루프 클로저": "loop closure", "트랜스포머": "transformer",
  "어텐션": "attention", "컨볼루션": "convolution",
  "그래디언트": "gradient", "백프로파게이션": "backpropagation",
  "오버피팅": "overfitting", "파인튜닝": "fine-tuning", "파인 튜닝": "fine-tuning",
  "데이터셋": "dataset", "벤치마크": "benchmark", "베이스라인": "baseline",
  "인코더": "encoder", "디코더": "decoder", "임베딩": "embedding",
  "레이턴시": "latency", "스루풋": "throughput", "캘리브레이션": "calibration",
  "쿼터니언": "quaternion", "트래킹": "tracking", "리샘플링": "resampling",
};
let translitFixes = []; // [한글표기, 영어] — 문서 로드 시 계산

function computeTranslitFixes() {
  const corpus = state.pageTexts.join(" ").toLowerCase();
  translitFixes = Object.entries(TRANSLIT_MAP)
    .filter(([, en]) => corpus.includes(en) || corpus.includes(en.replace("-", "")));
}

// 모델 출력 후처리: ① "한글음차(english)" 병기 → 영어만 ② 맨몸 음차 → 영어 복원
function enforceKeyTerms(text) {
  let out = text;
  for (const t of state.keyTerms) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`[가-힣][가-힣\\s·]{0,14}\\s*\\(\\s*(${esc})(s|es)?\\s*\\)`, "gi"), "$1");
  }
  for (const [ko, en] of translitFixes) {
    out = out.split(ko).join(en);
  }
  return out;
}

// Streamed chat. onDelta(fullTextSoFar) is called as tokens arrive.
// opts: { model, images (base64[]), numCtx } — 비전 모델 호출 등에 사용
async function chat(userPrompt, onDelta, signal, opts = {}) {
  const userMsg = { role: "user", content: userPrompt };
  if (opts.images) userMsg.images = opts.images;
  const res = await fetch("/ollama/chat", {
    method: "POST",
    signal,
    body: JSON.stringify({
      model: opts.model || state.model,
      stream: true,
      options: { temperature: 0.3, num_ctx: opts.numCtx || 8192 },
      messages: [
        {
          role: "system",
          content: SYSTEM_PROMPT + (state.keyTerms.length
            ? `\n이 논문의 핵심 용어 목록 — 아래 용어(및 그 변형)는 절대 한국어로 번역하지 말고 반드시 영어 원문 그대로 써라: ${state.keyTerms.join(", ")}`
            : ""),
        },
        userMsg,
      ],
    }),
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "", full = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      if (j.error) throw new Error(j.error);
      if (j.message?.content) {
        full += j.message.content;
        onDelta?.(enforceKeyTerms(full));
      }
    }
  }
  return enforceKeyTerms(full);
}

/* ================= tiny markdown renderer ================= */
function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function mdToHtml(md) {
  const lines = escapeHtml(md).split("\n");
  let html = "", inList = false;
  const inline = (s) =>
    s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
     .replace(/`([^`]+)`/g, "<code>$1</code>");
  for (let line of lines) {
    const t = line.trim();
    const li = t.match(/^[-*•]\s+(.*)/) || t.match(/^\d+[.)]\s+(.*)/);
    if (li) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(li[1])}</li>`;
      continue;
    }
    if (inList) { html += "</ul>"; inList = false; }
    const h = t.match(/^#{1,4}\s+(.*)/);
    if (h) { html += `<h3>${inline(h[1])}</h3>`; continue; }
    if (t === "") { html += "<div style='height:6px'></div>"; continue; }
    html += `<p style="margin:4px 0">${inline(t)}</p>`;
  }
  if (inList) html += "</ul>";
  return html;
}

/* ================= PDF loading & rendering ================= */
async function openPdf(file) {
  const buf = await file.arrayBuffer();
  // stable doc id: sha-256 of first 256KB + size
  const head = buf.slice(0, 262144);
  const digest = await crypto.subtle.digest("SHA-256", head);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  state.docId = hex.slice(0, 20) + "-" + buf.byteLength;
  state.fileName = file.name;

  const pdf = await pdfjsLib.getDocument({
    data: buf,
    cMapUrl: "./vendor/pdfjs/web/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "./vendor/pdfjs/web/standard_fonts/",
  }).promise;

  state.pdf = pdf;
  state.numPages = pdf.numPages;
  state.currentPage = 1;
  state.pageTexts = new Array(pdf.numPages + 1).fill("");
  state.overview = "";
  state.keyTerms = [];
  resetChat();

  $("#drop-hint").hidden = true;
  $("#page-controls").hidden = false;
  document.title = `${file.name} — PaperReader`;

  buildPageShells();
  updatePageIndicator();
  extractAllText().then(() => {
    autoLoadOverview();
    schedulePageSummary(true);
  });
}

function pageWidthCss() {
  return Math.min($("#viewer").clientWidth - 48, 900) * state.scale;
}

function buildPageShells() {
  const viewer = $("#viewer");
  viewer.innerHTML = "";
  state.renderTasks.clear();
  for (let i = 1; i <= state.numPages; i++) {
    const div = document.createElement("div");
    div.className = "page";
    div.dataset.page = i;
    div.innerHTML = `<div class="loading-tag">${i} 페이지 준비 중…</div>`;
    viewer.appendChild(div);
  }
  // rough initial height so scrollbar is sane (A4 ratio)
  const w = pageWidthCss();
  for (const p of viewer.children) {
    p.style.width = w + "px";
    p.style.height = w * 1.4142 + "px";
  }
  renderVisiblePages();
}

// scroll-position based lazy rendering (works even without compositor frames)
function renderVisiblePages() {
  const viewer = $("#viewer");
  if (!state.pdf || !viewer.children.length) return;
  const top = viewer.scrollTop - 900;
  const bottom = viewer.scrollTop + viewer.clientHeight + 900;
  for (const p of viewer.children) {
    const pTop = p.offsetTop, pBottom = pTop + p.offsetHeight;
    if (pBottom >= top && pTop <= bottom) renderPage(Number(p.dataset.page));
  }
}

async function renderPage(num) {
  if (state.renderTasks.has(num)) return;
  const holder = $(`#viewer .page[data-page="${num}"]`);
  if (!holder) return;
  const task = (async () => {
    const page = await state.pdf.getPage(num);
    const cssWidth = pageWidthCss();
    const baseVp = page.getViewport({ scale: 1 });
    const scale = cssWidth / baseVp.width;
    const vp = page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width * dpr);
    canvas.height = Math.floor(vp.height * dpr);
    holder.style.width = vp.width + "px";
    holder.style.height = vp.height + "px";
    holder.style.setProperty("--scale-factor", scale);

    await page.render({
      canvasContext: canvas.getContext("2d"),
      viewport: vp,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    }).promise;

    const textDiv = document.createElement("div");
    textDiv.className = "textLayer";
    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: page.streamTextContent(),
      container: textDiv,
      viewport: vp,
    });
    await textLayer.render();

    holder.innerHTML = "";
    holder.appendChild(canvas);
    holder.appendChild(textDiv);
  })();
  state.renderTasks.set(num, task);
  task.catch((e) => {
    console.error("renderPage", num, e);
    state.renderTasks.delete(num);
  });
}

function rerenderAll() {
  if (!state.pdf) return;
  const viewer = $("#viewer");
  const ratio = viewer.scrollTop / Math.max(viewer.scrollHeight, 1);
  buildPageShells();
  setTimeout(() => {
    viewer.scrollTop = ratio * viewer.scrollHeight;
    renderVisiblePages();
  }, 0);
}

/* ---------- current page tracking ---------- */
function detectCurrentPage() {
  const viewer = $("#viewer");
  const mid = viewer.scrollTop + viewer.clientHeight * 0.4;
  let cur = 1;
  for (const p of viewer.children) {
    const top = p.offsetTop, bottom = top + p.offsetHeight;
    if (mid >= top && mid <= bottom + 16) { cur = Number(p.dataset.page); break; }
  }
  if (cur !== state.currentPage) {
    state.currentPage = cur;
    updatePageIndicator();
    schedulePageSummary();
  }
}

function updatePageIndicator() {
  $("#page-indicator").textContent = `${state.currentPage} / ${state.numPages}`;
  $("#zoom-indicator").textContent = Math.round((state.scale / 1.15) * 100) + "%";
}

function scrollToPage(num) {
  const p = $(`#viewer .page[data-page="${num}"]`);
  if (p) $("#viewer").scrollTo({ top: p.offsetTop - 12, behavior: "smooth" });
}

/* ================= text extraction ================= */
async function extractAllText() {
  for (let i = 1; i <= state.numPages; i++) {
    const page = await state.pdf.getPage(i);
    const tc = await page.getTextContent();
    let text = "";
    for (const item of tc.items) {
      text += item.str;
      text += item.hasEOL ? "\n" : " ";
    }
    state.pageTexts[i] = text.replace(/[ \t]+/g, " ").trim();
  }
  computeKeyTerms();
}

// 논문에서 자주 등장하는 개념어(단어·2단어 조합)를 추출 — "영어 원문 유지" 강제 목록으로 사용
const TERM_STOPWORDS = new Set(("the and with that this from for are was were have has been which their these those such can " +
  "will would could should using used use uses our its also than more most other into only over between each both when where " +
  "while however thus therefore based results result section sections paper figure table shown show shows proposed approach " +
  "approaches method methods system systems data time order terms given well due new two three one not all but they them then " +
  "there some many very high low large small different first second third respectively values value work works related since " +
  "further within without against per via same case cases number total available presented described introduced achieved " +
  "compared comparison performance evaluation experiments experimental " +
  // 저작권·출판 상용구 (개념어가 아님)
  "authorized licensed limited downloaded restrictions apply xplore ieee proc conf trans journal vol arxiv doi springer " +
  "university institute department press wiley elsevier online https http " +
  "switzerland germany france italy china japan korea india usa america europe zurich rich london berlin paris").split(" "));
function computeKeyTerms() {
  // 매 페이지 반복되는 상용구 줄(저작권 문구 등)은 제외 — 숫자를 지워 정규화해 비교
  const lineCount = {};
  for (let p = 1; p <= state.numPages; p++) {
    for (const ln of (state.pageTexts[p] || "").split("\n")) {
      const t = ln.trim().replace(/\d+/g, "#");
      if (t.length > 10) lineCount[t] = (lineCount[t] || 0) + 1;
    }
  }
  const boilerThreshold = Math.max(3, Math.ceil(state.numPages * 0.4));
  const boiler = new Set(Object.entries(lineCount)
    .filter(([, c]) => c >= boilerThreshold).map(([t]) => t));
  let corpus = "";
  for (let p = 1; p <= state.numPages; p++) {
    corpus += (state.pageTexts[p] || "").split("\n")
      .filter((ln) => !boiler.has(ln.trim().replace(/\d+/g, "#"))).join(" ") + " ";
  }
  const words = (corpus.toLowerCase().match(/[a-z][a-z\-]{3,}/g) || []);
  const freq = {}, bigrams = {};
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!TERM_STOPWORDS.has(w)) freq[w] = (freq[w] || 0) + 1;
    if (i + 1 < words.length) {
      const w2 = words[i + 1];
      if (w !== w2 && !TERM_STOPWORDS.has(w) && !TERM_STOPWORDS.has(w2)) {
        const k = w + " " + w2;
        bigrams[k] = (bigrams[k] || 0) + 1;
      }
    }
  }
  const topBi = Object.entries(bigrams).filter(([, c]) => c >= 5)
    .sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k]) => k);
  const inBi = new Set(topBi.flatMap((k) => k.split(" ")));
  const topWords = Object.entries(freq).filter(([w, c]) => c >= 8 && !inBi.has(w))
    .sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k);
  state.keyTerms = [...topBi, ...topWords].slice(0, 18);
  computeTranslitFixes();
}

/* ================= overview (whole-paper flow) ================= */
async function autoLoadOverview() {
  const cached = await db.get(`${state.docId}:overview:v2`);
  if (cached) {
    state.overview = cached;
    $("#overview-content").innerHTML = mdToHtml(cached);
    $("#overview-status").textContent = "저장된 요약 불러옴";
    return;
  }
  if (state.ollamaOk) generateOverview();
}

async function generateOverview() {
  if (state.overviewBusy || !state.pdf) return;
  if (!state.ollamaOk) { toast("Ollama가 실행 중이 아닙니다"); return; }
  state.overviewBusy = true;
  const out = $("#overview-content");
  const status = $("#overview-status");
  try {
    const all = state.pageTexts
      .map((t, i) => (t ? `[p.${i}] ${t}` : ""))
      .filter(Boolean)
      .join("\n\n");
    // 긴 논문(학위논문급)도 LLM 호출이 폭증하지 않도록: 청크 크기를 늘리고 최대 16개로 샘플링
    const CHUNK = Math.min(14000, Math.max(7000, Math.ceil(all.length / 12)));
    let chunks = [];
    for (let i = 0; i < all.length; i += CHUNK) chunks.push(all.slice(i, i + CHUNK));
    if (chunks.length > 16) {
      const step = chunks.length / 16;
      chunks = Array.from({ length: 16 }, (_, i) => chunks[Math.floor(i * step)]);
    }

    const parts = [];
    for (let i = 0; i < chunks.length; i++) {
      status.innerHTML = `<span class="spinner"></span>논문 훑는 중… (${i + 1}/${chunks.length})`;
      out.innerHTML = `<p class="gen-note">전체 흐름 지도를 만드는 중입니다. 논문 길이에 따라 1~3분 걸립니다.<br>그 동안에도 단어 클릭·페이지 정리는 그대로 쓸 수 있어요.</p>`;
      const part = await chat(
        `다음은 영어 논문의 일부다(페이지 번호는 [p.N]으로 표시).\n\n${chunks[i]}\n\n이 부분의 핵심 내용을 한국어 3~5문장으로 요약하라. 요약만 출력하라.`
      );
      parts.push(`(${i + 1}번째 부분) ${part}`);
    }

    status.innerHTML = `<span class="spinner"></span>전체 흐름 정리 중…`;
    const overview = await chat(
      `다음은 논문 "${state.fileName}"을 앞에서부터 순서대로 나눠 요약한 것이다.\n\n${parts.join("\n\n")}\n\n` +
      `이를 바탕으로 아래 형식의 마크다운으로 정리하라:\n` +
      `### 한 줄 요약\n(논문이 무엇을 하는지 한 문장)\n\n### 전체 흐름\n(도입→방법→실험→결론처럼, 논문이 어떤 순서로 이야기를 전개하는지 불릿 4~7개)\n\n### 핵심 용어\n(이 논문을 이해하는 데 꼭 필요한 용어 5개와 짧은 뜻. 용어는 영어 원어 그대로 쓰고 뜻만 한국어로)`,
      (txt) => { out.innerHTML = mdToHtml(txt); }
    );
    state.overview = overview;
    await db.set(`${state.docId}:overview:v2`, overview);
    status.textContent = "완료 (저장됨)";
  } catch (e) {
    status.textContent = "";
    out.innerHTML = `<p class="placeholder">전체 흐름 생성 실패: ${escapeHtml(String(e.message || e))}</p>`;
  } finally {
    state.overviewBusy = false;
  }
}

function overviewSnippet() {
  return state.overview ? state.overview.slice(0, 1200) : "(아직 없음)";
}

/* ================= page summary ================= */
let summaryTimer = null;
function schedulePageSummary(immediate = false) {
  if (!$("#auto-summary").checked && !immediate) return;
  clearTimeout(summaryTimer);
  summaryTimer = setTimeout(() => summarizeCurrentPage(), immediate ? 200 : 900);
}

async function summarizeCurrentPage(force = false) {
  if (!state.pdf) return;
  const num = state.currentPage;
  const out = $("#page-summary");
  const key = `${state.docId}:page:${num}:${state.model}:v2`;

  if (!force) {
    const cached = await db.get(key);
    if (cached) {
      out.innerHTML = `<p class="gen-note">📑 ${num}페이지 (저장된 정리)</p>` + mdToHtml(cached);
      return;
    }
  }
  if (!state.ollamaOk) {
    out.innerHTML = `<p class="placeholder">Ollama가 실행 중이 아닙니다.<br>모델 설치가 끝나면 자동으로 연결됩니다.</p>`;
    return;
  }
  const text = state.pageTexts[num];
  if (!text) {
    out.innerHTML = `<p class="placeholder">이 페이지에서 추출된 텍스트가 없습니다.<br>(그림·스캔본 페이지일 수 있어요)</p>`;
    return;
  }

  state.summaryAbort?.abort();
  const ctrl = new AbortController();
  state.summaryAbort = ctrl;

  out.innerHTML = `<p class="gen-note"><span class="spinner"></span>${num}페이지 정리 중…</p>`;
  try {
    const result = await chat(
      `논문 전체 흐름(참고용):\n${overviewSnippet()}\n\n` +
      `다음은 이 논문의 ${num}페이지 원문이다:\n"""\n${text.slice(0, 6000)}\n"""\n\n` +
      `이 페이지를 한국어로 정리하라:\n` +
      `### 이 페이지 내용\n(핵심 내용 불릿 3~6개, 수식·그림이 언급되면 무엇을 뜻하는지 포함)\n\n### 짚고 갈 것\n(이해에 필요한 배경지식이나 까다로운 표현 1~3개, 없으면 생략)\n\n전문용어는 한국어로 번역하지 말고 영어 원어 그대로 써라.${keyTermsClause()} 페이지에 없는 내용은 지어내지 마라.`,
      (txt) => {
        if (state.currentPage === num)
          out.innerHTML = `<p class="gen-note">📑 ${num}페이지</p>` + mdToHtml(txt);
      },
      ctrl.signal
    );
    await db.set(key, result);
  } catch (e) {
    if (e.name !== "AbortError" && state.currentPage === num)
      out.innerHTML = `<p class="placeholder">정리 실패: ${escapeHtml(String(e.message || e))}</p>`;
  }
}

/* ================= word / selection lookup ================= */
function addLookupCard(kind, title) {
  const list = $("#lookup-list");
  list.querySelector(".placeholder")?.remove();
  const card = document.createElement("div");
  card.className = "lookup-card";
  card.innerHTML =
    `<div class="lk-head"><span class="lk-word"></span><span class="lk-kind">${kind}</span></div>` +
    `<div class="lk-body"><span class="spinner"></span>생각 중…</div>`;
  card.querySelector(".lk-word").textContent = title;
  list.prepend(card);
  switchTab("lookup");
  return card.querySelector(".lk-body");
}

async function lookupWord(word, context) {
  window.__prLast = { kind: "word", word, context }; // 디버그/테스트 훅
  if (!state.ollamaOk) { toast("Ollama가 아직 실행 중이 아닙니다"); return; }
  const body = addLookupCard("단어", word);
  try {
    await chat(
      `논문 문맥:\n"""${context}"""\n\n` +
      `위 문맥에 나온 단어 "${word}"를 설명하라. 형식:\n` +
      `**문맥상 뜻**: 이 논문에서 어떤 의미로 쓰였는지 1~2문장\n**일반 뜻**: 사전적 의미를 간단히\n\n다른 말은 붙이지 마라.`,
      (txt) => { body.innerHTML = mdToHtml(txt); }
    );
  } catch (e) {
    body.innerHTML = `<span style="color:var(--danger)">실패: ${escapeHtml(String(e.message || e))}</span>`;
  }
}

async function translateSelection(sel) {
  if (!state.ollamaOk) { toast("Ollama가 아직 실행 중이 아닙니다"); return; }
  const short = sel.length > 42 ? sel.slice(0, 42) + "…" : sel;
  const body = addLookupCard("해석", short);
  try {
    await chat(
      `다음은 영어 논문의 한 부분이다:\n"""${sel.slice(0, 3000)}"""\n\n` +
      `자연스러운 한국어로 번역하라. 단, 전문용어는 한국어로 번역하지 말고 영어 원어 그대로 써라.${keyTermsClause()} ` +
      `번역이 까다로운 표현이 있으면 마지막에 "**참고**:" 로 한 줄 해설을 붙여라.`,
      (txt) => { body.innerHTML = mdToHtml(txt); }
    );
  } catch (e) {
    body.innerHTML = `<span style="color:var(--danger)">실패: ${escapeHtml(String(e.message || e))}</span>`;
  }
}

async function roleOfSelection(sel) {
  if (!state.ollamaOk) { toast("Ollama가 아직 실행 중이 아닙니다"); return; }
  const short = sel.length > 42 ? sel.slice(0, 42) + "…" : sel;
  const body = addLookupCard("흐름 속 역할", short);
  try {
    await chat(
      `논문 전체 흐름:\n${overviewSnippet()}\n\n` +
      `다음 문단(논문 ${state.currentPage}페이지 부근):\n"""${sel.slice(0, 3000)}"""\n\n` +
      `형식:\n**요지**: 이 문단이 말하는 것 1~2문장\n**흐름에서 역할**: 논문 전체 전개에서 이 문단이 맡은 역할 2~3문장 (예: 앞선 주장의 근거 제시, 방법의 한계 인정, 다음 절의 실험 동기 부여 등)`,
      (txt) => { body.innerHTML = mdToHtml(txt); }
    );
  } catch (e) {
    body.innerHTML = `<span style="color:var(--danger)">실패: ${escapeHtml(String(e.message || e))}</span>`;
  }
}

/* ---------- text map: span offsets + line/paragraph geometry ---------- */
const CAPTION_RE = /^\s*(Fig\.|Figure|FIGURE|TABLE|Table)\s*(\d|[IVXLC]+\b)/;

// 머리글/바닥글 판정: 위치 밴드 + 내용 패턴("KÜHNE et al.: ..." / 페이지 번호 / 전부 대문자 러닝헤드)
function isHeaderFooterLine(lineText, topRatio) {
  if (topRatio < 0.065 || topRatio > 0.93) return true;
  if (topRatio < 0.12) {
    const t = lineText.trim();
    if (/^\d{1,5}$/.test(t)) return true;                 // 페이지 번호
    if (/et al\.?\s*:/i.test(t)) return true;             // 러닝 헤드 "저자 et al.: 제목"
    if (t.length > 14 && !/[a-z]/.test(t)) return true;   // 전부 대문자(저널명 등)
  }
  return false;
}

// 스팬들을 시각적 라인으로 묶고, 여백 줄을 제외한 본문 텍스트 스트림을 만든다.
// 캡션·별도 블록 경계에는 "\n"(하드 경계)을 넣어 문장이 블록을 넘지 않게 한다.
function layerTextMap(layer) {
  if (layer._prMap) return layer._prMap;
  const layerH = layer.offsetHeight || 1;
  const raw = [];
  for (const el of layer.querySelectorAll("span")) {
    const node = el.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE || !el.textContent.length) continue;
    raw.push({
      el, node, start: -1, end: -1,
      top: el.offsetTop, left: el.offsetLeft,
      right: el.offsetLeft + el.offsetWidth, height: el.offsetHeight || 10,
    });
  }
  const hs = raw.map((i) => i.height).sort((a, b) => a - b);
  const lh = hs[Math.floor(hs.length / 2)] || 12;

  // 시각적 라인 구성 — 세로 "구간 겹침" 기준 (인라인 수식의 위/아래 첨자가
  // 몇 px 어긋나도 같은 라인으로 묶인다). 최근 2개 라인까지 재합류 허용.
  const lines = [];
  const overlapRatio = (L, it) => {
    const top = Math.max(L.minTop, it.top);
    const bot = Math.min(L.maxBot, it.top + it.height);
    return (bot - top) / Math.max(1, it.height);
  };
  for (const it of raw) {
    let target = null;
    for (let j = lines.length - 1; j >= Math.max(0, lines.length - 2); j--) {
      if (overlapRatio(lines[j], it) > 0.4) { target = lines[j]; break; }
    }
    if (target) {
      target.items.push(it);
      target.left = Math.min(target.left, it.left);
      target.right = Math.max(target.right, it.right);
      target.minTop = Math.min(target.minTop, it.top);
      target.maxBot = Math.max(target.maxBot, it.top + it.height);
    } else {
      lines.push({
        items: [it], left: it.left, right: it.right,
        minTop: it.top, maxBot: it.top + it.height,
      });
    }
  }
  for (const L of lines) {
    L.top = L.minTop;
    L.items.sort((a, b) => a.left - b.left); // 수식 등으로 어긋난 순서를 화면 순서로
  }
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    L.text = L.items.map((x) => x.el.textContent).join(" ");
    L.margin = isHeaderFooterLine(L.text, L.top / layerH);
    // 캡션, 또는 소문자가 전혀 없는 줄(표 제목·섹션 제목의 small-caps)은 블록 경계로 취급
    L.caption = CAPTION_RE.test(L.text) ||
      (!/[a-z]/.test(L.text) && L.text.replace(/[^A-Za-z]/g, "").length > 10);
  }
  // 그림 내부의 짧은 라벨 조각(축 숫자·범례 등): 아주 짧거나, 짧으면서 위아래로 뚝 떨어진 줄
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    const len = L.text.replace(/\s+/g, "").length;
    const gapUp = i > 0 ? Math.abs(L.top - lines[i - 1].top) : 1e9;
    const gapDn = i < lines.length - 1 ? Math.abs(lines[i + 1].top - L.top) : 1e9;
    L.junk = len <= 2 || (len <= 10 && gapUp > lh * 1.9 && gapDn > lh * 1.9);
  }

  // 본문 텍스트 스트림 (여백 줄은 offset 없이 건너뜀)
  let text = "";
  const items = [];
  let prev = null;
  for (const L of lines) {
    if (L.margin || L.junk) { items.push(...L.items); continue; }
    if (prev) {
      const dy = L.top - prev.top;
      // 위로 점프하면서 오른쪽 칼럼으로 이동 = 정상 칼럼 흐름 (그림이 칼럼 상단을 차지해도 동작)
      const columnJump = dy < 0 && L.left > prev.left + lh * 4;
      const hard = L.caption || prev.caption || dy > lh * 1.9 || (dy < 0 && !columnJump);
      text += hard ? "\n" : " ";
    }
    for (let i = 0; i < L.items.length; i++) {
      if (i > 0) text += " ";
      const it = L.items[i];
      it.start = text.length;
      text += it.el.textContent;
      it.end = text.length;
      items.push(it);
    }
    prev = L;
  }
  const map = { text, items, layerH, lh, lines };
  layer._prMap = map;
  return map;
}

function globalOffsetAtPoint(layer, x, y, fallbackEl) {
  let node = null, offset = 0;
  if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos) { node = pos.offsetNode; offset = pos.offset; }
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    if (range) { node = range.startContainer; offset = range.startOffset; }
  }
  const map = layerTextMap(layer);
  let item = (node && node.nodeType === Node.TEXT_NODE)
    ? map.items.find((it) => it.node === node)
    : null;
  if (!item && fallbackEl) {
    // caret API can miss (e.g. exact glyph edges) — fall back to the clicked span
    item = map.items.find((it) => it.el === fallbackEl);
    if (item) offset = Math.floor((item.end - item.start) / 2);
  }
  // 머리글/바닥글(start<0)은 문장·문단 대상에서 제외 — 드래그로는 여전히 선택 가능
  if (!item || item.start < 0) return null;
  return { map, idx: Math.min(item.start + offset, item.end - 1) };
}

// Expand [idx] to sentence boundaries, skipping common abbreviations.
// 마지막 [^A-Za-z][A-Z]$ = "A." 같은 1글자 이니셜만 예외 (VPR. IMU. 같은 약어 문장 끝은 정상 종결)
const ABBREV_RE = /(?:e\.g|i\.e|et al|etc|vs|cf|Fig|Figs|Eq|Eqs|Sec|Tab|Ref|Refs|No|Dr|Mr|Ms|Prof|approx|resp|w\.r\.t|(?:^|[^A-Za-z])[A-Z])$/;
// i 위치가 문장 끝이면 (닫는 괄호·따옴표 포함한) 끝 위치를, 아니면 -1을 반환
function sentenceEndAt(text, i) {
  if (!/[.!?]/.test(text[i])) return -1;
  // "...(2019)." 같은 닫는 괄호/따옴표는 문장에 포함
  let j = i + 1;
  while (j < text.length && /["'’)\]]/.test(text[j])) j++;
  if (j < text.length && !/\s/.test(text[j])) return -1;
  // 다음 문장은 대문자·숫자·여는 괄호로 시작해야 진짜 문장 경계로 인정
  let k = j;
  while (k < text.length && /\s/.test(text[k])) k++;
  if (k < text.length && !/[A-Z0-9(["“]/.test(text[k])) return -1;
  if (ABBREV_RE.test(text.slice(Math.max(0, i - 6), i))) return -1;
  return j;
}
function sentenceBounds(text, idx) {
  let start = 0, end = text.length;
  for (let i = idx - 1; i > 0; i--) {
    if (text[i] === "\n") { start = i + 1; break; }  // 블록(캡션 등) 경계는 넘지 않음
    const e = sentenceEndAt(text, i);
    if (e >= 0) { start = e; break; }
  }
  for (let i = Math.max(idx, start); i < text.length; i++) {
    if (text[i] === "\n") { end = i; break; }
    const e = sentenceEndAt(text, i);
    if (e >= 0) { end = e; break; }
  }
  while (start < end && /\s/.test(text[start])) start++;
  return { start, end };
}

// Group spans into visual lines, then expand the clicked line to a paragraph:
// breaks at column/page jumps, large vertical gaps, first-line indents, and
// short (ragged) line endings.
function paragraphBounds(map, idx) {
  const item = map.items.find((it) => it.start >= 0 && idx >= it.start && idx < it.end);
  if (!item) return null;
  // 기준 줄 높이: 클릭한 글자가 첨자처럼 작으면 페이지 중앙값으로 보정
  const lh = Math.max(item.height || 0, map.lh || 12);

  // 여백·캡션·그림조각 줄을 제외한 본문 라인들 (맵 구축 때 계산됨)
  const lines = map.lines.filter((L) => !L.margin && !L.junk && !L.caption);
  if (!lines.length) return null;
  const li = lines.findIndex((L) => L.items.includes(item));
  if (li < 0) {
    // 캡션 줄 자체를 클릭한 경우: 그 줄 하나만 반환
    const L = map.lines.find((x) => x.items.includes(item));
    const its = L ? L.items.filter((x) => x.start >= 0) : [];
    return its.length ? { start: its[0].start, end: its[its.length - 1].end } : null;
  }

  // typical right edge of this column (for ragged-end detection)
  const colRight = (i) => {
    let best = lines[i].right;
    for (let j = Math.max(0, i - 8); j < Math.min(lines.length, i + 9); j++) {
      if (Math.abs(lines[j].left - lines[i].left) < lh * 6) best = Math.max(best, lines[j].right);
    }
    return best;
  };
  const breakBetween = (a, b) => {
    if (lines[a].caption || lines[b].caption) return true;     // 그림/표 캡션 줄에서 끊음
    const dy = lines[b].top - lines[a].top;
    const aLine = lines[a].items, bLine = lines[b].items;
    const aEnd = aLine[aLine.length - 1].el.textContent.trimEnd();
    const bStart = bLine[0].el.textContent.trimStart();
    // 위로 점프 + 오른쪽 칼럼 이동 = 칼럼 흐름: 문장이 안 끝났으면 같은 문단으로 이어짐
    const colJump = dy < 0 && lines[b].left > lines[a].left + lh * 4;
    if (colJump) {
      if (aEnd.endsWith("-")) return false;
      if (/^[a-z]/.test(bStart)) return false;
      if (!/[.!?]["'’)\]]?$/.test(aEnd)) return false;
      return true;
    }
    if (dy < 0) return true;                                   // 그 외의 위쪽 점프
    if (dy > lh * 1.9) return true;                            // big vertical gap
    if (aEnd.endsWith("-")) return false;                      // hyphenated word continues
    if (/^[a-z]/.test(bStart)) return false;                   // paragraphs never start lowercase
    if (lines[b].left > lines[a].left + lh * 0.9) return true; // indent → new paragraph
    // 짧게 끝나는 줄 = 문단 끝. 단, 문장부호로 끝났을 때만 (쉼표 등으로 끝나면 이어지는 줄)
    if (lines[a].right < colRight(a) - lh * 2.8 && /[.!?]["'’)\]]?$/.test(aEnd)) return true;
    return false;
  };
  let s = li, e = li;
  while (s > 0 && !breakBetween(s - 1, s)) s--;
  while (e < lines.length - 1 && !breakBetween(e, e + 1)) e++;
  const first = lines[s].items[0];
  const lastLine = lines[e].items;
  const last = lastLine[lastLine.length - 1];
  return {
    start: first.start,
    end: last.end,
    atPageStart: s === 0,
    atPageEnd: e === lines.length - 1,
  };
}

// 페이지 첫 본문 문단 (앞 페이지에서 이어지는 문단을 이어붙일 때 사용)
function leadParagraphOfPage(pageNum) {
  const layer = document.querySelector(`#viewer .page[data-page="${pageNum}"] .textLayer`);
  if (!layer) return "";
  const map = layerTextMap(layer);
  // 여백·캡션이 아닌 첫 본문 라인에서 시작
  const firstLine = map.lines.find((L) => !L.margin && !L.caption && !L.junk && L.text.trim().length > 1);
  const first = firstLine?.items.find((it) => it.start >= 0);
  if (!first) return "";
  const b = paragraphBounds(map, first.start);
  if (!b) return "";
  return cleanUnit(map.text.slice(b.start, b.end));
}

// 문단 텍스트를 얻고, 페이지 끝에서 문장이 안 끝났으면 다음 페이지 첫 문단을 이어붙임
// (다음 페이지가 아직 렌더 전이면 렌더를 기다렸다가 이어붙인다)
async function paragraphTextWithContinuation(pos, layer) {
  const bounds = paragraphBounds(pos.map, pos.idx);
  if (!bounds || bounds.end <= bounds.start) return null;
  let text = cleanUnit(pos.map.text.slice(bounds.start, bounds.end));
  let continued = false;
  if (bounds.atPageEnd && !/[.!?]["'’)\]]?$/.test(text)) {
    const pageNum = Number(layer.closest(".page")?.dataset.page || 0);
    if (pageNum && pageNum < state.numPages) {
      let lead = leadParagraphOfPage(pageNum + 1);
      if (!lead) {
        try {
          renderPage(pageNum + 1);
          await state.renderTasks.get(pageNum + 1);
          lead = leadParagraphOfPage(pageNum + 1);
        } catch { /* 렌더 실패 시 이어붙임 생략 */ }
      }
      if (lead) { text = text + " " + lead; continued = true; }
    }
  }
  return { bounds, text, continued };
}

// Show what got captured. selection/Highlight API 대신 라인별로 균일한 높이의
// 둥근 사각형을 직접 그린다 — PDF span 높낮이가 제각각이어도 깔끔하게 잡힌다.
function clearCaptureHighlight() {
  document.querySelectorAll(".pr-hl").forEach((d) => d.remove());
  try { window.getSelection().removeAllRanges(); } catch {}
}

function drawHighlightRects(pageEl, rects) {
  for (const r of rects) {
    const d = document.createElement("div");
    d.className = "pr-hl";
    d.style.left = (r.x - 2) + "px";
    d.style.top = (r.y - 1.5) + "px";
    d.style.width = (r.w + 4) + "px";
    d.style.height = (r.h + 3) + "px";
    pageEl.appendChild(d);
  }
}

// pdf.js 스팬은 scaleX 변환으로 폭이 보정되므로 offsetWidth로는 정확한 위치를 알 수 없다.
// Range.getClientRects()로 실제 렌더링된 글리프 박스를 얻어 라인별로 병합한다.
function mergeLineBoxes(boxes) {
  boxes.sort((a, b) => a.y - b.y);
  const merged = [];
  for (const bx of boxes) {
    const m = merged.find((mm) => Math.abs(mm.y - bx.y) < Math.min(mm.h, bx.h) * 0.6);
    if (m) {
      const x2 = Math.max(m.x + m.w, bx.x + bx.w);
      m.x = Math.min(m.x, bx.x);
      m.w = x2 - m.x;
      m.y = Math.min(m.y, bx.y);
      m.h = Math.max(m.h, bx.h);
    } else {
      merged.push({ ...bx });
    }
  }
  return merged;
}

function highlightRange(map, start, end) {
  clearCaptureHighlight();
  let pageEl = null, pageRect = null;
  const boxes = [];
  for (const it of map.items) {
    if (it.start < 0 || it.end <= start || it.start >= end) continue;
    if (!pageEl) {
      pageEl = it.el.closest(".page");
      pageRect = pageEl.getBoundingClientRect();
    }
    try {
      const r = document.createRange();
      r.setStart(it.node, Math.max(0, start - it.start));
      r.setEnd(it.node, Math.min(it.node.length, end - it.start));
      for (const cr of r.getClientRects()) {
        if (cr.width < 0.5 || cr.height < 0.5) continue;
        boxes.push({ x: cr.left - pageRect.left, y: cr.top - pageRect.top, w: cr.width, h: cr.height });
      }
    } catch {}
  }
  if (!pageEl || !boxes.length) return;
  drawHighlightRects(pageEl, mergeLineBoxes(boxes));
}

function cleanUnit(text) {
  return text.replace(/-\s+/g, "").replace(/\s+/g, " ").trim();
}

// 각 작업 프롬프트에 직접 심는 핵심 용어 강제 문구 (로컬 모델은 시스템 프롬프트만으론 안 따름)
function keyTermsClause() {
  return state.keyTerms.length
    ? ` 특히 다음 핵심 용어는 번역·한글 음차 표기 모두 금지하고 반드시 영어 철자 그대로 써라` +
      `(틀린 예: keyframe→"키프레임"(X), pipeline→"파이프라인"(X) / 맞는 예: "keyframe을 선택한다"): ` +
      `${state.keyTerms.join(", ")}.`
    : "";
}

/* ---------- click actions: 1=단어, 2=문장, 3=문단 ---------- */
async function translateSentence(text) {
  window.__prLast = { kind: "sentence", text }; // 디버그/테스트 훅
  if (!state.ollamaOk) { toast("Ollama가 아직 실행 중이 아닙니다"); return; }
  const short = text.length > 46 ? text.slice(0, 46) + "…" : text;
  const body = addLookupCard("문장", short);
  try {
    await chat(
      `다음은 영어 논문의 한 문장이다:\n"""${text.slice(0, 1500)}"""\n\n` +
      `자연스러운 한국어로 번역하라. 단, 전문용어는 한국어로 번역하지 말고 영어 원어 그대로 써라.${keyTermsClause()} ` +
      `문장 구조가 까다로우면 마지막에 "**참고**:" 로 한 줄 해설을 붙여라. 다른 말은 붙이지 마라.`,
      (txt) => { body.innerHTML = mdToHtml(txt); }
    );
  } catch (e) {
    body.innerHTML = `<span style="color:var(--danger)">실패: ${escapeHtml(String(e.message || e))}</span>`;
  }
}

async function translateParagraph(text, continued = false) {
  window.__prLast = { kind: "paragraph", text, continued }; // 디버그/테스트 훅
  if (!state.ollamaOk) { toast("Ollama가 아직 실행 중이 아닙니다"); return; }
  const short = text.length > 46 ? text.slice(0, 46) + "…" : text;
  const body = addLookupCard(continued ? "문단 (다음 페이지 이어짐)" : "문단", short);
  try {
    await chat(
      `논문 전체 흐름(참고용):\n${overviewSnippet()}\n\n` +
      `다음은 이 논문의 한 문단이다:\n"""${text.slice(0, 3500)}"""\n\n` +
      `1) 자연스러운 한국어로 번역하라. 단, 전문용어는 한국어로 번역하지 말고 영어 원어 그대로 써라.${keyTermsClause()}\n` +
      `2) 마지막에 "**흐름에서 역할**:" 로 이 문단이 논문 전개에서 맡는 역할을 1~2문장으로 붙여라.`,
      (txt) => { body.innerHTML = mdToHtml(txt); }
    );
  } catch (e) {
    body.innerHTML = `<span style="color:var(--danger)">실패: ${escapeHtml(String(e.message || e))}</span>`;
  }
}

/* ---------- mouse handling on text layer ---------- */
let mouseDownPos = null;
document.addEventListener("mousedown", (e) => {
  mouseDownPos = { x: e.clientX, y: e.clientY };
  if (!e.target.closest("#sel-toolbar")) {
    hideSelToolbar();
    clearCaptureHighlight(); // 새 클릭/드래그 시작 시 이전 파란 표시 제거
  }
});

let clickTimer = null;
document.addEventListener("mouseup", (e) => {
  if (e.target.closest("#sel-toolbar")) return;
  const layer = e.target.closest(".textLayer");
  const detail = e.detail; // 연속 클릭 수: 1, 2, 3…
  const x = e.clientX, y = e.clientY;
  const target = e.target;
  setTimeout(() => {
    const moved = mouseDownPos ? Math.hypot(x - mouseDownPos.x, y - mouseDownPos.y) : 0;
    // 드래그 선택 → 툴바
    if (detail <= 1 && moved > 4) {
      const sel = window.getSelection();
      const selText = sel ? sel.toString().replace(/\s+/g, " ").trim() : "";
      if (selText.length >= 2) showSelToolbar(x, y, selText);
      return;
    }
    if (!layer || moved > 4) return;
    // 클릭 수가 확정될 때까지 잠깐 대기 (더블/트리플 클릭이면 이전 타이머 취소)
    clearTimeout(clickTimer);
    clickTimer = setTimeout(async () => {
      if (detail === 1) {
        const hit = wordAtPoint(x, y);
        if (hit) { highlightWord(hit.range); lookupWord(hit.word, hit.context); }
      } else {
        const pos = globalOffsetAtPoint(layer, x, y, target.closest(".textLayer span"));
        if (!pos) return;
        if (detail === 2) {
          const bounds = sentenceBounds(pos.map.text, pos.idx);
          if (!bounds || bounds.end <= bounds.start) return;
          const text = cleanUnit(pos.map.text.slice(bounds.start, bounds.end));
          if (text.length < 2) return;
          highlightRange(pos.map, bounds.start, bounds.end);
          translateSentence(text);
        } else {
          const para = await paragraphTextWithContinuation(pos, layer);
          if (!para || para.text.length < 2) return;
          highlightRange(pos.map, para.bounds.start, para.bounds.end);
          translateParagraph(para.text, para.continued);
        }
      }
    }, 350);
  }, 10);
});

function wordAtPoint(x, y) {
  let node = null, offset = 0;
  if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos) { node = pos.offsetNode; offset = pos.offset; }
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    if (range) { node = range.startContainer; offset = range.startOffset; }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const text = node.textContent;
  const isW = (c) => /[A-Za-z0-9'’\-]/.test(c);
  // 괄호·구두점 바로 옆을 클릭해도 인접한 단어를 잡아준다
  let anchor = -1;
  for (const cand of [offset, offset - 1, offset + 1, offset - 2, offset + 2]) {
    if (cand >= 0 && cand < text.length && isW(text[cand])) { anchor = cand; break; }
  }
  if (anchor < 0) return null;
  let s = anchor, ePos = anchor;
  while (s > 0 && isW(text[s - 1])) s--;
  while (ePos < text.length && isW(text[ePos])) ePos++;
  const word = text.slice(s, ePos).replace(/^[-'’]+|[-'’]+$/g, "");
  if (!word || word.length < 2 || /^\d+$/.test(word)) return null;
  const range = { node, start: s, end: ePos };

  // context: surrounding line spans in the same text layer
  const span = node.parentElement;
  const layer = span?.closest(".textLayer");
  let context = text;
  if (layer) {
    const spans = [...layer.querySelectorAll(":scope > span, :scope span")].filter((el) => el.textContent.trim());
    const idx = spans.indexOf(span);
    if (idx >= 0) {
      context = spans.slice(Math.max(0, idx - 3), idx + 4).map((el) => el.textContent).join(" ");
    }
  }
  return { word, context: context.replace(/\s+/g, " ").slice(0, 600), range };
}

// 조회한 단어 "만" 파랗게 표시 — 실제 글리프 박스 기준
function highlightWord(range) {
  try {
    clearCaptureHighlight();
    const el = range.node.parentElement;
    const pageEl = el?.closest(".page");
    if (!pageEl) return;
    const pageRect = pageEl.getBoundingClientRect();
    const r = document.createRange();
    r.setStart(range.node, range.start);
    r.setEnd(range.node, range.end);
    const boxes = [...r.getClientRects()]
      .filter((cr) => cr.width > 0.5)
      .map((cr) => ({ x: cr.left - pageRect.left, y: cr.top - pageRect.top, w: cr.width, h: cr.height }));
    if (boxes.length) drawHighlightRects(pageEl, mergeLineBoxes(boxes));
  } catch { /* visual feedback only */ }
}

/* ---------- selection toolbar ---------- */
let currentSelText = "";
function showSelToolbar(x, y, text) {
  currentSelText = text;
  const tb = $("#sel-toolbar");
  tb.hidden = false;
  const rect = tb.getBoundingClientRect();
  tb.style.left = Math.min(x, window.innerWidth - rect.width - 12) + "px";
  tb.style.top = Math.min(y + 14, window.innerHeight - 50) + "px";
  $("#sel-role").style.display = text.length >= 80 ? "" : "none";
}
function hideSelToolbar() { $("#sel-toolbar").hidden = true; }

$("#sel-translate").addEventListener("click", () => { hideSelToolbar(); translateSelection(currentSelText); });
$("#sel-role").addEventListener("click", () => { hideSelToolbar(); roleOfSelection(currentSelText); });

/* ---------- 그림 설명 (비전 모델) ---------- */
let figureMode = false;
let figOverlay = null;

function toggleFigureMode(on) {
  const want = on ?? !figureMode;
  if (want && !state.pdf) { toast("먼저 PDF를 여세요"); return; }
  if (want && !state.visionModel) {
    toast("비전 모델이 아직 없습니다 (설치 중이거나 미설치)");
    return;
  }
  figureMode = want;
  $("#btn-figure").classList.toggle("active", figureMode);
  if (figureMode) {
    figOverlay = document.createElement("div");
    figOverlay.id = "fig-overlay";
    figOverlay.innerHTML = `<div id="fig-tip">설명할 그림·표 위에 박스를 드래그하세요 (Esc 취소)</div>`;
    $("#viewer-wrap").appendChild(figOverlay);
    figOverlay.addEventListener("mousedown", startFigureDrag);
  } else if (figOverlay) {
    figOverlay.remove();
    figOverlay = null;
  }
}

function startFigureDrag(e) {
  e.preventDefault();
  const sx = e.clientX, sy = e.clientY;
  const wrap = $("#viewer-wrap").getBoundingClientRect();
  const box = document.createElement("div");
  box.id = "fig-box";
  figOverlay.appendChild(box);
  const move = (ev) => {
    Object.assign(box.style, {
      left: Math.min(sx, ev.clientX) - wrap.left + "px",
      top: Math.min(sy, ev.clientY) - wrap.top + "px",
      width: Math.abs(ev.clientX - sx) + "px",
      height: Math.abs(ev.clientY - sy) + "px",
    });
  };
  const up = (ev) => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
    const rect = {
      left: Math.min(sx, ev.clientX), top: Math.min(sy, ev.clientY),
      width: Math.abs(ev.clientX - sx), height: Math.abs(ev.clientY - sy),
    };
    toggleFigureMode(false);
    if (rect.width > 24 && rect.height > 24) captureFigure(rect);
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
}

function captureFigure(rect) {
  // 박스와 가장 많이 겹치는 페이지 찾기
  let best = null, bestArea = 0, bestRect = null;
  for (const p of $("#viewer").children) {
    const r = p.getBoundingClientRect();
    const ix = Math.max(0, Math.min(rect.left + rect.width, r.right) - Math.max(rect.left, r.left));
    const iy = Math.max(0, Math.min(rect.top + rect.height, r.bottom) - Math.max(rect.top, r.top));
    if (ix * iy > bestArea) { bestArea = ix * iy; best = p; bestRect = r; }
  }
  const canvas = best?.querySelector("canvas");
  if (!canvas) { toast("페이지가 아직 렌더링되지 않았습니다"); return; }
  const scaleX = canvas.width / bestRect.width, scaleY = canvas.height / bestRect.height;
  const sx = Math.max(0, (rect.left - bestRect.left) * scaleX);
  const sy = Math.max(0, (rect.top - bestRect.top) * scaleY);
  const sw = Math.min(canvas.width - sx, rect.width * scaleX);
  const sh = Math.min(canvas.height - sy, rect.height * scaleY);
  if (sw < 10 || sh < 10) return;
  const MAX = 1280; // 비전 모델 입력 크기 제한
  const k = Math.min(1, MAX / Math.max(sw, sh));
  const out = document.createElement("canvas");
  out.width = Math.round(sw * k);
  out.height = Math.round(sh * k);
  out.getContext("2d").drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
  const dataUrl = out.toDataURL("image/png");
  const caption = findCaption(best, rect, bestRect);
  explainFigure(dataUrl, caption, Number(best.dataset.page));
}

// 박스 아래(또는 위)의 캡션 텍스트를 텍스트 레이어에서 수집
function findCaption(pageEl, rect, pageRect) {
  const layer = pageEl.querySelector(".textLayer");
  if (!layer) return "";
  const boxTop = rect.top - pageRect.top;
  const boxBottom = rect.top + rect.height - pageRect.top;
  const boxLeft = rect.left - pageRect.left;
  const boxRight = boxLeft + rect.width;
  const below = [], above = [];
  for (const el of layer.querySelectorAll("span")) {
    if (!el.textContent.trim()) continue;
    const t = el.offsetTop, l = el.offsetLeft, r = l + el.offsetWidth;
    if (r < boxLeft - 10 || l > boxRight + 10) continue; // 다른 칼럼 제외 (가로로 겹치는 것만)
    if (t >= boxBottom - 6 && t <= boxBottom + 170) below.push({ text: el.textContent, top: t, left: l });
    else if (t >= boxTop - 170 && t <= boxTop + 6) above.push({ text: el.textContent, top: t, left: l });
  }
  // PDF 내부 순서는 화면 순서와 다를 수 있으므로 위치순 정렬 후, 캡션 패턴부터 추출
  const collect = (arr) => {
    arr.sort((a, b) => a.top - b.top || a.left - b.left);
    const idx = arr.findIndex((x) => /^\s*(Figure|Fig\.?|Table)\s*\d+/i.test(x.text));
    const seq = idx >= 0 ? arr.slice(idx) : arr;
    return seq.map((x) => x.text).join(" ").replace(/\s+/g, " ").trim().slice(0, 400);
  };
  const belowText = collect(below);
  const aboveText = collect(above);
  const capRe = /\b(Fig(ure)?|Table)\.?\s*\d+/i;
  if (capRe.test(belowText)) return belowText;
  if (capRe.test(aboveText)) return aboveText;
  return belowText || aboveText;
}

// 본문 전체에서 이 그림/표를 언급한 문장들을 페이지 번호와 함께 수집
function findFigureMentions(label) {
  const m = label.match(/(Fig(?:ure)?|Table)\.?\s*(\d+)/i);
  if (!m) return [];
  const num = m[2];
  const re = /table/i.test(m[1])
    ? new RegExp(`Table\\s*${num}(?!\\d)`, "i")
    : new RegExp(`(Figure|Fig\\.?)\\s*${num}(?!\\d)`, "i");
  const out = [];
  for (let p = 1; p <= state.numPages && out.length < 3; p++) {
    const text = state.pageTexts[p] || "";
    if (!re.test(text)) continue;
    for (const s of text.split(/(?<=[.!?])\s+/)) {
      // 캡션 자신("Figure 3: ...")은 제외하고 본문 언급만
      if (re.test(s) && !/^\s*(Figure|Fig\.?|Table)\s*\d+\s*[.:]/i.test(s) && s.length > 30) {
        out.push(`(p.${p}) ${s.trim().slice(0, 300)}`);
        if (out.length >= 3) break;
      }
    }
  }
  return out;
}

async function explainFigure(dataUrl, caption, pageNum) {
  if (!state.ollamaOk) { toast("Ollama가 실행 중이 아닙니다"); return; }
  const label = caption.match(/\b(Fig(ure)?|Table)\.?\s*\d+/i)?.[0] || `p.${pageNum}의 그림`;
  const mentions = findFigureMentions(label);
  const body = addLookupCard("그림", label);
  const img = document.createElement("img");
  img.className = "lk-thumb";
  img.src = dataUrl;
  body.parentElement.insertBefore(img, body);
  body.innerHTML = `<span class="spinner"></span>그림 분석 중… (비전 모델 로딩에 몇 초 걸릴 수 있어요)`;
  try {
    await chat(
      `이 이미지는 논문 ${pageNum}페이지에서 잘라낸 그림/표다.` +
      (caption ? `\n캡션: """${caption}"""` : "") +
      (mentions.length ? `\n본문에서 이 그림을 언급한 문장들:\n${mentions.join("\n")}` : "") +
      `\n\n이 그림을 한국어로 설명하라:\n` +
      `**무엇**: 무엇을 보여주는 그림/표인지 1문장\n` +
      `**구성**: 축·범례·구성요소 설명 (해당될 때만)\n` +
      `**핵심**: 이미지에서 직접 읽어낼 수 있는 결과나 요점 1~3개\n` +
      (mentions.length ? `**본문 연결**: 본문 언급에 따르면 저자가 이 그림으로 무엇을 보여주려는지 1~2문장 (근거 페이지 표시)\n` : "") +
      `\n전문용어는 한국어로 번역하지 말고 영어 원어 그대로 써라.${keyTermsClause()} ` +
      `이미지와 위 본문 근거에서 확인할 수 없는 내용은 추측하지 마라.`,
      (txt) => { body.innerHTML = mdToHtml(txt); },
      undefined,
      { model: state.visionModel, images: [dataUrl.split(",")[1]], numCtx: 4096 }
    );
  } catch (e) {
    body.innerHTML = `<span style="color:var(--danger)">실패: ${escapeHtml(String(e.message || e))}</span>`;
  }
}

/* ---------- keyboard shortcuts: S=문장 해석, F=문단 해석 ---------- */
let lastPointer = null;
document.addEventListener("mousemove", (e) => { lastPointer = { x: e.clientX, y: e.clientY }; });

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  // e.code 사용: 한/영 키보드 상태와 무관하게 물리 키로 판정
  if (e.code === "Escape") {
    if (figureMode) toggleFigureMode(false);
    clearCaptureHighlight();
    hideSelToolbar();
    return;
  }
  if (e.code === "KeyG") { toggleFigureMode(); return; }
  if (e.code !== "KeyS" && e.code !== "KeyF") return;
  if (!state.pdf) return;

  // S/F는 항상 "지금 커서가 가리키는 위치" 기준 (이전 선택은 무시)
  if (!lastPointer) return;
  const el = document.elementFromPoint(lastPointer.x, lastPointer.y);
  const layer = el?.closest?.(".textLayer");
  if (!layer) { toast("본문 위에 마우스를 올려두고 누르세요"); return; }
  const pos = globalOffsetAtPoint(layer, lastPointer.x, lastPointer.y, el.closest("span"));
  if (!pos) return;
  if (e.code === "KeyS") {
    const bounds = sentenceBounds(pos.map.text, pos.idx);
    if (!bounds || bounds.end <= bounds.start) return;
    const text = cleanUnit(pos.map.text.slice(bounds.start, bounds.end));
    if (text.length < 2) return;
    highlightRange(pos.map, bounds.start, bounds.end);
    translateSentence(text);
  } else {
    paragraphTextWithContinuation(pos, layer).then((para) => {
      if (!para || para.text.length < 2) return;
      highlightRange(pos.map, para.bounds.start, para.bounds.end);
      translateParagraph(para.text, para.continued);
    });
  }
});

/* ---------- 논문 Q&A 채팅 (팩트 기반) ---------- */
const chatLog = [];

function resetChat() {
  chatLog.length = 0;
  $("#chat-messages").innerHTML =
    `<p class="placeholder">논문에 대해 질문해 보세요.<br>논문에 있는 내용만 근거로, 근거 페이지와 함께 답합니다.<br>논문에 없는 내용은 "없다"고 답합니다.</p>`;
}

// 사용자가 맨 아래 근처를 보고 있을 때만 자동 스크롤 (위로 올려 읽는 중이면 방해하지 않음)
function scrollChatIfAtBottom() {
  const list = $("#chat-messages");
  if (list.scrollHeight - list.scrollTop - list.clientHeight < 80) {
    list.scrollTop = list.scrollHeight;
  }
}

function addChatMsg(role, inner) {
  const list = $("#chat-messages");
  list.querySelector(".placeholder")?.remove();
  const div = document.createElement("div");
  div.className = `chat-msg ${role}`;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.innerHTML = inner;
  div.appendChild(bubble);
  list.appendChild(div);
  list.scrollTop = list.scrollHeight;
  return bubble;
}

// 질문의 영문 키워드가 많이 등장하는 페이지를 골라 발췌로 제공
function findRelevantPages(question) {
  const terms = [...new Set(question.toLowerCase().match(/[a-z][a-z0-9\-]{2,}/g) || [])];
  const scores = [];
  for (let i = 1; i <= state.numPages; i++) {
    const t = (state.pageTexts[i] || "").toLowerCase();
    let s = 0;
    for (const w of terms) if (t.includes(w)) s++;
    scores.push({ page: i, s });
  }
  scores.sort((a, b) => b.s - a.s);
  const picked = scores.filter((x) => x.s > 0).slice(0, 2).map((x) => x.page);
  if (!picked.includes(state.currentPage)) picked.push(state.currentPage);
  return picked.slice(0, 3).sort((a, b) => a - b);
}

let chatBusy = false;
// "그림 3", "Figure 2" 등이 언급된 질문이면 해당 그림이 있는 페이지를 찾음
function findCaptionPage(kind, num) {
  const re = kind === "table"
    ? new RegExp(`TABLE\\s*${num}\\b|Table\\s*${num}\\s*[.:]`)
    : new RegExp(`(Figure|Fig\\.?|FIGURE)\\s*${num}\\s*[.:]`);
  for (let p = 1; p <= state.numPages; p++) {
    if (re.test(state.pageTexts[p] || "")) return p;
  }
  return null;
}

// 페이지 전체를 이미지로 렌더 (비전 모델 입력용)
async function pageImageDataUrl(num, maxSide = 1100) {
  let src = document.querySelector(`#viewer .page[data-page="${num}"] canvas`);
  if (!src) {
    const page = await state.pdf.getPage(num);
    const vp = page.getViewport({ scale: 1.5 });
    const c = document.createElement("canvas");
    c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    src = c;
  }
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const out = document.createElement("canvas");
  out.width = Math.round(src.width * k);
  out.height = Math.round(src.height * k);
  out.getContext("2d").drawImage(src, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

// "(5)" 수식 번호가 등장하는 페이지 찾기 — 줄 끝의 수식 번호를 우선
function findEquationPage(n) {
  const atLineEnd = new RegExp(`\\(\\s*${n}\\s*\\)\\s*$`, "m");
  const anywhere = new RegExp(`\\(\\s*${n}\\s*\\)`);
  let fallback = null;
  for (let p = 1; p <= state.numPages; p++) {
    const t = state.pageTexts[p] || "";
    if (atLineEnd.test(t)) return p;
    if (fallback === null && anywhere.test(t)) fallback = p;
  }
  return fallback;
}

// 질문이 그림/표/수식에 대한 것인지 판별해 비전으로 볼 페이지 번호를 반환
function visionTargetPage(q) {
  if (!state.visionModel) return null;
  const fig = q.match(/(?:fig(?:ure)?\.?|그림)\s*(\d+)/i);
  if (fig) return findCaptionPage("figure", fig[1]) ?? state.currentPage;
  const tab = q.match(/(?:table|표)\s*(\d+)/i);
  if (tab) return findCaptionPage("table", tab[1]) ?? state.currentPage;
  // 수식: "식 5", "수식 5", "eq 5", "equation 5" (한국어 "~식"의 오탐 방지 위해 번호 필수)
  const eq = q.match(/(?:수식|식|equations?|eq\.?)\s*(\d+)/i);
  if (eq) return findEquationPage(eq[1]) ?? state.currentPage;
  if (/그림|사진|figure|fig\b|이미지|그래프|차트|다이어그램|플롯|plot|수식|equation|직접\s*(봐|보고|확인)|비전/i.test(q))
    return state.currentPage;
  return null;
}

async function sendChat() {
  if (chatBusy) return;
  const input = $("#chat-input");
  const q = input.value.trim();
  if (!q) return;
  if (!state.pdf) { toast("먼저 PDF를 여세요"); return; }
  if (!state.ollamaOk) { toast("Ollama가 실행 중이 아닙니다"); return; }

  chatBusy = true;
  $("#chat-send").disabled = true;
  input.value = "";
  addChatMsg("user", escapeHtml(q));

  // 그림에 대한 질문이면 그 페이지 이미지를 비전 모델에게 직접 보여줌
  const visionPage = visionTargetPage(q);
  if (visionPage) {
    const bubble = addChatMsg("ai",
      `<span class="spinner"></span>${visionPage}페이지를 직접 보는 중… (비전 모델)`);
    try {
      const img = await pageImageDataUrl(visionPage, 1400);
      const hist = chatLog.slice(-4)
        .map((m) => `${m.role === "user" ? "이전 질문" : "이전 답변"}: ${m.content}`)
        .join("\n");
      // 질문에 언급된 그림/표를 본문이 언급하는 문장도 근거로 제공
      const figNum = q.match(/(?:fig(?:ure)?\.?|그림|table|표)\s*(\d+)/i)?.[1];
      const mentions = figNum
        ? findFigureMentions(`Figure ${figNum}`).concat(findFigureMentions(`Table ${figNum}`)).slice(0, 3)
        : [];
      const isEqQ = /수식|(?:^|[^가-힣])식\s*\d|equation|eq\.?\s*\d/i.test(q);
      const ans = await chat(
        `이 이미지는 논문 "${state.fileName}"의 ${visionPage}페이지 전체다. 그림·표·수식은 이미지에서 직접, 세밀하게 관찰하라(블록 이름, 화살표, 축 라벨, 수치, 범례, 수식 기호까지 읽어라).\n` +
        (isEqQ ? `질문이 수식에 대한 것이다: 이미지에서 해당 번호의 수식 (N)을 찾아 원형을 텍스트로 옮겨 적고(예: T_k = T_{k-1} · ΔT), 각 기호가 무엇을 뜻하는지, 이 수식이 파이프라인에서 무슨 역할을 하는지 설명하라.\n` : "") +
        `페이지 원문 텍스트(참고):\n"""${(state.pageTexts[visionPage] || "").slice(0, 1500)}"""\n` +
        (mentions.length ? `본문에서 이 그림/표를 언급한 문장:\n${mentions.join("\n")}\n` : "") +
        (hist ? `\n[이전 대화]\n${hist}\n` : "") +
        `\n[질문]\n${q}\n\n답변 형식 (두 부분으로 나눠라):\n` +
        `**논문 근거**: 이미지와 원문에서 직접 확인한 내용 (p.${visionPage}). 확인 안 되는 건 짧게 "확인 안 됨"이라고만 적어라.\n` +
        `**해석**: 위 근거 + 논문 맥락 + 너의 전문 지식으로 적극적으로 분석·설명하라. 계산이나 유도가 필요하면 단계별로 해라. 확실하지 않은 부분은 "추측:"이라고 표시하되, 분석을 포기하지 마라.\n\n` +
        `규칙: 질문 문구를 되풀이하지 말고, 이전 답변을 반복하지 마라. 전문용어는 영어 원어 그대로.${keyTermsClause()}`,
        (txt) => {
          bubble.innerHTML = `<div class="gen-note">🖼 p.${visionPage} 이미지 직접 분석</div>` + mdToHtml(txt);
          scrollChatIfAtBottom();
        },
        undefined,
        { model: state.visionModel, images: [img.split(",")[1]], numCtx: 4096 }
      );
      chatLog.push({ role: "user", content: q }, { role: "ai", content: ans.slice(0, 800) });
    } catch (e) {
      bubble.innerHTML = `<span style="color:var(--danger)">실패: ${escapeHtml(String(e.message || e))}</span>`;
    } finally {
      chatBusy = false;
      $("#chat-send").disabled = false;
    }
    return;
  }

  const bubble = addChatMsg("ai", `<span class="spinner"></span>논문에서 근거 찾는 중…`);

  const pages = findRelevantPages(q);
  const excerpts = pages
    .map((p) => `[p.${p}]\n${(state.pageTexts[p] || "").slice(0, 2500)}`)
    .join("\n\n");
  const hist = chatLog.slice(-6)
    .map((m) => `${m.role === "user" ? "이전 질문" : "이전 답변"}: ${m.content}`)
    .join("\n");

  try {
    const ans = await chat(
      `아래는 논문 "${state.fileName}"의 개요와 원문 발췌다.\n\n` +
      `[논문 개요]\n${overviewSnippet()}\n\n[원문 발췌]\n${excerpts}\n\n` +
      (hist ? `[이전 대화]\n${hist}\n\n` : "") +
      `[질문]\n${q}\n\n답변 형식 (두 부분으로 나눠라):\n` +
      `**논문 근거**: 위 개요·발췌에서 직접 확인되는 내용만, 근거 페이지를 (p.N)으로 표시하며 서술하라. 발췌 범위(p.${pages.join(", p.")})에서 확인 안 되는 건 한 줄로 "발췌 범위에서 확인 안 됨"이라고만 적어라.\n` +
      `**해석**: 위 근거 + 논문의 전체 맥락 + 너의 전문 지식으로 적극적으로 분석·설명하라. 필요하면 계산·유도를 단계별로 해라. 확실하지 않은 부분은 "추측:"이라고 표시하되, 분석을 포기하거나 얼버무리지 마라.\n\n` +
      `규칙: 근거와 해석을 섞지 마라. 전문용어는 한국어로 번역하지 말고 영어 원어 그대로 써라.${keyTermsClause()}`,
      (txt) => {
        bubble.innerHTML = mdToHtml(txt);
        scrollChatIfAtBottom();
      }
    );
    chatLog.push({ role: "user", content: q }, { role: "ai", content: ans.slice(0, 800) });
  } catch (e) {
    bubble.innerHTML = `<span style="color:var(--danger)">실패: ${escapeHtml(String(e.message || e))}</span>`;
  } finally {
    chatBusy = false;
    $("#chat-send").disabled = false;
  }
}

$("#chat-send").addEventListener("click", sendChat);
$("#chat-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendChat();
  }
});

/* ================= UI wiring ================= */
function switchTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".tab-body").forEach((b) => b.classList.toggle("active", b.id === "tab-" + name));
}
document.querySelectorAll(".tab").forEach((t) =>
  t.addEventListener("click", () => switchTab(t.dataset.tab)));

$("#btn-open").addEventListener("click", () => $("#file-input").click());
$("#file-input").addEventListener("change", (e) => {
  if (e.target.files[0]) openPdf(e.target.files[0]);
});

document.addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("drag-over"); });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("drag-over"); });
document.addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("drag-over");
  const f = [...e.dataTransfer.files].find((f) => f.type === "application/pdf" || f.name.endsWith(".pdf"));
  if (f) openPdf(f);
});

$("#btn-panel").addEventListener("click", () => $("#side-panel").classList.toggle("hidden"));
$("#btn-figure").addEventListener("click", () => toggleFigureMode());
// 페이지 표시 클릭 → 원하는 페이지로 점프
const pageIndicator = $("#page-indicator");
pageIndicator.style.cursor = "pointer";
pageIndicator.title = "클릭해서 페이지로 이동";
pageIndicator.addEventListener("click", () => {
  if (!state.pdf) return;
  const v = prompt(`이동할 페이지 (1 ~ ${state.numPages})`, String(state.currentPage));
  const n = parseInt(v, 10);
  if (n >= 1 && n <= state.numPages) scrollToPage(n);
});
$("#btn-prev").addEventListener("click", () => scrollToPage(Math.max(1, state.currentPage - 1)));
$("#btn-next").addEventListener("click", () => scrollToPage(Math.min(state.numPages, state.currentPage + 1)));
$("#btn-zoom-in").addEventListener("click", () => { state.scale = Math.min(3, state.scale + 0.15); updatePageIndicator(); rerenderAll(); });
$("#btn-zoom-out").addEventListener("click", () => { state.scale = Math.max(0.5, state.scale - 0.15); updatePageIndicator(); rerenderAll(); });
$("#btn-refresh-page").addEventListener("click", () => summarizeCurrentPage(true));
$("#btn-gen-overview").addEventListener("click", () => generateOverview());
$("#btn-clear-lookup").addEventListener("click", () => {
  $("#lookup-list").innerHTML = `<p class="placeholder">아직 조회한 단어가 없습니다.<br>본문에서 모르는 단어를 클릭해 보세요.</p>`;
});
$("#model-select").addEventListener("change", (e) => {
  state.model = e.target.value;
  localStorage.setItem("pr-model", state.model);
});

// Ctrl+휠 줌 (브라우저 페이지 줌 대신 PDF만 확대/축소)
let wheelZoomTimer = null;
$("#viewer").addEventListener("wheel", (e) => {
  if (!e.ctrlKey || !state.pdf) return;
  e.preventDefault();
  const dir = e.deltaY < 0 ? 1 : -1;
  state.scale = Math.min(3, Math.max(0.5, state.scale + dir * 0.12));
  updatePageIndicator();
  clearTimeout(wheelZoomTimer);
  wheelZoomTimer = setTimeout(() => rerenderAll(), 220);
}, { passive: false });

let scrollTick = false;
$("#viewer").addEventListener("scroll", () => {
  if (scrollTick) return;
  scrollTick = true;
  setTimeout(() => {
    scrollTick = false;
    detectCurrentPage();
    renderVisiblePages();
  }, 80);
});
window.addEventListener("resize", () => renderVisiblePages());

let toastTimer = null;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

/* ================= boot ================= */
window.__pr = state; // debug handle
checkOllama();
setInterval(checkOllama, 8000);
