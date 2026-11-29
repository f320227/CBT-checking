// =============================================================================
// CLI 공용 도우미 (Node 전용): 파일 읽기/쓰기, 명령줄 옵션 읽기
// 엔진 핵심(src/engine.js)은 이 파일을 쓰지 않습니다.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCSV, toCSV } from '../src/csv.js';

// patternguard 폴더 위치 (이 파일 기준으로 한 단계 위)
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const SYNTHETIC_NOTICE = '합성 데이터(테스트용) - 가정을 넣어 만든 데이터로 엔진 동작만 확인한 결과이며 실제 응시 기록·검증 결과가 아님';

/** 명령줄 옵션 읽기. 예) --sample, --data-dir data, --out-dir results */
export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const name = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[name] = true;
    else { args[name] = next; i += 1; }
  }
  return args;
}

/** CSV 파일 → 객체 배열. optional이면 파일이 없을 때 null 반환 */
export function readCSVFile(file, { optional = false } = {}) {
  if (!fs.existsSync(file)) {
    if (optional) return null;
    throw new Error(`파일이 없습니다: ${file}`);
  }
  return parseCSV(fs.readFileSync(file, 'utf8'));
}

/** 파일 안에 '합성 데이터(테스트용)' 표시가 있는지 (이름을 바꿔도 합성 데이터 표시가 빠지지 않도록) */
export function fileHasSyntheticMark(file) {
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('합성 데이터(테스트용)');
}

/** JSON 파일 읽기 */
export function readJSON(file) {
  if (!fs.existsSync(file)) throw new Error(`파일이 없습니다: ${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 폴더를 만들고 파일 쓰기 */
export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

/** 객체 배열을 CSV 파일로 저장 (엑셀 호환 BOM, 맨 위 안내 문구) */
export function writeCSV(file, rows, columns, notices = []) {
  writeText(file, toCSV(rows, columns, { notices, bom: true }));
}

/** config.json 읽기 */
export function loadConfig(file = path.join(ROOT, 'config.json')) {
  return readJSON(file);
}
