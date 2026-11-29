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
import { runEngine, buildThresholds } from '../src/engine.js';
import { buildReplay, stateAt, alertsUntil, formatClock } from '../src/replay.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const config = JSON.parse(read('config.json'));
const { itemsBySet } = indexItems(JSON.parse(read('items/items.json')));
// 기준 그룹·정답표는 합성 데이터(테스트용). 실제 정답표는 저장소에 없음
const reference = parseCSV(read('data/sample_synthetic_reference_responses.csv'));
const answerKey = parseCSV(read('data/sample_synthetic_answer_key.csv'));

test('파이프라인: 10문항 1세션이 기록 → 엔진(규칙 점수) → 리플레이까지 끝까지 통과', () => {
  assert.equal(itemsBySet.X.length, 10);
  const aiLibrary = parseCSV(read('data/sample_synthetic_ai_library.csv'));
  // 기준 그룹(합성)으로 정해지는 난이도와 'AI가 자주 틀리는 문항'을 먼저 확인
  const t = buildThresholds(reference, answerKey, config, { aiLibrary }).by_set.X;
  const correct = Object.fromEntries(answerKey.filter((k) => k.set_id === 'X').map((k) => [k.item_id, Number(k.correct_answer)]));
  const aiWrong = Object.fromEntries(t.ai_error_items.map((x) => [x.item_id, x.top_wrong[0]]));
  assert.ok(Object.keys(aiWrong).length >= 2, 'AI가 자주 틀리는 문항이 2개 이상 있어야 함');
  const wrongOther = (item, avoid) => [1, 2, 3, 4, 5].find((v) => v !== correct[item] && v !== avoid);

  // 답 만들기: AI가 자주 틀리는 문항은 AI 오답, 쉬운 문항은 틀리고, 나머지는 맞힘 → 규칙 1·2
  const answers = {};
  for (const item of itemsBySet.X) {
    if (aiWrong[item]) answers[item] = aiWrong[item];
    else if (t.difficulty.easy.includes(item)) answers[item] = wrongOther(item);
    else answers[item] = correct[item];
  }
  // 시간: 중간 문항 60초, 어려운 문항 40초(중간보다 빠름) → 규칙 3, 쉬운 문항 60초
  const dwell = Object.fromEntries(itemsBySet.X.map((item) => [item, t.difficulty.hard.includes(item) ? 40000 : 60000]));

  // (1) 응시 화면 기록 로직
  const clock = { t: 1_800_000_000_000 };
  const rec = new Recorder({ examinee_id: 'T01', seat_id: 'A-01', order: ['X'], itemsBySet, timeLimitMs: config.exam.time_limit_min * 60000, now: () => clock.t });
  rec.startPractice(); rec.selectPracticeOption(3); rec.endPractice();
  rec.startSet();
  itemsBySet.X.forEach((item, i) => {
    clock.t += dwell[item] / 2; rec.selectOption(answers[item]); clock.t += dwell[item] / 2;
    if (i < 9) rec.next();
  });
  rec.submitSet(); rec.setSelfReport('X', 'no'); rec.finish();
  const [respFile, evFile] = rec.exportFiles();
  const responses = parseCSV(respFile.text);
  const events = parseCSV(evFile.text);
  assert.equal(responses.length, 10);

  // (2) 엔진: 응시 기록 CSV를 그대로 넣음
  const out = runEngine({ records: responses, referenceRecords: reference, answerKey, aiLibrary, config });
  const s = out.sessions[0];
  assert.equal(s.session_id, 'T01|X');
  assert.equal(s.rules.accuracy_inversion.status, '해당');
  assert.equal(s.rules.ai_wrong_match.status, '해당');
  assert.ok(s.score >= config.rules.display_threshold);
  assert.equal(s.stage, '확인 필요');
  // 규칙 하나만으로는 표시 기준을 넘지 않음
  for (const r of Object.keys(config.rules.weights)) assert.ok(config.rules.weights[r] < config.rules.display_threshold);

  // (3) 감독관 리플레이 계산
  const rp = buildReplay({ eventRows: events, referenceRecords: reference, answerKey, aiLibrary, config });
  const seq = rp.checkpoints.map((cp) => cp.states['T01|X']);
  assert.equal(seq[0].stage, '판단 보류');
  const firstOut = seq.findIndex((x) => x.stage !== '판단 보류');
  assert.equal(seq[firstOut].result.n_time_valid, config.min_items);
  const last = stateAt(rp, rp.durationMs).states['T01|X'];
  assert.equal(last.stage, s.stage);
  assert.equal(last.score, s.score);
  const alerts = alertsUntil(rp, rp.durationMs);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].text, `좌석 A-01 확인 필요 · 점수 ${s.score}`);

  console.log(`    쉬움 ${t.difficulty.easy.join(',')} / 어려움 ${t.difficulty.hard.join(',')} / AI가 자주 틀리는 문항 ${Object.keys(aiWrong).join(',')}`);
  console.log(`    엔진: ${s.summary}`);
  for (const r of Object.values(s.rules)) console.log(`      ${r.name}: ${r.status} (+${r.points}) — ${r.text}`);
  console.log(`    리플레이 단계 변화: ${rp.transitions.map((x) => `${formatClock(x.t)} ${x.from ?? '시작'}→${x.to}`).join(' / ')} | 알림: ${alerts[0].text}`);
});
