// =============================================================================
// 응시 파일 정리(병합) 로직 - 브라우저·Node 공용, DOM 없음
// -----------------------------------------------------------------------------
// 응시 화면이 응시자마다 만든 파일(P01_responses.csv, P01_events.csv, P01_selfreport.csv …)을
// 모아서 분석용 파일로 합칩니다. 응시자 번호 첫 글자로 나눕니다.
//   P → 실험 데이터        : responses.csv, events.csv, selfreport.csv
//   R → 기준 그룹          : reference_responses.csv (+ reference_events.csv, reference_selfreport.csv)
//                            자기보고가 '도움 받음(yes)'인 R 세션은 기준에서 뺍니다(혼자 푼 세션만 기준).
//   T → 앱 점검용          : app_check_*.csv (실험 데이터와 섞지 않고 따로)
//   AI → AI 풀이 라이브러리 : ai_library.csv (팀원이 '카메라 → 휴대폰 AI → 이어폰' 방식으로만 푼 기록,
//                            실험 데이터·기준 그룹에 섞지 않음, ai_name·input_method는 진행자가 입력)
//   그 밖의 번호           : 어디에도 넣지 않고 경고
// 진행자 배정표(assignment.csv: examinee_id, seat_id, order, ai_set)를 함께 넣으면
// 평가용 조건표 labels.csv(examinee_id, set_id, condition, self_report_help)를 만듭니다.
// 이 파일은 cli/evaluate.mjs에서만 씁니다. (감독관 화면과 엔진은 쓰지 않음)
// 원본 행은 고치거나 지우지 않고 그대로 옮깁니다(중복·충돌 파일만 빼고 경고).
// =============================================================================
import { parseCSV, toCSV } from './csv.js';
import { RESPONSE_COLUMNS, EVENT_COLUMNS, SELFREPORT_COLUMNS, parseOrder } from './recorder.js';

export const ASSIGNMENT_COLUMNS = ['examinee_id', 'seat_id', 'order', 'ai_set'];
export const AI_LIBRARY_COLUMNS = ['run_id', 'ai_name', 'input_method', 'set_id', 'item_id', 'ai_answer', 'time_sec'];
export const LABEL_COLUMNS = ['examinee_id', 'set_id', 'condition', 'self_report_help'];
export const SYNTHETIC_MARK = '합성 데이터(테스트용)';
export const REHEARSAL_MARK = '앱 점검용 기록(리허설) - 실험 데이터 아님';

/** 응시자 번호 → 역할 (P 실험, R 기준 그룹, T 앱 점검용, AI 라이브러리용, 그 밖은 unknown) */
export function roleOf(examineeId) {
  const id = String(examineeId || '').trim().toUpperCase();
  if (/^AI\d+$/.test(id)) return 'ai_library';
  if (/^P\d+$/.test(id)) return 'experiment';
  if (/^R\d+$/.test(id)) return 'reference';
  if (/^T\d+$/.test(id)) return 'app_check';
  return 'unknown';
}

/** 파일 종류 알아내기: 열 이름이 어느 형식과 같은지로 판단 */
export function kindOf(columns) {
  const same = (want) => want.length === columns.length && want.every((c, i) => c === columns[i]);
  if (same(RESPONSE_COLUMNS)) return 'responses';
  if (same(EVENT_COLUMNS)) return 'events';
  if (same(SELFREPORT_COLUMNS)) return 'selfreport';
  if (same(ASSIGNMENT_COLUMNS)) return 'assignment';
  return null;
}

/** CSV 글자에서 열 이름 줄 읽기 (주석 줄·BOM 건너뜀) */
export function headerOf(text) {
  const line = text.replace(/^﻿/, '').split(/\r?\n/).find((l) => l.trim() !== '' && !l.startsWith('#'));
  return line ? line.split(',').map((c) => c.trim()) : [];
}

const sessionOf = (r) => `${String(r.examinee_id).trim()}|${String(r.set_id).trim()}`;

/**
 * 파일들을 정리합니다.
 * @param files  [{ name, text }]  (CSV 파일 이름과 내용)
 * @param config { exam: { sets: ['X','Y'] } } (배정표 확인용)
 * @returns { outputs: { 파일이름: CSV글자 }, summary, warnings: [문장], synthetic }
 */
export function mergeFiles(files, config = {}, options = {}) {
  const sets = (config.exam && config.exam.sets) || ['X', 'Y'];
  // 리허설 모드: 앱 점검용(T) 기록을 실험(P)처럼 정리해 분석 과정을 연습. 출력에 '앱 점검용' 표시가 붙음
  const rehearsal = Boolean(options.rehearsal);
  const roleFor = (id) => { const r = roleOf(id); return rehearsal && r === 'app_check' ? 'experiment' : r; };
  const warnings = [];
  const seenText = new Map();       // 같은 내용 파일 두 번 → 하나만
  const bySession = { responses: new Map(), events: new Map(), selfreport: new Map() }; // 세션 → { file, rows }
  const assignment = [];
  let synthetic = false;
  const fileReport = [];

  for (const f of files) {
    const text = String(f.text || '');
    if (text.includes(SYNTHETIC_MARK)) synthetic = true;
    const kind = kindOf(headerOf(text));
    if (!kind) { warnings.push(`${f.name}: 알 수 없는 형식이라 건너뜀 (열 이름: ${headerOf(text).join(', ') || '없음'})`); fileReport.push({ name: f.name, kind: '건너뜀', rows: 0 }); continue; }
    const norm = text.replace(/^﻿/, '').replace(/\r\n/g, '\n').trim();
    if (seenText.has(norm)) { warnings.push(`${f.name}: ${seenText.get(norm)}과 내용이 같아 한 번만 씀`); fileReport.push({ name: f.name, kind: `${kind}(중복)`, rows: 0 }); continue; }
    seenText.set(norm, f.name);
    const rows = parseCSV(text);
    fileReport.push({ name: f.name, kind, rows: rows.length });
    if (kind === 'assignment') { assignment.push(...rows); continue; }

    // 세션별로 묶기. 같은 세션이 다른 파일에 또 있으면 먼저 넣은 파일만 쓰고 경고 (섞지 않음)
    const groups = new Map();
    for (const r of rows) {
      const key = sessionOf(r);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const [key, list] of groups) {
      const prev = bySession[kind].get(key);
      if (prev) { warnings.push(`${f.name}: 세션 ${key}이(가) ${prev.file}에도 있어 이 파일의 ${key}는 쓰지 않음 (충돌, 확인 필요)`); continue; }
      bySession[kind].set(key, { file: f.name, rows: list });
    }
  }

  // ---- 역할별로 나누기 ----
  const pick = (kind, role) => [...bySession[kind].values()].flatMap((g) => g.rows).filter((r) => roleFor(r.examinee_id) === role);
  const unknownIds = new Set();
  for (const kind of ['responses', 'events', 'selfreport']) {
    for (const g of bySession[kind].values()) for (const r of g.rows) if (roleOf(r.examinee_id) === 'unknown') unknownIds.add(r.examinee_id);
  }
  if (unknownIds.size) warnings.push(`P·R·T·AI로 시작하지 않는 응시자 번호는 어디에도 넣지 않음: ${[...unknownIds].join(', ')}`);

  // ---- AI 풀이 라이브러리 (AI01, AI02…의 응시 기록 → ai_library.csv) ----
  //   세션(AI01의 세트 X) 하나 = 실행 1회, run_id = AI01-X, 답이 빈칸인 문항은 뺌
  const aiName = String(options.aiName || '').trim();
  const inputMethod = String(options.inputMethod || '').trim();
  const aiRows = pick('responses', 'ai_library')
    .filter((r) => String(r.answer).trim() !== '')
    .map((r) => ({
      run_id: `${String(r.examinee_id).trim()}-${String(r.set_id).trim()}`, ai_name: aiName, input_method: inputMethod,
      set_id: r.set_id, item_id: r.item_id, ai_answer: r.answer, time_sec: r.time_sec,
    }));
  if (aiRows.length && (!aiName || !inputMethod)) warnings.push('AI 풀이 라이브러리: ai_name 또는 input_method를 입력하지 않아 빈칸으로 저장함');
  const aiRunsBySet = {};
  for (const r of aiRows) (aiRunsBySet[r.set_id] = aiRunsBySet[r.set_id] || new Set()).add(r.run_id);
  for (const [setId, runs] of Object.entries(aiRunsBySet)) {
    if (runs.size < 3) warnings.push(`AI 풀이 라이브러리 세트 ${setId}: 실행 ${runs.size}회 (세트당 3회 미만)`);
  }

  // 기준 그룹: 자기보고 yes인 세션은 빼고, 자기보고가 없는 세션은 넣되 경고
  const refSelf = new Map(pick('selfreport', 'reference').map((r) => [sessionOf(r), String(r.external_help).trim()]));
  const refSessions = [...new Set(pick('responses', 'reference').map(sessionOf))];
  const refExcluded = refSessions.filter((s) => refSelf.get(s) === 'yes');
  const refNoReport = refSessions.filter((s) => !refSelf.has(s));
  if (refExcluded.length) warnings.push(`기준 그룹에서 뺀 세션 (자기보고 '도움 받음'): ${refExcluded.join(', ')}`);
  if (refNoReport.length) warnings.push(`자기보고 파일이 없는 기준 그룹 세션 (기준에 넣었음, 확인 필요): ${refNoReport.join(', ')}`);
  const keepRef = (r) => !refExcluded.includes(sessionOf(r));

  // ---- 조건표 (배정표 → labels) ----
  const labels = [];
  const expResp = pick('responses', 'experiment');
  const expSelf = new Map(pick('selfreport', 'experiment').map((r) => [sessionOf(r), String(r.external_help).trim()]));
  const expIds = [...new Set(expResp.map((r) => String(r.examinee_id).trim()))];
  if (assignment.length) {
    const byId = new Map();
    for (const a of assignment) {
      const id = String(a.examinee_id).trim().toUpperCase();
      if (byId.has(id)) { warnings.push(`배정표에 ${id}가 두 번 있음 (첫 줄만 씀)`); continue; }
      byId.set(id, a);
    }
    for (const id of expIds) {
      const a = byId.get(id.toUpperCase());
      if (!a) { warnings.push(`배정표에 없는 실험 응시자: ${id} (조건표에서 빠짐)`); continue; }
      // ai_set 빈칸·'-'·NONE = AI를 쓰지 않은 응시자 (모든 세트 normal)
      const aiRaw = String(a.ai_set ?? '').trim().toUpperCase();
      const aiSet = ['', '-', 'NONE'].includes(aiRaw) ? null : aiRaw;
      if (aiSet !== null && !sets.includes(aiSet)) { warnings.push(`${id}: 배정표의 ai_set 값이 잘못됨 (${a.ai_set})`); continue; }
      // 배정표의 세트 순서와 실제로 푼 순서 비교 (응시 기록은 푼 순서대로 저장됨)
      const order = parseOrder(a.order, sets);
      const actual = [...new Set(expResp.filter((r) => r.examinee_id === id).map((r) => r.set_id))];
      if (!order) warnings.push(`${id}: 배정표의 order 값이 잘못됨 (${a.order})`);
      else if (order.join('') !== actual.join('')) warnings.push(`${id}: 배정표 순서 ${order.join('')}와 실제로 푼 순서 ${actual.join('')}가 다름 (확인 필요)`);
      const seat = expResp.find((r) => r.examinee_id === id).seat_id;
      if (a.seat_id && String(a.seat_id).trim().toUpperCase() !== String(seat).trim().toUpperCase()) warnings.push(`${id}: 배정표 좌석 ${a.seat_id}와 기록 좌석 ${seat}가 다름`);
      for (const setId of actual) {
        const sr = expSelf.get(`${id}|${setId}`);
        if (sr === undefined) warnings.push(`${id}|${setId}: 자기보고 파일 없음 (조건표의 self_report_help 빈칸)`);
        labels.push({ examinee_id: id, set_id: setId, condition: setId === aiSet ? 'ai' : 'normal', self_report_help: sr || '' });
      }
    }
    for (const id of byId.keys()) if (!expIds.some((x) => x.toUpperCase() === id)) warnings.push(`배정표에는 있지만 응시 기록이 없는 응시자: ${id}`);
  } else if (expIds.length) {
    warnings.push('배정표(assignment.csv)를 넣지 않아 조건표(labels.csv)를 만들지 않음');
  }

  // ---- 출력 파일 ----
  const notices = [
    ...(synthetic ? [`${SYNTHETIC_MARK} - 합성 데이터가 섞인 입력으로 만든 파일`] : []),
    ...(rehearsal && expIds.some((id) => roleOf(id) === 'app_check') ? [REHEARSAL_MARK] : []),
  ];
  const out = {};
  const put = (name, rows, cols) => { if (rows.length) out[name] = toCSV(rows, cols, { notices, bom: true }); };
  put('responses.csv', expResp, RESPONSE_COLUMNS);
  put('events.csv', pick('events', 'experiment'), EVENT_COLUMNS);
  put('selfreport.csv', pick('selfreport', 'experiment'), SELFREPORT_COLUMNS);
  put('labels.csv', labels, LABEL_COLUMNS);
  put('reference_responses.csv', pick('responses', 'reference').filter(keepRef), RESPONSE_COLUMNS);
  put('reference_events.csv', pick('events', 'reference').filter(keepRef), EVENT_COLUMNS);
  put('reference_selfreport.csv', pick('selfreport', 'reference'), SELFREPORT_COLUMNS);
  put('app_check_responses.csv', pick('responses', 'app_check'), RESPONSE_COLUMNS);
  put('app_check_events.csv', pick('events', 'app_check'), EVENT_COLUMNS);
  put('app_check_selfreport.csv', pick('selfreport', 'app_check'), SELFREPORT_COLUMNS);
  put('ai_library.csv', aiRows, AI_LIBRARY_COLUMNS);

  // ---- 요약 ----
  const countSessions = (role) => new Set(pick('responses', role).map(sessionOf)).size;
  const refBySet = {};
  for (const s of refSessions.filter((x) => !refExcluded.includes(x))) { const setId = s.split('|')[1]; refBySet[setId] = (refBySet[setId] || 0) + 1; }
  const summary = {
    files: fileReport,
    experiment_sessions: countSessions('experiment'),
    reference_sessions_used: refSessions.length - refExcluded.length,
    reference_sessions_by_set: refBySet,
    reference_sessions_excluded: refExcluded,
    app_check_sessions: countSessions('app_check'),
    ai_library_runs: Object.fromEntries(Object.entries(aiRunsBySet).map(([k, v]) => [k, v.size])),
    labels_rows: labels.length,
  };
  for (const setId of sets) {
    if (refSessions.length && (refBySet[setId] || 0) < 5) warnings.push(`세트 ${setId} 기준 세션 ${refBySet[setId] || 0}개 (5개 미만, 기준 데이터 부족)`);
  }
  if (rehearsal) warnings.unshift('리허설 모드: 앱 점검용(T) 기록을 실험 데이터처럼 정리했습니다. 실제 실험 분석에 쓰지 마세요.');
  return { outputs: out, summary, warnings, synthetic, rehearsal };
}

/**
 * 배정표로 응시자별 응시 링크 만들기 (응시 전 준비용)
 * 링크에는 세트 순서·번호·좌석만 들어가고, AI로 풀 세트(ai_set)는 넣지 않습니다.
 */
export function examLinks(assignmentRows, baseUrl) {
  // 주소 끝의 ?…·#… 와 파일 이름(…/tools.html 등)을 떼고, 폴더 주소로 맞춤
  const base = String(baseUrl || '').trim().replace(/[?#].*$/, '').replace(/[^/]*\.html?$/i, '').replace(/\/?$/, '/');
  return assignmentRows.map((a) => {
    const q = new URLSearchParams({ order: String(a.order).trim().toUpperCase(), id: String(a.examinee_id).trim().toUpperCase() });
    if (a.seat_id) q.set('seat', String(a.seat_id).trim().toUpperCase());
    return { examinee_id: q.get('id'), seat_id: q.get('seat') || '', order: q.get('order'), url: `${base}index.html?${q}` };
  });
}

/**
 * AI 풀이 라이브러리 만들기 (진행자 도구 3번)
 * - AI로 푼 응시 기록(*_responses.csv, 정리된 responses.csv)을 응시자 번호와 상관없이 ai_library.csv로 바꿉니다.
 *   (AI01…이 아니라 P02처럼 다른 번호로 풀었어도 됨)
 * - 예전에 만든 ai_library.csv를 함께 고르면 이어 붙입니다 (실행 기록을 여러 날에 걸쳐 모을 때).
 * - 자기보고 파일을 함께 고르면 '도움 받음(yes)'이 아닌 세션을 경고합니다. 이벤트 파일 등은 쓰지 않습니다.
 * - 세션(응시자 × 세트) 하나 = 실행 1회, run_id = '응시자번호-세트'. 답이 빈칸인 문항은 뺍니다. 시간 값은 그대로 둡니다.
 * - 정답표는 쓰지 않습니다 (AI 오답 문항 판단은 감독관 화면에서 정답표와 함께 엔진이 함).
 * @returns { csv, rows, summary: { files, runs, runs_by_set, items }, warnings }
 */
export function buildAiLibrary(files, options = {}) {
  const aiName = String(options.aiName || '').trim();
  const inputMethod = String(options.inputMethod || '').trim();
  const warnings = [];
  const summaryFiles = [];
  const runs = new Map();   // run_id → { rows, sig, from }
  const self = new Map();   // 'P02|X' → yes/no
  const sameCols = (cols, want) => want.length === cols.length && want.every((c, i) => c === cols[i]);

  const addRun = (runId, rows, from) => {
    const sig = rows.map((r) => `${r.item_id}:${r.ai_answer}:${r.time_sec}`).join('|');
    const prev = runs.get(runId);
    if (!prev) { runs.set(runId, { rows, sig, from }); return; }
    if (prev.sig === sig) return; // 같은 기록을 두 번 고름 → 한 번만
    warnings.push(`${from}: 실행 ${runId}가 ${prev.from}에도 있는데 내용이 다름 (먼저 읽은 것만 씀)`);
  };

  for (const f of files) {
    const cols = headerOf(f.text);
    const rows = parseCSV(f.text);
    if (sameCols(cols, RESPONSE_COLUMNS)) {
      summaryFiles.push({ name: f.name, kind: 'responses', rows: rows.length });
      const bySession = new Map();
      for (const r of rows) {
        const key = sessionOf(r);
        if (!bySession.has(key)) bySession.set(key, []);
        bySession.get(key).push(r);
      }
      for (const [key, rs] of bySession) {
        const [id, setId] = key.split('|');
        const runId = `${id}-${setId}`;
        const lib = rs.filter((r) => String(r.answer).trim() !== '').map((r) => ({
          run_id: runId, ai_name: aiName, input_method: inputMethod,
          set_id: setId, item_id: String(r.item_id).trim(), ai_answer: String(r.answer).trim(), time_sec: r.time_sec,
        }));
        if (lib.length < rs.length) warnings.push(`${runId}: 답이 빈칸인 문항 ${rs.length - lib.length}개는 뺌`);
        if (lib.length) addRun(runId, lib, f.name);
      }
    } else if (sameCols(cols, AI_LIBRARY_COLUMNS)) {
      summaryFiles.push({ name: f.name, kind: 'ai_library (이어 붙임)', rows: rows.length });
      const byRun = new Map();
      for (const r of rows) {
        const id = String(r.run_id).trim();
        if (!byRun.has(id)) byRun.set(id, []);
        byRun.get(id).push({ ...r, run_id: id });
      }
      for (const [id, rs] of byRun) addRun(id, rs, f.name);
    } else if (sameCols(cols, SELFREPORT_COLUMNS)) {
      summaryFiles.push({ name: f.name, kind: 'selfreport (확인용)', rows: rows.length });
      for (const r of rows) self.set(sessionOf(r), String(r.external_help).trim());
    } else {
      summaryFiles.push({ name: f.name, kind: kindOf(cols) ? `${kindOf(cols)} (쓰지 않음)` : '알 수 없는 형식 (쓰지 않음)', rows: rows.length });
    }
  }

  const rows = [...runs.values()].flatMap((r) => r.rows);
  if (!rows.length) warnings.push('AI로 푼 응시 기록(responses)이 없습니다.');
  if (rows.length && (!aiName || !inputMethod)) warnings.push('AI 이름 또는 입력 방식을 입력하지 않아 빈칸으로 저장함');
  for (const runId of runs.keys()) {
    const m = runId.match(/^(.*)-([^-]+)$/);
    const help = m ? self.get(`${m[1]}|${m[2]}`) : undefined;
    if (help !== undefined && help !== 'yes') warnings.push(`${runId}: 자기보고가 '도움 받음'이 아님 (${help || '빈칸'}) — AI로 푼 기록이 맞는지 확인`);
  }
  const runsBySet = {};
  for (const r of rows) (runsBySet[r.set_id] = runsBySet[r.set_id] || new Set()).add(r.run_id);
  for (const [setId, s] of Object.entries(runsBySet)) if (s.size < 3) warnings.push(`세트 ${setId}: 실행 ${s.size}회 (세트당 3회 미만 — 감독관 화면에서도 경고)`);

  // 문항별 AI 답 모으기 (정답과 비교하지 않음: 같은 답이 몇 번 나왔는지만)
  const items = {};
  for (const r of rows) {
    const it = (items[r.item_id] = items[r.item_id] || { set_id: r.set_id, answers: {} });
    it.answers[r.ai_answer] = (it.answers[r.ai_answer] || 0) + 1;
  }
  return {
    csv: rows.length ? toCSV(rows, AI_LIBRARY_COLUMNS, { bom: true }) : '',
    rows,
    summary: {
      files: summaryFiles,
      runs: [...runs.keys()],
      runs_by_set: Object.fromEntries(Object.entries(runsBySet).map(([k, v]) => [k, v.size])),
      items,
    },
    warnings,
  };
}
