/* =========================================================================
   声纹守卫 VoiceGuard — 前端（多页面 + 真实后端）
   不再有演示/模拟模式：所有检测都请求 CONFIG.apiBase 下的
   POST /api/analyze 与 GET /api/result/:id；页面拆为 首页 / 检测流程 /
   能力边界 / 检测记录 四个视图（hash 路由），动效在 src/effects.js。
   ========================================================================= */

'use strict';

import './styles.css';
import * as FX from './effects.js';

document.documentElement.classList.add('js');

/* ============================ 配置 ======================================= */
// 真实模式后端地址：FastAPI 服务默认 8000 端口（见 code/server/README.md）。
// 可用 localStorage 的 voiceguard_api_base 覆盖（如指向已部署的其它地址）。
function resolveApiBase() {
  try {
    const saved = localStorage.getItem('voiceguard_api_base');
    if (saved) return saved.replace(/\/+$/, '');
  } catch (_) { /* 隐私模式或 file:// 下不可用 */ }
  return 'http://localhost:8000';
}

const CONFIG = {
  apiBase: resolveApiBase(),
  maxDuration: 60,
  minDuration: 3,              // 与后端 TOO_SHORT（3 秒）一致
  maxSizeMB: 25,
  historyKey: 'voiceguard_history_v1',
  // 项目自带的 4 条实测样本（由 Vite public/ 复制到 dist/examples/）
  samples: {
    'real-cn': { url: './examples/real-cn.mp3', name: '测试音频（cn）.mp3', type: 'audio/mpeg' },
    'clone-cn': { url: './examples/clone-cn.wav', name: '克隆语音（cn）.wav', type: 'audio/wav' },
    'real-en': { url: './examples/real-en.mp3', name: '测试音频（en）.mp3', type: 'audio/mpeg' },
    'clone-en': { url: './examples/clone-en.wav', name: '克隆语音（en）.wav', type: 'audio/wav' }
  }
};

/* ============================ 结构化错误 ================================= */
class AppError extends Error {
  constructor(code, title, msg, actions = []) {
    super(msg);
    this.code = code; this.title = title; this.msg = msg; this.actions = actions;
  }
}
const ERR = {
  BAD_FORMAT: t => new AppError('BAD_FORMAT', '不支持的音频格式', `「${t}」无法识别。请上传 mp3 / wav / m4a / aac 格式的文件。`, [{ label: '重新选择', act: 'upload' }]),
  TOO_LARGE: () => new AppError('TOO_LARGE', '文件太大', `文件超过 ${CONFIG.maxSizeMB}MB，请截取需要检测的片段后重试。`, [{ label: '重新选择', act: 'upload' }]),
  TOO_SHORT: d => new AppError('TOO_SHORT', '音频太短', `当前音频仅 ${d.toFixed(1)} 秒，至少需要 ${CONFIG.minDuration} 秒才能提取有效特征。`, [{ label: '重新选择', act: 'upload' }]),
  TOO_LONG: d => new AppError('TOO_LONG', '音频过长', `当前音频 ${d.toFixed(0)} 秒，超过 ${CONFIG.maxDuration} 秒上限。请截取含可疑内容的片段。`, [{ label: '重新选择', act: 'upload' }]),
  NO_VOICE: () => new AppError('NO_VOICE', '未检测到人声', 'VAD 切分失败：这段音频几乎没有语音能量，可能是纯音乐、静音或录音电平过低。请换一段清晰的人声录音。', [{ label: '重新选择', act: 'upload' }]),
  MODEL_UNLOAD: () => new AppError('MODEL_UNLOAD', '模型未加载', '推理服务已连接，但检测模型尚未就绪。请联系管理员确认权重已下载并完成加载。', []),
  NETWORK: () => new AppError('NETWORK', '无法连接检测服务', `无法连接 ${CONFIG.apiBase}。请确认后端已启动（一键启动.bat 或 uvicorn 8000/8001），再重试。`, [{ label: '重新选择', act: 'upload' }]),
  TIMEOUT: () => new AppError('TIMEOUT', '检测超时', '服务长时间未返回结果，任务可能堆积或推理卡住。请稍后重试。', [{ label: '重新检测', act: 'reset' }]),
  SAMPLE: msg => new AppError('SAMPLE', '示例音频加载失败', msg, [{ label: '重新选择', act: 'upload' }])
};

/* ============================ 后端接口层 ================================= */
function normalizeResult(raw) {
  const r = raw || {};
  return {
    risk: typeof r.risk === 'number' ? r.risk : 0.5,
    verdict: r.verdict || '检测结果',
    desc: r.desc || '',
    intervals: Array.isArray(r.intervals) ? r.intervals : [],
    frameScores: Array.isArray(r.frameScores) ? r.frameScores : [],
    evidence: Array.isArray(r.evidence) ? r.evidence : [],
    ci: r.ci || '—',
    model: r.model || 'unknown',
    explanation: r.explanation || null,
    windows: Array.isArray(r.windows) ? r.windows : [],
    clues: Array.isArray(r.clues) ? r.clues : [],
    threshold: typeof r.threshold === 'number' ? r.threshold : 0.5,
    modelScore: typeof r.modelScore === 'number' ? r.modelScore : null,
    confidenceInterval: Array.isArray(r.confidenceInterval) && r.confidenceInterval.length === 2
      ? r.confidenceInterval.map(Number)
      : null,
    time: r.time || new Date().toLocaleString('zh-CN', { hour12: false }),
    jobId: r.jobId || '',
    duration: typeof r.duration === 'number' ? r.duration : null
  };
}

/* 证据 kind → 前端展示样式（与 server/inference/features.py 的 kind 对齐） */
const EVIDENCE_STYLE = {
  high_freq_residual: { icon: '∿', title: '高频带残差异常', tag: '声学特征' },
  phase_discontinuity: { icon: '⟊', title: '相位不连续', tag: '信号特征' },
  silence_stats: { icon: '▥', title: '静音段分布异常', tag: '节奏特征' },
  spectral_artifact: { icon: '◈', title: '频谱重复伪影', tag: '声学特征' }
};

/* 后端错误码（app/config.py ERROR_CODES）→ 前端结构化错误 */
function backendError(code, fallbackMsg) {
  switch (code) {
    case 'INVALID_FORMAT': return ERR.BAD_FORMAT('所选音频');
    case 'TOO_LARGE': return ERR.TOO_LARGE();
    case 'TOO_SHORT': return new AppError('TOO_SHORT', '音频太短', '音频时长不足 3 秒，至少需要 3 秒才能提取有效特征。', [{ label: '重新选择', act: 'upload' }]);
    case 'VAD_NO_SPEECH': return ERR.NO_VOICE();
    case 'MODEL_NOT_READY': return ERR.MODEL_UNLOAD();
    case 'INFER_TIMEOUT': return ERR.TIMEOUT();
    case 'JOB_NOT_FOUND': return new AppError('JOB_NOT_FOUND', '任务不存在', '该检测任务已过期或被清理，请重新上传音频。', [{ label: '重新选择', act: 'upload' }]);
    default: return new AppError('SERVER', '检测失败', fallbackMsg || '服务返回错误。', []);
  }
}

/* 由模型滑窗（windows）派生"为什么这么判"的模型线索与时间轴高分区间。
   风险分 = 0.8 × 模型合成概率 + 0.2 × 声学线索分（模型:声学 = 8:2）：
   主证据仍是模型逐窗评分；声学线索按 0.2 权重辅助校正，并在下方默认展开的辅助区提供定位与回放。 */
function deriveModelClues(windows, explanation) {
  const ex = explanation || {};
  const thRaw = Number(ex.threshold);
  const threshold = Number.isFinite(thRaw) && thRaw > 0 && thRaw < 1 ? thRaw : 0.5;
  const peak = ex.peakWindow || null;
  const intervals = [];
  const clues = (Array.isArray(windows) ? windows : []).map((w, i) => {
    const start = Math.max(0, Number(w.start) || 0);
    const end = Math.max(start, Number(w.end) || 0);
    const score = Math.max(0, Math.min(1, Number(w.score) || 0));
    const logit = Number(w.logit) || 0;
    const above = score >= threshold;
    let iv;
    if (above && end > start) {
      iv = intervals.length;
      intervals.push({ start, end, score, label: '模型高分窗' });
    }
    const isPeak = !!peak && Math.abs(Number(peak.start) - start) < 0.001 && Math.abs(Number(peak.end) - end) < 0.001;
    return { wi: i, start, end, logit, score, above, peak: isPeak, iv };
  });
  // 展示顺序：≥ 阈值的窗在前（按时间），其余按分数降序（峰值靠前）
  clues.sort((a, b) => (Number(b.above) - Number(a.above)) || (b.above ? a.start - b.start : (b.score - a.score || a.start - b.start)));
  return { clues, intervals, threshold };
}

/* 后端 FastAPI（/api/result）：{overallScore, confidenceInterval, frames, windows, evidence(声学线索), explanation, meta} → 前端展示模型 */
function mapBackendResult(data) {
  const risk = typeof data.overallScore === 'number' ? data.overallScore : 0;
  const meta = data.meta || {};
  const modelVersion = meta.modelVersion || data.modelVersion || 'unknown';
  const explanation = data.explanation || null;

  const windows = (Array.isArray(data.windows) ? data.windows : []).map(w => ({
    start: Number(w.start) || 0,
    end: Number(w.end) || 0,
    logit: Number(w.logit) || 0,
    score: Math.max(0, Math.min(1, Number(w.score) || 0))
  }));
  const { clues, intervals, threshold } = deriveModelClues(windows, explanation);
  const highCount = clues.filter(c => c.above).length;

  // 声学线索按 0.2 权重计入风险分（模型 0.8），在第四屏辅助区默认展开，不进入时间轴"高分窗"
  const evidence = (Array.isArray(data.evidence) ? data.evidence : []).map((item) => {
    const style = EVIDENCE_STYLE[item.kind] || { icon: '•', title: item.kind || '声学异常', tag: '声学特征' };
    const start = Math.max(0, Number(item.start) || 0);
    const end = Number(item.end) || 0;
    const score = Math.max(0, Math.min(1, Number(item.confidence) || 0));
    return {
      icon: style.icon, title: style.title, score, tag: style.tag,
      hit: score >= 0.5, start, end,
      plain: item.humanText || ''
    };
  });

  const modelScore = typeof data.modelScore === 'number'
    ? data.modelScore
    : (explanation && typeof explanation.modelScore === 'number' ? explanation.modelScore : risk);

  const high = risk >= 0.7, mid = risk >= 0.4;
  const verdict = high ? '高风险 · 疑似 AI 合成/克隆' : (mid ? '中风险 · 存在可疑合成痕迹' : '低风险 · 倾向真人原声');
  const ms4 = modelScore.toFixed(4);
  const exObj = explanation || {};
  const evScoreRaw = Number(exObj.evidenceScore);
  const evScore = Number.isFinite(evScoreRaw)
    ? evScoreRaw
    : (evidence.length ? Math.max(...evidence.map(e => e.score)) : 0);
  const es4 = evScore.toFixed(4);
  const rk4 = risk.toFixed(4);
  const desc = high
    ? `模型合成概率 ${ms4}（权重 0.8）+ 声学线索分 ${es4}（权重 0.2）→ 风险分 ${rk4}（阈值 0.50 判合成倾向）；下方"为什么这么判"列出每个滑窗的模型评分，标红窗为 ≥ 阈值的合成倾向窗口。建议回拨电话核实，不要把这段语音作为转账依据。`
    : (mid
      ? `模型合成概率 ${ms4}（权重 0.8）+ 声学线索分 ${es4}（权重 0.2）→ 风险分 ${rk4}，处于中间地带，证据强度有限，建议结合回拨核实后再判断。`
      : `模型合成概率 ${ms4}（权重 0.8）+ 声学线索分 ${es4}（权重 0.2）→ 风险分 ${rk4}（阈值 0.50）。${clues.length ? `${clues.length} 个滑窗中 ${highCount} 个 ≥ 阈值。` : ''}低风险不等于绝对真实；声学线索按 0.2 权重计入风险分，仅作辅助校正与定位。`);

  const ciArr = Array.isArray(data.confidenceInterval) ? data.confidenceInterval : null;
  const ci = ciArr && ciArr.length === 2
    ? `[${Number(ciArr[0]).toFixed(2)} – ${Number(ciArr[1]).toFixed(2)}]`
    : '—';
  const frames = Array.isArray(data.frames) ? data.frames.slice().sort((a, b) => a.t - b.t) : [];
  const frameScores = frames.map(f => Math.max(0, Math.min(1, Number(f.score) || 0)));
  const time = meta.createdAt
    ? new Date(meta.createdAt).toLocaleString('zh-CN', { hour12: false })
    : new Date().toLocaleString('zh-CN', { hour12: false });

  return normalizeResult({
    risk, verdict, desc,
    intervals, frameScores, evidence, ci, model: modelVersion, time,
    explanation, windows, clues, threshold, modelScore,
    confidenceInterval: ciArr && ciArr.length === 2 ? ciArr.map(Number) : null,
    jobId: data.jobId || ''
  });
}

const API = {
  /* 所有检测都走真实后端：上传 → 入队 → 轮询 /api/result/{jobId} */
  async analyze(buffer, file, meta, onStep) {
    if (!file) throw new AppError('NO_FILE', '缺少音频文件', '没有可上传的音频文件，请重新选择音频。', [{ label: '重新选择', act: 'upload' }]);
    onStep(0, '上传音频到检测服务');
    const fd = new FormData();
    fd.append('file', file);                  // 后端上传字段固定为 file（app/routers/analyze.py）
    fd.append('hash', meta.hash || '');
    let res;
    try {
      res = await fetch(CONFIG.apiBase + '/api/analyze', { method: 'POST', body: fd });
    } catch (_) {
      throw ERR.NETWORK();
    }
    let payload = null;
    try { payload = await res.json(); } catch (_) { /* 下方统一报错 */ }
    if (!res.ok) {
      if (payload) throw backendError(payload.message || payload.detail, `HTTP ${res.status}。请检查后端日志。`);
      throw new AppError('HTTP', '服务返回错误', `HTTP ${res.status}。请检查后端日志。`, [{ label: '重新选择', act: 'upload' }]);
    }
    const created = payload && payload.data ? payload.data : payload;
    const jobId = created && (created.jobId || created.id);
    if (!jobId) throw new AppError('BAD_RESPONSE', '服务响应异常', '未拿到 jobId，请检查 /api/analyze 的返回格式。', []);

    onStep(1, '任务已入队，等待推理');
    for (let i = 0; i < 360; i++) {           // 最长约 180s：首次请求含模型冷加载（约 25s）+ CPU 整段推理
      await delay(500);
      let r, body;
      try {
        r = await fetch(CONFIG.apiBase + '/api/result/' + encodeURIComponent(jobId));
        body = await r.json();
      } catch (_) { throw ERR.NETWORK(); }
      const data = body && body.data ? body.data : body;
      if (!r.ok) throw backendError(body && (body.message || body.detail), `查询结果失败（HTTP ${r.status}）`);
      if (!data) throw ERR.NETWORK();
      if (data.status === 'error') throw backendError(data.errorCode, data.errorMessage);
      if (data.status === 'done') {
        onStep(2, '模型推理完成');
        await delay(80);
        onStep(3, '证据融合完成');
        return mapBackendResult(data);
      }
      if (i % 4 === 0) onStep(2, '模型推理中…');
    }
    throw ERR.TIMEOUT();
  }
};

/* ============================== 全局状态 ================================= */
const state = {
  ctx: null,
  audioBuffer: null,
  file: null,
  result: null,
  hash: '—',
  name: '',
  source: null,
  playStartCtxTime: 0,
  playStartTime: 0,
  playDuration: 0,
  clip: null,
  raf: null,
  playing: false,
  zoom: 1,
  focusIv: null,
  kbIndex: -1,
  spec: null,        // { cols, rows, data:Float32Array }
  _tlBase: null,
  _specToken: 0,
  restoredId: null,  // 当前查看的历史记录 id（非 null 表示回看模式）
  analyzing: false   // 检测任务进行中：上传区显示文件名 + 检测中，并禁止并发提交
};

const $ = id => document.getElementById(id);
const delay = ms => new Promise(r => setTimeout(r, ms));

/* ============================== 工具函数 ================================= */
function fmtTime(s) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60).toString().padStart(2, '0');
  return `${m}:${sec}`;
}
function fmtTimePrecise(s) { return `${s.toFixed(1)}s`; }
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function sha256(arrayBuffer) {
  try {
    if (window.crypto && crypto.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
      return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (_) { /* file:// 下可能不可用，走降级 */ }
  const bytes = new Uint8Array(arrayBuffer);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193);
    h2 = Math.imul(h2 ^ bytes[i], 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 2800);
}

function copyText(text, okMsg) {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast(okMsg); } catch (_) { toast('复制失败，请手动选择文本'); }
    document.body.removeChild(ta);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(okMsg)).catch(fallback);
  } else fallback();
}

/* ========================== 音频解码（真实文件） ========================== */
function ensureCtx() {
  if (!state.ctx) state.ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (state.ctx.state === 'suspended') state.ctx.resume();
  return state.ctx;
}

function validateFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'webm', 'mp4'].includes(ext) && !/^audio\//.test(file.type)) {
    throw ERR.BAD_FORMAT(file.name);
  }
  if (file.size > CONFIG.maxSizeMB * 1024 * 1024) throw ERR.TOO_LARGE();
}

async function decodeFile(file) {
  validateFile(file);
  const ctx = ensureCtx();
  const ab = await file.arrayBuffer();
  let buffer;
  try { buffer = await ctx.decodeAudioData(ab.slice(0)); }
  catch (_) { throw ERR.BAD_FORMAT(file.name); }
  checkAudio(buffer);
  state.hash = await sha256(ab);
  state.audioBuffer = buffer;
  state.file = file;
  state.name = file.name;
}

function checkAudio(buffer) {
  if (buffer.duration < CONFIG.minDuration) throw ERR.TOO_SHORT(buffer.duration);
  if (buffer.duration > CONFIG.maxDuration) throw ERR.TOO_LONG(buffer.duration);
  // VAD 近似：整体能量过低视为无人声
  const ch = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(ch.length / 20000));
  let sum = 0, n = 0;
  for (let i = 0; i < ch.length; i += step) { sum += ch[i] * ch[i]; n++; }
  const rms = Math.sqrt(sum / Math.max(1, n));
  if (rms < 0.004) throw ERR.NO_VOICE();
}

/* ============ FFT + Web Worker（频谱移到后台线程） ======================== */
const WORKER_CODE = `
function fft(re,im){
  var n=re.length;
  for(var i=1,j=0;i<n;i++){var bit=n>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;if(i<j){var tr=re[i];re[i]=re[j];re[j]=tr;var ti=im[i];im[i]=im[j];im[j]=ti;}}
  for(var len=2;len<=n;len<<=1){var ang=-2*Math.PI/len,wr0=Math.cos(ang),wi0=Math.sin(ang);
    for(var i=0;i<n;i+=len){var wr=1,wi=0,half=len>>1;
      for(var j=0;j<half;j++){var a=i+j,b=a+half;var ur=re[a],ui=im[a];var vr=re[b]*wr-im[b]*wi;var vi=re[b]*wi+im[b]*wr;
        re[a]=ur+vr;im[a]=ui+vi;re[b]=ur-vr;im[b]=ui-vi;
        var nwr=wr*wr0-wi*wi0;wi=wr*wi0+wi*wr0;wr=nwr;}}}
}
self.onmessage=function(e){
  var ch=e.data.ch,cols=e.data.cols,rows=e.data.rows,maxBin=e.data.maxBin,N=1024;
  var hop=Math.max(1,Math.floor((ch.length-N)/cols));
  var win=new Float32Array(N);for(var i=0;i<N;i++)win[i]=0.5-0.5*Math.cos(2*Math.PI*i/(N-1));
  var out=new Float32Array(cols*rows);
  for(var c=0;c<cols;c++){
    var re=new Float32Array(N),im=new Float32Array(N),start=c*hop;
    for(var i=0;i<N;i++)re[i]=(ch[start+i]||0)*win[i];
    fft(re,im);
    for(var r=0;r<rows;r++){
      var b0=Math.floor(Math.pow(r/rows,1.7)*maxBin),b1=Math.max(b0+1,Math.floor(Math.pow((r+1)/rows,1.7)*maxBin)),m=0;
      for(var b=b0;b<b1;b++){var v=Math.sqrt(re[b]*re[b]+im[b]*im[b]);if(v>m)m=v;}
      out[c*rows+r]=20*Math.log10(m+1e-7);
    }
  }
  self.postMessage({spec:out},[out.buffer]);
};`;

let specWorker = null;
function getWorker() {
  if (specWorker !== null) return specWorker;
  try {
    const blob = new Blob([WORKER_CODE], { type: 'application/javascript' });
    specWorker = new Worker(URL.createObjectURL(blob));
  } catch (_) { specWorker = false; }
  return specWorker;
}

function computeSpectrogramSync(ch, cols, rows) {
  const N = 1024, maxBin = N / 2;
  const hop = Math.max(1, Math.floor((ch.length - N) / cols));
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const out = new Float32Array(cols * rows);
  for (let c = 0; c < cols; c++) {
    const re = new Float32Array(N), im = new Float32Array(N), start = c * hop;
    for (let i = 0; i < N; i++) re[i] = (ch[start + i] || 0) * win[i];
    fft(re, im);
    for (let r = 0; r < rows; r++) {
      const b0 = Math.floor(Math.pow(r / rows, 1.7) * maxBin);
      const b1 = Math.max(b0 + 1, Math.floor(Math.pow((r + 1) / rows, 1.7) * maxBin));
      let m = 0;
      for (let b = b0; b < b1; b++) m = Math.max(m, Math.hypot(re[b], im[b]));
      out[c * rows + r] = 20 * Math.log10(m + 1e-7);
    }
  }
  return out;
}

function fft(real, imag) {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [real[i], real[j]] = [real[j], real[i]]; [imag[i], imag[j]] = [imag[j], imag[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr0 = Math.cos(ang), wi0 = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wr = 1, wi = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const a = i + j, b = a + half;
        const ur = real[a], ui = imag[a];
        const vr = real[b] * wr - imag[b] * wi, vi = real[b] * wi + imag[b] * wr;
        real[a] = ur + vr; imag[a] = ui + vi; real[b] = ur - vr; imag[b] = ui - vi;
        const nwr = wr * wr0 - wi * wi0; wi = wr * wi0 + wi * wr0; wr = nwr;
      }
    }
  }
}

function prepareSpectrogram() {
  if (!state.audioBuffer) { state.spec = null; state._tlBase = null; drawTimeline(); return; }
  const cols = 480, rows = 46;
  const token = ++state._specToken;
  const ch = state.audioBuffer.getChannelData(0);
  const copy = new Float32Array(ch);
  const w = getWorker();
  const finish = data => {
    if (token !== state._specToken) return;
    state.spec = { cols, rows, data };
    state._tlBase = null;
    drawTimeline();
  };
  if (w) {
    let done = false;
    w.onmessage = e => { done = true; finish(new Float32Array(e.data.spec)); };
    // 超时降级：file:// 下 blob worker 有时不返回，用主线程兜底
    const fallback = () => {
      if (done || token !== state._specToken) return;
      done = true;
      try {
        // copy.buffer 可能已被转移给 worker，重新取一份
        const fresh = new Float32Array(state.audioBuffer.getChannelData(0));
        finish(computeSpectrogramSync(fresh, cols, rows));
      } catch (_) {}
    };
    setTimeout(fallback, 1200);
    try { w.postMessage({ ch: copy, cols, rows, maxBin: 512 }, [copy.buffer]); }
    catch (_) { fallback(); }
  } else {
    setTimeout(() => finish(computeSpectrogramSync(copy, cols, rows)), 0);
  }
}

function heatColor(v) {
  v = Math.max(0, Math.min(1, v));
  const stops = [[0, [8, 13, 24]], [0.22, [19, 42, 92]], [0.45, [86, 44, 132]], [0.68, [206, 82, 74]], [0.86, [240, 160, 70]], [1, [255, 232, 154]]];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [p0, c0] = stops[i - 1], [p1, c1] = stops[i];
      const k = (v - p0) / (p1 - p0);
      return `rgb(${Math.round(c0[0] + (c1[0] - c0[0]) * k)},${Math.round(c0[1] + (c1[1] - c0[1]) * k)},${Math.round(c0[2] + (c1[2] - c0[2]) * k)})`;
    }
  }
  return 'rgb(255,232,154)';
}

/* ================================ UI 控制 ================================= */
/* 判定依据面板：权重代入算式 + 逐窗评分 + 结果稳定性（逐窗分布统计），避免"模型说它假/真"式黑箱结论 */
function renderBasis(r) {
  const box = $('basisBody');
  if (!box) return;
  const e = r.explanation;

  // 旧版本记录或异常结果可能没有后端返回的解释对象：如实说明，不伪造依据
  if (!e) {
    $('basisModel').textContent = '未返回依据';
    $('basisHint').textContent = '本次结果未包含后端返回的滑窗明细';
    box.innerHTML = '<div class="basis-empty">当前结果没有可复核的判定依据（旧版本记录或后端异常）。重新检测即可看到逐窗评分、结果稳定性与代入算式。</div>';
    return;
  }

  const risk = Number(e.riskScore);
  const ms = Number(e.modelScore);
  const mw = Number(e.modelWeight);
  const mc = Number(e.modelContribution);
  const es = Number(e.evidenceScore);
  const ew = Number(e.evidenceWeight);
  const ec = Number(e.evidenceContribution);
  const th = Number(e.threshold || 0.5);
  const model = e.model || {};
  const wins = (r.windows || []).slice().sort((a, b) => a.start - b.start);
  const peak = e.peakWindow;

  const winRows = wins.length
    ? wins.map((w) => {
        const pct = Math.max(0, Math.min(100, w.score * 100));
        const isPeak = peak && Math.abs(w.start - peak.start) < 0.001 && Math.abs(w.end - peak.end) < 0.001;
        const cls = w.score >= th ? 'fake' : 'real';
        return `<div class="bw-row ${cls}${isPeak ? ' peak' : ''}">
          <span class="bw-range">${w.start.toFixed(1)}–${w.end.toFixed(1)}s</span>
          <div class="bw-bar"><i style="width:${pct.toFixed(1)}%"></i></div>
          <span class="bw-score">${w.score.toFixed(4)}</span>
          ${isPeak ? '<span class="bw-tag">峰值</span>' : ''}
        </div>`;
      }).join('')
    : `<div class="basis-empty">${e.degraded ? '推理服务不可用，当前为纯声学规则降级结果，没有模型滑窗输出。' : '无滑窗评分数据'}</div>`;

  // 阈值来源逐条列出（后端 thresholdInfo），旧记录没有该字段时给固定说明，不编造来源
  const tInfo = Array.isArray(e.thresholdInfo) ? e.thresholdInfo : [];
  const tRows = tInfo.length
    ? tInfo.map(it => `<div class="bt-row"><span class="bt-k">${esc(it.label || '')}</span><span>${esc(it.source || '')}</span></div>`).join('')
    : `<div class="bt-row"><span class="bt-k">模型 ${th.toFixed(2)}</span><span>默认决策边界（sigmoid(logit)=0.5 即 logit=0），未在自有样本上校准</span></div>
       <div class="bt-row"><span class="bt-k">档位 0.70 / 0.40</span><span>经验档位，无 ROC/EER 支撑</span></div>
       <div class="bt-row"><span class="bt-k">声学判定线</span><span>手写规则/分位数，按 0.2 权重计入风险分（规则未校准）</span></div>`;

  const windowLine = wins.length
    ? `${e.windowCount} 个滑窗（${(model.windowSec || 4)}s 窗 / ${(model.hopSec || 2)}s 步长）中 ${e.windowAbove} 个 ≥ 阈值 ${th.toFixed(2)}；最高窗 ${peak ? `${Number(peak.start).toFixed(1)}–${Number(peak.end).toFixed(1)}s（${Number(peak.score).toFixed(4)}，logit ${Number(peak.logit).toFixed(2)}）` : '—'}`
    : '';

  $('basisModel').textContent = `${e.engineName}${wins.length ? ` · ${wins.length} 窗` : ''}`;
  // 第三栏：结果稳定性 · 逐窗分布（本次真实数据，替代与能力边界页重复的模型卡）
  const nW = wins.length;
  const winScores = wins.map(w => Number(w.score) || 0);
  const aboveN = Number.isFinite(Number(e.windowAbove)) ? Number(e.windowAbove) : winScores.filter(x => x >= th).length;
  const maxW = nW ? wins.reduce((a, b) => (Number(b.score) || 0) > (Number(a.score) || 0) ? b : a) : null;
  const minW = nW ? wins.reduce((a, b) => (Number(b.score) || 0) < (Number(a.score) || 0) ? b : a) : null;
  const maxS = maxW ? Number(maxW.score) || 0 : 0;
  const minS = minW ? Number(minW.score) || 0 : 0;
  const spread = Math.max(0, maxS - minS);
  const abovePct = nW ? Math.round(aboveN / nW * 100) : 0;
  const ciRange = (() => {
    const arr = Array.isArray(r.confidenceInterval) ? r.confidenceInterval.map(Number) : null;
    if (arr && arr.length === 2 && arr.every(Number.isFinite)) {
      return [Math.max(0, Math.min(1, arr[0])), Math.max(0, Math.min(1, arr[1]))];
    }
    const mm = /\[\s*([0-9.]+)\s*[–\-~]\s*([0-9.]+)\s*\]/.exec(String(r.ci || ''));
    if (mm) {
      const a = Number(mm[1]), b = Number(mm[2]);
      if (Number.isFinite(a) && Number.isFinite(b)) return [a, b];
    }
    if (nW) {
      const ps = winScores.slice().sort((a, b) => a - b);
      const low = ps.length < 3 ? ps[0] : ps[Math.floor(0.1 * (ps.length - 1))];
      const high = ps.length < 3 ? ps[ps.length - 1] : ps[Math.floor(0.9 * (ps.length - 1))];
      return [Math.max(0, Math.min(low, risk)), Math.min(1, Math.max(high, risk))];
    }
    return null;
  })();
  const ciText = ciRange ? `${ciRange[0].toFixed(4)} – ${ciRange[1].toFixed(4)}` : '—';
  const span = w => `${Number(w.start).toFixed(1)}–${Number(w.end).toFixed(1)}s`;
  const stVerdict = !nW
    ? { cls: 'mix', text: e.degraded ? '当前为纯声学规则降级结果：没有模型滑窗，无法统计逐窗分布稳定性。' : '本次结果没有模型滑窗输出，无法统计逐窗稳定性。' }
    : (aboveN === 0
      ? { cls: 'ok', text: `全部 ${nW} 个滑窗均低于阈值 ${th.toFixed(2)}，未出现跨阈值分歧窗，整段判断方向一致。` }
      : (aboveN === nW
        ? { cls: 'warn', text: `全部 ${nW} 个滑窗均 ≥ 阈值 ${th.toFixed(2)}，方向一致；但阈值本身未校准，仍建议回拨电话人工核实。` }
        : { cls: 'mix', text: `${aboveN} / ${nW} 个滑窗 ≥ 阈值，同一段音频存在跨阈值分歧：风险分主要由部分高分窗拉动，建议逐段复核。` }));
  const stabilityCard = `<div class="basis-card basis-stability">
      <div class="basis-sub">结果稳定性 · 逐窗分布</div>
      <div class="st-ci">
        <span>置信区间（滑窗分位数，覆盖综合风险分）</span>
        <b>${ciText}</b>
      </div>
      ${nW ? `
      <div class="st-grid">
        <div><span>最高窗</span><b>${span(maxW)}</b><em>${maxS.toFixed(4)} · logit ${Number(maxW.logit).toFixed(2)}</em></div>
        <div><span>最低窗</span><b>${span(minW)}</b><em>${minS.toFixed(4)} · logit ${Number(minW.logit).toFixed(2)}</em></div>
        <div><span>超阈值窗</span><b>${aboveN} / ${nW}</b><em>${abovePct}% · 阈值 ${th.toFixed(2)}</em></div>
        <div><span>滑窗分差</span><b>${spread.toFixed(4)}</b><em>最高 − 最低</em></div>
      </div>
      <div class="st-verdict ${stVerdict.cls}">${esc(stVerdict.text)}</div>
      <div class="basis-note">置信区间由滑窗分位数估算，非统计置信水平；区间越宽说明滑窗间分歧越大，分差为最高窗与最低窗之差。</div>
      <div class="basis-note caveat">本次共 ${nW} 个滑窗（${(model.windowSec || 4)}s 窗 / ${(model.hopSec || 2)}s 步长）。窗数较少时分布仅作稳定性参考，不代表概率误差范围。</div>
      ` : `
      <div class="st-verdict ${stVerdict.cls}">${esc(stVerdict.text)}</div>
      <div class="basis-note caveat">降级或旧版结果缺少滑窗明细；可重新检测，或到能力边界页查看各阈值来源与模型局限。</div>
      `}
    </div>`;
  $('basisHint').textContent = e.formula || '';
  box.innerHTML = `<div class="basis-grid">
    <div class="basis-main">
      <div class="basis-row">
        <span class="bk">模型分（合成概率）</span>
        <b class="bv">${ms.toFixed(4)}</b>
        <span class="bw">权重 ${mw.toFixed(1)} → 贡献 ${mc.toFixed(4)}</span>
      </div>
      <div class="basis-row">
        <span class="bk">声学线索分</span>
        <b class="bv muted">${es.toFixed(4)}</b>
        <span class="bw">权重 ${ew.toFixed(1)} → 贡献 ${ec.toFixed(4)} · 辅助校正与定位</span>
      </div>
      <div class="basis-eq">
        <span>代入算式</span>
        <code>风险分 = ${mw.toFixed(1)} × ${ms.toFixed(4)} + ${ew.toFixed(1)} × ${es.toFixed(4)} = ${risk.toFixed(4)}</code>
      </div>
      <div class="basis-verdict">
        模型判定 <b>${e.modelVerdict === 'fake' ? '合成/克隆倾向' : '真人原声倾向'}</b>（阈值 ${th.toFixed(2)}）
        · 档位 <b>${esc(e.levelText || '')}</b>（经验档位 ≥0.70 高 / ≥0.40 中，未校准）
      </div>
      <div class="basis-thresh">
        <div class="basis-sub">阈值从哪来（均未经数据校准）</div>
        ${tRows}
      </div>
    </div>
    <div class="basis-wins">
      <div class="basis-sub">逐窗评分（模型原始输出，可逐段复核）</div>
      <div class="bw-list">${winRows}</div>
      <div class="basis-note">${esc(windowLine)}</div>
    </div>
    ${stabilityCard}
  </div>`;
}

/* 清除全部记录：点击“清除记录”→ 弹窗警告 → 完整输入“清除”二字后确认按钮才启用 */
let clearLastFocus = null;
function syncClearHistoryState() {
  const inp = $('clearConfirmInput'), okBtn = $('clearConfirm'), hint = $('clearHint');
  if (!inp || !okBtn) return;
  const raw = inp.value;
  const valid = raw.trim() === '清除';
  okBtn.disabled = !valid;
  if (hint) {
    hint.textContent = valid
      ? '校验通过，可以确认清除。'
      : (raw.length ? '输入不一致：请完整输入“清除”二字。' : '需完整输入“清除”二字，确认按钮才会启用。');
    hint.classList.toggle('ok', valid);
    hint.classList.toggle('bad', !!raw.length && !valid);
  }
  inp.classList.toggle('bad', !!raw.length && !valid);
}
function openClearHistoryModal(sourceEl) {
  const mask = $('clearHistoryModal');
  if (!mask) return;
  clearLastFocus = sourceEl || null;
  const inp = $('clearConfirmInput');
  if (inp) inp.value = '';
  syncClearHistoryState();
  mask.hidden = false;
  setTimeout(() => { if (inp) inp.focus(); }, 30);
}
function closeClearHistoryModal() {
  const mask = $('clearHistoryModal');
  if (!mask || mask.hidden) return;
  mask.hidden = true;
  if (clearLastFocus && clearLastFocus.isConnected && !clearLastFocus.hidden && clearLastFocus.focus) clearLastFocus.focus();
  clearLastFocus = null;
}
function confirmClearHistory() {
  const inp = $('clearConfirmInput');
  if (!inp || inp.value.trim() !== '清除') return;
  if (!loadHistory().length) { closeClearHistoryModal(); return; }
  localStorage.removeItem(CONFIG.historyKey);
  closeClearHistoryModal();
  renderHistory();
  toast('记录已清除');
}

/* 为什么这么判：主证据 = 模型逐窗线索（与风险分来源一致） */
function renderClues(r) {
  const model = (r.explanation && r.explanation.model) || {};
  const wsec = Number(model.windowSec) || 4;
  const hsec = Number(model.hopSec) || 2;
  const th = Number(r.threshold) || 0.5;
  const clues = r.clues || [];
  const highCount = clues.filter(c => c.above).length;
  $('evidenceCount').textContent = clues.length
    ? `${clues.length} 个滑窗 · ${highCount} 个 ≥ ${th.toFixed(2)}`
    : '无滑窗输出';
  if (!clues.length) {
    $('evidenceList').innerHTML = '<div class="basis-empty">本次结果没有模型滑窗输出（推理服务降级或旧版本记录），无法给出逐窗线索；风险分仍按模型分与声学线索分加权计算。</div>';
    return;
  }
  $('evidenceList').innerHTML = clues.map(c => `
    <div class="evidence-card clue ${c.above ? 'hit' : 'pass'}${c.peak ? ' peak' : ''}" data-clue="${c.wi}"${c.iv !== undefined ? ` data-iv="${c.iv}"` : ''} role="button" tabindex="0" aria-label="模型滑窗 ${c.wi + 1}，${fmtTimePrecise(c.start)} 到 ${fmtTimePrecise(c.end)}，模型分 ${c.score.toFixed(4)}">
      <div class="ev-icon">W${c.wi + 1}</div>
      <div class="ev-body">
        <div class="ev-title-row"><span class="ev-title">滑窗 ${c.wi + 1} · ${fmtTimePrecise(c.start)}–${fmtTimePrecise(c.end)}</span><span class="ev-score">模型分 ${c.score.toFixed(4)}</span></div>
        <div class="ev-plain">logit ${c.logit.toFixed(2)} → sigmoid ${c.score.toFixed(4)}；${c.above ? `≥ 阈值 ${th.toFixed(2)}，合成/克隆倾向` : `< 阈值 ${th.toFixed(2)}，真人原声倾向`}</div>
        <div class="ev-tags">
          <span class="ev-tag">模型滑窗 · ${wsec}s 窗 / ${hsec}s 步长</span>
          <span class="ev-tag ${c.above ? 't-fake' : 't-real'}">${c.above ? '≥ 阈值' : '< 阈值'}</span>
          ${c.peak ? '<span class="ev-tag ev-peak">峰值窗</span>' : ''}
          <span class="ev-locate">▸ 点击定位回放</span>
        </div>
      </div>
    </div>`).join('');
}

/* 声学线索：按 0.2 权重计入风险分（模型 0.8），同时用于辅助定位与回放；默认展开、无折叠键，不使用红色"命中"警示 */
function renderAcoustic(r) {
  const list = $('acousticList');
  const count = $('acousticCount');
  const ev = r.evidence || [];
  const ewNum = Number(r.explanation && r.explanation.evidenceWeight);
  const ewTxt = Number.isFinite(ewNum) ? `权重 ${ewNum.toFixed(1)}` : '权重 0.2';
  if (count) count.textContent = ev.length ? `${ev.length} 条 · ${ewTxt}` : '0 条';
  if (!list) return;
  if (!ev.length) {
    list.innerHTML = '<div class="basis-empty">本次未触发声学线索（声学线索分为 0，风险分全部来自模型分 × 0.8）。</div>';
    return;
  }
  list.innerHTML = ev.map((e, i) => `
    <div class="evidence-card aux" data-aud="${i}" role="button" tabindex="0">
      <div class="ev-icon">${esc(e.icon)}</div>
      <div class="ev-body">
        <div class="ev-title-row"><span class="ev-title">${esc(e.title)}</span><span class="ev-score">规则强度 ${Number(e.score).toFixed(2)}</span></div>
        <div class="ev-plain">${esc(e.plain)}</div>
        <div class="ev-tags">
          <span class="ev-tag">${esc(e.tag)}</span>
          <span class="ev-tag">${ewTxt} · 辅助校正</span>
          <span class="ev-locate">▸ 点击回放</span>
        </div>
      </div>
    </div>`).join('');
}

/* 回拨核实清单弹窗：仅中/高风险结果弹出，可在风险面板点“查看回拨核实清单”再次打开 */
let adviceLastFocus = null;
function openAdviceModal() {
  const mask = $('adviceModal');
  if (!mask || !mask.hidden) return;
  const ae = document.activeElement;
  adviceLastFocus = ae && ae !== document.body ? ae : null;
  mask.hidden = false;
  setTimeout(() => { const ok = $('adviceOk'); if (ok && !mask.hidden) ok.focus(); }, 30);
}
function closeAdviceModal() {
  const mask = $('adviceModal');
  if (!mask || mask.hidden) return;
  mask.hidden = true;
  const back = $('openAdvice');
  if (adviceLastFocus && adviceLastFocus.isConnected && adviceLastFocus.focus) adviceLastFocus.focus();
  else if (back && !back.hidden && back.focus) back.focus();
  adviceLastFocus = null;
}

/* 检测页第 3/4 屏与第 2 屏等高：读取第二屏「综合风险判断 + 证据时间轴」（含历史回看提示条）实际内容高度，
   写到 #result 的 --detect-sync-h / --detect-ev-h，让判定依据面板、以及“为什么这么判 + 举证报告 + 声明”
   的视觉总高与第二屏一致；手机/竖屏（≤960，普通滚动）不做拉伸。 */
let detectSyncRO = null;
let detectSyncRaf = 0;
function syncDetectScreenHeights() {
  const res = $('result');
  if (!res || res.hidden) return;
  if (!window.matchMedia || !window.matchMedia('(min-width: 961px)').matches) {
    res.style.removeProperty('--detect-sync-h');
    res.style.removeProperty('--detect-ev-h');
    return;
  }
  const s2 = res.querySelector('.detect-screen-2');
  const s3 = res.querySelector('.detect-screen-3');
  const s4 = res.querySelector('.detect-screen-4');
  if (!s2 || !s3 || !s4) return;
  const gap2 = parseFloat(getComputedStyle(s2).rowGap) || 0;
  const kids2 = [...s2.children].filter(el => el.getClientRects().length > 0);
  const h2 = kids2.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0) + gap2 * Math.max(0, kids2.length - 1);
  if (h2 < 80) return;
  const gap4 = parseFloat(getComputedStyle(s4).rowGap) || 0;
  const rb = s4.querySelector('.report-bar');
  const dec = s4.querySelector('.home-declare');
  const fixed4 = (rb ? rb.getBoundingClientRect().height : 0) + (dec ? dec.getBoundingClientRect().height : 0) + gap4 * 2;
  res.style.setProperty('--detect-sync-h', Math.round(h2) + 'px');
  res.style.setProperty('--detect-ev-h', Math.max(0, Math.round(h2 - fixed4)) + 'px');
}
function scheduleDetectSync() {
  if (detectSyncRaf) return;
  detectSyncRaf = requestAnimationFrame(() => { detectSyncRaf = 0; syncDetectScreenHeights(); });
}
function watchDetectScreens() {
  const res = $('result');
  if (!res) return;
  if (!detectSyncRO && typeof ResizeObserver !== 'undefined') {
    detectSyncRO = new ResizeObserver(scheduleDetectSync);
    ['.detect-screen-2 .result-top', '.detect-screen-2 .timeline-panel', '#restoredNote', '.detect-screen-4 .report-bar', '.detect-screen-4 .home-declare'].forEach(sel => {
      const el = res.querySelector(sel);
      if (el) detectSyncRO.observe(el);
    });
  }
  scheduleDetectSync();
  setTimeout(scheduleDetectSync, 60);
}
window.addEventListener('resize', scheduleDetectSync);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleDetectSync).catch(() => {});

const ui = {
  setProgress(idx, step, title) {
    const total = document.querySelectorAll('.progress-steps span').length || 4;
    const n = Math.max(0, Math.min(total - 1, idx));
    const pct = Math.round(((n + 1) / total) * 100);
    $('progressFill').style.width = pct + '%';
    $('progressPercent').textContent = pct + '%';
    $('progressStep').textContent = step;
    if (title) $('progressTitle').textContent = title;
    document.querySelectorAll('.progress-steps span').forEach((el, i) => {
      el.className = i < n ? 'done' : (i === n ? 'active' : '');
    });
  },

  showError(err) {
    $('progressPanel').hidden = true;
    $('errorPanel').hidden = false;
    $('errTitle').textContent = err.title || '处理失败';
    $('errMsg').textContent = err.msg || String(err);
    $('errAction').innerHTML = (err.actions || []).map(a => `<button data-act="${esc(a.act)}">${esc(a.label)}</button>`).join('');
    $('errorPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  clearError() { $('errorPanel').hidden = true; },

  showResult(r, opts = {}) {
    state.result = r;
    const dur = state.audioBuffer ? state.audioBuffer.duration : (Number(r.duration) || 0);
    r.duration = dur;
    $('result').hidden = false;
    $('progressPanel').hidden = true;
    ui.clearError();

    const high = r.risk >= 0.7, mid = r.risk >= 0.4;
    const color = high ? 'var(--red)' : (mid ? 'var(--amber)' : 'var(--green)');
    $('riskValue').textContent = r.risk.toFixed(2);
    $('riskValue').style.color = color;
    $('gaugeFg').style.stroke = color;
    $('gaugeFg').style.strokeDashoffset = String(327 - 327 * r.risk);
    $('verdict').textContent = r.verdict;
    $('verdict').style.color = color;
    $('verdictDesc').textContent = r.desc;

    $('metaHash').textContent = state.hash; $('metaHash').title = state.hash;
    $('metaTime').textContent = r.time;
    $('metaModel').textContent = r.model;
    $('metaCI').textContent = r.ci;

    renderBasis(r);

    renderClues(r);
    renderAcoustic(r);

    $('durTime').textContent = fmtTime(dur);
    clearClip();
    state.focusIv = null; state.kbIndex = -1;
    state._tlBase = null;
    if (!state.audioBuffer) state.spec = null;
    prepareSpectrogram();
    drawTimeline();
    const note = $('restoredNote');
    if (note) {
      note.hidden = !opts.restored;
      if (opts.restored) $('restoredNoteText').textContent = !opts.fromServer
        ? '后端任务不可用，已用本机保存的快照还原；原始音频缺失，回放不可用。'
        : (opts.missingAudio
          ? '完整结果已按任务号从后端还原，但后端已无原始音频；仅显示评分时间轴，回放不可用。'
          : '完整结果与原始音频已按任务号从后端还原，可照常缩放时间轴、点击模型线索卡回放。');
    }
    if (!opts.restored) state.restoredId = null;
    if (opts.save !== false) saveHistory(r);
    if (opts.scroll !== false) scrollToDetectScreen(2);
    // 回拨核实清单只在综合风险判断为中/高及以上（风险分 ≥ 0.40）时以弹窗出现；低风险不显示
    const warnAdvice = r.risk >= 0.4;
    if ($('openAdvice')) $('openAdvice').hidden = !warnAdvice;
    if (warnAdvice) openAdviceModal();
    else closeAdviceModal();
    watchDetectScreens();
  }
};

/* ============================ 时间轴绘制 ================================= */
const TL = { TOP: 26, SPEC_H: 130, WAVE_TOP: 162, WAVE_H: 62, LABEL_Y: 234, H: 240 };

function timelineDuration() {
  if (state.audioBuffer) return state.audioBuffer.duration;
  const d = state.result && Number(state.result.duration);
  return d && isFinite(d) && d > 0 ? d : 0;
}

function buildTimelineBase(W) {
  const buf = state.audioBuffer;
  const dur = timelineDuration();
  const dpr = window.devicePixelRatio || 1;
  const off = document.createElement('canvas');
  off.width = Math.round(W * dpr); off.height = Math.round(TL.H * dpr);
  const ctx = off.getContext('2d');
  ctx.scale(dpr, dpr);
  const { TOP, SPEC_H, WAVE_TOP, WAVE_H, LABEL_Y } = TL;
  ctx.fillStyle = '#080d18'; ctx.fillRect(0, 0, W, TL.H);
  if (!dur) return off;

  const spec = state.spec;
  if (spec) {
    const cols = spec.cols, rows = spec.rows;
    for (let c = 0; c < cols; c++) {
      const x = (c / cols) * W, cw = W / cols + 1;
      for (let r = 0; r < rows; r++) {
        const raw = spec.data[c * rows + (rows - 1 - r)];
        // 色阶：-80dB→0，0dB→1，让中低能量区也有可见颜色
        const v = Math.max(0, Math.min(1, (raw + 80) / 80));
        ctx.fillStyle = heatColor(v);
        ctx.fillRect(x, TOP + (r / rows) * SPEC_H, cw, SPEC_H / rows + 0.6);
      }
    }
  }

  if (buf) {
    const ch = buf.getChannelData(0);
    const cols = spec ? spec.cols : 480;
    const perCol = Math.max(1, Math.floor(ch.length / cols));
    ctx.fillStyle = 'rgba(63,224,208,.75)';
    const mid = WAVE_TOP + WAVE_H / 2;
    for (let c = 0; c < cols; c++) {
      let mn = 1, mx = -1;
      const s0 = c * perCol;
      for (let i = 0; i < perCol; i += 2) {
        const v = ch[s0 + i] || 0;
        if (v < mn) mn = v; if (v > mx) mx = v;
      }
      const x = (c / cols) * W;
      ctx.fillRect(x, mid + mn * (WAVE_H / 2), Math.max(1, W / cols), Math.max(1, (mx - mn) * (WAVE_H / 2)));
    }
  } else {
    // 历史回看但音频已不可用：仍画区间、时间刻度与说明，不伪造波形/频谱
    ctx.fillStyle = 'rgba(139,154,184,.7)';
    ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('原始音频不可用，未绘制频谱与波形；模型高分窗与逐窗评分仍可查看', W / 2, WAVE_TOP - 24);
    ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
  }

  const intervals = state.result ? state.result.intervals : [];
  intervals.forEach((iv, idx) => {
    const x0 = (iv.start / dur) * W, x1 = (iv.end / dur) * W;
    const focused = state.focusIv === idx;
    ctx.fillStyle = focused ? 'rgba(255,77,99,.32)' : 'rgba(255,77,99,.20)';
    ctx.fillRect(x0, TOP, x1 - x0, WAVE_TOP + WAVE_H - TOP);
    ctx.strokeStyle = focused ? '#ff8fa0' : 'rgba(255,77,99,.85)';
    ctx.lineWidth = focused ? 2 : 1;
    ctx.strokeRect(x0 + .5, TOP + .5, x1 - x0 - 1, WAVE_TOP + WAVE_H - TOP - 1);
    ctx.fillStyle = '#ff4d63'; ctx.fillRect(x0, 4, x1 - x0, 15);
    if (x1 - x0 > 74) {
      ctx.fillStyle = '#1a0509'; ctx.font = '600 10px sans-serif'; ctx.textBaseline = 'middle';
      ctx.fillText(iv.label, x0 + 6, 12);
    }
  });

  ctx.fillStyle = '#63718e'; ctx.font = '10px ui-monospace,monospace'; ctx.textBaseline = 'alphabetic';
  const step = dur <= 15 ? 2 : (dur <= 40 ? 5 : 10);
  for (let t = 0; t <= dur; t += step) {
    const x = (t / dur) * W;
    ctx.fillText(fmtTime(t), Math.min(x + 3, W - 26), LABEL_Y);
    ctx.strokeStyle = 'rgba(99,113,142,.18)';
    ctx.beginPath(); ctx.moveTo(x, TOP); ctx.lineTo(x, WAVE_TOP + WAVE_H); ctx.stroke();
  }
  return off;
}

function drawTimeline() {
  const canvas = $('timelineCanvas');
  const dur = timelineDuration();
  if (!canvas || !dur) return;
  const dpr = window.devicePixelRatio || 1;
  // 基准宽度取滚动容器，不能用 canvas.clientWidth（缩放后它已被放大，会累积）
  const baseW = $('canvasScroll').clientWidth;
  if (!baseW) return;
  const W = baseW * state.zoom;

  const key = `${baseW}|${state.zoom}|${dpr}|${dur}|${state.audioBuffer ? 1 : 0}|${state.spec ? state.spec.cols : 0}|${(state.result ? state.result.intervals.map(i => i.start + '-' + i.end).join(',') : '')}|${state.focusIv}`;
  if (!state._tlBase || state._tlBase.key !== key) {
    state._tlBase = { key, canvas: buildTimelineBase(W) };
  }
  canvas.style.width = W + 'px';
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(TL.H * dpr)) {
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(TL.H * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(state._tlBase.canvas, 0, 0);

  const playT = getCurrentPlayTime();
  if (playT > 0) {
    const px = (playT / dur) * W * dpr;
    ctx.strokeStyle = '#3fe0d0'; ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, (TL.WAVE_TOP + TL.WAVE_H) * dpr); ctx.stroke();
  }
  canvas._geom = { W, H: TL.H, TOP: TL.TOP, SPEC_H: TL.SPEC_H, WAVE_TOP: TL.WAVE_TOP, WAVE_H: TL.WAVE_H };
}

/* ============================== 播放控制 ================================= */
function getCurrentPlayTime() {
  if (!state.playing) return 0;
  const dt = state.ctx.currentTime - state.playStartCtxTime;
  return state.playStartTime + Math.min(dt, state.playDuration);
}
function stopPlayback() {
  if (state.source) { try { state.source.stop(); } catch (_) {} state.source = null; }
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = null; state.playing = false;
  $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
  $('curTime').textContent = fmtTime(0);
  $('playerProgressFill').style.width = '0%';
  drawTimeline();
}
function playFrom(t) {
  if (!state.audioBuffer) { toast('该记录未取到原始音频，无法回放'); return; }
  stopPlayback();
  const ctx = ensureCtx();
  const src = ctx.createBufferSource();
  src.buffer = state.audioBuffer; src.connect(ctx.destination);
  const start = Math.max(0, Math.min(t, state.audioBuffer.duration - .05));
  const duration = state.audioBuffer.duration - start;
  src.start(0, start, duration);
  src.onended = () => { if (state.source === src) stopPlayback(); };
  state.source = src; state.playStartCtxTime = ctx.currentTime;
  state.playStartTime = start; state.playDuration = duration; state.playing = true;
  $('playIcon').innerHTML = '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>';
  tick();
}
function playClip(start, end) {
  if (!state.audioBuffer) { toast('该记录未取到原始音频，无法回放'); return; }
  stopPlayback();
  const ctx = ensureCtx();
  const src = ctx.createBufferSource();
  src.buffer = state.audioBuffer; src.connect(ctx.destination);
  const duration = Math.max(.2, end - start);
  src.start(0, start, duration);
  src.onended = () => { if (state.source === src) stopPlayback(); };
  state.source = src; state.playStartCtxTime = ctx.currentTime;
  state.playStartTime = start; state.playDuration = duration; state.playing = true;
  state.clip = { start, end };
  $('playerClip').hidden = false;
  $('clipRange').textContent = `${fmtTimePrecise(start)} – ${fmtTimePrecise(end)}`;
  $('playIcon').innerHTML = '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>';
  tick();
}
function clearClip() { state.clip = null; $('playerClip').hidden = true; }
function tick() {
  if (!state.playing) return;
  const t = getCurrentPlayTime();
  $('curTime').textContent = fmtTime(t);
  $('playerProgressFill').style.width = (t / state.audioBuffer.duration * 100) + '%';
  drawTimeline();
  state.raf = requestAnimationFrame(tick);
}

/* ============================ 线索联动 =================================== */
function syncFocusCards() {
  const r = state.result;
  if (!r) return;
  document.querySelectorAll('.evidence-card[data-clue]').forEach(c => {
    const clue = (r.clues || []).find(x => x.wi === Number(c.dataset.clue));
    c.classList.toggle('focus-iv', !!clue && clue.iv !== undefined && clue.iv === state.focusIv);
  });
}

/* 点击模型线索卡：高分窗在时间轴高亮，低分窗只回放并提示；历史快照无音频时只定位 */
function focusClue(wi) {
  const r = state.result;
  if (!r) return;
  const clue = (r.clues || []).find(c => c.wi === Number(wi));
  if (!clue) return;
  state.focusIv = clue.iv !== undefined ? clue.iv : null;
  if (clue.iv !== undefined) state.kbIndex = clue.iv;
  syncFocusCards();
  drawTimeline();
  if (state.audioBuffer) playClip(clue.start, clue.end);
  const kind = clue.above ? '模型高分窗' : '模型低分窗';
  $('tlLive').textContent = `已定位${kind} 滑窗 ${clue.wi + 1}，${fmtTimePrecise(clue.start)} 到 ${fmtTimePrecise(clue.end)}，模型分 ${clue.score.toFixed(4)}`;
  $('timelineCanvas').scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (!state.audioBuffer) toast(`已定位滑窗 ${fmtTimePrecise(clue.start)}–${fmtTimePrecise(clue.end)}（模型分 ${clue.score.toFixed(4)}；未取到原始音频，无法回放）`);
  // 放大后把目标区间滚动到可视区（canvasScroll 横向滚动）
  if (state.zoom > 1) {
    const sc = $('canvasScroll');
    const total = sc.scrollWidth;
    const dur = timelineDuration() || 1;
    const x0 = (clue.start / dur) * total;
    const x1 = (clue.end / dur) * total;
    if (x0 < sc.scrollLeft + 16 || x1 > sc.scrollLeft + sc.clientWidth - 16) {
      sc.scrollTo({ left: Math.max(0, x0 - sc.clientWidth * 0.3), behavior: 'smooth' });
    }
  }
}

/* 点击声学线索：定位回放，并说明其已按 0.2 权重计入风险分、但不改变模型滑窗分 */
function ewLabel() {
  const ex = state.result && state.result.explanation;
  const w = Number(ex && ex.evidenceWeight);
  return Number.isFinite(w) ? `声学权重 ${w.toFixed(1)}` : '声学权重 0.2';
}
function focusAcoustic(idx) {
  const r = state.result;
  const e = r && (r.evidence || [])[Number(idx)];
  if (!e) return;
  $('timelineCanvas').scrollIntoView({ behavior: 'smooth', block: 'center' });
  const range = (e.end > e.start)
    ? ((e.end - e.start) < 0.1 ? `${e.start.toFixed(2)}s–${e.end.toFixed(2)}s` : `${fmtTimePrecise(e.start)}–${fmtTimePrecise(e.end)}`)
    : fmtTimePrecise(e.start);
  if (state.audioBuffer && e.end > e.start) {
    clearClip();
    playClip(e.start, e.end);
    toast(`回放声学线索：${e.title} ${range}（${ewLabel()} · 仅辅助定位回放，不改变模型滑窗分）`);
  } else if (state.audioBuffer) {
    playFrom(e.start);
  } else {
    toast(`声学线索 ${e.title} ${range}：${ewLabel()} · 辅助校正与定位；未取到原始音频，无法回放`);
  }
}

/* ============================ 举证报告导出 =============================== */
function buildReportCanvas(r) {
  const W = 1000, H = 1180;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#0b1120'; x.fillRect(0, 0, W, H);
  x.fillStyle = '#111a2e'; x.fillRect(40, 40, W - 80, H - 80);
  x.strokeStyle = '#24304a'; x.lineWidth = 1; x.strokeRect(40, 40, W - 80, H - 80);
  const accent = r.risk >= 0.7 ? '#ff4d63' : (r.risk >= .4 ? '#ffb547' : '#2dd4a7');
  x.fillStyle = '#3fe0d0'; x.font = '700 15px sans-serif'; x.fillText('VOICEGUARD · 声纹守卫', 80, 100);
  x.fillStyle = '#8b9ab8'; x.font = '12px sans-serif'; x.fillText('AI 语音克隆检测举证报告', 80, 124);
  x.fillStyle = accent; x.font = '800 56px ui-monospace,monospace'; x.fillText(r.risk.toFixed(2), 80, 210);
  x.fillStyle = '#e9eefb'; x.font = '700 22px sans-serif'; x.fillText(r.verdict, 260, 200);
  x.fillStyle = '#8b9ab8'; x.font = '13px sans-serif'; x.fillText('风险分 · 置信区间 ' + r.ci, 262, 224);
  x.strokeStyle = '#24304a'; x.beginPath(); x.moveTo(80, 258); x.lineTo(W - 80, 258); x.stroke();
  const meta = [['文件哈希', state.hash], ['检测时间', r.time], ['模型版本', r.model], ['音频时长', fmtTime(r.duration || timelineDuration())], ['风险档位', r.verdict]];
  let y = 296;
  meta.forEach(([k, v]) => {
    x.fillStyle = '#8b9ab8'; x.font = '12px sans-serif'; x.fillText(k, 80, y);
    x.fillStyle = '#e9eefb'; x.font = '13px ui-monospace,monospace'; x.fillText(String(v).slice(0, 48), 300, y); y += 32;
  });
  y += 10;
  const ex = r.explanation;
  if (ex) {
    x.fillStyle = '#3fe0d0'; x.font = '700 14px sans-serif'; x.fillText('判定依据', 80, y); y += 22;
    x.fillStyle = '#e9eefb'; x.font = '12.5px ui-monospace,monospace';
    x.fillText(`风险分 = ${Number(ex.modelWeight).toFixed(1)} × 模型分 ${Number(ex.modelScore).toFixed(4)} + ${Number(ex.evidenceWeight).toFixed(1)} × 声学线索分 ${Number(ex.evidenceScore).toFixed(4)} = ${Number(ex.riskScore).toFixed(4)}`, 80, y); y += 20;
    x.fillStyle = '#8b9ab8'; x.font = '11.5px sans-serif';
    const mc = ex.model || {};
    const line2 = `${ex.engineName || ''} · ${Number(ex.windowCount) || 0} 滑窗（${mc.windowSec || 4}s 窗/${mc.hopSec || 2}s 步长），${Number(ex.windowAbove) || 0} 窗 ≥ 阈值 ${Number(ex.threshold || 0.5).toFixed(2)}；声学线索按 0.2 权重辅助校正并用于定位`;
    x.fillText(line2.length > 66 ? line2.slice(0, 65) + '…' : line2, 80, y);
    y += 20;
    const line3 = `阈值来源：模型 ${Number(ex.threshold || 0.5).toFixed(2)} = sigmoid(logit)=0.5 默认决策边界；档位 0.70/0.40 为经验值，均未校准`;
    x.fillText(line3, 80, y);
    y += 24;
  }
  x.fillStyle = '#3fe0d0'; x.font = '700 14px sans-serif'; x.fillText('模型评分时间轴（红框 = 模型高分窗）', 80, y); y += 16;
  try { x.drawImage($('timelineCanvas'), 80, y, W - 160, 180); } catch (_) {}
  y += 200;
  const rth = Number(r.threshold) || 0.5;
  const rclues = r.clues || [];
  x.fillStyle = '#3fe0d0'; x.font = '700 14px sans-serif'; x.fillText('为什么这么判 · 模型逐窗线索（风险分 = 0.8 × 模型分 + 0.2 × 声学线索分）', 80, y); y += 24;
  if (!rclues.length) {
    x.fillStyle = '#8b9ab8'; x.font = '12px sans-serif'; x.fillText('本次无模型滑窗输出（降级模式或旧版本记录）。', 96, y); y += 26;
  } else {
    const shown = rclues.slice(0, 6);
    shown.forEach(c => {
      x.fillStyle = c.above ? '#ff4d63' : '#2dd4a7'; x.fillRect(80, y - 11, 3, 14);
      x.fillStyle = '#e9eefb'; x.font = '600 12.5px sans-serif';
      const badge = c.peak ? ' · 峰值窗' : '';
      x.fillText(`W${c.wi + 1} · ${fmtTimePrecise(c.start)}–${fmtTimePrecise(c.end)} · 模型分 ${c.score.toFixed(4)}（logit ${c.logit.toFixed(2)}）· ${c.above ? `≥ ${rth.toFixed(2)} 合成倾向` : `< ${rth.toFixed(2)} 真人倾向`}${badge}`, 96, y);
      y += 22;
    });
    if (rclues.length > shown.length) {
      x.fillStyle = '#8b9ab8'; x.font = '11.5px sans-serif';
      x.fillText(`其余 ${rclues.length - shown.length} 个滑窗的评分见系统内「判定依据 · 逐窗评分」。`, 96, y); y += 20;
    }
  }
  x.fillStyle = '#8b9ab8'; x.font = '11.5px sans-serif';
  x.fillText(`声学线索 ${r.evidence.length} 条（权重 0.2，已计入风险分，辅助定位与校正）。`, 80, y + 4); y += 26;
  x.strokeStyle = '#24304a'; x.beginPath(); x.moveTo(80, H - 96); x.lineTo(W - 80, H - 96); x.stroke();
  x.fillStyle = '#ffb547'; x.font = '12px sans-serif';
  x.fillText('声明：本报告由原型系统生成，仅作辅助判断，不能作为司法证据。涉及真实场景请务必核实。', 80, H - 66);
  x.fillStyle = '#63718e'; x.font = '11px ui-monospace,monospace';
  x.fillText('VoiceGuard · AI Hackathon 2027 prototype · ' + Date.now(), 80, H - 42);
  return c;
}

function exportPNG() {
  if (!state.result) return;
  const a = document.createElement('a');
  a.download = `VoiceGuard_举证报告_${Date.now()}.png`;
  a.href = buildReportCanvas(state.result).toDataURL('image/png');
  a.click();
  toast('举证图片已导出');
}

function makePDF(canvas) {
  const jpegB64 = canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
  const bin = atob(jpegB64);
  const jb = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) jb[i] = bin.charCodeAt(i);
  const iw = canvas.width, ih = canvas.height;
  const sc = Math.min((595 - 40) / iw, (842 - 40) / ih);
  const dw = iw * sc, dh = ih * sc, dx = (595 - dw) / 2, dy = (842 - dh) / 2;
  const cont = `q\n${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${dx.toFixed(2)} ${dy.toFixed(2)} cm\n/Im0 Do\nQ\n`;
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>',
    4: `<< /Length ${cont.length} >>\nstream\n${cont}endstream`
  };
  const enc = new TextEncoder();
  const parts = []; let len = 0;
  const push = v => { const b = typeof v === 'string' ? enc.encode(v) : v; parts.push(b); len += b.length; };
  push('%PDF-1.4\n');
  const offs = [0];
  for (let i = 1; i <= 5; i++) {
    offs[i] = len;
    if (i === 5) {
      push(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jb.length} >>\nstream\n`);
      push(jb); push('\nendstream\nendobj\n');
    } else push(`${i} 0 obj\n${objs[i]}\nendobj\n`);
  }
  const xref = len;
  let xs = 'xref\n0 6\n0000000000 65535 f \n';
  for (let i = 1; i <= 5; i++) xs += `${String(offs[i]).padStart(10, '0')} 00000 n \n`;
  xs += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  push(xs);
  return new Blob(parts, { type: 'application/pdf' });
}
function exportPDF() {
  if (!state.result) return;
  const blob = makePDF(buildReportCanvas(state.result));
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.download = `VoiceGuard_举证报告_${Date.now()}.pdf`;
  a.href = url; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('举证 PDF 已导出');
}

/* ============================ 本机历史记录 =============================== */
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(CONFIG.historyKey) || '[]'); }
  catch (_) { return []; }
}
function writeHistory(list) {
  try { localStorage.setItem(CONFIG.historyKey, JSON.stringify(list)); return list.length; } catch (_) {}
  // 配额不足：旧记录降级为摘要（丢弃逐帧/滑窗/依据明细），当前记录保留完整快照
  const slim = list.map((h, i) => i === 0 ? h : { ...h, frameScores: [], windows: [], explanation: null });
  try { localStorage.setItem(CONFIG.historyKey, JSON.stringify(slim)); return slim.length; } catch (_) {}
  for (let n = list.length - 1; n >= 1; n--) {
    try { localStorage.setItem(CONFIG.historyKey, JSON.stringify(list.slice(0, n))); return n; } catch (_) {}
  }
  return 0;
}
function saveHistory(r) {
  // v2：保存还原完整报告所需的快照（逐帧评分 / 滑窗 / 判定依据 / 证据 / 区间）+ jobId 与音频文件名，
  // 之后在“检测记录”里既能离线看摘要，也能按 jobId 从后端取回完整结果与原始音频重绘时间轴。
  const dur = state.audioBuffer ? state.audioBuffer.duration : (Number(r.duration) || 0);
  const fn = state.file && state.file.name ? state.file.name : '';
  const m = /\.([A-Za-z0-9]+)$/.exec(fn);
  const audioFile = r.jobId ? r.jobId + (m ? '.' + m[1] : '.wav') : '';
  const item = {
    v: 2, id: Date.now(), jobId: r.jobId || '', audioFile,
    hash: state.hash, time: r.time, risk: r.risk, verdict: r.verdict,
    duration: dur, model: r.model, ci: r.ci, name: state.name, desc: r.desc,
    modelScore: typeof r.modelScore === 'number' ? r.modelScore : null,
    confidenceInterval: Array.isArray(r.confidenceInterval) ? r.confidenceInterval : null,
    intervals: r.intervals, evidence: r.evidence,
    frameScores: (r.frameScores || []).map(v => Math.round(Number(v) * 1000) / 1000),
    windows: r.windows || [], explanation: r.explanation || null
  };
  const list = loadHistory();
  list.unshift(item);
  writeHistory(list.slice(0, 30));
  renderHistory();
}
function renderHistory() {
  const list = loadHistory();
  const box = $('historyList');
  const clearBtn = $('historyClear');
  if (clearBtn) clearBtn.hidden = !list.length;
  if (!box) return;
  if (!list.length) {
    box.innerHTML = '<div class="history-empty">暂无检测记录。完成一次检测后，报告元数据会自动保存在本机。</div>';
    return;
  }
  box.innerHTML = list.map(h => {
    const color = h.risk >= 0.7 ? 'var(--red)' : (h.risk >= .4 ? 'var(--amber)' : 'var(--green)');
    const name = h.name || '未命名音频';
    const highN = historyHighCount(h);
    return `<div class="history-card">
      <div class="hc-top"><span class="hc-risk" style="color:${color}">${Number(h.risk).toFixed(2)}</span><span class="hc-verdict">${esc(h.verdict || '')}</span></div>
      <div class="hc-scenario" title="${esc(name)}">${esc(name)}</div>
      <div class="hc-meta">${esc(h.time)}<br>${fmtTime(h.duration)} · ${highN} 个模型高分窗 · ${esc(h.model || '')}</div>
      <div class="hc-actions">
        <button class="hc-del" type="button" data-del="${esc(String(h.id))}">删除</button>
        <button class="hc-btn" type="button" data-hid="${esc(String(h.id))}">${h.jobId ? '查看摘要与完整报告' : '查看摘要'}</button>
      </div>
    </div>`;
  }).join('');
}

/* 删除单条记录：点击卡片左下角“删除”→ 弹窗警告 → 必须完整输入“删除”二字，确认按钮才启用 */
let pendingDeleteId = null;
let delLastFocus = null;
function syncDeleteHistoryState() {
  const inp = $('delConfirmInput'), okBtn = $('delConfirm'), hint = $('delHint');
  if (!inp || !okBtn) return;
  const raw = inp.value;
  const valid = raw.trim() === '删除';
  okBtn.disabled = !valid;
  if (hint) {
    hint.textContent = valid
      ? '校验通过，可以确认删除。'
      : (raw.length ? '输入不一致：请完整输入“删除”二字。' : '需完整输入“删除”二字，确认按钮才会启用。');
    hint.classList.toggle('ok', valid);
    hint.classList.toggle('bad', !!raw.length && !valid);
  }
  inp.classList.toggle('bad', !!raw.length && !valid);
}
function openDeleteHistoryModal(id, sourceEl) {
  const mask = $('delHistoryModal');
  if (!mask) return;
  pendingDeleteId = id;
  delLastFocus = sourceEl || null;
  const inp = $('delConfirmInput');
  if (inp) inp.value = '';
  syncDeleteHistoryState();
  mask.hidden = false;
  setTimeout(() => { if (inp) inp.focus(); }, 30);
}
function closeDeleteHistoryModal() {
  const mask = $('delHistoryModal');
  if (!mask || mask.hidden) return;
  mask.hidden = true;
  pendingDeleteId = null;
  if (delLastFocus && delLastFocus.isConnected && delLastFocus.focus) delLastFocus.focus();
  delLastFocus = null;
}
function confirmDeleteHistory() {
  if (!pendingDeleteId) return;
  const inp = $('delConfirmInput');
  if (!inp || inp.value.trim() !== '删除') return;
  const id = String(pendingDeleteId);
  const list = loadHistory();
  const next = list.filter(x => String(x.id) !== id);
  if (next.length === list.length) { closeDeleteHistoryModal(); return; }
  writeHistory(next);
  closeDeleteHistoryModal();
  renderHistory();
  toast('记录已删除');
}

/* 历史记录里的模型高分窗数量：优先按 windows + 阈值重算（兼容旧快照里误存为声学区间的 intervals） */
function historyHighCount(h) {
  const ws = Array.isArray(h.windows) ? h.windows : [];
  if (ws.length) {
    const thRaw = Number(h.explanation && h.explanation.threshold);
    const th = Number.isFinite(thRaw) && thRaw > 0 && thRaw < 1 ? thRaw : 0.5;
    return ws.filter(w => Number(w.score) >= th).length;
  }
  return Array.isArray(h.intervals) ? h.intervals.length : 0;
}

/* 本机快照还原：有 windows 时按当前口径重算模型线索与高分区间，旧版/降级快照退回原字段 */
function historySnapshotResult(h) {
  const windows = Array.isArray(h.windows) ? h.windows : [];
  const derived = windows.length ? deriveModelClues(windows, h.explanation) : null;
  return normalizeResult({
    risk: Number(h.risk) || 0,
    verdict: h.verdict || '检测结果',
    desc: h.desc || '',
    intervals: derived ? derived.intervals : (Array.isArray(h.intervals) ? h.intervals : []),
    frameScores: Array.isArray(h.frameScores) ? h.frameScores : [],
    evidence: Array.isArray(h.evidence) ? h.evidence : [],
    ci: h.ci || '—',
    model: h.model || 'unknown',
    explanation: h.explanation || null,
    windows,
    clues: derived ? derived.clues : [],
    threshold: derived ? derived.threshold : 0.5,
    modelScore: typeof h.modelScore === 'number' ? h.modelScore : null,
    confidenceInterval: Array.isArray(h.confidenceInterval) && h.confidenceInterval.length === 2 ? h.confidenceInterval.map(Number) : null,
    time: h.time || '',
    jobId: h.jobId || '',
    duration: Number(h.duration) || 0
  });
}

/* 原位展开：历史卡片 → 放大为摘要弹窗，关闭时缩回原卡片 */
const modalState = { source: null };
function showHistoryModal(id, sourceEl) {
  const h = loadHistory().find(x => String(x.id) === String(id));
  if (!h) return;
  $('hmTitle').textContent = h.name || '历史报告';
  const rows = [
    ['风险分', Number(h.risk).toFixed(2)], ['结论', h.verdict], ['检测时间', h.time],
    ['文件哈希', h.hash], ['音频时长', fmtTime(h.duration)], ['模型版本', h.model], ['置信区间', h.ci]
  ];
  const canRestore = !!(h.jobId || (h.windows && h.windows.length) || h.explanation);
  const action = canRestore
    ? `<button class="modal-primary" type="button" data-open-full="${h.id}">查看完整报告：证据时间轴 · 模型逐窗线索 · 判定依据</button>
       <div class="modal-hint">${h.jobId
         ? '将按任务号从后端重新读取该次检测的完整结果与原始音频；若后端已清理，则退回本机快照（无音频，仅评分时间轴）。'
         : '将用本机保存的快照还原（无任务号，无法取回原始音频，仅评分时间轴）。'}</div>`
    : `<div class="modal-note">该记录由旧版本保存，只有摘要（没有任务号与逐窗明细）。重新检测一次后，历史记录即可回看完整证据时间轴、模型逐窗线索与判定依据。</div>`;
  const hWins = Array.isArray(h.windows) ? h.windows : [];
  const hThRaw = Number(h.explanation && h.explanation.threshold);
  const hTh = Number.isFinite(hThRaw) && hThRaw > 0 && hThRaw < 1 ? hThRaw : 0.5;
  const hDerived = hWins.length ? deriveModelClues(hWins, h.explanation) : null;
  const hIvs = hDerived ? hDerived.intervals : (Array.isArray(h.intervals) ? h.intervals : []);
  const hPeak = hDerived ? hDerived.clues.find(c => c.peak) : null;
  const hHighText = hIvs.length
    ? hIvs.map(i => `${fmtTimePrecise(i.start)}–${fmtTimePrecise(i.end)} 模型分 ${Number(i.score).toFixed(4)}`).join('、')
    : (hWins.length ? `无（${hWins.length} 个滑窗均低于阈值 ${hTh.toFixed(2)}）` : '无滑窗明细');
  const hPeakText = hPeak ? `${fmtTimePrecise(hPeak.start)}–${fmtTimePrecise(hPeak.end)}，模型分 ${hPeak.score.toFixed(4)}（logit ${hPeak.logit.toFixed(2)}）` : '—';
  $('hmBody').innerHTML = rows.map(([k, v]) => `<div class="modal-row"><span>${esc(k)}</span><code>${esc(v)}</code></div>`).join('')
    + `<div class="modal-ev"><b>模型高分窗：</b>${esc(hHighText)}<br><br><b>最高分滑窗：</b>${esc(hPeakText)}<br><br><b>声学辅助线索：</b>${(h.evidence || []).length} 条（权重 0.2，辅助定位与校正）<br><br><b>说明：</b>${esc(h.desc || '')}</div>`
    + action;
  modalState.source = sourceEl || null;
  FX.expandModal($('historyModal'), $('historyModalPanel'), sourceEl);
}
function closeHistoryModal(done) {
  const mask = $('historyModal');
  if (mask.hidden) { if (done) done(); return; }
  const src = modalState.source;
  modalState.source = null;
  FX.collapseModal(mask, $('historyModalPanel'), src, () => { if (done) done(); });
}

/* 从历史记录还原完整报告：结果优先按 jobId 从后端重建（服务重启后也能由 SQLite 还原），
   音频尝试从 /api/stream 取回；两者都不可用时退回本机快照并如实提示 */
let restoringId = null;
async function restoreHistoryRecord(id) {
  if (restoringId) return;
  const h = loadHistory().find(x => String(x.id) === String(id));
  if (!h) return;
  const hasSnapshot = !!(h.jobId || (h.windows && h.windows.length) || h.explanation);
  if (!hasSnapshot) { toast('该记录为旧版摘要，无法还原时间轴，请重新检测一次'); return; }
  restoringId = id;
  try {
    stopPlayback();
    toast('正在还原历史报告…');

    // 1) 结果：后端按 jobId 重建 → 失败退回本机快照
    let r = null, fromServer = false;
    if (h.jobId) {
      try {
        const res = await fetch(CONFIG.apiBase + '/api/result/' + encodeURIComponent(h.jobId));
        const body = await res.json().catch(() => null);
        const data = body && body.data ? body.data : body;
        if (res.ok && data && data.status === 'done' && typeof data.overallScore === 'number') {
          r = mapBackendResult(data);
          fromServer = true;
        }
      } catch (_) { /* 后端不可达 → 本机快照 */ }
    }
    if (!r) r = historySnapshotResult(h);

    // 2) 音频：/api/stream 仍保留原始文件时取回并解码，还原频谱/波形/回放
    let hasAudio = false;
    state.audioBuffer = null;
    state.spec = null;
    state._specToken++;
    if (h.audioFile) {
      try {
        const res = await fetch(CONFIG.apiBase + '/api/stream/' + encodeURIComponent(h.audioFile));
        if (res.ok) {
          const ab = await res.arrayBuffer();
          const ctx = ensureCtx();
          const buf = await ctx.decodeAudioData(ab.slice(0));
          if (buf && buf.duration > 0) { state.audioBuffer = buf; hasAudio = true; }
        }
      } catch (_) { state.audioBuffer = null; }
    }

    r.duration = hasAudio ? state.audioBuffer.duration : (Number(h.duration) || Number(r.duration) || 0);
    r.time = h.time || r.time;
    r.jobId = h.jobId || r.jobId || '';
    state.hash = h.hash || '—';
    state.name = h.name || '';
    state.file = null;
    state.restoredId = id;
    state.zoom = 1;
    state.clip = null;
    state.focusIv = null;
    state.kbIndex = -1;
    state._tlBase = null;
    document.querySelectorAll('.zoom-ctrl button').forEach(b => b.classList.toggle('active', b.dataset.zoom === '1'));
    if ($('tlScrollHint')) $('tlScrollHint').hidden = true;
    if ($('canvasScroll')) $('canvasScroll').scrollLeft = 0;

    ui.showResult(r, { save: false, restored: true, missingAudio: !hasAudio, fromServer, scroll: false });
    if (location.hash !== '#/detect') location.hash = '#/detect';
    else showRoute('detect', { keepScroll: true });
    requestAnimationFrame(() => {
      if (state.restoredId === id) scrollToDetectScreen(2);
    });
    toast(hasAudio ? '已还原历史报告（含原始音频）' : '已还原历史报告（无原始音频，仅评分时间轴）');
  } catch (err) {
    console.error(err);
    toast('还原失败：' + (err && err.message ? err.message : err));
  } finally {
    restoringId = null;
  }
}

/* ======================= 实测样本加载（真实上传后端推理） ================ */
async function loadSample(key, btn) {
  const s = CONFIG.samples[key];
  if (!s) return;
  if (state.analyzing) { toast('正在检测中，请等待当前音频完成后再试'); return; }
  if (btn) { btn.disabled = true; btn.classList.add('loading'); }
  setUploadBusy(s.name || '示例音频', '正在加载示例语音…');
  toast('正在加载示例音频…');
  try {
    const res = await fetch(s.url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    const file = new File([blob], s.name, { type: s.type });
    // 示例语音仅用于体验检测流程：不写入本机检测记录
    await startAnalysis(file, { save: false, busyAlready: true });
  } catch (err) {
    console.error(err);
    if (err instanceof AppError) ui.showError(err);
    else ui.showError(ERR.SAMPLE(`无法读取示例音频 ${s.url}（${err && err.message ? err.message : err}）。请直接上传本地音频。`));
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('loading'); }
    resetUploadZone();
  }
}

/* ============================== 路由 ==================================== */
const ROUTES = {
  home: { view: 'view-home', title: '声纹守卫 VoiceGuard — 可解释的 AI 语音克隆检测' },
  detect: { view: 'view-detect', title: '检测流程 · 声纹守卫 VoiceGuard' },
  limits: { view: 'view-limits', title: '能力边界 · 声纹守卫 VoiceGuard' },
  history: { view: 'view-history', title: '检测记录 · 声纹守卫 VoiceGuard' }
};
let revealFx = null;
let navLiquid = null;
let carouselFx = null;
let overviewFx = null;

function currentRoute() {
  const raw = (location.hash || '').replace(/^#\/?/, '').split(/[?/]/)[0];
  return ROUTES[raw] ? raw : 'home';
}

function showRoute(route, opts = {}) {
  const key = ROUTES[route] ? route : 'home';
  if (state.playing) stopPlayback();
  document.querySelectorAll('.page-view').forEach(v => { v.hidden = v.dataset.view !== key; });
  document.querySelectorAll('[data-route]').forEach(a => {
    const on = a.dataset.route === key;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  document.title = ROUTES[key].title;
  if (key !== 'detect' && typeof closeAdviceModal === 'function') closeAdviceModal();
  document.documentElement.classList.toggle('route-home', key === 'home');
  document.documentElement.classList.toggle('route-limits', key === 'limits');
  document.documentElement.classList.toggle('route-detect', key === 'detect');
  if (navLiquid) navLiquid.update(key);
  if (overviewFx && overviewFx.isOpen()) overviewFx.close();
  if (key === 'history') renderHistory();
  if (!opts.keepScroll) {
    try { window.scrollTo({ top: 0, left: 0, behavior: 'instant' }); }
    catch (_) { window.scrollTo(0, 0); }
  }
  const view = $(ROUTES[key].view);
  if (revealFx) {
    revealFx.prepare(view);
    // 双 rAF：等浏览器把复位后的隐藏态真正绘制一帧，再开始观察，切换页面时浮现动效每次都会重播
    requestAnimationFrame(() => requestAnimationFrame(() => revealFx.observe(view)));
  }
  if (key === 'home' && carouselFx) carouselFx.reset();
  if (key === 'detect' && state.result && !$('result').hidden) drawTimeline();
}

/* 上传区状态：检测中显示文件名 + “检测中…”，禁用选择/拖入/示例按钮以防并发；结束或失败后恢复上传样式 */
function setUploadBusy(fileName, step) {
  const dz = $('dropzone');
  if (!dz) return;
  state.analyzing = true;
  const name = String(fileName || state.name || '未命名音频');
  dz.classList.add('busy');
  dz.classList.remove('dragover');
  dz.setAttribute('aria-busy', 'true');
  dz.setAttribute('aria-disabled', 'true');
  dz.setAttribute('aria-label', `正在检测 ${name}`);
  dz.tabIndex = -1;
  if ($('dropDefault')) $('dropDefault').setAttribute('aria-hidden', 'true');
  if ($('dropBusy')) $('dropBusy').hidden = false;
  if ($('dropBusyName')) { $('dropBusyName').textContent = name; $('dropBusyName').title = name; }
  if ($('dropBusyStep')) $('dropBusyStep').textContent = step || '正在上传音频…';
  const fi = $('fileInput');
  if (fi) fi.disabled = true;
  document.querySelectorAll('.example-btn[data-sample]').forEach(b => { b.disabled = true; });
  const card = $('upload');
  if (card) card.classList.add('is-analyzing');
}
function setUploadStep(step) {
  if (state.analyzing && step && $('dropBusyStep')) $('dropBusyStep').textContent = step;
}
function resetUploadZone() {
  const dz = $('dropzone');
  state.analyzing = false;
  if (!dz) return;
  dz.classList.remove('busy', 'dragover');
  dz.removeAttribute('aria-busy');
  dz.removeAttribute('aria-disabled');
  dz.setAttribute('aria-label', '上传音频');
  dz.tabIndex = 0;
  if ($('dropDefault')) { $('dropDefault').hidden = false; $('dropDefault').removeAttribute('aria-hidden'); }
  if ($('dropBusy')) $('dropBusy').hidden = true;
  const fi = $('fileInput');
  if (fi) fi.disabled = false;
  document.querySelectorAll('.example-btn[data-sample]').forEach(b => { b.disabled = false; });
  const card = $('upload');
  if (card) card.classList.remove('is-analyzing');
}

/* ============================== 事件绑定 ================================= */
function bindEvents() {
  const dz = $('dropzone'), fi = $('fileInput');

  dz.addEventListener('click', () => { if (state.analyzing) return; fi.click(); });
  dz.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault();
    if (state.analyzing) return;
    fi.click();
  });
  ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault();
    if (!state.analyzing) dz.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('dragover'); }));
  dz.addEventListener('drop', e => {
    if (state.analyzing) return;
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (f) startAnalysis(f);
  });
  fi.addEventListener('change', e => {
    const f = e.target.files[0];
    fi.value = '';
    if (!f || state.analyzing) return;
    startAnalysis(f);
  });

  // 实测样本 → 真实上传后端
  document.querySelectorAll('.example-btn[data-sample]').forEach(b => {
    b.addEventListener('click', () => loadSample(b.dataset.sample, b));
  });

  $('errClose').addEventListener('click', ui.clearError);
  $('errAction').addEventListener('click', e => {
    const act = e.target.dataset ? e.target.dataset.act : '';
    if (!act) return;
    ui.clearError();
    if (act === 'upload') fi.click();
    if (act === 'reset') { stopPlayback(); $('result').hidden = true; resetUploadZone(); homeScrollTo(0); }
  });

  $('playBtn').addEventListener('click', () => {
    if (!state.audioBuffer) { toast('该记录未取到原始音频，无法播放'); return; }
    if (state.playing) stopPlayback();
    else playFrom(state.clip ? state.clip.start : 0);
  });
  $('clearClip').addEventListener('click', e => { e.stopPropagation(); clearClip(); stopPlayback(); });
  $('resetBtn').addEventListener('click', () => {
    stopPlayback(); closeAdviceModal(); resetUploadZone(); $('result').hidden = true;
    if ($('restoredNote')) $('restoredNote').hidden = true;
    state.restoredId = null;
    homeScrollTo(0);
  });
  if ($('restoredReset')) $('restoredReset').addEventListener('click', () => $('resetBtn').click());
  $('exportBtn').addEventListener('click', exportPNG);
  $('exportPdfBtn').addEventListener('click', exportPDF);
  $('copyCallback').addEventListener('click', () => copyText(
    '别急着转账！先挂断，别回拨刚才的来电，改用通讯录里存的原号码打过去核实，并问一个只有你们知道的问题。任何"先转账后解释"的要求都不要相信。',
    '核实话术已复制'
  ));

  // 线索联动（事件委托）：模型逐窗线索为主证据，声学线索在默认展开的辅助区回放
  $('evidenceList').addEventListener('click', e => {
    const card = e.target.closest('.evidence-card[data-clue]');
    if (card) focusClue(card.dataset.clue);
  });
  $('evidenceList').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.evidence-card[data-clue]');
    if (card) { e.preventDefault(); focusClue(card.dataset.clue); }
  });
  const audList = $('acousticList');
  if (audList) {
    audList.addEventListener('click', e => {
      const card = e.target.closest('.evidence-card[data-aud]');
      if (card) focusAcoustic(card.dataset.aud);
    });
    audList.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.evidence-card[data-aud]');
      if (card) { e.preventDefault(); focusAcoustic(card.dataset.aud); }
    });
  }

  // 缩放：保持当前视野中心；放大后可滚动 / 拖拽平移
  const sc = $('canvasScroll'), cv = $('timelineCanvas');
  const hint = $('tlScrollHint');
  document.querySelectorAll('.zoom-ctrl button').forEach(b => {
    b.addEventListener('click', () => {
      let centerRatio = 0.5;
      if (timelineDuration() && cv && sc.scrollWidth > sc.clientWidth) {
        centerRatio = (sc.scrollLeft + sc.clientWidth / 2) / sc.scrollWidth;
      }
      state.zoom = Number(b.dataset.zoom);
      document.querySelectorAll('.zoom-ctrl button').forEach(x => x.classList.toggle('active', x === b));
      state._tlBase = null;
      drawTimeline();
      if (hint) hint.hidden = state.zoom <= 1;
      if (state.zoom > 1) {
        const target = centerRatio * sc.scrollWidth - sc.clientWidth / 2;
        sc.scrollLeft = Math.max(0, Math.min(sc.scrollWidth - sc.clientWidth, target));
      } else {
        sc.scrollLeft = 0;
      }
    });
  });

  // 时间轴交互：拖拽平移 / 滚轮横向 / tooltip / 点击 / 键盘
  let pan = null;
  let suppressClick = false;
  cv.addEventListener('pointerdown', e => {
    if (state.zoom <= 1 || e.button !== 0) return;
    pan = { x: e.clientX, left: sc.scrollLeft, moved: false, id: e.pointerId };
  });
  cv.addEventListener('pointermove', e => {
    if (pan && e.pointerId === pan.id) {
      const dx = e.clientX - pan.x;
      if (Math.abs(dx) > 4) {
        pan.moved = true;
        suppressClick = true;
        sc.scrollLeft = pan.left - dx;
        cv.style.cursor = 'grabbing';
      }
    }
  });
  const endPan = e => {
    if (pan && e.pointerId === pan.id) {
      if (pan.moved) setTimeout(() => { suppressClick = false; }, 0);
      pan = null;
      cv.style.cursor = '';
    }
  };
  cv.addEventListener('pointerup', endPan);
  cv.addEventListener('pointercancel', endPan);
  cv.addEventListener('pointerleave', e => { endPan(e); $('canvasTooltip').hidden = true; });
  cv.addEventListener('wheel', e => {
    if (state.zoom <= 1) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      sc.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
  cv.addEventListener('mousemove', e => {
    const dur = timelineDuration();
    if (!dur || !cv._geom) return;
    const rect = cv.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const t = (x / rect.width) * dur;
    const tip = $('canvasTooltip');
    tip.hidden = false;
    tip.textContent = fmtTimePrecise(t) + (state.result && state.result.frameScores.length
      ? '  ·  模型逐帧分 ' + (state.result.frameScores[Math.min(state.result.frameScores.length - 1, Math.floor(t / .1))] || 0).toFixed(2) : '');
    tip.style.left = Math.min(x + 10, rect.width - 120) + 'px';
    tip.style.top = '6px';
  });
  cv.addEventListener('click', e => {
    if (suppressClick) { suppressClick = false; return; }
    const dur = timelineDuration();
    if (!state.result || !dur) return;
    const rect = cv.getBoundingClientRect();
    const t = ((e.clientX - rect.left) / rect.width) * dur;
    const hit = state.result.intervals.find(iv => t >= iv.start && t <= iv.end);
    if (hit) {
      state.focusIv = state.result.intervals.indexOf(hit);
      syncFocusCards();
      const hr = `${fmtTimePrecise(hit.start)}–${fmtTimePrecise(hit.end)}`;
      if (state.audioBuffer) { playClip(hit.start, hit.end); toast(`回放模型高分窗：${hr}（模型分 ${Number(hit.score).toFixed(4)}）`); }
      else { drawTimeline(); toast(`已定位模型高分窗：${hr}（历史快照无音频，不可回放）`); }
    } else if (state.audioBuffer) {
      clearClip();
      playFrom(t);
    } else {
      toast('该历史快照未取到原始音频，无法回放');
    }
  });
  cv.addEventListener('keydown', e => {
    if (!state.result || !state.result.intervals.length) return;
    const n = state.result.intervals.length;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      state.kbIndex = e.key === 'ArrowRight' ? (state.kbIndex + 1) % n : (state.kbIndex - 1 + n) % n;
      const iv = state.result.intervals[state.kbIndex];
      state.focusIv = state.kbIndex;
      syncFocusCards();
      drawTimeline();
      $('tlLive').textContent = `选中模型高分窗 ${state.kbIndex + 1} / ${n}，${fmtTimePrecise(iv.start)} 到 ${fmtTimePrecise(iv.end)}，按空格回放`;
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      const idx = state.kbIndex < 0 ? 0 : state.kbIndex;
      const clue = (state.result.clues || []).find(c => c.iv === idx);
      if (clue) focusClue(clue.wi);
    } else if (e.key === 'Escape') {
      clearClip();
      stopPlayback();
    }
  });

  // 历史（原位展开 + 缩回）
  $('historyList').addEventListener('click', e => {
    const del = e.target.closest('[data-del]');
    if (del) { openDeleteHistoryModal(del.dataset.del, del); return; }
    const btn = e.target.closest('[data-hid]');
    if (btn) showHistoryModal(btn.dataset.hid, btn.closest('.history-card'));
  });
  const clearBtn = $('historyClear');
  if (clearBtn) clearBtn.addEventListener('click', () => {
    if (!loadHistory().length) return;
    openClearHistoryModal(clearBtn);
  });
  if ($('clearHistoryModal')) {
    $('clearConfirmInput').addEventListener('input', syncClearHistoryState);
    $('clearConfirmInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); if (!$('clearConfirm').disabled) confirmClearHistory(); }
    });
    $('clearConfirm').addEventListener('click', confirmClearHistory);
    $('clearCancel').addEventListener('click', closeClearHistoryModal);
    $('clearModalClose').addEventListener('click', closeClearHistoryModal);
    $('clearHistoryModal').addEventListener('click', e => { if (e.target === $('clearHistoryModal')) closeClearHistoryModal(); });
  }
  if ($('adviceModal')) {
    $('openAdvice').addEventListener('click', openAdviceModal);
    $('adviceClose').addEventListener('click', closeAdviceModal);
    $('adviceOk').addEventListener('click', closeAdviceModal);
    $('adviceModal').addEventListener('click', e => { if (e.target === $('adviceModal')) closeAdviceModal(); });
  }
  if ($('delHistoryModal')) {
    $('delConfirmInput').addEventListener('input', syncDeleteHistoryState);
    $('delConfirmInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); if (!$('delConfirm').disabled) confirmDeleteHistory(); }
    });
    $('delConfirm').addEventListener('click', confirmDeleteHistory);
    $('delCancel').addEventListener('click', closeDeleteHistoryModal);
    $('delModalClose').addEventListener('click', closeDeleteHistoryModal);
    $('delHistoryModal').addEventListener('click', e => { if (e.target === $('delHistoryModal')) closeDeleteHistoryModal(); });
  }
  $('hmBody').addEventListener('click', e => {
    const b = e.target.closest('[data-open-full]');
    if (!b) return;
    const id = b.dataset.openFull;
    closeHistoryModal(() => restoreHistoryRecord(id));
  });
  $('hmClose').addEventListener('click', () => closeHistoryModal());
  $('historyModal').addEventListener('click', e => { if (e.target === $('historyModal')) closeHistoryModal(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && $('adviceModal') && !$('adviceModal').hidden) closeAdviceModal();
    else if (e.key === 'Escape' && $('clearHistoryModal') && !$('clearHistoryModal').hidden) closeClearHistoryModal();
    else if (e.key === 'Escape' && $('delHistoryModal') && !$('delHistoryModal').hidden) closeDeleteHistoryModal();
    else if (e.key === 'Escape' && $('historyModal') && !$('historyModal').hidden) closeHistoryModal();
  });

  window.addEventListener('resize', () => {
    if (state.result && !$('result').hidden && !$('view-detect').hidden) drawTimeline();
  });
  window.addEventListener('hashchange', () => showRoute(currentRoute()));
}

/* 同步固定顶栏高度到 CSS 变量：正文留出等量顶部内边距，锚点/滚动定位也不被顶栏遮住 */
function syncHeaderOffset() {
  const h = document.querySelector('.site-header');
  if (!h) return;
  const px = Math.round(h.offsetHeight);
  if (px > 0) document.documentElement.style.setProperty('--header-h', px + 'px');
}

/* 整屏分页（首页 2 屏 / 能力边界 2 屏 / 检测流程结果 4 屏）的滚轮 + 触屏翻屏：
   仅当当前页所有屏幕内容都放得进视口（≤ 视口 - 顶栏 + 2）时接管，否则退化普通滚动；
   离开这些页面、总览开启、历史弹窗打开时都不拦截。 */
let homePagerLock = 0;
let homeTouch = null;
let homeSuppressClick = 0;
function detectScreenEl(n) {
  return document.querySelector('.page-view[data-view="detect"] .detect-screen-' + n);
}
function detectScreenTop(n) {
  const el = detectScreenEl(n);
  if (!el || el.hidden) return 0;
  const headH = document.querySelector('.site-header') ? document.querySelector('.site-header').offsetHeight : 0;
  return Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY - headH));
}
function scrollToDetectScreen(n) {
  const el = detectScreenEl(n);
  if (!el) return;
  homePagerLock = Date.now() + 720;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const top = detectScreenTop(n);
  try { window.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' }); }
  catch (_) { window.scrollTo(0, top); }
}
function homeOverviewStop() {
  const route = currentRoute();
  if (route !== 'home' && route !== 'limits' && route !== 'detect') return null;
  if (document.body.classList.contains('overview-on')) return null;
  const hm = $('historyModal');
  if (hm && !hm.hidden) return null;
  const view = document.querySelector(route === 'home' ? '.page-view[data-view="home"]' : (route === 'limits' ? '.page-view[data-view="limits"]' : '.page-view[data-view="detect"]'));
  if (!view) return null;
  let screens;
  if (route === 'home') screens = [view.querySelector('.home-hero'), view.querySelector('.home-overview')];
  else if (route === 'limits') screens = Array.from(view.querySelectorAll('.limits-screen'));
  else {
    const res = $('result');
    if (!res || res.hidden || state.analyzing) return null;
    screens = [view.querySelector('.detect-screen-1'), detectScreenEl(2), detectScreenEl(3), detectScreenEl(4)];
  }
  if (!screens.length || screens.some(s => !s || s.hidden)) return null;
  const headH = document.querySelector('.site-header') ? document.querySelector('.site-header').offsetHeight : 0;
  const avail = window.innerHeight - headH;
  if (screens.some(s => s.offsetHeight > avail + 2)) return null;
  const stops = screens.map(s => Math.max(0, Math.round(s.getBoundingClientRect().top + window.scrollY - headH)));
  stops[0] = 0;
  for (let i = 1; i < stops.length; i++) if (stops[i] <= stops[i - 1] + 20) return null;
  const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  return { stops, maxY: Math.max(maxY, stops[stops.length - 1]) };
}
function homeScrollTo(target) {
  homePagerLock = Date.now() + 680;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  try { window.scrollTo({ top: target, behavior: reduce ? 'auto' : 'smooth' }); }
  catch (_) { window.scrollTo(0, target); }
}
/* 触屏滑动分页：按屏幕序列前进 / 回退一屏；最后一屏到底后不拦截 */
function homeTouchTarget(dir, t) {
  const y = window.scrollY;
  const stops = t.stops;
  if (dir > 0) {
    const next = stops.find(s => s > y + 2);
    if (next !== undefined) return next;
    if (y < t.maxY - 2) return t.maxY;
    return null;
  }
  const prev = stops.slice().reverse().find(s => s < y - 2);
  return prev !== undefined ? prev : null;
}
function bindHomePager() {
  window.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || !e.deltaY) return;
    const t = homeOverviewStop();
    if (!t) return;
    const now = Date.now();
    if (now < homePagerLock) { e.preventDefault(); return; }
    const y = window.scrollY;
    let target = null;
    if (e.deltaY > 0) {
      const next = t.stops.find(s => s > y + 2);
      if (next !== undefined) target = next;
      else if (y < t.maxY - 2) target = t.maxY;
    } else {
      const prev = t.stops.slice().reverse().find(s => s < y - 2);
      if (prev !== undefined) target = prev;
    }
    if (target === null) return;
    e.preventDefault();
    homeScrollTo(target);
  }, { passive: false });

  // 触屏：纵向滑动整屏切换（滚轮/触控板走上面的 wheel 分支）；横向手势、不可翻屏时交还原生滚动
  window.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { homeTouch = null; return; }
    homeTouch = {
      x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(),
      active: false, locked: Date.now() < homePagerLock
    };
  }, { passive: true });
  window.addEventListener('touchmove', (e) => {
    if (!homeTouch || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - homeTouch.x;
    const dy = e.touches[0].clientY - homeTouch.y;
    if (!homeTouch.active) {
      if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
      if (Math.abs(dy) <= Math.abs(dx) * 1.1) { homeTouch = null; return; }
      if (homeTouch.locked || !homeOverviewStop()) { homeTouch = null; return; }
      homeTouch.active = true;
    }
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  window.addEventListener('touchend', (e) => {
    if (!homeTouch) return;
    const s = homeTouch; homeTouch = null;
    if (!s.active) return;
    homeSuppressClick = Date.now() + 380;
    const t = homeOverviewStop();
    if (!t) return;
    const pt = e.changedTouches && e.changedTouches[0];
    const dy = (pt ? pt.clientY : s.y) - s.y;
    const dt = Date.now() - s.t;
    const far = Math.abs(dy) > 56 || (dt < 280 && Math.abs(dy) > 24);
    if (!far) return;
    const target = homeTouchTarget(dy < 0 ? 1 : -1, t);
    if (target === null) return;
    homeScrollTo(target);
  }, { passive: true });
  window.addEventListener('touchcancel', () => { homeTouch = null; });
  // 滑动翻页后抑制紧随其后的 click，避免误触首屏按钮 / 链接
  window.addEventListener('click', (e) => {
    if (Date.now() < homeSuppressClick) {
      e.preventDefault(); e.stopPropagation(); homeSuppressClick = 0;
    }
  }, true);
}

/* ============================== 主流程 =================================== */
async function startAnalysis(file, opts = {}) {
  if (state.analyzing && !opts.busyAlready) { toast('正在检测中，请等待当前音频完成后再试'); return; }
  ui.clearError();
  let busyShown = !!opts.busyAlready && state.analyzing;
  try {
    if (!file) throw new AppError('NO_FILE', '缺少音频文件', '请重新选择音频文件，或点击上方实测样本。', [{ label: '重新选择', act: 'upload' }]);
    if (!busyShown) {
      setUploadBusy(file.name || '未命名音频', '正在读取并校验音频…');
      busyShown = true;
    } else {
      setUploadStep('正在读取并校验音频…');
    }
    await decodeFile(file);
    state._tlBase = null;
    state.spec = null;
    state._specToken++;
    $('progressTitle').textContent = '正在分析音频…';
    $('progressPanel').hidden = false;
    $('result').hidden = true;
    $('progressFill').style.width = '0%';
    ui.setProgress(0, '准备上传');
    setUploadStep('正在上传音频…');
    $('progressPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    const meta = { name: state.name, hash: state.hash };
    const result = await API.analyze(state.audioBuffer, file, meta, (idx, step) => {
      ui.setProgress(idx, step);
      setUploadStep(step);
    });
    ui.showResult(result, { save: opts.save !== false });
  } catch (err) {
    console.error(err);
    ui.showError(err instanceof AppError ? err : new AppError('UNKNOWN', '处理失败', '发生未知错误：' + (err && err.message ? err.message : String(err)), [{ label: '重新检测', act: 'reset' }]));
  } finally {
    if (busyShown) resetUploadZone();
  }
}

/* ============================== 启动 ===================================== */
bindEvents();
bindHomePager();
syncHeaderOffset();
window.addEventListener('resize', syncHeaderOffset);
if (window.ResizeObserver) {
  const hdr = document.querySelector('.site-header');
  if (hdr) new ResizeObserver(syncHeaderOffset).observe(hdr);
}
if ($('apiBaseLabel')) $('apiBaseLabel').textContent = CONFIG.apiBase;
revealFx = FX.initReveal();
carouselFx = FX.initCarousel();
navLiquid = FX.initNavLiquid();
overviewFx = FX.initOverview();
FX.initSpotlight();
FX.initMagnetic();
FX.initDock();
renderHistory();
showRoute(currentRoute());
