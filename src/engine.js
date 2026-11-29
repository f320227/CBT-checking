// =============================================================================
// 패턴가드(가칭) 이상 탐지 엔진 - 핵심 파일
// -----------------------------------------------------------------------------
// - ES 모듈입니다. 브라우저(<script type="module">)와 Node.js 양쪽에서 그대로 동작합니다.
// - 파일 읽기/쓰기, 경로 처리, 화면(DOM) 조작 기능은 일부러 쓰지 않습니다.
//   (그런 일은 cli/ 폴더의 스크립트나 CBT 웹 화면 쪽에서 맡습니다.)
// - 판단은 규칙 3개의 점수 합으로 합니다 (가중치 방식, 규칙 하나만으로는 표시 기준을 넘지 못함).
//     규칙 1 정답률 역전      (축)   : 쉬운 문항보다 어려운 문항을 유독 잘 맞힘
//     규칙 2 AI 오답 일치     (축)   : AI가 자주 틀리는 문항에서 AI와 같은 오답을 고름
//     규칙 3 난이도-시간 역전 (가점) : 어려운 문항을 중간 난이도 문항보다 빨리 맞힘
// - A(시간 일정함)·B(정답률)·C(바닥 시간)는 참고 값으로만 계산합니다.
// - 결과 단계는 '확인 필요', '관찰', '정상 범위', '판단 보류' 네 가지뿐이며,
//   점수는 판정이 아니라 감독관이 다시 확인할 순서를 정하는 데 씁니다.
// =============================================================================

// -----------------------------------------------------------------------------
// 1. 기본 설정값
//    config.json에 값이 없을 때 이 값을 씁니다.
// -----------------------------------------------------------------------------
export const DEFAULT_CONFIG = Object.freeze({
  k: 2,                          // C(바닥 시간, 참고 값)에 쓰는 '가장 빠른 문항' 개수
  min_items: 6,                  // 시간 기록이 유효한 문항이 이보다 적으면 '판단 보류'
  baseline_source: 'reference_file', // 기준 데이터 출처: reference_file | same_round
  min_reference_per_set: 5,      // 세트당 기준 세션이 이보다 적으면 '기준 데이터 부족' 경고
  min_sample_sessions: 8,        // 판단 대상 세션이 이보다 적으면 '표본 부족' 경고
  rules: {
    weights: { accuracy_inversion: 2, ai_wrong_match: 2, time_inversion: 1 }, // 규칙별 점수
    display_threshold: 4,        // 점수 합이 이 이상이면 '확인 필요' (규칙 하나의 점수는 이보다 작아야 함)
    difficulty_split: [0.3, 0.4, 0.3], // 쉬움·중간·어려움 문항 비율 (기준 그룹 정답률 순)
    percentile_switch_n: 20,     // 기준 세션이 이 수 이상이면 백분위 경계, 미만이면 '기준 그룹 전원' 경계
    percentile: 0.95,            // 백분위 경계 (상위 5% 바깥이면 해당)
    ai_wrong_rate_min: 0.5,      // AI 풀이에서 이 비율 이상 틀린 문항을 'AI가 자주 틀리는 문항'으로 봄
    min_accuracy_gap: 0.34,      // 규칙 1: 어려운 문항 정답률 − 쉬운 문항 정답률이 최소 이만큼은 돼야 해당
    min_ai_matches: 2,           // 규칙 2: 최소 이 문항 수 이상 같은 오답이어야 해당
    min_time_inversions: 2,      // 규칙 3: 최소 이 문항 수 이상 역전이어야 해당
  },
});

/** 규칙 정보: 이름, 역할(축/가점), 사유 문구 */
export const RULE_INFO = Object.freeze({
  accuracy_inversion: { name: '정답률 역전', role: '축', reason: '쉬운 문항보다 어려운 문항을 유독 잘 맞힘' },
  ai_wrong_match: { name: 'AI 오답 일치', role: '축', reason: 'AI가 자주 틀리는 문항에서 AI와 같은 오답을 고름' },
  time_inversion: { name: '난이도-시간 역전', role: '가점', reason: '어려운 문항을 중간 난이도 문항보다 빨리 맞힘' },
});
export const RULES = ['accuracy_inversion', 'ai_wrong_match', 'time_inversion'];

// 지표별 정보: 이름, 의심 방향, 사유 문구, 표시할 소수 자릿수, 단위
// A·B·C는 참고 값 (판정에 쓰지 않음)
export const METRIC_INFO = Object.freeze({
  A: { name: '시간 일정함', direction: 'below', reason: '문항과 무관하게 풀이 시간이 일정함', digits: 3, unit: '' },
  B: { name: '정답률', direction: 'above', reason: '정답률이 높음', digits: 3, unit: '' },
  C: { name: '바닥 시간', direction: 'above', reason: '빨리 푼 문항이 하나도 없음', digits: 1, unit: '초' },
});

export const METRICS = ['A', 'B', 'C'];
export const STAGES = ['확인 필요', '관찰', '정상 범위', '판단 보류'];

export const FLAG_HIT = '해당';
export const FLAG_NO_HIT = '비해당';
export const FLAG_UNAVAILABLE = '계산 불가';

// 기준값 정하는 방식(영문 코드 → 한국어 표시)
const METHOD_TEXT = {
  all: '기준 그룹 전원 경계',
  percentile: '기준 그룹 백분위 경계',
  none: '기준 데이터 없음',
};

// 상단 공지(notices)로 올릴 경고 종류
const NOTICE_TYPES = new Set([
  'reference_insufficient', 'reference_missing_set', 'sample_insufficient',
  'ai_library_missing', 'ai_error_items_none', 'weights_invalid',
]);

// -----------------------------------------------------------------------------
// 2. 작은 도우미 함수들
// -----------------------------------------------------------------------------

/** 설정값 합치기: 사용자가 준 값이 없으면 기본값을 씁니다. (rules·weights는 한 단계 안쪽까지 합침) */
export function resolveConfig(config) {
  const c = config || {};
  const rules = { ...DEFAULT_CONFIG.rules, ...(c.rules || {}) };
  rules.weights = { ...DEFAULT_CONFIG.rules.weights, ...((c.rules && c.rules.weights) || {}) };
  return { ...DEFAULT_CONFIG, ...c, rules };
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
// 5. 문항 난이도와 AI 풀이 정보 (기준 그룹·AI 풀이 라이브러리로만 정함)
// -----------------------------------------------------------------------------

/** 분위수(가장 가까운 순위 방식). p=0.95 → 작은 쪽부터 95% 위치의 값 */
function quantile(values, p) {
  const s = values.slice().sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1));
  return s[idx];
}

/**
 * 문항 난이도: 기준 그룹(혼자 푼 사람)의 문항별 정답률이 높을수록 쉬움.
 * 정답률이 같으면 기준 그룹 풀이 시간 중앙값이 짧을수록 쉬움, 그래도 같으면 정답표 순서.
 * 쉬움·중간·어려움 개수는 config.rules.difficulty_split 비율로 나눔 (10문항 → 3·4·3).
 */
function itemDifficulty(refMetrics, keyItemIds, cfg) {
  const table = keyItemIds.map((itemId, order) => {
    const rows = refMetrics.map((m) => m.items.find((it) => it.item_id === itemId)).filter(Boolean);
    const times = rows.map((it) => it.time).filter((t) => t !== null);
    return {
      item_id: itemId,
      order,
      n: rows.length,
      correct_rate: rows.length ? rows.filter((it) => it.correct).length / rows.length : null,
      median_time: times.length ? median(times) : null,
    };
  });
  const sorted = table.slice().sort((a, b) =>
    (b.correct_rate ?? -1) - (a.correct_rate ?? -1)
    || (a.median_time ?? Infinity) - (b.median_time ?? Infinity)
    || a.order - b.order);
  const [pe, , ph] = cfg.rules.difficulty_split;
  const n = sorted.length;
  const nEasy = Math.max(1, Math.round(n * pe));
  const nHard = Math.max(1, Math.round(n * ph));
  const level = {};
  sorted.forEach((row, i) => { level[row.item_id] = i < nEasy ? 'easy' : (i >= n - nHard ? 'hard' : 'mid'); });
  return {
    easy: sorted.filter((r) => level[r.item_id] === 'easy').map((r) => r.item_id),
    mid: sorted.filter((r) => level[r.item_id] === 'mid').map((r) => r.item_id),
    hard: sorted.filter((r) => level[r.item_id] === 'hard').map((r) => r.item_id),
    table: table.map((r) => ({ ...r, level: level[r.item_id] })),
  };
}

/**
 * AI 풀이 라이브러리 → 세트별 문항 정보 { 세트: { 문항: { runs, wrong_rate, top_wrong:[답] } } }
 * top_wrong: AI가 가장 많이 고른 오답 (공동 1위면 모두)
 */
function summarizeAiLibrary(aiLibrary, keyMap) {
  const out = {};
  if (!Array.isArray(aiLibrary)) return out;
  const acc = new Map();
  for (const raw of aiLibrary) {
    const setId = toText(raw.set_id);
    const itemId = toText(raw.item_id);
    const ans = toNumberOrNull(raw.ai_answer);
    const key = keyMap.get(setId);
    if (!key || !key.has(itemId) || ans === null) continue;
    const k = `${setId}|${itemId}`;
    if (!acc.has(k)) acc.set(k, { setId, itemId, runs: 0, wrong: new Map() });
    const a = acc.get(k);
    a.runs += 1;
    if (ans !== key.get(itemId)) a.wrong.set(ans, (a.wrong.get(ans) || 0) + 1);
  }
  for (const a of acc.values()) {
    const nWrong = [...a.wrong.values()].reduce((x, y) => x + y, 0);
    const max = nWrong ? Math.max(...a.wrong.values()) : 0;
    (out[a.setId] = out[a.setId] || {})[a.itemId] = {
      runs: a.runs,
      wrong_rate: nWrong / a.runs,
      top_wrong: nWrong ? [...a.wrong.entries()].filter(([, c]) => c === max).map(([ans]) => ans) : [],
    };
  }
  return out;
}

// -----------------------------------------------------------------------------
// 6. 규칙 값 계산 (세션 하나)
// -----------------------------------------------------------------------------

/**
 * 규칙 3개의 값을 계산합니다. 값을 계산할 수 없으면 value = null과 이유(note).
 * @param m          computeMetrics의 세션 결과
 * @param difficulty itemDifficulty 결과
 * @param aiErrorItems [{ item_id, top_wrong:[답], wrong_rate }]  AI가 자주 틀리는 문항
 */
export function ruleValues(m, difficulty, aiErrorItems) {
  const byId = new Map((m.items || []).map((it) => [it.item_id, it]));
  const pick = (ids) => ids.map((id) => byId.get(id)).filter(Boolean);

  // 규칙 1: 정답률 역전 = 어려운 문항 정답률 − 쉬운 문항 정답률
  const easy = pick(difficulty.easy);
  const hard = pick(difficulty.hard);
  const r1 = { value: null, easy: { correct: easy.filter((x) => x.correct).length, total: easy.length }, hard: { correct: hard.filter((x) => x.correct).length, total: hard.length } };
  if (easy.length >= 2 && hard.length >= 2) r1.value = r1.hard.correct / r1.hard.total - r1.easy.correct / r1.easy.total;
  else r1.note = '쉬운·어려운 문항 기록이 각각 2개 이상 필요';

  // 규칙 2: AI 오답 일치 = AI가 자주 틀리는 문항 중 AI와 같은 오답을 고른 문항 수
  const r2 = { value: null, candidates: aiErrorItems ? aiErrorItems.length : 0, matched: [] };
  if (!aiErrorItems) r2.note = 'AI 풀이 라이브러리 없음';
  else if (aiErrorItems.length === 0) r2.note = 'AI가 자주 틀리는 문항 없음';
  else {
    for (const ai of aiErrorItems) {
      const it = byId.get(ai.item_id);
      if (it && it.answer !== null && !it.correct && ai.top_wrong.includes(it.answer)) r2.matched.push(ai.item_id);
    }
    r2.value = r2.matched.length;
  }

  // 규칙 3: 난이도-시간 역전 = 맞힌 어려운 문항 중 '내 중간 난이도 문항 시간 중앙값'보다 빨리 푼 문항 수
  const midTimes = pick(difficulty.mid).map((x) => x.time).filter((t) => t !== null);
  const hardCorrect = hard.filter((x) => x.correct && x.time !== null);
  const r3 = { value: null, hard_correct: hardCorrect.length, mid_median: midTimes.length ? median(midTimes) : null, faster: [] };
  if (midTimes.length >= 2) {
    r3.faster = hardCorrect.filter((x) => x.time < r3.mid_median).map((x) => x.item_id);
    r3.value = r3.faster.length;
  } else r3.note = '시간 기록이 유효한 중간 난이도 문항이 2개 이상 필요';

  return { accuracy_inversion: r1, ai_wrong_match: r2, time_inversion: r3 };
}

// -----------------------------------------------------------------------------
// 7. 기준값 (규칙별 경계) 계산
// -----------------------------------------------------------------------------

/**
 * 기준 그룹 값으로 규칙 경계 정하기 (값이 클수록 의심 방향)
 * - 기준 세션 < percentile_switch_n(20): 기준 그룹 전원 경계 (최댓값보다 커야 해당)
 * - 기준 세션 ≥ 20: 백분위 경계 (95% 위치 값보다 커야 해당)
 */
function boundaryOf(values, cfg) {
  const v = values.filter((x) => x !== null && Number.isFinite(x));
  if (v.length === 0) return { value: null, method: 'none', method_text: METHOD_TEXT.none, n: 0 };
  if (v.length < cfg.rules.percentile_switch_n) return { value: Math.max(...v), method: 'all', method_text: METHOD_TEXT.all, n: v.length };
  return { value: quantile(v, cfg.rules.percentile), method: 'percentile', method_text: `${METHOD_TEXT.percentile}(${Math.round(cfg.rules.percentile * 100)}%)`, n: v.length };
}

/**
 * 같은 세트의 기준 세션들로 난이도·AI 문항·규칙 경계를 만듭니다.
 * (reference_file 모드와 same_round 모드가 함께 쓰는 공통 함수)
 */
function thresholdsForGroup(refMetrics, setId, keyItemIds, aiSet, cfg, extra = {}) {
  const warnings = [];
  const warn = (type, metric, message) => warnings.push({
    source: 'thresholds', type, session_id: extra.session_id || '', examinee_id: '',
    set_id: setId, item_id: '', metric: metric || '', message: `세트 ${setId}: ${message}`,
  });

  const difficulty = itemDifficulty(refMetrics, keyItemIds, cfg);
  const aiItems = aiSet === undefined ? null : Object.entries(aiSet || {}).map(([item_id, v]) => ({ item_id, ...v }));
  const aiErrorItems = aiItems === null ? null : aiItems.filter((x) => x.wrong_rate >= cfg.rules.ai_wrong_rate_min && x.top_wrong.length > 0);
  if (aiItems === null) warn('ai_library_missing', 'ai_wrong_match', 'AI 풀이 라이브러리가 없어 규칙 2(AI 오답 일치)를 계산할 수 없음');
  else if (aiErrorItems.length === 0) warn('ai_error_items_none', 'ai_wrong_match', `AI가 자주 틀리는 문항(오답률 ${Math.round(cfg.rules.ai_wrong_rate_min * 100)}% 이상)이 없어 규칙 2를 계산할 수 없음`);

  const refValues = refMetrics.map((m) => ruleValues(m, difficulty, aiErrorItems));
  const rules = {};
  for (const r of RULES) rules[r] = boundaryOf(refValues.map((v) => v[r].value), cfg);

  if (refMetrics.length < cfg.min_reference_per_set) {
    warn('reference_insufficient', '', `기준 데이터 부족 (기준 세션 ${refMetrics.length}개 < ${cfg.min_reference_per_set}개)`);
  }
  const entry = {
    set_id: setId,
    n_reference_sessions: refMetrics.length,
    difficulty,
    ai_error_items: aiErrorItems,
    rules,
  };
  if (extra.session_id) entry.excluded_session_id = extra.session_id;
  return { entry, warnings };
}

/** 계산에 쓴 설정값 (thresholds 객체에 함께 기록) */
function configUsed(cfg) {
  return { k: cfg.k, min_items: cfg.min_items, min_reference_per_set: cfg.min_reference_per_set, rules: cfg.rules };
}

/** 가중치 확인: 어느 규칙도 혼자서는 표시 기준을 넘지 못해야 함 */
function checkWeights(cfg) {
  const bad = RULES.filter((r) => cfg.rules.weights[r] >= cfg.rules.display_threshold);
  return bad.length ? [{
    source: 'thresholds', type: 'weights_invalid', session_id: '', examinee_id: '', set_id: '', item_id: '', metric: '',
    message: `가중치 설정 확인 필요: ${bad.map((r) => RULE_INFO[r].name).join(', ')}의 점수가 표시 기준(${cfg.rules.display_threshold}) 이상이라 혼자서도 표시 기준을 넘음`,
  }] : [];
}

/**
 * [내보내는 함수] 기준 데이터로 세트별 기준(난이도·AI 문항·규칙 경계)을 만듭니다.
 * @param referenceRecords 기준 데이터 (reference_file: 기준 그룹 기록 / same_round: 이번 회차 기록)
 * @param answerKey 정답표
 * @param config 설정값
 * @param options { excludeSessionId, aiLibrary }
 */
export function buildThresholds(referenceRecords, answerKey, config, options = {}) {
  const cfg = resolveConfig(config);
  const keyMap = buildKeyMap(answerKey);
  let refMetrics = computeMetrics(referenceRecords, answerKey, cfg);
  if (options.excludeSessionId) refMetrics = refMetrics.filter((m) => m.session_id !== options.excludeSessionId);
  const aiInfo = Array.isArray(options.aiLibrary) && options.aiLibrary.length ? summarizeAiLibrary(options.aiLibrary, keyMap) : null;

  const warnings = [];
  for (const m of refMetrics) for (const w of m.warnings) warnings.push({ ...w, source: 'reference' });

  const bySet = {};
  for (const setId of [...new Set(refMetrics.map((m) => m.set_id))].sort()) {
    const keyIds = [...(keyMap.get(setId) || new Map()).keys()];
    const { entry, warnings: w } = thresholdsForGroup(refMetrics.filter((m) => m.set_id === setId), setId, keyIds,
      aiInfo === null ? undefined : (aiInfo[setId] || {}), cfg,
      options.excludeSessionId ? { session_id: options.excludeSessionId } : {});
    bySet[setId] = entry;
    warnings.push(...w);
  }
  warnings.push(...checkWeights(cfg));
  return { baseline_source: cfg.baseline_source, computed_at: new Date().toISOString(), config_used: configUsed(cfg), by_set: bySet, warnings };
}

/** 세션 하나에 적용할 기준 찾기: same_round는 세션별, reference_file은 세트별 */
function pickThreshold(thresholds, metrics) {
  if (!thresholds) return null;
  if (thresholds.by_session && thresholds.by_session[metrics.session_id]) return thresholds.by_session[metrics.session_id];
  if (thresholds.by_set && thresholds.by_set[metrics.set_id]) return thresholds.by_set[metrics.set_id];
  return null;
}

// -----------------------------------------------------------------------------
// 8. 판정 (점수 합)과 사유
// -----------------------------------------------------------------------------

const pct = (x) => `${Math.round(x * 100)}%`;
const signed = (x) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}`;

/** 규칙마다 '해당' 조건 (경계보다 크고, 최소값 이상) */
function ruleHit(rule, value, boundary, cfg) {
  if (value === null || boundary === null) return null;
  if (rule === 'accuracy_inversion') return value > boundary && value >= cfg.rules.min_accuracy_gap;
  if (rule === 'ai_wrong_match') return value > boundary && value >= cfg.rules.min_ai_matches;
  return value > boundary && value >= cfg.rules.min_time_inversions;
}

/** 규칙 값 → 사람이 읽는 문장 */
function ruleText(rule, v, b) {
  if (rule === 'accuracy_inversion') {
    return `쉬운 문항 ${v.easy.correct}/${v.easy.total} 맞힘, 어려운 문항 ${v.hard.correct}/${v.hard.total} 맞힘 (차이 ${signed(v.value)}, 기준 그룹 경계 ${signed(b.value)})`;
  }
  if (rule === 'ai_wrong_match') {
    return `AI가 자주 틀리는 문항 ${v.candidates}개 중 ${v.value}개에서 AI와 같은 오답 (${v.matched.join(', ') || '-'}, 기준 그룹 경계 ${b.value}개)`;
  }
  return `맞힌 어려운 문항 ${v.hard_correct}개 중 ${v.value}개를 중간 난이도 문항(중앙 ${v.mid_median.toFixed(1)}초)보다 빨리 풂 (${v.faster.join(', ') || '-'}, 기준 그룹 경계 ${b.value}개)`;
}

/**
 * [내보내는 함수] 세션 하나를 판정합니다.
 * - 규칙마다 '해당 / 비해당 / 계산 불가', 해당하면 가중치만큼 점수
 * - 점수 합 ≥ 표시 기준 → '확인 필요', 0보다 크면 → '관찰', 0 → '정상 범위'
 * - 시간 기록이 유효한 문항이 min_items보다 적으면 → '판단 보류'
 * - 규칙에 걸려도 바로 알리지 않고, 점수 높은 순으로 감독관 화면에 보여 줌
 */
export function classifySession(metrics, thresholds, config) {
  const cfg = resolveConfig(config);
  const t = pickThreshold(thresholds, metrics);
  const notes = [...(metrics.notes || [])];
  const rules = {};
  const reasons = [];
  let score = 0;

  if (!t) notes.push(`세트 ${metrics.set_id}의 기준이 없어 규칙을 계산할 수 없음`);
  const values = t ? ruleValues(metrics, t.difficulty, t.ai_error_items) : null;

  for (const r of RULES) {
    const info = RULE_INFO[r];
    const weight = cfg.rules.weights[r];
    const v = values ? values[r] : { value: null, note: '기준 없음' };
    const b = t ? t.rules[r] : { value: null, method: 'none', method_text: METHOD_TEXT.none, n: 0 };
    const hit = ruleHit(r, v.value, b.value, cfg);
    const status = hit === null ? FLAG_UNAVAILABLE : (hit ? FLAG_HIT : FLAG_NO_HIT);
    const points = hit ? weight : 0;
    score += points;
    const text = v.value !== null && b.value !== null ? ruleText(r, v, b) : `계산 불가: ${v.note || '기준 데이터 없음'}`;
    rules[r] = { name: info.name, role: info.role, status, points, weight, value: v.value, boundary: b.value, method_text: b.method_text, n_reference: b.n, detail: v, text };
    if (hit) reasons.push(`${info.reason} [+${points}점] — ${text}`);
    if (hit === null) notes.push(`${info.name} 계산 불가: ${v.note || '기준 데이터 없음'}`);
  }

  const hits = RULES.filter((r) => rules[r].status === FLAG_HIT);
  const breakdown = hits.map((r) => `${RULE_INFO[r].name} ${rules[r].points}`).join(' + ');
  let stage;
  if (metrics.n_time_valid < cfg.min_items) stage = '판단 보류';
  else if (score >= cfg.rules.display_threshold) stage = '확인 필요';
  else if (score > 0) stage = '관찰';
  else stage = '정상 범위';

  let summary = `${stage} · 점수 ${score}${breakdown ? ` (${breakdown})` : ''}`;
  if (stage === '판단 보류') {
    summary = `판단 보류 · 시간 기록 유효 ${metrics.n_time_valid}문항 (최소 ${cfg.min_items}문항) · 점수 ${score}`;
    reasons.unshift(`시간 기록이 유효한 문항 ${metrics.n_time_valid}개 (최소 ${cfg.min_items}개 필요)`);
  }
  if (metrics.n_record_issues > 0) reasons.push(`기록 이상 ${metrics.n_record_issues}문항`);

  return {
    session_id: metrics.session_id,
    rules,
    score,
    display_threshold: cfg.rules.display_threshold,
    n_rule_hits: hits.length,
    stage,
    summary,
    reasons,
    notes,
    n_reference_sessions: t ? t.n_reference_sessions : 0,
  };
}

// -----------------------------------------------------------------------------
// 9. 참고: AI 오답 일치 비율 (예전 참고 정보, 판정은 규칙 2가 함)
// -----------------------------------------------------------------------------

/**
 * [내보내는 함수] 세션별 AI 오답 일치 비율 (참고용)
 * 응시자가 틀린 문항 중 AI가 가장 많이 고른 오답과 같은 답을 고른 문항 수 / 틀린 문항 수
 */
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
      if (((ai[s.set_id][itemId] || {}).top_wrong || []).includes(r.answer)) matched += 1;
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
 * [내보내는 함수] 엔진 전체를 실행합니다.
 * 순서: 지표(참고) 계산 → 기준(난이도·AI 문항·규칙 경계) → 규칙 점수 → 단계·사유
 * @param {object} input
 *   records          판단 대상 응시 기록 (필수)
 *   referenceRecords 기준 그룹 기록 (reference_file 모드에서 필수)
 *   answerKey        정답표 (필수)
 *   aiLibrary        AI 풀이 라이브러리 (규칙 2에 필요, 없으면 규칙 2는 계산 불가)
 *   config           설정값
 * @returns { sessions(점수 높은 순), thresholds, warnings, dashboard }
 */
export function runEngine({ records, referenceRecords = [], answerKey, aiLibrary = null, config } = {}) {
  const cfg = resolveConfig(config);
  if (!Array.isArray(records) || records.length === 0) throw new Error('응시 기록(records)이 비어 있습니다.');
  if (!Array.isArray(answerKey) || answerKey.length === 0) throw new Error('정답표(answerKey)가 비어 있습니다.');

  const metricsList = computeMetrics(records, answerKey, cfg);
  const keyMap = buildKeyMap(answerKey);

  let thresholds;
  if (cfg.baseline_source === 'reference_file') {
    if (!Array.isArray(referenceRecords) || referenceRecords.length === 0) {
      throw new Error('baseline_source가 reference_file이면 기준 그룹 기록(referenceRecords)이 필요합니다.');
    }
    thresholds = buildThresholds(referenceRecords, answerKey, cfg, { aiLibrary });
  } else if (cfg.baseline_source === 'same_round') {
    // 같은 세트의 다른 응시자들로 기준 계산, 판단 대상 세션 자신은 제외
    const aiInfo = Array.isArray(aiLibrary) && aiLibrary.length ? summarizeAiLibrary(aiLibrary, keyMap) : null;
    thresholds = { baseline_source: 'same_round', computed_at: new Date().toISOString(), config_used: configUsed(cfg), by_session: {}, warnings: [] };
    for (const m of metricsList) {
      const others = metricsList.filter((o) => o.set_id === m.set_id && o.session_id !== m.session_id);
      const keyIds = [...(keyMap.get(m.set_id) || new Map()).keys()];
      const { entry, warnings } = thresholdsForGroup(others, m.set_id, keyIds, aiInfo === null ? undefined : (aiInfo[m.set_id] || {}), cfg, { session_id: m.session_id });
      thresholds.by_session[m.session_id] = entry;
      thresholds.warnings.push(...warnings);
    }
    thresholds.warnings.push(...checkWeights(cfg));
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
  });
  // 점수 높은 순 (같으면 좌석·세트 순)
  sessions.sort((a, b) => b.score - a.score || (a.seat_id + a.set_id).localeCompare(b.seat_id + b.set_id) || a.session_id.localeCompare(b.session_id));

  const notices = [...new Set(warnings.filter((w) => NOTICE_TYPES.has(w.type)).map((w) => w.message))];
  const stageCounts = {};
  for (const st of STAGES) stageCounts[st] = sessions.filter((s) => s.stage === st).length;
  const seatOf = (s) => ({ seat_id: s.seat_id, examinee_id: s.examinee_id, set_id: s.set_id, session_id: s.session_id, stage: s.stage, score: s.score, summary: s.summary, rules: Object.fromEntries(RULES.map((r) => [r, { status: s.rules[r].status, points: s.rules[r].points }])), reasons: s.reasons });
  const dashboard = {
    generated_at: new Date().toISOString(),
    baseline_source: thresholds.baseline_source,
    n_sessions: sessions.length,
    display_threshold: cfg.rules.display_threshold,
    stage_counts: stageCounts,
    notices,
    ranking: sessions.map(seatOf),                                                         // 점수 높은 순 (감독관 확인 순서)
    seats: sessions.map(seatOf).sort((a, b) => (a.seat_id + '|' + a.set_id).localeCompare(b.seat_id + '|' + b.set_id)), // 좌석 순
  };
  return { sessions, thresholds, warnings, dashboard };
}
