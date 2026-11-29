#!/usr/bin/env node
// =============================================================================
// 응시 파일 정리(병합) - 명령줄 버전 (로직은 src/merge.js, 클릭 버전은 tools.html)
// 사용법: node cli/merge-results.mjs --in data/private/collected --out data/private
//   리허설: --rehearsal 을 붙이면 앱 점검용(T) 기록을 실험처럼 정리 (분석 과정 연습용, 결과에 표시)
//   AI 풀이 라이브러리: AI01, AI02… 기록은 ai_library.csv로 따로 저장. --ai-name, --input-method로 이름·입력 방식 지정
//   --in  : 응시자별 파일(P01_responses.csv …)과 배정표(assignment.csv)를 모아 둔 폴더
//   --out : 합친 파일을 저장할 폴더 (기본 data/private, 저장소에 올라가지 않음)
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { mergeFiles } from '../src/merge.js';
import { ROOT, parseArgs, loadConfig, writeText } from './io.mjs';

function main() {
  const args = parseArgs(process.argv.slice(2));
  const inDir = path.resolve(args.in || path.join(ROOT, 'data', 'private', 'collected'));
  const outDir = path.resolve(args.out || path.join(ROOT, 'data', 'private'));
  if (!fs.existsSync(inDir)) throw new Error(`모아 둔 파일 폴더가 없습니다: ${inDir}`);
  const names = fs.readdirSync(inDir).filter((n) => n.toLowerCase().endsWith('.csv')).sort();
  if (names.length === 0) throw new Error(`${inDir}에 CSV 파일이 없습니다.`);
  const files = names.map((n) => ({ name: n, text: fs.readFileSync(path.join(inDir, n), 'utf8') }));
  const { outputs, summary, warnings, synthetic } = mergeFiles(files, loadConfig(), {
    rehearsal: Boolean(args.rehearsal),
    aiName: typeof args['ai-name'] === 'string' ? args['ai-name'] : '',             // 예: --ai-name "ChatGPT-4o"
    inputMethod: typeof args['input-method'] === 'string' ? args['input-method'] : '', // 예: --input-method "camera_phone_earphone"
  });

  for (const [name, text] of Object.entries(outputs)) writeText(path.join(outDir, name), text);
  const report = [
    `파일 정리 결과 (${new Date().toISOString()})`,
    synthetic ? '※ 합성 데이터(테스트용)가 섞인 입력입니다.' : '',
    `읽은 파일 ${files.length}개: ${summary.files.map((f) => `${f.name}[${f.kind}, ${f.rows}행]`).join(', ')}`,
    `${args.rehearsal ? '실험처럼 정리한 세션(리허설: P+T)' : '실험(P) 세션'} ${summary.experiment_sessions}개, 기준 그룹(R) 세션 ${summary.reference_sessions_used}개 ${JSON.stringify(summary.reference_sessions_by_set)}, 앱 점검용(T) 세션 ${summary.app_check_sessions}개, AI 풀이 라이브러리 실행 ${JSON.stringify(summary.ai_library_runs)}, 조건표 ${summary.labels_rows}행`,
    `만든 파일: ${Object.keys(outputs).join(', ') || '없음'}`,
    '',
    `경고 ${warnings.length}건`,
    ...warnings.map((w) => `- ${w}`),
  ].filter((l) => l !== '').join('\n');
  writeText(path.join(outDir, 'merge_report.txt'), report + '\n');
  console.log(report);
  console.log(`\n저장 위치: ${outDir}`);
}

try { main(); } catch (e) { console.error(`오류: ${e.message}`); process.exit(1); }
