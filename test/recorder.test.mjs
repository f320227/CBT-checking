// =============================================================================
// 응시 기록기(src/recorder.js) 테스트 ①~⑤ - 가짜 시계로 시간을 정확히 검사
// 실행: node --test test/recorder.test.mjs
// =============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Recorder, parseOrder, RESPONSE_COLUMNS, indexItems } from '../src/recorder.js';
import { parseCSV } from '../src/csv.js';

// 실제 문항 설정(items/items.json)과 제한 시간(config.json)을 그대로 사용
const ITEMS = indexItems(JSON.parse(fs.readFileSync(new URL('../items/items.json', import.meta.url), 'utf8'))).itemsBySet;
const CONFIG = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const LIMIT = CONFIG.exam.time_limit_min * 60 * 1000;

/** 가짜 시계: clock.t를 바꾸면 now()가 그 값을 돌려줌 */
function fakeClock(start = 1_000_000) {
  const clock = { t: start };
  clock.now = () => clock.t;
  clock.advance = (ms) => { clock.t += ms; };
  return clock;
}

/** 연습까지 마치고 첫 세트를 시작한 기록기 */
function started(order = ['X', 'Y'], clock = fakeClock()) {
  const rec = new Recorder({ examinee_id: 'P01', seat_id: 'A-03', order, itemsBySet: ITEMS, timeLimitMs: LIMIT, now: clock.now });
  rec.startPractice();
  rec.endPractice();
  rec.startSet();
  return { rec, clock };
}

const row = (rec, item) => rec.responsesRows().find((r) => r.item_id === item);

// -----------------------------------------------------------------------------
test('① 문항을 다시 방문하면 time_sec는 머문 시간의 합 (화면 가림 시간 포함)', () => {
  const { rec, clock } = started();
  // X01: 0~10초 머묾 → X2로 이동
  clock.advance(10_000); rec.goTo(1);
  // X02: 15.5초 머묾 → X01로 돌아감
  clock.advance(15_500); rec.goTo(0);
  // X01 재방문: 7.25초 중 3초는 다른 앱으로 가려짐 → X3으로 이동
  clock.advance(2_000); rec.pageHidden();
  clock.advance(3_000); rec.pageVisible();
  clock.advance(2_250); rec.goTo(2);
  assert.equal(row(rec, 'X01').time_sec, '17.250'); // 10 + 7.25
  assert.equal(row(rec, 'X02').time_sec, '15.500');
  assert.equal(row(rec, 'X03').time_sec, '0.000');  // 아직 보고 있는 중(닫힌 방문 없음)
  const types = rec.eventsRows().map((e) => e.event_type);
  assert.ok(types.includes('page_hidden') && types.includes('page_visible'));
  console.log(`    X01 = ${row(rec, 'X01').time_sec}초 (10 + 7.25, 가림 3초 포함), X02 = ${row(rec, 'X02').time_sec}초`);
});

// -----------------------------------------------------------------------------
test('② 답을 바꾸면 responses에는 최종 답만, events에는 변경 과정이 모두 남는다', () => {
  const { rec, clock } = started();
  clock.advance(3000); rec.selectOption(2);
  clock.advance(2000); rec.selectOption(4);
  clock.advance(1000); rec.goTo(1);
  clock.advance(1000); rec.goTo(0);
  clock.advance(1000); rec.selectOption(3); // 다시 와서 3으로 변경
  assert.equal(row(rec, 'X01').answer, '3');
  assert.equal(rec.responsesRows().filter((r) => r.item_id === 'X01').length, 1);
  const changes = rec.eventsRows().filter((e) => e.event_type === 'option_selected' && e.item_id === 'X01').map((e) => e.option);
  assert.deepEqual(changes, ['2', '4', '3']);
  console.log(`    responses X01 answer = ${row(rec, 'X01').answer}, events 선택 과정 = ${changes.join(' → ')}`);
});

// -----------------------------------------------------------------------------
test('③ 백업으로 복원하면 진행 위치와 기록이 그대로 (닫혀 있던 시간은 제외, session_resume 기록)', () => {
  const { rec, clock } = started();
  clock.advance(5000); rec.selectOption(1); rec.goTo(1);
  clock.advance(8000); rec.selectOption(5); rec.goTo(4);
  clock.advance(4000);
  const backup = JSON.parse(JSON.stringify(rec.toBackup())); // 저장소에 문자열로 저장했다가 읽은 것과 같음
  const eventsBefore = rec.eventsRows();

  // 30초 동안 닫혀 있다가 다시 열림
  clock.advance(30_000);
  const back = Recorder.restore(backup, { now: clock.now });
  assert.equal(back.phase, 'set');
  assert.equal(back.currentSetId, 'X');
  assert.equal(back.currentIndex, 4);
  assert.equal(back.currentItemId, 'X05');
  assert.equal(row(back, 'X01').answer, '1');
  assert.equal(row(back, 'X02').answer, '5');
  assert.equal(row(back, 'X01').time_sec, '5.000');
  assert.equal(row(back, 'X02').time_sec, '8.000');
  assert.equal(row(back, 'X05').time_sec, '4.000'); // 백업 시점까지만 (닫혀 있던 30초 제외)
  const after = back.eventsRows();
  assert.deepEqual(after.slice(0, eventsBefore.length), eventsBefore); // 이전 기록 그대로
  assert.deepEqual(after.slice(eventsBefore.length).map((e) => e.event_type), ['item_left', 'session_resume', 'item_shown']);
  // 남은 시간은 세트 시작 기준으로 계속 흐름: 17초 + 30초 지남
  assert.equal(back.remainingMs(), LIMIT - 47_000);
  // 복원 후에도 계속 기록됨
  clock.advance(6000); back.goTo(5);
  assert.equal(row(back, 'X05').time_sec, '10.000');
  console.log(`    복원 후 위치 ${back.currentSetId} 세트 5번째 문항, X05 = 4초(백업 전) + 6초(복원 후) = ${row(back, 'X05').time_sec}초`);
});

// -----------------------------------------------------------------------------
test('④ order=YX면 Y 세트가 먼저 나오고, 연습 문항은 어떤 파일에도 기록되지 않는다', () => {
  assert.deepEqual(parseOrder('YX'), ['Y', 'X']);
  assert.deepEqual(parseOrder('xy'), ['X', 'Y']);
  assert.equal(parseOrder('XX'), null);
  assert.equal(parseOrder(''), null);
  assert.equal(parseOrder(null), null);
  // 한 세트만 푸는 시험 (order=X)
  assert.deepEqual(parseOrder('X'), ['X']);
  assert.equal(parseOrder('Z'), null);
  assert.equal(parseOrder('XYX'), null);

  const clock = fakeClock();
  const rec = new Recorder({ examinee_id: 'P02', seat_id: 'B-01', order: parseOrder('YX'), itemsBySet: ITEMS, timeLimitMs: LIMIT, now: clock.now });
  rec.startPractice();
  clock.advance(4000); rec.selectPracticeOption(3);
  clock.advance(4000); rec.selectPracticeOption(1);
  rec.endPractice();
  assert.equal(rec.eventsRows().length, 0); // 연습 중 이벤트 없음
  rec.startSet();
  assert.equal(rec.currentSetId, 'Y');
  assert.equal(rec.currentItemId, 'Y01');
  clock.advance(1000); rec.submitSet();
  rec.startSet();
  assert.equal(rec.currentSetId, 'X');
  clock.advance(1000); rec.submitSet();
  rec.setSelfReport('Y', 'no'); rec.setSelfReport('X', 'yes'); rec.finish();

  const files = rec.exportFiles();
  assert.deepEqual(files.map((f) => f.name), ['P02_responses.csv', 'P02_events.csv', 'P02_selfreport.csv']);
  for (const f of files) assert.ok(!/practice/i.test(f.text), `${f.name}에 연습 문항 기록`);
  const resp = parseCSV(files[0].text);
  assert.deepEqual([...new Set(resp.map((r) => r.set_id))], ['Y', 'X']);
  assert.equal(resp.length, 2 * ITEMS.X.length); // 세트당 문항 수 × 2
  const firstStart = rec.eventsRows().find((e) => e.event_type === 'session_start');
  assert.equal(firstStart.set_id, 'Y');
  console.log(`    순서 ${rec.order.join('→')}, 첫 session_start = 세트 ${firstStart.set_id}, 파일 3개에 연습 문항 없음`);
});

// -----------------------------------------------------------------------------
test('⑤ 제한 시간이 끝나면 자동 제출되고 미응답 문항은 answer가 빈칸', () => {
  const { rec, clock } = started();
  clock.advance(60_000); rec.selectOption(2); rec.goTo(1);
  clock.advance(60_000); rec.selectOption(3); rec.goTo(2);
  // X3을 보고 있는 중에 제한 시간이 끝나고, 0.7초 뒤에 tick이 호출됨
  clock.advance(LIMIT - 120_000 + 700);
  assert.equal(rec.tick(), true);
  assert.equal(rec.phase, 'break');
  const resp = rec.responsesRows().filter((r) => r.set_id === 'X');
  assert.deepEqual(resp.map((r) => r.answer), ['2', '3', ...Array(ITEMS.X.length - 2).fill('')]);
  // 열려 있던 X03 방문은 마감 시각에 닫힘 (0.7초 지연은 넣지 않음)
  assert.equal(resp[2].time_sec, (LIMIT / 1000 - 120).toFixed(3));
  assert.equal(resp[3].time_sec, '0.000'); // 한 번도 열지 않은 문항
  const end = rec.eventsRows().find((e) => e.event_type === 'session_end');
  assert.equal(end.option, 'timeout');
  assert.equal(end.timestamp_ms, rec.state.sets.X.deadline);
  // 시간 종료 후에는 이동·선택이 기록되지 않음 (다음 세트 시작 전 단계)
  assert.throws(() => rec.selectOption(1));
  console.log(`    자동 제출 → 단계 '${rec.phase}', answer = [${resp.map((r) => r.answer || '빈칸').join(', ')}]`);
});

test('⑤-2 닫혀 있는 동안 제한 시간이 끝났으면 복원할 때 자동 제출', () => {
  const { rec, clock } = started();
  clock.advance(10_000); rec.selectOption(4);
  const backup = rec.toBackup();
  clock.advance(LIMIT); // 제한 시간보다 오래 닫혀 있음
  const back = Recorder.restore(backup, { now: clock.now });
  assert.equal(back.phase, 'break');
  assert.equal(row(back, 'X01').time_sec, '10.000');
  assert.equal(row(back, 'X01').answer, '4');
  assert.equal(back.eventsRows().at(-1).event_type, 'session_end');
});

test('추가: 응시 기록 CSV의 열 이름·순서가 엔진 입력 형식과 같다', () => {
  assert.deepEqual(RESPONSE_COLUMNS, ['examinee_id', 'set_id', 'seat_id', 'item_id', 'answer', 'time_sec']);
  const { rec } = started();
  const header = rec.exportFiles()[0].text.replace(/^﻿/, '').split('\n')[0];
  assert.equal(header, 'examinee_id,set_id,seat_id,item_id,answer,time_sec');
});

test('추가: order=X(한 세트만)이면 세트를 마친 뒤 대기 화면 없이 바로 자기보고로 간다', () => {
  const { rec, clock } = started(parseOrder('X'));
  clock.advance(30_000); rec.selectOption(1);
  rec.submitSet();
  assert.equal(rec.phase, 'selfreport');
  rec.setSelfReport('X', 'no');
  rec.finish();
  assert.equal(rec.phase, 'done');
  assert.deepEqual([...new Set(rec.responsesRows().map((r) => r.set_id))], ['X']);
  assert.equal(rec.responsesRows().length, ITEMS.X.length);
  assert.deepEqual(rec.selfreportRows().map((r) => r.set_id), ['X']);
});
