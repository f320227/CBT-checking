// =============================================================================
// CSV ↔ 객체 배열 변환 (브라우저·Node 공용, 외부 패키지 없음)
// -----------------------------------------------------------------------------
// - 첫 줄(주석 제외)은 열 이름(헤더)입니다.
// - '#'으로 시작하는 줄은 주석으로 보고 건너뜁니다.
//   (결과 파일 맨 위의 '# 합성 데이터(테스트용)' 같은 안내 문구용)
// - 큰따옴표로 감싼 칸 안의 쉼표, 줄바꿈, "" (따옴표 자체)를 처리합니다.
// - 엑셀이 붙이는 BOM(﻿)은 지웁니다.
// =============================================================================

/**
 * CSV 문자열 → 객체 배열
 * 예) "a,b\n1,2" → [{ a: "1", b: "2" }]
 * 값은 모두 문자열이며 앞뒤 공백을 지웁니다. 빈칸은 "" 입니다.
 */
export function parseCSV(text) {
  if (typeof text !== 'string') throw new Error('parseCSV: 문자열을 넣어 주세요.');
  const src = text.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let atLineStart = true;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue; } // "" → "
        inQuotes = false; i += 1; continue;
      }
      field += ch; i += 1; continue;
    }
    // 줄 맨 앞의 '#'은 주석 줄 → 줄 끝까지 건너뜀
    if (atLineStart && ch === '#') {
      while (i < src.length && src[i] !== '\n') i += 1;
      i += 1;
      continue;
    }
    atLineStart = false;
    if (ch === '"') { inQuotes = true; i += 1; continue; }
    if (ch === ',') { row.push(field); field = ''; i += 1; continue; }
    if (ch === '\r') { i += 1; continue; }
    if (ch === '\n') {
      row.push(field); rows.push(row);
      row = []; field = ''; atLineStart = true; i += 1;
      continue;
    }
    field += ch; i += 1;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }

  // 완전히 빈 줄은 버림
  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
  if (nonEmpty.length === 0) return [];

  const header = nonEmpty[0].map((h) => h.trim());
  return nonEmpty.slice(1).map((r) => {
    const obj = {};
    header.forEach((h, idx) => { obj[h] = (r[idx] === undefined ? '' : r[idx]).trim(); });
    return obj;
  });
}

/** 칸 하나를 CSV 규칙에 맞게 감싸기 */
function escapeField(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\r\n]/.test(s) || s.startsWith('#') || s !== s.trim()) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * 객체 배열 → CSV 문자열
 * @param rows    객체 배열
 * @param columns 열 이름 배열 (생략하면 첫 행의 키 사용)
 * @param options { notices: ['안내 문구', ...] } → 맨 위에 '# 안내 문구' 줄로 넣음
 *                { bom: true } → 엑셀에서 한글이 깨지지 않게 BOM을 붙임
 */
export function toCSV(rows, columns, options = {}) {
  const cols = columns || (rows.length > 0 ? Object.keys(rows[0]) : []);
  const lines = [];
  for (const n of options.notices || []) lines.push(`# ${String(n).replace(/[\r\n]+/g, ' ')}`);
  lines.push(cols.map(escapeField).join(','));
  for (const r of rows) lines.push(cols.map((c) => escapeField(r[c])).join(','));
  return (options.bom ? '﻿' : '') + lines.join('\n') + '\n';
}
