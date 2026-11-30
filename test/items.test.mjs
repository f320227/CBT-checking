// =============================================================================
// 문항 설정 테스트: 업로드된 items.json·practice.json 형식, 이미지 21개 경로, 제한 시간, 앱 점검용 번호
// 실행: node --test test/items.test.mjs
// =============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { indexItems, practiceItem, isAppCheckId } from '../src/recorder.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJSON = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const items = readJSON('items/items.json');
const practice = readJSON('items/practice.json');
const config = readJSON('config.json');

/** PNG 파일인지, 가로·세로 크기 */
function pngSize(file) {
  const b = fs.readFileSync(file);
  assert.ok(b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), `${file}: PNG가 아님`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test('문항 v3: 세트당 12문항, 번호 X01~X12 / Y01~Y12, 앱이 업로드 형식을 그대로 읽음', () => {
  const { itemsBySet, imageOf } = indexItems(items);
  assert.deepEqual(Object.keys(itemsBySet), config.exam.sets);
  for (const setId of config.exam.sets) {
    assert.equal(itemsBySet[setId].length, 12, `세트 ${setId}`);
    assert.deepEqual(itemsBySet[setId], Array.from({ length: 12 }, (_, i) => `${setId}${String(i + 1).padStart(2, '0')}`));
  }
  assert.equal(Object.keys(imageOf).length, 24);
  // 연습 문항: 업로드 형식(배열)과 예전 형식(객체) 모두 읽음
  assert.deepEqual(practiceItem(practice), { item_id: 'P01', image: 'items/P01.png' });
  assert.deepEqual(practiceItem({ item_id: 'p', image: 'a.png' }), { item_id: 'p', image: 'a.png' });
  // 문항 파일에 정답 정보가 없음
  for (const it of [...items, ...practice]) assert.ok(!('correct_answer' in it) && !('answer' in it));
});

test('문항 v3: 세트마다 배점 2점 3개(01~03)·3점 6개(04~09)·4점 3개(10~12) → 쉬움·중간·어려움이 모두 있음', () => {
  for (const setId of config.exam.sets) {
    const pts = items.filter((it) => it.set_id === setId).map((it) => it.points);
    assert.deepEqual(pts, [2, 2, 2, 3, 3, 3, 3, 3, 3, 4, 4, 4], `세트 ${setId}`);
  }
});

test('이미지: 25개 경로(본 문항 24 + 연습 1)가 모두 실제 PNG 파일이고, 자리표시 이미지는 쓰지 않음', () => {
  const paths = [...items.map((it) => it.image), practiceItem(practice).image];
  assert.equal(paths.length, 25);
  assert.equal(new Set(paths).size, 25);
  const sizes = [];
  for (const p of paths) {
    const file = path.join(ROOT, p);
    assert.ok(fs.existsSync(file), `없는 파일: ${p}`);
    const [w, h] = pngSize(file);
    assert.ok(w > 0 && h > 0);
    sizes.push(`${path.basename(p)} ${w}×${h}`);
  }
  assert.ok(!paths.some((p) => p.includes('placeholder')), '자리표시 이미지가 문항으로 지정됨');
  assert.ok(fs.existsSync(path.join(ROOT, 'items/placeholder.svg')), '자리표시 이미지 파일은 지우지 않음');
  const appCode = fs.readFileSync(path.join(ROOT, 'src/exam-app.js'), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
  assert.ok(!appCode.includes('placeholder.svg'), '응시 화면 코드가 자리표시 이미지를 사용함');
  console.log(`    25개 확인: ${sizes.slice(0, 3).join(', ')} …`);
});

test('설정: 세트당 제한 시간 40분 (문항 v3, 12문항)', () => {
  assert.equal(config.exam.time_limit_min, 40);
});

test('앱 점검용 번호: T로 시작하는 번호만 해당', () => {
  for (const id of ['T01', 'T02', 't3', 'T100']) assert.equal(isAppCheckId(id), true, id);
  for (const id of ['P01', 'R01', 'TT1', 'T', 'AT01', '', null]) assert.equal(isAppCheckId(id), false, String(id));
});
