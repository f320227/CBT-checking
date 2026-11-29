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
  computeMetrics, buildThresholds, classifySession, aiAnswerMatch, DEFAULT_CONFIG,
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
  const items = makeKey('X', 10).map((k, i) => ({ set_id: 'X', item_id: k.item_id, points: i < 2 ? 2 : i < 7 ? 3 : 4 }));
  const ref = [];
  for (let i = 0; i < 6; i += 1) ref.push(...makeSession(`R0${i}`, 'X', [10, 11, 40, 41, 42, 43, 44, 80 + i, 81, 82]));
  const t = buildThresholds(ref, makeKey('X', 10), DEFAULT_CONFIG, { items });
  const c = classifySession(m, t, DEFAULT_CONFIG);
  assert.ok(c.reasons.includes('기록 이상 5문항'));
  console.log(`    경고: ${types.join(', ')} / 사유: '기록 이상 ${m.n_record_issues}문항'`);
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
