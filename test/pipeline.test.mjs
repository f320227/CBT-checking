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
import { buildReplay, stateAt, formatClock } from '../src/replay.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const config = JSON.parse(read('config.json'));
const { itemsBySet } = indexItems(JSON.parse(read('items/items.json')));
// 기준 그룹·정답표는 합성 데이터(테스트용). 실제 정답표는 저장소에 없음
const reference = parseCSV(read('data/sample_synthetic_reference_responses.csv'));
const answerKey = parseCSV(read('data/sample_synthetic_answer_key.csv'));

test('파이프라인: 10문항 1세션이 기록 → 엔진(확인 우선순위 점수) → 리플레이까지 끝까지 통과', () => {
  const aiLibrary = parseCSV(read('data/sample_synthetic_ai_library.csv'));
  const items = JSON.parse(read('data/sample_synthetic_items.json'));      // 합성 문항 배점 2·3·4
  const { itemsBySet: synSets } = indexItems(items);
  assert.equal(synSets.X.length, 10);
  // 기준 그룹(합성)·배점으로 정해지는 난이도와 AI 오답 문항을 먼저 확인
  const t = buildThresholds(reference, answerKey, config, { aiLibrary, items }).by_set.X;
  const correct = Object.fromEntries(answerKey.filter((k) => k.set_id === 'X').map((k) => [k.item_id, Number(k.correct_answer)]));
  const aiWrong = Object.fromEntries(t.ai_wrong_items.map((x) => [x.item_id, x.ai_answers[0]]));
  assert.ok(Object.keys(aiWrong).length >= 2, 'AI 오답 문항이 2개 이상 있어야 함');
  const wrongOther = (item) => [1, 2, 3, 4, 5].find((v) => v !== correct[item]);

  // 답: AI 오답 문항은 AI와 같은 오답, 쉬운 문항은 틀리고, 나머지는 맞힘 (정답률 6/10 = 합격선)
  // 시간: 문항마다 60초로 일정 → 전체 사용 트랙(D 시간 폭·E 난이도 시간 차·A 시간 일정함 등), ② AI 응답 일치는 참고로만
  const answers = {};
  for (const item of synSets.X) {
    if (aiWrong[item]) answers[item] = aiWrong[item];
    else if (t.difficulty.easy.includes(item)) answers[item] = wrongOther(item);
    else answers[item] = correct[item];
  }
  const dwell = 60000; // 문항마다 60초

  // (1) 응시 화면 기록 로직
  const clock = { t: 1_800_000_000_000 };
  const rec = new Recorder({ examinee_id: 'T01', seat_id: 'A-01', order: ['X'], itemsBySet: synSets, timeLimitMs: config.exam.time_limit_min * 60000, now: () => clock.t });
  rec.startPractice(); rec.selectPracticeOption(3); rec.endPractice();
  rec.startSet();
  synSets.X.forEach((item, i) => { clock.t += dwell / 2; rec.selectOption(answers[item]); clock.t += dwell / 2; if (i < 9) rec.next(); });
  rec.submitSet(); rec.setSelfReport('X', 'no'); rec.finish();
  const [respFile, evFile] = rec.exportFiles();
  const responses = parseCSV(respFile.text);
  const events = parseCSV(evFile.text);
  assert.equal(responses.length, 10);

  // (2) 엔진: 응시 기록 CSV를 그대로 넣음
  const out = runEngine({ records: responses, referenceRecords: reference, answerKey, aiLibrary, items, config });
  const s = out.sessions[0];
  assert.equal(s.n_correct, 6);
  assert.equal(s.rules.rule_time_constancy.status, '해당');
  assert.equal(s.rules.rule_ai_match.status, '해당');
  assert.equal(s.rules.rule_ai_match.points, 0);                                    // ② AI 응답 일치는 참고(0점)
  // 전체 사용 트랙 점수 = 그 트랙에서 해당한 규칙 점수의 합
  assert.equal(s.tracks.full.score, [...config.rules.tracks.full.axis, ...config.rules.tracks.full.bonus].reduce((t, r) => t + s.rules[r].points, 0));
  assert.equal(s.rules.rule_time_spread.status, '해당');                            // 문항마다 60초 → 시간 폭 0
  assert.equal(s.score, Math.max(s.tracks.full.score, s.tracks.selective.score)); // 두 트랙 중 높은 쪽
  assert.ok(s.score >= 50);
  assert.equal(s.stage, '확인 필요');

  // (3) 감독관 리플레이 계산: 판단 보류 → 단계 변화, 최종 = 엔진, 알림 없음
  const rp = buildReplay({ eventRows: events, referenceRecords: reference, answerKey, aiLibrary, items, config });
  const seq = rp.checkpoints.map((cp) => cp.states['T01|X']);
  assert.equal(seq[0].stage, '판단 보류');
  const firstOut = seq.findIndex((x) => x.stage !== '판단 보류');
  assert.equal(seq[firstOut].result.n_time_valid, config.min_items);
  const last = stateAt(rp, rp.durationMs).states['T01|X'];
  assert.equal(last.stage, s.stage);
  assert.equal(last.score, s.score);
  assert.ok(!('alerts' in rp));

  console.log(`    쉬움 ${t.difficulty.easy.join(',')} / 어려움 ${t.difficulty.hard.join(',')} / AI 오답 문항 ${Object.keys(aiWrong).join(',')}`);
  console.log(`    엔진: ${s.summary}`);
  for (const r of Object.values(s.rules)) console.log(`      ${r.short} ${r.name}: ${r.status} (+${r.points}) — ${r.text}`);
  console.log(`    리플레이 단계 변화: ${rp.transitions.map((x) => `${formatClock(x.t)} ${x.from ?? '시작'}→${x.to}`).join(' / ')} (알림 없음)`);
});
