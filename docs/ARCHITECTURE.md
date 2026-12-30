# ARCHITECTURE — 시스템 구조

실제로 구현된 구조를 설명한다. 아직 없는 것은 없다고 적는다.

## 1. 전체 구조

```
브라우저 ─────────────────────────────────────────────
  화면 (src/components, src/merge)
   └─ api.ts
       ├─ store/client.ts        이력 요청, 이미지 올리기, 브라우저 열쇠와 이름
       ├─ store/generate.ts      생성 한 번의 진행: 시작 기록 → AI → 이미지 저장 → 결과 기록
       ├─ store/assets.ts        이미지 확인, 축소
       ├─ store/local.ts         예전 IndexedDB 작업을 읽어 서버로 옮김
       └─ store/engineClient.ts  AI 단계 호출
                │
Vercel 함수 ────▼─────────────────────────────────────
  api/store.ts ─▶ server/store/handler.ts     입력 검사, 누구인지 확인
                   ├─ repository.ts   프로젝트, 커밋, 브랜치, HEAD   ← AI를 전혀 모른다
                   ├─ merges.ts       세션, 시도, 피드백, 승인
                   ├─ assets.ts       용량 제한, 올린 파일 확인, 프로젝트 삭제
                   ├─ copies.ts       Fork, 예시, 예전 작업 옮기기
                   └─ db.ts, postgres.ts, images.ts   Supabase 연결
  api/{status,merge,evaluate}.ts ─▶ server/handlers.ts ─▶ engine.ts ─▶ adapters/
                                    AI 호출. 이력을 모르고 아무것도 저장하지 않는다
```

**왜 이렇게 나눴나**

- **이력은 서버의 DB.** 만든 과정을 누구나 볼 수 있고, 규칙을 DB가 지킨다. 자세한 내용은 [STORAGE_DESIGN](STORAGE_DESIGN.md)에 있다.
- **Repository와 Merge를 분리**해서 AI가 실패해도 버전 관리는 동작한다.
- **Engine은 상태가 없다.** 이미지와 글을 받아 결과만 돌려주므로 커밋이나 브랜치를 바꿀 방법이 없다.
- **설정을 파일로 분리**해서 코드를 고치지 않고 실험한다.

로컬에서는 `vite.config.ts`가 같은 코드를 실행하고, DB와 이미지 저장소만 `server/store/local.ts`의 것으로 바꾼다.

## 2. Workflow 교체 지점

| API | 하는 일 | 실패하면 |
|---|---|---|
| `GET /api/status` | 쓸 수 있는 모드와 입력 크기 | — |
| `POST /api/merge` | `[plan] → generate`. 피드백이 있으면 `revise.md`를 쓴다 | 시도 실패 |
| `POST /api/evaluate` | 후보를 Rubric으로 평가. workflow에 evaluator가 있을 때만 호출된다 | **이미지는 유지**하고 평가 오류만 기록 |

생성과 평가를 따로 부르므로 평가가 실패하거나 탭이 닫혀도 이미 받은 이미지는 남는다.

| 단계 | 받는 것 | 돌려주는 것 |
|---|---|---|
| `MergePlanner.plan` | 요청문, 이미지, 피드백 | 자유 형식의 계획 |
| `ImageGenerator.generate` | 완성된 지시문, 이미지, 파라미터 | 이미지, 모델명, seed, 비용 |
| `Evaluator.evaluate` | 요청문, 원본, 후보, Rubric, 계획 | 기준별 판단과 근거 |

이미지 순서는 A, B, (수정일 때) 시작 후보다. 기록되는 `inputAssetIds`와 같다.

### 두 모드

| | Mock | AI |
|---|---|---|
| workflow | `mock-v0` | `baseline-v0` (환경 변수로 변경) |
| 생성 | 준비된 이미지 | Cloudflare FLUX.2 klein 4B |
| 평가 | 예시 문장 | 없음. Rubric을 설계한 뒤 붙인다 |
| 쓰이는 때 | AI를 쓸 수 없는 서버이거나, AI 실패 후 사용자가 데모 이미지를 고를 때 | 서버에 키가 있고 하루 제한이 0이 아닐 때 기본값 |

### 바꾸는 방법

- **지시문:** `prompts/baseline-v0`을 복사해 새 이름으로 만들고 workflow에서 가리킨다. `{{intent}}`, `{{feedback}}`, `{{plan}}`을 쓸 수 있다.
- **모델:** `generate` 메서드가 있는 객체를 `server/adapters/`에 만들고 `createHandlers`에 등록한 뒤, workflow의 `adapter`에 이름을 적는다. 사용자에게 보여 줄 실패는 `stepError`로 던진다. 다른 예외의 내용은 서버 로그에만 남는다.
- **호출 제한:** 정확한 집계가 필요하면 `UsageLimiter`를 공유 저장소로 구현해 `createHandlers`에 넘긴다.

### 임시로 정해 둔 것

실험을 위한 출발점일 뿐이며, 소유자가 설계할 부분이다.

- `baseline-v0`의 지시문은 "0번 이미지가 A, 1번이 B"라는 설명과 요청문뿐이다.
- Revise는 A, B, 고른 후보를 모두 입력으로 주고(O13) **이번 피드백만** 넣는다. 이전 피드백은 넣지 않는다.
- 결과 이미지는 A의 비율을 따른다.
- `illustrative-v0` Rubric은 화면 확인용 자리 표시다.
- 피드백 유형(정정, 취향, 새 요구)은 기록만 하고 동작에는 영향을 주지 않는다.

## 3. 상태 흐름

세션:

```
draft ─▶ running ─▶ review ─▶ approved
            │  ▲       │
            ▼  │       └────▶ cancelled (Discard)
          error ┘
```

- 실행 중에는 새 생성, 승인, Discard를 거부한다. 요청문 수정과 다른 시도 보기는 가능하다.
- 시도: `running → succeeded | failed | cancelled`. 새 시도를 만드는 트랜잭션에서 세션 상태를 확인하므로 탭이 여러 개여도 하나만 실행된다.
- 취소한 뒤 늦게 도착한 결과는 기록하되 상태는 `cancelled`로 둔다.
- 생성은 그 탭에서 진행된다. 탭이 살아 있는 동안 Web Lock을 쥐고 있으므로, 그 브라우저를 다시 열었을 때 잠금이 없는 실행 중 시도는 버려진 것으로 보고 실패로 표시한다. 다른 기기에서는 Cancel로 끝낼 수 있다. 이미지를 이미 받았다면 성공으로 살린다. **자동으로 다시 실행하지 않는다.** 이미 무료 한도를 썼을 수 있기 때문이다.

화면의 버튼은 **Generate**와 **Regenerate** 둘이고(DL-022), 기록은 세 방식(`mode`)으로 나눈다. Regenerate는 피드백이 있으면 `revise`, 없으면 `regenerate`, 피드백 없이 요청문만 바뀌었으면 `initial`이다.

| 방식 | 요청문 | 시작 이미지 | 피드백 |
|---|---|---|---|
| Generate (`initial`) | 지금 적힌 것 | A, B | 없음 |
| 피드백 없는 Regenerate (`regenerate`) | **고른 시도의 것** | 고른 시도와 같음 | 고른 시도와 같음 |
| 피드백 있는 Regenerate (`revise`) | 지금 적힌 것 | A, B, 고른 후보 | 새로 적은 것 |

`regenerate`는 입력을 그대로 반복하지만, 지시문 틀과 모델은 **현재 workflow 설정**을 따른다. 파일을 고쳤다면 같은 조건이 아니며, 두 시도의 `config`를 비교하면 알 수 있다.

## 4. 승인

한 트랜잭션에서 처리한다: 커밋 추가 → 브랜치 이동 또는 생성 → HEAD 이동 → 세션 종료. 중간에 실패하면 모두 취소된다.

- 기본은 새 브랜치다. 기존 브랜치는 움직이지 않는다.
- 현재 브랜치에 병합하려면 세션을 시작한 브랜치가 여전히 HEAD이고, 그 끝이 시작 때와 같아야 한다. 아니면 이유를 알리고 새 브랜치를 권한다.
- A와 B는 세션을 만들 때 커밋 ID로 고정된다.

## 5. 결정과 이유

| 결정 | 이유 |
|---|---|
| Python 서버와 SQLite를 없앰 | Vercel 함수는 파일을 보존하지 않는다. 서버와 화면이 같은 언어라 타입도 공유한다 |
| Next.js 대신 Vite + `/api` | 화면이 하나인 앱이라 서버 렌더링이 필요 없고, 기존 화면 코드를 그대로 쓴다 |
| 실제 Git을 쓰지 않음 | 시도, 평가, 피드백은 Git 객체로 표현하기 어색하다 |
| React Flow, 상태 관리 라이브러리, Tailwind 없음 | 화면이 셋이고 서버가 상태의 기준이다 |
| ORM 없이 SQL | 규칙을 `schema.sql` 한 곳에서 읽을 수 있다. 의존성은 드라이버(`postgres`)와 Supabase 저장소 클라이언트뿐이다 |
| 테스트와 로컬은 PGlite | 설치 없이 실제 Postgres의 제약과 트리거를 시험한다 |
| TypeScript 5.9로 고정 | TypeScript 7을 쓰면 Vercel 함수 빌드가 실패했다(CLI 48.12.1로 확인) |

## 6. 보안과 비용

- 키는 서버 환경 변수에만 있다. 상태 API와 오류 메시지에 나오지 않는지 테스트한다.
- 서버는 형식, 크기, 글자 수를 검사한 뒤에만 모델을 부른다. 실패해도 자동으로 재시도하지 않는다.
- 다른 웹사이트가 방문자의 브라우저로 보내는 요청은 Origin을 검사해 막는다. 브라우저가 아닌 프로그램의 직접 호출은 막지 못하므로 호출 제한이 필요하다.
- 비용 상한은 [README](../README.md)에 설명한 세 단계다. 확실한 것은 Cloudflare Free 플랜뿐이다.
- 올린 이미지와 기록은 Supabase에 저장되고 공개된다. AI 모드에서는 축소본과 요청문이 Vercel을 거쳐 Cloudflare로도 간다.
- 이미지 속 글자를 지시로 읽을 수 있는 언어 모델은 아직 쓰지 않는다. Planner나 Evaluator를 붙일 때 대비해야 한다.

## 7. 실제 환경에서 확인한 것과 남은 것

2026-12-28에 데모 쌍(`a.jpg`, `b.jpg`)과 한국어 요청으로 Generate와 Revise를 두 경로에서 한 번씩 실행했다. 4회 모두 성공했다.

| 경로 | 확인한 것 | 걸린 시간 (Generate, Revise) |
|---|---|---|
| 배포본(`creative-git.vercel.app`)의 `/api/merge`를 직접 호출 | Vercel 함수, 키, Cloudflare 요청과 응답 형식 | 4.8초, 5.3초 |
| 로컬 `npm run dev`의 화면(Edge) | 생성, 수정, 이미지 표시, 시도 기록 | 4.9초, 4.0초 |

눈으로 본 결과(에이전트의 관찰이며 채점이 아니다): 네 장 모두 A의 형태와 구도가 대체로 유지되고 보라색 광택 재질이 입혀졌다. 배포본에서는 색이 B보다 진했고, "B처럼 더 밝게"라고 수정하자 B보다 연해졌다.

아직 확인하지 못한 것:

- **품질.** 이미지 쌍 하나를 몇 번 실행했을 뿐이라 일반화할 수 없다.
- **배포본 화면에서의 AI 생성과 승인.** 로컬 화면에서는 2026-12-30에 무관한 두 이미지(램프, 버섯)를 실제 AI로 병합하고 승인까지 확인했다(1회). 배포본은 API만 시험했다.
- **실제 오류 응답.** 무료 한도 초과, 혼잡, 잘못된 키는 가짜 응답으로만 시험했다.

## 8. 테스트

| 대상 | 위치 | 확인하는 것 |
|---|---|---|
| 저장 | `tests/store` | HEAD와 브랜치 이동, 권한, 동시 변경, DB 제약, 업로드 확인과 용량, Fork, 옮기기 |
| 서버 | `tests/server.test.ts` | 입력 검사, 호출 제한, 설정 오류, 키 비노출, Cloudflare 요청 형식 |
| 전체 흐름 | `e2e` | 실제 브라우저에서 Merge부터 승인까지, 새로고침, 가져오기, 키보드, AI 모드(가짜 응답) |

생성 품질은 자동 테스트가 아니라 [실험](EXPERIMENTS.md)에서 확인한다.
