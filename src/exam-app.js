// =============================================================================
// 응시자 CBT 화면 (index.html) - 화면 그리기와 버튼 처리
// -----------------------------------------------------------------------------
// - 시간 측정과 기록은 모두 src/recorder.js가 맡고, 이 파일은 화면만 다룹니다.
// - 이 화면은 이상 탐지 엔진과 정답표를 불러오지 않습니다.
//   응시자에게 단계·점수·정답·지표 값을 보여 주지 않습니다.
// - 진행 상태는 브라우저 저장소(localStorage)에 계속 백업해서,
//   새로고침하거나 실수로 닫아도 이어서 진행할 수 있습니다.
// =============================================================================
import { Recorder, parseOrder, indexItems, practiceItem, isAppCheckId } from './recorder.js';

const STORE_PREFIX = 'patternguard_exam:';   // 응시자별 백업 키 앞부분
const ACTIVE_KEY = 'patternguard_exam_active'; // 지금 진행 중인 응시자 번호
const HOLD_MS = 2000;                         // 진행자 버튼 길게 누르기 시간

const app = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');

let config = null;        // config.json
let itemsBySet = {};      // { X: ['X01', ...], Y: [...] }
let imageOf = {};         // 문항 번호 → 이미지 경로
let practice = null;      // 연습 문항 { item_id, image }
let urlOrder = null;      // URL의 세트 순서
let rec = null;           // 지금 응시 기록기 (Recorder)
let storageWarning = '';  // 저장소 오류 안내
let lastHeartbeat = 0;
const savedClicks = new Set(); // 종료 화면에서 저장 버튼을 누른 파일

// -----------------------------------------------------------------------------
// 작은 도우미
// -----------------------------------------------------------------------------

/** 요소 만들기: el('button', { class: 'primary', onclick }, '글자') */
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

/** 화면 전체 바꾸기 */
function mount(...nodes) {
  closeModal();
  // 연습·세트 문항 화면은 화면 높이에 고정, 나머지 안내 화면은 스크롤 가능
  app.classList.toggle('exam-layout', nodes.some((n) => n.classList && n.classList.contains('exam-bar')));
  const banners = [];
  if (storageWarning) banners.push(storageWarning);
  // 링크의 응시자 번호(?id=)와 이 기기에서 진행 중·종료된 응시자가 다르면 진행자에게 알림
  const linkId = (new URLSearchParams(location.search).get('id') || '').trim().toUpperCase();
  if (rec && linkId && linkId !== rec.examineeId) {
    banners.push(rec.phase === 'done'
      ? `진행자: 링크의 응시자 번호는 ${linkId}이지만, 이 기기에는 ${rec.examineeId}의 종료 화면이 열려 있습니다. ${rec.examineeId}의 파일을 저장한 뒤 '다음 응시자 준비'를 2초 누르세요.`
      : `진행자: 링크의 응시자 번호는 ${linkId}이지만, 이 기기에서 ${rec.examineeId}의 응시가 진행 중이라 이어서 보여 줍니다.`);
  }
  app.replaceChildren(...banners.map((b) => el('div', { class: 'banner', role: 'alert' }, b)), ...nodes);
}

/** 밀리초 → "mm:ss" */
function mmss(ms) {
  const total = Math.ceil(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];

/**
 * 문항 이미지. 이미지를 불러오지 못하면 자리표시 그림 대신 '불러오지 못함' 안내를 크게 보여 줌
 * (실제 시험에서 빠진 이미지를 놓치지 않도록. items/placeholder.svg는 지우지 않고 쓰지만 않음)
 */
function itemImage(src, alt) {
  const img = el('img', { src: src || '', alt, draggable: 'false' });
  const fail = () => {
    const box = el('div', { class: 'img-error', role: 'alert' },
      el('strong', {}, '문항 이미지를 불러오지 못했습니다.'),
      el('span', {}, `파일: ${src || '(경로 없음)'}`),
      el('span', {}, '진행자에게 알려 주세요.'));
    img.replaceWith(box);
  };
  if (!src) setTimeout(fail, 0);
  img.addEventListener('error', fail);
  return img;
}

// -----------------------------------------------------------------------------
// 저장소 (백업)
// -----------------------------------------------------------------------------

/** 지금 기록을 브라우저 저장소에 백업 */
function save() {
  if (!rec) return;
  try {
    localStorage.setItem(STORE_PREFIX + rec.examineeId, JSON.stringify(rec.toBackup()));
    localStorage.setItem(ACTIVE_KEY, rec.examineeId);
    if (storageWarning) { storageWarning = ''; }
  } catch (e) {
    storageWarning = '브라우저 저장소에 백업하지 못했습니다(사생활 보호 모드 등). 새로고침하면 기록이 사라질 수 있으니 진행자에게 알려 주세요.';
  }
}

function loadBackup(id) {
  const text = localStorage.getItem(STORE_PREFIX + id);
  return text ? JSON.parse(text) : null;
}

/** 이 기기에 저장된 응시 기록 목록 */
function listStored() {
  const out = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(STORE_PREFIX)) continue;
    try {
      const b = JSON.parse(localStorage.getItem(key));
      out.push({ id: b.examinee_id, seat: b.seat_id, phase: b.phase, order: b.order });
    } catch { /* 깨진 항목은 건너뜀 */ }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const PHASE_TEXT = {
  ready: '시작 전', practice: '연습 중', before_set: '세트 시작 전', set: '세트 진행 중',
  break: '세트 사이 대기', selfreport: '자기보고 중', done: '완료',
};

// -----------------------------------------------------------------------------
// 모달과 길게 누르기 버튼
// -----------------------------------------------------------------------------

function closeModal() { modalRoot.replaceChildren(); }

/** 확인 창: 버튼 두 개 */
function confirmModal({ title, body, okText, cancelText = '돌아가기', onOk }) {
  const box = el('div', { class: 'modal card', role: 'dialog', 'aria-modal': 'true' },
    el('h2', {}, title),
    ...[].concat(body).map((b) => el('p', {}, b)),
    el('div', { class: 'row' },
      el('button', { onclick: closeModal }, cancelText),
      el('button', { class: 'primary', onclick: () => { closeModal(); onOk(); } }, okText)));
  modalRoot.replaceChildren(el('div', { class: 'modal-backdrop' }, box));
}

/**
 * 2초 동안 누르고 있어야 실행되는 버튼 (진행자용, 실수 방지)
 * - 마우스·터치패드(꾹 눌러 클릭한 채로)·터치: 2초 누르기
 * - 키보드: 버튼에 초점을 두고 Enter 또는 스페이스를 2초 누르기
 * - 짧게 누르면 '2초 동안 누르고 있어 주세요' 안내가 잠깐 나옴
 */
function holdButton(text, onDone, cls = 'primary') {
  const label = el('span', {}, text);
  const btn = el('button', { class: `hold-button ${cls}`, type: 'button' }, el('span', { class: 'hold-fill' }), label);
  let timer = null;
  let startedAt = 0;
  let hintTimer = null;
  const showHint = () => {
    label.textContent = '2초 동안 누르고 있어 주세요';
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { label.textContent = text; }, 1800);
  };
  const reset = () => { clearTimeout(timer); timer = null; btn.classList.remove('holding'); };
  const start = () => {
    if (timer) return;
    clearTimeout(hintTimer);
    label.textContent = text;
    startedAt = Date.now();
    btn.classList.add('holding');
    timer = setTimeout(() => { reset(); onDone(); }, HOLD_MS);
  };
  const release = () => { if (!timer) return; const short = Date.now() - startedAt < HOLD_MS; reset(); if (short) showHint(); };
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); start(); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, release);
  const isKey = (e) => e.key === 'Enter' || e.key === ' ';
  btn.addEventListener('keydown', (e) => { if (!isKey(e)) return; e.preventDefault(); if (!e.repeat) start(); });
  btn.addEventListener('keyup', (e) => { if (!isKey(e)) return; e.preventDefault(); release(); });
  btn.addEventListener('blur', reset);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  return btn;
}

// -----------------------------------------------------------------------------
// 화면: 시작 (진행자 입력)
// -----------------------------------------------------------------------------

function renderStart(message = '') {
  const layout = config.seat_layout || {};
  const seatOptions = [];
  for (const r of String(layout.row_labels || '').split('')) {
    for (let c = 1; c <= (layout.cols || 0); c += 1) seatOptions.push(`${r}-${String(c).padStart(2, '0')}`);
  }
  const idInput = el('input', { type: 'text', id: 'examinee', placeholder: '예: P01', autocomplete: 'off', autocapitalize: 'characters', inputmode: 'text', maxlength: '6' });
  // 링크에 ?id=T01 처럼 응시자 번호가 있으면 미리 채움 (진행자가 확인 후 시작)
  const presetId = new URLSearchParams(location.search).get('id');
  if (presetId) idInput.value = presetId.trim().toUpperCase().slice(0, 6);
  const checkNote = el('p', { class: 'hint' });
  const updateCheckNote = () => {
    const v = idInput.value.trim().toUpperCase();
    checkNote.textContent = isAppCheckId(v) ? 'T로 시작하는 번호는 앱 점검용 기록으로 취급됩니다 (실험 데이터에 넣지 않음).'
      : /^AI\d+$/.test(v) ? 'AI로 시작하는 번호는 AI 풀이 라이브러리용 기록입니다 (카메라 → 휴대폰 AI → 이어폰 방식으로만 풀기, 실험 데이터에 넣지 않음).' : '';
  };
  idInput.addEventListener('input', updateCheckNote);
  updateCheckNote();
  const seatInput = el('input', { type: 'text', id: 'seat', placeholder: '예: A-03', list: 'seat-list', autocomplete: 'off', autocapitalize: 'characters', maxlength: '5' });
  // 링크에 &seat=A-01 처럼 좌석 번호가 있으면 미리 채움 (진행자가 확인 후 시작)
  const presetSeat = new URLSearchParams(location.search).get('seat');
  if (presetSeat) seatInput.value = presetSeat.trim().toUpperCase().slice(0, 5);
  const msg = el('p', { class: 'error', role: 'alert' }, message);

  const start = () => {
    const id = idInput.value.trim().toUpperCase();
    const seat = seatInput.value.trim().toUpperCase();
    // 가명 형식: 영문 1자 + 숫자(P01, R01, T01) 또는 AI + 숫자(AI01: AI 풀이 라이브러리용)
    if (!/^(AI|[A-Z])[0-9]{1,4}$/.test(id)) { msg.textContent = '응시자 번호는 가명 형식(예: P01, R01, T01, AI01)으로 입력해 주세요.'; return; }
    if (!/^[A-Z]-[0-9]{2}$/.test(seat)) { msg.textContent = '좌석 번호는 예: A-03 형식으로 입력해 주세요.'; return; }
    if (loadBackup(id)) { msg.textContent = `${id}의 기록이 이미 이 기기에 있습니다. 아래 '이 기기에 저장된 기록'에서 확인해 주세요.`; return; }
    rec = new Recorder({
      examinee_id: id, seat_id: seat, order: urlOrder, itemsBySet,
      timeLimitMs: config.exam.time_limit_min * 60 * 1000,
    });
    rec.startPractice();
    save();
    render();
  };

  const stored = listStored();
  const storedList = stored.length === 0
    ? el('p', { class: 'muted' }, '없음')
    : el('div', { class: 'stored-list' }, stored.map((s) => el('div', { class: 'row' },
      el('span', {}, `${s.id} · 좌석 ${s.seat} · 순서 ${s.order.join('→')} · ${PHASE_TEXT[s.phase] || s.phase}`),
      el('span', { class: 'row' },
        el('button', { onclick: () => resumeStored(s.id) }, s.phase === 'done' ? '파일 다시 저장' : '이어하기'),
        el('button', { class: 'ghost', onclick: () => deleteStored(s.id) }, '삭제')))));

  mount(el('div', { class: 'screen-center' }, el('div', { class: 'card' },
    el('h1', {}, 'CBT 응시 준비'),
    el('p', { class: 'muted' }, '진행자가 입력합니다. 이름·학번 등 개인정보는 입력하지 않습니다.'),
    urlOrder
      ? el('p', {}, `세트 순서: ${urlOrder.join(' → ')} (제한 시간 세트당 ${config.exam.time_limit_min}분)`)
      : el('div', {},
        el('p', { class: 'error' }, '세트 순서가 정해지지 않았습니다. 아래 버튼으로 순서를 고르면 주소에 ?order=…가 붙어 다시 열립니다.'),
        el('div', { class: 'row' }, orderChoices().map((o) => el('button', {
          type: 'button',
          onclick: () => { const q = new URLSearchParams(location.search); q.set('order', o.join('')); location.search = `?${q}`; },
        }, `세트 순서 ${o.join(' → ')}`)))),
    el('div', { class: 'form-grid' },
      el('label', { for: 'examinee' }, '응시자 번호'), idInput,
      el('label', { for: 'seat' }, '좌석 번호'), seatInput),
    checkNote,
    el('datalist', { id: 'seat-list' }, seatOptions.map((s) => el('option', { value: s }))),
    msg,
    el('div', { class: 'big-actions' },
      el('button', { class: 'primary', onclick: start, disabled: !urlOrder }, '연습 문항 시작')),
    el('section', { class: 'operator' },
      el('h2', {}, '진행자: 이 기기에 저장된 기록'),
      storedList))));
}

/** 고를 수 있는 세트 순서 (세트가 2개면 XY, YX) */
function orderChoices() {
  const sets = config.exam.sets;
  if (sets.length !== 2) return [sets];
  return [[sets[0], sets[1]], [sets[1], sets[0]]];
}

/** 저장된 기록 이어하기 (또는 완료된 기록의 파일 다시 저장) */
function resumeStored(id) {
  const b = loadBackup(id);
  if (!b) return;
  rec = Recorder.restore(b);
  save();
  render();
}

function deleteStored(id) {
  confirmModal({
    title: `${id} 기록 삭제`,
    body: ['이 기기에서 이 응시자의 기록을 지웁니다. 결과 파일 3개를 저장해 회수했는지 먼저 확인해 주세요. 지운 기록은 되돌릴 수 없습니다.'],
    okText: '삭제',
    onOk: () => {
      localStorage.removeItem(STORE_PREFIX + id);
      if (localStorage.getItem(ACTIVE_KEY) === id) localStorage.removeItem(ACTIVE_KEY);
      renderStart();
    },
  });
}

// -----------------------------------------------------------------------------
// 화면: 연습 문항 (기록하지 않음)
// -----------------------------------------------------------------------------

function renderPractice() {
  const optionButtons = optionRow(rec.state.practice.answer, (n) => {
    rec.selectPracticeOption(n);
    save();
    renderPractice();
  });
  mount(
    el('header', { class: 'exam-bar' },
      el('div', { class: 'title' }, '연습 문항', el('span', { class: 'practice-tag' }, '기록되지 않음')),
      el('div', { class: 'timer' }, '시간 제한 없음'),
      el('button', { class: 'primary', onclick: () => { rec.endPractice(); save(); render(); } }, '연습 마치기')),
    el('section', { class: 'question' },
      el('div', { class: 'qnum' }, '연습 1 / 1'),
      el('div', { class: 'img-wrap' }, itemImage(practice && practice.image, '연습 문항 이미지'))),
    optionButtons,
    el('nav', { class: 'nav' },
      el('button', { disabled: true }, '◀ 이전'),
      el('div', { class: 'numbers' }, el('button', { class: `current${rec.state.practice.answer ? ' answered' : ''}` }, '1')),
      el('button', { disabled: true }, '다음 ▶')),
  );
}

/** 보기 버튼 줄 ①~⑤ */
function optionRow(selected, onSelect) {
  const n = (config.exam && config.exam.options) || 5;
  return el('div', { class: 'options', role: 'group', 'aria-label': '보기 선택' },
    Array.from({ length: n }, (_, i) => el('button', {
      type: 'button', 'aria-pressed': selected === i + 1 ? 'true' : 'false', 'aria-label': `${i + 1}번`,
      onclick: () => onSelect(i + 1),
    }, CIRCLED[i])));
}

// -----------------------------------------------------------------------------
// 화면: 세트 시작 전 / 세트 진행 / 세트 사이 대기
// -----------------------------------------------------------------------------

function setOrdinal() {
  return ['첫 번째', '두 번째', '세 번째', '네 번째'][rec.state.set_index] || `${rec.state.set_index + 1}번째`;
}

function renderBeforeSet() {
  const n = rec.currentSet.item_ids.length;
  mount(el('div', { class: 'screen-center' }, el('div', { class: 'card' },
    el('h1', {}, '연습이 끝났습니다'),
    el('p', {}, `${setOrdinal()} 세트(${n}문항)를 시작합니다. 제한 시간은 ${config.exam.time_limit_min}분이며, 시간이 끝나면 자동으로 제출됩니다.`),
    el('p', { class: 'muted' }, '이전/다음 버튼이나 아래 문항 번호로 문항을 오갈 수 있습니다.'),
    el('div', { class: 'big-actions' },
      el('button', { class: 'primary', onclick: () => { rec.startSet(); save(); render(); } }, '시작')))));
}

let timerNode = null; // 남은 시간 글자 (매 0.25초 갱신)

function renderSet() {
  const s = rec.currentSet;
  const idx = s.current_index;
  const itemId = s.item_ids[idx];
  timerNode = el('div', { class: 'timer', 'aria-live': 'off' });
  updateTimer();

  const submit = () => {
    const unanswered = s.item_ids.length - rec.answeredCount();
    confirmModal({
      title: '세트를 제출할까요?',
      body: [`답한 문항 ${rec.answeredCount()}/${s.item_ids.length}${unanswered > 0 ? `, 미응답 ${unanswered}문항` : ''}.`, '제출하면 이 세트로 돌아올 수 없습니다.'],
      okText: '제출',
      onOk: () => { if (rec.phase === 'set') { rec.submitSet('submit'); save(); } render(); },
    });
  };

  mount(
    el('header', { class: 'exam-bar' },
      el('div', { class: 'title' }, `${setOrdinal()} 세트`),
      timerNode,
      el('button', { class: 'primary', onclick: submit }, '제출')),
    el('section', { class: 'question' },
      el('div', { class: 'qnum' }, `문항 ${idx + 1} / ${s.item_ids.length}`),
      el('div', { class: 'img-wrap' }, itemImage(imageOf[itemId], `문항 ${idx + 1} 이미지`))),
    optionRow(s.answers[itemId], (n) => act(() => rec.selectOption(n), 'selection')),
    el('nav', { class: 'nav' },
      el('button', { onclick: () => act(() => rec.prev()), disabled: idx === 0 }, '◀ 이전'),
      el('div', { class: 'numbers', role: 'group', 'aria-label': '문항 번호' },
        s.item_ids.map((id, i) => el('button', {
          class: [i === idx ? 'current' : '', s.answers[id] !== null ? 'answered' : ''].join(' ').trim(),
          'aria-label': `문항 ${i + 1}${s.answers[id] !== null ? ' (답함)' : ''}`,
          'aria-current': i === idx ? 'true' : null,
          onclick: () => act(() => rec.goTo(i)),
        }, String(i + 1)))),
      el('button', { onclick: () => act(() => rec.next()), disabled: idx === s.item_ids.length - 1 }, '다음 ▶')),
  );
}

/** 보기를 고른 뒤에는 이미지를 다시 불러오지 않고 버튼 표시만 바꿈 */
function updateSelection() {
  const s = rec.currentSet;
  const itemId = s.item_ids[s.current_index];
  app.querySelectorAll('.options button').forEach((b, i) => b.setAttribute('aria-pressed', s.answers[itemId] === i + 1 ? 'true' : 'false'));
  app.querySelectorAll('.numbers button').forEach((b, i) => {
    const answered = s.answers[s.item_ids[i]] !== null;
    b.classList.toggle('answered', answered);
    b.setAttribute('aria-label', `문항 ${i + 1}${answered ? ' (답함)' : ''}`);
  });
}

function updateTimer() {
  if (!timerNode || !rec || rec.phase !== 'set') return;
  const ms = rec.remainingMs();
  timerNode.textContent = `남은 시간 ${mmss(ms)}`;
  timerNode.classList.toggle('low', ms < 60 * 1000);
}

/** 동작 실행 → 백업 → 화면 갱신. 동작 중 시간이 끝나 자동 제출되면 다음 화면으로 */
function act(fn, mode = 'full') {
  const before = rec.phase;
  fn();
  save();
  if (rec.phase !== before || mode === 'full') render();
  else updateSelection();
}

function renderBreak() {
  mount(el('div', { class: 'screen-center' }, el('div', { class: 'card' },
    el('h1', {}, '세트를 마쳤습니다'),
    el('p', { style: 'font-size:24px;font-weight:600' }, '진행자에게 알려 주세요.'),
    el('p', { class: 'muted' }, '진행자가 다음 세트를 시작합니다.'),
    el('div', { class: 'big-actions' },
      holdButton('진행자: 계속 (2초 누르기)', () => { rec.startSet(); save(); render(); })))));
}

// -----------------------------------------------------------------------------
// 화면: 자기보고 / 종료
// -----------------------------------------------------------------------------

function renderSelfReport() {
  const ordinals = ['첫 번째', '두 번째', '세 번째', '네 번째'];
  const items = rec.order.map((setId, i) => {
    const v = rec.state.selfreport[setId];
    const pick = (val) => { rec.setSelfReport(setId, val); save(); renderSelfReport(); };
    return el('div', { class: 'sr-item' },
      el('p', {}, `${ordinals[i]}로 푼 세트(세트 ${setId})를 풀 때 검색·AI·다른 사람의 도움을 받았나요?`),
      el('div', { class: 'row', role: 'group' },
        el('button', { 'aria-pressed': v === 'yes' ? 'true' : 'false', onclick: () => pick('yes') }, '예'),
        el('button', { 'aria-pressed': v === 'no' ? 'true' : 'false', onclick: () => pick('no') }, '아니오')));
  });
  mount(el('div', { class: 'screen-center' }, el('div', { class: 'card' },
    el('h1', {}, '마지막 질문'),
    el('p', { class: 'muted' }, '솔직하게 답해 주세요. 답은 연구용 기록으로만 쓰입니다.'),
    items,
    el('div', { class: 'big-actions' },
      el('button', { class: 'primary', disabled: !rec.selfReportComplete(), onclick: () => { rec.finish(); save(); render(); } }, '제출')))));
}

/** 파일 내려받기 (Blob + a[download]) */
function download(file) {
  const blob = new Blob([file.text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  savedClicks.add(file.name);
}

/** 아이패드 공유 메뉴('파일에 저장')로 3개를 한 번에 보내기 (지원할 때만) */
function shareFiles(files) {
  const list = files.map((f) => new File([f.text], f.name, { type: 'text/csv' }));
  navigator.share({ files: list, title: `${rec.examineeId} 응시 기록` }).catch(() => { /* 사용자가 취소 */ });
}

function renderDone() {
  const files = rec.exportFiles();
  const id = rec.examineeId;
  const toStart = () => {
    localStorage.removeItem(ACTIVE_KEY);
    rec = null;
    savedClicks.clear();
    renderStart();
  };
  const canShare = typeof navigator !== 'undefined' && navigator.canShare
    && navigator.canShare({ files: [new File(['x'], 'x.csv', { type: 'text/csv' })] });
  const fileButtons = files.map((f) => el('button', {
    onclick: () => { download(f); renderDone(); },
  }, `저장: ${f.name}`, savedClicks.has(f.name) ? el('span', { class: 'saved-mark' }, '✓ 저장 버튼 누름') : null));

  const saveAll = () => {
    files.forEach((f, i) => setTimeout(() => download(f), i * 600));
    setTimeout(renderDone, files.length * 600);
  };

  mount(el('div', { class: 'screen-center' }, el('div', { class: 'card' },
    el('h1', {}, '응시가 끝났습니다'),
    el('p', {}, '수고하셨습니다. 진행자에게 알려 주세요.'),
    el('section', { class: 'operator' },
      el('h2', {}, `진행자: 결과 파일 저장 (${rec.examineeId}, 좌석 ${rec.state.seat_id})${isAppCheckId(rec.examineeId) ? ' · 앱 점검용 기록' : ''}`),
      el('div', { class: 'file-list' }, fileButtons),
      el('div', { class: 'row' },
        el('button', { onclick: saveAll }, '3개 모두 다시 저장'),
        canShare ? el('button', { onclick: () => shareFiles(files) }, '공유 메뉴로 3개 보내기 (아이패드: 파일에 저장)') : null),
      el('p', { class: 'hint' }, '기록은 이 기기의 브라우저에도 남아 있어 언제든 다시 저장할 수 있습니다. 회수가 끝나면 시작 화면에서 삭제하세요. 연습·점검으로 푼 기록은 아래 \'이 기록 삭제하고 처음으로\'로 바로 지울 수 있습니다.'),
      el('div', { class: 'big-actions' },
        el('button', {
          type: 'button',
          onclick: () => confirmModal({
            title: '다음 응시자 준비',
            body: [`${id}의 결과 파일 3개를 저장했는지 확인해 주세요.`, `${id} 기록은 이 기기에 남아 있어, 시작 화면의 '이 기기에 저장된 기록'에서 다시 저장하거나 삭제할 수 있습니다.`],
            okText: '다음 응시자 준비',
            onOk: toStart,
          }),
        }, '다음 응시자 준비'),
        el('button', {
          type: 'button', class: 'ghost',
          onclick: () => confirmModal({
            title: `${id} 기록 삭제하고 처음으로`,
            body: ['이 기기에서 이 응시자의 기록을 지우고 시작 화면으로 돌아갑니다. 지운 기록은 되돌릴 수 없습니다.', '실제 응시 기록이면 결과 파일 3개를 저장해 회수했는지 먼저 확인해 주세요.'],
            okText: '삭제하고 처음으로',
            onOk: () => { localStorage.removeItem(STORE_PREFIX + id); toStart(); },
          }),
        }, '이 기록 삭제하고 처음으로'))))));
}

// -----------------------------------------------------------------------------
// 단계에 맞는 화면 고르기
// -----------------------------------------------------------------------------

function render() {
  if (!rec) { renderStart(); return; }
  switch (rec.phase) {
    case 'ready': rec.startPractice(); save(); renderPractice(); break;
    case 'practice': renderPractice(); break;
    case 'before_set': renderBeforeSet(); break;
    case 'set': renderSet(); break;
    case 'break': renderBreak(); break;
    case 'selfreport': renderSelfReport(); break;
    case 'done': renderDone(); break;
    default: renderStart();
  }
}

// -----------------------------------------------------------------------------
// 시계, 화면 가림, 닫힘 처리
// -----------------------------------------------------------------------------

function onTick() {
  if (!rec || rec.phase !== 'set') return;
  if (rec.tick()) { save(); render(); return; } // 시간 종료 → 자동 제출
  updateTimer();
  const now = Date.now();
  if (now - lastHeartbeat >= 1000) { lastHeartbeat = now; save(); } // 1초마다 백업
}

document.addEventListener('visibilitychange', () => {
  if (!rec) return;
  const before = rec.phase;
  if (document.visibilityState === 'hidden') rec.pageHidden();
  else rec.pageVisible();
  save();
  if (rec.phase !== before) render();
});

window.addEventListener('pagehide', save);

window.addEventListener('beforeunload', (e) => {
  if (rec && rec.phase === 'set') { save(); e.preventDefault(); e.returnValue = ''; }
});

// 노트북용 키보드: 숫자 1~5 보기 선택, ←/→ 이동
document.addEventListener('keydown', (e) => {
  if (!rec || rec.phase !== 'set' || modalRoot.childElementCount > 0) return;
  if (e.target && e.target.tagName === 'INPUT') return;
  const n = Number(e.key);
  if (Number.isInteger(n) && n >= 1 && n <= ((config.exam && config.exam.options) || 5)) act(() => rec.selectOption(n), 'selection');
  else if (e.key === 'ArrowRight') act(() => rec.next());
  else if (e.key === 'ArrowLeft') act(() => rec.prev());
});

// -----------------------------------------------------------------------------
// 시작
// -----------------------------------------------------------------------------

/**
 * JSON 파일 읽기. 웹 서버로 열었으면 실제 파일을 읽고,
 * 더블클릭으로 열어서(file://) 읽을 수 없으면 HTML 안의 예비 사본(cli/build-html.mjs가 넣음)을 씁니다.
 */
async function loadJSON(path) {
  const inline = globalThis.__PG_INLINE__;
  if (location.protocol === 'file:' && inline && inline[path] !== undefined) return inline[path]; // 더블클릭으로 연 경우
  try {
    const res = await fetch(path, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return await res.json();
  } catch (e) {
    if (inline && inline[path] !== undefined) return inline[path];
    throw e;
  }
}

async function init() {
  try {
    const [cfg, items, prac] = await Promise.all([
      loadJSON('config.json'), loadJSON('items/items.json'), loadJSON('items/practice.json'),
    ]);
    config = cfg;
    practice = practiceItem(prac);
    ({ itemsBySet, imageOf } = indexItems(items));
  } catch (e) {
    mount(el('div', { class: 'screen-center' }, el('div', { class: 'card' },
      el('h1', {}, '설정 파일을 불러오지 못했습니다'),
      el('p', {}, '저장소의 index.html이 최신인지 확인해 주세요(node cli/build-html.mjs). 웹 서버(GitHub Pages)로 열어도 됩니다.'),
      el('p', { class: 'muted' }, String(e.message)))));
    return;
  }
  urlOrder = parseOrder(new URLSearchParams(location.search).get('order'), config.exam.sets);

  // 진행 중이던 응시가 있으면 자동으로 이어서 진행
  const active = localStorage.getItem(ACTIVE_KEY);
  const backup = active ? loadBackup(active) : null;
  if (backup) {
    try {
      rec = Recorder.restore(backup);
      save();
    } catch (e) {
      rec = null;
    }
  }
  render();
  setInterval(onTick, 250);
}

init();
