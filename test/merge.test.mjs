// =============================================================================
// 응시 파일 정리(src/merge.js, cli/merge-results.mjs) 테스트
// 응시 화면 기록기로 만든 파일 → 정리 → run-engine → evaluate까지 실제로 실행
// 실행: node --test test/merge.test.mjs
// =============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Recorder, indexItems } from '../src/recorder.js';
import { parseCSV, toCSV } from '../src/csv.js';
import { mergeFiles, examLinks, roleOf, buildAiLibrary } from '../src/merge.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const config = JSON.parse(read('config.json'));
const { itemsBySet } = indexItems(JSON.parse(read('items/items.json')));
const N = itemsBySet.X.length; // 세트당 문항 수 (items.json 기준)

/** 응시 화면 기록기로 한 명의 파일 3개 만들기 */
function examinee(id, seat, order, help = { X: 'no', Y: 'no' }, secPerItem = 30) {
  const clock = { t: 1_800_000_000_000 };
  const rec = new Recorder({ examinee_id: id, seat_id: seat, order, itemsBySet, timeLimitMs: 25 * 60000, now: () => clock.t });
  rec.startPractice(); rec.endPractice();
  for (const setId of order) {
    rec.startSet();
    itemsBySet[setId].forEach((_, i) => { clock.t += (secPerItem + i * 3) * 1000; rec.selectOption((i % 5) + 1); if (i < itemsBySet[setId].length - 1) rec.next(); });
    rec.submitSet();
  }
  for (const s of order) rec.setSelfReport(s, help[s]);
  rec.finish();
  return rec.exportFiles();
}

function fixture() {
  const files = [
    ...examinee('P01', 'A-01', ['X', 'Y']), ...examinee('P02', 'A-02', ['Y', 'X']),
    ...examinee('R01', 'B-01', ['X', 'Y']), ...examinee('R02', 'B-02', ['Y', 'X'], { X: 'no', Y: 'yes' }),
    ...examinee('T01', 'C-01', ['X', 'Y']), ...examinee('Z01', 'C-02', ['X', 'Y']),
  ];
  const assignment = toCSV([
    { examinee_id: 'P01', seat_id: 'A-01', order: 'XY', ai_set: 'Y' },
    { examinee_id: 'P02', seat_id: 'A-02', order: 'XY', ai_set: 'X' }, // 일부러 실제 순서(YX)와 다르게
    { examinee_id: 'P03', seat_id: 'A-03', order: 'YX', ai_set: 'X' }, // 응시 기록 없음
  ], ['examinee_id', 'seat_id', 'order', 'ai_set']);
  files.push({ name: 'assignment.csv', text: assignment });
  return files;
}

test('정리: P는 실험, R은 기준(자기보고 yes 세션 제외), T는 따로, 그 밖은 경고', () => {
  const files = fixture();
  files.push({ name: 'P01_responses (1).csv', text: files[0].text });            // 같은 파일을 두 번
  const changed = files[0].text.replace(',A-01,X01,1,', ',A-01,X01,2,');
  files.push({ name: 'P01_responses_다른본.csv', text: changed });                // 같은 세션, 다른 내용
  files.push({ name: 'memo.csv', text: 'a,b\n1,2\n' });                          // 모르는 형식
  const { outputs, summary, warnings } = mergeFiles(files, config);

  const resp = parseCSV(outputs['responses.csv']);
  assert.deepEqual([...new Set(resp.map((r) => r.examinee_id))], ['P01', 'P02']);
  assert.equal(resp.length, 4 * N);
  assert.equal(resp.find((r) => r.examinee_id === 'P01' && r.item_id === 'X01').answer, '1'); // 충돌한 다른 본은 쓰지 않음
  const ref = parseCSV(outputs['reference_responses.csv']);
  assert.deepEqual([...new Set(ref.map((r) => `${r.examinee_id}|${r.set_id}`))].sort(), ['R01|X', 'R01|Y', 'R02|X']); // R02|Y(도움 받음) 제외
  assert.equal(parseCSV(outputs['app_check_responses.csv']).length, 2 * N);
  assert.ok(!outputs['responses.csv'].includes('T01') && !outputs['reference_responses.csv'].includes('T01'));
  assert.ok(!Object.values(outputs).some((t) => t.includes('Z01')));

  const labels = parseCSV(outputs['labels.csv']);
  assert.deepEqual(labels.map((l) => `${l.examinee_id}|${l.set_id}|${l.condition}|${l.self_report_help}`),
    ['P01|X|normal|no', 'P01|Y|ai|no', 'P02|Y|normal|no', 'P02|X|ai|no']);

  const has = (re) => assert.ok(warnings.some((w) => re.test(w)), `경고 없음: ${re}`);
  has(/P01_responses \(1\)\.csv: .*내용이 같아 한 번만/);
  has(/P01_responses_다른본\.csv: 세션 P01\|X.*충돌/);
  has(/memo\.csv: 알 수 없는 형식/);
  has(/R02\|Y/);
  has(/Z01/);
  has(/P02: 배정표 순서 XY와 실제로 푼 순서 YX가 다름/);
  has(/배정표에는 있지만 응시 기록이 없는 응시자: P03/);
  has(/세트 X 기준 세션 2개/);
  assert.equal(summary.reference_sessions_used, 3);
  console.log(`    실험 ${summary.experiment_sessions}세션, 기준 ${summary.reference_sessions_used}세션(제외 ${summary.reference_sessions_excluded}), 점검용 ${summary.app_check_sessions}세션, 경고 ${warnings.length}건`);
});

test('정리: 합성 데이터 표시가 있는 입력이면 출력에도 표시', () => {
  const files = fixture();
  files[0] = { ...files[0], text: '# 합성 데이터(테스트용)\n' + files[0].text.replace(/^﻿/, '') };
  const { outputs, synthetic } = mergeFiles(files, config);
  assert.equal(synthetic, true);
  assert.ok(Object.values(outputs).every((t) => t.includes('합성 데이터(테스트용)')));
});

test('응시 링크: 배정표로 만들고 AI 세트는 링크에 넣지 않음', () => {
  const links = examLinks([{ examinee_id: 'p01', seat_id: 'a-01', order: 'xy', ai_set: 'Y' }], 'https://f320227.github.io/CBT-checking/supervisor.html?x=1');
  assert.equal(links[0].url, 'https://f320227.github.io/CBT-checking/index.html?order=XY&id=P01&seat=A-01');
  assert.ok(!/ai|Y$/.test(links[0].url.split('?')[1].replace('order=XY', '')));
  assert.equal(roleOf('r12'), 'reference');
});

test('끝까지: 응시자별 파일 → merge-results → run-engine → evaluate (명령줄, Windows .bat과 같은 순서)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-merge-'));
  const inDir = path.join(tmp, 'collected');
  fs.mkdirSync(inDir);
  const files = [];
  // 기준 그룹 R01~R06 (세트당 6세션), 실험 P01~P04, 앱 점검 T01
  for (let i = 1; i <= 6; i += 1) files.push(...examinee(`R0${i}`, `D-0${i % 5 + 1}`, i % 2 ? ['X', 'Y'] : ['Y', 'X'], { X: 'no', Y: 'no' }, 20 + i * 4));
  for (let i = 1; i <= 4; i += 1) files.push(...examinee(`P0${i}`, `A-0${i}`, i % 2 ? ['X', 'Y'] : ['Y', 'X'], { X: 'no', Y: 'no' }, 25 + i));
  files.push(...examinee('T01', 'C-01', ['X', 'Y']));
  for (const f of files) fs.writeFileSync(path.join(inDir, f.name), f.text);
  fs.writeFileSync(path.join(inDir, 'assignment.csv'), 'examinee_id,seat_id,order,ai_set\nP01,A-01,XY,Y\nP02,A-02,YX,X\nP03,A-03,XY,X\nP04,A-04,YX,Y\n');
  const key = toCSV(Object.entries(itemsBySet).flatMap(([s, ids]) => ids.map((id, i) => ({ set_id: s, item_id: id, correct_answer: (i % 5) + 1 }))), ['set_id', 'item_id', 'correct_answer']);
  const dataDir = path.join(tmp, 'private');
  const node = (args) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });

  const m = node(['cli/merge-results.mjs', '--in', inDir, '--out', dataDir]);
  assert.equal(m.status, 0, m.stderr);
  fs.writeFileSync(path.join(dataDir, 'answer_key.csv'), key); // 정답표는 진행자가 직접 넣음
  for (const f of ['responses.csv', 'reference_responses.csv', 'labels.csv', 'app_check_responses.csv', 'merge_report.txt']) assert.ok(fs.existsSync(path.join(dataDir, f)), f);
  const r = node(['cli/run-engine.mjs', '--data-dir', dataDir, '--out-dir', path.join(tmp, 'results')]);
  assert.equal(r.status, 0, r.stderr);
  const scores = parseCSV(fs.readFileSync(path.join(tmp, 'results', 'session_scores.csv'), 'utf8'));
  assert.equal(scores.length, 8);                       // P01~P04 × 2세트 (T01 없음)
  assert.ok(scores.every((s) => s.examinee_id.startsWith('P')));
  assert.equal(scores[0].n_reference_sessions, '12');  // 평행 문항 가정(reference_pooling): 세트 X 6 + Y 6
  const e = node(['cli/evaluate.mjs', '--results-dir', path.join(tmp, 'results'), '--labels', path.join(dataDir, 'labels.csv')]);
  assert.equal(e.status, 0, e.stderr);
  const md = fs.readFileSync(path.join(tmp, 'results', 'evaluation.md'), 'utf8');
  assert.match(md, new RegExp(`탐지율 \\| '확인 필요'\\(${config.rules.stage_cuts.check}점 이상\\)인 ai 세션 수 / 전체 ai 세션 수 \\| \\d+/4`));
  assert.ok(!md.includes('합성 데이터(테스트용)'));     // 실제 형식 입력에는 합성 표시가 붙지 않음
  console.log(`    merge → run-engine(${scores.length}세션, 기준 ${scores[0].n_reference_sessions}세션) → evaluate 완료`);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('추가: 이름을 바꾼 합성 데이터도 run-engine 결과에 합성 표시가 붙음', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-syn-'));
  for (const [from, to] of [['sample_synthetic_responses.csv', 'x_responses.csv'], ['sample_synthetic_reference_responses.csv', 'x_reference_responses.csv'], ['sample_synthetic_answer_key.csv', 'x_answer_key.csv']]) {
    fs.copyFileSync(path.join(ROOT, 'data', from), path.join(tmp, to));
  }
  const r = spawnSync(process.execPath, ['cli/run-engine.mjs', '--data-dir', tmp, '--prefix', 'x_', '--out-dir', path.join(tmp, 'out')], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.readFileSync(path.join(tmp, 'out', 'session_scores.csv'), 'utf8').includes('합성 데이터(테스트용)'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('추가: 조건표를 다루는 진행자 도구는 응시·감독관 화면과 분리됨', () => {
  for (const f of ['src/exam-app.js', 'src/supervisor-app.js', 'src/replay.js', 'src/engine.js', 'src/recorder.js']) {
    assert.ok(!/merge\.js|tools-app/.test(read(f)), `${f}가 진행자 도구를 불러옴`);
  }
  assert.ok(!/engine\.js/.test(read('src/tools-app.js')) && !/engine\.js/.test(read('src/merge.js')), '진행자 도구가 엔진을 불러옴');
  const tools = read('tools.html');
  assert.deepEqual(JSON.parse(tools.match(/포함된 모듈: (\[.*\])/)[1]), ['src/csv.js', 'src/recorder.js', 'src/merge.js', 'src/tools-app.js']);
  for (const f of ['tools.html', 'src/merge.js', 'src/tools-app.js']) assert.ok(!/부정행위자|cheater|적발|확정|부정 확률/i.test(read(f)), f);
});

test('리허설 모드: T 기록을 실험처럼 정리하고 조건표도 만들되, 앱 점검용 표시를 붙임 → run-engine 결과에도 표시', () => {
  const files = [...examinee('T11', 'A-01', ['X', 'Y']), ...examinee('T12', 'A-02', ['Y', 'X'], { X: 'yes', Y: 'no' })];
  files.push({ name: 'assignment.csv', text: 'examinee_id,seat_id,order,ai_set\nT11,A-01,XY,Y\nT12,A-02,YX,X\n' });
  const normal = mergeFiles(files, config);
  assert.equal(normal.outputs['responses.csv'], undefined);           // 기본: T는 실험에 안 들어감
  const r = mergeFiles(files, config, { rehearsal: true });
  assert.equal(parseCSV(r.outputs['responses.csv']).length, 4 * N);
  assert.deepEqual(parseCSV(r.outputs['labels.csv']).map((l) => `${l.examinee_id}|${l.set_id}|${l.condition}`), ['T11|X|normal', 'T11|Y|ai', 'T12|Y|normal', 'T12|X|ai']);
  assert.ok(r.outputs['responses.csv'].includes('앱 점검용 기록(리허설)'));
  assert.match(r.warnings[0], /리허설 모드/);
  // run-engine 결과 맨 위에도 앱 점검용 표시
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-reh-'));
  fs.writeFileSync(path.join(tmp, 'responses.csv'), r.outputs['responses.csv']);
  fs.copyFileSync(path.join(ROOT, 'data/sample_synthetic_reference_responses.csv'), path.join(tmp, 'reference_responses.csv'));
  fs.copyFileSync(path.join(ROOT, 'data/sample_synthetic_answer_key.csv'), path.join(tmp, 'answer_key.csv'));
  const run = spawnSync(process.execPath, ['cli/run-engine.mjs', '--data-dir', tmp, '--out-dir', path.join(tmp, 'out')], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const head = fs.readFileSync(path.join(tmp, 'out', 'session_scores.csv'), 'utf8').split('\n').slice(0, 3).join('\n');
  assert.match(head, /앱 점검용 기록\(T11, T12\) 포함/);
  assert.match(head, /합성 데이터\(테스트용\)/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('AI 풀이 라이브러리: AI01… 기록은 ai_library.csv로만 저장되고 실험·기준 그룹에 섞이지 않음', () => {
  const files = [
    ...examinee('P01', 'A-01', ['X', 'Y']), ...examinee('R01', 'B-01', ['X', 'Y']),
    ...examinee('AI01', 'C-01', ['X', 'Y']), ...examinee('AI02', 'C-02', ['Y', 'X']),
  ];
  assert.equal(roleOf('AI01'), 'ai_library');
  const { outputs, summary, warnings } = mergeFiles(files, config, { aiName: 'ChatGPT', inputMethod: 'camera_phone_earphone' });
  const lib = parseCSV(outputs['ai_library.csv']);
  assert.deepEqual(Object.keys(lib[0]), ['run_id', 'ai_name', 'input_method', 'set_id', 'item_id', 'ai_answer', 'time_sec']);
  assert.equal(lib.length, 4 * N);                                  // 2명 × 2세트 × 세트당 문항 수
  assert.deepEqual([...new Set(lib.map((r) => r.run_id))].sort(), ['AI01-X', 'AI01-Y', 'AI02-X', 'AI02-Y']);
  assert.ok(lib.every((r) => r.ai_name === 'ChatGPT' && r.input_method === 'camera_phone_earphone'));
  for (const f of ['responses.csv', 'reference_responses.csv', 'events.csv', 'selfreport.csv']) assert.ok(!outputs[f].includes('AI0'), `${f}에 AI 기록이 섞임`);
  assert.deepEqual(summary.ai_library_runs, { X: 2, Y: 2 });
  assert.ok(warnings.some((w) => /AI 풀이 라이브러리 세트 X: 실행 2회/.test(w)));
  // 이름·입력 방식을 비우면 경고
  assert.ok(mergeFiles(files, config).warnings.some((w) => /ai_name 또는 input_method/.test(w)));
  console.log(`    ai_library.csv ${lib.length}행, 실행 ${JSON.stringify(summary.ai_library_runs)}, 실험·기준 그룹 파일에 AI 기록 없음`);
});

test('추가: 한 세트(X)만 푼 시험 — 배정표 ai_set 빈칸은 AI 안 씀(normal), 순서 X는 경고 없음', () => {
  const files = [
    ...examinee('P01', 'A-01', ['X'], { X: 'yes' }), ...examinee('P02', 'A-02', ['X']),
    ...examinee('P03', 'A-03', ['X']), ...examinee('P04', 'A-04', ['X']),
  ];
  files.push({ name: 'assignment.csv', text: toCSV([
    { examinee_id: 'P01', seat_id: 'A-01', order: 'X', ai_set: 'X' },
    { examinee_id: 'P02', seat_id: 'A-02', order: 'X', ai_set: '' },
    { examinee_id: 'P03', seat_id: 'A-03', order: 'X', ai_set: '-' },
    { examinee_id: 'P04', seat_id: 'A-04', order: 'X', ai_set: 'none' },
  ], ['examinee_id', 'seat_id', 'order', 'ai_set']) });
  const { outputs, warnings } = mergeFiles(files, config);
  assert.equal(parseCSV(outputs['responses.csv']).length, 4 * N);
  const labels = parseCSV(outputs['labels.csv']);
  assert.deepEqual(labels.map((l) => `${l.examinee_id}|${l.set_id}|${l.condition}|${l.self_report_help}`),
    ['P01|X|ai|yes', 'P02|X|normal|no', 'P03|X|normal|no', 'P04|X|normal|no']);
  assert.ok(!warnings.some((w) => /ai_set 값이 잘못됨|순서/.test(w)), warnings.join('\n'));
});

test('추가: AI 풀이 라이브러리 만들기 — P 번호로 푼 AI 기록도 ai_library.csv로, 예전 라이브러리는 이어 붙이고 자기보고 no는 경고', () => {
  const p2 = examinee('P02', 'A-02', ['X'], { X: 'yes' });
  const p3 = examinee('P03', 'A-03', ['X'], { X: 'no' });
  const opt = { aiName: 'ChatGPT', inputMethod: 'camera_phone_earphone' };
  const first = buildAiLibrary([...p2], opt);
  assert.deepEqual(first.summary.runs, ['P02-X']);
  assert.equal(first.rows.length, N);
  // 예전 라이브러리 + 새 기록(같은 P02 파일을 또 골라도 한 번만) + 자기보고 + 이벤트(쓰지 않음)
  const files = [{ name: 'ai_library.csv', text: first.csv }, ...p2, ...p3];
  const { csv, rows, summary, warnings } = buildAiLibrary(files, opt);
  const lib = parseCSV(csv);
  assert.deepEqual(Object.keys(lib[0]), ['run_id', 'ai_name', 'input_method', 'set_id', 'item_id', 'ai_answer', 'time_sec']);
  assert.deepEqual(summary.runs, ['P02-X', 'P03-X']);
  assert.equal(rows.length, 2 * N);
  assert.deepEqual(summary.runs_by_set, { X: 2 });
  // 시간 값은 원래 기록 그대로
  const orig = parseCSV(p3.find((f) => f.name.endsWith('_responses.csv')).text);
  assert.deepEqual(lib.filter((r) => r.run_id === 'P03-X').map((r) => r.time_sec), orig.map((r) => r.time_sec));
  assert.ok(warnings.some((w) => /P03-X: 자기보고가 '도움 받음'이 아님/.test(w)));
  assert.ok(warnings.some((w) => /세트 X: 실행 2회/.test(w)));
  assert.ok(!warnings.some((w) => /P02-X/.test(w)), warnings.join('\n'));
  assert.ok(summary.files.some((f) => /events/.test(f.kind) && /쓰지 않음/.test(f.kind)));
  // 이름을 비우면 경고
  assert.ok(buildAiLibrary(p2).warnings.some((w) => /AI 이름 또는 입력 방식/.test(w)));
});
