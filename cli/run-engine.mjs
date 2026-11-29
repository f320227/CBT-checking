#!/usr/bin/env node
// =============================================================================
// run-engine: data/ 파일을 읽어 엔진을 실행하고 results/에 저장합니다.
// -----------------------------------------------------------------------------
// 사용법
//   node cli/run-engine.mjs            → data/responses.csv 등 → results/
//   node cli/run-engine.mjs --sample   → data/sample_synthetic_*.csv → results/sample_synthetic/
//   옵션: --data-dir <폴더> --prefix <파일명 앞부분> --out-dir <폴더> --config <config.json 경로>
//
// 이 스크립트는 평가 단계 전용 파일(실험 방식 정보)을 읽지 않습니다. (블라인드 유지)
// 읽는 파일: responses, reference_responses, answer_key, ai_library(선택) 네 가지뿐입니다.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { runEngine } from '../src/engine.js';
import { isAppCheckId } from '../src/recorder.js';
import { ROOT, SYNTHETIC_NOTICE, parseArgs, readCSVFile, writeText, writeCSV, loadConfig, fileHasSyntheticMark } from './io.mjs';
import { drawScatter, panelsFromSessions } from './svg.mjs';
import { checkFreeze } from './freeze-lib.mjs';

function main() {
  const args = parseArgs(process.argv.slice(2));
  const prefix = args.prefix || (args.sample ? 'sample_synthetic_' : '');
  const dataDir = path.resolve(args['data-dir'] || path.join(ROOT, 'data'));
  const outDir = path.resolve(args['out-dir'] || path.join(ROOT, 'results', args.sample ? 'sample_synthetic' : ''));
  const config = loadConfig(args.config ? path.resolve(args.config) : undefined);

  const files = {
    records: path.join(dataDir, `${prefix}responses.csv`),
    reference: path.join(dataDir, `${prefix}reference_responses.csv`),
    answerKey: path.join(dataDir, `${prefix}answer_key.csv`),
    aiLibrary: path.join(dataDir, `${prefix}ai_library.csv`),
  };
  // 입력 파일명에 sample_synthetic이 있거나, 파일 안에 '합성 데이터(테스트용)' 표시가 있으면 합성 데이터로 보고 모든 출력에 표시
  const isSynthetic = Object.values(files).some((f) => path.basename(f).includes('sample_synthetic') || fileHasSyntheticMark(f));

  const records = readCSVFile(files.records);
  const answerKey = readCSVFile(files.answerKey);
  const referenceRecords = readCSVFile(files.reference, { optional: config.baseline_source !== 'reference_file' }) || [];
  // 문항 배점 (난이도 구분용): --items > 데이터 폴더의 {prefix}items.json > items/items.json
  const itemsFile = args.items ? path.resolve(args.items)
    : (fs.existsSync(path.join(dataDir, `${prefix}items.json`)) ? path.join(dataDir, `${prefix}items.json`) : path.join(ROOT, 'items', 'items.json'));
  const items = fs.existsSync(itemsFile) ? JSON.parse(fs.readFileSync(itemsFile, 'utf8')) : null;
  const aiRows = readCSVFile(files.aiLibrary, { optional: true });
  const aiLibrary = aiRows && aiRows.length > 0 ? aiRows : null;

  const { sessions, thresholds, warnings, dashboard } = runEngine({ records, referenceRecords, answerKey, aiLibrary, items, config });

  // 실험 전 고정 기록(freeze.json)이 있으면, 그 뒤로 규칙·문항·엔진 파일이 바뀌었는지 확인
  const freeze = checkFreeze();
  const freezeNotes = freeze.frozen && (freeze.changed.length || freeze.missing.length)
    ? [`고정(${freeze.created_at}) 이후 바뀐 파일: ${[...freeze.changed, ...freeze.missing].join(', ')}`] : [];
  // 응시자 번호가 T로 시작하는 기록(앱 점검용·리허설)이 있으면 결과 맨 위에 표시
  const checkIds = [...new Set(records.map((r) => String(r.examinee_id).trim()).filter(isAppCheckId))];
  const checkNotes = checkIds.length ? [`앱 점검용 기록(${checkIds.join(', ')}) 포함 - 실험 데이터 아님`] : [];
  const notices = [...(isSynthetic ? [SYNTHETIC_NOTICE] : []), ...checkNotes, ...freezeNotes, ...dashboard.notices];

  // 1) session_scores.csv (확인 우선순위 순: 점수 높은 순 → 다른 트랙 점수 → 축 규칙 수)
  const R = ['rule_reversal', 'rule_ai_match', 'rule_time_reversal', 'rule_time_constancy', 'rule_floor_time'];
  const scoreRows = sessions.map((s, i) => ({
    rank: i + 1,
    session_id: s.session_id, examinee_id: s.examinee_id, set_id: s.set_id, seat_id: s.seat_id,
    score: s.score, top_track: s.top_track ? s.tracks[s.top_track].name : '',
    ...Object.fromEntries(Object.entries(s.tracks).map(([k, v]) => [`track_${k}_score`, v.score])),
    other_score: s.other_score, axis_hits: s.axis_hits, stage: s.stage, summary: s.summary,
    ...Object.fromEntries(R.flatMap((r) => [
      [`${r}_status`, s.rules[r].status], [`${r}_points`, s.rules[r].points],
      [`${r}_value`, s.rules[r].value ?? ''], [`${r}_boundary`, s.rules[r].boundary ?? ''],
    ])),
    // A·C는 규칙 값으로도 위에 있음. B는 A의 인정 조건 (반올림하지 않은 값)
    A: s.A === null ? '' : String(s.A),
    B: s.B === null ? '' : String(s.B),
    C: s.C === null ? '' : String(s.C),
    n_correct: s.n_correct, n_items_total: s.n_items_total,
    n_rows: s.n_rows, n_time_valid: s.n_time_valid, n_record_issues: s.n_record_issues,
    n_reference_sessions: s.n_reference_sessions,
    reasons: s.reasons.join(' / '),
    notes: s.notes.join(' / '),
  }));
  writeCSV(path.join(outDir, 'session_scores.csv'), scoreRows, Object.keys(scoreRows[0]), notices);

  // 2) thresholds.json (evaluate가 이 파일을 그대로 씁니다)
  writeText(path.join(outDir, 'thresholds.json'), JSON.stringify({
    _notices: notices,
    source_files: { reference: path.basename(files.reference), answer_key: path.basename(files.answerKey) },
    ...thresholds,
  }, null, 2));

  // 3) warnings.csv
  const warnCols = ['source', 'type', 'session_id', 'set_id', 'item_id', 'metric', 'message'];
  writeCSV(path.join(outDir, 'warnings.csv'), warnings, warnCols, notices);

  // 4) dashboard.json (좌석별 단계·해당 수·지표별 해당 여부·사유)
  writeText(path.join(outDir, 'dashboard.json'), JSON.stringify({ _notices: notices, ...dashboard }, null, 2));

  // 5) scatter.svg (단색)
  const plotRows = sessions.map((s) => ({ ...s }));
  const svg = drawScatter({
    title: '패턴가드 엔진 결과 - 참고 값 A(가로) × C(세로), 점 옆 숫자 = 규칙 점수',
    notices,
    panels: panelsFromSessions(plotRows, thresholds, () => 'session'),
    groups: [{ name: 'session', color: '#257de0', shape: 'circle' }],
  });
  writeText(path.join(outDir, 'scatter.svg'), svg);

  // 콘솔 요약
  console.log(isSynthetic ? `\n[${SYNTHETIC_NOTICE}]` : '');
  for (const n of dashboard.notices) console.log(`⚠ ${n}`);
  console.log(`기준 데이터 출처: ${thresholds.baseline_source}`);
  if (thresholds.by_set) {
    for (const [setId, t] of Object.entries(thresholds.by_set)) {
      const b = (r) => (t.rules[r].value === null ? '계산 불가' : Number(t.rules[r].value).toFixed(2));
      console.log(`  세트 ${setId}: 기준 세션 ${t.n_reference_sessions}개 | 쉬움 ${t.difficulty.easy.join(',') || '-'} / 어려움 ${t.difficulty.hard.join(',') || '-'} | AI 오답 문항 ${t.ai_wrong_items ? t.ai_wrong_items.map((x) => x.item_id).join(',') || '없음' : '라이브러리 없음'}`);
      const rev = (t.rules.rule_reversal.by_easy || []).map((x) => `쉬움 ${x.easy_rate.toFixed(2)}→${x.value === null ? '계산 불가' : x.value.toFixed(2)}`).join(', ') || '계산 불가';
      console.log(`    전체 사용 트랙: A≤${b('rule_time_constancy')} (정답률 ${config.rules?.accuracy_gate_min ?? 0.6} 이상일 때만) · C≥${b('rule_floor_time')}  (${t.rules.rule_floor_time.method_text})`);
      console.log(`    선별 사용 트랙: ①≥[${rev}] (${t.rules.rule_reversal.method_text}) · ②>${b('rule_ai_match')} · ③≤${b('rule_time_reversal')}`);
    }
  }
  console.log(`판단 대상 ${sessions.length}세션: ` + Object.entries(dashboard.stage_counts).map(([k, v]) => `${k} ${v}/${sessions.length}`).join(', '));
  console.log(`경고 ${warnings.length}건 → ${path.relative(process.cwd(), path.join(outDir, 'warnings.csv'))}`);
  console.log(`저장 위치: ${path.relative(process.cwd(), outDir) || '.'}/ (session_scores.csv, thresholds.json, warnings.csv, dashboard.json, scatter.svg)`);
}

try {
  main();
} catch (e) {
  console.error(`오류: ${e.message}`);
  process.exit(1);
}
