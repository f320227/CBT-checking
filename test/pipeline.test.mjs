// =============================================================================
// 처음부터 끝까지 테스트 (문항 10개 기준, 합성 데이터 1세션)
//   응시 화면 기록 로직(Recorder) → 응시 기록·이벤트 CSV → 엔진(runEngine) → 감독관 리플레이 계산(buildReplay)
// 실행: node --test test/pipeline.test.mjs
// =============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Recorder, indexItems } from '../src/recorder.js';
import { parseCSV } from '../src/csv.js';
import { runEngine } from '../src/engine.js';
import { buildReplay, stateAt, alertsUntil, formatClock } from '../src/replay.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const config = JSON.parse(read('config.json'));
const { itemsBySet } = indexItems(JSON.parse(read('items/items.json')));
// 기준 그룹·정답표는 합성 데이터(테스트용). 실제 정답표는 저장소에 없음
const reference = parseCSV(read('data/sample_synthetic_reference_responses.csv'));
const answerKey = parseCSV(read('data/sample_synthetic_answer_key.csv'));

test('파이프라인: 10문항 1세션이 기록 → 엔진 → 리플레이까지 끝까지 통과', () => {
  assert.equal(itemsBySet.X.length, 10);
  const correct = Object.fromEntries(answerKey.filter((k) => k.set_id === 'X').map((k) => [k.item_id, Number(k.correct_answer)]));

  // (1) 응시 화면 기록 로직: 세트 X 한 세션. 문항마다 64~66초로 거의 일정하게, 모두 정답, X03은 재방문
  const clock = { t: 1_800_000_000_000 };
  const rec = new Recorder({
    examinee_id: 'T01', seat_id: 'A-01', order: ['X'], itemsBySet,
    timeLimitMs: config.exam.time_limit_min * 60000, now: () => clock.t,
  });
  rec.startPractice(); rec.selectPracticeOption(3); rec.endPractice();
  rec.startSet();
  const dwell = [65000, 64000, 30000, 66000, 65500, 64500, 65000, 66000, 64000, 65000];
  itemsBySet.X.forEach((item, i) => {
    clock.t += Math.round(dwell[i] / 2);
    rec.selectOption(correct[item]);
    clock.t += dwell[i] - Math.round(dwell[i] / 2);
    if (i < 9) rec.next();
  });
  rec.goTo(2); clock.t += 35000; rec.goTo(9); clock.t += 1000; // X03 재방문 35초 → X03 합계 65초
  rec.submitSet();
  rec.setSelfReport('X', 'no'); rec.finish();
  const [respFile, evFile] = rec.exportFiles();
  const responses = parseCSV(respFile.text);
  const events = parseCSV(evFile.text);
  assert.equal(responses.length, 10);
  assert.equal(responses.find((r) => r.item_id === 'X03').time_sec, '65.000');
  assert.equal(responses.find((r) => r.item_id === 'X10').time_sec, '66.000'); // 65 + 마지막 1초

  // (2) 엔진: 응시 기록 CSV를 그대로 넣음
  const out = runEngine({ records: responses, referenceRecords: reference, answerKey, config });
  assert.equal(out.sessions.length, 1);
  const s = out.sessions[0];
  assert.equal(s.session_id, 'T01|X');
  assert.equal(s.n_items_total, 10);
  assert.equal(s.n_time_valid, 10);
  assert.equal(s.B, 1);
  for (const m of ['A', 'B', 'C']) {
    const th = s.thresholds_used[m];
    const hit = m === 'A' ? s[m] < th : s[m] > th;
    assert.equal(s.flags[m], hit ? '해당' : '비해당', `지표 ${m}`);
  }
  assert.equal(s.stage, '확인 필요');

  // (3) 감독관 리플레이 계산: 같은 세션의 이벤트로
  const rp = buildReplay({ eventRows: events, referenceRecords: reference, answerKey, config });
  const seq = rp.checkpoints.map((cp) => ({ t: cp.t, st: cp.states['T01|X'] }));
  assert.equal(seq[0].st.stage, '판단 보류');
  const firstOut = seq.findIndex((x) => x.st.stage !== '판단 보류');
  assert.equal(seq[firstOut].st.result.n_time_valid, config.min_items); // 6문항이 끝난 순간
  assert.ok(seq.slice(firstOut).every((x) => x.st.stage !== '판단 보류'));
  const last = stateAt(rp, rp.durationMs).states['T01|X'];
  assert.equal(last.stage, s.stage);                 // 리플레이 최종 = 엔진 결과
  assert.equal(last.result.A.toFixed(6), s.A.toFixed(6));
  assert.equal(last.result.C.toFixed(6), s.C.toFixed(6));
  const alerts = alertsUntil(rp, rp.durationMs);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].text, '좌석 A-01 확인 필요 · 해당 3/3');

  const path_ = rp.transitions.map((x) => `${formatClock(x.t)} ${x.from ?? '시작'}→${x.to}`).join(' / ');
  console.log(`    엔진: A ${s.A.toFixed(3)} (기준 ${s.thresholds_used.A.toFixed(3)} 미만), B ${s.B.toFixed(3)} (기준 ${s.thresholds_used.B.toFixed(3)} 초과), C ${s.C.toFixed(1)}초 (기준 ${s.thresholds_used.C.toFixed(1)}초 초과) → ${s.summary}`);
  console.log(`    리플레이 단계 변화: ${path_}`);
  console.log(`    알림: [${formatClock(alerts[0].t)}] ${alerts[0].text}`);
});
