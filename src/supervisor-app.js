// =============================================================================
// 감독관 화면 (supervisor.html) - 파일 불러오기, 좌석 배치도, 좌석 상세, 리플레이
// -----------------------------------------------------------------------------
// - 판정은 이상 탐지 엔진(src/engine.js)의 runEngine을 그대로 불러 씁니다. 엔진은 고치지 않습니다.
// - 불러온 파일은 이 기기의 브라우저 안에서만 처리하고 어디에도 보내지 않습니다.
// - 기준값은 화면에서 바꿀 수 없습니다. 평가용 실험 조건 정보는 이 화면에서 다루지 않습니다.
// =============================================================================
import { runEngine, formatMetric, priorityCompare } from './engine.js';
import { parseCSV } from './csv.js';
import { RESPONSE_COLUMNS, EVENT_COLUMNS, SELFREPORT_COLUMNS, isAppCheckId } from './recorder.js';
import { buildReplay, stateAt, recordsAt, formatClock } from './replay.js';

// -----------------------------------------------------------------------------
// 상태
// -----------------------------------------------------------------------------
const files = { responses: [], events: [], reference: null, answerKey: null, aiLibrary: null, items: null }; // items: 합성 데이터용 문항 배점(없으면 items/items.json)
let refParts = []; // 기준 그룹 칸에 고른 파일들 (여러 번 나눠 골라도 계속 더함)
const fileNotes = { responses: [], events: [], reference: [] }; // 중복·충돌·제외 파일 안내
const S = {
  config: null,
  final: null,        // 응시 기록 파일로 계산한 최종 결과 (runEngine 출력)
  replay: null,       // 리플레이 미리 계산 결과
  mode: 'final',      // 'final' | 'replay'
  t: 0,               // 재생 시각(ms)
  playing: false,
  speed: 1,
  lastFrame: 0,
  cpIndex: -1,        // 지금 표시 중인 리플레이 계산 지점
  setFilter: 'all',
  detailSeat: null,   // 열려 있는 좌석 상세
  detailSession: null,
  error: '',
};

const STAGE_STYLE = {
  '확인 필요': { cls: 'st-check', icon: '▲' },
  '관찰': { cls: 'st-watch', icon: '◆' },
  '정상 범위': { cls: 'st-normal', icon: '●' },
  '판단 보류': { cls: 'st-hold', icon: '○' },
};

// 파일 종류별 필요한 열
const REQUIRED = {
  responses: RESPONSE_COLUMNS,
  events: EVENT_COLUMNS,
  reference: RESPONSE_COLUMNS,
  selfreport: SELFREPORT_COLUMNS,
  answerKey: ['set_id', 'item_id', 'correct_answer'],
  aiLibrary: ['set_id', 'item_id', 'ai_answer'],
};

const $ = (id) => document.getElementById(id);

/** 요소 만들기 */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** SVG 요소 만들기 */
function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 단계 배지: 기호 + 글자 + 색 */
function stageBadge(stage) {
  const st = STAGE_STYLE[stage] || STAGE_STYLE['판단 보류'];
  return el('span', { class: `stage-badge ${st.cls}` }, el('span', { 'aria-hidden': 'true' }, st.icon), stage);
}

// -----------------------------------------------------------------------------
// 파일 불러오기
// -----------------------------------------------------------------------------

/** CSV 텍스트를 확인해서 { name, rows, synthetic } 로 만듦 */
function readTable(kind, name, text) {
  const rows = parseCSV(text);
  if (rows.length === 0) throw new Error(`${name}: 데이터 행이 없습니다.`);
  const cols = Object.keys(rows[0]);
  const missing = REQUIRED[kind].filter((c) => !cols.includes(c));
  if (missing.length) throw new Error(`${name}: 필요한 열이 없습니다 (${missing.join(', ')}). 다른 칸에 넣을 파일인지 확인해 주세요.`);
  const synthetic = name.includes('sample_synthetic') || text.includes('합성 데이터(테스트용)');
  const norm = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  return { name, rows, synthetic, norm };
}

/**
 * 여러 파일을 고른 칸(응시 기록·이벤트)에서 중복과 충돌 정리
 * - 내용이 똑같은 파일을 두 번 고르면 한 번만 씀
 * - 같은 세션(응시자+세트)이 다른 파일에도 있으면 먼저 고른 파일의 기록만 쓰고 안내 (섞지 않음)
 * 원본 행은 고치지 않습니다.
 */
function dedupeTables(tables, kind) {
  const notes = [];
  const seenText = new Map();
  const owner = new Map(); // 세션 → 파일 이름
  const out = [];
  for (const t of tables) {
    if (seenText.has(t.norm)) { notes.push(`${t.name}: ${seenText.get(t.norm)}과 내용이 같아 한 번만 씀`); continue; }
    seenText.set(t.norm, t.name);
    const rows = [];
    const dropped = new Set();
    for (const r of t.rows) {
      const key = `${r.examinee_id}|${r.set_id}`;
      const o = owner.get(key);
      if (o && o !== t.name) { dropped.add(key); continue; }
      owner.set(key, t.name);
      rows.push(r);
    }
    for (const key of dropped) notes.push(`${t.name}: 세션 ${key}이(가) ${owner.get(key)}에도 있어 이 파일의 ${key}는 쓰지 않음 (확인 필요)`);
    out.push({ ...t, rows });
  }
  fileNotes[kind] = notes;
  return out;
}

/**
 * 기준 그룹 칸: 여러 파일을 합쳐 하나의 기준 그룹 기록으로 만듦
 * - 응시 기록 파일(R01_responses.csv … 또는 정리된 reference_responses.csv)은 모두 합침 (같은 파일·같은 세션은 한 번만)
 * - 자기보고 파일(R01_selfreport.csv …)도 함께 고르면, 도움을 받았다고 답한(external_help = yes) 세션은 뺌
 * - 응시자 번호가 R로 시작하지 않으면 안내만 함 (빼지 않음)
 * 원본 행은 고치지 않습니다.
 */
function combineReference(tables) {
  const isSelf = (t) => t.kind === 'selfreport';
  const selfTables = tables.filter(isSelf);
  const respTables = dedupeTables(tables.filter((t) => !isSelf(t)), 'reference');
  const notes = fileNotes.reference;
  if (!respTables.length) throw new Error('기준 그룹 칸에 응시 기록 파일(*_responses.csv)이 없습니다. 자기보고 파일만으로는 기준을 만들 수 없습니다.');
  const keyOf = (r) => `${String(r.examinee_id).trim()}|${String(r.set_id).trim()}`;
  const helped = new Set(selfTables.flatMap((t) => t.rows).filter((r) => String(r.external_help).trim().toLowerCase() === 'yes').map(keyOf));
  const rows = [];
  const excluded = new Set();
  for (const t of respTables) {
    for (const r of t.rows) {
      if (helped.has(keyOf(r))) { excluded.add(keyOf(r)); continue; }
      rows.push(r);
    }
  }
  if (excluded.size) notes.push(`기준 그룹: 자기보고에서 도움을 받았다고 답한 세션 ${excluded.size}개 제외 (${[...excluded].sort().join(', ')})`);
  const nonR = [...new Set(rows.map((r) => String(r.examinee_id).trim()).filter((id) => !/^R\d+$/.test(id)))].sort();
  if (nonR.length) notes.push(`기준 그룹 기록에 R로 시작하지 않는 응시자 번호가 있습니다 (${nonR.join(', ')}). 실험 참가자의 혼자 푼 세트를 기준으로 쓰는 경우라면 정상입니다 (본인 기록은 자동으로 뺌).`);
  const bySet = {};
  for (const key of new Set(rows.map(keyOf))) { const set = key.split('|')[1]; bySet[set] = (bySet[set] || 0) + 1; }
  const all = [...respTables, ...selfTables];
  return {
    name: all.length === 1 ? all[0].name : `${all.length}개 파일 (응시 기록 ${respTables.length}개${selfTables.length ? ` + 자기보고 ${selfTables.length}개` : ''})`,
    rows, synthetic: respTables.some((t) => t.synthetic), norm: '',
    summary: `기준 세션 ${Object.entries(bySet).sort().map(([k, v]) => `세트 ${k} ${v}개`).join(', ')}`,
  };
}

/** CSV 첫 줄(주석 줄 제외)의 열 이름 */
function headerCols(text) {
  const line = text.replace(/^\uFEFF/, '').split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#')) || '';
  return line.split(',').map((c) => c.trim());
}

async function readInput(input, kind) {
  const list = [...input.files];
  const tables = [];
  for (const f of list) {
    const text = await f.text();
    // 기준 그룹 칸에는 자기보고 파일도 함께 넣을 수 있음
    const k = kind === 'reference' && headerCols(text).includes('external_help') ? 'selfreport' : kind;
    tables.push({ ...readTable(k, f.name, text), kind: k });
  }
  return tables;
}

function bindInputs() {
  const slots = [
    ['f-responses', 'responses', true], ['f-events', 'events', true],
    ['f-reference', 'reference', true], ['f-answer-key', 'answerKey', false], ['f-ai', 'aiLibrary', false],
  ];
  for (const [id, kind, multi] of slots) {
    $(id).addEventListener('change', async (e) => {
      S.error = '';
      try {
        const tables = await readInput(e.target, kind);
        if (kind === 'reference') {
          // 기준 그룹 칸: 앞에서 고른 파일에 더함 (같은 이름의 파일은 새로 고른 것으로 바꿈)
          const next = refParts.filter((t) => !tables.some((n) => n.name === t.name)).concat(tables);
          fileNotes.reference = [];
          files.reference = next.length ? combineReference(next) : null;
          refParts = next;
          e.target.value = ''; // 같은 파일을 다시 골라도 반영되도록
        }
        else if (multi) files[kind] = dedupeTables(tables, kind);
        else files[kind] = tables[0] || null;
      } catch (err) {
        S.error = err.message;
        e.target.value = '';
        if (kind === 'reference') { fileNotes.reference = []; files.reference = refParts.length ? combineReference(refParts) : null; } // 앞에서 고른 파일은 그대로
      }
      recompute();
    });
  }
  $('btn-sample').addEventListener('click', loadSample);
  $('btn-sample-ref').addEventListener('click', async () => {
    S.error = '';
    try {
      files.reference = readTable('reference', 'sample_synthetic_reference_responses.csv', await fetchText('data/sample_synthetic_reference_responses.csv'));
      fileNotes.reference = [];
      refParts = [];
      $('f-reference').value = '';
    } catch (err) {
      S.error = `합성 기준 데이터를 불러오지 못했습니다: ${err.message}`;
    }
    recompute();
  });
  $('btn-clear-ref').addEventListener('click', () => {
    refParts = []; files.reference = null; fileNotes.reference = [];
    $('f-reference').value = '';
    S.error = '';
    recompute();
  });
  $('btn-clear').addEventListener('click', () => {
    refParts = [];
    files.responses = []; files.events = []; files.reference = null; files.answerKey = null; files.aiLibrary = null; files.items = null;
    fileNotes.responses = []; fileNotes.events = []; fileNotes.reference = [];
    for (const id of ['f-responses', 'f-events', 'f-reference', 'f-answer-key', 'f-ai']) $(id).value = '';
    S.error = '';
    recompute();
  });
}

/**
 * 파일 글자 읽기. 웹 서버로 열었으면 실제 파일을 읽고,
 * 더블클릭으로 열어서(file://) 읽을 수 없으면 HTML 안의 예비 사본(cli/build-html.mjs가 넣음)을 씁니다.
 */
async function fetchText(p) {
  const inline = globalThis.__PG_INLINE__;
  const fromInline = () => (typeof inline[p] === 'string' ? inline[p] : JSON.stringify(inline[p]));
  if (location.protocol === 'file:' && inline && inline[p] !== undefined) return fromInline(); // 더블클릭으로 연 경우
  try {
    const res = await fetch(p, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${p}: ${res.status}`);
    return await res.text();
  } catch (e) {
    if (inline && inline[p] !== undefined) return fromInline();
    throw e;
  }
}

/** 저장소에 들어 있는 합성 데이터(테스트용) 불러오기 */
async function loadSample() {
  S.error = '';
  try {
    const get = async (kind, name) => readTable(kind, name, await fetchText(`data/${name}`));
    fileNotes.responses = []; fileNotes.events = []; fileNotes.reference = [];
    files.responses = [await get('responses', 'sample_synthetic_responses.csv')];
    files.events = [await get('events', 'sample_synthetic_events.csv')];
    files.reference = await get('reference', 'sample_synthetic_reference_responses.csv');
    refParts = [];
    files.answerKey = await get('answerKey', 'sample_synthetic_answer_key.csv');
    files.aiLibrary = await get('aiLibrary', 'sample_synthetic_ai_library.csv');
    files.items = JSON.parse(await fetchText('data/sample_synthetic_items.json')); // 합성 문항 배점 (2·3·4점)
  } catch (err) {
    S.error = `합성 데이터를 불러오지 못했습니다: ${err.message}`;
  }
  recompute();
}

function allTables() {
  return [...files.responses, ...files.events, files.reference, files.answerKey, files.aiLibrary].filter(Boolean);
}

// -----------------------------------------------------------------------------
// 계산
// -----------------------------------------------------------------------------

function engineInput(records) {
  return {
    records,
    referenceRecords: files.reference ? files.reference.rows : [],
    answerKey: files.answerKey ? files.answerKey.rows : [],
    aiLibrary: files.aiLibrary ? files.aiLibrary.rows : null,
    items: currentItems(),
    config: S.config,
  };
}

/** 문항 배점표: 합성 데이터를 불러왔으면 합성 문항, 아니면 items/items.json */
function currentItems() {
  return files.items || S.items || null;
}

/** 파일이 바뀔 때마다: 최종 결과와 리플레이를 다시 계산 */
function recompute() {
  pause();
  S.final = null;
  S.replay = null;
  const needRef = S.config.baseline_source === 'reference_file';
  const missing = [];
  if (!files.answerKey) missing.push('정답표');
  if (needRef && !files.reference) missing.push('기준 그룹 기록');

  if (files.responses.length && missing.length === 0) {
    try {
      S.final = runEngine(engineInput(files.responses.flatMap((t) => t.rows)));
    } catch (err) {
      S.error = `계산 오류: ${err.message}`;
    }
  }
  if (files.events.length && missing.length === 0) {
    try {
      S.replay = buildReplay({
        eventRows: files.events.flatMap((t) => t.rows),
        referenceRecords: files.reference ? files.reference.rows : [],
        answerKey: files.answerKey.rows,
        aiLibrary: files.aiLibrary ? files.aiLibrary.rows : null,
        items: currentItems(),
        config: S.config,
      });
    } catch (err) {
      S.error = `리플레이 계산 오류: ${err.message}`;
    }
  }
  S.t = 0;
  S.cpIndex = -1;
  S.mode = S.final ? 'final' : (S.replay ? 'replay' : 'final');

  const status = [];
  if (files.responses.length) status.push(`응시 기록 ${files.responses.length}개 파일`);
  if (files.events.length) status.push(`이벤트 ${files.events.length}개 파일`);
  if (missing.length && (files.responses.length || files.events.length)) status.push(`계산하려면 필요: ${missing.join(', ')}`);
  $('file-status').textContent = S.error || status.join(' · ');
  $('file-status').className = S.error ? 'error' : 'muted';
  renderFileSlots();
  renderAll();
}

// -----------------------------------------------------------------------------
// 화면에 보일 세션 목록 (최종 결과 또는 리플레이 시각의 상태)
// -----------------------------------------------------------------------------

function viewSessions() {
  if (S.mode === 'replay' && S.replay) {
    return Object.values(stateAt(S.replay, S.t).states);
  }
  if (!S.final) return [];
  return S.final.sessions.map((s) => ({
    session_id: s.session_id, seat_id: s.seat_id, examinee_id: s.examinee_id, set_id: s.set_id,
    stage: s.stage, score: s.score, other_score: s.other_score, axis_hits: s.axis_hits, summary: s.summary, result: s,
  }));
}

/** 세션의 문항별 시간 (막대그래프용) */
function sessionTimes(sessionId) {
  if (S.mode === 'replay' && S.replay) {
    return recordsAt(S.replay.timelines, S.t).filter((r) => `${r.examinee_id}|${r.set_id}` === sessionId);
  }
  return files.responses.flatMap((t) => t.rows).filter((r) => `${r.examinee_id}|${r.set_id}` === sessionId);
}

// -----------------------------------------------------------------------------
// 그리기
// -----------------------------------------------------------------------------

function renderAll() {
  renderTopNotices();
  renderReplayPanel();
  renderFilter();
  renderMap();
  renderDetail();
}

function renderFileSlots() {
  const info = {
    'f-responses': files.responses, 'f-events': files.events,
    'f-reference': files.reference ? [files.reference] : [], 'f-answer-key': files.answerKey ? [files.answerKey] : [],
    'f-ai': files.aiLibrary ? [files.aiLibrary] : [],
  };
  for (const [id, tables] of Object.entries(info)) {
    const slot = $(id).closest('.file-slot');
    slot.querySelectorAll('.loaded').forEach((n) => n.remove());
    if (tables.length) {
      const rows = tables.reduce((s, t) => s + t.rows.length, 0);
      slot.append(el('span', { class: 'loaded' }, `✓ ${tables.map((t) => t.name).join(', ')} (${rows}행${tables[0].summary ? ` · ${tables[0].summary}` : ''})`));
    }
  }
}

/** 불러온 응시 기록·이벤트 중 앱 점검용(T로 시작) 응시자 번호 */
function appCheckIds() {
  const ids = new Set();
  for (const t of [...files.responses, ...files.events]) {
    for (const r of t.rows) if (isAppCheckId(r.examinee_id)) ids.add(String(r.examinee_id).trim());
  }
  return [...ids].sort();
}

function renderTopNotices() {
  const synthetic = allTables().some((t) => t.synthetic);
  const checkIds = appCheckIds();
  $('synthetic-badge').hidden = !synthetic;
  $('appcheck-badge').hidden = checkIds.length === 0;
  const box = $('notices');
  box.replaceChildren();
  const notices = [...fileNotes.responses, ...fileNotes.events, ...fileNotes.reference];
  // 응시 기록 칸에 기준 그룹(R)·AI 라이브러리(AI) 번호가 있으면 안내
  const wrongSlot = [...new Set(files.responses.flatMap((t) => t.rows).map((r) => String(r.examinee_id).trim()).filter((id) => /^(R|AI)\d+$/.test(id)))].sort();
  if (wrongSlot.length) notices.push(`응시 기록 칸에 기준 그룹(R)·AI 풀이(AI) 번호가 있습니다 (${wrongSlot.join(', ')}). 응시 기록 칸에는 판단할 응시자(P, 리허설은 T)만 넣고, R 파일은 기준 그룹 칸에만 넣어 주세요.`);
  // 같은 세션이 응시 기록과 기준 그룹에 모두 있으면 자기 자신과 비교하게 됨
  if (files.reference && files.responses.length) {
    const key = (r) => `${String(r.examinee_id).trim()}|${String(r.set_id).trim()}`;
    const refKeys = new Set(files.reference.rows.map(key));
    const both = [...new Set(files.responses.flatMap((t) => t.rows).map(key).filter((k) => refKeys.has(k)))].sort();
    if (both.length) notices.push(`같은 세션이 응시 기록과 기준 그룹 기록에 모두 있습니다 (${both.join(', ')}). 판단할 때는 그 응시자 본인의 기록을 기준에서 모두 빼고 계산합니다.`);
  }
  if (checkIds.length) notices.push(`앱 점검용 기록(${checkIds.join(', ')})을 불러온 상태입니다. 실험 데이터가 아닙니다.`);
  if ((files.responses.length || files.events.length) && !files.aiLibrary) notices.push('AI 응답 일치: 라이브러리 없음(0점 처리) — AI 풀이 라이브러리 파일을 불러오면 계산합니다.');
  if (synthetic) notices.push('합성 데이터(테스트용)를 불러온 상태입니다. 실제 응시 기록이 아닙니다.');
  if (synthetic && files.reference && files.reference.synthetic && files.responses.some((t) => !t.synthetic)) {
    notices.push('기준 그룹 기록이 합성 데이터(테스트용)이므로, 단계와 기준값은 앱 동작 확인용입니다.');
  }
  if (S.final) notices.push(...S.final.dashboard.notices);
  for (const n of notices) box.append(el('p', {}, `⚠ ${n}`));
  if (S.final && S.final.warnings.length) {
    const d = el('details', {}, el('summary', {}, `기록 이상·기준값 경고 ${S.final.warnings.length}건 보기`),
      el('ul', {}, S.final.warnings.map((w) => el('li', {}, `${w.session_id ? `${w.session_id} · ` : ''}${w.message}`))));
    box.append(d);
  }
  box.hidden = box.childElementCount === 0;
}

function renderReplayPanel() {
  const panel = $('replay-panel');
  panel.hidden = !S.replay;
  if (!S.replay) return;
  const range = $('replay-range');
  range.max = String(S.replay.durationMs);
  range.value = String(Math.round(S.t));
  $('replay-clock').textContent = `${formatClock(S.t)} / ${formatClock(S.replay.durationMs)}`;
  $('btn-play').textContent = S.playing ? '⏸ 일시정지' : '▶ 재생';
  $('btn-replay-off').hidden = !S.final;
  $('btn-replay-off').textContent = S.mode === 'replay' ? '최종 결과 보기' : '리플레이 보기';
}

function renderFilter() {
  const sets = [...new Set(viewSessions().map((s) => s.set_id))].sort();
  const box = $('set-filter');
  const opts = ['all', ...sets];
  if (!opts.includes(S.setFilter)) S.setFilter = 'all';
  box.replaceChildren(...opts.map((v) => el('button', {
    type: 'button', 'aria-pressed': S.setFilter === v ? 'true' : 'false',
    onclick: () => { S.setFilter = v; renderFilter(); renderMap(); },
  }, v === 'all' ? '전체 세트' : `세트 ${v}`)));
  $('mode-label').textContent = S.mode === 'replay' && S.replay ? `· 리플레이 ${formatClock(S.t)} 시점` : (S.final ? '· 최종 결과' : '');
  $('legend').replaceChildren(...Object.keys(STAGE_STYLE).map(stageBadge));
}

/** 좌석 하나의 칸 */
function seatCell(seatId, sessions) {
  if (sessions.length === 0) {
    return el('div', { class: 'seat empty' }, el('span', { class: 'seat-id' }, seatId), el('span', {}, '기록 없음'));
  }
  // 세트 칸(X·Y)을 누르면 그 세트의 상세가 열림. 좌석 번호 등 빈 곳을 누르면 첫 세트
  const onclick = (e) => {
    const box = e.target.closest('[data-session]');
    openDetail(seatId, box ? box.getAttribute('data-session') : null);
  };
  return el('button', { class: 'seat', type: 'button', onclick },
    el('span', { class: 'seat-id' }, seatId),
    sessions.map((s) => el('span', { class: `sess ${(STAGE_STYLE[s.stage] || STAGE_STYLE['판단 보류']).cls}`, 'data-session': s.session_id },
      el('span', { class: 'who' }, `${s.examinee_id} · 세트 ${s.set_id}`, isAppCheckId(s.examinee_id) ? el('span', { class: 'check-tag' }, '앱 점검용') : null),
      stageBadge(s.stage),
      el('span', { class: 'hits' }, s.result ? `${s.score}점` : '끝난 문항 0'))));
}

/**
 * 확인 우선순위 목록: 확인 우선순위 점수 높은 순 → 같은 점수면 해당한 축 규칙 수가 많은 순
 * 단계가 바뀌어도 팝업·알림음·알림 목록 없이 이 순서만 바뀝니다.
 */
function renderRanking() {
  const box = $('ranking');
  const list = viewSessions().filter((s) => s.result && (S.setFilter === 'all' || s.set_id === S.setFilter)).sort(priorityCompare);
  const rc = S.config.rules || {};
  const cuts = rc.stage_cuts || { observe: 30, check: 50 };
  if (!list.length) { box.replaceChildren(el('p', { class: 'muted' }, '아직 표시할 세션이 없습니다.')); return; }
  box.replaceChildren(el('ol', { class: 'ranking' }, list.slice(0, 10).map((s) => el('li', {},
    el('button', { type: 'button', class: s.score >= cuts.check ? 'rank-btn over' : 'rank-btn', onclick: () => openDetail(s.seat_id, s.session_id) },
      el('span', { class: 'rank-score' }, `${s.score}점`),
      ` 좌석 ${s.seat_id} · ${s.examinee_id} · 세트 ${s.set_id} · `, stageBadge(s.stage),
      s.result.top_track ? el('small', { class: 'muted' }, ` ${s.result.tracks[s.result.top_track].name} 트랙${s.other_score ? ` · 다른 트랙 ${s.other_score}점` : ''}`) : null,
      isAppCheckId(s.examinee_id) ? el('span', { class: 'check-tag' }, '앱 점검용') : null)))),
  el('p', { class: 'hint' }, `확인 우선순위 점수 = ${rc.track_combine === 'sum' ? '모든 규칙 점수의 합' : '두 트랙(전체 사용·선별 사용) 점수 중 높은 쪽'} (트랙 점수 = 그 트랙에서 해당한 규칙 점수의 합, '계산 불가'는 0점). ${cuts.observe}점 이상 '관찰', ${cuts.check}점 이상 '확인 필요'. 점수가 같으면 다른 트랙 점수가 높은 순서입니다. 위에서 10개까지 보여 줍니다.`));
}

function renderMap() {
  renderRanking();
  const layout = S.config.seat_layout || { rows: 4, cols: 5, row_labels: 'ABCD' };
  const rows = String(layout.row_labels || '').split('').slice(0, layout.rows);
  const sessions = viewSessions().filter((s) => S.setFilter === 'all' || s.set_id === S.setFilter);
  const map = $('seat-map');
  // display_cols: 화면에 한 줄에 놓을 좌석 수 (예: A-01~A-08을 4개씩 2줄로). 없으면 cols
  map.style.gridTemplateColumns = `repeat(${layout.display_cols || layout.cols}, minmax(0, 1fr))`;
  const inLayout = new Set();
  const cells = [];
  for (const r of rows) {
    for (let c = 1; c <= layout.cols; c += 1) {
      const seatId = `${r}-${String(c).padStart(2, '0')}`;
      inLayout.add(seatId);
      cells.push(seatCell(seatId, sessions.filter((s) => s.seat_id === seatId)));
    }
  }
  map.replaceChildren(...cells);

  // 배치도에 없는 좌석 번호
  const outside = [...new Set(sessions.map((s) => s.seat_id).filter((id) => !inLayout.has(id)))].sort();
  $('outside-seats').replaceChildren(...(outside.length ? [
    el('h3', {}, '배치도 밖 좌석 번호'),
    el('div', { class: 'seat-map', style: 'grid-template-columns: repeat(5, minmax(0, 1fr))' },
      outside.map((id) => seatCell(id || '(좌석 없음)', sessions.filter((s) => s.seat_id === id)))),
  ] : []));
}

// -----------------------------------------------------------------------------
// 좌석 상세
// -----------------------------------------------------------------------------

/** 좌석 상세 열기. sessionId를 주면 그 세션(세트)을 바로 보여 줌 */
function openDetail(seatId, sessionId = null) {
  S.detailSeat = seatId;
  const list = viewSessions().filter((s) => s.seat_id === seatId);
  const preferred = (sessionId && list.find((s) => s.session_id === sessionId))
    || list.find((s) => S.setFilter === 'all' || s.set_id === S.setFilter);
  S.detailSession = preferred ? preferred.session_id : (list[0] && list[0].session_id);
  renderDetail();
}

function closeDetail() {
  S.detailSeat = null;
  S.detailSession = null;
  renderDetail();
}

function renderDetail() {
  const root = $('detail-root');
  if (!S.detailSeat) { root.replaceChildren(); return; }
  const list = viewSessions().filter((s) => s.seat_id === S.detailSeat);
  const s = list.find((x) => x.session_id === S.detailSession) || list[0];
  if (!s) { root.replaceChildren(); return; }

  const content = [
    el('div', { class: 'row', style: 'justify-content: space-between' },
      el('h2', {}, `좌석 ${s.seat_id} · ${s.examinee_id} · 세트 ${s.set_id}`, isAppCheckId(s.examinee_id) ? el('span', { class: 'check-tag' }, '앱 점검용 기록') : null),
      el('button', { onclick: closeDetail }, '닫기')),
  ];
  if (list.length > 1) {
    content.push(el('div', { class: 'tabs row', role: 'group', 'aria-label': '세션 선택' }, list.map((x) => el('button', {
      'aria-pressed': x.session_id === s.session_id ? 'true' : 'false',
      onclick: () => { S.detailSession = x.session_id; renderDetail(); },
    }, `세트 ${x.set_id}`))));
  }
  content.push(el('p', { class: `sess-line` }, stageBadge(s.stage), ` · ${s.summary.replace(`${s.stage} · `, '')}`));
  if (S.mode === 'replay') content.push(el('p', { class: 'hint' }, `리플레이 ${formatClock(S.t)} 시점까지 끝난 문항으로 계산한 값입니다.`));

  const r = s.result;
  if (!r) {
    content.push(el('p', { class: 'muted' }, '아직 끝난 문항이 없습니다.'));
  } else {
    // 트랙별 규칙 표: 값·기준값·해당 여부·점수
    //   전체 사용 트랙: 축 A(정답률 조건 B), 가점 C / 선별 사용 트랙: 축 ①②, 가점 ③
    const ruleRow = (key) => {
      const x = r.rules[key];
      // 해당 조건 기호: ② AI 응답 일치는 '초과(>)', 그 밖의 높은 쪽 규칙은 '이상(≥)', 낮은 쪽 규칙은 '이하(≤)'
      // (설정에서 range·mad 방식을 고르면 모두 초과·미만)
      const strict = (S.config.rules && S.config.rules.threshold_method && S.config.rules.threshold_method !== 'quantile') || key === 'rule_ai_match';
      const sym = x.direction === 'high' ? (strict ? '>' : '≥') : (strict ? '<' : '≤');
      const bound = x.boundary === null || x.boundary === undefined ? '기준 없음' : `${sym} ${Number(x.boundary).toFixed(x.short === 'C' ? 1 : 2)}`;
      return el('tr', {},
        el('td', {}, `${x.short} ${x.name}`, el('br'), el('small', { class: 'muted' }, x.weight === 0 ? '참고 · 점수 없음' : `${x.axis ? '축' : '가점'} · ${x.weight}점${key === 'rule_time_constancy' ? ' · 정답률 조건' : ''}`)),
        el('td', {}, x.value === null ? '-' : Number(x.value).toFixed(x.short === 'C' ? 1 : 2), el('br'), el('small', { class: 'muted' }, x.text)),
        el('td', {}, bound, el('br'), el('small', { class: 'muted' }, x.method_text || '')),
        el('td', { class: x.status === '해당' ? 'flag-hit' : '' }, x.status),
        el('td', { class: x.points ? 'flag-hit' : '' }, x.weight === 0 ? '참고' : `+${x.points}`));
    };
    const cuts = r.stage_cuts || { observe: 30, check: 50 };
    const gate = (S.config.rules && S.config.rules.accuracy_gate_min) ?? 0.6;
    const trackRows = Object.entries(r.tracks || {}).flatMap(([key, tr]) => [
      el('tr', { class: 'track-head' }, el('th', { colspan: '4', scope: 'rowgroup' }, `${tr.name} 트랙`, el('small', { class: 'muted' }, ` · ${tr.desc}${r.top_track === key && r.track_combine !== 'sum' ? ' · 점수에 쓰인 트랙' : ''}`)),
        el('th', {}, `${tr.score}점`)),
      ...tr.rules.map(ruleRow),
      ...(tr.rules.includes('rule_time_constancy') ? [el('tr', {}, el('td', {}, 'B 정답률', el('br'), el('small', { class: 'muted' }, '조건 · 점수 없음')),
        el('td', {}, formatMetric('B', r.B), el('br'), el('small', { class: 'muted' }, `${r.n_correct}/${r.n_items_total} 맞힘`)),
        el('td', {}, `≥ ${Number(gate).toFixed(2)}`, el('br'), el('small', { class: 'muted' }, '합격선')),
        el('td', {}, r.B !== null && r.B >= gate ? '충족' : '미충족'),
        el('td', { colspan: '1' }, el('small', { class: 'muted' }, 'A 인정 조건')))] : []),
    ]);
    content.push(el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, '규칙'), el('th', {}, '값'), el('th', {}, '기준값'), el('th', {}, '해당 여부'), el('th', {}, '점수'))),
      el('tbody', {}, trackRows,
        el('tr', {}, el('td', {}, el('strong', {}, '확인 우선순위 점수')),
          el('td', { colspan: '3' }, `${r.track_combine === 'sum' ? '모든 규칙 점수 합' : '두 트랙 중 높은 점수'} · ${cuts.observe}점 이상 관찰 · ${cuts.check}점 이상 확인 필요 (규칙 하나·가점만으로는 ${cuts.check}점에 닿지 않음)`),
          el('td', {}, el('strong', {}, `${r.score}`))))));
    content.push(el('p', { class: 'muted' },
      `정답 ${r.n_correct}/${r.n_items_total} · 시간 기록 유효 ${r.n_time_valid}문항 · 기록 이상 ${r.n_record_issues}문항 · 기준 세션 ${r.n_reference_sessions}개`));

    content.push(el('h3', {}, '사유'), r.reasons.length ? el('ul', {}, r.reasons.map((x) => el('li', {}, x))) : el('p', { class: 'muted' }, '해당한 규칙 없음'));
    if (r.notes && r.notes.length) content.push(el('ul', { class: 'muted' }, r.notes.map((x) => el('li', {}, x))));
  }

  content.push(el('h3', {}, `세트 ${s.set_id} 문항별 걸린 시간`), el('div', { class: 'chart-wrap' }, barChart(s, sessionTimes(s.session_id))));

  root.replaceChildren(el('div', {
    class: 'detail-backdrop',
    onclick: (e) => { if (e.target === e.currentTarget) closeDetail(); },
  }, el('aside', { class: 'detail', role: 'dialog', 'aria-label': `좌석 ${s.seat_id} 상세` }, content)));
}

/** 문항별 걸린 시간 막대그래프 (단색, 평균 점선) */
function barChart(session, rows) {
  const keyOrder = files.answerKey ? files.answerKey.rows.filter((k) => k.set_id === session.set_id).map((k) => k.item_id) : [];
  const ordered = [...rows].sort((a, b) => {
    const ia = keyOrder.indexOf(a.item_id); const ib = keyOrder.indexOf(b.item_id);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
  });
  if (ordered.length === 0) return el('p', { class: 'muted' }, '표시할 문항이 없습니다.');
  const vals = ordered.map((r) => {
    const v = r.time_sec === '' || r.time_sec === null ? NaN : Number(r.time_sec);
    return Number.isFinite(v) && v > 0 ? v : null;
  });
  const valid = vals.filter((v) => v !== null);
  const max = Math.max(...valid, 1);
  const mean = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
  const W = Math.max(520, ordered.length * 62 + 60);
  const H = 250;
  const pad = { l: 44, r: 76, t: 24, b: 40 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  const bw = Math.min(40, pw / ordered.length - 14);
  const y = (v) => pad.t + ph - (v / (max * 1.1)) * ph;
  const svg = svgEl('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '문항별 걸린 시간 막대그래프' });
  svg.append(svgEl('line', { x1: pad.l, x2: W - pad.r, y1: pad.t + ph, y2: pad.t + ph, stroke: '#9c9c9c' }));
  ordered.forEach((r, i) => {
    const cx = pad.l + (i + 0.5) * (pw / ordered.length);
    const v = vals[i];
    const g = svgEl('g');
    g.append(svgEl('title', {}, `${r.item_id}: ${v === null ? `기록 이상 (${r.time_sec === '' ? '빈칸' : r.time_sec})` : `${r.time_sec}초`}`));
    if (v === null) {
      g.append(svgEl('text', { x: cx, y: pad.t + ph - 6, 'text-anchor': 'middle', 'font-size': 11, fill: '#8a1f1f' }, '기록 이상'));
    } else {
      const top = y(v);
      g.append(svgEl('rect', { x: cx - bw / 2, y: top, width: bw, height: pad.t + ph - top, rx: 4, fill: '#257de0' }));
      g.append(svgEl('text', { x: cx, y: top - 5, 'text-anchor': 'middle', 'font-size': 11, fill: '#333' }, v.toFixed(1)));
    }
    g.append(svgEl('text', { x: cx, y: H - 18, 'text-anchor': 'middle', 'font-size': 12, fill: '#191919' }, r.item_id));
    svg.append(g);
  });
  if (mean !== null) {
    svg.append(svgEl('line', { x1: pad.l, x2: W - pad.r, y1: y(mean), y2: y(mean), stroke: '#555', 'stroke-dasharray': '5 4' }));
    svg.append(svgEl('text', { x: W - pad.r + 6, y: y(mean) + 4, 'font-size': 11, fill: '#555' }, `평균 ${mean.toFixed(1)}초`));
  }
  svg.append(svgEl('text', { x: 4, y: 14, 'font-size': 11, fill: '#555' }, '초'));
  return svg;
}

// -----------------------------------------------------------------------------
// 리플레이 재생
// -----------------------------------------------------------------------------

function pause() {
  S.playing = false;
  if ($('btn-play')) $('btn-play').textContent = '▶ 재생';
}

/** 재생 시각이 바뀌었을 때: 계산 지점이 바뀐 경우에만 배치도를 다시 그림 */
function onTimeChanged(force = false) {
  if (!S.replay) return;
  $('replay-range').value = String(Math.round(S.t));
  $('replay-clock').textContent = `${formatClock(S.t)} / ${formatClock(S.replay.durationMs)}`;
  const idx = stateAt(S.replay, S.t).index;
  if (force || idx !== S.cpIndex) {
    S.cpIndex = idx;
    renderFilter();
    renderMap();
    if (S.detailSeat) renderDetail();
  } else {
    $('mode-label').textContent = `· 리플레이 ${formatClock(S.t)} 시점`;
  }
}

function frame(ts) {
  if (!S.playing) return;
  const dt = S.lastFrame ? ts - S.lastFrame : 0;
  S.lastFrame = ts;
  S.t = Math.min(S.replay.durationMs, S.t + dt * S.speed);
  onTimeChanged();
  if (S.t >= S.replay.durationMs) { pause(); return; }
  requestAnimationFrame(frame);
}

function bindReplay() {
  $('btn-play').addEventListener('click', () => {
    if (!S.replay) return;
    if (S.mode !== 'replay') { S.mode = 'replay'; renderAll(); }
    if (S.playing) { pause(); return; }
    if (S.t >= S.replay.durationMs) S.t = 0;
    S.playing = true;
    S.lastFrame = 0;
    $('btn-play').textContent = '⏸ 일시정지';
    onTimeChanged(true);
    requestAnimationFrame(frame);
  });
  document.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => {
    S.speed = Number(b.dataset.speed);
    document.querySelectorAll('[data-speed]').forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
  }));
  $('replay-range').addEventListener('input', (e) => {
    S.t = Number(e.target.value); // 화면을 다시 그리기 전에 먼저 읽어야 값이 0으로 돌아가지 않음
    if (S.mode !== 'replay') { S.mode = 'replay'; renderAll(); }
    onTimeChanged(true);
  });
  $('btn-replay-off').addEventListener('click', () => {
    pause();
    S.mode = S.mode === 'replay' ? 'final' : 'replay';
    S.cpIndex = -1;
    renderAll();
  });
}

// -----------------------------------------------------------------------------
// 시작
// -----------------------------------------------------------------------------

async function init() {
  try {
    S.config = JSON.parse(await fetchText('config.json'));
    try { S.items = JSON.parse(await fetchText('items/items.json')); } catch { S.items = null; } // 문항 배점 (난이도 구분용)
  } catch (err) {
    document.body.prepend(el('p', { class: 'error', style: 'padding:16px' }, 'config.json을 불러오지 못했습니다. supervisor.html이 최신인지 확인해 주세요(node cli/build-html.mjs).'));
    return;
  }
  bindInputs();
  bindReplay();
  recompute();
}

init();
