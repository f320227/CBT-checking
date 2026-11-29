#!/usr/bin/env node
// =============================================================================
// 실험 전 고정 기록 만들기 / 확인하기
//   node cli/freeze-check.mjs --write --note "리허설 후 실험 전 고정"   → freeze.json 생성 (커밋해서 남김)
//   node cli/freeze-check.mjs                                           → 지금 파일이 고정 기록과 같은지 확인
// =============================================================================
import fs from 'node:fs';
import { FREEZE_FILE, fingerprints, checkFreeze } from './freeze-lib.mjs';
import { parseArgs } from './io.mjs';

const args = parseArgs(process.argv.slice(2));
if (args.write) {
  const files = fingerprints();
  fs.writeFileSync(FREEZE_FILE, JSON.stringify({ created_at: new Date().toISOString(), note: typeof args.note === 'string' ? args.note : '', files }, null, 2) + '\n');
  console.log(`고정 기록을 만들었습니다: freeze.json (파일 ${Object.keys(files).length}개)`);
  console.log('이 파일을 커밋하고, 같은 커밋에 태그(예: experiment-freeze-v1)를 붙여 두세요.');
} else {
  const r = checkFreeze();
  if (!r.frozen) { console.log('아직 고정 기록(freeze.json)이 없습니다.'); process.exit(0); }
  console.log(`고정 시각: ${r.created_at}${r.note ? ` (${r.note})` : ''}`);
  if (r.changed.length || r.missing.length) {
    console.log(`고정 이후 바뀐 파일: ${[...r.changed, ...r.missing.map((f) => `${f}(없어짐)`)].join(', ')}`);
    process.exit(1);
  }
  console.log('고정 기록과 모두 같습니다.');
}
