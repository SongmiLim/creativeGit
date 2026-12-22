# ARCHITECTURE — 시스템 구조

별도 표기가 없으면 모두 [제안]이다. PoC 결과에 따라 4장과 5장은 바뀔 수 있다.

## 1. 전체 구조

```
 브라우저 (React)
   │  HTTP/JSON, 이미지 URL          127.0.0.1만 허용
   ▼
 FastAPI
   ├─ api/          요청 검증, 응답 변환
   ├─ domain/       커밋, 방향, 합치기 규칙 (외부 의존성 없음)
   ├─ workflows/    Merge 상태 머신, 단계 실행, 중단 조건
   ├─ config/       프롬프트, Rubric, Workflow 설정을 읽고 버전을 기록
   ├─ providers/    모델별 어댑터 + Mock
   └─ storage/      SQLite, 이미지 파일
```

의존 방향은 바깥에서 `domain`으로만 향한다. `domain`은 FastAPI, SQLAlchemy, 제공자 SDK를 import하지 않는다.

### 소유자가 직접 고치는 파일

```
prompts/{analysis,planning,generation,evaluation,refinement}/*.md
rubrics/rubric_v1.json
config/workflow.yaml        켜고 끌 단계, 중단 조건, 모델 선택
```

- 앱은 시작할 때 형식을 검사하고, 틀리면 어느 파일의 어디가 잘못됐는지 알린다.
- 실행할 때마다 사용한 파일의 전체 내용을 해시와 함께 저장한다. 파일을 나중에 고쳐도 과거 실행이 무엇을 썼는지 알 수 있다.
- 1~6차 실험은 이 설정만 바꿔 실행한다. 실험마다 코드가 달라지지 않는다.

## 2. 기술 스택

| 영역 | 선택 | 원안 대비 |
|---|---|---|
| Frontend | React, TypeScript, Vite | 동일 |
| UI | Tailwind CSS, shadcn/ui | 동일 |
| 그래프 | React Flow | 동일. 이동·확대·선택에 쓰고, 노드 연결과 이동 편집은 끈다. 배치는 방향별 줄 배치를 직접 계산한다 |
| 서버 상태 | **TanStack Query** | **추가.** 서버 데이터까지 Zustand에 두면 캐시와 무효화를 직접 구현하게 된다 |
| UI 상태 | Zustand | 선택 항목, 패널 상태, 작성 중인 입력에만 사용 |
| API 타입 | **OpenAPI에서 TS 타입 생성** | **추가.** 양쪽 타입이 어긋나는 것을 막는다 |
| Backend | Python, FastAPI, Pydantic | 동일 |
| DB | SQLite, SQLAlchemy, **Alembic** | 마이그레이션 도구 추가 |
| 이미지 처리 | Pillow, OpenCV | OpenCV는 마스크 합성과 영역 비교에 사용 |
| Workflow | Python 상태 머신 + DB 상태값 | 동일. 복잡해지면 LangGraph를 검토 |
| 테스트 | Pytest, Vitest, Playwright | 동일 |

상태 머신이면 충분한 이유: 단계가 정해져 있고, 반복은 하나이며, 멈추는 조건이 명시적이다. AI가 다음 단계를 자유롭게 고르게 하면 비용을 예측하기 어렵고 단계별 효과도 비교할 수 없다.

## 3. 설계 결정

| ID | 결정 | 이유 | 감수하는 것 |
|---|---|---|---|
| D1 | 실제 Git을 백엔드로 쓰지 않는다 | 요소 출처, 후보, 평가는 Git 객체로 표현하기 어색하다 | Git 도구와 호환되지 않는다 |
| D2 | 커밋은 불변, 방향은 커밋을 가리키는 참조 | 복원과 분기가 포인터 이동이나 추가로 끝난다 | 오타도 고칠 수 없다. 메모로 보완한다 |
| D3 | 생성과 커밋 사이에 후보를 둔다 | 확률적 결과를 고르는 과정이 창작의 일부이고, 버린 이유가 핵심 데이터다 | 저장량 증가 |
| D4 | 복원은 새 커밋을 추가한다 | 방향의 앞을 과거로 옮기면 이후 버전이 화면에서 사라져 "잃어버리지 않는다"는 원칙을 어긴다 | 그래프가 길어진다 |
| D5 | 요소의 출처를 부모 관계와 따로 기록한다 | "무엇에서 이어졌나"와 "어떤 요소를 가져왔나"는 다른 정보다 | 기록할 것이 는다 |
| D6 | 이미지는 내용 해시로 파일에 저장하고 DB에는 메타데이터만 둔다 | 중복 제거와 무결성 확인이 쉽다 | 파일과 DB를 함께 백업해야 한다 |
| D7 | 보존을 "강제 가능"과 "검증만 가능"으로 나눈다 | 영역은 합성으로 보존할 수 있지만 "실루엣"이나 "분위기"는 불가능하다 | 사용자에게 차이를 설명해야 한다 |
| D8 | 어댑터가 능력을 선언한다 | 모델마다 마스크와 참조 수가 다르다 | 어댑터마다 관리할 정보가 는다 |
| D9 | DB, 이미지, 가상환경을 OneDrive 밖에 둔다 | 동기화 프로그램이 열려 있는 SQLite 파일을 건드리면 잠금 오류나 손상이 생길 수 있다. `node_modules`도 동기화 부하가 크다 | 현재 저장소 위치를 옮겨야 한다(Q4) |
| D10 | 프롬프트, Rubric, Workflow 설정을 코드와 분리하고 실행마다 내용을 남긴다 | 소유자가 직접 실험하고, 과거 결과와 비교할 수 있다 | 형식 검사가 필요하다 |
| D11 | 진행 중인 Merge는 커밋이 아닌 별도 기록이다 | 승인 전의 시도가 그래프를 채우지 않는다 | 저장 구조가 하나 는다 |

D9의 기본 경로는 저장소 `C:\dev\creative-git`, 데이터 `%LOCALAPPDATA%\CreativeGit`이고 환경 변수로 바꿀 수 있다.

## 4. Provider Adapter

```python
class ImageProvider(Protocol):
    def capabilities(self) -> Capabilities: ...
    def estimate_cost(self, req: ImageRequest) -> CostEstimate: ...
    async def generate(self, req: ImageRequest) -> ImageResult: ...

class Capabilities(BaseModel):
    model_id: str
    max_reference_images: int | None   # None = 문서에 명시되지 않음
    mask: Literal["hard", "guidance", "none"]
    supports_seed: bool
```

- 요청에는 역할이 붙은 이미지(`base`, `donor`, `mask`, `reference`)가 들어간다. 모델별 순서와 형식은 어댑터가 맞춘다.
- 지원하지 않는 기능을 조용히 무시하지 않는다. 오류를 내거나, 대체한 사실을 결과에 기록한다.
- `MockProvider`는 고정 이미지와 지연·오류를 재현하며 모든 자동 테스트가 이것을 쓴다.
- 이미지 분석용 `VisionProvider`는 별도 인터페이스로 둔다.

### 후보 모델 (2026-12-23 공식 문서 기준)

| | Google `gemini-nano-banana-3` | OpenAI `gpt-image-2.6-flare` / `-sunburst` | BFL `flux-2-pro` |
|---|---|---|---|
| 참조 이미지 | 최대 14장 | 상한 명시 없음 | API 최대 8장 |
| 마스크 | 하드 마스크(마스크 밖 보존) | 지원하지만 정확히 따르지 않을 수 있음 | FLUX.2 문서에 명시 없음 |
| 1K 이미지 가격 | $0.0336 | 장당 가격 명시 없음(출력 토큰 $30/1M) | 문서에서 금액을 확인하지 못함 |
| Seed | 명시 없음 | 명시 없음 | 명시 없음 |
| 무료 API | 없음 | 명시 없음 | 없음(로컬 공개 가중치는 별도) |

출처: Google [이미지](https://aistudio.google.com/docs/image-generation)·[가격](https://aistudio.google.com/docs/pricing), OpenAI [이미지](https://developers.openai.com/api/docs/guides/image-generation)·[가격](https://developers.openai.com/api/docs/pricing)·[종료 일정](https://developers.openai.com/api/docs/deprecations), BFL [개요](https://docs.bfl.ai/flux_2/flux2_overview)·[편집](https://docs.bfl.ai/flux_2/flux2_image_editing). 일부는 요약을 거쳐 확인했으므로 어댑터 구현 직전에 다시 확인한다.

이 표에서 나온 설계 결론은 세 가지다.

1. **재현을 약속하지 않는다.** seed를 확인하지 못했으므로 생성 조건 기록은 "다시 만들기"가 아니라 "이해하기"를 위한 것이다. 원본 이미지 파일을 반드시 보관한다.
2. **마스크 능력이 모델마다 다르다.** 영역 보존은 모델에만 맡기지 않고 우리 쪽 합성(5장)으로도 처리할 수 있어야 한다.
3. **모델은 빨리 종료된다.** OpenAI 이미지 모델 여럿이 2026년에 종료됐고 `gpt-image-2`도 2027-02-10 종료 예정이다. 모델 ID를 설정으로 두고, 커밋에는 당시 ID를 남긴다.

## 5. 핵심 흐름

### 생성 공통

1. 요청을 검증하고 충돌을 확인한다.
2. 지시문을 구성하고 예상 비용을 계산한다. 상한을 넘으면 거부한다.
3. 생성 기록을 `queued`로 **먼저 저장**하고 예산을 예약한 뒤 ID를 응답한다.
4. 백그라운드 작업이 모델을 호출하고 후보, 실제 비용, 소요 시간을 저장한다.
5. 클라이언트는 1초 간격으로 상태를 조회한다. 불편이 확인되면 SSE로 바꾼다.

상태: `queued → running → succeeded | failed | refused | interrupted`. 서버가 시작할 때 `running`으로 남은 기록은 `interrupted`로 바꾸고 재시도하지 않는다. 클라이언트가 보낸 멱등 키로 중복 클릭을 걸러 낸다.

### Creative Merge

[WORKFLOW_DESIGN](WORKFLOW_DESIGN.md)의 출발안을 구현할 때의 기술 구조다. 단계 구성은 소유자의 결정에 따라 바뀐다.

```
요소 선택 ─▶ 모순 검사(코드) ─▶ Analyze ─▶ Plan ─▶ Generate ─▶ Evaluate ─▶ 사람 검토
                                              ▲                    │            │
                                              └──── Revise ◀───────┴────────────┘
                                                                          승인 ─▶ Commit
```

- 각 단계는 입력과 출력이 Pydantic 스키마로 정해진 함수다. 스키마에 맞지 않는 AI 응답은 한 번 다시 요청하고, 또 틀리면 실패로 기록해 사람에게 넘긴다.
- 단계를 설정으로 끌 수 있다. 끄면 정해진 단순 동작으로 대신한다. 이것으로 1~3차 실험을 만든다.
- 중단 조건은 AI가 아니라 코드가 판정한다.
- Analyze 결과는 이미지와 프롬프트 버전이 같으면 재사용해 비용을 줄인다.

### 요소 보존의 두 종류

| 종류 | 예 | 방법 | 약속할 수 있는 것 |
|---|---|---|---|
| 영역 보존 (F20) | 칠한 얼굴 영역 | 모델 마스크 + 원본 픽셀 재합성 | 지정한 영역의 픽셀 보존. 경계와 그림자는 어색할 수 있다 |
| 속성 보존 | 실루엣, 소재, 분위기 | 지시문 + 결과 검증 | 위반 가능성 경고뿐. 보존은 보장하지 않는다 |

## 6. API 개요

모든 경로는 `/api` 아래에 있다. 상세 스키마는 FastAPI가 만드는 OpenAPI를 기준으로 하고 문서로 중복 관리하지 않는다.

| 메서드 | 경로 | 용도 |
|---|---|---|
| GET, POST | `/projects` | 목록, 생성 |
| GET, PATCH | `/projects/{id}` | 조회, 이름·예산·보관 변경 |
| POST | `/projects/{id}/assets` | 이미지 업로드 |
| GET | `/assets/{id}/content?size=thumb` | 이미지 제공 |
| GET | `/projects/{id}/graph` | 커밋, 부모, 출처, 방향 |
| GET | `/commits/{id}` | 상세 |
| POST | `/branches/{id}/commits` | 후보 또는 업로드 이미지로 커밋 |
| POST | `/branches/{id}/restore` | 과거 커밋 복원 |
| POST | `/projects/{id}/branches` | 방향 생성 |
| PATCH | `/branches/{id}` | 이름, 목적, 보관 |
| POST | `/generations/estimate` | 지시문과 예상 비용 미리보기 |
| POST | `/generations` | 생성·편집 시작 |
| POST | `/merges` | Merge 시작(요소 선택, 추가 방향) |
| GET | `/merges/{id}` | 계획, 모든 반복, 평가, 현재 상태 |
| POST | `/merges/{id}/plan` | 계획 만들기 또는 고친 계획 승인 |
| POST | `/merges/{id}/iterations` | 생성 또는 피드백을 반영한 재생성 |
| POST | `/merges/{id}/approve` | 승인하고 병합 커밋 생성 |
| POST | `/merges/{id}/abandon` | 그만두기. 기록은 남는다 |
| POST | `/evaluations` | 사람의 채점 저장 |
| POST | `/diff/semantic` | AI 기반 차이 분석 |
| GET | `/generations/{id}` | 상태와 후보 |
| POST | `/candidates/{id}/decisions` | 버림과 이유 기록 |
| GET | `/diff?from=&to=` | 프롬프트와 생성 조건 차이 |
| POST | `/annotations` | 메모, 피드백 |

커밋을 추가하는 요청은 `expectedHeadId`를 포함한다. 방향의 현재 앞과 다르면 409를 반환해 두 탭에서 작업할 때 덮어쓰지 않게 한다.

## 7. 보안과 개인정보

- 키는 서버 환경 변수로만 읽는다. `.env`는 커밋하지 않고 `.env.example`만 둔다. 로그에서 키와 인증 헤더를 가린다.
- 로컬 서버라도 다른 웹사이트가 요청할 수 있으므로 Origin과 Host를 검사하고, 허용 목록 외 CORS를 막는다.
- 업로드는 확장자가 아니라 실제 디코딩으로 확인하고 용량과 픽셀 수를 제한한다. 파일 경로는 해시로만 만든다.
- 프롬프트와 이미지는 사용자가 생성을 누를 때만 외부로 나간다. 화면에 제공자 이름을 표시한다.
- 사용자 텍스트와 이미지 속 글자는 분석 모델에 데이터로 전달한다. 모델 출력은 스키마로 검증하고 실행 권한을 주지 않는다.

## 8. 테스트 전략

| 층 | 도구 | 대상 |
|---|---|---|
| 도메인 | Pytest | 불변 조건, 모순 검사, 중단 조건 |
| 설정 | Pytest | 잘못된 Rubric·프롬프트·Workflow 파일의 오류 안내 |
| API·저장 | Pytest + 임시 SQLite | 상태 전이, 예산, 중단 복구, 409 |
| 어댑터 | Pytest + 기록된 응답 | 요청 변환, 오류 분류 |
| UI | Vitest | 그래프 배치, 입력 상태 |
| 전체 흐름 | Playwright + Mock | S1~S6 |
| 실제 API | 수동 실행 | 기본 비활성. 환경 변수와 예산 상한이 모두 있어야 실행 |

생성 품질은 자동 테스트의 통과 조건으로 쓰지 않는다. 품질은 PoC와 실험에서 측정한다.
