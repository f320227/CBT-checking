// =============================================================================
// 리플레이 계산(src/replay.js) 테스트 ⑧
// 실행: node --test test/replay.test.mjs
// =============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReplay, buildTimelines, recordsAt, stateAt, alertsUntil, formatClock } from '../src/replay.js';
import { Recorder, indexItems } from '../src/recorder.js';
import { parseCSV } from '../src/csv.js';
import { runEngine } from '../src/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const csv = (f) => parseCSV(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const reference = csv('sample_synthetic_reference_responses.csv');
const answerKey = csv('sample_synthetic_answer_key.csv');
const aiLibrary = csv('sample_synthetic_ai_library.csv');
const events = csv('sample_synthetic_events.csv');

test('⑧ 합성 데이터 리플레이: 판단 보류 → 단계 변화 순서가 맞다', () => {
  const rp = buildReplay({ eventRows: events, referenceRecords: reference, answerKey, aiLibrary, config });
  assert.equal(rp.timelines.length, 20);

  // 0초: 모든 세션이 판단 보류
  const s0 = stateAt(rp, 0).states;
  assert.ok(Object.values(s0).every((s) => s.stage === '판단 보류'));

  for (const tl of rp.timelines) {
    const seq = rp.checkpoints.map((cp) => ({ t: cp.t, st: cp.states[tl.session_id] }));
    const firstOut = seq.findIndex((x) => x.st.stage !== '판단 보류');
    if (firstOut === -1) continue; // 끝까지 판단 보류인 세션 (시간 기록 유효 문항 < 6)
    // 판단 보류를 벗어나는 시점 = 끝난 문항이 min_items(6)에 도달한 시점
    assert.ok(seq[firstOut].st.result.n_time_valid >= config.min_items, `${tl.session_id}`);
    assert.ok(firstOut === 0 || !seq[firstOut - 1].st.result || seq[firstOut - 1].st.result.n_time_valid < config.min_items);
    // 한 번 벗어나면 다시 판단 보류로 돌아가지 않음 (끝난 문항은 줄지 않으므로)
    assert.ok(seq.slice(firstOut).every((x) => x.st.stage !== '판단 보류'), `${tl.session_id} 판단 보류로 되돌아감`);
  }

  // 마지막 시점 상태 = 리플레이로 다시 만든 최종 기록으로 엔진을 직접 돌린 결과
  const finalRecords = recordsAt(rp.timelines, rp.durationMs);
  const direct = runEngine({ records: finalRecords, referenceRecords: reference, answerKey, aiLibrary, config });
  const last = stateAt(rp, rp.durationMs).states;
  for (const s of direct.sessions) assert.equal(last[s.session_id].stage, s.stage);

  // 알림은 '확인 필요'로 바뀐 순간만, 시간순
  for (let i = 1; i < rp.alerts.length; i += 1) assert.ok(rp.alerts[i].t >= rp.alerts[i - 1].t);
  for (const a of rp.alerts) {
    assert.equal(stateAt(rp, a.t).states[a.session_id].stage, '확인 필요');
    assert.match(a.text, /^좌석 [A-Z]-\d{2} 확인 필요 · 해당 3\/3$/);
  }
  assert.equal(alertsUntil(rp, 0).length, 0);

  const changes = rp.transitions.filter((x) => x.from !== null).map((x) => `${formatClock(x.t)} ${x.session_id} ${x.from}→${x.to}`);
  console.log(`    계산 지점 ${rp.checkpoints.length}개, 단계 변화 ${changes.length}건, 알림 ${rp.alerts.length}건`);
  for (const c of changes.slice(0, 6)) console.log(`      ${c}`);
  console.log(`      … 알림: ${rp.alerts.map((a) => `${formatClock(a.t)} ${a.text}`).join(' / ')}`);
});

test('⑧-2 응시 화면이 만든 이벤트로 리플레이하면 최종 기록이 responses 파일과 같다 (재방문·답 변경·복원 포함)', () => {
  const clock = { t: 1_700_000_000_000 };
  const items = indexItems(JSON.parse(fs.readFileSync(path.join(ROOT, 'items/items.json'), 'utf8'))).itemsBySet; // 세트당 10문항
  let rec = new Recorder({ examinee_id: 'P05', seat_id: 'A-05', order: ['X', 'Y'], itemsBySet: items, timeLimitMs: config.exam.time_limit_min * 60000, now: () => clock.t });
  rec.startPractice(); rec.endPractice(); rec.startSet();
  const step = (ms) => { clock.t += ms; };
  step(30_000); rec.selectOption(2); rec.next();
  step(41_500); rec.selectOption(1); step(500); rec.selectOption(4); rec.next();
  step(12_345); rec.prev();                    // X2 재방문
  step(5_000); rec.selectOption(3); rec.goTo(2);
  step(20_000); rec.pageHidden(); step(4_000); rec.pageVisible(); step(1_000);
  const backup = rec.toBackup(); step(60_000);
  rec = Recorder.restore(backup, { now: () => clock.t }); // 새로고침
  step(9_000); rec.selectOption(5); rec.goTo(3);
  for (let i = 3; i < 10; i += 1) { step(15_000 + i * 1000); if (i % 2) rec.selectOption(1); if (i < 9) rec.next(); }
  rec.submitSet();
  rec.startSet();
  for (let i = 0; i < 10; i += 1) { step(50_000); rec.selectOption(2); if (i < 9) rec.next(); }
  rec.submitSet();

  const responses = parseCSV(rec.exportFiles()[0].text);
  const evts = parseCSV(rec.exportFiles()[1].text);
  const tl = buildTimelines(evts);
  const rebuilt = recordsAt(tl, Math.max(...tl.map((x) => x.end)));
  const key = (r) => `${r.set_id}|${r.item_id}`;
  const a = Object.fromEntries(responses.map((r) => [key(r), `${r.answer}/${r.time_sec}`]));
  const b = Object.fromEntries(rebuilt.map((r) => [key(r), `${r.answer}/${r.time_sec}`]));
  assert.deepEqual(b, a);
  // 손 계산: X02 첫 방문 41.5 + 0.5 = 42초, 재방문 5초 → 47초 (답은 마지막에 고른 3)
  assert.equal(a['X|X02'], '3/47.000');
  // X03: 첫 방문 12.345초 + 재방문(20초 + 가림 4초 + 1초 = 25초, 백업 시점) + 닫혀 있던 60초 제외 + 복원 후 9초 = 46.345초
  assert.equal(a['X|X03'], '5/46.345');
  console.log(`    responses와 리플레이 최종 기록 20문항 일치 (예: X02 = ${a['X|X02']}, X03 = ${a['X|X03']})`);
});
