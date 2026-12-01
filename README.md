# 패턴가드(가칭) CBT 이상치 탐지 - MVP

CBT(컴퓨터 기반 시험) 응시 기록에서 **풀이 시간과 정답 패턴이 기준 집단과 다른 세션**을 찾아 감독관에게
"확인 필요 / 관찰 / 정상 범위 / 판단 보류" 네 단계로 알려 주는 실험용 MVP입니다.

| 구성 | 파일 | 설명 |
|---|---|---|
| 이상 탐지 엔진 | `src/engine.js` | 규칙 3개 점수(가중치) 판정, 참고 값 A·B·C (1~13장, **판단 기준 전체는 `CRITERIA.md`**) |
| 응시자 CBT 화면 | `index.html` | 연습 → 세트 2개 → 자기보고 → 결과 파일 3개 저장 (14장) |
| 감독관 화면 | `supervisor.html` | 파일 불러오기, 좌석 배치도, 좌석 상세, 리플레이 (15장) |
| 진행자 도구 | `tools.html` | 배정표 → 응시 링크, 응시 파일 정리(실험·기준 그룹·앱 점검용 분리, 조건표) (22장) |

**실험은 Windows 노트북(Chrome·Edge) 기준으로 진행합니다. 운영 순서는 22장을 보세요.**

- 엔진의 결과는 판정이 아니라 **사람이 다시 확인할 순서를 정하는 참고 정보**입니다.
- 서버·DB·로그인·외부 패키지가 없습니다. HTML·CSS·ES 모듈만으로 GitHub Pages에서 그대로 동작합니다.
- 명령줄 도구와 테스트에는 Node.js 18 이상만 있으면 됩니다(`npm install` 불필요).

## 0. 클릭으로 열기 (터미널 없이)

GitHub에서 **Code → Download ZIP**으로 받아 압축을 푼 뒤, 폴더 안의 파일을 더블클릭합니다.

| 파일 | 화면 | 처음 열면 |
|---|---|---|
| `index.html` | 응시자 CBT 화면 | '세트 순서 X → Y' / 'Y → X' 버튼 중 하나를 누르면 주소에 `?order=…`가 붙어 시작 화면이 열림 |
| `supervisor.html` | 감독관 화면 | 파일 선택 칸에서 CSV를 고르거나 '합성 데이터 불러오기 (테스트용)' |
| `tools.html` | 진행자 도구 | 배정표로 응시 링크 만들기, 응시 파일 정리 |
| `windows\1_merge.bat` 등 | 분석(Node.js 필요) | 22장 7단계 |

- Windows의 Chrome·Edge에서 확인했습니다(Chromium으로 자동 검사). 폴더 구조(`items/`, `styles/`)는 그대로 두세요.
- 아이패드는 '파일' 앱에서 HTML이 실행되지 않으므로 GitHub Pages 주소로 엽니다(17장, 21장은 아이패드 시험 때의 기록).
- 더블클릭으로 열면 `config.json`·문항 목록은 HTML 안에 들어 있는 사본을 씁니다. `config.json`이나 `items/items.json`을 고쳤으면 `node cli/build-html.mjs`를 한 번 실행해야 반영됩니다(웹 서버로 열 때는 실제 파일을 바로 읽음).
- 같은 브라우저에서 여러 번 열어도 응시 기록 백업(이어하기)은 브라우저 안에 남습니다.

---

## 1. 빠른 실행

```bash
# 저장소를 받은 폴더(CBT-checking)에서 실행합니다

# (1) 합성 데이터로 처음부터 끝까지 실행
node cli/make-sample-data.mjs          # data/sample_synthetic_*.csv 생성
node cli/run-engine.mjs --sample       # → results/sample_synthetic/
node cli/evaluate.mjs --sample         # → results/sample_synthetic/evaluation.md, scatter_labeled.svg
#   한 번에: npm run demo

# (2) 실제 실험 데이터로 실행 (data/에 파일을 채운 뒤)
node cli/run-engine.mjs                # data/responses.csv 등 → results/
node cli/evaluate.mjs                  # results/ + data/labels.csv → results/evaluation.md

# (3) 기술 테스트 (엔진 + 응시 기록기 + 리플레이 + 화면 검사)
npm test

# (4) 화면 코드(src/, templates/)를 고친 뒤 더블클릭용 HTML 다시 만들기
node cli/build-html.mjs                # 또는 npm run build → index.html, supervisor.html

# (5) 화면 미리보기 (로컬 서버, 같은 Wi-Fi 아이패드에서 열 때)
node cli/serve.mjs                     # → http://localhost:8000/index.html?order=XY
```

`run-engine` 옵션: `--data-dir <폴더>`, `--prefix <파일명 앞부분>`, `--out-dir <폴더>`, `--config <config.json 경로>`
`evaluate` 옵션: `--results-dir <폴더>`, `--labels <labels.csv 경로>`

## 2. 폴더 구조

```
CBT-checking/ (저장소 루트)
├─ config.json              설정값 (모든 숫자 설정은 여기 한 곳)
├─ package.json             "type": "module" 지정용 (의존성 없음)
├─ src/engine.js            엔진 핵심 - 브라우저·Node 공용 ES 모듈
├─ src/csv.js               CSV ↔ 객체 배열 변환 - 브라우저·Node 공용
├─ cli/run-engine.mjs       data/ → 엔진 → results/  (labels 파일을 읽지 않음)
├─ cli/evaluate.mjs         저장된 results/ + labels.csv → 평가표
├─ cli/make-sample-data.mjs 합성 데이터 생성 (파일명에 sample_synthetic)
├─ cli/make-sample-events.mjs 합성 이벤트 기록 생성 (리플레이 시연용)
├─ cli/serve.mjs            로컬 미리보기 서버
├─ cli/svg.mjs, cli/io.mjs  CLI 도우미 (산점도 그리기, 파일 입출력)
├─ index.html               응시자 CBT 화면 (자동 생성, 더블클릭으로 열림)
├─ supervisor.html          감독관 화면 (자동 생성, 더블클릭으로 열림)
├─ templates/               두 화면의 HTML 원본 (고칠 때는 여기와 src/를 고침)
├─ cli/build-html.mjs       src/의 모듈과 설정 사본을 HTML 안에 넣어 index.html·supervisor.html·tools.html을 만듦
├─ tools.html               진행자 도구 (자동 생성, 더블클릭으로 열림)
├─ src/merge.js             응시 파일 정리 로직 (DOM 없음) / src/tools-app.js 진행자 도구 화면
├─ cli/merge-results.mjs    응시 파일 정리 명령줄 버전
├─ cli/freeze-check.mjs     실험 전 고정 기록(freeze.json) 만들기·확인 (cli/freeze-lib.mjs)
├─ windows/*.bat            Windows에서 더블클릭: 0 고정 확인, 1 정리, 2 분석, 3 평가
├─ data/assignment_template.csv  진행자 배정표 빈 양식
├─ src/exam-app.js          응시자 화면 코드 (recorder.js만 사용)
├─ src/recorder.js          시간 측정·기록 로직 (DOM 없음, Node 테스트 가능)
├─ src/supervisor-app.js    감독관 화면 코드 (engine.js를 그대로 import)
├─ src/replay.js            리플레이 계산 (DOM 없음, Node 테스트 가능)
├─ styles/                  화면 스타일 (common, exam, supervisor)
├─ items/items.json         문항 설정 (set_id, item_id, points, image) - 정답 없음
├─ items/practice.json      연습 문항
├─ items/placeholder.svg    '문항 이미지 자리' 회색 이미지
├─ items/images/            팀이 캡처한 문항 이미지를 넣는 곳
├─ test/*.test.mjs          기술 테스트 (node:test)
├─ data/                    빈 양식 5개 + 합성 데이터(sample_synthetic_*)
└─ results/                 실제 데이터 결과 / results/sample_synthetic/ 합성 데이터 결과
```

## 3. 입력 형식

한 행 = 응시자 1명의 문항 1개입니다. **세션 = examinee_id + set_id** 입니다.
이름·학번·전화번호·이메일 열은 만들지도 요구하지도 않습니다. 응시자 번호는 가명(P01 등)을 씁니다.

| 파일 | 열 | 비고 |
|---|---|---|
| `data/responses.csv` | examinee_id, set_id, seat_id, item_id, answer, time_sec | 판단 대상. answer 1~5, 미응답은 빈칸. time_sec는 초(소수 가능) |
| `data/reference_responses.csv` | (위와 같음) | 혼자 정상적으로 푼 기준 그룹 세션만. 응시자 번호는 R로 시작 |
| `data/answer_key.csv` | set_id, item_id, correct_answer | 정답표 |
| `data/labels.csv` | examinee_id, set_id, condition(normal/ai), self_report_help(yes/no) | **evaluate에서만** 읽음 |
| `data/ai_library.csv` (선택) | run_id, ai_name, input_method, set_id, item_id, ai_answer, time_sec | AI 오답 일치(참고 정보)용 |

- `#`으로 시작하는 줄은 주석으로 보고 건너뜁니다. 큰따옴표로 감싼 칸, 엑셀 BOM도 처리합니다.
- 엔진에는 CSV 대신 **자바스크립트 객체 배열**을 바로 넣어도 됩니다(숫자는 문자열이든 숫자든 상관없음).

### 기록 이상 처리

다음은 `warnings`에 남기고 **시간 지표(A, C) 계산에서만** 뺍니다. 원본 행을 지우거나 평균 등으로 채우지 않습니다.

| type | 뜻 |
|---|---|
| `time_missing` | time_sec 빈칸(또는 숫자가 아님) |
| `time_zero` | time_sec = 0 |
| `time_negative` | time_sec < 0 |
| `duplicate_item` | 같은 세션에 같은 문항이 2번 이상 (B는 첫 기록만 사용) |
| `item_not_in_key` | 정답표에 없는 문항 |

사유 목록에는 `기록 이상 n문항`이 붙습니다. 이 밖에 정보용 경고(`item_not_recorded`: 기록이 없는 문항은 미응답 처리, `seat_mismatch`, `set_not_in_key`)도 남깁니다.

## 4. 판단 기준 (4판: 투트랙)

**전체 내용·분위수 계산법·한계는 [`CRITERIA.md`](CRITERIA.md)에 정리했습니다.** 점수와 분위 기준은 모두 잠정값입니다. 요약:

**전체 사용 트랙** (시험 내내 AI를 쓰는 사람)

| 규칙 | 역할 | 점수 | 해당 조건 (기준 그룹 같은 세트와 비교) |
|---|---|---|---|
| A 시간 일정함 = 표준편차(n으로 나눔) ÷ 평균 | 축 | 40 | 20분위 이하 **그리고** B 정답률 ≥ 0.6(합격선) |
| C 바닥 시간 = 가장 빠른 k(2)문항 평균 | 가점 | 15 | 80분위 이상 |
| B 정답률 = 맞힌 수 ÷ 전체 문항 수 | 조건 | — | 점수 없음, A의 인정 조건으로만 사용 |

**선별 사용 트랙** (어려운 문제에만 AI를 쓰는 사람)

| 규칙 | 역할 | 점수 | 해당 조건 |
|---|---|---|---|
| ① 정답률 역전 = 어려움 정답률 (쉬움 정답률이 비슷한 기준 세션끼리 비교) | 축 | 40 | 그 안에서 95분위 이상 그리고 어려움 정답률 > 쉬움 정답률 |
| ② AI 응답 일치 = AI와 같은 오답 수 ÷ AI 오답 문항 수 | 축 | 40 | 일치 2문항 이상 그리고 80분위 초과 |
| ③ 난이도-시간 역전 = 맞힌 어려움 평균 시간 ÷ 맞힌 중간 평균 시간 | 가점 | 15 | 20분위 이하 |

- 난이도: 배점 2점 쉬움 · 3점 중간 · 4점 어려움 (`items.json`의 `points`, 설정으로 기준 그룹 정답률 3등분 선택 가능)
- **트랙 점수** = 그 트랙에서 해당한 규칙 점수의 합 (계산 불가는 0점)
- **확인 우선순위 점수** = 두 트랙 점수 중 높은 쪽 (`track_combine: "max"`, `"sum"`으로 바꾸면 모든 규칙 점수 합). 0~29 정상 범위, 30~49 관찰, **50 이상 확인 필요**, 유효 문항 < 6이면 판단 보류
- 확인 필요가 되려면 **같은 트랙 안에서** 축 + 다른 규칙 하나 이상이 해당해야 합니다 (전체 사용 A+C = 55, 선별 사용 축 2개 = 80, 축+③ = 55). 규칙 하나(최대 40점)나 가점만으로는 확인 필요가 되지 않으며, 이를 어기는 점수·트랙 설정이면 엔진이 오류로 멈춥니다.
- 단계가 바뀌어도 알림은 없고, 감독관 화면 '확인 우선순위' 순서(점수 → 다른 트랙 점수 → 축 규칙 수)만 바뀝니다.

## 5. 기준값과 baseline_source

- **본인 기록 제외**: 판단 대상이 기준 그룹 기록에도 있으면 그 사람의 기록을 모두 뺀 기준으로 판단합니다.
- **평행 문항 합치기** (`config.json`의 `reference_pooling: "parallel_forms"`): 세트 X·Y의 기준 세션을 합쳐 기준값을 계산합니다. 혼자 푼 기록이 한 세트에만 있을 때(예: X 혼자, Y는 모두 AI)도 Y를 판단할 수 있지만, 두 세트가 같은 난이도라는 가정이 필요합니다. 자세한 내용은 `CRITERIA.md` 3장.

| baseline_source | 기준 데이터 | 상태 |
|---|---|---|
| `"reference_file"` (기본) | 기준 그룹 기록(R)의 같은 세트 세션들 | 구현됨 |
| `"same_round"` | 이번 회차 같은 세트의 다른 응시자들 (판단 대상 세션 자신은 제외) | 구현됨 |
| `"past_rounds"` | 문제은행 출제용 과거 회차 기록 | 후속 개발 |

- 기본 기준값은 **분위수(80분위·20분위), 선형 보간**: 값을 정렬해 위치 h = (n−1)×p, j = h의 정수 부분일 때 x_j + (h−j)×(x_{j+1}−x_j). 예) [0, 0.1, 0.2, 0.5, 1.0]의 80분위 = 0.6
- `threshold_method`로 범위 규칙(최댓값·최솟값)이나 MAD 규칙(중앙값 ∓ 2×1.4826×MAD)을 고를 수 있습니다(이때는 경계를 넘어야 해당).
- 기준 세션이 세트당 5개 미만이면 '기준 데이터 부족' 경고.

## 6. 판정 표시

- 화면 요약: `확인 필요 · 55점 · 전체 사용 트랙 55점 (시간 일정함 40 + 바닥 시간 15) / 참고: 선별 사용 트랙 40점 (AI 응답 일치 40)`
- 사유: [트랙] 해당한 규칙의 문구 + (값, 기준), 예) `[선별 사용] 쉬움 정답률이 비슷한 기준 세션에 비해 어려운 문항 정답률이 높음 (쉬운 문항 0/2, 어려운 문항 2/3 맞힘 (어려움 정답률 0.67, 쉬움 정답률 0.00 ± 1.00인 기준 세션 12개의 95분위 0.33)) +40`
- AI 풀이 라이브러리가 없으면 `AI 응답 일치: 라이브러리 없음(0점 처리)`

## 7. 출력 파일

| 파일 | 만드는 곳 | 내용 |
|---|---|---|
| `session_scores.csv` | run-engine | 점수 높은 순(rank) 세션별 점수·단계, 규칙별 해당 여부·점수·값·경계, 참고 값 A·B·C, 유효 문항 수, 사유 |
| `thresholds.json` | run-engine | 기준값·규칙·기준 세션 수·계산 시각 |
| `warnings.csv` | run-engine | 기록 이상과 기준값 관련 경고 |
| `dashboard.json` | run-engine | 좌석별 단계·해당 수·지표별 해당 여부·사유, 단계별 세션 수, 상단 공지 |
| `scatter.svg` | run-engine | 가로 A, 세로 C, 기준값 점선, 점 옆에 B 숫자 (단색, 세트별 패널) |
| `evaluation.md` | evaluate | 탐지율·오탐률(분모 표시), 단계×조건 표, 응시자별 비교표, 자가 보고 세션 |
| `scatter_labeled.svg` | evaluate | 조건별 색 + 모양 구분 산점도 (normal 파란 원, ai 주황 삼각형) |

- 입력 파일명에 `sample_synthetic`이 있으면 **모든 출력 맨 위에 '합성 데이터(테스트용)'** 이 표시됩니다
  (CSV는 `# ...` 주석 줄, JSON은 `_notices`, SVG·md는 맨 위 문구).
- 판단 대상이 8세션 미만이면 '표본 부족', 세트당 기준 세션이 5개 미만이면 '기준 데이터 부족'이 맨 위에 표시됩니다.

## 8. CBT 화면에서 엔진을 불러 쓰는 법

`src/engine.js`는 fs·path·process 같은 Node 전용 기능과 DOM을 쓰지 않는 ES 모듈이라 브라우저에서 그대로 불러올 수 있습니다.
(Chromium에서 `src/engine.js`와 `src/csv.js`를 불러 합성 데이터로 실행해 보았고, Node와 단계별 세션 수가 같았습니다.)

```html
<script type="module">
  import { runEngine } from './src/engine.js';
  import { parseCSV } from './src/csv.js';   // CSV를 쓸 때만 필요

  // 1) 객체 배열로 바로 넣기 (CBT 화면이 이미 가진 기록)
  const records = [
    { examinee_id: 'P01', set_id: 'X', seat_id: 'A-01', item_id: 'X01', answer: 3, time_sec: 41.2 },
    { examinee_id: 'P01', set_id: 'X', seat_id: 'A-01', item_id: 'X02', answer: null, time_sec: 55.0 }, // 미응답
    // ...
  ];
  // 2) 또는 CSV 텍스트에서 읽기
  const referenceRecords = parseCSV(await (await fetch('/data/reference_responses.csv')).text());
  const answerKey = parseCSV(await (await fetch('/data/answer_key.csv')).text());

  const result = runEngine({
    records,
    referenceRecords,
    answerKey,
    aiLibrary: null,  // 선택
    config: { k: 2, min_items: 6, baseline_source: 'reference_file' }, // 빠진 값은 기본값 사용
  });

  for (const seat of result.dashboard.seats) {
    console.log(seat.seat_id, seat.summary, seat.reasons);
  }
</script>
```

Node에서도 똑같이 `import { runEngine } from './src/engine.js'` 로 씁니다.

### runEngine 출력 예 (일부 생략)

```jsonc
{
  "sessions": [{                       // 확인 우선순위 순 (점수 → 다른 트랙 점수 → 축 규칙 수)
    "session_id": "T01|X", "seat_id": "A-01", "score": 55, "other_score": 0, "axis_hits": 1, "stage": "확인 필요",
    "top_track": "selective",
    "tracks": { "full": { "name": "전체 사용", "score": 0, "hits": [] },
                "selective": { "name": "선별 사용", "score": 55, "hits": ["rule_reversal", "rule_time_reversal"] } },
    "summary": "확인 필요 · 55점 · 선별 사용 트랙 55점 (정답률 역전 40 + 난이도-시간 역전 15)",
    "rules": {
      "rule_reversal": { "name": "정답률 역전", "track": "selective", "axis": true, "status": "해당", "points": 40, "value": 0.667, "boundary": 0.333,
                         "method_text": "쉬움 정답률 0.00 ± 1.00인 기준 세션 12개의 95분위" },
      "rule_ai_match": { "status": "계산 불가", "points": 0, "text": "라이브러리 없음(0점 처리)" },
      "rule_time_reversal": { "status": "해당", "points": 15 }, "rule_time_constancy": { "track": "full", "status": "비해당", "points": 0 },
      "rule_floor_time": { "track": "full", "status": "비해당", "points": 0 }
    },
    "A": 0.62, "B": 0.6, "C": 20.5, "n_time_valid": 10
  }],
  "thresholds": { "by_set": { "X": { "difficulty": { "source": "points", "easy": ["X01", "X02"], "mid": ["…"], "hard": ["X08", "X09", "X10"] },
                                    "ai_wrong_items": null, "rules": { "rule_reversal": { "per_session": true, "peers": ["…{easy, hard}…"], "by_easy": ["…쉬움 정답률별 기준값…"] }, "…": "…" } } } },
  "dashboard": { "stage_cuts": { "observe": 30, "check": 50 }, "priority": ["…점수 순…"], "seats": ["…좌석 순…"] }
}
```

`runEngine`에는 `items`(items.json 배점)도 넣어야 합니다(`difficulty_source`가 points일 때).

다른 내보내기 함수도 따로 쓸 수 있습니다:
`computeMetrics(records, answerKey, config)`, `buildThresholds(referenceRecords, answerKey, config, { excludeSessionId })`,
`classifySession(metrics, thresholds, config)`, `aiAnswerMatch(records, answerKey, aiLibrary)`.

## 9. 설정값 (config.json)

| 키 | 기본값 | 뜻 |
|---|---|---|
| `k` | 2 | C에 쓰는 가장 빠른 문항 수 |
| `min_items` | 6 | 유효 시간 문항이 이보다 적으면 판단 보류 |
| `baseline_source` | `"reference_file"` | 기준 데이터 출처 |
| `rules` | (CRITERIA.md 5장) | 난이도 방식, 규칙 점수, 단계 기준, 기준값 방식·분위수, 규칙별 조건 |
| `min_reference_per_set` | 5 | 기준 데이터 부족 경고 기준 |
| `min_sample_sessions` | 8 | 표본 부족 경고 기준 |

## 10. 블라인드와 공정성 장치

- `src/engine.js`와 `cli/run-engine.mjs`는 labels·condition 정보를 읽거나 받지 않습니다(테스트 ⑤에서 소스를 검사).
- `cli/evaluate.mjs`는 엔진 함수를 불러오지 않으며, 저장된 `thresholds.json`·`session_scores.csv`만 읽습니다(추가 테스트로 검사).
- 단계 이름은 '확인 필요 / 관찰 / 정상 범위 / 판단 보류'만 씁니다. 확률이나 0~100 점수를 만들지 않습니다.
- AI 오답 일치는 사유 끝 참고 정보일 뿐이며 단계 판정에 들어가지 않습니다(추가 테스트로 검사).

## 11. 기술 테스트

`node --test test/engine.test.mjs` 로 실행합니다. 테스트 목록:

| 번호 | 확인 내용 |
|---|---|
| ① | A(변동계수)가 손 계산 값(0.248452)과 같고, n으로 나눈 값임 |
| ② | C가 가장 빠른 k문항 평균(k=2 → 15, k=3 → 21.667)이고, 유효 문항이 k보다 적으면 계산 불가 |
| ③ | (3판에서 test/rules.test.mjs ①~⑨로 옮김) |
| ④ | same_round에서 판단 대상 세션이 자기 기준값 계산에서 빠짐 |
| ⑤ | labels 파일 없이 run-engine 실행 성공, engine.js·run-engine에 condition/label 문자열 없음 |
| ⑥ | time_sec 누락·0·음수(+중복·정답표에 없는 문항)가 경고에 기록되고 행은 지워지지 않음 |
| ⑦ | 유효 문항 < min_items → 판단 보류 |
| ⑧ | engine.js·csv.js에 import/require, fs·path·process·document·window 사용 없음 |
| 추가 | 금지 표현 없음, evaluate가 엔진을 부르지 않음, AI 오답 일치가 단계에 영향 없음, CSV 따옴표·주석 처리 |

## 12. 합성 데이터에 대해

`cli/make-sample-data.mjs`는 엔진이 끝까지 돌아가는지 보기 위한 **가상의 데이터**를 만듭니다(고정 seed, 매번 같은 결과).
파일명에 `sample_synthetic`이 들어가고 첫 줄에 '합성 데이터(테스트용)' 주석이 있습니다.

넣은 가정(실제와 다를 수 있음):
- 혼자 풀기: 문항 난이도에 따라 시간이 크게 달라지고, 정답률은 사람마다 약 0.35~0.75
- AI 도움 풀기: 촬영→AI→전달 시간이 문항과 무관하게 비슷함(약 45~60초), AI 답을 그대로 받음
- P07의 AI 세트는 쉬운 문항 절반을 혼자 푼 섞인 경우, P04의 혼자 푼 세트는 '도움 받음' 자가 보고
- 기록 이상(시간 누락·0·음수, 중복 문항, 정답표에 없는 문항, 유효 5문항 세션)을 일부러 넣음

**합성 데이터 결과(results/sample_synthetic/)의 숫자는 엔진이 규칙대로 움직이는지 확인하는 용도이며, 실제 탐지 성능이 아닙니다.**

## 13. 후속 개발

- `baseline_source: "past_rounds"`: 문제은행 출제 시 과거 회차에서 같은 문항을 푼 기록(문항별 시간 분포)으로 기준값을 만드는 방식.
  문항 구성이 응시자마다 다르므로 세트 단위가 아니라 문항 단위 기준이 필요합니다.
- 실험 결과를 본 뒤 '판단 보류' 기준(min_items)과 리플레이 갱신 주기 재검토

---

# 화면

## 14. 응시자 CBT 화면 (`index.html`)

### 흐름

| 단계 | 화면 | 누가 | 기록 |
|---|---|---|---|
| 1 | 시작: 응시자 번호(가명, 예: P01), 좌석 번호(예: A-03) 입력 | 진행자 | 없음 |
| 2 | 연습 문항 1개 (조작법 익히기) | 응시자 | **기록 안 함** |
| 3 | 세트 시작 안내 → '시작' | 응시자 | |
| 4 | 첫 번째 세트: 문항 이미지, ①~⑤, 이전/다음, 문항 번호 목록(답한 문항 ✓), 남은 시간. 시간이 끝나면 자동 제출 | 응시자 | 응시 기록·이벤트 |
| 5 | 대기: "진행자에게 알려 주세요" → **진행자가 '계속'을 2초 길게 누름** (마우스·터치패드는 꾹 눌러 클릭한 채로, 키보드는 Enter/스페이스 2초. 짧게 누르면 '2초 동안 누르고 있어 주세요' 안내) | 진행자 | 없음 |
| 6 | 두 번째 세트 (4와 같음) | 응시자 | 응시 기록·이벤트 |
| 7 | 자기보고: 세트별 "검색·AI·다른 사람의 도움을 받았나요? 예/아니오" | 응시자 | 자기보고 |
| 8 | 종료: 결과 파일 3개 저장 버튼, '3개 모두 다시 저장', (아이패드) 공유 메뉴로 보내기 | 진행자 | |

- 세트 순서는 주소의 `?order=XY` 또는 `?order=YX`로 정합니다. 없으면 시작할 수 없습니다.
- 응시자 화면에는 단계·점수·정답·지표 값이 나오지 않으며, 엔진(`engine.js`)과 정답표를 불러오지 않습니다.
- 노트북에서는 숫자 키 1~5로 보기 선택, ←/→로 이동할 수 있습니다.

### 기록 규칙

| 항목 | 규칙 |
|---|---|
| 시간 단위 | 밀리초 정수로 기록, 파일에는 `time_sec`를 소수점 셋째 자리로 저장 (값이 바뀌지 않음) |
| `time_sec` | 그 문항 화면에 머문 시간의 합(재방문 포함). 다른 앱으로 전환해 화면이 가려진 시간도 포함하고, 이벤트에 `page_hidden`/`page_visible`을 남김 |
| `answer` | 세트 제출 시점의 최종 선택. 미응답은 빈칸 |
| 한 번도 열지 않은 문항 | `time_sec = 0.000` (측정값 그대로). 엔진에서는 '기록 이상(time_zero)'으로 시간 지표에서 빠짐 |
| 시간 종료 | 마감 시각에 보고 있던 문항 방문을 닫고 `session_end`(option = `timeout`)를 마감 시각으로 기록 |
| 새로고침·닫힘 | 1초마다, 그리고 모든 동작·화면 전환 때 브라우저 저장소에 백업. 다시 열면 자동으로 이어서 진행. 열려 있던 방문은 **마지막 백업 시각**에 닫고(닫혀 있던 시간은 `time_sec`에 넣지 않음) `session_resume` 이벤트를 남김 |
| 제한 시간 | 세트당 40분(`config.json`의 `exam.time_limit_min`, 문항 v3 12문항 기준. v2까지는 25분). 세트 시작 시각 기준으로 계속 흐름 (닫혀 있던 시간도 빠짐). 닫혀 있는 동안 끝났으면 다시 열 때 자동 제출 |

### 출력 파일 (파일명 앞에 응시자 번호)

| 파일 | 열 |
|---|---|
| `P01_responses.csv` | examinee_id, set_id, seat_id, item_id, answer, time_sec (엔진 입력 형식과 같음) |
| `P01_events.csv` | examinee_id, set_id, seat_id, item_id, event_type, option, timestamp_ms |
| `P01_selfreport.csv` | examinee_id, set_id, external_help (yes/no) |

- `event_type`: session_start, item_shown, option_selected, item_left, session_end, page_hidden, page_visible, session_resume
- `option`: option_selected일 때 고른 보기, session_end일 때 제출 방식(`submit` 또는 `timeout`)
- `timestamp_ms`: 기기 시계 기준 밀리초(1970년 기준). 리플레이는 각 세션의 session_start를 0으로 맞춰 씁니다.
- 응시 기록·이벤트 파일에는 실험 조건(혼자/AI) 열이 없습니다. 자기보고는 selfreport 파일에만 저장됩니다.

### 문항 설정

| 파일 | 형식 | 내용 |
|---|---|---|
| `items/items.json` | `[{ "set_id": "X", "item_id": "X01", "points": 2, "image": "items/X01.png" }, ...]` | 세트 X·Y 각 12문항(v3), 파일에 적힌 순서대로 출제 |
| `items/practice.json` | `[{ "set_id": "P", "item_id": "P01", "points": 0, "image": "items/P01.png" }]` | 연습 문항 1개 (배열의 첫 항목 사용, 기록하지 않음) |
| `items/*.png` | 1600px 너비 PNG 25개 | X01~X12, Y01~Y12, P01 |

- **문항 v3** (2026-11-30 교체, 최종 테스트용): 세트마다 **12문항** — 2점 3개(01~03)·3점 6개(04~09)·4점 3개(10~12), 이미지 25개(X01~X12, Y01~Y12, P01). 정답표는 `answer_key3.csv`(진행자 보관, 저장소에 없음). v2 이전 기록·정답표와 섞지 마세요.
- 최종 테스트 진행표: `rehearsal.html` (실험 P01~P12, 기준 그룹 R21~R32, AI 풀이 AI11~AI13 개인 링크, 평가표). 진행자 전용 배정표는 저장소에 넣지 않습니다.
- 세 파일은 팀이 올린 그대로입니다. 앱이 이 형식(`practice.json`은 배열, `{item_id, image}` 객체도 가능)을 읽도록 맞췄습니다.
- 문항 파일에는 정답이 없습니다. 정답표는 감독관 기기에서만 파일로 불러옵니다(저장소에 넣지 않음).
- 이미지를 불러오지 못하면 회색 자리표시 그림 대신 빨간 '문항 이미지를 불러오지 못했습니다 (파일: …)' 안내가 나옵니다. `items/placeholder.svg`는 지우지 않았지만 쓰지 않습니다.
- 제한 시간·세트·보기 수는 `config.json`의 `exam`, 좌석 배치는 `seat_layout`에서 바꿉니다(엔진은 이 값들을 쓰지 않음).
- 문항 수는 `items.json`에 적힌 개수를 그대로 씁니다(앱·엔진에 8이나 10을 고정한 곳 없음). 엔진의 B 분모는 정답표의 문항 수입니다.

### 앱 점검용 기록 (응시자 번호 T01, T02…)

- 응시자 번호가 **T로 시작**하면 '앱 점검용' 기록입니다. 시작 화면·종료 화면에 안내가 나옵니다.
- 감독관 화면에서 T 기록을 불러오면 상단에 **'🛠 앱 점검용 기록'** 표시와 안내가 나오고, 좌석마다 '앱 점검용' 표시가 붙습니다.
- 실험 분석에는 T 기록 파일을 넣지 마세요. (현재 저장소에는 응시자별 파일을 `responses.csv`로 합치는 병합 스크립트가 없습니다. 만들게 되면 T 기록은 따로 저장하도록 해야 합니다.)

## 15. 감독관 화면 (`supervisor.html`)

1. **파일 불러오기**: 응시 기록(`*_responses.csv` 여러 개), 이벤트 기록(`*_events.csv` 여러 개), 기준 그룹 기록, 정답표, AI 풀이 라이브러리(선택)를 기기에서 고릅니다.
   파일은 이 기기의 브라우저 안에서만 읽고 어디에도 보내지 않습니다. 열이 맞지 않는 파일은 안내와 함께 거부합니다.
   '합성 데이터 불러오기 (테스트용)' 버튼은 저장소의 `data/sample_synthetic_*` 파일을 불러오며, 이때 화면 상단에 **합성 데이터(테스트용)** 표시가 나옵니다.
2. **좌석 배치도**: `config.json`의 `seat_layout`(기본 4행 × 5열, A-01 ~ D-05)대로 좌석을 그립니다.
   위쪽 **'확인 우선순위'**에 확인 우선순위 점수가 높은 세션부터(같으면 다른 트랙 점수 → 축 규칙 수 순) 10개를 보여 주고(점수에 쓰인 트랙 이름도 표시)(50점 이상은 빨간 테두리), 좌석마다 응시자 번호, 세트, 단계(기호 + 글자 + 색), "n점"을 표시합니다. 세트 선택(전체/X/Y)으로 걸러 봅니다.
3. **좌석 상세**: 규칙 5개(①②③·A·C)의 값·기준값·해당 여부·점수, B 정답률(표시만), 합계, 사유, 문항별 걸린 시간 막대그래프를 보여 줍니다. AI 풀이 라이브러리를 불러오지 않으면 'AI 응답 일치: 라이브러리 없음(0점 처리)'.
4. **리플레이**: 이벤트 기록을 불러오면 나타납니다. 모든 세션의 session_start를 0초로 맞춰 재생합니다.
   - 재생/일시정지, 1×·5×·20×, 진행 막대(끌어서 이동)
   - 재생 시각까지 **끝난 문항**(item_left로 닫힌 방문)만으로 응시 기록을 다시 만들어 `runEngine`을 다시 호출합니다. 처음에는 모두 '판단 보류'였다가 끝난 문항이 6개가 되면 단계가 나타납니다.
   - 단계가 바뀌어도 팝업·알림음·알림 목록은 없고, '확인 우선순위' 순서만 갱신됩니다.
   - 리플레이 중에는 끝난 문항만으로 규칙을 계산합니다(아직 안 푼 문항은 규칙 값에 들어가지 않음).
5. **기준 그룹 기록 칸은 여러 파일을 받습니다.** 정리된 `reference_responses.csv` 하나를 넣어도 되고, 기준 그룹 응시자별 파일(`R01_responses.csv`, `R02_responses.csv` …)을 한꺼번에 골라도 됩니다. 모두 합쳐 하나의 기준 그룹으로 계산합니다.
   - `R01_selfreport.csv` … 자기보고 파일도 함께 고르면, 도움을 받았다고 답한 세션은 기준 그룹에서 뺍니다(진행자 도구와 같은 규칙). 뺀 세션은 화면 위 안내에 나옵니다.
   - **여러 번 나눠 골라도 계속 더해집니다** (예: responses 12개를 고른 뒤 selfreport 12개를 다시 고름). 같은 이름의 파일을 다시 고르면 새 파일로 바뀝니다. 처음부터 다시 하려면 '기준 그룹 비우기'.
   - 칸 옆에 세트별 기준 세션 수가 나옵니다. 같은 파일·같은 세션을 두 번 넣으면 한 번만 씁니다.
   - R로 시작하지 않는 번호가 있거나, 응시 기록과 같은 세션이 기준 그룹에도 들어 있으면 안내합니다(빼지는 않음).
6. **합성 기준 데이터 사용 (앱 점검용)** 버튼: 실제 기준 그룹 기록이 아직 없을 때, 저장소의 합성 기준 그룹(`data/sample_synthetic_reference_responses.csv`)만 불러옵니다.
   이때 단계·기준값은 앱이 동작하는지 보는 용도일 뿐입니다. (합성 기준 그룹은 무작위 정답으로 만든 것이라, 실제 정답표와 함께 쓰면 특히 B 기준값이 낮게 나옵니다.)

감독관 화면에는 실험 조건(정상/AI) 정보를 불러오거나 입력하는 기능이 없고, 기준값을 바꾸는 기능도 없습니다. 평가는 `cli/evaluate.mjs`로만 합니다.

## 16. 진행자 체크리스트

**실험 전**
- [ ] 문항 이미지 21개(X01~X10, Y01~Y10, P01)와 `items.json`·`practice.json`이 `items/`에 있는지 확인 (`npm test`의 문항 검사)
- [ ] 응시자별 세트 순서표 만들기 (어느 세트를 AI로 풀지는 진행자만 보관)
- [ ] 응시자별 주소 만들기: `https://<배포 주소>/index.html?order=XY` 또는 `?order=YX`
- [ ] 응시 기기에서 주소를 미리 열어 '세트 순서: X → Y'가 맞게 나오는지 확인
- [ ] 아이패드: 설정 → Safari에서 '개인정보 보호 브라우징'이 아닌 일반 탭으로 열기 (백업 저장 위해)
- [ ] 아이패드 자동 잠금·알림 끄기(방해 금지 모드), 화면 밝기 고정

**응시 중**
- [ ] 시작 화면에서 응시자 번호(가명)·좌석 번호 입력 → '연습 문항 시작'
- [ ] 세트 사이 대기 화면에서 '진행자: 계속'을 2초 길게 눌러 두 번째 세트 시작
- [ ] 실수로 닫히거나 새로고침되면 같은 주소를 다시 열기 → 자동으로 이어서 진행됨

**응시 후 (파일 회수)**
- [ ] 종료 화면에서 파일 3개 저장 (`P01_responses.csv`, `P01_events.csv`, `P01_selfreport.csv`)
  - 아이패드: '공유 메뉴로 3개 보내기' → '파일에 저장' 또는 버튼별 저장 후 '파일' 앱 → 다운로드 폴더 확인
- [ ] 저장한 파일을 열어 행 수 확인 (responses 20행, selfreport 2행)
- [ ] '다음 응시자 준비' → 확인 창 → 다음 응시자 (연습·점검 기록은 '이 기록 삭제하고 처음으로'로 바로 삭제)
- [ ] 회수가 끝난 기록은 시작 화면 '이 기기에 저장된 기록'에서 삭제
- [ ] 회수한 실제 파일은 **저장소에 커밋하지 말고** `data/private/` 또는 저장소 밖에 보관 (`.gitignore`로 막아 둠)
- [ ] 평가용 실험 조건 파일(labels.csv)은 진행자가 별도로 만들어 `cli/evaluate.mjs`에만 사용

## 17. GitHub Pages 배포

**처음 한 번만** (저장소 관리자가 GitHub 웹에서):
1. https://github.com/f320227/CBT-checking/settings/pages 열기 (Settings → Pages)
2. **Build and deployment → Source: Deploy from a branch**
3. **Branch: `claude/patternguard-anomaly-detection-mvp-y8ivan`**, 폴더 **`/ (root)`** → **Save**
   (지금은 이 브랜치가 저장소의 기본 브랜치입니다. 나중에 `main`을 만들면 그 브랜치로 바꿔도 됩니다.)
4. 1~3분 뒤 같은 화면 위쪽에 **"Your site is live at …"** 주소가 나옵니다. 그 주소가 아래 링크의 앞부분과 같은지 확인하세요.

이후에는 이 브랜치에 커밋을 올릴 때마다 1~3분 안에 자동으로 다시 배포됩니다.

**테스트용 링크** (위 주소가 `https://f320227.github.io/CBT-checking/`일 때)

| 용도 | 링크 |
|---|---|
| 응시자 T01 (세트 순서 X → Y) | https://f320227.github.io/CBT-checking/index.html?order=XY&id=T01 |
| 응시자 T02 (세트 순서 Y → X) | https://f320227.github.io/CBT-checking/index.html?order=YX&id=T02 |
| 감독관 화면 | https://f320227.github.io/CBT-checking/supervisor.html |

- `order=`는 세트 순서, `id=`와 `seat=`는 시작 화면에 미리 채울 응시자 번호와 좌석 번호입니다(진행자가 확인 후 시작). 예: `index.html?order=XY&id=T01&seat=A-01`
- 실제 실험에서는 `id=P01`처럼 바꾸거나 `id=`를 빼고 쓰면 됩니다.
- 주의: 공개 저장소의 Pages는 **누구나 볼 수 있습니다.** 문항 이미지도 공개됩니다. 정답표·풀이 PDF·실제 응시 기록은 절대 올리지 마세요
  (`data/answer_key.csv`는 빈 양식만 유지, 정답표는 감독관 기기에서 파일로 불러옴).

## 18. 로컬 미리보기와 화면 고치기

노트북에서는 0장처럼 더블클릭으로 열면 됩니다. 같은 Wi-Fi의 아이패드에서 보려면 작은 서버를 켭니다.

```bash
node cli/serve.mjs                 # http://localhost:8000/index.html?order=XY, http://localhost:8000/supervisor.html
# 또는: python3 -m http.server 8000
```

같은 Wi-Fi의 아이패드에서는 서버가 알려 주는 `http://<노트북 IP>:8000/...` 주소로 엽니다.

**화면 코드를 고칠 때**: `index.html`·`supervisor.html`은 자동 생성 파일입니다.
`templates/*.html`이나 `src/*.js`를 고친 뒤 `node cli/build-html.mjs`를 실행하세요.
잊으면 `npm test`의 '더블클릭용 HTML이 최신' 검사가 실패해서 알려 줍니다.
(브라우저는 더블클릭으로 연 파일에서 다른 JS 파일 불러오기와 fetch를 막기 때문에, 빌드가 모듈을 HTML 안에 직접 넣습니다. 외부 패키지는 쓰지 않습니다.)

## 19. 화면 관련 기술 테스트

`npm test`로 엔진 테스트와 함께 실행됩니다.

| 번호 | 확인 내용 | 파일 |
|---|---|---|
| ① | 재방문 시 time_sec = 머문 시간의 합 (가림 시간 포함) | test/recorder.test.mjs |
| ② | 답 변경: responses에는 최종 답만, events에는 변경 과정 전부 | test/recorder.test.mjs |
| ③ | 백업으로 복원하면 진행 위치·기록 그대로 (닫혀 있던 시간 제외, session_resume) | test/recorder.test.mjs |
| ④ | ?order=YX면 Y 세트 먼저, 연습 문항은 어떤 파일에도 없음 | test/recorder.test.mjs |
| ⑤ | 시간 종료 시 자동 제출, 미응답 answer 빈칸 | test/recorder.test.mjs |
| ⑥ | 응시 화면이 만든 responses CSV → runEngine 오류 없음 | test/screens.test.mjs |
| ⑦ | index.html·응시 화면 코드가 engine.js·정답표를 불러오지 않음 | test/screens.test.mjs |
| ⑧ | 합성 데이터 리플레이: 판단 보류 → 단계 변화 순서, 응시 화면 이벤트로 리플레이한 최종 기록 = responses | test/replay.test.mjs |
| ⑨ | 기존 엔진 테스트 그대로 통과 | test/engine.test.mjs |
| 추가 | 더블클릭용 HTML이 최신이고, 응시자 HTML 안에 엔진·정답표가 없음 | test/screens.test.mjs |
| 추가 | 세트당 10문항·번호 형식, 이미지 경로가 실제 PNG, 자리표시 이미지 미사용, 제한 시간 40분, T 번호 판별 | test/items.test.mjs |
| 추가 | 10문항 1세션: 응시 기록 로직 → CSV → 엔진 → 리플레이 계산까지 (판단 보류 → 단계 변화, 최종값 일치, 알림 문구) | test/pipeline.test.mjs |
| 추가 | 응시 파일 정리: P/R/T 분리, 도움 받음 R 세션 제외, 중복·충돌·배정표 불일치 경고, 정리 → run-engine → evaluate 끝까지, 이름 바꾼 합성 데이터 표시 | test/merge.test.mjs |
| 추가 | 실험 전 고정 기록 비교 | test/freeze.test.mjs |
| 4판 ①~⑨ + 투트랙 | 규칙 하나로 확인 필요 불가(32조합, 트랙별), 가점만 불가(트랙별 15점), 같은 트랙 80점·55점, 다른 트랙끼리는 더하지 않음(max)·sum 방식, A는 정답률 0.6 이상일 때만, 점수 50 이상·트랙 구성 오류면 멈춤, ① 95분위 손 계산(0.9333·0.9), 배점 2/3/4 난이도, AI 오답 문항(최빈값·동점·2개 미만), 분위수 손 계산(0.6·0.08·42), 리플레이 알림 없음·순서만 변경, engine에 labels 없음 | test/rules.test.mjs |

## 20. 직접 확인할 항목 (자동 테스트로 확인할 수 없는 것)

- [ ] 아이패드 가로 화면에서 문항 이미지·보기·이동 버튼이 한 화면에 다 보이는가 (실제 문항 이미지로)
- [ ] 보기 버튼, 문항 번호, 이전/다음을 손가락으로 정확히 누를 수 있는가 / 두 번 탭해도 화면이 확대되지 않는가
- [ ] '진행자: 계속'을 짧게 누르면 넘어가지 않고 2초 누르면 넘어가는가 (아이패드 터치)
- [ ] 아이패드 Safari에서 파일 3개가 '파일' 앱에 저장되는가 / 공유 메뉴 '파일에 저장'이 되는가
- [ ] 저장된 CSV를 엑셀·Numbers에서 열 때 한글이 깨지지 않는가
- [ ] 홈 화면으로 나갔다 돌아왔을 때 이어서 진행되고 events에 page_hidden/page_visible이 남는가
- [ ] Safari 탭을 닫았다가 같은 주소를 다시 열면 이어서 진행되는가 (session_resume)
- [ ] 감독관 화면에서 여러 응시자의 `*_responses.csv`, `*_events.csv`를 한 번에 고를 수 있는가 (아이패드 '파일' 앱)
- [ ] 리플레이 20× 재생이 끊기지 않는가 (실제 응시자 수 기준)
- [ ] 팀원 노트북(Windows/Mac)에서 ZIP을 풀고 `index.html`, `supervisor.html`을 더블클릭해 열리는가

## 21. 팀원 테스트 (아이패드로 따라 하기) — 이전 기록, 이제는 22장(Windows)을 따름

앱이 실험 당일처럼 동작하는지 팀원끼리 점검하는 순서입니다. 응시자 번호는 **T01, T02**(앱 점검용)를 씁니다.

**준비**
- [ ] GitHub Pages가 켜져 있다 (17장). 아이패드 Safari에서 감독관 화면 링크가 열린다
- [ ] 진행자 아이패드 '파일' 앱에 `answer_key.csv`(정답표)를 저장해 둔다 — 팀 공유 폴더에서 받기, **저장소에는 올리지 않음**
- [ ] 아이패드: 일반 탭 사용(개인정보 보호 브라우징 X), 방해 금지 모드 켜기, 자동 잠금 '안 함'

**응시자 T01 (세트 순서 X → Y)**
1. [ ] **시작 입력**: T01 링크 열기 → 응시자 번호에 `T01`이 미리 채워져 있고 '앱 점검용' 안내가 보임 → 좌석 `A-01` 입력 → '연습 문항 시작'
2. [ ] **연습 문항**: 연습 문항 이미지(3²−2)가 보임 → 보기를 눌러 선택 표시 확인 → '연습 마치기' → '시작'
3. [ ] **세트 1**: 상단 '첫 번째 세트', '남은 시간 25:00'부터 줄어듦 / 문항 이미지 10개가 모두 보임(빨간 '불러오지 못했습니다' 안내가 없어야 함) /
   보기 선택 → 번호 버튼에 ✓ / '이전'·'다음'·번호 버튼 이동 / 한 문항은 답을 바꿔 보기 / 한 문항은 일부러 비워 두기 /
   중간에 홈 화면으로 나갔다가 돌아오기 / Safari를 새로고침해도 같은 문항으로 돌아오는지 확인 → '제출' → 미응답 개수 안내 확인 → '제출'
4. [ ] **대기 화면**: "진행자에게 알려 주세요" / '진행자: 계속'을 **짧게** 누르면 안 넘어감, **2초 누르면** 세트 2 시작
5. [ ] **세트 2**: '두 번째 세트', 세트 Y 문항 10개가 모두 보임 → 끝까지 풀고 '제출'
6. [ ] **자기보고**: 세트 X·Y 각각 예/아니오 선택 → '제출' (둘 다 골라야 버튼이 켜짐)
7. [ ] **파일 저장**: 종료 화면 제목에 '앱 점검용 기록' 표시 → 파일 3개 저장(또는 '공유 메뉴로 3개 보내기' → '파일에 저장') →
   '파일' 앱 → 다운로드 폴더에 `T01_responses.csv`, `T01_events.csv`, `T01_selfreport.csv`가 있는지 확인
8. [ ] '다음 응시자 준비' → 확인 창의 '다음 응시자 준비'로 시작 화면으로

**응시자 T02 (세트 순서 Y → X)**
9. [ ] T02 링크로 1~8 반복 (좌석 `A-02`). 세트 1이 **Y 세트**(첫 문항 (1/9)^(-1/2)×27^(2/3))로 나오는지 확인
   - 8번('다음 응시자 준비')을 빼먹고 T02 링크를 열면 T01 종료 화면과 함께 "링크의 응시자 번호는 T02이지만…" 안내가 나옵니다. 그때 '다음 응시자 준비'를 누르고 확인하면 됩니다.

**감독관 화면에서 불러오기**
10. [ ] 감독관 링크 열기 → '응시 기록'에서 `T01_responses.csv`, `T02_responses.csv` 함께 선택 → '이벤트 기록'에서 `T01_events.csv`, `T02_events.csv` 선택 →
    '정답표'에서 `answer_key.csv` 선택 → 기준 그룹 칸의 **'합성 기준 데이터 사용 (앱 점검용)'** 누르기
11. [ ] 상단에 **'🛠 앱 점검용 기록'**과 '합성 데이터(테스트용)' 표시, 안내 문구가 보임
12. [ ] 좌석 배치도 A-01·A-02 칸에 T01·T02, 세트, 단계(글자+기호+색), '점수 n', '앱 점검용' 표시
13. [ ] 좌석을 눌러 상세 보기: 정답 수가 일부러 비운·틀린 문항 수와 맞는지, 문항별 걸린 시간 막대 10개가 실제로 머문 시간과 비슷한지
    (단계와 기준값은 합성 기준 그룹으로 계산되므로 **앱 동작 확인용**입니다)

**리플레이**
14. [ ] 리플레이 칸에서 20× 선택 → '▶ 재생': 처음에는 모든 좌석이 '판단 보류' → 끝난 문항이 6개가 되면 단계가 나타남
15. [ ] 진행 막대를 끌어 앞뒤로 이동해도 좌석 상태가 그 시점에 맞게 바뀜 / '확인 필요'로 바뀐 좌석이 있으면 상단 알림 목록에 `[mm:ss] 좌석 A-0n 확인 필요 · 점수 n`
16. [ ] '최종 결과 보기'로 돌아오면 좌석 상태가 응시 기록 파일로 계산한 결과로 바뀜

**마무리**
- [ ] 응시 아이패드 시작 화면의 '이 기기에 저장된 기록'에서 T01, T02 삭제
- [ ] 문제가 있으면: 어느 단계(번호), 어떤 화면, 무엇을 눌렀는지, 화면 캡처를 함께 기록
- [ ] T 기록 파일은 실험 데이터 폴더에 넣지 않기

---

# 실험 운영 (Windows 노트북 기준)

## 22. 실험 운영 순서

### 22-1. 준비물
| 컴퓨터 | 필요한 것 |
|---|---|
| 응시 노트북 (응시자마다 1대) | Chrome 또는 Edge, 인터넷(GitHub Pages) 또는 ZIP을 풀어 둔 폴더 |
| 감독관 노트북 | Chrome 또는 Edge, `answer_key.csv`(정답표, 저장소에 없음) |
| 분석 노트북 (진행자) | 위 + **Node.js LTS**(https://nodejs.org, 설치만 하면 됨) — `windows\*.bat`용 |

### 22-2. 진행자 배정표와 응시 링크
1. `tools.html` 더블클릭 → '빈 배정표 양식 받기' → 엑셀로 채워 `assignment.csv`로 저장 (UTF-8 CSV)
   - 열: `examinee_id`(P01…), `seat_id`(A-01…), `order`(XY/YX), `ai_set`(X/Y = AI 도움으로 풀 세트)
   - 순서·AI 세트는 응시자마다 균형 있게(XY·YX 반반, ai_set X·Y 반반) 배정
   - **배정표는 비밀**: 진행자 컴퓨터에만 두고 저장소·공유 폴더에 올리지 않음 (`.gitignore`로 막아 둠)
2. 진행자 도구 '1. 응시 전'에서 배정표를 고르면 응시자별 링크가 나옵니다 → '링크 목록 저장'
   (링크에는 AI 세트가 들어가지 않으므로 응시 노트북 준비 담당에게 줘도 됨)
3. 응시 노트북마다 해당 링크를 열어 두고, 시작 화면의 번호·좌석·세트 순서를 확인

### 22-3. 리허설 (실제 AI 도움 방식으로, 1~2명)
> 인쇄용 진행표: `rehearsal.html` (https://f320227.github.io/CBT-checking/rehearsal.html) — 시간표, 역할, T11~T14 응시 링크, 체크리스트, 기록지.
> 리허설 기록으로 분석 과정을 연습하려면 `windows\1r_merge_rehearsal.bat` 또는 진행자 도구의 '리허설 모드'를 씁니다(T 기록을 실험처럼 정리, 결과에 '앱 점검용' 표시).
- [ ] AI 도움 세트를 **실제 방식**(초소형 카메라 촬영 → 휴대폰 AI → 이어폰)으로 풀어 봄. 응시 노트북에서는 다른 프로그램으로 바꾸지 않음
- [ ] 문항당 걸린 시간 메모, 10문항이 25분 안에 끝나는지 확인
- [ ] 응시 기록의 `page_hidden` 이벤트가 거의 없는지 확인 (지난 팀 테스트에서는 화면 전환이 많았음 → 실제 방식과 다름)
- [ ] 혼자 푸는 세트도 한 번 풀어 보고 시간 감각 비교
- [ ] 리허설에서 진행 순서·안내 문구를 고쳤으면 이때 고치고, **고정(22-6)은 리허설 뒤에**

### 22-4. 기기 검사 (Windows 노트북, Chrome·Edge 각각)
- [ ] 시작 화면: 링크로 번호·좌석이 채워짐, '세트 순서'가 배정표와 같음
- [ ] 문항 21장(P01, X01~X10, Y01~Y10)이 잘리지 않고 보임 (노트북 화면 1366×768 이상, 브라우저 확대 100%)
- [ ] 마우스 클릭·키보드(1~5, ←/→) 모두 동작
- [ ] F5(새로고침)·탭 닫았다 다시 열기 → 같은 문항에서 이어짐
- [ ] 제한 시간 25분이 지나면 자동 제출 (자동 검사로 확인함, 실제 1회는 25분 기다려 보기 권장)
- [ ] 대기 화면 '진행자: 계속'은 2초 눌러야 넘어감
- [ ] 종료 화면 파일 3개가 '다운로드' 폴더에 저장됨. '3개 모두 다시 저장' 때 Chrome이 "여러 파일 다운로드"를 물으면 **허용**
- [ ] 절전·화면 보호기 끄기(전원 설정), 알림 끄기(집중 지원), 브라우저 전체 화면(F11) 권장
- [ ] 시크릿(InPrivate) 창이 아닌 일반 창 사용 (이어하기 백업 때문)

### 22-5. 기준 그룹(R) 응시
- 실험 응시자(P)와 **다른 사람**이 **두 세트 모두 혼자** 풉니다. 응시자 번호 R01, R02…
- 링크: `https://f320227.github.io/CBT-checking/index.html?order=XY&id=R01&seat=A-01` (순서는 사람마다 XY·YX 번갈아)
- 한 명이 X·Y 두 세트를 풀면 기준 세션이 세트마다 1개씩 생깁니다. **세트당 최소 5개(5명), 권장 12명 이상, 가능하면 20명** (20개 이상이면 95% 경계)
- 자기보고가 '도움 받음(예)'인 R 세션은 정리 단계에서 기준에서 자동으로 빠집니다
- 기준 그룹 응시는 실험 응시 **전에** 끝내고, 실험 전 고정(22-6) 때 함께 고정하는 것을 권장합니다

### 22-5b. AI 풀이 라이브러리 만들기 (규칙 ② AI 응답 일치에 필요)
- 팀원이 응시자 번호 **AI01, AI02…**로 응시 화면에서 '카메라 → 휴대폰 AI → 이어폰' 방식으로만 풉니다 (링크 예: `index.html?order=XY&id=AI01&seat=D-01`).
- 모은 파일을 진행자 도구(AI 이름·입력 방식 입력) 또는 `node cli/merge-results.mjs --ai-name "ChatGPT" --input-method camera_phone_earphone`으로 정리하면 `ai_library.csv`로 따로 저장됩니다(실험·기준 그룹에 섞이지 않음).
- 세트당 3회 이상 실행하세요. 최빈값이 오답인 'AI 오답 문항'이 세트마다 2개 이상 있어야 규칙 ②가 계산됩니다(CRITERIA.md 4장).
- 라이브러리는 실험 전 고정 때 함께 고정합니다.

### 22-6. 실험 전 고정
결과를 본 뒤 규칙·기준·문항을 바꾸지 않았다는 근거를 남깁니다.
1. 리허설로 고칠 것을 다 고친 뒤: `node cli/freeze-check.mjs --write --note "실험 전 고정"` → `freeze.json` 생성
2. `freeze.json`을 커밋하고 그 커밋에 태그(예: `experiment-freeze-v1`)를 붙여 push
3. 이후 `windows\0_freeze_check.bat`으로 언제든 확인. 고정 뒤 `config.json`·엔진·문항이 바뀌면 `run-engine` 결과 맨 위에 "고정 이후 바뀐 파일" 안내가 붙습니다

### 22-7. 응시 후: 파일 모으기 → 정리 → 분석 → 평가
1. 응시 노트북마다 '다운로드' 폴더의 `P01_responses.csv`, `P01_events.csv`, `P01_selfreport.csv` …를 USB 등으로 모아 분석 노트북의
   `data\private\collected\` 폴더에 넣고, 배정표 `assignment.csv`도 같이 넣습니다. R(기준 그룹) 파일도 같은 폴더에 넣습니다.
2. **정리**: `windows\1_merge.bat` 더블클릭 (또는 `tools.html` '2. 응시 후'에서 파일 선택 → 저장 → `data\private\`로 옮김)
   - 결과: `data\private\responses.csv`(P), `reference_responses.csv`(R, 도움 받음 세션 제외), `labels.csv`(조건표), `app_check_*.csv`(T, 실험과 분리), `merge_report.txt`
   - `merge_report.txt`의 경고(중복 파일, 같은 세션 충돌, 배정표와 실제 순서 다름, 기준 데이터 부족 등)를 꼭 확인
3. `answer_key.csv`(정답표)를 `data\private\`에 넣습니다 (저장소에는 넣지 않음)
4. **분석**: `windows\2_analyze.bat` → `results\private\` (조건표는 읽지 않음)
5. **평가**: `windows\3_evaluate.bat` → `results\private\evaluation.md` (저장된 기준값을 그대로 쓰고 조건표와 합침)
6. 감독관 화면에서 보려면 `supervisor.html`에 `responses.csv`(또는 응시자별 파일), `events.csv`, `reference_responses.csv`, `answer_key.csv`를 넣습니다

`data\private\`, `results\private\`, 배정표, 응시자별 파일은 `.gitignore`로 막혀 있어 커밋되지 않습니다.

### 22-8. 개인정보·연구 윤리 체크리스트
- [ ] 참가 동의서(연구 목적, 기록 항목: 답·시간·화면 전환 기록, 보관 기간, 중도 철회 가능)를 받음
- [ ] 실명 ↔ 가명 번호(P01…) 대응표는 종이 또는 저장소 밖 한 곳에만 보관, 분석 파일에는 가명만
- [ ] 응시 파일 전달은 USB·팀 공유 드라이브 등 정한 한 가지 방법으로 (메신저 전송은 사본이 남으니 피하거나, 받은 뒤 대화방 파일 삭제)
- [ ] 정답표·풀이 PDF·배정표는 응시자 노트북·공개 저장소에 두지 않음
- [ ] 실험이 끝나면 응시 노트북 브라우저의 '이 기기에 저장된 기록'을 삭제
- [ ] 결과 보고에는 숫자와 분모만, '확인 필요' 등은 판정이 아니라 다시 볼 순서임을 명시
