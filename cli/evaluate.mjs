#!/usr/bin/env node
// =============================================================================
// evaluate: 저장된 엔진 결과 + labels.csv로 평가표를 만듭니다.
// -----------------------------------------------------------------------------
// 사용법
//   node cli/evaluate.mjs            → results/ + data/labels.csv
//   node cli/evaluate.mjs --sample   → results/sample_synthetic/ + data/sample_synthetic_labels.csv
//   옵션: --results-dir <폴더> --labels <labels.csv 경로>
//
// 중요: 기준값을 다시 계산하거나 조정하지 않습니다.
//       results/thresholds.json과 session_scores.csv에 저장된 값을 그대로 읽어 씁니다.
//       (엔진 함수를 불러오지 않습니다.)
// 출력: evaluation.md, scatter_labeled.svg
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, SYNTHETIC_NOTICE, parseArgs, readCSVFile, readJSON, writeText, fileHasSyntheticMark } from './io.mjs';
import { drawScatter, panelsFromSessions } from './svg.mjs';

const STAGES = ['확인 필요', '관찰', '정상 범위', '판단 보류'];
const CONDITIONS = ['normal', 'ai'];

const num = (v) => (v === '' || v === undefined || v === null ? null : Number(v));
const f3 = (v) => (v === null || !Number.isFinite(v) ? '계산 불가' : v.toFixed(3));
const f1 = (v) => (v === null || !Number.isFinite(v) ? '계산 불가' : `${v.toFixed(1)}초`);
const ratio = (a, b) => (b === 0 ? `${a}/0 (분모 0, 계산 불가)` : `${a}/${b} (${(a / b).toFixed(3)})`);

function main() {
  const args = parseArgs(process.argv.slice(2));
  const resultsDir = path.resolve(args['results-dir'] || path.join(ROOT, 'results', args.sample ? 'sample_synthetic' : ''));
  const labelsFile = path.resolve(args.labels || path.join(ROOT, 'data', args.sample ? 'sample_synthetic_labels.csv' : 'labels.csv'));

  // ---- 저장된 결과 그대로 읽기 ----
  const thresholds = readJSON(path.join(resultsDir, 'thresholds.json'));
  const scores = readCSVFile(path.join(resultsDir, 'session_scores.csv')).map((r) => ({
    ...r, A: num(r.A), B: num(r.B), C: num(r.C), score: num(r.score),
  }));
  const labels = readCSVFile(labelsFile);

  const isSynthetic = path.basename(labelsFile).includes('sample_synthetic') || fileHasSyntheticMark(labelsFile)
    || (thresholds._notices || []).some((n) => n.includes('합성 데이터'));

  // ---- 결과와 라벨 합치기 (examinee_id + set_id) ----
  const labelMap = new Map(labels.map((l) => [`${l.examinee_id}|${l.set_id}`, l]));
  const joined = [];
  const unmatchedScores = [];
  for (const s of scores) {
    const l = labelMap.get(s.session_id);
    if (!l) { unmatchedScores.push(s.session_id); continue; }
    joined.push({ ...s, condition: l.condition, self_report_help: l.self_report_help });
  }
  const scoreIds = new Set(scores.map((s) => s.session_id));
  const unmatchedLabels = labels.map((l) => `${l.examinee_id}|${l.set_id}`).filter((id) => !scoreIds.has(id));

  // ---- 상단 경고 ----
  const notices = [];
  if (isSynthetic) notices.push(SYNTHETIC_NOTICE);
  for (const n of thresholds._notices || []) if (!notices.includes(n)) notices.push(n);
  const minSample = 8;
  if (joined.length < minSample && !notices.some((n) => n.startsWith('표본 부족'))) {
    notices.push(`표본 부족 (평가 세션 ${joined.length}개 < ${minSample}개)`);
  }
  const minRef = (thresholds.config_used && thresholds.config_used.min_reference_per_set) || 5;
  for (const [setId, t] of Object.entries(thresholds.by_set || {})) {
    const msg = `세트 ${setId}: 기준 데이터 부족 (기준 세션 ${t.n_reference_sessions}개 < ${minRef}개)`;
    if (t.n_reference_sessions < minRef && !notices.includes(msg)) notices.push(msg);
  }

  // ---- 집계 ----
  const byCond = (c) => joined.filter((s) => s.condition === c);
  const count = (c, stage) => byCond(c).filter((s) => s.stage === stage).length;
  const nAi = byCond('ai').length;
  const nNormal = byCond('normal').length;

  const L = [];
  for (const n of notices) L.push(`> ⚠️ **${n}**`);
  if (notices.length) L.push('');
  L.push('# 패턴가드 엔진 평가표');
  L.push('');
  L.push(`- 평가 시각: ${new Date().toISOString()}`);
  L.push(`- 사용한 결과 폴더: \`${path.relative(ROOT, resultsDir) || '.'}\``);
  L.push(`- 사용한 라벨 파일: \`${path.basename(labelsFile)}\``);
  L.push(`- 기준값: \`thresholds.json\`에 저장된 값을 그대로 사용 (계산 시각 ${thresholds.computed_at}, baseline_source = \`${thresholds.baseline_source}\`). 평가 단계에서 기준값을 다시 계산하거나 조정하지 않음.`);
  L.push('- 이 문서는 숫자와 분모만 적습니다. 비율은 `해당 수/분모 (소수)` 형식입니다.');
  L.push('');

  L.push('## 1. 저장된 기준 (규칙 경계)');
  L.push('');
  if (thresholds.by_set) {
    const rc = thresholds.config_used && thresholds.config_used.rules;
    if (rc) L.push(`- 점수: 정답률 역전 ${rc.weights.accuracy_inversion}점, AI 오답 일치 ${rc.weights.ai_wrong_match}점, 난이도-시간 역전 ${rc.weights.time_inversion}점 · 표시 기준 ${rc.display_threshold}점 이상 = '확인 필요'`);
    L.push('');
    L.push('| 세트 | 기준 세션 수 | 쉬운 문항 / 어려운 문항 | 정답률 역전 경계 | AI 오답 일치 경계 (AI가 자주 틀리는 문항 수) | 시간 역전 경계 |');
    L.push('|---|---|---|---|---|---|');
    const bd = (b) => (b.value === null ? '계산 불가' : `${Number(b.value).toFixed(2)} (${b.method_text})`);
    for (const [setId, t] of Object.entries(thresholds.by_set)) {
      L.push(`| ${setId} | ${t.n_reference_sessions} | ${t.difficulty.easy.join(', ')} / ${t.difficulty.hard.join(', ')} | ${bd(t.rules.accuracy_inversion)} | ${bd(t.rules.ai_wrong_match)} (${t.ai_error_items ? t.ai_error_items.length : '라이브러리 없음'}) | ${bd(t.rules.time_inversion)} |`);
    }
  } else {
    L.push('same_round 모드: 세션마다 기준값이 다르며 `thresholds.json`의 `by_session`에 저장되어 있음.');
  }
  L.push('');

  L.push('## 2. 탐지율과 오탐률');
  L.push('');
  L.push('| 항목 | 정의 | 값 |');
  L.push('|---|---|---|');
  L.push(`| 탐지율 | '확인 필요'인 ai 세션 수 / 전체 ai 세션 수 | ${ratio(count('ai', '확인 필요'), nAi)} |`);
  L.push(`| 오탐률 | '확인 필요'인 normal 세션 수 / 전체 normal 세션 수 | ${ratio(count('normal', '확인 필요'), nNormal)} |`);
  L.push('');
  L.push(`- 분모에는 '판단 보류' 세션도 포함됨 (ai ${count('ai', '판단 보류')}개, normal ${count('normal', '판단 보류')}개).`);
  L.push('');

  L.push('## 3. 단계 × 조건 세션 수');
  L.push('');
  L.push('| 단계 | normal | ai |');
  L.push('|---|---|---|');
  for (const st of STAGES) L.push(`| ${st} | ${count('normal', st)}/${nNormal} | ${count('ai', st)}/${nAi} |`);
  L.push(`| 합계 | ${nNormal} | ${nAi} |`);
  L.push('');

  L.push('## 4. 규칙별 해당 세션 수');
  L.push('');
  L.push('| 규칙 | normal 해당 | ai 해당 | normal 계산 불가 | ai 계산 불가 |');
  L.push('|---|---|---|---|---|');
  for (const [r, name] of [['accuracy_inversion', '1 정답률 역전 (축)'], ['ai_wrong_match', '2 AI 오답 일치 (축)'], ['time_inversion', '3 난이도-시간 역전 (가점)']]) {
    const n = (c, st) => byCond(c).filter((s) => s[`${r}_status`] === st).length;
    L.push(`| ${name} | ${n('normal', '해당')}/${nNormal} | ${n('ai', '해당')}/${nAi} | ${n('normal', '계산 불가')}/${nNormal} | ${n('ai', '계산 불가')}/${nAi} |`);
  }
  L.push('');
  L.push('### 점수 분포');
  L.push('');
  L.push('| 점수 | normal | ai |');
  L.push('|---|---|---|');
  const scoresSeen = [...new Set(joined.map((s) => s.score))].filter(Number.isFinite).sort((a, b) => b - a);
  for (const sc of scoresSeen) L.push(`| ${sc} | ${byCond('normal').filter((s) => s.score === sc).length}/${nNormal} | ${byCond('ai').filter((s) => s.score === sc).length}/${nAi} |`);
  L.push('');

  L.push('## 5. 응시자별 normal 세션 vs ai 세션');
  L.push('');
  L.push('| 응시자 | normal 세트 | 점수 | B | 단계 | ai 세트 | 점수 | B | 단계 |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  const examinees = [...new Set(joined.map((s) => s.examinee_id))].sort();
  for (const e of examinees) {
    const n = joined.find((s) => s.examinee_id === e && s.condition === 'normal');
    const a = joined.find((s) => s.examinee_id === e && s.condition === 'ai');
    const cell = (s) => (s ? `${s.set_id} | ${s.score} | ${f3(s.B)} | ${s.stage}` : '- | - | - | -');
    L.push(`| ${e} | ${cell(n)} | ${cell(a)} |`);
  }
  L.push('');

  L.push('## 6. 도움을 받았다고 자가 보고한 normal 세션 (self_report_help = yes)');
  L.push('');
  const selfYes = byCond('normal').filter((s) => s.self_report_help === 'yes');
  if (selfYes.length === 0) {
    L.push(`- 없음 (0/${nNormal})`);
  } else {
    L.push(`- ${selfYes.length}/${nNormal} 세션`);
    L.push('');
    L.push('| 세션 | 좌석 | 점수 | B | 단계 | 사유 |');
    L.push('|---|---|---|---|---|---|');
    for (const s of selfYes) L.push(`| ${s.session_id} | ${s.seat_id} | ${s.score} | ${f3(s.B)} | ${s.stage} | ${s.reasons || '-'} |`);
  }
  L.push('');

  L.push('## 7. 세션별 상세');
  L.push('');
  L.push('| 세션 | 조건 | 단계 | 요약 | 사유 |');
  L.push('|---|---|---|---|---|');
  for (const s of joined) L.push(`| ${s.session_id} | ${s.condition} | ${s.stage} | ${s.summary} | ${s.reasons || '-'} |`);
  L.push('');

  L.push('## 8. 매칭 확인');
  L.push('');
  L.push(`- 결과와 라벨이 모두 있는 세션: ${joined.length}/${scores.length}`);
  L.push(`- 라벨이 없는 결과 세션: ${unmatchedScores.length ? unmatchedScores.join(', ') : '없음'}`);
  L.push(`- 결과가 없는 라벨 세션: ${unmatchedLabels.length ? unmatchedLabels.join(', ') : '없음'}`);
  L.push('');

  L.push('## 9. 확인된 사실과 가설의 구분');
  L.push('');
  L.push('**확인된 사실 (이 파일들로 계산한 값)**');
  L.push('');
  L.push('- 위 표의 숫자는 저장된 `session_scores.csv`, `thresholds.json`과 라벨 파일을 합쳐 센 값이다.');
  L.push('');
  L.push('**가설 (이 평가로 검증되지 않음)**');
  L.push('');
  L.push('- AI 도움 풀이는 어려운 문항을 쉬운 문항보다 잘 맞히는 정답률 역전, AI가 틀리는 문항에서 같은 오답, 어려운 문항을 빨리 맞히는 시간 역전이 나타난다는 가정.');
  if (isSynthetic) {
    L.push('- 이 데이터는 위 가정을 넣어 만든 합성 데이터이므로, 여기의 탐지율·오탐률은 엔진이 정해진 규칙대로 움직이는지 확인하는 용도이며 실제 시험 환경에서의 성능을 나타내지 않는다.');
  } else {
    L.push(`- 표본 ${joined.length}세션의 결과이며, 다른 응시자·문항·AI 도구·전달 방식에서 같은 숫자가 나온다는 근거는 아니다.`);
  }
  L.push('');

  writeText(path.join(resultsDir, 'evaluation.md'), L.join('\n'));

  // ---- 조건별 색 구분 산점도 ----
  const svg = drawScatter({
    title: '패턴가드 평가 - 참고 값 A(가로) × C(세로), 점 옆 숫자 = 규칙 점수, 조건별 색 구분',
    notices,
    panels: panelsFromSessions(joined, thresholds, (s) => s.condition),
    groups: [
      { name: 'normal', color: '#257de0', shape: 'circle' },
      { name: 'ai', color: '#f47230', shape: 'triangle' },
    ],
  });
  writeText(path.join(resultsDir, 'scatter_labeled.svg'), svg);

  for (const n of notices) console.log(`⚠ ${n}`);
  console.log(`탐지율: ${ratio(count('ai', '확인 필요'), nAi)} | 오탐률: ${ratio(count('normal', '확인 필요'), nNormal)}`);
  console.log(`저장: ${path.relative(process.cwd(), resultsDir) || '.'}/evaluation.md, scatter_labeled.svg`);
  if (!fs.existsSync(path.join(resultsDir, 'evaluation.md'))) process.exit(1);
}

try {
  main();
} catch (e) {
  console.error(`오류: ${e.message}`);
  process.exit(1);
}
