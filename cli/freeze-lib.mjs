// =============================================================================
// 실험 전 고정(freeze) 도우미 - 판정 규칙·문항·엔진 파일의 지문(SHA-256)을 기록하고 비교
// 실험 결과를 본 뒤 기준이나 규칙을 바꾸지 않았다는 근거를 남기기 위한 것입니다.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './io.mjs';

export const FREEZE_FILE = path.join(ROOT, 'freeze.json');

/** 고정 대상 파일 목록: 설정, 엔진·기록기, 문항 설정과 문항 이미지 */
export function freezeTargets() {
  const images = fs.readdirSync(path.join(ROOT, 'items')).filter((n) => /\.(png|jpe?g)$/i.test(n)).sort().map((n) => `items/${n}`);
  return ['config.json', 'src/engine.js', 'src/recorder.js', 'src/csv.js', 'items/items.json', 'items/practice.json', ...images];
}

/** 파일 지문 계산 */
export function fingerprints(files = freezeTargets()) {
  return Object.fromEntries(files.map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex')]));
}

/**
 * 고정 기록과 지금 파일 비교
 * @returns { frozen: bool, changed: [파일], missing: [파일], created_at }
 */
export function checkFreeze(freezeFile = FREEZE_FILE) {
  if (!fs.existsSync(freezeFile)) return { frozen: false, changed: [], missing: [] };
  const saved = JSON.parse(fs.readFileSync(freezeFile, 'utf8'));
  const changed = [];
  const missing = [];
  for (const [f, hash] of Object.entries(saved.files)) {
    if (!fs.existsSync(path.join(ROOT, f))) { missing.push(f); continue; }
    if (fingerprints([f])[f] !== hash) changed.push(f);
  }
  const added = freezeTargets().filter((f) => !(f in saved.files));
  return { frozen: true, changed: [...changed, ...added.map((f) => `${f}(새 파일)`)], missing, created_at: saved.created_at, note: saved.note };
}
