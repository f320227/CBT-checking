// =============================================================================
// 화면 관련 테스트 ⑥⑦ + 금지 항목 검사
// 실행: node --test test/screens.test.mjs
// =============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Recorder, indexItems } from '../src/recorder.js';
import { parseCSV } from '../src/csv.js';
import { runEngine } from '../src/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const config = JSON.parse(read('config.json'));
const ITEMS = JSON.parse(read('items/items.json'));
const { itemsBySet } = indexItems(ITEMS); // 실제 문항 (세트당 문항 수는 items.json 기준)
const N = itemsBySet.X.length;
// 합성 데이터(테스트용)는 세트당 10문항짜리 합성 문항·정답표로 만들어져 있어, ⑥은 합성 문항으로 맞춰 실행
const SYN_ITEMS = JSON.parse(read('data/sample_synthetic_items.json'));

/** 가짜 시계로 응시 한 명을 끝까지 진행하고 responses CSV 텍스트를 돌려줌 */
function simulateExaminee(id, seat, order, timesBySet, answersBySet, sets = itemsBySet) {
  const clock = { t: 1_700_000_000_000 };
  const rec = new Recorder({ examinee_id: id, seat_id: seat, order, itemsBySet: sets, timeLimitMs: config.exam.time_limit_min * 60000, now: () => clock.t });
  rec.startPractice(); rec.endPractice();
  for (const setId of order) {
    rec.startSet();
    sets[setId].forEach((item, i) => {
      clock.t += Math.round(timesBySet[setId][i] * 0.5);
      if (answersBySet[setId][i]) rec.selectOption(answersBySet[setId][i]);
      clock.t += Math.round(timesBySet[setId][i] * 0.5);
      if (i < sets[setId].length - 1) rec.next();
    });
    rec.submitSet();
  }
  rec.setSelfReport(order[0], 'no'); rec.setSelfReport(order[1], 'no'); rec.finish();
  return rec.exportFiles();
}

test('⑥ 응시 화면이 만든 responses CSV를 runEngine에 그대로 넣으면 오류 없이 결과가 나온다', () => {
  const ref = parseCSV(read('data/sample_synthetic_reference_responses.csv'));
  const key = parseCSV(read('data/sample_synthetic_answer_key.csv'));
  // 3명: 시간 들쭉날쭉 / 시간 일정 / 미응답 포함
  const syn = indexItems(SYN_ITEMS).itemsBySet;
  const files = [
    simulateExaminee('P01', 'A-01', ['X', 'Y'],
      { X: [20000, 95000, 41000, 130000, 33000, 70000, 15000, 88000, 64000, 102000], Y: [25000, 60000, 110000, 45000, 30000, 90000, 22000, 75000, 51000, 140000] },
      { X: [1, 2, 3, 4, 5, 1, 2, 3, 4, 5], Y: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2] }, syn),
    simulateExaminee('P02', 'A-02', ['Y', 'X'],
      { X: [52000, 53000, 51000, 54000, 52500, 51500, 53500, 52000, 53000, 51000], Y: [50000, 51000, 52000, 50500, 51500, 50000, 52500, 51000, 50500, 52000] },
      { X: key.filter((k) => k.set_id === 'X').map((k) => Number(k.correct_answer)), Y: key.filter((k) => k.set_id === 'Y').map((k) => Number(k.correct_answer)) }, syn),
    simulateExaminee('P03', 'B-04', ['X', 'Y'],
      { X: [30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000, 110000, 120000], Y: [30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000, 110000, 120000] },
      { X: [1, null, 3, null, 5, 1, null, 3, null, 2], Y: [null, null, null, 4, 4, 4, 4, 4, 4, 4] }, syn),
  ];
  const responsesText = files.map((f) => f[0].text);
  const records = responsesText.flatMap((t) => parseCSV(t)); // 파일을 읽은 것과 똑같이 파싱
  const out = runEngine({ records, referenceRecords: ref, answerKey: key, items: SYN_ITEMS, config });
  assert.equal(out.sessions.length, 6);
  for (const s of out.sessions) {
    assert.ok(['확인 필요', '관찰', '정상 범위', '판단 보류'].includes(s.stage));
    assert.equal(s.n_time_valid, 10); // 합성 문항 세트당 10문항
    assert.equal(s.n_items_total, 10);
  }
  assert.equal(out.warnings.filter((w) => w.source === 'records' && w.type !== 'sample_insufficient').length, 0);
  const p03x = out.sessions.find((s) => s.session_id === 'P03|X');
  assert.equal(p03x.n_correct <= 5, true);
  console.log('    ' + out.sessions.map((s) => `${s.session_id}: ${s.summary}`).join(' / '));
});

test('⑦ index.html과 응시 화면 코드는 engine.js와 정답표를 불러오지 않는다', () => {
  const examFiles = ['index.html', 'src/exam-app.js', 'src/recorder.js', 'src/csv.js'];
  for (const f of examFiles) {
    const src = read(f);
    assert.ok(!/engine(\.js)?['"]/.test(src) && !/src\/engine/.test(src), `${f}가 engine을 불러옴`);
    assert.ok(!/answer_key|correct_answer|정답표\.csv/i.test(src.replace(/\/\/.*$/gm, '')), `${f}가 정답표를 다룸`);
    assert.ok(!/replay\.js|supervisor/.test(src), `${f}가 감독관 코드를 불러옴`);
  }
  // index.html(자동 생성)은 외부 스크립트 없이 csv.js → recorder.js → exam-app.js만 안에 담고 있음
  const html = read('index.html');
  assert.deepEqual([...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]), []);
  const bundled = JSON.parse(html.match(/포함된 모듈: (\[.*\])/)[1]);
  assert.deepEqual(bundled, ['src/csv.js', 'src/recorder.js', 'src/exam-app.js']);
  assert.ok(!/runEngine|correct_answer|answer_key|sample_synthetic/.test(html), 'index.html에 엔진·정답표·합성 데이터가 들어 있음');
  const inlineKeys = Object.keys(JSON.parse(html.match(/globalThis\.__PG_INLINE__ = (.*);$/m)[1]));
  assert.deepEqual(inlineKeys, ['config.json', 'items/items.json', 'items/practice.json']);
  const scripts = ['src/exam-app.js (인라인)'];
  const imports = [...read('src/exam-app.js').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['./recorder.js']);
  const recImports = [...read('src/recorder.js').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(recImports, ['./csv.js']);
  // 응시 화면이 불러오는 JSON 파일
  const fetched = [...read('src/exam-app.js').matchAll(/loadJSON\('([^']+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(fetched.sort(), ['config.json', 'items/items.json', 'items/practice.json']);
  // 문항 파일에 정답이 없음
  for (const it of ITEMS) assert.deepEqual(Object.keys(it).sort(), ['image', 'item_id', 'points', 'set_id']);
  console.log(`    index.html → ${scripts.join(', ')} → ${imports.join(', ')} → ${recImports.join(', ')} (engine·정답표 없음)`);
});

test('추가: 금지 항목 - 판정 표현, 조건 입력, 라벨 불러오기, 개인정보 입력칸, 외부 스크립트가 없다', () => {
  const screenFiles = ['index.html', 'supervisor.html', 'src/exam-app.js', 'src/recorder.js', 'src/supervisor-app.js', 'src/replay.js', 'styles/common.css', 'styles/exam.css', 'styles/supervisor.css'];
  for (const f of screenFiles) {
    const src = read(f);
    assert.ok(!/부정행위자|cheater|적발|확정|부정 확률|가능성\s*\d+\s*%/i.test(src), `${f}: 판정·확률 표현`);
    assert.ok(!/labels\.csv|self_report_help|\bcondition\b/i.test(src), `${f}: 라벨·조건 처리`);
    assert.ok(!/type="email"|type="tel"|type: 'email'|type: 'tel'/.test(src), `${f}: 개인정보 입력칸`);
    // 입력칸 이름(label)과 안내 글자(placeholder)에 개인정보 항목이 없는지
    const fieldTexts = [...src.matchAll(/el\('label', \{[^}]*\}, '([^']+)'\)|<label[^>]*>([^<]+)|placeholder[:=]\s*['"]([^'"]+)/g)].map((m) => m[1] || m[2] || m[3]);
    for (const t of fieldTexts) assert.ok(!/이름|학번|전화|이메일|실명/.test(t), `${f}: 입력칸 '${t}'`);
    assert.ok(!/<script[^>]+src="https?:|import .* from 'https?:|googletagmanager|analytics/i.test(src), `${f}: 외부 스크립트`);
  }
  // 응시 기록·이벤트 파일 열에 조건 정보가 없음
  const files = simulateExaminee('P09', 'C-02', ['X', 'Y'],
    { X: Array(N).fill(30000), Y: Array(N).fill(30000) }, { X: Array(N).fill(1), Y: Array(N).fill(1) });
  assert.equal(files[0].text.replace(/^﻿/, '').split('\n')[0], 'examinee_id,set_id,seat_id,item_id,answer,time_sec');
  assert.equal(files[1].text.replace(/^﻿/, '').split('\n')[0], 'examinee_id,set_id,seat_id,item_id,event_type,option,timestamp_ms');
  assert.equal(files[2].text.replace(/^﻿/, '').split('\n')[0], 'examinee_id,set_id,external_help');
});

test('추가: 감독관 화면은 엔진을 그대로 import하고 엔진 파일은 바뀌지 않았다', () => {
  assert.match(read('src/supervisor-app.js'), /from '\.\/engine\.js'/);
  assert.match(read('src/replay.js'), /from '\.\/engine\.js'/);
  // 감독관 화면의 입력칸은 파일 선택과 리플레이 진행 막대뿐 (기준값·가중치를 바꾸는 입력칸 없음)
  const inputs = [...read('templates/supervisor.html').matchAll(/<input[^>]*>/g)].map((m) => `${(m[0].match(/type="([^"]+)"/) || [])[1]}:${(m[0].match(/id="([^"]+)"/) || [])[1]}`);
  assert.deepEqual(inputs.sort(), ['file:f-ai', 'file:f-answer-key', 'file:f-events', 'file:f-reference', 'file:f-responses', 'range:replay-range']);
  assert.equal(fs.readFileSync(path.join(ROOT, 'data/answer_key.csv'), 'utf8').trim(), 'set_id,item_id,correct_answer'); // 빈 양식 유지
});

test('추가: 더블클릭용 index.html·supervisor.html이 src/·templates/의 최신 내용으로 만들어져 있다', async () => {
  const { buildAll } = await import('../cli/build-html.mjs');
  for (const [name, html] of Object.entries(buildAll())) {
    assert.equal(read(name), html, `${name}이 최신이 아닙니다. node cli/build-html.mjs를 실행하세요.`);
  }
  // 감독관 화면 안의 예비 사본은 config와 합성 데이터(테스트용)뿐 (실제 기록·정답표·라벨 없음)
  const keys = Object.keys(JSON.parse(read('supervisor.html').match(/globalThis\.__PG_INLINE__ = (.*);$/m)[1]));
  assert.ok(keys.every((k) => k === 'config.json' || k === 'items/items.json' || k.startsWith('data/sample_synthetic_')), keys.join(', '));
  assert.ok(!keys.some((k) => /labels/.test(k)));
});

test('추가: 최종 테스트 진행표(rehearsal.html)에는 AI 배정·정답 정보가 없다', () => {
  const html = read('rehearsal.html');
  assert.ok(!/ai_set|correct_answer|정답표 내용|AI 도움으로 푸는 세트/.test(html));
  // 실험 P01~P08(좌석 A-01~A-08), 기준 그룹 R21~R32, AI 풀이 AI11~AI13 개인 링크
  for (let i = 1; i <= 8; i += 1) assert.match(html, new RegExp(`id=P0${i}&amp;seat=A-0${i}`));
  assert.ok(!/id=P(09|1[0-9])&/.test(html), 'P09 이후 링크가 남아 있음');
  const ids = [...Array.from({ length: 8 }, (_, i) => `P${String(i + 1).padStart(2, '0')}`), ...Array.from({ length: 12 }, (_, i) => `R${21 + i}`), 'AI11', 'AI12', 'AI13'];
  for (const id of ids) assert.match(html, new RegExp(`id=${id}&`));
  // 링크의 좌석 번호는 응시 화면 형식(A-01)과 맞아야 함
  for (const m of html.matchAll(/seat=([^"&<]+)/g)) assert.match(m[1], /^[A-Z]-[0-9]{2}$/);
  assert.ok(!/<script[^>]+src=/.test(html));
});
