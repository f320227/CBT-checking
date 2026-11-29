// =============================================================================
// 엔진 기술 테스트 (Node 내장 node:test, node:assert만 사용)
// 실행: node --test test/engine.test.mjs   (또는 npm test)
// =============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  computeMetrics, buildThresholds, classifySession, aiAnswerMatch, runEngine, ruleValues, DEFAULT_CONFIG,
} from '../src/engine.js';
import { parseCSV, toCSV } from '../src/csv.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

// ---- 테스트용 데이터 만들기 도우미 ----
/** 세트 setId, 문항 n개, 정답은 모두 1번 */
function makeKey(setId = 'X', n = 8) {
  return Array.from({ length: n }, (_, i) => ({ set_id: setId, item_id: `${setId}${i + 1}`, correct_answer: 1 }));
}
/** 세션 하나의 기록. times[i]가 i번째 문항 시간, answers 생략 시 모두 정답(1) */
function makeSession(examineeId, setId, times, answers) {
  return times.map((t, i) => ({
    examinee_id: examineeId, set_id: setId, seat_id: `S-${examineeId}`, item_id: `${setId}${i + 1}`,
    answer: answers ? answers[i] : 1, time_sec: t,
  }));
}
/**
 * 규칙 테스트용 기준 그룹 (10문항, 정답은 모두 1번)
 * - X1~X3: 모두 맞힘, 빨리 풂 (쉬움)
 * - X4~X7: 대부분 맞힘, 중간 시간 (중간)
 * - X8~X10: 셋 중 하나꼴로 맞힘, 오래 걸림 (어려움)
 * - 틀릴 때는 2번을 고름 (AI 오답 4번과 다름)
 */
function refGroup(n, prefix = 'R') {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const ans = Array.from({ length: 10 }, (_, j) => (j < 3 ? 1 : j < 7 ? ((i + j) % 4 === 0 ? 2 : 1) : ((i + j) % 3 === 0 ? 1 : 2)));
    const times = Array.from({ length: 10 }, (_, j) => (j < 3 ? 10 + (i % 5) : j < 7 ? 40 + j + (i % 7) : 80 + j * 3 + (i % 5)));
    out.push(...makeSession(`${prefix}${String(i + 1).padStart(2, '0')}`, 'X', times, ans));
  }
  return out;
}
/** AI 풀이 라이브러리: X2(쉬움)와 X9(어려움)에서 AI가 5번 중 4번 같은 오답 4를 고름 */
const AI_LIB = ['X2', 'X9'].flatMap((item) => [4, 4, 4, 4, 1].map((a, k) => ({ run_id: `A${k}`, set_id: 'X', item_id: item, ai_answer: a })))
  .concat(['X1', 'X3', 'X4', 'X5', 'X6', 'X7', 'X8', 'X10'].flatMap((item) => [1, 1, 1, 1, 1].map((a, k) => ({ run_id: `A${k}`, set_id: 'X', item_id: item, ai_answer: a }))));
/**
 * 규칙 3개에 모두 걸리게 만든 세션:
 * 쉬운 X1·X3 틀림(3), X2는 AI 오답 4 → 쉬움 0/3 / 어려운 X8·X10 맞힘, X9는 AI 오답 4 → 어려움 2/3
 * 시간: 중간 문항 50초, 맞힌 어려운 문항 45초(중간보다 빠름)
 */
function suspect(id = 'P01', timesOverride) {
  const ans = [3, 4, 3, 1, 1, 1, 1, 1, 4, 1];
  const times = timesOverride || [50, 50, 50, 50, 50, 50, 50, 45, 50, 45];
  return makeSession(id, 'X', times, ans);
}

/** 주석을 지운 소스 코드 (코드 부분만 검사하기 위해) */
function codeOnly(file) {
  return fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

// -----------------------------------------------------------------------------
test('① A(변동계수)가 손으로 계산한 값과 같다 (표준편차는 n으로 나눔)', () => {
  // 손 계산: 시간 30, 40, 50, 60 → 평균 45
  //   편차제곱 225, 25, 25, 225 → 합 500 → ÷n(4) = 125 → 표준편차 √125 = 11.18034
  //   A = 11.18034 / 45 = 0.248452
  const [m] = computeMetrics(makeSession('P01', 'X', [30, 40, 50, 60]), makeKey('X', 4), DEFAULT_CONFIG);
  const hand = Math.sqrt(125) / 45;
  close(m.A, hand);
  close(m.A, 0.24845199749997662, 1e-12);
  // n-1로 나눴다면 0.2869가 나와야 함 → 그 값이 아님을 확인
  assert.ok(Math.abs(m.A - Math.sqrt(500 / 3) / 45) > 0.01);
  console.log(`    A 계산값 ${m.A.toFixed(6)} / 손 계산 ${hand.toFixed(6)}`);
});

// -----------------------------------------------------------------------------
test('② C(참고 값)는 가장 빠른 k문항의 평균이고, 유효 문항이 k보다 적으면 계산 불가', () => {
  const recs = makeSession('P01', 'X', [50, 20, 35, 10, 80, 40]);
  const key = makeKey('X', 6);
  const [m2] = computeMetrics(recs, key, { ...DEFAULT_CONFIG, k: 2 });
  close(m2.C, (10 + 20) / 2); // 15
  const [m3] = computeMetrics(recs, key, { ...DEFAULT_CONFIG, k: 3 });
  close(m3.C, (10 + 20 + 35) / 3); // 21.667
  const bad = makeSession('P02', 'X', ['', 0, -4, 25, null, '']);
  const [mb] = computeMetrics(bad, key, { ...DEFAULT_CONFIG, k: 2 });
  assert.equal(mb.n_time_valid, 1);
  assert.equal(mb.C, null);
  assert.ok(mb.notes.some((n) => n.startsWith('C 계산 불가')));
  console.log(`    k=2 → C ${m2.C} (손 계산 15), k=3 → C ${m3.C.toFixed(3)} (손 계산 21.667), 유효 1문항 → 계산 불가`);
});

// -----------------------------------------------------------------------------
test('③ 규칙 값이 손 계산과 같고, 난이도는 기준 그룹 정답률 순으로 쉬움3·중간4·어려움3', () => {
  const key = makeKey('X', 10);
  const t = buildThresholds(refGroup(12), key, DEFAULT_CONFIG, { aiLibrary: AI_LIB }).by_set.X;
  assert.deepEqual(t.difficulty.easy.slice().sort(), ['X1', 'X2', 'X3']);
  assert.deepEqual(t.difficulty.hard.slice().sort(), ['X10', 'X8', 'X9']);
  assert.deepEqual(t.ai_error_items.map((x) => x.item_id), ['X2', 'X9']);
  const [m] = computeMetrics(suspect(), key, DEFAULT_CONFIG);
  const v = ruleValues(m, t.difficulty, t.ai_error_items);
  // 규칙 1: 어려움 2/3 − 쉬움 0/3 = 0.667
  close(v.accuracy_inversion.value, 2 / 3);
  // 규칙 2: AI 오답(4)과 같은 문항 X2, X9 → 2개
  assert.deepEqual(v.ai_wrong_match.matched.sort(), ['X2', 'X9']);
  // 규칙 3: 중간 문항 시간 중앙값 50초, 맞힌 어려운 문항 X8·X10 45초 → 2개
  assert.equal(v.time_inversion.mid_median, 50);
  assert.deepEqual(v.time_inversion.faster.sort(), ['X10', 'X8']);
  console.log(`    쉬움 ${t.difficulty.easy.join(',')} / 어려움 ${t.difficulty.hard.join(',')} / AI가 자주 틀리는 문항 ${t.ai_error_items.map((x) => x.item_id).join(',')}`);
  console.log(`    규칙 값: 정답률 역전 ${v.accuracy_inversion.value.toFixed(3)} (손 계산 0.667), AI 오답 일치 ${v.ai_wrong_match.value} (손 계산 2), 시간 역전 ${v.time_inversion.value} (손 계산 2)`);
});

test('③-2 경계: 기준 19세션은 기준 그룹 전원 경계, 20세션은 95% 백분위 경계 (손 계산)', () => {
  const key = makeKey('X', 10);
  // 기준 세션 중 한 명(R01)만 어려운 문항을 모두 맞히고 빨리 풂 → 시간 역전 값 3, 나머지는 0
  const special = makeSession('R01', 'X', [10, 11, 12, 41, 42, 43, 44, 5, 5, 5], [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  const others = (n) => refGroup(n, 'S');
  const t19 = buildThresholds([...special, ...others(18)], key, DEFAULT_CONFIG).by_set.X.rules.time_inversion;
  assert.equal(t19.method, 'all');
  assert.equal(t19.value, 3);        // 19명 중 최댓값
  const t20 = buildThresholds([...special, ...others(19)], key, DEFAULT_CONFIG).by_set.X.rules.time_inversion;
  assert.equal(t20.method, 'percentile');
  assert.equal(t20.value, 0);        // 20개 [0×19, 3]의 95% 위치(19번째 = 0)
  console.log(`    19세션 → ${t19.method_text} ${t19.value} / 20세션 → ${t20.method_text} ${t20.value} (손 계산: 3, 0)`);
});

test('③-3 점수: 축 2+2, 가점 1, 표시 기준 4 → 규칙 하나로는 못 넘고, 가중치를 잘못 정하면 경고', () => {
  const key = makeKey('X', 10);
  const ref = refGroup(12);
  const out = runEngine({ records: [...suspect('P01'), ...suspect('P02', [50, 50, 50, 50, 50, 50, 50, 60, 50, 60])], referenceRecords: ref, answerKey: key, aiLibrary: AI_LIB, config: DEFAULT_CONFIG });
  const p1 = out.sessions.find((s) => s.session_id === 'P01|X');
  const p2 = out.sessions.find((s) => s.session_id === 'P02|X');
  assert.equal(p1.score, 5);
  assert.equal(p1.stage, '확인 필요');
  assert.equal(p1.summary, '확인 필요 · 점수 5 (정답률 역전 2 + AI 오답 일치 2 + 난이도-시간 역전 1)');
  assert.equal(p2.score, 4);           // 시간 역전 없음 → 축 2개만
  assert.equal(out.sessions[0].session_id, 'P01|X');   // 점수 높은 순
  // AI 라이브러리가 없으면 규칙 2는 계산 불가 → 축 하나(2) + 가점(1) = 3 < 4 → 관찰
  const noAi = runEngine({ records: suspect('P01'), referenceRecords: ref, answerKey: key, config: DEFAULT_CONFIG });
  assert.equal(noAi.sessions[0].rules.ai_wrong_match.status, '계산 불가');
  assert.equal(noAi.sessions[0].score, 3);
  assert.equal(noAi.sessions[0].stage, '관찰');
  assert.ok(noAi.dashboard.notices.some((n) => n.includes('AI 풀이 라이브러리가 없어')));
  // 한 규칙의 점수가 표시 기준 이상이면 경고
  const bad = runEngine({ records: suspect('P01'), referenceRecords: ref, answerKey: key, aiLibrary: AI_LIB, config: { ...DEFAULT_CONFIG, rules: { weights: { ai_wrong_match: 4 } } } });
  assert.ok(bad.warnings.some((w) => w.type === 'weights_invalid'));
  console.log(`    P01 ${p1.summary} / P02 ${p2.summary} / AI 라이브러리 없음 → ${noAi.sessions[0].summary}`);
});

// -----------------------------------------------------------------------------
test('④ same_round 모드에서 판단 대상 세션은 자기 기준 계산에서 빠진다', () => {
  const key = makeKey('X', 10);
  const recs = [...suspect('P01'), ...refGroup(5, 'P').map((r) => (r.examinee_id === 'P01' ? { ...r, examinee_id: 'P99' } : r))];
  const cfg = { ...DEFAULT_CONFIG, baseline_source: 'same_round' };
  const out = runEngine({ records: recs, answerKey: key, config: cfg });
  const t = out.thresholds.by_session['P01|X'];
  assert.equal(t.excluded_session_id, 'P01|X');
  assert.equal(t.n_reference_sessions, 5); // 6개 중 자기 자신 제외
  const p01 = out.sessions.find((s) => s.session_id === 'P01|X');
  assert.equal(p01.rules.accuracy_inversion.status, '해당');
  // 자기 값(0.667)이 기준에 들어갔다면 경계가 0.667이 되어 '비해당'이었을 것 → 경계는 다른 5명의 최댓값
  assert.ok(p01.rules.accuracy_inversion.boundary < 2 / 3);
  const direct = buildThresholds(recs, key, cfg, { excludeSessionId: 'P01|X' });
  assert.equal(direct.by_set.X.rules.accuracy_inversion.value, t.rules.accuracy_inversion.value);
  console.log(`    P01 기준 세션 ${t.n_reference_sessions}개 (자기 제외), 정답률 역전 경계 ${t.rules.accuracy_inversion.value.toFixed(2)} vs P01 0.67 → ${p01.rules.accuracy_inversion.status}`);
});

// -----------------------------------------------------------------------------
test('⑤ labels.csv 없이 run-engine이 실행되고, engine.js·run-engine에 condition/labels 처리 코드가 없다', () => {
  // (1) 소스 검사 (주석 포함 전체 텍스트에서 검사)
  for (const f of ['src/engine.js', 'cli/run-engine.mjs', 'cli/svg.mjs', 'cli/io.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/condition/i.test(src), `${f}에 condition이 있음`);
    assert.ok(!/label/i.test(src), `${f}에 label이 있음`);
  }
  // (2) labels 파일이 없는 임시 폴더에서 실행
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-test-'));
  const cols = ['examinee_id', 'set_id', 'seat_id', 'item_id', 'answer', 'time_sec'];
  const recs = [];
  const ref = [];
  for (let i = 1; i <= 8; i += 1) recs.push(...makeSession(`P0${i}`, 'X', [20 + i, 30, 40, 55, 60, 70, 80, 90]));
  for (let i = 1; i <= 6; i += 1) ref.push(...makeSession(`R0${i}`, 'X', [10 + i, 25, 45, 50, 65, 75, 95, 120], [1, 1, 1, 2, 2, 1, 2, 1]));
  fs.writeFileSync(path.join(tmp, 'sample_synthetic_responses.csv'), toCSV(recs, cols));
  fs.writeFileSync(path.join(tmp, 'sample_synthetic_reference_responses.csv'), toCSV(ref, cols));
  fs.writeFileSync(path.join(tmp, 'sample_synthetic_answer_key.csv'), toCSV(makeKey('X', 8), ['set_id', 'item_id', 'correct_answer']));
  assert.ok(!fs.readdirSync(tmp).some((f) => /label/i.test(f)));

  const outDir = path.join(tmp, 'out');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'cli/run-engine.mjs'), '--data-dir', tmp, '--prefix', 'sample_synthetic_', '--out-dir', outDir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const f of ['session_scores.csv', 'thresholds.json', 'warnings.csv', 'dashboard.json', 'scatter.svg']) {
    assert.ok(fs.existsSync(path.join(outDir, f)), `${f} 없음`);
    assert.ok(fs.readFileSync(path.join(outDir, f), 'utf8').includes('합성 데이터(테스트용)'), `${f} 상단 표시 없음`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('    labels 파일 없음 → run-engine 종료 코드 0, 출력 5개 생성, 모두 합성 데이터 표시 있음');
});

// -----------------------------------------------------------------------------
test('⑥ time_sec 누락·0·음수(및 중복·정답표에 없는 문항)가 경고 목록에 기록된다', () => {
  const recs = makeSession('P01', 'X', [30, '', 0, -5, 40, 50, 60, 70, 80, 90]);
  recs.push({ ...recs[0], time_sec: 33 });                     // X1 중복
  recs.push({ ...recs[0], item_id: 'X99', time_sec: 20 });     // 정답표에 없는 문항
  const before = recs.length;
  const [m] = computeMetrics(recs, makeKey('X', 10), DEFAULT_CONFIG);
  const types = m.warnings.map((w) => `${w.type}:${w.item_id}`);
  for (const t of ['time_missing:X2', 'time_zero:X3', 'time_negative:X4', 'duplicate_item:X1', 'item_not_in_key:X99']) {
    assert.ok(types.includes(t), `${t} 경고 없음`);
  }
  assert.equal(recs.length, before);          // 입력 행을 지우지 않음
  assert.equal(m.n_rows, before);
  assert.equal(m.n_record_issues, 5);         // X1, X2, X3, X4, X99
  assert.equal(m.n_time_valid, 6);            // X5~X10
  const t = buildThresholds(refGroup(12), makeKey('X', 10), DEFAULT_CONFIG);
  const c = classifySession(m, t, DEFAULT_CONFIG);
  assert.ok(c.reasons.includes('기록 이상 5문항'));
  console.log(`    경고: ${types.join(', ')} / 사유: '기록 이상 ${m.n_record_issues}문항'`);
});

// -----------------------------------------------------------------------------
test('⑦ 시간 기록이 유효한 문항이 min_items보다 적으면 판단 보류', () => {
  // 규칙 3개에 모두 걸리는 답이지만 10문항 중 5문항 시간 누락 → 유효 5 < 6
  const recs = suspect('P01', ['', '', '', '', '', 50, 50, 45, 50, 45]);
  const [m] = computeMetrics(recs, makeKey('X', 10), DEFAULT_CONFIG);
  const th = buildThresholds(refGroup(12), makeKey('X', 10), DEFAULT_CONFIG, { aiLibrary: AI_LIB });
  const c6 = classifySession(m, th, DEFAULT_CONFIG);
  assert.equal(m.n_time_valid, 5);
  assert.equal(c6.stage, '판단 보류');
  const c5 = classifySession(m, th, { ...DEFAULT_CONFIG, min_items: 5 });
  assert.equal(c5.stage, '확인 필요');
  console.log(`    유효 5문항, min_items=6 → '${c6.summary}' / min_items=5 → '${c5.summary}'`);
});

// -----------------------------------------------------------------------------
test('⑧ src/engine.js가 Node 전용 모듈(fs, path, process)과 DOM을 쓰지 않는다', () => {
  for (const f of ['src/engine.js', 'src/csv.js']) {
    const code = codeOnly(path.join(ROOT, f));
    const imports = code.match(/^\s*import\s.*$/gm) || [];
    assert.deepEqual(imports, [], `${f}에 import 문이 있음: ${imports.join(' | ')}`);
    assert.ok(!/\brequire\s*\(/.test(code), `${f}에 require 사용`);
    assert.ok(!/\bimport\s*\(/.test(code), `${f}에 동적 import 사용`);
    for (const word of ['process', 'fs', 'path', 'Buffer', '__dirname', 'document', 'window']) {
      assert.ok(!new RegExp(`\\b${word}\\b`).test(code), `${f}에 ${word} 사용`);
    }
  }
  console.log('    engine.js, csv.js: import/require 없음, fs·path·process·Buffer·document·window 사용 없음');
});

// -----------------------------------------------------------------------------
// 추가 확인
test('추가: 판정 표현 금지어가 소스와 합성 데이터 결과에 없다', () => {
  const banned = /부정행위자|cheater|적발|확정|부정 확률/i;
  const files = [
    'src/engine.js', 'src/csv.js', 'cli/run-engine.mjs', 'cli/evaluate.mjs', 'cli/svg.mjs', 'cli/io.mjs', 'cli/make-sample-data.mjs',
  ];
  const resDir = path.join(ROOT, 'results/sample_synthetic');
  if (fs.existsSync(resDir)) for (const f of fs.readdirSync(resDir)) files.push(path.join('results/sample_synthetic', f));
  for (const f of files) assert.ok(!banned.test(fs.readFileSync(path.join(ROOT, f), 'utf8')), `${f}에 금지어`);
});

test('추가: evaluate는 엔진을 불러오지 않는다 (기준값 재계산 없음)', () => {
  const code = codeOnly(path.join(ROOT, 'cli/evaluate.mjs'));
  assert.ok(!/engine\.js/.test(code));
  assert.ok(!/buildThresholds|runEngine|computeMetrics/.test(code));
});

test('추가: (참고) AI 오답 일치 비율 - 틀린 문항 2개 미만이면 판단 불가, 아니면 일치/틀린 수', () => {
  const key = makeKey('X', 4);
  const lib = [
    { run_id: 'R1', set_id: 'X', item_id: 'X1', ai_answer: 3 },
    { run_id: 'R2', set_id: 'X', item_id: 'X1', ai_answer: 3 },
    { run_id: 'R3', set_id: 'X', item_id: 'X1', ai_answer: 4 },
    { run_id: 'R1', set_id: 'X', item_id: 'X2', ai_answer: 2 },
    { run_id: 'R1', set_id: 'X', item_id: 'X3', ai_answer: 1 },
  ];
  const recs = [
    ...makeSession('P01', 'X', [10, 20, 30, 40], [3, 5, 2, 1]), // 틀린 X1(3=AI 최다 오답), X2(5≠2), X3(2, AI 오답 없음)
    ...makeSession('P02', 'X', [10, 20, 30, 40], [3, 1, 1, 1]), // 틀린 문항 1개
  ];
  const r = aiAnswerMatch(recs, key, lib);
  assert.equal(r['P01|X'].text, '(참고) AI 오답 일치 1/3');
  assert.equal(r['P02|X'].status, '판단 불가');
});

test('추가: CSV 변환 - 따옴표·쉼표·주석 줄·BOM 처리', () => {
  const rows = [{ a: 'x,y', b: 'say "hi"', c: '' }, { a: '#1', b: 'z', c: '3' }];
  const text = toCSV(rows, ['a', 'b', 'c'], { notices: ['합성 데이터(테스트용)'], bom: true });
  assert.deepEqual(parseCSV(text), rows);
  assert.deepEqual(parseCSV('a,b\r\n1,\r\n\r\n'), [{ a: '1', b: '' }]);
});
