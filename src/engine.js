// =============================================================================
// 패턴가드(가칭) 이상 탐지 엔진 - 핵심 파일 (판단 기준 4판: 투트랙)
// -----------------------------------------------------------------------------
// - ES 모듈입니다. 브라우저(<script type="module">)와 Node.js 양쪽에서 그대로 동작합니다.
// - 파일 읽기/쓰기, 경로 처리, 화면(DOM) 조작 기능은 일부러 쓰지 않습니다.
// - 규칙을 두 트랙으로 나누고, 트랙마다 해당한 규칙 점수를 더합니다.
//   '확인 우선순위 점수' = 두 트랙 점수 중 높은 쪽 (설정 track_combine: max, 기본)
//   [전체 사용 트랙] 시험 내내 AI를 쓰는 사람
//     축   A 시간 일정함      : 문항과 무관하게 풀이 시간이 일정함 (B 정답률이 합격선 이상일 때만 인정)
//     가점 C 바닥 시간        : 빨리 푼 문항이 하나도 없음
//     조건 B 정답률           : 점수 없음, A의 인정 조건으로만 씀
//   [선별 사용 트랙] 어려운 문제에만 AI를 쓰는 사람
//     축   ① 정답률 역전      : 쉬움 정답률이 비슷한 기준 세션에 비해 어려움 정답률이 높음
//     축   ② AI 응답 일치     : AI가 틀리는 문항에서 AI와 같은 오답을 고름
//     가점 ③ 난이도-시간 역전 : 어려운 문항을 중간 문항보다 빨리 맞힘
// - 점수는 판정이 아니라 감독관이 다시 확인할 순서를 정하는 데 씁니다.
//   단계는 '확인 필요', '관찰', '정상 범위', '판단 보류' 네 가지뿐입니다.
// =============================================================================

// -----------------------------------------------------------------------------
// 1. 기본 설정값 (config.json에 값이 없을 때 씀)
// -----------------------------------------------------------------------------
export const DEFAULT_CONFIG = Object.freeze({
  k: 2,                          // C(바닥 시간)에 쓰는 '가장 빠른 문항' 개수
  min_items: 6,                  // 시간 기록이 유효한 문항이 이보다 적으면 '판단 보류'
  baseline_source: 'reference_file', // 기준 데이터 출처: reference_file | same_round
  reference_pooling: 'none',     // none(세트마다 따로) | parallel_forms(세트 X·Y가 평행 문항이라 가정하고 모든 세트의 기준 세션을 합쳐 기준값 계산)
  min_reference_per_set: 5,      // 세트당 기준 세션이 이보다 적으면 '기준 데이터 부족' 경고
  min_sample_sessions: 8,        // 판단 대상 세션이 이보다 적으면 '표본 부족' 경고
  rules: {
    difficulty_source: 'points', // 난이도: points(배점 2=쉬움·3=중간·4=어려움) | reference(기준 그룹 정답률 3등분)
    // 트랙: 규칙마다 한 트랙에만 속함. axis = 축 규칙, bonus = 가점 규칙
    tracks: {
      full: { name: '전체 사용', desc: '시험 내내 AI를 쓰는 사람', axis: ['rule_time_spread', 'rule_hard_easy', 'rule_hard_fast'], bonus: ['rule_time_constancy', 'rule_no_long_item', 'rule_floor_time'] },
      selective: { name: '선별 사용', desc: '어려운 문제에만 AI를 쓰는 사람', axis: ['rule_reversal', 'rule_ai_match'], bonus: ['rule_time_reversal'] },
    },
    track_combine: 'max',        // 확인 우선순위 점수: max(두 트랙 중 높은 쪽, 기본) | sum(모든 규칙 점수 합)
    // 5판: AI 특징이 강한 규칙(D·E·F)에 40, 약한 규칙에 15·10. ② AI 응답 일치는 0점(참고로만 표시)
    weights: { rule_reversal: 40, rule_ai_match: 0, rule_time_reversal: 15, rule_time_spread: 40, rule_hard_easy: 40, rule_hard_fast: 40, rule_time_constancy: 15, rule_no_long_item: 15, rule_floor_time: 10 },
    // 고정 기준값: 기준 그룹 분위수 대신 이 값으로 판단 (최종 테스트 P01~P07 데이터에 맞춰 정한 값, CRITERIA.md 참고). 없는 규칙은 분위수
    fixed_thresholds: { rule_time_spread: 0.6, rule_hard_easy: 2.2, rule_hard_fast: 40, rule_time_constancy: 0.5, rule_no_long_item: 2.0, rule_floor_time: 17 },
    min_items_for_spread: 4,     // D 시간 폭: 시간 기록이 유효한 문항이 이보다 적으면 계산 불가
    stage_cuts: { observe: 30, check: 50 },          // 30점 이상 '관찰', 50점 이상 '확인 필요'
    accuracy_gate_min: 0.6,      // A 시간 일정함은 B 정답률이 이 값(합격선) 이상일 때만 인정
    reversal_quantile: 0.95,     // ① 정답률 역전: 쉬움 정답률이 비슷한 기준 세션 안에서 이 분위 이상
    reversal_peer_min: 5,        // ① 비교할 기준 세션이 이보다 적으면 쉬움 정답률 범위를 한 단계씩 넓힘
    threshold_method: 'quantile', // 기준값 방식: quantile(분위수, 기본) | range(최댓값·최솟값) | mad(중앙값 ∓ 배수×MAD)
    quantile_high: 0.8,          // 높을수록 의심하는 규칙의 경계 (80분위)
    quantile_low: 0.2,           // 낮을수록 의심하는 규칙의 경계 (20분위)
    mad_multiplier: 2,           // threshold_method가 mad일 때만 사용
    mad_scale: 1.4826,
    reversal_min_value: 0,       // ① 어려움 정답률 − 쉬움 정답률이 이보다 커야(실제 역전) 해당
    ai_min_wrong_items: 2,       // ② AI 오답 문항이 이보다 적으면 '계산 불가'
    ai_min_matches: 2,           // ② 일치 문항 수가 이 이상이어야 해당
    ai_min_runs_per_set: 3,      // ② 라이브러리 실행 횟수가 세트당 이보다 적으면 경고
  },
});

/**
 * 규칙 정보
 * - direction: high(값이 클수록 의심, 높은 분위 경계) / low(값이 작을수록 의심, 낮은 분위 경계)
 */
export const RULE_INFO = Object.freeze({
  rule_reversal: { name: '정답률 역전', short: '①', direction: 'high', reason: '쉬움 정답률이 비슷한 기준 세션에 비해 어려운 문항 정답률이 높음' },
  rule_ai_match: { name: 'AI 응답 일치', short: '②', direction: 'high', reason: 'AI가 틀리는 문항에서 AI와 같은 오답을 고름' },
  rule_time_reversal: { name: '난이도-시간 역전', short: '③', direction: 'low', reason: '어려운 문항을 중간 문항보다 빨리 맞힘' },
  rule_time_constancy: { name: '시간 일정함', short: 'A', direction: 'low', reason: '문항과 무관하게 풀이 시간이 일정함' },
  rule_floor_time: { name: '바닥 시간', short: 'C', direction: 'high', reason: '빨리 푼 문항이 하나도 없음' },
  // 5판 추가: 시험 내내 AI를 쓰면 '찍기 → 묻기 → 답 듣기' 시간이 문항 난이도와 상관없이 비슷해짐
  rule_time_spread: { name: '시간 폭 좁음', short: 'D', direction: 'low', reason: '대부분의 문항을 비슷한 시간에 풂 (튀는 문항 제외)' },
  rule_hard_easy: { name: '난이도 시간 차 없음', short: 'E', direction: 'low', reason: '어려운 문항과 쉬운 문항에 걸린 시간이 비슷함' },
  rule_hard_fast: { name: '어려운 문항 빠름', short: 'F', direction: 'low', reason: '어려운(4점) 문항을 빨리 끝냄' },
  rule_no_long_item: { name: '오래 고민한 문항 없음', short: 'G', direction: 'low', reason: '다른 문항보다 훨씬 오래 걸린 문항이 없음 (첫 문항 제외)' },
});
export const RULES = ['rule_reversal', 'rule_ai_match', 'rule_time_reversal', 'rule_time_spread', 'rule_hard_easy', 'rule_hard_fast', 'rule_time_constancy', 'rule_no_long_item', 'rule_floor_time'];
export const TRACKS = ['full', 'selective'];

// A·B·C 표시 정보 (A·C는 규칙으로도 쓰고, B는 A의 인정 조건)
export const METRIC_INFO = Object.freeze({
  A: { name: '시간 일정함', digits: 3, unit: '' },
  B: { name: '정답률', digits: 3, unit: '' },
  C: { name: '바닥 시간', digits: 1, unit: '초' },
});

export const METRICS = ['A', 'B', 'C'];
export const STAGES = ['확인 필요', '관찰', '정상 범위', '판단 보류'];

export const FLAG_HIT = '해당';
export const FLAG_NO_HIT = '비해당';
export const FLAG_UNAVAILABLE = '계산 불가';

// 기준값 방식(영문 코드 → 한국어 표시)
const METHOD_TEXT = {
  quantile: '기준 그룹 분위수',
  range: '기준 그룹 최댓값·최솟값',
  mad: '기준 그룹 중앙값 ∓ MAD',
  none: '기준 데이터 없음',
};

// 상단 공지(notices)로 올릴 경고 종류
const NOTICE_TYPES = new Set([
  'reference_self_excluded', 'reference_pooled',
  'reference_insufficient', 'reference_missing_set', 'sample_insufficient',
  'ai_library_missing', 'ai_wrong_items_few', 'ai_runs_few', 'difficulty_missing',
]);

// -----------------------------------------------------------------------------
// 2. 작은 도우미 함수들
// -----------------------------------------------------------------------------

/** 설정값 합치기: 사용자가 준 값이 없으면 기본값을 씁니다. (rules 안의 weights·stage_cuts까지 합침) */
export function resolveConfig(config) {
  const c = config || {};
  const cr = c.rules || {};
  const rules = { ...DEFAULT_CONFIG.rules, ...cr };
  rules.weights = { ...DEFAULT_CONFIG.rules.weights, ...(cr.weights || {}) };
  rules.stage_cuts = { ...DEFAULT_CONFIG.rules.stage_cuts, ...(cr.stage_cuts || {}) };
  rules.tracks = cr.tracks || DEFAULT_CONFIG.rules.tracks;
  rules.fixed_thresholds = cr.fixed_thresholds || DEFAULT_CONFIG.rules.fixed_thresholds;
  return { ...DEFAULT_CONFIG, ...c, rules };
}

/** 규칙 → 트랙 정보 { track, track_name, axis } */
export function trackOf(rule, config) {
  const tracks = resolveConfig(config).rules.tracks;
  for (const [key, tr] of Object.entries(tracks)) {
    if ((tr.axis || []).includes(rule)) return { track: key, track_name: tr.name, axis: true };
    if ((tr.bonus || []).includes(rule)) return { track: key, track_name: tr.name, axis: false };
  }
  return { track: null, track_name: '', axis: false };
}

/**
 * [내보내는 함수] 점수 설정 검사 — 어기면 오류를 던져 엔진 실행을 멈춥니다.
 * - 규칙마다 정확히 한 트랙에 속하고, 트랙마다 축 규칙이 1개 이상이어야 함
 * - 어떤 규칙 점수도 '확인 필요' 기준 미만이어야 함 (규칙 하나로 확인 필요 불가)
 * - 가점 규칙 점수의 합도 '확인 필요' 기준 미만이어야 함 (축 규칙 없이 확인 필요 불가)
 *   max 방식이면 트랙마다, sum 방식이면 모든 가점 규칙을 합쳐 검사
 */
export function validateConfig(config) {
  const cfg = resolveConfig(config);
  const { weights, stage_cuts: cuts, tracks } = cfg.rules;
  const errors = [];
  const seen = new Map();
  for (const [key, tr] of Object.entries(tracks || {})) {
    if (!Array.isArray(tr.axis) || tr.axis.length === 0) errors.push(`트랙 ${tr.name || key}에 축 규칙이 없음`);
    for (const r of [...(tr.axis || []), ...(tr.bonus || [])]) {
      if (!RULES.includes(r)) errors.push(`트랙 ${tr.name || key}에 알 수 없는 규칙 ${r}`);
      else if (seen.has(r)) errors.push(`${RULE_INFO[r].name}이 두 트랙(${seen.get(r)}, ${tr.name || key})에 들어 있음`);
      else seen.set(r, tr.name || key);
    }
  }
  for (const r of RULES) if (!seen.has(r)) errors.push(`${RULE_INFO[r].name}이 어느 트랙에도 없음`);
  for (const [r, v] of Object.entries(cfg.rules.fixed_thresholds || {})) {
    if (!RULES.includes(r)) errors.push(`fixed_thresholds에 알 수 없는 규칙 ${r}`);
    else if (!(typeof v === 'number' && Number.isFinite(v))) errors.push(`${RULE_INFO[r].name} 고정 기준값이 숫자가 아님 (${v})`);
  }
  for (const r of RULES) {
    const w = weights[r];
    if (!(typeof w === 'number' && Number.isFinite(w) && w >= 0)) errors.push(`${RULE_INFO[r].name} 점수가 0 이상의 숫자가 아님 (${w})`);
    else if (w >= cuts.check) errors.push(`${RULE_INFO[r].name} 점수 ${w}가 '확인 필요' 기준 ${cuts.check} 이상 (규칙 하나로 확인 필요가 됨)`);
  }
  const bonusSum = (list) => list.reduce((sum, r) => sum + (weights[r] || 0), 0);
  if (cfg.rules.track_combine === 'sum') {
    const all = Object.values(tracks || {}).flatMap((tr) => tr.bonus || []);
    if (bonusSum(all) >= cuts.check) errors.push(`가점 규칙 점수 합 ${bonusSum(all)}이 '확인 필요' 기준 ${cuts.check} 이상 (축 규칙 없이 확인 필요가 됨)`);
  } else {
    for (const [key, tr] of Object.entries(tracks || {})) {
      const sum = bonusSum(tr.bonus || []);
      if (sum >= cuts.check) errors.push(`${tr.name || key} 트랙 가점 규칙 점수 합 ${sum}이 '확인 필요' 기준 ${cuts.check} 이상 (축 규칙 없이 확인 필요가 됨)`);
    }
  }
  if (!['max', 'sum'].includes(cfg.rules.track_combine)) errors.push(`track_combine은 max 또는 sum (${cfg.rules.track_combine})`);
  if (!(cuts.observe < cuts.check)) errors.push(`'관찰' 기준 ${cuts.observe}가 '확인 필요' 기준 ${cuts.check}보다 작아야 함`);
  const g = cfg.rules.accuracy_gate_min;
  if (!(typeof g === 'number' && g >= 0 && g <= 1)) errors.push(`accuracy_gate_min은 0~1 사이 숫자 (${g})`);
  const q = cfg.rules.reversal_quantile;
  if (!(typeof q === 'number' && q > 0 && q < 1)) errors.push(`reversal_quantile은 0과 1 사이 숫자 (${q})`);
  if (!(Number.isInteger(cfg.rules.reversal_peer_min) && cfg.rules.reversal_peer_min >= 1)) errors.push(`reversal_peer_min은 1 이상의 정수 (${cfg.rules.reversal_peer_min})`);
  if (!['points', 'reference'].includes(cfg.rules.difficulty_source)) errors.push(`difficulty_source는 points 또는 reference (${cfg.rules.difficulty_source})`);
  if (!['quantile', 'range', 'mad'].includes(cfg.rules.threshold_method)) errors.push(`threshold_method는 quantile, range, mad 중 하나 (${cfg.rules.threshold_method})`);
  if (errors.length) throw new Error(`점수 설정 오류로 엔진을 멈춥니다: ${errors.join(' / ')}`);
  return cfg;
}

/** 값 → 앞뒤 공백을 지운 문자열 (null/undefined는 빈 문자열) */
function toText(v) {
  return v === undefined || v === null ? '' : String(v).trim();
}

/** 값 → 숫자. 빈칸이거나 숫자가 아니면 null */
function toNumberOrNull(v) {
  const s = toText(v);
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 세션 번호 만들기: 세션 = 응시자 번호 + 세트 */
export function sessionKey(examineeId, setId) {
  return `${examineeId}|${setId}`;
}

/** 평균 */
function mean(arr) {
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

/** 중앙값 (원본 배열은 바꾸지 않음) */
function median(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** 지표 값을 화면용 문자열로 바꾸기. 예) A → "0.124", C → "38.5초" */
export function formatMetric(metric, value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '계산 불가';
  const info = METRIC_INFO[metric];
  return value.toFixed(info.digits) + info.unit;
}

// -----------------------------------------------------------------------------
// 3. 입력 정리 (CSV에서 읽은 문자열이든 JS 객체든 같은 모양으로 맞춤)
// -----------------------------------------------------------------------------

/** 응시 기록 한 행을 정리합니다. 원래 값(time_raw)도 경고 메시지용으로 남겨 둡니다. */
function normalizeRecord(r) {
  return {
    examinee_id: toText(r.examinee_id),
    set_id: toText(r.set_id),
    seat_id: toText(r.seat_id),
    item_id: toText(r.item_id),
    answer: toNumberOrNull(r.answer),       // 미응답(빈칸) → null
    time_sec: toNumberOrNull(r.time_sec),   // 누락 → null
    time_raw: toText(r.time_sec),
  };
}

/** 정답표를 '세트 → (문항 → 정답)' 형태의 지도로 바꿉니다. */
function buildKeyMap(answerKey) {
  const map = new Map();
  for (const row of answerKey || []) {
    const setId = toText(row.set_id);
    const itemId = toText(row.item_id);
    if (!setId || !itemId) continue;
    if (!map.has(setId)) map.set(setId, new Map());
    map.get(setId).set(itemId, toNumberOrNull(row.correct_answer));
  }
  return map;
}

/** 기록을 세션별로 묶습니다. 처음 나온 순서를 유지합니다. */
function groupBySession(records) {
  const sessions = new Map();
  for (const raw of records || []) {
    const r = normalizeRecord(raw);
    const id = sessionKey(r.examinee_id, r.set_id);
    if (!sessions.has(id)) {
      sessions.set(id, { session_id: id, examinee_id: r.examinee_id, set_id: r.set_id, rows: [] });
    }
    sessions.get(id).rows.push(r);
  }
  return [...sessions.values()];
}

// -----------------------------------------------------------------------------
// 4. 지표 계산 (A, B, C)
// -----------------------------------------------------------------------------

/**
 * 세션 하나의 지표를 계산합니다.
 * - 기록 이상(time_sec 누락·0·음수, 중복 문항, 정답표에 없는 문항)은 경고로 남기고
 *   시간 지표(A, C) 계산에서만 뺍니다. 원본 기록은 지우거나 고치지 않습니다.
 * - B(정답률)의 분모는 정답표에 있는 그 세트의 문항 수입니다. 기록이 없는 문항은 미응답(오답)입니다.
 */
function computeOneSession(s, keyMap, cfg) {
  const warnings = [];
  const notes = [];
  const key = keyMap.get(s.set_id) || new Map();
  const warn = (type, itemId, message) => warnings.push({
    source: 'records', type, session_id: s.session_id, examinee_id: s.examinee_id,
    set_id: s.set_id, item_id: itemId || '', metric: '', message,
  });

  // 좌석 번호: 첫 기록의 좌석을 씁니다. 같은 세션에 좌석이 여러 개면 경고만 남깁니다.
  const seats = [...new Set(s.rows.map((r) => r.seat_id).filter((v) => v !== ''))];
  const seatId = seats[0] || '';
  if (seats.length > 1) warn('seat_mismatch', '', `같은 세션에 좌석 번호가 여러 개 있음 (${seats.join(', ')}), 첫 좌석 ${seatId} 사용`);

  if (key.size === 0) warn('set_not_in_key', '', `정답표에 세트 ${s.set_id}가 없음`);

  // 문항별 기록 개수 세기 (중복 확인용)
  const countByItem = new Map();
  for (const r of s.rows) countByItem.set(r.item_id, (countByItem.get(r.item_id) || 0) + 1);

  const issueItems = new Set(); // 기록 이상이 있는 문항 번호들

  // (1) 같은 세션의 중복 문항
  for (const [itemId, c] of countByItem) {
    if (c > 1) {
      warn('duplicate_item', itemId, `같은 세션에 문항 ${itemId} 기록이 ${c}개 있음 (정답률은 첫 기록만 사용, 시간 지표에서는 제외)`);
      issueItems.add(itemId);
    }
  }
  // (2) 정답표에 없는 문항
  for (const itemId of countByItem.keys()) {
    if (!key.has(itemId)) {
      if (key.size > 0) warn('item_not_in_key', itemId, `정답표에 없는 문항 ${itemId} (시간 지표에서 제외)`);
      issueItems.add(itemId);
    }
  }
  // (3) 시간 기록 이상: 누락 / 0 / 음수
  for (const r of s.rows) {
    if (r.time_sec === null) {
      const detail = r.time_raw === '' ? '시간 기록 없음' : `시간 값이 숫자가 아님 ("${r.time_raw}")`;
      warn('time_missing', r.item_id, `문항 ${r.item_id}: ${detail} (시간 지표에서 제외)`);
      issueItems.add(r.item_id);
    } else if (r.time_sec === 0) {
      warn('time_zero', r.item_id, `문항 ${r.item_id}: 시간이 0초 (시간 지표에서 제외)`);
      issueItems.add(r.item_id);
    } else if (r.time_sec < 0) {
      warn('time_negative', r.item_id, `문항 ${r.item_id}: 시간이 음수 (${r.time_sec}초, 시간 지표에서 제외)`);
      issueItems.add(r.item_id);
    }
  }

  // 시간 지표에 쓸 '유효한 시간' 목록: 이상이 없는 문항의 시간만 모읍니다.
  const validTimes = [];
  for (const r of s.rows) {
    if (!issueItems.has(r.item_id)) validTimes.push(r.time_sec);
  }

  // ---- 문항별 상세 (규칙 계산용): 기록된 문항만, 정답표 순서대로 ----
  //   correct: 맞힘 여부 (미응답은 false), time: 유효한 시간(기록 이상이면 null)
  const items = [];

  // ---- B: 정답률 = 맞힌 문항 수 ÷ 전체 문항 수 (미응답은 오답) ----
  let B = null;
  let nCorrect = 0;
  if (key.size > 0) {
    const firstRow = new Map();
    for (const r of s.rows) if (!firstRow.has(r.item_id)) firstRow.set(r.item_id, r);
    for (const [itemId, correct] of key) {
      const r = firstRow.get(itemId);
      if (!r) {
        warn('item_not_recorded', itemId, `문항 ${itemId} 기록 없음 (미응답으로 처리)`);
        continue;
      }
      const ok = r.answer !== null && r.answer === correct;
      if (ok) nCorrect += 1;
      items.push({ item_id: itemId, answer: r.answer, correct: ok, time: issueItems.has(itemId) ? null : r.time_sec });
    }
    B = nCorrect / key.size;
  } else {
    notes.push('B 계산 불가: 정답표에 이 세트가 없음');
  }

  // ---- A: 시간 일정함 = 표준편차(n으로 나눔) ÷ 평균 (변동계수) ----
  let A = null;
  if (validTimes.length >= 2) {
    const m = mean(validTimes);
    const variance = validTimes.reduce((sum, t) => sum + (t - m) ** 2, 0) / validTimes.length; // n으로 나눔
    A = Math.sqrt(variance) / m;
  } else {
    notes.push(`A 계산 불가: 시간 기록이 유효한 문항 ${validTimes.length}개 (최소 2개 필요)`);
  }

  // ---- C: 바닥 시간 = 가장 빨리 푼 k문항의 평균 시간 ----
  let C = null;
  const k = cfg.k;
  if (k >= 1 && validTimes.length >= k) {
    const fastest = validTimes.slice().sort((a, b) => a - b).slice(0, k);
    C = mean(fastest);
  } else {
    notes.push(`C 계산 불가: 시간 기록이 유효한 문항 ${validTimes.length}개 (k=${k}개 필요)`);
  }

  return {
    session_id: s.session_id,
    examinee_id: s.examinee_id,
    set_id: s.set_id,
    seat_id: seatId,
    A, B, C,
    n_items_total: key.size,          // B의 분모
    n_correct: nCorrect,              // B의 분자
    n_rows: s.rows.length,            // 원본 기록 행 수 (지우지 않음)
    n_time_valid: validTimes.length,  // 시간 지표(A, C)에 사용한 문항 수
    n_record_issues: issueItems.size, // 기록 이상 문항 수
    items,                            // 문항별 상세 (규칙 계산용)
    notes,
    warnings,
  };
}

/**
 * [내보내는 함수] 세션별 A, B, C 값(참고)과 문항별 상세를 계산합니다.
 * @param records   응시 기록 배열 (CSV에서 읽은 객체 또는 JS 객체)
 * @param answerKey 정답표 배열
 * @param config    설정값
 * @returns 세션별 지표 객체 배열 (각 객체에 사용한 문항 수와 경고 포함)
 */
export function computeMetrics(records, answerKey, config) {
  const cfg = resolveConfig(config);
  const keyMap = buildKeyMap(answerKey);
  return groupBySession(records).map((s) => computeOneSession(s, keyMap, cfg));
}

// -----------------------------------------------------------------------------
// 5. 문항 난이도와 AI 오답 문항
// -----------------------------------------------------------------------------

/**
 * [내보내는 함수] 분위수 (선형 보간, 엑셀 PERCENTILE.INC·R 기본값과 같은 방식)
 * 값을 작은 순서로 x[0..n-1] 정렬, 위치 h = (n−1)×p, 아래 칸 j = h의 정수 부분
 * 분위수 = x[j] + (h − j) × (x[j+1] − x[j])
 * 예) [0, 0.1, 0.2, 0.5, 1.0], p=0.8 → h=3.2 → 0.5 + 0.2×(1.0−0.5) = 0.6
 */
export function quantile(values, p) {
  const x = values.slice().sort((a, b) => a - b);
  if (x.length === 0) return null;
  const h = (x.length - 1) * p;
  const j = Math.floor(h);
  return j + 1 < x.length ? x[j] + (h - j) * (x[j + 1] - x[j]) : x[j];
}

/**
 * 난이도 나누기
 * - points: 문항 배점 2점 = 쉬움, 3점 = 중간, 4점 = 어려움 (items.json의 points)
 * - reference: 기준 그룹 문항별 정답률이 높은 순으로 3등분 (같으면 기준 그룹 풀이 시간이 짧은 순)
 */
function itemDifficulty(refMetrics, keyItemIds, cfg, pointsOf) {
  const table = keyItemIds.map((itemId, order) => {
    const rows = refMetrics.map((m) => m.items.find((it) => it.item_id === itemId)).filter(Boolean);
    const times = rows.map((it) => it.time).filter((t) => t !== null);
    return {
      item_id: itemId, order, points: pointsOf[itemId] ?? null,
      ref_correct_rate: rows.length ? rows.filter((it) => it.correct).length / rows.length : null,
      ref_median_time: times.length ? median(times) : null,
    };
  });
  const level = {};
  if (cfg.rules.difficulty_source === 'points') {
    for (const r of table) level[r.item_id] = r.points === 2 ? 'easy' : r.points === 3 ? 'mid' : r.points === 4 ? 'hard' : null;
  } else {
    const sorted = table.slice().sort((a, b) => (b.ref_correct_rate ?? -1) - (a.ref_correct_rate ?? -1)
      || (a.ref_median_time ?? Infinity) - (b.ref_median_time ?? Infinity) || a.order - b.order);
    const n = sorted.length;
    const nEasy = Math.round(n / 3);
    const nHard = Math.round(n / 3);
    sorted.forEach((r, i) => { level[r.item_id] = i < nEasy ? 'easy' : (i >= n - nHard ? 'hard' : 'mid'); });
  }
  const ids = (lv) => table.filter((r) => level[r.item_id] === lv).map((r) => r.item_id);
  return { source: cfg.rules.difficulty_source, easy: ids('easy'), mid: ids('mid'), hard: ids('hard'), table: table.map((r) => ({ ...r, level: level[r.item_id] })) };
}

/**
 * AI 풀이 라이브러리 요약 → 세트별 { runs: 실행 횟수, items: { 문항: { n, mode:[답], correct, ai_wrong } } }
 * - 최빈값(가장 많이 나온 답)이 오답이면 'AI 오답 문항'
 * - 최빈값이 정답과 동점이면 AI 오답 문항으로 보지 않음 (보수적)
 * - 오답끼리 동점이면 그 오답들을 모두 'AI 오답'으로 인정
 */
function summarizeAiLibrary(aiLibrary, keyMap) {
  const out = {};
  if (!Array.isArray(aiLibrary)) return out;
  const acc = new Map();
  const runs = {};
  for (const raw of aiLibrary) {
    const setId = toText(raw.set_id);
    const itemId = toText(raw.item_id);
    const ans = toNumberOrNull(raw.ai_answer);
    const key = keyMap.get(setId);
    if (!key || !key.has(itemId) || ans === null) continue;
    (runs[setId] = runs[setId] || new Set()).add(toText(raw.run_id) || `행${acc.size}`);
    const k = `${setId}|${itemId}`;
    if (!acc.has(k)) acc.set(k, { setId, itemId, n: 0, counts: new Map() });
    const a = acc.get(k);
    a.n += 1;
    a.counts.set(ans, (a.counts.get(ans) || 0) + 1);
  }
  for (const a of acc.values()) {
    const correct = keyMap.get(a.setId).get(a.itemId);
    const max = Math.max(...a.counts.values());
    const mode = [...a.counts.entries()].filter(([, c]) => c === max).map(([ans]) => ans);
    const set = (out[a.setId] = out[a.setId] || { runs: runs[a.setId].size, items: {} });
    set.items[a.itemId] = { n: a.n, mode, correct, ai_wrong: !mode.includes(correct), ai_answers: mode.filter((x) => x !== correct) };
  }
  return out;
}

// -----------------------------------------------------------------------------
// 6. 규칙 값 계산 (세션 하나)
// -----------------------------------------------------------------------------

const avg = (arr) => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null);

/**
 * [내보내는 함수] 규칙 5개의 값. 계산할 수 없으면 value = null과 이유(note)
 * @param m          computeMetrics의 세션 결과
 * @param difficulty 난이도 (easy·mid·hard 문항 목록)
 * @param aiItems    AI 오답 문항 [{ item_id, ai_answers:[답] }] 또는 null(라이브러리 없음)
 */
export function ruleValues(m, difficulty, aiItems, cfg = DEFAULT_CONFIG) {
  const c = resolveConfig(cfg);
  const byId = new Map((m.items || []).map((it) => [it.item_id, it]));
  const pick = (ids) => ids.map((id) => byId.get(id)).filter(Boolean);
  const easy = pick(difficulty.easy);
  const mid = pick(difficulty.mid);
  const hard = pick(difficulty.hard);

  // ① 정답률 역전: 값 = 어려운 문항 정답률. 쉬운 문항 정답률(easy_rate)이 비슷한 기준 세션끼리 비교
  //   gap = 어려움 정답률 − 쉬움 정답률 (실제 역전인지 확인용)
  const r1 = { value: null, easy_rate: null, gap: null, easy: { correct: easy.filter((x) => x.correct).length, total: easy.length }, hard: { correct: hard.filter((x) => x.correct).length, total: hard.length } };
  if (easy.length && hard.length) {
    r1.value = r1.hard.correct / r1.hard.total;
    r1.easy_rate = r1.easy.correct / r1.easy.total;
    r1.gap = r1.value - r1.easy_rate;
  } else r1.note = easy.length ? '어려운 문항 기록 없음' : '쉬운 문항 기록 없음';

  // ② AI 응답 일치 = AI 오답 문항 중 AI와 같은 오답을 고른 문항 수 ÷ AI 오답 문항 수
  const r2 = { value: null, matched: [], total: aiItems ? aiItems.length : 0 };
  if (!aiItems) r2.note = '라이브러리 없음(0점 처리)';
  else if (aiItems.length < c.rules.ai_min_wrong_items) r2.note = `AI 오답 문항 ${aiItems.length}개 (${c.rules.ai_min_wrong_items}개 미만, 0점 처리)`;
  else {
    for (const ai of aiItems) {
      const it = byId.get(ai.item_id);
      if (it && it.answer !== null && !it.correct && ai.ai_answers.includes(it.answer)) r2.matched.push(ai.item_id);
    }
    r2.value = r2.matched.length / aiItems.length;
  }

  // ③ 난이도-시간 역전 = 맞힌 어려운 문항의 평균 시간 ÷ 맞힌 중간 문항의 평균 시간
  const hardT = hard.filter((x) => x.correct && x.time !== null).map((x) => x.time);
  const midT = mid.filter((x) => x.correct && x.time !== null).map((x) => x.time);
  const r3 = { value: null, hard_mean: avg(hardT), mid_mean: avg(midT), hard_n: hardT.length, mid_n: midT.length };
  if (hardT.length && midT.length) r3.value = r3.hard_mean / r3.mid_mean;
  else r3.note = hardT.length ? '맞힌 중간 문항(시간 유효) 없음' : '맞힌 어려운 문항(시간 유효) 없음';

  // A 시간 일정함, C 바닥 시간 (기존 계산 그대로)
  // A는 B 정답률이 합격선(accuracy_gate_min) 이상일 때만 인정
  const rA = { value: m.A, accuracy: m.B, n_correct: m.n_correct, n_total: m.n_items_total, gate: c.rules.accuracy_gate_min, note: m.A === null ? '시간 기록이 유효한 문항 2개 미만' : undefined };
  if (m.A !== null && (m.B === null || m.B === undefined)) { rA.value = null; rA.note = '정답률 계산 불가 (합격선 조건 확인 불가)'; }
  const rC = { value: m.C, note: m.C === null ? `시간 기록이 유효한 문항 ${c.k}개 미만` : undefined };

  // ---- 5판 시간 규칙 (시간 기록이 유효한 문항만, 정답 여부와 무관) ----
  const valid = (m.items || []).filter((x) => x.time !== null);
  const times = valid.map((x) => x.time);
  const medOf = (a) => (a.length ? median(a) : null);
  // D 시간 폭 = (75분위 − 25분위) ÷ 중앙값 : 가운데 50% 문항의 시간 폭. 첫 문항 준비 시간 같은 튀는 값에 흔들리지 않음
  const rD = { value: null, n: times.length };
  if (times.length >= c.rules.min_items_for_spread) { rD.q1 = quantile(times, 0.25); rD.q3 = quantile(times, 0.75); rD.med = median(times); rD.value = (rD.q3 - rD.q1) / rD.med; }
  else rD.note = `시간 기록이 유효한 문항 ${times.length}개 (${c.rules.min_items_for_spread}개 미만)`;
  // E 난이도 시간 차 = 어려운 문항 시간 중앙값 ÷ 쉬운 문항 시간 중앙값 (세트의 첫 문항은 문제 읽기·AI 준비 시간이 섞이므로 제외)
  const firstId = (m.items || [])[0] ? m.items[0].item_id : null;
  const hardT2 = valid.filter((x) => difficulty.hard.includes(x.item_id)).map((x) => x.time);
  const easyT2 = valid.filter((x) => difficulty.easy.includes(x.item_id) && x.item_id !== firstId).map((x) => x.time);
  const hardE = valid.filter((x) => difficulty.hard.includes(x.item_id) && x.item_id !== firstId).map((x) => x.time);
  const rE = { value: null, hard_med: medOf(hardE), easy_med: medOf(easyT2), hard_n: hardE.length, easy_n: easyT2.length };
  if (hardE.length && easyT2.length) rE.value = rE.hard_med / rE.easy_med;
  else rE.note = hardE.length ? '첫 문항을 뺀 쉬운 문항(시간 유효) 없음' : '어려운 문항(시간 유효) 없음';
  // F 어려운 문항 평균 시간 (초)
  const rF = { value: avg(hardT2), n: hardT2.length };
  if (rF.value === null) rF.note = '어려운 문항(시간 유효) 없음';
  // G 가장 오래 걸린 문항 ÷ 중앙값 (세트의 첫 문항은 AI 준비 시간 등이 섞이므로 제외)
  const rest = valid.filter((x) => x.item_id !== firstId);
  const rG = { value: null };
  if (rest.length >= 2) { const mx = rest.reduce((a, b) => (b.time > a.time ? b : a)); rG.max_item = mx.item_id; rG.max_time = mx.time; rG.med = median(rest.map((x) => x.time)); rG.value = mx.time / rG.med; }
  else rG.note = '첫 문항을 뺀 시간 유효 문항 2개 미만';

  return { rule_reversal: r1, rule_ai_match: r2, rule_time_reversal: r3, rule_time_constancy: rA, rule_floor_time: rC,
    rule_time_spread: rD, rule_hard_easy: rE, rule_hard_fast: rF, rule_no_long_item: rG };
}

// -----------------------------------------------------------------------------
// 7. 기준값 (규칙별 경계) — 기준 그룹(R)의 같은 세트 세션으로만 계산
// -----------------------------------------------------------------------------

/** 기준 그룹 값 → 경계. high 규칙은 위쪽, low 규칙은 아래쪽 경계 */
function boundaryOf(values, direction, cfg, pOverride = null) {
  const v = values.filter((x) => x !== null && Number.isFinite(x));
  const method = cfg.rules.threshold_method;
  if (v.length === 0) return { value: null, method: 'none', method_text: METHOD_TEXT.none, n: 0 };
  let value;
  let text;
  if (method === 'range') {
    value = direction === 'high' ? Math.max(...v) : Math.min(...v);
    text = `${METHOD_TEXT.range} (${direction === 'high' ? '최댓값' : '최솟값'})`;
  } else if (method === 'mad') {
    const med = median(v);
    const mad = median(v.map((x) => Math.abs(x - med)));
    const w = cfg.rules.mad_multiplier * cfg.rules.mad_scale * mad;
    value = direction === 'high' ? med + w : med - w;
    text = METHOD_TEXT.mad;
  } else {
    const p = pOverride ?? (direction === 'high' ? cfg.rules.quantile_high : cfg.rules.quantile_low);
    value = quantile(v, p);
    text = `${METHOD_TEXT.quantile} ${Math.round(p * 100)}분위`;
  }
  return { value, method, method_text: text, n: v.length };
}

/**
 * [내보내는 함수] ① 정답률 역전의 기준값: 쉬움 정답률이 비슷한 기준 세션들의 어려움 정답률 분위수
 * - 먼저 쉬움 정답률이 같은 기준 세션만 모음
 * - reversal_peer_min개보다 적으면, 쉬움 정답률 차이가 다음으로 가까운 세션까지 한 단계씩 넓힘
 * @param peers 기준 세션 [{ easy, hard }]
 * @param easyRate 판단 대상 세션의 쉬움 정답률
 */
export function reversalBoundary(peers, easyRate, config) {
  const cfg = resolveConfig(config);
  const valid = (peers || []).filter((p) => p && Number.isFinite(p.easy) && Number.isFinite(p.hard));
  const p = cfg.rules.reversal_quantile;
  if (easyRate === null || easyRate === undefined || valid.length === 0) {
    return { value: null, method: 'none', method_text: METHOD_TEXT.none, n: 0, band: null };
  }
  const EPS = 1e-6; // 쉬움 정답률이 ⅓ 단위일 때 반올림 오차를 넘도록
  const dists = [...new Set(valid.map((x) => Math.round(Math.abs(x.easy - easyRate) * 1e6) / 1e6))].sort((a, b) => a - b);
  let band = dists[dists.length - 1];
  for (const d of dists) {
    if (valid.filter((x) => Math.abs(x.easy - easyRate) <= d + EPS).length >= cfg.rules.reversal_peer_min) { band = d; break; }
  }
  const group = valid.filter((x) => Math.abs(x.easy - easyRate) <= band + EPS);
  const b = boundaryOf(group.map((x) => x.hard), 'high', cfg, p);
  const where = band < EPS ? `쉬움 정답률 ${f2(easyRate)}인 기준 세션` : `쉬움 정답률 ${f2(easyRate)} ± ${f2(band)}인 기준 세션`;
  const how = cfg.rules.threshold_method === 'quantile' ? `${Math.round(p * 100)}분위` : b.method_text;
  return { ...b, band, easy_rate: easyRate, method_text: `${where} ${group.length}개의 ${how}` };
}

/** 같은 세트의 기준 세션으로 난이도·AI 오답 문항·규칙 경계 만들기 (reference_file·same_round 공통) */
function thresholdsForGroup(refMetrics, setId, keyItemIds, pointsOf, aiSet, cfg, extra = {}) {
  const warnings = [];
  const warn = (type, metric, message) => warnings.push({
    source: 'thresholds', type, session_id: extra.session_id || '', examinee_id: '',
    set_id: setId, item_id: '', metric: metric || '', message: `세트 ${setId}: ${message}`,
  });

  const difficulty = itemDifficulty(refMetrics, keyItemIds, cfg, pointsOf);
  if (!difficulty.easy.length || !difficulty.hard.length) {
    warn('difficulty_missing', 'rule_reversal', `${difficulty.easy.length ? '어려운' : '쉬운'} 문항이 없어 정답률 역전·난이도-시간 역전을 계산할 수 없음 (난이도 기준: ${cfg.rules.difficulty_source === 'points' ? '배점 2·3·4점' : '기준 그룹 정답률'})`);
  }

  let aiItems = null;
  if (aiSet === undefined) warn('ai_library_missing', 'rule_ai_match', 'AI 풀이 라이브러리 없음 → AI 응답 일치 0점 처리');
  else {
    aiItems = Object.entries(aiSet.items || {}).filter(([, v]) => v.ai_wrong).map(([item_id, v]) => ({ item_id, ai_answers: v.ai_answers, mode: v.mode, n: v.n }));
    if ((aiSet.runs || 0) < cfg.rules.ai_min_runs_per_set) warn('ai_runs_few', 'rule_ai_match', `AI 풀이 라이브러리 실행 횟수 ${aiSet.runs || 0}회 (세트당 ${cfg.rules.ai_min_runs_per_set}회 미만)`);
    if (aiItems.length < cfg.rules.ai_min_wrong_items) warn('ai_wrong_items_few', 'rule_ai_match', `AI 오답 문항 ${aiItems.length}개 (${cfg.rules.ai_min_wrong_items}개 미만) → AI 응답 일치 0점 처리`);
  }

  // 평행 문항 가정(reference_pooling: parallel_forms): 다른 세트의 기준 세션도 그 세트의 난이도·AI 오답 문항으로 규칙 값을 계산해 합침
  const others = extra.others || [];
  const refValues = refMetrics.map((m) => ruleValues(m, difficulty, aiItems, cfg))
    .concat(others.flatMap((o) => o.refMetrics.map((m) => ruleValues(m, o.difficulty, o.aiItems, cfg))));
  const nRef = refValues.length;
  const rules = {};
  for (const r of RULES) rules[r] = boundaryOf(refValues.map((v) => v[r].value), RULE_INFO[r].direction, cfg);
  // 고정 기준값이 있는 규칙은 기준 그룹 분위수 대신 그 값을 씀 (참고로 기준 그룹 분위수도 남김)
  for (const [r, v] of Object.entries(cfg.rules.fixed_thresholds || {})) {
    if (!rules[r]) continue;
    rules[r] = { value: v, method: 'fixed', method_text: '고정 기준값', n: rules[r].n, reference_value: rules[r].value };
  }
  // ① 정답률 역전은 세션마다 쉬움 정답률이 달라 기준값이 달라짐 → 기준 세션 값 쌍을 저장하고, 쉬움 정답률 단계별 기준값도 미리 계산
  const peers = refValues.filter((v) => v.rule_reversal.value !== null).map((v) => ({ easy: v.rule_reversal.easy_rate, hard: v.rule_reversal.value }));
  const nEasy = difficulty.easy.length;
  rules.rule_reversal = {
    value: null, method: peers.length ? cfg.rules.threshold_method : 'none', n: peers.length, per_session: true,
    method_text: `쉬움 정답률이 비슷한 기준 세션의 ${cfg.rules.threshold_method === 'quantile' ? `${Math.round(cfg.rules.reversal_quantile * 100)}분위` : METHOD_TEXT[cfg.rules.threshold_method]}`,
    peers,
    by_easy: nEasy ? Array.from({ length: nEasy + 1 }, (_, i) => { const e = i / nEasy; const b = reversalBoundary(peers, e, cfg); return { easy_rate: e, value: b.value, n: b.n, band: b.band }; }) : [],
  };

  if (nRef < cfg.min_reference_per_set) {
    warn('reference_insufficient', '', `기준 데이터 부족 (기준 세션 ${nRef}개 < ${cfg.min_reference_per_set}개)`);
  }
  const entry = { set_id: setId, n_reference_sessions: nRef, difficulty, ai_wrong_items: aiItems, ai_runs: aiSet ? aiSet.runs : 0, rules };
  if (others.length) entry.pooled_counts = Object.fromEntries([[setId, refMetrics.length], ...others.map((o) => [o.setId, o.refMetrics.length])].sort());
  if (extra.session_id) entry.excluded_session_id = extra.session_id;
  return { entry, warnings };
}

/** 계산에 쓴 설정값 (thresholds 객체에 함께 기록, evaluate가 그대로 사용) */
function configUsed(cfg) {
  return { k: cfg.k, min_items: cfg.min_items, min_reference_per_set: cfg.min_reference_per_set, rules: cfg.rules };
}

/** 문항 배점표: items.json 행 → { 문항: 배점 } */
function pointsMap(items) {
  const out = {};
  for (const it of items || []) out[toText(it.item_id)] = toNumberOrNull(it.points);
  return out;
}

/**
 * [내보내는 함수] 기준 그룹 기록으로 세트별 기준(난이도·AI 오답 문항·규칙 경계)을 만듭니다.
 * @param options { excludeSessionId, aiLibrary, items(문항 배점) }
 */
export function buildThresholds(referenceRecords, answerKey, config, options = {}) {
  const cfg = validateConfig(config);
  const keyMap = buildKeyMap(answerKey);
  let refMetrics = computeMetrics(referenceRecords, answerKey, cfg);
  if (options.excludeSessionId) refMetrics = refMetrics.filter((m) => m.session_id !== options.excludeSessionId);
  if (options.excludeExamineeId) refMetrics = refMetrics.filter((m) => m.examinee_id !== options.excludeExamineeId); // 본인 기록 제외
  const aiInfo = Array.isArray(options.aiLibrary) && options.aiLibrary.length ? summarizeAiLibrary(options.aiLibrary, keyMap) : null;
  const pointsOf = pointsMap(options.items);
  const pool = cfg.reference_pooling === 'parallel_forms';
  const aiSetOf = (setId) => (aiInfo === null ? undefined : (aiInfo[setId] || { runs: 0, items: {} }));

  const warnings = [];
  for (const m of refMetrics) for (const w of m.warnings) warnings.push({ ...w, source: 'reference' });
  // 합치기: 정답표에 있는 모든 세트에 기준을 만듦 (그 세트를 혼자 푼 기록이 없어도 다른 세트 기록으로 계산)
  const sets = pool ? [...keyMap.keys()].sort() : [...new Set(refMetrics.map((m) => m.set_id))].sort();
  const basics = {}; // 세트별 난이도·AI 오답 문항 (다른 세트의 기준 세션 값을 계산할 때 씀)
  for (const setId of sets) {
    const refS = refMetrics.filter((m) => m.set_id === setId);
    const keyIds = [...(keyMap.get(setId) || new Map()).keys()];
    const difficulty = itemDifficulty(refS, keyIds, cfg, pointsOf);
    const aiSet = aiSetOf(setId);
    const aiItems = aiSet === undefined ? null : Object.entries(aiSet.items || {}).filter(([, v]) => v.ai_wrong).map(([item_id, v]) => ({ item_id, ai_answers: v.ai_answers, mode: v.mode, n: v.n }));
    basics[setId] = { setId, refMetrics: refS, keyIds, difficulty, aiItems };
  }
  const bySet = {};
  for (const setId of sets) {
    const b = basics[setId];
    const extra = options.excludeSessionId ? { session_id: options.excludeSessionId } : {};
    if (pool) extra.others = sets.filter((o) => o !== setId).map((o) => basics[o]);
    const { entry, warnings: w } = thresholdsForGroup(b.refMetrics, setId, b.keyIds, pointsOf, aiSetOf(setId), cfg, extra);
    bySet[setId] = entry;
    warnings.push(...w);
  }
  if (pool && sets.length > 1) {
    warnings.push({ source: 'thresholds', type: 'reference_pooled', session_id: '', examinee_id: '', set_id: '', item_id: '', metric: '',
      message: `평행 문항 가정: 세트 ${sets.join('·')}의 기준 세션을 합쳐 기준값 계산 (${sets.map((x) => `세트 ${x} ${basics[x].refMetrics.length}개`).join(', ')})` });
  }
  return { baseline_source: cfg.baseline_source, computed_at: new Date().toISOString(), config_used: configUsed(cfg), by_set: bySet, warnings };
}

function pickThreshold(thresholds, metrics) {
  if (!thresholds) return null;
  if (thresholds.by_session && metrics.session_id in thresholds.by_session) return thresholds.by_session[metrics.session_id];
  if (thresholds.by_set && thresholds.by_set[metrics.set_id]) return thresholds.by_set[metrics.set_id];
  return null;
}

// -----------------------------------------------------------------------------
// 8. 판정: 규칙별 해당 여부 → 확인 우선순위 점수 → 단계
// -----------------------------------------------------------------------------

/**
 * 규칙 '해당' 조건 (분위수 기본 기준)
 * ① 값 ≥ 80분위 그리고 값 > reversal_min_value(0)   ② 일치 2문항 이상 그리고 값 > 80분위
 * ③·A 값 ≤ 20분위                                    C 값 ≥ 80분위
 * range·mad 방식을 고르면 경계를 넘어야(초과·미만) 해당
 */
function ruleHit(rule, v, b, cfg) {
  if (v.value === null || v.value === undefined || b.value === null) return null;
  const strict = cfg.rules.threshold_method !== 'quantile' && b.method !== 'fixed'; // 고정 기준값은 '이하·이상'
  const above = (x, t) => (strict ? x > t : x >= t);
  const below = (x, t) => (strict ? x < t : x <= t);
  if (rule === 'rule_reversal') return above(v.value, b.value) && v.gap > cfg.rules.reversal_min_value;
  if (rule === 'rule_time_constancy') return below(v.value, b.value) && v.accuracy >= v.gate;
  if (rule === 'rule_ai_match') return v.matched.length >= cfg.rules.ai_min_matches && v.value > b.value;
  if (RULE_INFO[rule].direction === 'low') return below(v.value, b.value);
  return above(v.value, b.value);
}

const f2 = (x) => (x === null || x === undefined ? '-' : Number(x).toFixed(2));

/** 규칙 값 → 사람이 읽는 문장 (값, 기준) */
function ruleText(rule, v, b) {
  if (v.value === null || v.value === undefined) return v.note || '계산 불가';
  const bt = b.value === null ? '기준 없음' : `기준 ${f2(b.value)}`;
  if (rule === 'rule_reversal') return `쉬운 문항 ${v.easy.correct}/${v.easy.total}, 어려운 문항 ${v.hard.correct}/${v.hard.total} 맞힘 (어려움 정답률 ${f2(v.value)}, ${b.value === null ? '기준 없음' : `${b.method_text} ${f2(b.value)}`}${v.gap > 0 ? '' : ', 쉬움보다 높지 않음'})`;
  if (rule === 'rule_ai_match') return `AI 오답 문항 ${v.total}개 중 ${v.matched.length}개에서 AI와 같은 오답 (${v.matched.length}/${v.total} 문항, ${bt})`;
  if (rule === 'rule_time_reversal') return `맞힌 어려운 문항 평균 ${v.hard_mean.toFixed(1)}초 ÷ 맞힌 중간 문항 평균 ${v.mid_mean.toFixed(1)}초 (값 ${f2(v.value)}, ${bt})`;
  if (rule === 'rule_time_constancy') return `시간 변동계수 (값 ${f2(v.value)}, ${bt}) · 정답률 ${v.n_correct}/${v.n_total} = ${f2(v.accuracy)} ${v.accuracy >= v.gate ? '≥' : '<'} 합격선 ${f2(v.gate)}${v.accuracy >= v.gate ? '' : ' → 인정 안 함'}`;
  if (rule === 'rule_time_spread') return `가운데 50% 문항 시간 ${v.q1.toFixed(1)}~${v.q3.toFixed(1)}초 ÷ 중앙값 ${v.med.toFixed(1)}초 (값 ${f2(v.value)}, ${bt})`;
  if (rule === 'rule_hard_easy') return `어려운 문항 중앙값 ${v.hard_med.toFixed(1)}초 ÷ 쉬운 문항 중앙값 ${v.easy_med.toFixed(1)}초, 첫 문항 제외 (값 ${f2(v.value)}배, ${bt})`;
  if (rule === 'rule_hard_fast') return `어려운 문항 ${v.n}개 평균 ${Number(v.value).toFixed(1)}초 (${b.value === null ? '기준 없음' : `기준 ${Number(b.value).toFixed(1)}초`})`;
  if (rule === 'rule_no_long_item') return `가장 오래 걸린 ${v.max_item} ${v.max_time.toFixed(1)}초 ÷ 중앙값 ${v.med.toFixed(1)}초, 첫 문항 제외 (값 ${f2(v.value)}배, ${bt})`;
  return `가장 빠른 문항 평균 (값 ${Number(v.value).toFixed(1)}초, ${b.value === null ? '기준 없음' : `기준 ${Number(b.value).toFixed(1)}초`})`;
}

/** [내보내는 함수] 점수 → 단계 (유효 문항이 min_items 미만이면 판단 보류) */
export function stageOf(score, nTimeValid, config) {
  const cfg = resolveConfig(config);
  if (nTimeValid < cfg.min_items) return '판단 보류';
  if (score >= cfg.rules.stage_cuts.check) return '확인 필요';
  if (score >= cfg.rules.stage_cuts.observe) return '관찰';
  return '정상 범위';
}

/**
 * [내보내는 함수] 해당한 규칙 목록 → 트랙 점수와 확인 우선순위 점수
 * - 트랙 점수 = 그 트랙에서 해당한 규칙 점수의 합
 * - max(기본): 확인 우선순위 점수 = 트랙 점수 중 높은 쪽, other_score = 나머지 트랙 점수 합
 * - sum: 확인 우선순위 점수 = 모든 해당 규칙 점수의 합, other_score = 0
 */
export function scoreFromHits(hitRules, config) {
  const cfg = resolveConfig(config);
  const w = cfg.rules.weights;
  const tracks = {};
  for (const [key, tr] of Object.entries(cfg.rules.tracks)) {
    const list = [...tr.axis, ...(tr.bonus || [])];
    const hitList = list.filter((r) => hitRules.includes(r) && w[r] > 0); // 0점 규칙(참고)은 점수·사유에 넣지 않음
    tracks[key] = {
      name: tr.name, desc: tr.desc || '', rules: list,
      score: hitList.reduce((sum, r) => sum + w[r], 0),
      axis_hits: hitList.filter((r) => tr.axis.includes(r)).length, hits: hitList,
    };
  }
  const order = Object.keys(tracks).sort((x, y) => (tracks[y].score - tracks[x].score) || (tracks[y].axis_hits - tracks[x].axis_hits));
  const top = order[0];
  const total = hitRules.reduce((sum, r) => sum + w[r], 0);
  const combine = cfg.rules.track_combine;
  const score = combine === 'sum' ? total : tracks[top].score;
  return { tracks, order, top, score, other_score: combine === 'sum' ? 0 : total - score, combine };
}

/**
 * [내보내는 함수] 세션 하나를 판정합니다.
 * - 규칙마다 '해당 / 비해당 / 계산 불가', 해당하면 규칙 점수, 계산 불가는 0점
 * - 트랙 점수 = 그 트랙에서 해당한 규칙 점수의 합
 * - 확인 우선순위 점수 = 트랙 점수 중 높은 쪽 (track_combine: sum이면 모든 규칙 점수 합)
 */
export function classifySession(metrics, thresholds, config) {
  const cfg = resolveConfig(config);
  const t = pickThreshold(thresholds, metrics);
  const notes = [...(metrics.notes || [])];
  const rules = {};
  if (!t) notes.push(`세트 ${metrics.set_id}의 기준이 없어 규칙을 계산할 수 없음`);
  const values = t ? ruleValues(metrics, t.difficulty, t.ai_wrong_items, cfg) : null;
  const none = { value: null, method: 'none', method_text: METHOD_TEXT.none, n: 0 };

  for (const r of RULES) {
    const info = RULE_INFO[r];
    const v = values ? values[r] : { value: null, note: '기준 없음' };
    let b = t ? t.rules[r] : none;
    if (t && r === 'rule_reversal') b = reversalBoundary(t.rules[r].peers, v.easy_rate ?? null, cfg); // 쉬움 정답률이 비슷한 기준 세션
    const hit = ruleHit(r, v, b, cfg);
    const status = hit === null ? FLAG_UNAVAILABLE : (hit ? FLAG_HIT : FLAG_NO_HIT);
    const weight = cfg.rules.weights[r];
    const points = hit ? weight : 0;
    rules[r] = {
      name: info.name, short: info.short, ...trackOf(r, cfg), status, points, weight,
      value: v.value ?? null, boundary: b.value, direction: info.direction, method_text: b.method_text, n_reference: b.n,
      detail: v, text: ruleText(r, v, b),
    };
  }

  const hits = RULES.filter((r) => rules[r].status === FLAG_HIT && rules[r].weight > 0); // 0점 규칙(참고)은 해당해도 세지 않음
  const { tracks, order, top, score, other_score: otherScore, combine } = scoreFromHits(hits, cfg);
  const axisHits = hits.filter((r) => rules[r].axis).length;
  // 그 세트의 기준(기준 그룹)이 없으면 규칙을 하나도 계산할 수 없으므로 '정상 범위'가 아니라 '판단 보류'
  const stage = t ? stageOf(score, metrics.n_time_valid, cfg) : '판단 보류';

  // 사유: 점수가 높은 트랙부터
  const reasons = [];
  for (const key of order) {
    for (const r of tracks[key].hits) reasons.push(`[${tracks[key].name}] ${RULE_INFO[r].reason} (${rules[r].text}) +${rules[r].points}`);
  }
  const part = (key) => `${tracks[key].name} 트랙 ${tracks[key].score}점 (${tracks[key].hits.map((r) => `${RULE_INFO[r].name} ${rules[r].points}`).join(' + ')})`;
  const scored = order.filter((key) => tracks[key].score > 0);
  let summary;
  if (!scored.length) summary = `${stage} · 0점`;
  else if (combine === 'sum') summary = `${stage} · ${score}점 · ${scored.map(part).join(' + ')}`;
  else summary = `${stage} · ${score}점 · ${part(scored[0])}${scored.length > 1 ? ` / 참고: ${scored.slice(1).map(part).join(', ')}` : ''}`;
  if (!t) {
    summary = `판단 보류 · 세트 ${metrics.set_id} 기준 데이터 없음 (규칙 계산 불가)`;
    reasons.unshift(`세트 ${metrics.set_id}를 혼자 푼 기준 그룹 기록이 없어 비교할 수 없음`);
  } else if (stage === '판단 보류') {
    summary = `판단 보류 · 시간 기록 유효 ${metrics.n_time_valid}문항 (최소 ${cfg.min_items}문항) · ${score}점`;
    reasons.unshift(`시간 기록이 유효한 문항 ${metrics.n_time_valid}개 (최소 ${cfg.min_items}개 필요)`);
  }
  if (metrics.n_record_issues > 0) reasons.push(`기록 이상 ${metrics.n_record_issues}문항`);
  return {
    session_id: metrics.session_id, rules, tracks, track_combine: combine, top_track: scored.length ? top : null,
    score, other_score: otherScore, axis_hits: axisHits, n_rule_hits: hits.length,
    stage_cuts: cfg.rules.stage_cuts, stage, summary, reasons, notes,
    n_reference_sessions: t ? t.n_reference_sessions : 0,
  };
}

/** [내보내는 함수] 확인 우선순위 정렬: 점수 높은 순 → 다른 트랙 점수 높은 순 → 해당한 축 규칙 수 많은 순 → 좌석·세트 순 */
export function priorityCompare(a, b) {
  return (b.score - a.score) || ((b.other_score || 0) - (a.other_score || 0)) || ((b.axis_hits || 0) - (a.axis_hits || 0))
    || String(a.seat_id + a.set_id).localeCompare(String(b.seat_id + b.set_id)) || String(a.session_id).localeCompare(String(b.session_id));
}

// -----------------------------------------------------------------------------
// 9. 참고: AI 오답 일치 비율 (예전 참고 정보, 판정은 규칙 ②가 함)
// -----------------------------------------------------------------------------

/** [내보내는 함수] 세션별: 틀린 문항 중 AI 최빈 오답과 같은 답을 고른 문항 수 / 틀린 문항 수 (참고용) */
export function aiAnswerMatch(records, answerKey, aiLibrary) {
  const result = {};
  if (!Array.isArray(aiLibrary) || aiLibrary.length === 0) return result;
  const keyMap = buildKeyMap(answerKey);
  const ai = summarizeAiLibrary(aiLibrary, keyMap);
  for (const s of groupBySession(records)) {
    const key = keyMap.get(s.set_id) || new Map();
    if (!ai[s.set_id]) {
      result[s.session_id] = { matched: null, wrong: null, status: '판단 불가', text: `(참고) AI 오답 일치 판단 불가 (세트 ${s.set_id} AI 풀이 없음)` };
      continue;
    }
    const firstRow = new Map();
    for (const r of s.rows) if (!firstRow.has(r.item_id)) firstRow.set(r.item_id, r);
    let wrong = 0;
    let matched = 0;
    for (const [itemId, correct] of key) {
      const r = firstRow.get(itemId);
      if (!r || r.answer === null || r.answer === correct) continue;
      wrong += 1;
      if (((ai[s.set_id].items[itemId] || {}).ai_answers || []).includes(r.answer)) matched += 1;
    }
    result[s.session_id] = wrong < 2
      ? { matched, wrong, status: '판단 불가', text: `(참고) AI 오답 일치 판단 불가 (틀린 문항 ${wrong}개)` }
      : { matched, wrong, status: '계산됨', text: `(참고) AI 오답 일치 ${matched}/${wrong}` };
  }
  return result;
}

// -----------------------------------------------------------------------------
// 10. 전체 실행
// -----------------------------------------------------------------------------

/**
 * [내보내는 함수] 엔진 전체 실행
 * 순서: 점수 설정 검사(어기면 멈춤) → 지표 계산 → 기준(난이도·AI 오답 문항·경계) → 규칙 점수 → 단계·사유
 * @param input { records, referenceRecords, answerKey, aiLibrary(선택), items(문항 배점, points 방식에 필요), config }
 * @returns { sessions(확인 우선순위 순), thresholds, warnings, dashboard }
 */
export function runEngine({ records, referenceRecords = [], answerKey, aiLibrary = null, items = null, config } = {}) {
  const cfg = validateConfig(config);
  if (!Array.isArray(records) || records.length === 0) throw new Error('응시 기록(records)이 비어 있습니다.');
  if (!Array.isArray(answerKey) || answerKey.length === 0) throw new Error('정답표(answerKey)가 비어 있습니다.');
  if (cfg.rules.difficulty_source === 'points' && (!Array.isArray(items) || items.length === 0)) {
    throw new Error('difficulty_source가 points이면 문항 배점(items, items.json)이 필요합니다.');
  }

  const metricsList = computeMetrics(records, answerKey, cfg);
  const keyMap = buildKeyMap(answerKey);
  let thresholds;
  if (cfg.baseline_source === 'reference_file') {
    if (!Array.isArray(referenceRecords) || referenceRecords.length === 0) {
      throw new Error('baseline_source가 reference_file이면 기준 그룹 기록(referenceRecords)이 필요합니다.');
    }
    thresholds = buildThresholds(referenceRecords, answerKey, cfg, { aiLibrary, items });
    // 판단 대상이 기준 그룹 기록에도 있으면(실험 참가자의 혼자 푼 세트를 기준으로 쓰는 경우) 그 사람의 기록을 모두 뺀 기준으로 판단
    const refIds = new Set(referenceRecords.map((r) => toText(r.examinee_id)));
    const selfIds = [...new Set(metricsList.map((m) => m.examinee_id).filter((id) => refIds.has(id)))].sort();
    if (selfIds.length) {
      thresholds.by_session = {};
      for (const id of selfIds) {
        const own = buildThresholds(referenceRecords, answerKey, cfg, { aiLibrary, items, excludeExamineeId: id });
        for (const m of metricsList.filter((x) => x.examinee_id === id)) {
          // 본인을 빼면 기준이 없는 세트는 null → 본인 기록으로 대신 비교하지 않고 '판단 보류'
          thresholds.by_session[m.session_id] = own.by_set[m.set_id] ? { ...own.by_set[m.set_id], excluded_examinee_id: id } : null;
        }
      }
      thresholds.warnings.push({ source: 'thresholds', type: 'reference_self_excluded', session_id: '', examinee_id: '', set_id: '', item_id: '', metric: '',
        message: `본인 기록 제외: 기준 그룹 기록에도 있는 응시자 ${selfIds.length}명(${selfIds.join(', ')})은 본인 기록을 모두 뺀 기준으로 판단` });
    }
  } else if (cfg.baseline_source === 'same_round') {
    // 같은 세트의 다른 응시자들로 기준 계산, 판단 대상 세션 자신은 제외
    const aiInfo = Array.isArray(aiLibrary) && aiLibrary.length ? summarizeAiLibrary(aiLibrary, keyMap) : null;
    const pointsOf = pointsMap(items);
    thresholds = { baseline_source: 'same_round', computed_at: new Date().toISOString(), config_used: configUsed(cfg), by_session: {}, warnings: [] };
    for (const m of metricsList) {
      const others = metricsList.filter((o) => o.set_id === m.set_id && o.session_id !== m.session_id);
      const keyIds = [...(keyMap.get(m.set_id) || new Map()).keys()];
      const { entry, warnings } = thresholdsForGroup(others, m.set_id, keyIds, pointsOf, aiInfo === null ? undefined : (aiInfo[m.set_id] || { runs: 0, items: {} }), cfg, { session_id: m.session_id });
      thresholds.by_session[m.session_id] = entry;
      thresholds.warnings.push(...warnings);
    }
  } else if (cfg.baseline_source === 'past_rounds') {
    throw new Error('baseline_source "past_rounds"는 아직 구현되지 않았습니다 (README의 후속 개발 참고).');
  } else {
    throw new Error(`알 수 없는 baseline_source: ${cfg.baseline_source}`);
  }

  const warnings = [];
  for (const m of metricsList) warnings.push(...m.warnings);
  warnings.push(...thresholds.warnings);
  if (thresholds.by_set) {
    for (const setId of [...new Set(metricsList.map((m) => m.set_id))].filter((s) => !thresholds.by_set[s])) {
      warnings.push({ source: 'thresholds', type: 'reference_missing_set', session_id: '', examinee_id: '', set_id: setId, item_id: '', metric: '', message: `세트 ${setId}: 기준 데이터 없음 (규칙 계산 불가)` });
    }
  }
  if (metricsList.length < cfg.min_sample_sessions) {
    warnings.push({ source: 'records', type: 'sample_insufficient', session_id: '', examinee_id: '', set_id: '', item_id: '', metric: '', message: `표본 부족 (판단 대상 ${metricsList.length}세션 < ${cfg.min_sample_sessions}세션)` });
  }

  const sessions = metricsList.map((m) => {
    const c = classifySession(m, thresholds, cfg);
    const { warnings: _w, notes: _n, ...rest } = m;
    return { ...rest, ...c, n_warnings: m.warnings.length };
  }).sort(priorityCompare);

  const notices = [...new Set(warnings.filter((w) => NOTICE_TYPES.has(w.type)).map((w) => w.message))];
  const stageCounts = {};
  for (const st of STAGES) stageCounts[st] = sessions.filter((s) => s.stage === st).length;
  const seatOf = (s) => ({
    seat_id: s.seat_id, examinee_id: s.examinee_id, set_id: s.set_id, session_id: s.session_id, stage: s.stage,
    score: s.score, other_score: s.other_score, axis_hits: s.axis_hits, top_track: s.top_track,
    track_scores: Object.fromEntries(Object.entries(s.tracks).map(([k, v]) => [k, v.score])), summary: s.summary,
    rules: Object.fromEntries(RULES.map((r) => [r, { status: s.rules[r].status, points: s.rules[r].points }])), reasons: s.reasons,
  });
  const dashboard = {
    generated_at: new Date().toISOString(),
    baseline_source: thresholds.baseline_source,
    n_sessions: sessions.length,
    stage_cuts: cfg.rules.stage_cuts,
    stage_counts: stageCounts,
    notices,
    priority: sessions.map(seatOf),                         // 확인 우선순위 (점수 → 다른 트랙 점수 → 축 규칙 수)
    seats: sessions.map(seatOf).sort((a, b) => (a.seat_id + '|' + a.set_id).localeCompare(b.seat_id + '|' + b.set_id)),
  };
  return { sessions, thresholds, warnings, dashboard };
}
