// =============================================================================
// 패턴가드(가칭) 이상 탐지 엔진 - 핵심 파일
// -----------------------------------------------------------------------------
// - ES 모듈입니다. 브라우저(<script type="module">)와 Node.js 양쪽에서 그대로 동작합니다.
// - 파일 읽기/쓰기, 경로 처리, 화면(DOM) 조작 기능은 일부러 쓰지 않습니다.
//   (그런 일은 cli/ 폴더의 스크립트나 CBT 웹 화면 쪽에서 맡습니다.)
// - 지표는 정확히 3개(A, B, C)만 씁니다.
// - 결과 단계는 '확인 필요', '관찰', '정상 범위', '판단 보류' 네 가지뿐입니다.
// =============================================================================

// -----------------------------------------------------------------------------
// 1. 기본 설정값
//    config.json에 값이 없을 때 이 값을 씁니다.
// -----------------------------------------------------------------------------
export const DEFAULT_CONFIG = Object.freeze({
  k: 2,                          // C(바닥 시간)에 쓰는 '가장 빠른 문항' 개수
  min_items: 6,                  // 시간 기록이 유효한 문항이 이보다 적으면 '판단 보류'
  baseline_source: 'reference_file', // 기준 데이터 출처: reference_file | same_round
  mad_switch_n: 20,              // 기준 세션이 이 수 이상이면 MAD 규칙, 미만이면 범위 규칙
  mad_multiplier: 2,             // MAD 규칙의 배수 (중앙값 ∓ 2 × 1.4826 × MAD)
  mad_scale: 1.4826,             // MAD를 표준편차 크기로 맞추는 상수
  min_reference_per_set: 5,      // 세트당 기준 세션이 이보다 적으면 '기준 데이터 부족' 경고
  min_sample_sessions: 8,        // 판단 대상 세션이 이보다 적으면 '표본 부족' 경고
});

// 지표별 정보: 이름, 의심 방향, 사유 문구, 표시할 소수 자릿수, 단위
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

// 규칙 이름(영문 코드 → 한국어 표시)
const RULE_TEXT = {
  range: '범위 규칙',
  mad: 'MAD 규칙',
  range_mad0: '범위 규칙(MAD=0 대체)',
  none: '기준 데이터 없음',
};

// 상단 공지(notices)로 올릴 경고 종류
const NOTICE_TYPES = new Set([
  'reference_insufficient', 'reference_missing_set', 'b_inactive', 'mad_zero_fallback', 'sample_insufficient',
]);

// -----------------------------------------------------------------------------
// 2. 작은 도우미 함수들
// -----------------------------------------------------------------------------

/** 설정값 합치기: 사용자가 준 값이 없으면 기본값을 씁니다. */
export function resolveConfig(config) {
  return { ...DEFAULT_CONFIG, ...(config || {}) };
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
      if (r.answer !== null && r.answer === correct) nCorrect += 1;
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
    notes,
    warnings,
  };
}

/**
 * [내보내는 함수] 세션별 A, B, C 값을 계산합니다.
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
// 5. 기준값 계산
// -----------------------------------------------------------------------------

/**
 * 지표 하나의 기준값을 정합니다.
 * - 기준 세션 수 < mad_switch_n(20): 범위 규칙 (A는 최솟값, B·C는 최댓값)
 * - 기준 세션 수 ≥ 20: MAD 규칙 (중앙값 ∓ 2 × 1.4826 × MAD, 의심 방향 경계만)
 * - MAD가 0이면 범위 규칙으로 대체하고 경고를 남깁니다.
 */
function thresholdForMetric(values, metric, cfg, warn) {
  const direction = METRIC_INFO[metric].direction;
  const n = values.length;
  if (n === 0) return { value: null, rule: 'none', rule_text: RULE_TEXT.none, direction, n: 0 };

  const rangeValue = direction === 'below' ? Math.min(...values) : Math.max(...values);
  if (n < cfg.mad_switch_n) {
    return { value: rangeValue, rule: 'range', rule_text: RULE_TEXT.range, direction, n };
  }

  const med = median(values);
  const mad = median(values.map((v) => Math.abs(v - med)));
  if (mad === 0) {
    warn('mad_zero_fallback', metric, `지표 ${metric}: MAD가 0이라 범위 규칙으로 대체함`);
    return { value: rangeValue, rule: 'range_mad0', rule_text: RULE_TEXT.range_mad0, direction, n, median: med, mad };
  }
  const width = cfg.mad_multiplier * cfg.mad_scale * mad;
  const value = direction === 'below' ? med - width : med + width;
  return { value, rule: 'mad', rule_text: RULE_TEXT.mad, direction, n, median: med, mad };
}

/**
 * 같은 세트의 기준 세션 지표들로 A, B, C 기준값을 만듭니다.
 * (reference_file 모드와 same_round 모드가 함께 쓰는 공통 함수)
 */
function thresholdsForGroup(refMetrics, setId, cfg, extra = {}) {
  const warnings = [];
  const warn = (type, metric, message) => warnings.push({
    source: 'thresholds', type, session_id: extra.session_id || '', examinee_id: '',
    set_id: setId, item_id: '', metric: metric || '', message: `세트 ${setId}: ${message}`,
  });

  const entry = { set_id: setId, n_reference_sessions: refMetrics.length };
  if (extra.session_id) entry.excluded_session_id = extra.session_id;
  for (const m of METRICS) {
    const values = refMetrics.map((r) => r[m]).filter((v) => v !== null && Number.isFinite(v));
    entry[m] = thresholdForMetric(values, m, cfg, warn);
  }

  if (refMetrics.length < cfg.min_reference_per_set) {
    warn('reference_insufficient', '', `기준 데이터 부족 (기준 세션 ${refMetrics.length}개 < ${cfg.min_reference_per_set}개)`);
  }
  if (entry.B.value !== null && entry.B.value >= 1.0) {
    warn('b_inactive', 'B', `B가 작동하지 않음 (B 기준값 ${entry.B.value.toFixed(3)} ≥ 1.0, 기준 세션이 만점에 가까움)`);
  }
  return { entry, warnings };
}

/** 계산에 쓴 설정값 (thresholds 객체에 함께 기록) */
function configUsed(cfg) {
  return {
    k: cfg.k, min_items: cfg.min_items, mad_switch_n: cfg.mad_switch_n,
    mad_multiplier: cfg.mad_multiplier, mad_scale: cfg.mad_scale,
    min_reference_per_set: cfg.min_reference_per_set,
  };
}

/**
 * [내보내는 함수] 기준 데이터로 세트별 기준값(thresholds 객체)을 만듭니다.
 * @param referenceRecords 기준 데이터 (reference_file 모드: 기준 그룹 기록 / same_round 모드: 이번 회차 기록)
 * @param answerKey 정답표
 * @param config 설정값
 * @param options { excludeSessionId } 판단 대상 세션을 기준에서 뺄 때 사용 (same_round 모드)
 */
export function buildThresholds(referenceRecords, answerKey, config, options = {}) {
  const cfg = resolveConfig(config);
  let refMetrics = computeMetrics(referenceRecords, answerKey, cfg);
  if (options.excludeSessionId) {
    refMetrics = refMetrics.filter((m) => m.session_id !== options.excludeSessionId);
  }

  // 기준 데이터 자체의 기록 이상도 경고로 남깁니다 (출처: reference)
  const warnings = [];
  for (const m of refMetrics) {
    for (const w of m.warnings) warnings.push({ ...w, source: 'reference' });
  }

  const bySet = {};
  const setIds = [...new Set(refMetrics.map((m) => m.set_id))].sort();
  for (const setId of setIds) {
    const group = refMetrics.filter((m) => m.set_id === setId);
    const { entry, warnings: w } = thresholdsForGroup(group, setId, cfg,
      options.excludeSessionId ? { session_id: options.excludeSessionId } : {});
    bySet[setId] = entry;
    warnings.push(...w);
  }

  return {
    baseline_source: cfg.baseline_source,
    computed_at: new Date().toISOString(),
    config_used: configUsed(cfg),
    by_set: bySet,
    warnings,
  };
}

/** 세션 하나에 적용할 기준값 찾기: same_round는 세션별, reference_file은 세트별 */
function pickThreshold(thresholds, metrics) {
  if (!thresholds) return null;
  if (thresholds.by_session && thresholds.by_session[metrics.session_id]) {
    return thresholds.by_session[metrics.session_id];
  }
  if (thresholds.by_set && thresholds.by_set[metrics.set_id]) return thresholds.by_set[metrics.set_id];
  return null;
}

// -----------------------------------------------------------------------------
// 6. 판정과 사유 생성
// -----------------------------------------------------------------------------

/**
 * [내보내는 함수] 세션 하나를 판정합니다.
 * - 지표마다 '해당 / 비해당 / 계산 불가'
 * - 해당 수 3개 → '확인 필요', 2개 → '관찰', 0~1개 → '정상 범위'
 * - 시간 기록이 유효한 문항이 min_items보다 적으면 → '판단 보류'
 * - 사유: 해당한 지표의 문구 + (값, 기준값), 기록 이상이 있으면 '기록 이상 n문항'
 */
export function classifySession(metrics, thresholds, config) {
  const cfg = resolveConfig(config);
  const t = pickThreshold(thresholds, metrics);
  const flags = {};
  const thresholdValues = {};
  const reasons = [];
  const notes = [...(metrics.notes || [])];
  let hitCount = 0;
  let unavailableCount = 0;

  if (!t) notes.push(`세트 ${metrics.set_id}의 기준값이 없어 모든 지표를 계산할 수 없음`);

  for (const m of METRICS) {
    const info = METRIC_INFO[m];
    const value = metrics[m];
    const th = t && t[m] ? t[m].value : null;
    thresholdValues[m] = th;

    if (value === null || value === undefined || th === null || th === undefined) {
      flags[m] = FLAG_UNAVAILABLE;
      unavailableCount += 1;
      if (t && value !== null && value !== undefined && th === null) notes.push(`${m} 계산 불가: 기준값 없음`);
      continue;
    }
    // 엄격 부등호: A는 기준값 '미만', B·C는 기준값 '초과'일 때만 해당
    const hit = info.direction === 'below' ? value < th : value > th;
    flags[m] = hit ? FLAG_HIT : FLAG_NO_HIT;
    if (hit) {
      hitCount += 1;
      const word = info.direction === 'below' ? '미만' : '초과';
      reasons.push(`${info.reason} (${formatMetric(m, value)}, 기준 ${formatMetric(m, th)} ${word})`);
    }
  }

  // 단계 결정
  let stage;
  let summary;
  if (metrics.n_time_valid < cfg.min_items) {
    stage = '판단 보류';
    summary = `판단 보류 · 시간 기록 유효 ${metrics.n_time_valid}문항 (최소 ${cfg.min_items}문항)`;
    reasons.unshift(`시간 기록이 유효한 문항 ${metrics.n_time_valid}개 (최소 ${cfg.min_items}개 필요)`);
  } else {
    if (hitCount === 3) stage = '확인 필요';
    else if (hitCount === 2) stage = '관찰';
    else stage = '정상 범위';
    summary = `${stage} · 해당 ${hitCount}/3`;
    if (unavailableCount > 0) summary += ` · 계산 불가 ${unavailableCount}`;
  }

  if (metrics.n_record_issues > 0) reasons.push(`기록 이상 ${metrics.n_record_issues}문항`);

  return {
    session_id: metrics.session_id,
    flags,
    hit_count: hitCount,
    n_unavailable: unavailableCount,
    stage,
    summary,
    reasons,
    notes,
    thresholds_used: {
      A: thresholdValues.A, B: thresholdValues.B, C: thresholdValues.C,
      rule_A: t ? t.A.rule : 'none', rule_B: t ? t.B.rule : 'none', rule_C: t ? t.C.rule : 'none',
      n_reference_sessions: t ? t.n_reference_sessions : 0,
    },
  };
}

// -----------------------------------------------------------------------------
// 7. AI 오답 일치 (참고 정보, 단계 판정에는 쓰지 않음)
// -----------------------------------------------------------------------------

/**
 * [내보내는 함수] 세션별 AI 오답 일치를 계산합니다.
 * - 문항마다 AI가 가장 많이 고른 오답을 찾습니다 (공동 1위면 모두 인정).
 * - 일치 = 응시자가 답을 골랐는데 틀린 문항 중, 그 답이 AI 최다 오답과 같은 문항 수
 * - 분모 = 응시자가 답을 골랐는데 틀린 문항 수 (미응답은 고른 답이 없어 제외)
 * - 분모가 2개 미만이면 '판단 불가'
 * @returns { 세션번호: { matched, wrong, status, text } }  (AI 풀이 라이브러리가 없으면 빈 객체)
 */
export function aiAnswerMatch(records, answerKey, aiLibrary) {
  const result = {};
  if (!Array.isArray(aiLibrary) || aiLibrary.length === 0) return result;
  const keyMap = buildKeyMap(answerKey);

  // 문항별 AI 오답 집계: "세트|문항" → Map(오답 → 횟수)
  const wrongCounts = new Map();
  const setsWithAi = new Set();
  for (const raw of aiLibrary) {
    const setId = toText(raw.set_id);
    const itemId = toText(raw.item_id);
    const aiAnswer = toNumberOrNull(raw.ai_answer);
    const key = keyMap.get(setId);
    if (!key || !key.has(itemId) || aiAnswer === null) continue;
    setsWithAi.add(setId);
    if (aiAnswer === key.get(itemId)) continue; // 정답은 세지 않음
    const k = `${setId}|${itemId}`;
    if (!wrongCounts.has(k)) wrongCounts.set(k, new Map());
    const m = wrongCounts.get(k);
    m.set(aiAnswer, (m.get(aiAnswer) || 0) + 1);
  }
  // 문항별 최다 오답(공동 1위 포함)
  const topWrong = new Map();
  for (const [k, m] of wrongCounts) {
    const max = Math.max(...m.values());
    topWrong.set(k, [...m.entries()].filter(([, c]) => c === max).map(([a]) => a));
  }

  for (const s of groupBySession(records)) {
    const key = keyMap.get(s.set_id) || new Map();
    if (!setsWithAi.has(s.set_id)) {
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
      const tops = topWrong.get(`${s.set_id}|${itemId}`) || [];
      if (tops.includes(r.answer)) matched += 1;
    }
    if (wrong < 2) {
      result[s.session_id] = { matched, wrong, status: '판단 불가', text: `(참고) AI 오답 일치 판단 불가 (틀린 문항 ${wrong}개)` };
    } else {
      result[s.session_id] = { matched, wrong, status: '계산됨', text: `(참고) AI 오답 일치 ${matched}/${wrong}` };
    }
  }
  return result;
}

// -----------------------------------------------------------------------------
// 8. 전체 실행
// -----------------------------------------------------------------------------

/**
 * [내보내는 함수] 엔진 전체를 실행합니다.
 * 순서: 지표 계산 → 기준값 계산 → 판정 → 사유 생성 (+ 참고용 AI 오답 일치)
 * @param {object} input
 *   records          판단 대상 응시 기록 (필수)
 *   referenceRecords 기준 그룹 기록 (reference_file 모드에서 필수)
 *   answerKey        정답표 (필수)
 *   aiLibrary        AI 풀이 라이브러리 (선택)
 *   config           설정값
 * @returns { sessions, thresholds, warnings, dashboard }
 */
export function runEngine({ records, referenceRecords = [], answerKey, aiLibrary = null, config } = {}) {
  const cfg = resolveConfig(config);
  if (!Array.isArray(records) || records.length === 0) throw new Error('응시 기록(records)이 비어 있습니다.');
  if (!Array.isArray(answerKey) || answerKey.length === 0) throw new Error('정답표(answerKey)가 비어 있습니다.');

  // (1) 지표 계산
  const metricsList = computeMetrics(records, answerKey, cfg);

  // (2) 기준값 계산
  let thresholds;
  if (cfg.baseline_source === 'reference_file') {
    if (!Array.isArray(referenceRecords) || referenceRecords.length === 0) {
      throw new Error('baseline_source가 reference_file이면 기준 그룹 기록(referenceRecords)이 필요합니다.');
    }
    thresholds = buildThresholds(referenceRecords, answerKey, cfg);
  } else if (cfg.baseline_source === 'same_round') {
    // 같은 세트의 다른 응시자들로 기준값 계산, 판단 대상 세션 자신은 제외
    thresholds = {
      baseline_source: 'same_round', computed_at: new Date().toISOString(),
      config_used: configUsed(cfg), by_session: {}, warnings: [],
    };
    for (const m of metricsList) {
      const others = metricsList.filter((o) => o.set_id === m.set_id && o.session_id !== m.session_id);
      const { entry, warnings } = thresholdsForGroup(others, m.set_id, cfg, { session_id: m.session_id });
      thresholds.by_session[m.session_id] = entry;
      thresholds.warnings.push(...warnings);
    }
  } else if (cfg.baseline_source === 'past_rounds') {
    throw new Error('baseline_source "past_rounds"는 아직 구현되지 않았습니다 (README의 후속 개발 참고).');
  } else {
    throw new Error(`알 수 없는 baseline_source: ${cfg.baseline_source}`);
  }

  // 경고 모으기: 응시 기록 이상 + 기준값 관련 경고
  const warnings = [];
  for (const m of metricsList) warnings.push(...m.warnings);
  warnings.push(...thresholds.warnings);

  // 기준 데이터에 없는 세트
  if (thresholds.by_set) {
    const missing = [...new Set(metricsList.map((m) => m.set_id))].filter((s) => !thresholds.by_set[s]);
    for (const setId of missing) {
      warnings.push({
        source: 'thresholds', type: 'reference_missing_set', session_id: '', examinee_id: '', set_id: setId,
        item_id: '', metric: '', message: `세트 ${setId}: 기준 데이터 없음 (모든 지표 계산 불가)`,
      });
    }
  }
  // 표본 부족
  if (metricsList.length < cfg.min_sample_sessions) {
    warnings.push({
      source: 'records', type: 'sample_insufficient', session_id: '', examinee_id: '', set_id: '',
      item_id: '', metric: '', message: `표본 부족 (판단 대상 ${metricsList.length}세션 < ${cfg.min_sample_sessions}세션)`,
    });
  }

  // (3) 판정 + (4) 사유 생성 + 참고 정보
  const aiMatch = aiAnswerMatch(records, answerKey, aiLibrary);
  const hasAi = Object.keys(aiMatch).length > 0;
  const sessions = metricsList.map((m) => {
    const c = classifySession(m, thresholds, cfg);
    const ai = hasAi ? aiMatch[m.session_id] || null : null;
    const { warnings: _w, notes: _n, ...rest } = m; // 경고는 전체 warnings 목록에 있으므로 뺌
    return {
      ...rest,
      ...c,
      n_warnings: m.warnings.length,
      ai_match: ai,
      reasons: ai ? [...c.reasons, ai.text] : c.reasons,
    };
  });
  sessions.sort((a, b) => (a.examinee_id + a.set_id).localeCompare(b.examinee_id + b.set_id));

  // 상단 공지: 같은 문구는 한 번만
  const notices = [...new Set(warnings.filter((w) => NOTICE_TYPES.has(w.type)).map((w) => w.message))];

  // 화면용 요약 (좌석별)
  const stageCounts = {};
  for (const st of STAGES) stageCounts[st] = sessions.filter((s) => s.stage === st).length;
  const seats = sessions
    .map((s) => ({
      seat_id: s.seat_id, examinee_id: s.examinee_id, set_id: s.set_id, session_id: s.session_id,
      stage: s.stage, hit_count: s.hit_count, summary: s.summary, flags: s.flags, reasons: s.reasons,
    }))
    .sort((a, b) => (a.seat_id + '|' + a.set_id).localeCompare(b.seat_id + '|' + b.set_id));

  const dashboard = {
    generated_at: new Date().toISOString(),
    baseline_source: thresholds.baseline_source,
    n_sessions: sessions.length,
    stage_counts: stageCounts,
    notices,
    seats,
  };

  return { sessions, thresholds, warnings, dashboard };
}
