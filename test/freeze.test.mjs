// 실험 전 고정(freeze) 확인 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fingerprints, checkFreeze, freezeTargets } from '../cli/freeze-lib.mjs';

test('고정: 지금 파일로 기록하면 같음, 지문이 다르면 바뀐 파일로 알려 줌', () => {
  const targets = freezeTargets();
  assert.ok(targets.includes('config.json') && targets.includes('src/engine.js') && targets.includes('items/X01.png'));
  const nItems = JSON.parse(fs.readFileSync(new URL('../items/items.json', import.meta.url), 'utf8')).length;
  assert.equal(targets.filter((f) => f.endsWith('.png')).length, nItems + 1); // 본 문항 + 연습 1
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-freeze-')), 'freeze.json');
  const files = fingerprints();
  fs.writeFileSync(tmp, JSON.stringify({ created_at: 'x', files }));
  assert.deepEqual(checkFreeze(tmp).changed, []);
  fs.writeFileSync(tmp, JSON.stringify({ created_at: 'x', files: { ...files, 'config.json': '0'.repeat(64) } }));
  assert.deepEqual(checkFreeze(tmp).changed, ['config.json']);
  assert.equal(checkFreeze(path.join(path.dirname(tmp), 'none.json')).frozen, false);
});
