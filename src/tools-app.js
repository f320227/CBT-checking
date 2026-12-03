// =============================================================================
// 진행자 도구 화면 (tools.html)
// - 응시 전: 배정표 → 응시자별 응시 링크
// - 응시 후: 응시자별 파일 → 분석용 파일 (정리 로직은 src/merge.js)
// - 이상 탐지 엔진은 쓰지 않습니다. 파일은 브라우저 안에서만 처리합니다.
// =============================================================================
import { parseCSV, toCSV } from './csv.js';
import { mergeFiles, examLinks, kindOf, headerOf, buildAiLibrary, ASSIGNMENT_COLUMNS } from './merge.js';

const $ = (id) => document.getElementById(id);
const PAGES_URL = 'https://f320227.github.io/CBT-checking/';
let config = { exam: { sets: ['X', 'Y'] } };

/** 요소 만들기 */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

/** 파일 내려받기 */
function download(name, text, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** 응시 화면 기본 주소: 웹 서버로 열었으면 같은 폴더, 더블클릭이면 GitHub Pages 주소 */
function defaultBase() {
  if (location.protocol === 'file:') return PAGES_URL;
  return location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
}

// ---- 1. 응시 링크 ----
async function onAssignment() {
  const f = $('f-assign').files[0];
  const box = $('links-out');
  box.replaceChildren();
  if (!f) return;
  const text = await f.text();
  if (kindOf(headerOf(text)) !== 'assignment') {
    box.append(el('p', { class: 'error' }, `열 이름이 배정표 형식(${ASSIGNMENT_COLUMNS.join(', ')})과 다릅니다.`));
    return;
  }
  const links = examLinks(parseCSV(text), $('base-url').value);
  const csv = toCSV(links, ['examinee_id', 'seat_id', 'order', 'url'], { bom: true });
  box.append(
    el('table', { class: 'link-table' },
      el('thead', {}, el('tr', {}, el('th', {}, '응시자'), el('th', {}, '좌석'), el('th', {}, '순서'), el('th', {}, '응시 링크'))),
      el('tbody', {}, links.map((l) => el('tr', {}, el('td', {}, l.examinee_id), el('td', {}, l.seat_id), el('td', {}, l.order),
        el('td', {}, el('a', { href: l.url, target: '_blank', rel: 'noopener' }, l.url)))))),
    el('div', { class: 'row' }, el('button', { type: 'button', onclick: () => download('exam_links.csv', csv) }, '링크 목록 저장 (exam_links.csv)')),
    el('p', { class: 'hint' }, '링크 목록에는 AI로 풀 세트가 들어 있지 않으므로 응시 컴퓨터 준비 담당에게 줘도 됩니다.'),
  );
}

// ---- 2. 응시 파일 정리 ----
let collected = []; // 고른 파일 [{ name, text }]

/** 지금 입력칸 값(리허설 모드, AI 이름·입력 방식)으로 정리 결과 계산 */
function currentMerge() {
  return mergeFiles(collected, config, {
    rehearsal: $('rehearsal').checked,
    aiName: $('ai-name').value, inputMethod: $('input-method').value, // AI01… 기록 → ai_library.csv
  });
}

/** 파일을 고르면 읽어 두고 결과 표시 */
async function onCollected() {
  const list = [...$('f-collected').files];
  collected = [];
  for (const f of list) collected.push({ name: f.name, text: await f.text() });
  renderMerge();
}

/**
 * 정리 결과 표시. 저장 버튼은 누르는 순간의 입력칸 값으로 다시 계산해서 저장합니다.
 * (AI 이름을 입력한 뒤 바로 저장 버튼을 눌러도 화면이 다시 그려져 클릭이 사라지지 않도록)
 */
function renderMerge() {
  const box = $('merge-out');
  box.replaceChildren();
  if (!collected.length) return;
  const { outputs, summary, warnings, synthetic } = currentMerge();
  const save = (name) => { const now = currentMerge().outputs; if (now[name]) download(name, now[name]); };
  $('synthetic-badge').hidden = !synthetic;

  const s = summary;
  box.append(
    el('h3', {}, '정리 결과'),
    el('ul', {},
      el('li', {}, `읽은 파일 ${s.files.length}개`),
      el('li', {}, `${$('rehearsal').checked ? '실험처럼 정리한 세션(리허설: P+T)' : '실험(P) 세션'} ${s.experiment_sessions}개 · 조건표 ${s.labels_rows}행`),
      el('li', {}, `기준 그룹(R) 세션 ${s.reference_sessions_used}개 ${Object.entries(s.reference_sessions_by_set).map(([k, v]) => `(세트 ${k}: ${v}개)`).join(' ')}${s.reference_sessions_excluded.length ? ` · 제외 ${s.reference_sessions_excluded.length}개` : ''}`),
      el('li', {}, `앱 점검용(T) 세션 ${s.app_check_sessions}개 (실험 데이터와 따로 저장)`),
      el('li', {}, `AI 풀이 라이브러리(AI01…) 실행 ${Object.entries(s.ai_library_runs).map(([k, v]) => `세트 ${k} ${v}회`).join(', ') || '없음'} → ai_library.csv`)),
    warnings.length
      ? el('div', { class: 'notices' }, el('strong', {}, `확인할 점 ${warnings.length}건`), el('ul', {}, warnings.map((w) => el('li', {}, w))))
      : el('p', { class: 'muted' }, '확인할 점 없음'),
    el('h3', {}, '만든 파일 (저장 후 data\\private 폴더에 넣으세요)'),
    el('div', { class: 'row' }, Object.keys(outputs).map((name) => el('button', { type: 'button', onclick: () => save(name) }, name))),
    el('div', { class: 'row', style: 'margin-top:8px' },
      el('button', { type: 'button', class: 'primary', onclick: () => Object.keys(currentMerge().outputs).forEach((n, i) => setTimeout(() => save(n), i * 400)) }, '모두 저장'),
      el('span', { class: 'hint' }, '브라우저가 "여러 파일 다운로드"를 물으면 허용을 누르세요.')),
    el('details', {}, el('summary', {}, '읽은 파일 목록'),
      el('ul', {}, s.files.map((f) => el('li', {}, `${f.name} — ${f.kind}, ${f.rows}행`)))),
  );
}

// ---- 3. AI 풀이 라이브러리 ----
let aiFiles = []; // 고른 파일 [{ name, text }]
const currentLibrary = () => buildAiLibrary(aiFiles, { aiName: $('lib-ai-name').value, inputMethod: $('lib-input-method').value });

async function onAiRuns() {
  aiFiles = [];
  for (const f of [...$('f-ai-runs').files]) aiFiles.push({ name: f.name, text: await f.text() });
  renderLibrary();
}

function renderLibrary() {
  const box = $('ai-out');
  box.replaceChildren();
  if (!aiFiles.length) return;
  const { rows, summary: s, warnings } = currentLibrary();
  const itemIds = Object.keys(s.items).sort();
  box.append(
    el('h3', {}, '만든 라이브러리'),
    el('ul', {},
      el('li', {}, `실행 ${s.runs.length}회: ${s.runs.join(', ') || '없음'}`),
      el('li', {}, `세트별 ${Object.entries(s.runs_by_set).map(([k, v]) => `세트 ${k} ${v}회`).join(', ') || '없음'} · ${rows.length}행`)),
    warnings.length
      ? el('div', { class: 'notices' }, el('strong', {}, `확인할 점 ${warnings.length}건`), el('ul', {}, warnings.map((w) => el('li', {}, w))))
      : el('p', { class: 'muted' }, '확인할 점 없음'),
    itemIds.length ? el('details', {}, el('summary', {}, '문항별 AI 답 (같은 답이 나온 횟수 · 정답과는 비교하지 않음)'),
      el('table', { class: 'link-table' },
        el('thead', {}, el('tr', {}, el('th', {}, '문항'), el('th', {}, 'AI 답 (횟수)'))),
        el('tbody', {}, itemIds.map((id) => el('tr', {}, el('td', {}, id),
          el('td', {}, Object.entries(s.items[id].answers).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a}번 ×${n}`).join(' · '))))))) : null,
    rows.length ? el('div', { class: 'row', style: 'margin-top:8px' },
      el('button', { type: 'button', class: 'primary', onclick: () => { const lib = currentLibrary(); if (lib.csv) download('ai_library.csv', lib.csv); } }, 'ai_library.csv 저장'),
      el('span', { class: 'hint' }, '저장 버튼을 누르는 순간의 AI 이름·입력 방식이 들어갑니다.')) : null,
    el('details', {}, el('summary', {}, '읽은 파일 목록'),
      el('ul', {}, s.files.map((f) => el('li', {}, `${f.name} — ${f.kind}, ${f.rows}행`)))),
  );
}

async function init() {
  // 버튼·파일 선택 연결을 먼저 해 두고(설정을 읽는 동안 고른 파일도 처리되도록), 그다음 설정을 읽음
  $('base-url').value = defaultBase();
  $('f-assign').addEventListener('change', onAssignment);
  $('base-url').addEventListener('change', onAssignment);
  $('f-collected').addEventListener('change', onCollected);
  $('rehearsal').addEventListener('change', renderMerge);
  $('f-ai-runs').addEventListener('change', onAiRuns);
  // AI 이름·입력 방식은 화면을 다시 그리지 않음 (저장할 때 그 값을 씀)
  $('btn-template').addEventListener('click', () => download('assignment.csv', toCSV([], ASSIGNMENT_COLUMNS, { bom: true })));
  try {
    const inline = globalThis.__PG_INLINE__;
    if (location.protocol === 'file:' && inline && inline['config.json']) config = inline['config.json'];
    else config = await (await fetch('config.json', { cache: 'no-store' })).json();
  } catch { /* 기본값 사용 */ }
}

init();
