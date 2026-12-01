// =============================================================================
// 판단 기준 5판 테스트 ①~⑨ + 투트랙 + 시간 규칙 D·E·F·G
// 실행: node --test test/rules.test.mjs
// =============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeMetrics, buildThresholds, classifySession, runEngine, ruleValues, stageOf, validateConfig, quantile,
  scoreFromHits, reversalBoundary, priorityCompare, DEFAULT_CONFIG, RULES, RULE_INFO,
} from '../src/engine.js';
import { buildReplay, stateAt, priorityAt } from '../src/replay.js';
import { parseCSV } from '../src/csv.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

// ---- 테스트용 문항: 세트 X 10문항, 정답은 모두 1번, 배점 2점 2개·3점 5개·4점 3개 ----
const KEY = Array.from({ length: 10 }, (_, i) => ({ set_id: 'X', item_id: `X${i + 1}`, correct_answer: 1 }));
const ITEMS = KEY.map((k, i) => ({ set_id: 'X', item_id: k.item_id, points: i < 2 ? 2 : i < 7 ? 3 : 4, image: '' }));
const CFG = DEFAULT_CONFIG;

/** 세션 하나의 기록 */
function session(id, times, answers) {
  return times.map((t, i) => ({ examinee_id: id, set_id: 'X', seat_id: `S-${id}`, item_id: `X${i + 1}`, answer: answers[i], time_sec: t }));
}
/**
 * 기준 그룹: 쉬운 문항은 빨리 맞힘, 중간은 대부분 맞힘, 어려운 문항은 오래 걸리고 셋 중 하나꼴로 맞힘
 * 사람마다 시간·정답이 조금씩 달라 분위수가 한 값으로 몰리지 않게 함. 틀릴 때는 2번
 */
function refGroup(n, prefix = 'R') {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const ans = Array.from({ length: 10 }, (_, j) => (j < 2 ? ((i + j) % 6 === 0 ? 2 : 1) : j < 7 ? ((i + j) % 4 === 0 ? 2 : 1) : ((i + j) % 3 === 0 ? 1 : 2)));
    const times = Array.from({ length: 10 }, (_, j) => (j < 2 ? 8 + (i % 5) + j : j < 7 ? 35 + j * 2 + (i % 7) : 70 + j * 4 + (i % 9) * 2));
    out.push(...session(`${prefix}${String(i + 1).padStart(2, '0')}`, times, ans));
  }
  return out;
}
/** AI 풀이 라이브러리: X2(쉬움)·X9(어려움)은 5번 중 4번 오답 4, 나머지는 정답 (세트 X 5회 실행) */
function aiLib(wrongItems = { X2: 4, X9: 4 }) {
  const rows = [];
  for (let run = 1; run <= 5; run += 1) {
    for (const k of KEY) {
      const w = wrongItems[k.item_id];
      rows.push({ run_id: `AI0${run}-X`, ai_name: 'test', input_method: 'camera', set_id: 'X', item_id: k.item_id, ai_answer: w && run <= 4 ? w : 1, time_sec: 30 });
    }
  }
  return rows;
}
/** 규칙 ①·② 모두에 걸리는 답: 쉬운 X1 틀림(3)·X2 AI 오답(4), 어려운 X8·X10 맞힘·X9 AI 오답(4), 중간 맞힘 */
const AXIS_ANSWERS = [3, 4, 1, 1, 1, 1, 1, 1, 4, 1];
/** 기준 그룹과 비슷한 '보통' 시간 (가점 규칙에 안 걸리게) */
const NORMAL_TIMES = [10, 11, 40, 42, 45, 47, 50, 106, 112, 120];
const run = (records, extra = {}) => runEngine({ records, referenceRecords: refGroup(12), answerKey: KEY, items: ITEMS, config: CFG, ...extra });
const hits = (s) => RULES.filter((r) => s.rules[r].status === '해당');

// -----------------------------------------------------------------------------
test('① 규칙 하나만 해당하면 어떤 경우에도 확인 필요가 되지 않는다 (규칙 9개 모든 조합, 두 트랙)', () => {
  const tracks = CFG.rules.tracks;
  const w = CFG.rules.weights;
  let n = 0;
  for (let mask = 0; mask < 2 ** RULES.length; mask += 1) {
    const on = RULES.filter((_, i) => mask & (1 << i));
    const { score } = scoreFromHits(on, CFG);
    const stage = stageOf(score, 10, CFG);
    if (on.length === 1) { assert.notEqual(stage, '확인 필요', `${on[0]} 하나만으로 ${score}점`); n += 1; }
    // 확인 필요 ⇔ 같은 트랙 안에서 (점수 있는) 축 규칙 1개 이상 + (점수 있는) 다른 규칙 1개 이상
    const expected = Object.values(tracks).some((tr) => {
      const inTrack = on.filter((r) => (tr.axis.includes(r) || tr.bonus.includes(r)) && w[r] > 0);
      return inTrack.some((r) => tr.axis.includes(r)) && inTrack.length >= 2;
    });
    assert.equal(stage === '확인 필요', expected, `조합 ${on.join('+')} = ${score}점`);
  }
  // 실제 데이터: 정답률 역전 하나만 걸리는 세션 (시간은 보통)
  const s = run(session('P01', NORMAL_TIMES, AXIS_ANSWERS)).sessions[0];
  assert.deepEqual(hits(s), ['rule_reversal']);
  assert.equal(s.score, 40);
  assert.equal(s.stage, '관찰');
  console.log(`    조합 ${2 ** RULES.length}가지 확인, 단일 규칙 ${n}가지 모두 확인 필요 아님 (최대 ${Math.max(...RULES.map((r) => w[r]))}점) / 실제 세션: ${s.summary}`);
});

test('② 가점 규칙만 해당하면 확인 필요가 되지 않는다 (트랙마다 가점 합 < 50)', () => {
  for (const tr of Object.values(CFG.rules.tracks)) {
    const sum = tr.bonus.reduce((t, r) => t + CFG.rules.weights[r], 0);
    assert.ok(sum < CFG.rules.stage_cuts.check, `${tr.name} 가점 합 ${sum}`);
    assert.notEqual(stageOf(scoreFromHits(tr.bonus, CFG).score, 10, CFG), '확인 필요');
  }
  // 전체 사용 트랙 가점 3개(A 15 + G 15 + C 10) = 40 → 관찰
  assert.equal(scoreFromHits(['rule_time_constancy', 'rule_no_long_item', 'rule_floor_time'], CFG).score, 40);
  // sum 방식이면 모든 가점 합(55)이 50 이상이라 설정 검사에서 멈춤
  assert.throws(() => validateConfig({ ...CFG, rules: { ...CFG.rules, track_combine: 'sum' } }), /가점 규칙 점수 합 55/);
});

test('③ 같은 트랙 안에서 축 + 다른 규칙 → 확인 필요 (전체 사용: 시간 모양 규칙 / 선별 사용: ① + ③)', () => {
  // 선별 사용: 정답률 역전 + 난이도-시간 역전 (맞힌 어려운 문항 X8·X10을 빨리 풂)
  const b = run(session('P04', [10, 11, 25, 40, 55, 70, 85, 30, 112, 32], AXIS_ANSWERS)).sessions[0];
  assert.deepEqual(hits(b).sort(), ['rule_reversal', 'rule_time_reversal']);
  assert.equal(b.summary, '확인 필요 · 55점 · 선별 사용 트랙 55점 (정답률 역전 40 + 난이도-시간 역전 15)');
  // 전체 사용: 문항마다 60초로 일정, 모두 맞힘 → D 시간 폭·E 난이도 시간 차·A·G·C (F는 60초 > 35초라 비해당)
  const c = run(session('P05', Array(10).fill(60), Array(10).fill(1))).sessions[0];
  for (const r of ['rule_time_spread', 'rule_hard_easy', 'rule_time_constancy', 'rule_no_long_item', 'rule_floor_time']) assert.equal(c.rules[r].status, '해당', r);
  assert.equal(c.rules.rule_hard_fast.status, '비해당');
  assert.equal(c.tracks.full.score, 120);
  assert.equal(c.top_track, 'full');
  assert.equal(c.stage, '확인 필요');
  // ② AI 응답 일치는 해당해도 0점 (참고)
  const a = run(session('P03', NORMAL_TIMES, AXIS_ANSWERS), { aiLibrary: aiLib() }).sessions[0];
  assert.equal(a.rules.rule_ai_match.status, '해당');
  assert.equal(a.rules.rule_ai_match.points, 0);
  assert.equal(a.score, 40);
  assert.equal(a.stage, '관찰');
  console.log(`    ${b.summary} / ${c.summary} / ② 해당이어도 ${a.summary}`);
});

test('③-2 다른 트랙끼리는 더하지 않는다 (max). 같은 점수면 다른 트랙 점수가 높은 쪽이 먼저', () => {
  // 일정한 60초 + 쉬운 문항 틀림·어려운 문항 맞힘 → 전체 사용 120 / 선별 사용 ① 40 + ③ 15 = 55
  const recs = session('P06', Array(10).fill(60), AXIS_ANSWERS);
  const p6 = run(recs).sessions[0];
  assert.equal(p6.tracks.full.score, 120);
  assert.equal(p6.tracks.selective.score, 55);
  assert.equal(p6.score, 120);
  assert.equal(p6.other_score, 55);
  // sum 방식(가점 합 검사를 통과하도록 가점을 낮춤)이면 모두 더함
  const sumCfg = { ...CFG, rules: { ...CFG.rules, track_combine: 'sum', weights: { ...CFG.rules.weights, rule_time_constancy: 10, rule_no_long_item: 10, rule_floor_time: 5, rule_time_reversal: 10 } } };
  const sum = run(recs, { config: sumCfg }).sessions[0];
  assert.equal(sum.score, 40 + 40 + 10 + 10 + 5 + 40 + 10);
  // 같은 점수(40)일 때: 다른 트랙 점수가 있는 세션이 먼저
  const x = { score: 40, other_score: 15, axis_hits: 1, seat_id: 'B', set_id: 'X', session_id: 'b' };
  const y = { score: 40, other_score: 0, axis_hits: 1, seat_id: 'A', set_id: 'X', session_id: 'a' };
  assert.deepEqual([y, x].sort(priorityCompare).map((z) => z.session_id), ['b', 'a']);
  console.log(`    ${p6.summary} / sum 방식 ${sum.score}점`);
});

test('③-3 A 시간 일정함은 정답률이 합격선(0.6) 이상일 때만 인정한다', () => {
  const times = Array(10).fill(60);
  const pass = run(session('P08', times, [1, 1, 1, 1, 1, 1, 2, 2, 2, 2])).sessions[0]; // 6/10 = 0.6
  const fail = run(session('P09', times, [1, 1, 1, 1, 1, 2, 2, 2, 2, 2])).sessions[0]; // 5/10 = 0.5
  assert.equal(pass.rules.rule_time_constancy.status, '해당');
  assert.equal(pass.rules.rule_time_constancy.points, CFG.rules.weights.rule_time_constancy);
  assert.equal(fail.rules.rule_time_constancy.status, '비해당');
  assert.match(fail.rules.rule_time_constancy.text, /5\/10 = 0\.50 < 합격선 0\.60 → 인정 안 함/);
  close(pass.rules.rule_time_constancy.value, fail.rules.rule_time_constancy.value);
  assert.equal(pass.tracks.full.score - fail.tracks.full.score, CFG.rules.weights.rule_time_constancy); // 차이는 A 점수뿐
  console.log(`    6/10 → ${pass.summary} / 5/10 → ${fail.summary}`);
});

test('③-4 5판 시간 규칙 값 손 계산 (D 시간 폭, E 난이도 시간 차(첫 문항 제외), F 어려운 문항 평균, G 가장 긴 문항 ÷ 중앙값)', () => {
  const th = buildThresholds(refGroup(12), KEY, CFG, { items: ITEMS }).by_set.X;
  const t = [80, 20, 22, 24, 26, 28, 30, 25, 27, 29];               // 첫 문항만 80초(AI 준비), 나머지 20~30초
  const [m] = computeMetrics(session('P10', t, Array(10).fill(1)), KEY, CFG);
  const v = ruleValues(m, th.difficulty, null, CFG);
  close(v.rule_time_spread.value, (quantile(t, 0.75) - quantile(t, 0.25)) / quantile(t, 0.5));
  close(v.rule_hard_easy.value, quantile([25, 27, 29], 0.5) / 20);  // 어려움 X8~X10 중앙값 27 ÷ 쉬움 중앙값 20 (첫 문항 X1 80초는 제외, X2만)
  close(v.rule_hard_fast.value, (25 + 27 + 29) / 3);
  close(v.rule_no_long_item.value, 30 / quantile(t.slice(1), 0.5));  // 첫 문항(80초) 제외 최댓값 30 ÷ 중앙값
  assert.equal(v.rule_no_long_item.max_item, 'X7');
  // 고정 기준값 사용, 경계 포함(이하)
  assert.equal(th.rules.rule_hard_easy.method, 'fixed');
  assert.equal(th.rules.rule_hard_easy.value, CFG.rules.fixed_thresholds.rule_hard_easy);
});

test('④ 점수 설정을 어기면 엔진이 오류로 멈춘다', () => {
  const recs = session('P05', NORMAL_TIMES, AXIS_ANSWERS);
  const withRules = (r) => ({ ...CFG, rules: { ...CFG.rules, ...r } });
  const withW = (weights) => withRules({ weights: { ...CFG.rules.weights, ...weights } });
  assert.throws(() => run(recs, { config: withW({ rule_reversal: 50 }) }), /점수 설정 오류.*정답률 역전 점수 50/);
  assert.throws(() => run(recs, { config: withW({ rule_hard_easy: 50 }) }), /난이도 시간 차 없음 점수 50/);
  assert.throws(() => run(recs, { config: withW({ rule_floor_time: 60 }) }), /바닥 시간 점수 60/);
  // 트랙 구성 오류: 규칙이 두 트랙에 / 어느 트랙에도 없음 / 축 규칙 없는 트랙
  const T = CFG.rules.tracks;
  assert.throws(() => validateConfig(withRules({ tracks: { ...T, full: { ...T.full, bonus: [...T.full.bonus, 'rule_time_reversal'] } } })), /두 트랙/);
  assert.throws(() => validateConfig(withRules({ tracks: { ...T, full: { ...T.full, bonus: ['rule_time_constancy', 'rule_no_long_item'] } } })), /바닥 시간이 어느 트랙에도 없음/);
  assert.throws(() => validateConfig(withRules({ tracks: { ...T, full: { ...T.full, axis: [], bonus: [...T.full.axis, ...T.full.bonus] } } })), /축 규칙이 없음/);
  // 트랙마다 가점 합 검사: 전체 사용 가점 A 15 + G 15 + C 20 = 50 → 오류
  assert.throws(() => validateConfig(withW({ rule_floor_time: 20 })), /전체 사용 트랙 가점 규칙 점수 합 50/);
  assert.throws(() => validateConfig({ rules: { stage_cuts: { observe: 50, check: 50 } } }), /관찰/);
  assert.throws(() => validateConfig(withRules({ accuracy_gate_min: 60 })), /accuracy_gate_min/);
  assert.throws(() => validateConfig(withRules({ fixed_thresholds: { rule_hard_easy: '2' } })), /고정 기준값이 숫자가 아님/);
  assert.doesNotThrow(() => validateConfig(JSON.parse(read('config.json'))));
  console.log('    점수 50·60, 트랙 구성 오류 3가지, 가점 합 50, 관찰 ≥ 확인 필요, 합격선 60, 고정 기준값 형식 → 모두 오류로 멈춤 / config.json은 통과');
});

test('⑤ 배점 2/3/4로 쉬움/중간/어려움이 나뉜다 (기준 그룹 3등분도 선택 가능)', () => {
  const t = buildThresholds(refGroup(12), KEY, CFG, { items: ITEMS }).by_set.X;
  assert.equal(t.difficulty.source, 'points');
  assert.deepEqual(t.difficulty.easy, ['X1', 'X2']);
  assert.deepEqual(t.difficulty.mid, ['X3', 'X4', 'X5', 'X6', 'X7']);
  assert.deepEqual(t.difficulty.hard, ['X8', 'X9', 'X10']);
  const tr = buildThresholds(refGroup(12), KEY, { ...CFG, rules: { ...CFG.rules, difficulty_source: 'reference' } }).by_set.X;
  assert.equal(tr.difficulty.easy.length + tr.difficulty.mid.length + tr.difficulty.hard.length, 10);
  assert.deepEqual([tr.difficulty.easy.length, tr.difficulty.mid.length, tr.difficulty.hard.length], [3, 4, 3]);
  // 4점 문항이 없으면(지금 저장소 items.json처럼) 경고, ①·③ 계산 불가
  const noHard = ITEMS.map((it) => ({ ...it, points: it.points === 4 ? 3 : it.points }));
  const out = run(session('P06', NORMAL_TIMES, AXIS_ANSWERS), { items: noHard });
  assert.ok(out.dashboard.notices.some((x) => x.includes('어려운 문항이 없어')));
  assert.equal(out.sessions[0].rules.rule_reversal.status, '계산 불가');
  // points 방식인데 배점 정보가 없으면 오류로 멈춤
  assert.throws(() => run(session('P06', NORMAL_TIMES, AXIS_ANSWERS), { items: null }), /문항 배점/);
  console.log(`    배점: 쉬움 ${t.difficulty.easy} / 중간 ${t.difficulty.mid} / 어려움 ${t.difficulty.hard} · 기준 그룹 3등분: ${tr.difficulty.easy.length}/${tr.difficulty.mid.length}/${tr.difficulty.hard.length}`);
});

test('⑥ AI 오답 문항: 라이브러리 최빈값이 오답인 문항만, 2개 미만이면 계산 불가', () => {
  const lib = aiLib({ X2: 4, X9: 4 }).filter((r) => r.item_id !== 'X5' && r.item_id !== 'X7'); // X5·X7은 아래에서 따로 만듦
  // X5: 정답 1과 오답 3이 동점(2:2) → AI 오답 문항 아님 / X7: 오답 2와 5가 동점 1위 → 둘 다 AI 오답
  lib.push(...['1', '1', '3', '3'].map((a, k) => ({ run_id: `AI0${k + 1}-X`, set_id: 'X', item_id: 'X5', ai_answer: a })));
  lib.push(...['2', '2', '5', '5'].map((a, k) => ({ run_id: `AI0${k + 1}-X`, set_id: 'X', item_id: 'X7', ai_answer: a })));
  const t = buildThresholds(refGroup(12), KEY, CFG, { items: ITEMS, aiLibrary: lib }).by_set.X;
  const ids = t.ai_wrong_items.map((x) => x.item_id).sort();
  assert.deepEqual(ids, ['X2', 'X7', 'X9']);
  assert.deepEqual(t.ai_wrong_items.find((x) => x.item_id === 'X7').ai_answers.sort(), [2, 5]);
  assert.ok(!ids.includes('X5'));
  // AI 오답 문항이 1개뿐 → 계산 불가 (0점)
  const one = run(session('P07', NORMAL_TIMES, AXIS_ANSWERS), { aiLibrary: aiLib({ X2: 4 }) });
  assert.equal(one.sessions[0].rules.rule_ai_match.status, '계산 불가');
  assert.equal(one.sessions[0].rules.rule_ai_match.points, 0);
  assert.ok(one.dashboard.notices.some((x) => x.includes('AI 오답 문항 1개')));
  // 라이브러리 없음 → '라이브러리 없음(0점 처리)'
  const none = run(session('P07', NORMAL_TIMES, AXIS_ANSWERS));
  assert.match(none.sessions[0].rules.rule_ai_match.text, /라이브러리 없음\(0점 처리\)/);
  // 실행 횟수 2회 → 경고
  const few = run(session('P07', NORMAL_TIMES, AXIS_ANSWERS), { aiLibrary: aiLib().filter((r) => ['AI01-X', 'AI02-X'].includes(r.run_id)) });
  assert.ok(few.dashboard.notices.some((x) => x.includes('실행 횟수 2회')));
  console.log(`    AI 오답 문항 ${ids.join(', ')} (X5 정답과 동점 → 제외, X7 오답 동점 → 2·5 모두) / 1개 → ${one.sessions[0].rules.rule_ai_match.text}`);
});

test('⑦ 분위수 기준값이 손으로 계산한 값과 같다 (선형 보간)', () => {
  // 손 계산: [0, 0.1, 0.2, 0.5, 1.0], 80분위 → h=(5−1)×0.8=3.2 → 0.5+0.2×(1.0−0.5)=0.6 / 20분위 → h=0.8 → 0+0.8×0.1=0.08
  close(quantile([1.0, 0.2, 0, 0.5, 0.1], 0.8), 0.6);
  close(quantile([1.0, 0.2, 0, 0.5, 0.1], 0.2), 0.08);
  // 기준 그룹 5명의 C(가장 빠른 2문항 평균) = 10, 20, 30, 40, 50 → 80분위 = 40 + 0.2×10 = 42
  const ref = [10, 20, 30, 40, 50].flatMap((c, i) => session(`R0${i + 1}`, [c - 1, c + 1, 60, 61, 62, 63, 64, 90, 91, 92], Array(10).fill(1)));
  const t = buildThresholds(ref, KEY, CFG, { items: ITEMS }).by_set.X;
  close(t.rules.rule_floor_time.reference_value, 42); // C는 고정 기준값을 쓰지만, 기준 그룹 분위수도 참고로 남김
  // A(시간 변동계수)의 20분위: 기준 그룹 A를 손으로 계산해 같은 식으로 구한 값과 비교
  const cv = (arr) => { const m = arr.reduce((a, b) => a + b, 0) / arr.length; return Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / arr.length) / m; };
  const aVals = [10, 20, 30, 40, 50].map((c) => cv([c - 1, c + 1, 60, 61, 62, 63, 64, 90, 91, 92])).sort((x, y) => x - y);
  const h = (aVals.length - 1) * 0.2;
  const hand = aVals[Math.floor(h)] + (h - Math.floor(h)) * (aVals[Math.floor(h) + 1] - aVals[Math.floor(h)]);
  close(t.rules.rule_time_constancy.reference_value, hand, 1e-12);
  // 범위·MAD 방식은 설정으로만 선택
  const tr = buildThresholds(ref, KEY, { ...CFG, rules: { ...CFG.rules, threshold_method: 'range' } }, { items: ITEMS }).by_set.X;
  assert.equal(tr.rules.rule_floor_time.reference_value, 50);
  // ① 정답률 역전: 쉬움 정답률이 비슷한 기준 세션의 95분위
  const peers = [[1, 0], [1, 1 / 3], [1, 1 / 3], [1, 2 / 3], [1, 1], [0.5, 0], [0.5, 1 / 3]].map(([easy, hard]) => ({ easy, hard }));
  const b1 = reversalBoundary(peers, 1, CFG);   // 쉬움 1.0인 세션 5개 → [0, 1/3, 1/3, 2/3, 1], h = 4×0.95 = 3.8 → 2/3 + 0.8×1/3
  close(b1.value, 2 / 3 + 0.8 / 3);
  assert.equal(b1.n, 5);
  assert.equal(b1.band, 0);
  const b2 = reversalBoundary(peers, 0.5, CFG); // 쉬움 0.5인 세션 2개 < 5 → ±0.5로 넓혀 7개, h = 6×0.95 = 5.7 → 2/3 + 0.7×1/3
  close(b2.value, 2 / 3 + 0.7 / 3);
  assert.equal(b2.n, 7);
  assert.equal(b2.band, 0.5);
  console.log(`    ① 쉬움 1.0: 기준 세션 5개 95분위 ${b1.value.toFixed(4)} (손 계산 ${(2 / 3 + 0.8 / 3).toFixed(4)}) / 쉬움 0.5: ±0.5로 넓혀 7개, ${b2.value.toFixed(4)} (손 계산 ${(2 / 3 + 0.7 / 3).toFixed(4)})`);
  console.log(`    quantile 0.6 / 0.08 (손 계산 같음) · C 80분위 ${t.rules.rule_floor_time.reference_value} (손 계산 42) · A 20분위 ${t.rules.rule_time_constancy.reference_value.toFixed(4)} (손 계산 ${hand.toFixed(4)}) · 범위 방식 C ${tr.rules.rule_floor_time.reference_value}`);
});

test('⑧ 리플레이: 단계가 바뀌어도 알림이 생기지 않고 확인 우선순위 순서만 바뀐다', () => {
  const csv = (f) => parseCSV(read(`data/${f}`));
  const rp = buildReplay({
    eventRows: csv('sample_synthetic_events.csv'), referenceRecords: csv('sample_synthetic_reference_responses.csv'),
    answerKey: csv('sample_synthetic_answer_key.csv'), aiLibrary: csv('sample_synthetic_ai_library.csv'),
    items: JSON.parse(read('data/sample_synthetic_items.json')), config: JSON.parse(read('config.json')),
  });
  assert.ok(!('alerts' in rp), '리플레이 결과에 알림 목록이 있음');
  assert.ok(rp.transitions.some((x) => x.from !== null && x.to !== x.from), '단계 변화가 기록되어야 함');
  // 순서 바뀜 확인: 시작과 끝의 확인 우선순위 첫 세션이 다르거나 순서가 다름
  const orderAt = (t) => priorityAt(rp, t).map((s) => s.session_id).join(',');
  const orders = new Set(rp.checkpoints.map((cp) => orderAt(cp.t)));
  assert.ok(orders.size > 1, '확인 우선순위 순서가 시간에 따라 바뀌어야 함');
  const end = priorityAt(rp, rp.durationMs);
  for (let i = 1; i < end.length; i += 1) assert.ok(end[i - 1].score > end[i].score || (end[i - 1].score === end[i].score && end[i - 1].axis_hits >= end[i].axis_hits));
  // 감독관 화면 코드에 팝업·알림음·진동·알림 목록이 없음
  const app = read('src/supervisor-app.js') + read('templates/supervisor.html');
  assert.ok(!/alertsUntil|id="alerts"|window\.alert|\balert\(|new Audio|AudioContext|vibrate|Notification/.test(app), '즉시 알림 코드가 있음');
  console.log(`    단계 변화 ${rp.transitions.filter((x) => x.from !== null).length}건, 알림 0건, 서로 다른 우선순위 순서 ${orders.size}가지 / 끝 시점 1위 ${end[0].session_id} ${end[0].score}점`);
});

test('⑨ engine.js는 labels·condition을 읽지 않는다', () => {
  const src = read('src/engine.js');
  assert.ok(!/condition/i.test(src) && !/label/i.test(src));
});

// -----------------------------------------------------------------------------
test('추가: same_round 모드에서 판단 대상 세션은 자기 기준 계산에서 빠진다', () => {
  const recs = [...session('P01', NORMAL_TIMES, AXIS_ANSWERS), ...refGroup(6, 'P').filter((r) => r.examinee_id !== 'P01')];
  const cfg = { ...CFG, baseline_source: 'same_round' };
  const out = runEngine({ records: recs, answerKey: KEY, items: ITEMS, config: cfg });
  const t = out.thresholds.by_session['P01|X'];
  assert.equal(t.excluded_session_id, 'P01|X');
  assert.equal(t.n_reference_sessions, 5);
  const direct = buildThresholds(recs, KEY, cfg, { items: ITEMS, excludeSessionId: 'P01|X' });
  assert.deepEqual(direct.by_set.X.rules.rule_reversal.peers, t.rules.rule_reversal.peers);
  close(direct.by_set.X.rules.rule_time_constancy.value, t.rules.rule_time_constancy.value);
  assert.equal(out.sessions.find((s) => s.session_id === 'P01|X').rules.rule_reversal.status, '해당');
});

test('추가: 유효 문항이 min_items보다 적으면 판단 보류 (점수는 계산)', () => {
  const [m] = computeMetrics(session('P08', ['', '', '', '', '', 46, 47, 82, 88, 95], AXIS_ANSWERS), KEY, CFG);
  const th = buildThresholds(refGroup(12), KEY, CFG, { items: ITEMS, aiLibrary: aiLib() });
  const c6 = classifySession(m, th, CFG);
  assert.equal(m.n_time_valid, 5);
  assert.equal(c6.stage, '판단 보류');
  assert.ok(c6.score >= 80);
  assert.equal(classifySession(m, th, { ...CFG, min_items: 5 }).stage, '확인 필요');
});

test('추가: 규칙 값 손 계산 (①·②·③)', () => {
  const th = buildThresholds(refGroup(12), KEY, CFG, { items: ITEMS, aiLibrary: aiLib() }).by_set.X;
  const [m] = computeMetrics(session('P09', NORMAL_TIMES, AXIS_ANSWERS), KEY, CFG);
  const v = ruleValues(m, th.difficulty, th.ai_wrong_items, CFG);
  close(v.rule_reversal.value, 2 / 3);                      // 어려움 정답률 2/3
  close(v.rule_reversal.easy_rate, 0);                      // 쉬움 정답률 0/2 (비교할 기준 세션을 고르는 데 씀)
  close(v.rule_reversal.gap, 2 / 3);                        // 어려움 − 쉬움 > 0 → 실제 역전
  close(v.rule_ai_match.value, 2 / 2);                      // X2·X9 둘 다 AI와 같은 오답
  close(v.rule_time_reversal.value, ((106 + 120) / 2) / ((40 + 42 + 45 + 47 + 50) / 5)); // 맞힌 어려움(X8·X10) 평균 ÷ 맞힌 중간 평균
  assert.equal(RULE_INFO.rule_reversal.name, '정답률 역전');
});

test('추가: 그 세트의 기준 그룹 기록이 없으면 정상 범위가 아니라 판단 보류', () => {
  // 기준 그룹은 세트 X만 있고, 판단 대상은 세트 Y
  const keyY = KEY.map((k) => ({ ...k, set_id: 'Y', item_id: k.item_id.replace('X', 'Y') }));
  const itemsY = ITEMS.map((it) => ({ ...it, set_id: 'Y', item_id: it.item_id.replace('X', 'Y') }));
  const recY = session('P01', NORMAL_TIMES, AXIS_ANSWERS).map((r) => ({ ...r, set_id: 'Y', item_id: r.item_id.replace('X', 'Y') }));
  const out = runEngine({ records: recY, referenceRecords: refGroup(12), answerKey: [...KEY, ...keyY], items: [...ITEMS, ...itemsY], config: CFG });
  const s = out.sessions[0];
  assert.equal(s.stage, '판단 보류');
  assert.equal(s.summary, '판단 보류 · 세트 Y 기준 데이터 없음 (규칙 계산 불가)');
  assert.ok(RULES.every((r) => s.rules[r].status === '계산 불가'));
  assert.ok(out.dashboard.notices.some((n) => n.includes('세트 Y: 기준 데이터 없음')));
});

test('추가: 평행 문항 합치기 + 본인 기록 제외 — 실험 참가자의 혼자 푼 세트만으로 기준을 만들 때', () => {
  // 세트 Y = 세트 X와 같은 구조(평행 문항). 8명이 X는 혼자, Y는 AI → 혼자 푼 기록은 X뿐
  const KEYY = KEY.map((k) => ({ ...k, set_id: 'Y', item_id: k.item_id.replace('X', 'Y') }));
  const ITEMSY = ITEMS.map((it) => ({ ...it, set_id: 'Y', item_id: it.item_id.replace('X', 'Y') }));
  const toY = (recs) => recs.map((r) => ({ ...r, set_id: 'Y', item_id: r.item_id.replace('X', 'Y') }));
  const people = refGroup(8, 'P');                                                      // P01~P08의 세트 X (혼자)
  const ys = [...new Set(people.map((r) => r.examinee_id))].flatMap((id) => toY(session(id, Array(10).fill(60), Array(10).fill(1)))); // 세트 Y (AI처럼: 일정한 시간, 모두 맞힘)
  const records = [...people, ...ys];
  const self = [...new Set(people.map((r) => r.examinee_id))].flatMap((id) => [
    { examinee_id: id, set_id: 'X', external_help: 'no' }, { examinee_id: id, set_id: 'Y', external_help: 'yes' }]);
  const refRecords = records.filter((r) => self.find((x) => x.examinee_id === r.examinee_id && x.set_id === r.set_id).external_help === 'no'); // 화면이 하는 자기보고 제외와 같음
  const cfgPool = { ...CFG, reference_pooling: 'parallel_forms' };
  const out = runEngine({ records, referenceRecords: refRecords, answerKey: [...KEY, ...KEYY], items: [...ITEMS, ...ITEMSY], config: cfgPool });
  // 세트 Y도 기준이 생김 (X 기준 세션을 합침), 본인은 빠져 7개
  const y0 = out.sessions.find((s) => s.session_id === 'P01|Y');
  const x0 = out.sessions.find((s) => s.session_id === 'P01|X');
  assert.notEqual(y0.stage, '판단 보류');
  assert.equal(y0.n_reference_sessions, 7);
  assert.equal(x0.n_reference_sessions, 7);
  assert.equal(out.thresholds.by_session['P01|X'].excluded_examinee_id, 'P01');
  assert.ok(out.dashboard.notices.some((n) => n.startsWith('본인 기록 제외')));
  assert.ok(out.dashboard.notices.some((n) => n.startsWith('평행 문항 가정')));
  // 일정한 시간(60초)·모두 맞힘인 Y 세션은 전체 사용 트랙 A + C로 확인 필요
  assert.equal(y0.rules.rule_time_constancy.status, '해당');
  assert.equal(y0.stage, '확인 필요');
  // 합치지 않으면(none) 세트 Y는 혼자 푼 기록이 없어 판단 보류
  const none = runEngine({ records, referenceRecords: refRecords, answerKey: [...KEY, ...KEYY], items: [...ITEMS, ...ITEMSY], config: { ...CFG, reference_pooling: 'none' } });
  assert.equal(none.sessions.find((s) => s.session_id === 'P01|Y').stage, '판단 보류');
  // 본인 기록 제외: X 세션의 기준값이 본인을 넣었을 때와 다름 (자기 자신과 비교하지 않음)
  const withSelf = buildThresholds(refRecords, [...KEY, ...KEYY], cfgPool, { items: [...ITEMS, ...ITEMSY] }).by_set.X;
  assert.equal(withSelf.n_reference_sessions, 8);
  console.log(`    ${y0.session_id}: ${y0.summary} / ${x0.session_id}: ${x0.summary} (기준 세션 ${x0.n_reference_sessions}개, 본인 제외)`);
});
