// =============================================================================
// 응시 기록기 (recorder) - 시간 측정과 기록 로직
// -----------------------------------------------------------------------------
// - 화면(DOM)과 분리된 순수 로직입니다. 브라우저와 Node.js 양쪽에서 동작합니다.
// - 시계(now)를 밖에서 넣어 줄 수 있어서, Node 테스트에서 가짜 시계로 시간을 정확히 검사할 수 있습니다.
// - 모든 시간은 밀리초(ms) 정수로 기록하고, 파일로 내보낼 때만 초 단위 소수점 셋째 자리로 씁니다.
//   (ms 정수 ÷ 1000을 소수점 셋째 자리로 쓰면 값이 바뀌지 않으므로 원래 기록을 잃지 않습니다.)
// - 정답표나 이상 탐지 엔진은 전혀 사용하지 않습니다.
//
// 진행 단계(phase):
//   ready → practice → before_set → set → (break → set) → selfreport → done
// =============================================================================
import { toCSV } from './csv.js';

/** 이벤트 종류 (session_resume: 새로고침·닫힘 후 이어서 진행한 시점) */
export const EVENT_TYPES = Object.freeze([
  'session_start', 'item_shown', 'option_selected', 'item_left', 'session_end',
  'page_hidden', 'page_visible', 'session_resume',
]);

/** 출력 파일 열 순서 (응시 기록은 엔진 입력 형식과 정확히 같음) */
export const RESPONSE_COLUMNS = ['examinee_id', 'set_id', 'seat_id', 'item_id', 'answer', 'time_sec'];
export const EVENT_COLUMNS = ['examinee_id', 'set_id', 'seat_id', 'item_id', 'event_type', 'option', 'timestamp_ms'];
export const SELFREPORT_COLUMNS = ['examinee_id', 'set_id', 'external_help'];

export const BACKUP_VERSION = 1;

/**
 * URL의 세트 순서 값 읽기. 예) 'YX' → ['Y', 'X']
 * 세트 목록과 정확히 같은 글자들로 이루어져야 하며, 아니면 null을 돌려줍니다.
 */
export function parseOrder(param, sets = ['X', 'Y']) {
  const s = String(param === undefined || param === null ? '' : param).trim().toUpperCase();
  const arr = s.split('');
  // 세트 일부만 풀 수도 있음 (예: order=X → 세트 X 하나만). 같은 세트를 두 번 넣거나 없는 세트는 안 됨
  const allowed = sets.map((x) => String(x).toUpperCase());
  if (arr.length === 0 || arr.length > allowed.length) return null;
  if (new Set(arr).size !== arr.length || !arr.every((x) => allowed.includes(x))) return null;
  return arr;
}

/**
 * items/items.json 읽기 → 세트별 문항 번호 목록과 이미지 경로
 * 형식: [{ set_id, item_id, points, image }, ...]  (파일에 적힌 순서대로 출제)
 * @returns { itemsBySet: { X: ['X01', ...] }, imageOf: { X01: 'items/X01.png' } }
 */
export function indexItems(items) {
  if (!Array.isArray(items)) throw new Error('items.json은 배열이어야 합니다.');
  const itemsBySet = {};
  const imageOf = {};
  for (const it of items) {
    const setId = String(it.set_id || '').trim();
    const itemId = String(it.item_id || '').trim();
    if (!setId || !itemId) throw new Error('items.json의 각 항목에는 set_id와 item_id가 필요합니다.');
    (itemsBySet[setId] = itemsBySet[setId] || []).push(itemId);
    imageOf[itemId] = it.image || '';
  }
  return { itemsBySet, imageOf };
}

/**
 * items/practice.json 읽기 → 연습 문항 하나 { item_id, image }
 * 배열([{ set_id: 'P', item_id: 'P01', points: 0, image }])과 객체({ item_id, image }) 형식 모두 받음
 */
export function practiceItem(practice) {
  const p = Array.isArray(practice) ? practice[0] : practice;
  if (!p || !p.image) throw new Error('practice.json에 연습 문항 이미지가 없습니다.');
  return { item_id: String(p.item_id || 'practice'), image: p.image };
}

/** 응시자 번호가 T로 시작하면(T01, T02…) '앱 점검용' 기록 */
export function isAppCheckId(examineeId) {
  return /^T\d+$/i.test(String(examineeId || '').trim());
}

/** 밀리초 → 초 문자열 (소수점 셋째 자리). 예) 41237 → "41.237" */
export function formatTimeSec(ms) {
  return (ms / 1000).toFixed(3);
}

/** 깊은 복사 (백업용) */
function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export class Recorder {
  /**
   * 새 응시 기록 만들기
   * @param examinee_id 응시자 번호(가명, 예: P01)
   * @param seat_id     좌석 번호(예: A-03)
   * @param order       세트 순서 배열(예: ['X', 'Y'])
   * @param itemsBySet  세트별 문항 번호 배열(예: { X: ['X1', ...], Y: [...] })
   * @param timeLimitMs 세트당 제한 시간(밀리초)
   * @param now         현재 시각을 돌려주는 함수(기본: Date.now)
   */
  constructor({ examinee_id, seat_id, order, itemsBySet, timeLimitMs, now = () => Date.now() }) {
    if (!examinee_id || !seat_id) throw new Error('응시자 번호와 좌석 번호가 필요합니다.');
    if (!Array.isArray(order) || order.length === 0) throw new Error('세트 순서가 필요합니다.');
    if (!(timeLimitMs > 0)) throw new Error('제한 시간이 필요합니다.');
    this.now = now;
    this.state = {
      version: BACKUP_VERSION,
      examinee_id: String(examinee_id),
      seat_id: String(seat_id),
      order: [...order],
      time_limit_ms: timeLimitMs,
      phase: 'ready',
      set_index: 0,           // 지금(또는 다음에) 풀 세트의 순서 번호
      practice: { answer: null }, // 연습 문항 선택 (파일에 기록하지 않음)
      sets: {},
      events: [],
      selfreport: {},
      hidden: false,          // 지금 화면이 가려져 있는지
      saved_at: null,         // 마지막 백업 시각
    };
    for (const setId of order) {
      const ids = itemsBySet && itemsBySet[setId];
      if (!Array.isArray(ids) || ids.length === 0) throw new Error(`세트 ${setId}의 문항 목록이 없습니다.`);
      this.state.sets[setId] = {
        item_ids: [...ids],
        started_at: null,
        deadline: null,
        ended_at: null,
        end_reason: null,
        current_index: 0,
        answers: Object.fromEntries(ids.map((id) => [id, null])),
        dwell_ms: Object.fromEntries(ids.map((id) => [id, 0])), // 문항별 머문 시간 합
        open_visit: null,     // 지금 보고 있는 문항 { item_id, since }
      };
      this.state.selfreport[setId] = null;
    }
  }

  // ---------------------------------------------------------------------------
  // 상태 읽기
  // ---------------------------------------------------------------------------
  get phase() { return this.state.phase; }
  get examineeId() { return this.state.examinee_id; }
  get order() { return [...this.state.order]; }
  /** 지금 푸는(또는 다음에 풀) 세트 번호 */
  get currentSetId() { return this.state.order[this.state.set_index]; }
  get currentSet() { return this.state.sets[this.currentSetId]; }
  /** 지금 보고 있는 문항 번호 */
  get currentItemId() {
    const s = this.currentSet;
    return s ? s.item_ids[s.current_index] : null;
  }
  get currentIndex() { return this.currentSet ? this.currentSet.current_index : 0; }

  /** 남은 시간(밀리초). 세트 진행 중이 아니면 null */
  remainingMs() {
    if (this.state.phase !== 'set') return null;
    return Math.max(0, this.currentSet.deadline - this.now());
  }

  /** 현재 세트에서 답을 고른 문항 수 */
  answeredCount(setId = this.currentSetId) {
    const s = this.state.sets[setId];
    return s.item_ids.filter((id) => s.answers[id] !== null).length;
  }

  // ---------------------------------------------------------------------------
  // 내부 도우미
  // ---------------------------------------------------------------------------
  /** 이벤트 한 줄 남기기 */
  _log(eventType, { setId, itemId = '', option = '', t }) {
    this.state.events.push({
      examinee_id: this.state.examinee_id,
      set_id: setId,
      seat_id: this.state.seat_id,
      item_id: itemId,
      event_type: eventType,
      option: option === null || option === undefined ? '' : String(option),
      timestamp_ms: t,
    });
  }

  _requirePhase(...phases) {
    if (!phases.includes(this.state.phase)) {
      throw new Error(`지금 단계(${this.state.phase})에서는 할 수 없는 동작입니다.`);
    }
  }

  /** 문항 화면 열기: 방문 시작 시각을 기억하고 item_shown 기록 */
  _show(index, t) {
    const s = this.currentSet;
    s.current_index = index;
    s.open_visit = { item_id: s.item_ids[index], since: t };
    this._log('item_shown', { setId: this.currentSetId, itemId: s.item_ids[index], t });
  }

  /** 문항 화면 닫기: 머문 시간을 더하고 item_left 기록 */
  _leave(t) {
    const s = this.currentSet;
    if (!s.open_visit) return;
    const v = s.open_visit;
    s.dwell_ms[v.item_id] += Math.max(0, t - v.since);
    s.open_visit = null;
    this._log('item_left', { setId: this.currentSetId, itemId: v.item_id, t });
  }

  /** 제한 시간이 지났으면 자동 제출. 자동 제출했으면 true */
  _expireIfNeeded() {
    if (this.state.phase === 'set' && this.now() >= this.currentSet.deadline) {
      this.submitSet('timeout');
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // 연습 문항 (아무것도 기록하지 않음)
  // ---------------------------------------------------------------------------
  startPractice() {
    this._requirePhase('ready');
    this.state.phase = 'practice';
  }

  selectPracticeOption(option) {
    this._requirePhase('practice');
    this.state.practice.answer = option;
  }

  endPractice() {
    this._requirePhase('practice');
    this.state.phase = 'before_set';
  }

  // ---------------------------------------------------------------------------
  // 세트 진행
  // ---------------------------------------------------------------------------
  /** 세트 시작: session_start 기록 후 첫 문항을 보여 줌 */
  startSet() {
    this._requirePhase('before_set', 'break');
    const t = this.now();
    const s = this.currentSet;
    s.started_at = t;
    s.deadline = t + this.state.time_limit_ms;
    this.state.phase = 'set';
    this.state.hidden = false;
    this._log('session_start', { setId: this.currentSetId, t });
    this._show(0, t);
  }

  /** 다른 문항으로 이동 (이전 문항 방문을 닫고 새 문항 방문을 엶) */
  goTo(index) {
    this._requirePhase('set');
    if (this._expireIfNeeded()) return;
    const s = this.currentSet;
    if (index < 0 || index >= s.item_ids.length || index === s.current_index) return;
    const t = this.now();
    this._leave(t);
    this._show(index, t);
  }

  next() { this.goTo(this.currentIndex + 1); }
  prev() { this.goTo(this.currentIndex - 1); }

  /** 보기 선택 (같은 보기를 다시 눌러도 이벤트는 남김) */
  selectOption(option) {
    this._requirePhase('set');
    if (this._expireIfNeeded()) return;
    const n = Number(option);
    if (!Number.isInteger(n) || n < 1) throw new Error(`잘못된 보기 번호: ${option}`);
    const t = this.now();
    this.currentSet.answers[this.currentItemId] = n;
    this._log('option_selected', { setId: this.currentSetId, itemId: this.currentItemId, option: n, t });
  }

  /** 다른 앱 전환 등으로 화면이 가려짐 (시간은 계속 흐르며 time_sec에 포함됨) */
  pageHidden() {
    if (this.state.phase !== 'set' || this.state.hidden) return;
    this.state.hidden = true;
    this._log('page_hidden', { setId: this.currentSetId, itemId: this.currentItemId, t: this.now() });
  }

  /** 화면이 다시 보임 */
  pageVisible() {
    if (this.state.phase !== 'set' || !this.state.hidden) return;
    this.state.hidden = false;
    if (this._expireIfNeeded()) return;
    this._log('page_visible', { setId: this.currentSetId, itemId: this.currentItemId, t: this.now() });
  }

  /** 주기적으로 부름: 제한 시간이 끝났으면 자동 제출하고 true */
  tick() {
    return this._expireIfNeeded();
  }

  /**
   * 세트 제출
   * @param reason 'submit'(제출 버튼) 또는 'timeout'(시간 종료)
   * 시간 종료일 때는 마감 시각에 문항 방문과 세트를 닫습니다.
   */
  submitSet(reason = 'submit') {
    this._requirePhase('set');
    const s = this.currentSet;
    const t = this.now();
    let endReason = reason;
    if (t >= s.deadline) endReason = 'timeout';
    const end = endReason === 'timeout' ? s.deadline : t;
    this._leave(end);
    this._log('session_end', { setId: this.currentSetId, option: endReason, t: end });
    s.ended_at = end;
    s.end_reason = endReason;
    this.state.hidden = false;
    if (this.state.set_index < this.state.order.length - 1) {
      this.state.set_index += 1;
      this.state.phase = 'break';
    } else {
      this.state.phase = 'selfreport';
    }
  }

  // ---------------------------------------------------------------------------
  // 자기보고
  // ---------------------------------------------------------------------------
  setSelfReport(setId, value) {
    this._requirePhase('selfreport');
    if (!(setId in this.state.selfreport)) throw new Error(`없는 세트: ${setId}`);
    if (value !== 'yes' && value !== 'no') throw new Error('yes 또는 no만 가능합니다.');
    this.state.selfreport[setId] = value;
  }

  selfReportComplete() {
    return this.state.order.every((id) => this.state.selfreport[id] !== null);
  }

  finish() {
    this._requirePhase('selfreport');
    if (!this.selfReportComplete()) throw new Error('모든 세트의 자기보고가 필요합니다.');
    this.state.phase = 'done';
  }

  // ---------------------------------------------------------------------------
  // 출력
  // ---------------------------------------------------------------------------
  /** 응시 기록 행 (시작한 세트만, 문항 순서대로) */
  responsesRows() {
    const rows = [];
    for (const setId of this.state.order) {
      const s = this.state.sets[setId];
      if (s.started_at === null) continue;
      for (const id of s.item_ids) {
        rows.push({
          examinee_id: this.state.examinee_id,
          set_id: setId,
          seat_id: this.state.seat_id,
          item_id: id,
          answer: s.answers[id] === null ? '' : String(s.answers[id]),
          time_sec: formatTimeSec(s.dwell_ms[id]),
        });
      }
    }
    return rows;
  }

  eventsRows() {
    return this.state.events.map((e) => ({ ...e }));
  }

  selfreportRows() {
    return this.state.order.map((setId) => ({
      examinee_id: this.state.examinee_id,
      set_id: setId,
      external_help: this.state.selfreport[setId] || '',
    }));
  }

  /** 저장할 파일 3개 [{ name, text }] (엑셀 호환 BOM 포함) */
  exportFiles() {
    const id = this.state.examinee_id;
    const opt = { bom: true };
    return [
      { name: `${id}_responses.csv`, text: toCSV(this.responsesRows(), RESPONSE_COLUMNS, opt) },
      { name: `${id}_events.csv`, text: toCSV(this.eventsRows(), EVENT_COLUMNS, opt) },
      { name: `${id}_selfreport.csv`, text: toCSV(this.selfreportRows(), SELFREPORT_COLUMNS, opt) },
    ];
  }

  // ---------------------------------------------------------------------------
  // 백업과 복원 (브라우저 저장소에 계속 저장하기 위한 것)
  // ---------------------------------------------------------------------------
  /** 현재 상태를 JSON으로 바꿀 수 있는 객체로 돌려줌. 저장 시각을 함께 기록 */
  toBackup() {
    this.state.saved_at = this.now();
    return clone(this.state);
  }

  /**
   * 백업에서 복원합니다.
   * 세트 진행 중이었다면:
   *  - 열려 있던 문항 방문은 마지막 백업 시각에 닫습니다 (닫혀 있던 시간은 time_sec에 넣지 않음)
   *  - session_resume 이벤트를 남기고, 같은 문항을 다시 보여 줍니다
   *  - 그 사이 제한 시간이 끝났으면 자동 제출합니다 (시계는 세트 시작 기준으로 계속 흐름)
   */
  static restore(backup, { now = () => Date.now() } = {}) {
    if (!backup || backup.version !== BACKUP_VERSION) throw new Error('백업 형식이 맞지 않습니다.');
    const rec = Object.create(Recorder.prototype);
    rec.now = now;
    rec.state = clone(backup);

    if (rec.state.phase === 'set') {
      const s = rec.currentSet;
      const t = rec.now();
      const lastAlive = rec.state.saved_at === null ? t : rec.state.saved_at;
      if (s.open_visit) rec._leave(Math.min(lastAlive, s.deadline));
      rec.state.hidden = false;
      rec._log('session_resume', { setId: rec.currentSetId, itemId: '', t });
      if (t >= s.deadline) {
        rec.submitSet('timeout');
      } else {
        rec._show(s.current_index, t);
      }
    }
    return rec;
  }
}
