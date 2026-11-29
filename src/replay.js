// =============================================================================
// 리플레이 계산 (감독관 화면용) - DOM 없음, Node 테스트 가능
// -----------------------------------------------------------------------------
// 이벤트 기록(*_events.csv)으로 시험 과정을 다시 재생합니다.
// - 모든 세션(응시자 + 세트)의 session_start를 0초로 맞춥니다.
//   (같은 시험실에서 동시에 시작한 것처럼 보기 위함)
// - 재생 시각 t까지 '끝난 문항'(item_shown → item_left로 닫힌 방문이 있는 문항)만 모아
//   응시 기록을 다시 만들고, 이상 탐지 엔진(runEngine)을 그대로 호출합니다.
//   · time_sec = t까지 닫힌 방문 시간의 합 (지금 보고 있는 방문은 아직 넣지 않음)
//   · answer   = t까지 마지막으로 고른 보기
// - 단계가 바뀌어도 팝업·알림음·알림 목록은 만들지 않습니다. 확인 우선순위 순서만 바뀝니다.
// - 엔진 파일은 고치지 않고 import만 합니다.
// =============================================================================
import { runEngine, priorityCompare } from './engine.js';

const WAITING = '판단 보류';

/** 밀리초 → 초 문자열 (소수점 셋째 자리, 응시 화면 기록과 같은 형식) */
function sec(ms) {
  return (ms / 1000).toFixed(3);
}

/**
 * 이벤트 행들을 세션별 타임라인으로 묶습니다.
 * @returns [{ session_id, examinee_id, set_id, seat_id, start, end, events:[{ t, type, item_id, option }] }]
 *          t = session_start로부터 지난 밀리초
 */
export function buildTimelines(eventRows) {
  const map = new Map();
  (eventRows || []).forEach((r, seq) => {
    const examinee = String(r.examinee_id || '').trim();
    const setId = String(r.set_id || '').trim();
    const ts = Number(r.timestamp_ms);
    if (!examinee || !setId || !Number.isFinite(ts)) return;
    const id = `${examinee}|${setId}`;
    if (!map.has(id)) map.set(id, { session_id: id, examinee_id: examinee, set_id: setId, seat_id: String(r.seat_id || '').trim(), raw: [] });
    map.get(id).raw.push({ ts, seq, type: String(r.event_type || '').trim(), item_id: String(r.item_id || '').trim(), option: String(r.option ?? '').trim() });
  });

  const timelines = [];
  for (const s of map.values()) {
    s.raw.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    const startEv = s.raw.find((e) => e.type === 'session_start');
    const start = startEv ? startEv.ts : s.raw[0].ts;
    const events = s.raw.map((e) => ({ t: e.ts - start, type: e.type, item_id: e.item_id, option: e.option }));
    timelines.push({
      session_id: s.session_id, examinee_id: s.examinee_id, set_id: s.set_id, seat_id: s.seat_id,
      start, has_start: Boolean(startEv), end: events[events.length - 1].t, events,
    });
  }
  return timelines.sort((a, b) => a.session_id.localeCompare(b.session_id));
}

/**
 * 재생 시각 t(밀리초)까지 끝난 문항으로 응시 기록을 다시 만듭니다.
 * @returns 엔진 입력 형식의 기록 배열 [{ examinee_id, set_id, seat_id, item_id, answer, time_sec }]
 */
export function recordsAt(timelines, t) {
  const records = [];
  for (const tl of timelines) {
    const open = {};      // 문항 → 열린 방문 시작 시각
    const dwell = {};     // 문항 → 닫힌 방문 시간 합
    const answer = {};    // 문항 → 마지막 선택
    const firstSeen = []; // 문항이 처음 나온 순서
    for (const e of tl.events) {
      if (e.t > t) break;
      if (!e.item_id) continue;
      if (e.type === 'item_shown') {
        if (!(e.item_id in open)) firstSeen.push(e.item_id);
        open[e.item_id] = e.t;
      } else if (e.type === 'item_left') {
        if (open[e.item_id] !== undefined && open[e.item_id] !== null) {
          dwell[e.item_id] = (dwell[e.item_id] || 0) + (e.t - open[e.item_id]);
          open[e.item_id] = null;
        }
      } else if (e.type === 'option_selected') {
        answer[e.item_id] = e.option;
      }
    }
    for (const item of firstSeen) {
      if (!(item in dwell)) continue; // 아직 끝난 방문이 없는 문항은 제외
      records.push({
        examinee_id: tl.examinee_id, set_id: tl.set_id, seat_id: tl.seat_id, item_id: item,
        answer: answer[item] === undefined ? '' : answer[item],
        time_sec: sec(dwell[item]),
      });
    }
  }
  return records;
}

/**
 * 재생 시각 t의 세션별 상태를 계산합니다 (엔진 호출).
 * @param input { referenceRecords, answerKey, aiLibrary, items(문항 배점), config }
 * @returns { states: { 세션번호: { stage, score, summary, n_done, result } }, records }
 */
export function evaluateAt(timelines, t, input) {
  const records = recordsAt(timelines, t);
  const states = {};
  let engineSessions = [];
  if (records.length > 0) {
    const out = runEngine({
      records, referenceRecords: input.referenceRecords, answerKey: input.answerKey,
      aiLibrary: input.aiLibrary || null, items: input.items || null, config: input.config,
    });
    engineSessions = out.sessions;
  }
  const bySession = new Map(engineSessions.map((s) => [s.session_id, s]));
  for (const tl of timelines) {
    const done = records.filter((r) => r.examinee_id === tl.examinee_id && r.set_id === tl.set_id).length;
    const res = bySession.get(tl.session_id) || null;
    states[tl.session_id] = res
      ? { session_id: tl.session_id, examinee_id: tl.examinee_id, set_id: tl.set_id, seat_id: tl.seat_id, stage: res.stage, score: res.score, other_score: res.other_score, axis_hits: res.axis_hits, summary: res.summary, n_done: done, result: res }
      : { session_id: tl.session_id, examinee_id: tl.examinee_id, set_id: tl.set_id, seat_id: tl.seat_id, stage: WAITING, score: 0, other_score: 0, axis_hits: 0, summary: `${WAITING} · 끝난 문항 0`, n_done: 0, result: null };
  }
  return { states, records };
}

/**
 * 리플레이 전체를 미리 계산합니다.
 * 기록이 바뀌는 시각(item_left, option_selected)마다 엔진을 호출해 상태를 저장합니다.
 * 단계 변화(transitions)는 기록만 하고, 알림은 만들지 않습니다.
 * @returns { timelines, durationMs, checkpoints:[{ t, states }], transitions:[...] }
 */
export function buildReplay({ eventRows, referenceRecords, answerKey, aiLibrary = null, items = null, config }) {
  const timelines = buildTimelines(eventRows);
  if (timelines.length === 0) throw new Error('이벤트 기록이 없습니다.');
  const input = { referenceRecords, answerKey, aiLibrary, items, config };

  const times = new Set([0]);
  for (const tl of timelines) {
    for (const e of tl.events) if (e.type === 'item_left' || e.type === 'option_selected') times.add(e.t);
  }
  const sortedTimes = [...times].filter((t) => t >= 0).sort((a, b) => a - b);

  const checkpoints = [];
  const transitions = [];
  let prev = null;
  for (const t of sortedTimes) {
    const { states } = evaluateAt(timelines, t, input);
    for (const [id, st] of Object.entries(states)) {
      const before = prev ? prev[id].stage : null;
      if (before !== st.stage) {
        transitions.push({ t, session_id: id, seat_id: st.seat_id, set_id: st.set_id, from: before, to: st.stage, score: st.score });
      }
    }
    checkpoints.push({ t, states });
    prev = states;
  }
  const durationMs = Math.max(...timelines.map((tl) => tl.end), 0);
  return { timelines, durationMs, checkpoints, transitions };
}

/** 재생 시각 t에 해당하는 상태 (t 이전의 마지막 계산 결과) */
export function stateAt(replay, t) {
  const cps = replay.checkpoints;
  let lo = 0;
  let hi = cps.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cps[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return { index: ans, ...cps[ans] };
}

/**
 * 재생 시각 t의 확인 우선순위 (점수 높은 순 → 해당한 축 규칙 수 많은 순)
 * 끝난 문항이 없는 세션도 0점으로 목록 끝에 둡니다.
 */
export function priorityAt(replay, t) {
  return Object.values(stateAt(replay, t).states).slice().sort(priorityCompare);
}

/** 밀리초 → "mm:ss" (화면 표시용) */
export function formatClock(ms) {
  const total = Math.floor(Math.max(0, ms) / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
