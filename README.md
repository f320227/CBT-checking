# 패턴가드(가칭) 이상 탐지 엔진 - MVP

CBT(컴퓨터 기반 시험) 응시 기록에서 **풀이 시간과 정답 패턴이 기준 집단과 다른 세션**을 찾아 감독관에게
"확인 필요 / 관찰 / 정상 범위 / 판단 보류" 네 단계로 알려 주는 엔진입니다.

- 이번 범위는 **엔진뿐**입니다. CBT 응시 화면이나 감독관 대시보드 화면은 만들지 않았습니다.
- 엔진의 결과는 판정이 아니라 **사람이 다시 확인할 순서를 정하는 참고 정보**입니다.
- 외부 npm 패키지가 없습니다. Node.js 18 이상만 있으면 됩니다(`npm install` 불필요).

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

# (3) 기술 테스트
node --test test/engine.test.mjs       # 또는 npm test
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
├─ cli/svg.mjs, cli/io.mjs  CLI 도우미 (산점도 그리기, 파일 입출력)
├─ test/engine.test.mjs     기술 테스트 (node:test)
├─ data/                    빈 양식 5개 + 합성 데이터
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

## 4. 지표 (정확히 3개, 세션 단위)

| 지표 | 공식 | 의심 방향 | 사유 문구 |
|---|---|---|---|
| **A 시간 일정함** | 유효 문항 시간의 표준편차 ÷ 평균 (변동계수) | 낮을수록 | 문항과 무관하게 풀이 시간이 일정함 |
| **B 정답률** | 맞힌 문항 수 ÷ 정답표의 그 세트 문항 수 | 높을수록 | 정답률이 높음 |
| **C 바닥 시간** | 가장 빨리 푼 k문항의 평균 시간 (k = config, 기본 2) | 길수록 | 빨리 푼 문항이 하나도 없음 |

- **표준편차는 n으로 나눕니다**(모집단 표준편차): `sd = √( Σ(tᵢ − 평균)² / n )`. n−1이 아닙니다.
  예) 30, 40, 50, 60초 → 평균 45, sd = √125 = 11.180 → A = 0.2485
- A는 유효 문항이 2개 미만이면 '계산 불가'입니다.
- B에서 미응답과 기록이 없는 문항은 오답입니다.
- C는 유효 문항이 k개보다 적으면 '계산 불가'입니다.

## 5. 기준값 규칙

규칙은 고정이고, 숫자는 기준 데이터로 계산합니다. 실험 세션이나 labels를 보고 기준값을 정하지 않습니다.

### baseline_source (config.json)

| 값 | 기준 데이터 | 상태 |
|---|---|---|
| `"reference_file"` (기본) | 기준 그룹 기록(reference_responses)의 **같은 세트** 세션들 | 구현됨 |
| `"same_round"` | 이번 회차 **같은 세트의 다른 응시자들**. 판단 대상 세션 자신은 제외 (세션마다 기준값이 따로 계산되어 `thresholds.by_session`에 저장) | 구현됨 |
| `"past_rounds"` | 문제은행 출제용: 과거 회차에서 같은 문항을 푼 기록으로 기준값 계산 | **후속 개발** (지금은 실행 시 안내 오류) |

### 기준 세션 수에 따른 규칙 (지표마다 계산 가능한 기준 세션 수로 판단)

- **20개 미만 → 범위 규칙**
  - A 기준 = 기준 세션 A의 최솟값 (이보다 **낮으면** 해당)
  - B 기준 = 기준 세션 B의 최댓값 (이보다 **높으면** 해당)
  - C 기준 = 기준 세션 C의 최댓값 (이보다 **길면** 해당)
- **20개 이상 → MAD 규칙**: `중앙값 ∓ 2 × (1.4826 × MAD)`. 의심 방향 경계만 씁니다(A는 아래쪽, B·C는 위쪽).
  - MAD = |값 − 중앙값|들의 중앙값
  - MAD가 0이면 범위 규칙으로 대체하고 경고(`mad_zero_fallback`)를 남깁니다.
- B 기준이 1.0 이상이면 **'B가 작동하지 않음'** 경고를 냅니다(기준 세션이 모두 만점에 가까운 경우).
- 세트당 기준 세션이 5개 미만이면 **'기준 데이터 부족'** 경고를 냅니다.
- 판단은 엄격 부등호입니다(기준값과 같으면 비해당).

`thresholds` 객체에는 기준값, 사용 규칙, 기준 세션 수, 계산 시각(`computed_at`), 계산에 쓴 설정값이 들어가고,
CLI는 이를 `results/thresholds.json`으로 저장합니다. **evaluate는 이 파일을 그대로 읽기만 합니다.**

## 6. 판정 규칙과 표시

- 지표마다 `해당 / 비해당 / 계산 불가`
- 해당 수 3 → **확인 필요**, 2 → **관찰**, 0~1 → **정상 범위**
- 시간 기록이 유효한 문항이 `min_items`(기본 6)보다 적으면 단계 대신 **판단 보류** (시험 도중 호출 대비)
- 화면용 요약: `확인 필요 · 해당 3/3`, 계산 불가가 있으면 `관찰 · 해당 2/3 · 계산 불가 1`
- 사유: `문항과 무관하게 풀이 시간이 일정함 (0.064, 기준 0.256 미만)` 처럼 값과 기준값을 함께 표시

### AI 오답 일치 (참고 정보, 단계 판정에 쓰지 않음)

- 문항마다 AI 풀이 라이브러리에서 **AI가 가장 많이 고른 오답**을 구합니다(공동 1위면 모두 인정).
- 일치 = 응시자가 답을 골랐지만 틀린 문항 중 그 답이 AI 최다 오답과 같은 문항 수
- 분모 = 응시자가 답을 골랐지만 틀린 문항 수 (미응답은 고른 답이 없어 제외)
- 분모가 2 미만이면 '판단 불가'. 사유 끝에 `(참고) AI 오답 일치 2/3` 형태로 붙습니다.

## 7. 출력 파일

| 파일 | 만드는 곳 | 내용 |
|---|---|---|
| `session_scores.csv` | run-engine | 세션별 A·B·C 값, 유효 문항 수, 지표별 해당 여부, 단계, 적용 기준값, 사유 |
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
  import { runEngine } from './patternguard/src/engine.js';
  import { parseCSV } from './patternguard/src/csv.js';   // CSV를 쓸 때만 필요

  // 1) 객체 배열로 바로 넣기 (CBT 화면이 이미 가진 기록)
  const records = [
    { examinee_id: 'P01', set_id: 'X', seat_id: 'A-01', item_id: 'X1', answer: 3, time_sec: 41.2 },
    { examinee_id: 'P01', set_id: 'X', seat_id: 'A-01', item_id: 'X2', answer: null, time_sec: 55.0 }, // 미응답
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

### runEngine 출력 예 (합성 데이터의 한 세션, 일부 생략)

```jsonc
{
  "sessions": [{
    "session_id": "P02|Y", "examinee_id": "P02", "set_id": "Y", "seat_id": "A-02",
    "A": 0.0643, "B": 1, "C": 53.25,
    "n_items_total": 8, "n_correct": 8, "n_rows": 8, "n_time_valid": 8, "n_record_issues": 0,
    "flags": { "A": "해당", "B": "해당", "C": "해당" },
    "hit_count": 3, "stage": "확인 필요", "summary": "확인 필요 · 해당 3/3",
    "reasons": [
      "문항과 무관하게 풀이 시간이 일정함 (0.064, 기준 0.256 미만)",
      "정답률이 높음 (1.000, 기준 0.750 초과)",
      "빨리 푼 문항이 하나도 없음 (53.3초, 기준 50.9초 초과)",
      "(참고) AI 오답 일치 판단 불가 (틀린 문항 0개)"
    ],
    "thresholds_used": { "A": 0.2563, "B": 0.75, "C": 50.9, "rule_A": "range", "rule_B": "range", "rule_C": "range", "n_reference_sessions": 12 },
    "ai_match": { "matched": 0, "wrong": 0, "status": "판단 불가", "text": "(참고) AI 오답 일치 판단 불가 (틀린 문항 0개)" }
  }],
  "thresholds": {
    "baseline_source": "reference_file", "computed_at": "2026-11-26T10:50:42.774Z",
    "config_used": { "k": 2, "min_items": 6, "mad_switch_n": 20, "mad_multiplier": 2, "mad_scale": 1.4826, "min_reference_per_set": 5 },
    "by_set": { "Y": { "n_reference_sessions": 12,
      "A": { "value": 0.2563, "rule": "range", "rule_text": "범위 규칙", "direction": "below", "n": 12 },
      "B": { "value": 0.75, "rule": "range", "rule_text": "범위 규칙", "direction": "above", "n": 12 },
      "C": { "value": 50.9, "rule": "range", "rule_text": "범위 규칙", "direction": "above", "n": 12 } } },
    "warnings": []
  },
  "warnings": [
    { "source": "records", "type": "time_missing", "session_id": "P02|X", "set_id": "X", "item_id": "X3",
      "message": "문항 X3: 시간 기록 없음 (시간 지표에서 제외)" }
  ],
  "dashboard": {
    "baseline_source": "reference_file", "n_sessions": 20,
    "stage_counts": { "확인 필요": 1, "관찰": 4, "정상 범위": 14, "판단 보류": 1 },
    "notices": [],
    "seats": [{ "seat_id": "A-02", "set_id": "Y", "stage": "확인 필요", "hit_count": 3,
                "summary": "확인 필요 · 해당 3/3", "flags": { "A": "해당", "B": "해당", "C": "해당" }, "reasons": ["..."] }]
  }
}
```

다른 내보내기 함수도 따로 쓸 수 있습니다:
`computeMetrics(records, answerKey, config)`, `buildThresholds(referenceRecords, answerKey, config, { excludeSessionId })`,
`classifySession(metrics, thresholds, config)`, `aiAnswerMatch(records, answerKey, aiLibrary)`.

## 9. 설정값 (config.json)

| 키 | 기본값 | 뜻 |
|---|---|---|
| `k` | 2 | C에 쓰는 가장 빠른 문항 수 |
| `min_items` | 6 | 유효 시간 문항이 이보다 적으면 판단 보류 |
| `baseline_source` | `"reference_file"` | 기준 데이터 출처 |
| `mad_switch_n` | 20 | 범위 규칙 → MAD 규칙 전환 기준 세션 수 |
| `mad_multiplier` | 2 | MAD 규칙 배수 |
| `mad_scale` | 1.4826 | MAD 보정 상수 |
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
| ③ | 기준 19세션 → 범위 규칙, 20세션 → MAD 규칙(손 계산 39.326과 일치), MAD=0 → 범위 규칙 대체 + 경고 |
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
- CBT 웹 화면 연동 (이번 범위 아님)
