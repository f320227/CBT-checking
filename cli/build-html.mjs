#!/usr/bin/env node
// =============================================================================
// 더블클릭으로 열리는 HTML 만들기 (외부 패키지 없음)
// -----------------------------------------------------------------------------
// 사용법: node cli/build-html.mjs     (src/*.js, templates/*.html을 고친 뒤 꼭 다시 실행)
//
// 왜 필요한가?
//   브라우저는 HTML 파일을 더블클릭해서 열면(file://) 보안 때문에
//   ① <script type="module" src="..."> 로 다른 JS 파일을 불러오는 것과
//   ② fetch로 config.json 같은 파일을 읽는 것을 막습니다.
//   그래서 이 스크립트가
//   ① src/의 ES 모듈들을 HTML 안에 직접 넣고(인라인),
//   ② config.json, 문항 목록, 합성 데이터(테스트용)를 HTML 안에 '예비 사본'으로 넣습니다.
//   웹 서버(GitHub Pages)로 열 때는 예비 사본 대신 실제 파일을 먼저 읽습니다.
//
// 결과: 저장소 루트의 index.html(응시자 화면), supervisor.html(감독관 화면)
//       → 두 파일은 자동 생성 파일이므로 직접 고치지 말고 templates/와 src/를 고치세요.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** 페이지 설정: 템플릿, 시작 모듈, 함께 넣을 예비 사본 */
export const PAGES = [
  {
    out: 'index.html',
    template: 'templates/index.html',
    entry: 'src/exam-app.js',
    json: ['config.json', 'items/items.json', 'items/practice.json'],
    text: [],
  },
  {
    out: 'supervisor.html',
    template: 'templates/supervisor.html',
    entry: 'src/supervisor-app.js',
    json: ['config.json', 'items/items.json', 'data/sample_synthetic_items.json'],
    // 합성 데이터(테스트용)만 넣습니다. 실제 응시 기록·정답표는 절대 넣지 않습니다.
    text: [
      'data/sample_synthetic_responses.csv', 'data/sample_synthetic_events.csv',
      'data/sample_synthetic_reference_responses.csv', 'data/sample_synthetic_answer_key.csv',
      'data/sample_synthetic_ai_library.csv',
    ],
  },
  {
    out: 'tools.html',
    template: 'templates/tools.html',
    entry: 'src/tools-app.js',
    json: ['config.json'],
    text: [],
  },
];

const IMPORT_RE = /^import \{([^}]+)\} from '(\.\/[^']+)';[ \t]*$/gm;
const EXPORT_RE = /^export (async function|function|class|const|let) ([A-Za-z_$][\w$]*)/gm;

/** 시작 모듈부터 import를 따라가며, 먼저 필요한 모듈이 앞에 오도록 순서를 정함 */
function collectModules(entry) {
  const order = [];
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = read(file);
    for (const m of code.matchAll(IMPORT_RE)) visit(path.posix.join(path.posix.dirname(file), m[2]));
    order.push(file);
  };
  visit(entry);
  return order;
}

/**
 * ES 모듈 하나를 '함수로 감싼 블록'으로 바꿈
 *   import { a, b } from './x.js';  →  const { a, b } = __pg_modules['src/x.js'];
 *   export function f() {}          →  function f() {}   (그리고 마지막에 return { f })
 * 모듈마다 함수 안에 넣으므로 같은 이름(예: RULE_TEXT)이 있어도 서로 부딪히지 않습니다.
 */
function wrapModule(file) {
  const exportsList = [];
  let code = read(file);
  code = code.replace(IMPORT_RE, (_, names, spec) => `const {${names}} = __pg_modules[${JSON.stringify(path.posix.join(path.posix.dirname(file), spec))}];`);
  code = code.replace(EXPORT_RE, (_, kw, name) => { exportsList.push(name); return `${kw} ${name}`; });
  const left = code.match(/^\s*(import|export)\b.*$/m);
  if (left) throw new Error(`${file}: 이 빌드 도구가 처리하지 못하는 import/export 형식입니다 → ${left[0].trim()}`);
  return `// ---- ${file} ----\n__pg_modules[${JSON.stringify(file)}] = (() => {\n${code}\nreturn { ${exportsList.join(', ')} };\n})();\n`;
}

/** HTML 안의 <script>에 넣어도 안전하게 (</script 같은 글자 막기) */
function safeForScript(s) {
  return s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
}

/** 페이지 하나를 만들어 HTML 문자열로 돌려줌 (파일에 쓰지 않음) */
export function buildPage(page) {
  const modules = collectModules(page.entry);
  const inline = {};
  for (const p of page.json) inline[p] = JSON.parse(read(p));
  for (const p of page.text) inline[p] = read(p);

  const script = [
    `// 자동 생성: node cli/build-html.mjs (원본: ${modules.join(', ')})`,
    `// 포함된 모듈: ${JSON.stringify(modules)}`,
    'globalThis.__PG_INLINE__ = ' + JSON.stringify(inline) + ';',
    'const __pg_modules = {};',
    ...modules.map(wrapModule),
  ].join('\n');

  const tpl = read(page.template);
  const tag = `<script type="module" src="${page.entry}"></script>`;
  if (!tpl.includes(tag)) throw new Error(`${page.template}에 ${tag} 가 없습니다.`);
  const banner = '<!-- 자동 생성 파일: 직접 고치지 말고 templates/와 src/를 고친 뒤 `node cli/build-html.mjs`를 실행하세요. -->\n';
  return banner + tpl.replace(tag, () => `<script type="module">\n${safeForScript(script)}\n</script>`);
}

/** 모든 페이지 만들기: { 'index.html': '...', 'supervisor.html': '...' } */
export function buildAll() {
  return Object.fromEntries(PAGES.map((p) => [p.out, buildPage(p)]));
}

// 명령줄에서 실행했을 때만 파일로 저장
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [out, html] of Object.entries(buildAll())) {
    fs.writeFileSync(path.join(ROOT, out), html, 'utf8');
    console.log(`만듦: ${out} (${Math.round(Buffer.byteLength(html) / 1024)} KB)`);
  }
  console.log('이제 index.html, supervisor.html, tools.html을 더블클릭해서 열 수 있습니다.');
}
