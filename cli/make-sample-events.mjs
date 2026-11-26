#!/usr/bin/env node
// =============================================================================
// 합성 이벤트 기록 만들기 (리플레이 시연·테스트용, 실제 응시 기록이 아님)
// -----------------------------------------------------------------------------
// 사용법: node cli/make-sample-events.mjs
//   data/sample_synthetic_responses.csv → data/sample_synthetic_events.csv
//
// 만드는 방법 (가정):
//  - 세션마다 문항을 기록 순서대로 한 번씩 방문하고, 머문 시간 = time_sec
//  - 답은 방문 시간의 60% 시점에 고른 것으로 함 (미응답이면 선택 이벤트 없음)
//  - time_sec가 비었거나 0 이하인 행은 방문 이벤트를 만들지 않음 (시간 정보가 없으므로)
//  - 같은 문항이 두 줄이면 두 번 방문한 것으로 만듦 (리플레이에서는 시간이 합쳐짐)
//  → 그래서 리플레이 최종 결과는 응시 기록 파일로 계산한 결과와 일부 다를 수 있습니다.
// =============================================================================
import path from 'node:path';
import { toCSV } from '../src/csv.js';
import { EVENT_COLUMNS } from '../src/recorder.js';
import { ROOT, readCSVFile, writeText } from './io.mjs';

const NOTICE = '합성 데이터(테스트용) - make-sample-events.mjs가 합성 응시 기록에서 만든 가상의 이벤트이며 실제 응시 기록이 아님';
const src = path.join(ROOT, 'data', 'sample_synthetic_responses.csv');
const out = path.join(ROOT, 'data', 'sample_synthetic_events.csv');

const rows = readCSVFile(src);
const sessions = new Map();
for (const r of rows) {
  const id = `${r.examinee_id}|${r.set_id}`;
  if (!sessions.has(id)) sessions.set(id, []);
  sessions.get(id).push(r);
}

// 기준 시각: 2026-01-01 00:00 UTC (가상의 시각)
const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);
const events = [];
let examineeOffset = 0;
const seenExaminee = new Map();
for (const [, list] of sessions) {
  const { examinee_id: eid, set_id: setId, seat_id: seat } = list[0];
  // 응시자마다 다른 날짜처럼, 같은 응시자의 두 번째 세트는 첫 세트 뒤에 시작
  if (!seenExaminee.has(eid)) { seenExaminee.set(eid, BASE + examineeOffset * 86400000); examineeOffset += 1; }
  let t = seenExaminee.get(eid);
  const push = (type, item = '', option = '', ts = t) => events.push({ examinee_id: eid, set_id: setId, seat_id: seat, item_id: item, event_type: type, option, timestamp_ms: ts });
  push('session_start');
  for (const r of list) {
    const s = Number(r.time_sec);
    if (r.time_sec === '' || !Number.isFinite(s) || s <= 0) continue;
    const dwell = Math.round(s * 1000);
    push('item_shown', r.item_id, '', t);
    if (r.answer !== '') push('option_selected', r.item_id, r.answer, t + Math.round(dwell * 0.6));
    t += dwell;
    push('item_left', r.item_id, '', t);
  }
  push('session_end', '', 'submit', t);
  seenExaminee.set(eid, t + 120000); // 세트 사이 2분 대기 후 다음 세트
}

writeText(out, toCSV(events, EVENT_COLUMNS, { notices: [NOTICE] }));
console.log(`[${NOTICE}]`);
console.log(`이벤트 ${events.length}행 (세션 ${sessions.size}개) → data/sample_synthetic_events.csv`);
