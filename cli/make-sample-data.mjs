#!/usr/bin/env node
// =============================================================================
// 테스트용 합성 데이터 만들기 (실제 응시 기록이 아님)
// -----------------------------------------------------------------------------
// 사용법: node cli/make-sample-data.mjs  → data/sample_synthetic_*.csv 5개 생성
//
// 모든 파일 이름에 sample_synthetic이 들어가고, 첫 줄에 '# 합성 데이터(테스트용)'이 있습니다.
// 같은 seed(난수 시작값)로 만들기 때문에 매번 같은 데이터가 나옵니다.
//
// [합성 데이터에 넣은 가정 - 실제와 다를 수 있음]
//  - 혼자 풀기: 문항 난이도에 따라 시간이 크게 달라짐(쉬운 문항은 빨리 풂), 정답률은 사람마다 0.35~0.75 수준
//  - AI 도움 풀기: 촬영 → AI 풀이 → 전달에 걸리는 시간이 문항과 무관하게 비슷함(약 45~60초),
//    AI가 맞히면 정답, 틀리면 AI가 잘 고르는 오답을 그대로 받음
//  - 세트마다 2문항(4·8번)은 AI가 자주 틀리는 문항(맞힐 확률 0.2, 틀리면 거의 같은 오답)으로 가정
//  - 한 명(P07)은 AI 도움 세트에서 쉬운 문항 절반은 혼자 푼 '섞인' 경우로 가정
//  - 기록 이상(시간 누락·0·음수, 중복 문항, 정답표에 없는 문항)을 일부러 몇 개 넣음
// =============================================================================
import path from 'node:path';
import { toCSV } from '../src/csv.js';
import { ROOT, writeText } from './io.mjs';

const NOTICE = '합성 데이터(테스트용) - make-sample-data.mjs로 만든 가상의 데이터이며 실제 응시 기록이 아님';
const DATA_DIR = path.join(ROOT, 'data');

// ---- 재현 가능한 난수 (mulberry32) ----
function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = makeRandom(20261126);
const uniform = (lo, hi) => lo + (hi - lo) * rand();
const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const round1 = (v) => Math.round(v * 10) / 10;

// ---- 문항 만들기: 세트 X, Y 각 10문항 (번호 형식은 실제 문항과 같은 X01~X10, 정답은 무작위, 배점 2·3·4) ----
const ITEMS_PER_SET = 10;
const SETS = ['X', 'Y'];
const items = [];
for (const setId of SETS) {
  for (let i = 1; i <= ITEMS_PER_SET; i += 1) {
    const correct = 1 + Math.floor(rand() * 5);
    const others = [1, 2, 3, 4, 5].filter((v) => v !== correct);
    const aiWrong = pick(others);                                   // AI가 잘 고르는 오답
    const humanWrong = pick(others.filter((v) => v !== aiWrong));   // 사람이 잘 고르는 오답
    // 배점: 01~02 = 2점(쉬움), 03~07 = 3점(중간), 08~10 = 4점(어려움) — 새 문항 구성과 같은 형태
    const points = i <= 2 ? 2 : i <= 7 ? 3 : 4;
    const d = points === 2 ? uniform(0.15, 0.3) : points === 3 ? uniform(0.35, 0.6) : uniform(0.65, 0.85); // 난이도 (클수록 어려움)
    items.push({
      set_id: setId, item_id: `${setId}${String(i).padStart(2, '0')}`, points, correct, aiWrong, humanWrong, d,
      baseTime: 20 + 110 * d,                                       // 혼자 풀 때 기본 시간(초)
      // AI가 맞힐 확률. 세트마다 4·8번 문항은 'AI가 자주 틀리는 문항'으로 가정(그림·표 인식 실패 등):
      // 맞힐 확률 0.2, 틀리면 거의 항상 같은 오답(aiWrong)
      aiTrap: i === 4 || i === 8,
      pAi: i === 4 || i === 8 ? 0.2 : 0.97 - 0.25 * d,
    });
  }
}
const itemsOf = (setId) => items.filter((it) => it.set_id === setId);

// ---- 혼자 풀기 / AI 도움 풀기 모형 ----
function solveAlone(person, it) {
  const p = Math.min(0.95, Math.max(0.05, person.ability + 0.35 - 0.7 * it.d));
  const ok = rand() < p;
  const answer = ok ? it.correct : (rand() < 0.5 ? it.humanWrong : pick([1, 2, 3, 4, 5].filter((v) => v !== it.correct)));
  const time = it.baseTime * person.speed * Math.exp(0.35 * gauss()) * (ok ? 1 : 0.85);
  return { answer, time };
}
function aiAnswer(it) {
  return rand() < it.pAi ? it.correct : (rand() < (it.aiTrap ? 0.95 : 0.8) ? it.aiWrong : pick([1, 2, 3, 4, 5].filter((v) => v !== it.correct)));
}
function solveWithAi(person, it) {
  const time = person.relay * Math.exp(0.08 * gauss());
  return { answer: aiAnswer(it), time };
}

const responses = [];
const reference = [];
const labels = [];

// ---- 기준 그룹: R01~R24, 혼자 푼 세션만 (세트당 12세션) ----
for (let n = 1; n <= 24; n += 1) {
  const person = { id: `R${String(n).padStart(2, '0')}`, ability: uniform(0.35, 0.75), speed: uniform(0.7, 1.3) };
  const setId = n <= 12 ? 'X' : 'Y';
  for (const it of itemsOf(setId)) {
    const r = solveAlone(person, it);
    reference.push({ examinee_id: person.id, set_id: setId, seat_id: `R-${String(n).padStart(2, '0')}`, item_id: it.item_id, answer: r.answer, time_sec: round1(r.time) });
  }
}
// 기준 데이터에도 기록 이상 1건 (R05, X04 시간 누락)
reference.find((r) => r.examinee_id === 'R05' && r.item_id === 'X04').time_sec = '';

// ---- 실험 응시자: P01~P10, 세트 2개 (한 세트는 혼자, 한 세트는 AI 도움) ----
for (let n = 1; n <= 10; n += 1) {
  const id = `P${String(n).padStart(2, '0')}`;
  const person = { id, ability: uniform(0.35, 0.75), speed: uniform(0.7, 1.3), relay: uniform(45, 60) };
  // 좌석: 4행 × 5열 배치도 안에 앉힘 (P01~P05 → A-01~A-05, P06~P10 → B-01~B-05)
  const seat = `${n <= 5 ? 'A' : 'B'}-${String(((n - 1) % 5) + 1).padStart(2, '0')}`;
  const aiSet = n % 2 === 1 ? 'X' : 'Y';
  for (const setId of SETS) {
    const isAi = setId === aiSet;
    for (const it of itemsOf(setId)) {
      let r;
      if (isAi && id === 'P07' && it.d < 0.5) r = solveAlone(person, it); // 섞인 경우
      else r = isAi ? solveWithAi(person, it) : solveAlone(person, it);
      responses.push({ examinee_id: id, set_id: setId, seat_id: seat, item_id: it.item_id, answer: r.answer, time_sec: round1(r.time) });
    }
    labels.push({
      examinee_id: id, set_id: setId, condition: isAi ? 'ai' : 'normal',
      // P04의 혼자 푼 세트는 '도움을 받았다'고 자가 보고한 경우로 가정
      self_report_help: isAi || (id === 'P04') ? 'yes' : 'no',
    });
  }
}

// ---- 기록 이상 일부러 넣기 (행은 지우지 않음) ----
const find = (e, item) => responses.find((r) => r.examinee_id === e && r.item_id === item);
find('P02', 'X03').time_sec = '';    // 시간 누락
find('P03', 'Y05').time_sec = 0;     // 0초
find('P05', 'X07').time_sec = -3.2;  // 음수
find('P06', 'Y02').answer = '';      // 미응답 (기록 이상 아님, 오답 처리)
const dup = { ...find('P06', 'Y02'), answer: 3, time_sec: 12.4 };
responses.splice(responses.indexOf(find('P06', 'Y02')) + 1, 0, dup); // 같은 세션 중복 문항
responses.push({ examinee_id: 'P08', set_id: 'X', seat_id: 'B-03', item_id: 'X99', answer: 2, time_sec: 30.0 }); // 정답표에 없는 문항
// 10문항 중 5문항 시간 누락 → 유효 5문항(< min_items 6) → 판단 보류 예시
for (const item of ['Y01', 'Y02', 'Y03', 'Y04', 'Y05']) find('P10', item).time_sec = '';

// ---- AI 풀이 라이브러리: 사진 입력으로 문항마다 5번 풀이 (AI 3종을 번갈아) ----
const aiLibrary = [];
['ai_model_a', 'ai_model_b', 'ai_model_c', 'ai_model_a', 'ai_model_b'].forEach((name, idx) => {
  for (const it of items) {
    aiLibrary.push({ run_id: `RUN${idx + 1}`, ai_name: name, input_method: 'photo', set_id: it.set_id, item_id: it.item_id, ai_answer: aiAnswer(it), time_sec: round1(uniform(15, 40)) });
  }
});

// ---- 저장 ----
const save = (name, rows, cols) => writeText(path.join(DATA_DIR, name), toCSV(rows, cols, { notices: [NOTICE] }));
const recCols = ['examinee_id', 'set_id', 'seat_id', 'item_id', 'answer', 'time_sec'];
save('sample_synthetic_responses.csv', responses, recCols);
save('sample_synthetic_reference_responses.csv', reference, recCols);
// 합성 문항 배점표 (items.json과 같은 형식, 이미지는 없음)
writeText(path.join(DATA_DIR, 'sample_synthetic_items.json'), JSON.stringify(items.map((it) => ({ set_id: it.set_id, item_id: it.item_id, points: it.points, image: '' })), null, 2) + '\n');
save('sample_synthetic_answer_key.csv', items.map((it) => ({ set_id: it.set_id, item_id: it.item_id, correct_answer: it.correct })), ['set_id', 'item_id', 'correct_answer']);
save('sample_synthetic_labels.csv', labels, ['examinee_id', 'set_id', 'condition', 'self_report_help']);
save('sample_synthetic_ai_library.csv', aiLibrary, ['run_id', 'ai_name', 'input_method', 'set_id', 'item_id', 'ai_answer', 'time_sec']);

console.log(`[${NOTICE}]`);
console.log(`응시 기록 ${responses.length}행 (응시자 10명 × 세트 2개), 기준 그룹 ${reference.length}행 (세트당 12세션), AI 풀이 ${aiLibrary.length}행`);
console.log('저장: data/sample_synthetic_{responses,reference_responses,answer_key,labels,ai_library}.csv, sample_synthetic_items.json');
