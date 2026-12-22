# Creative Git

**Version Control for Visual Creation**

개발자가 코드의 여러 버전을 관리하고 병합하듯, 이미지 창작물의 여러 버전을 관리하고 서로 다른 시안의 특징을 AI로 결합하는 로컬 프로토타입.

"Git의 개념을 창작에 적용하면 어떨까?"라는 호기심에서 출발한 개인 프로젝트다. 정답이 없는 시각적 병합을 AI와 사람이 함께 어떻게 개선할 수 있는지 실험한다.

## 현재 상태: Milestone 1 (Mock)

| 실제로 동작함 | 아직 가짜이거나 없음 |
|---|---|
| 이미지 업로드, Commit, Branch, Checkout, 그래프 | **이미지 생성**: 미리 만들어 둔 데모 이미지 3장을 순서대로 보여 준다 |
| Merge 세션, 시도 기록, 피드백, 승인, 병합 커밋 | **평가**: 손으로 써 둔 예시 문장이다 |
| 새로고침이나 재시작 후에도 유지, 기록 내보내기 | **AI 모델 연동**: 없음. 외부 호출과 비용이 발생하지 않는다 |

Mock은 요청문과 피드백을 읽지 않는다. 두 번째 이미지가 첫 번째보다 좋아 보여도 **피드백이 반영된 결과가 아니다.** 측정된 AI 성능도 아직 없다.

## 실행

Python 3.12 이상과 Node.js 22 이상이 필요하다. Windows PowerShell 기준이며 저장소 폴더에서 실행한다.

```powershell
# 처음 한 번
py -m venv "$env:LOCALAPPDATA\CreativeGit\venv"
& "$env:LOCALAPPDATA\CreativeGit\venv\Scripts\python.exe" -m pip install -e "backend[dev]"
npm --prefix frontend install
npm --prefix frontend run build

# 실행 → http://127.0.0.1:8000
& "$env:LOCALAPPDATA\CreativeGit\venv\Scripts\python.exe" -m creative_git
```

화면 코드를 고칠 때는 서버를 켜 둔 채 다른 터미널에서 `npm --prefix frontend run dev`를 실행하고 http://127.0.0.1:5173 을 연다.

### 설정

`.env.example`을 `.env`로 복사해 바꾼다. 없어도 실행된다.

| 변수 | 뜻 | 기본값 |
|---|---|---|
| `CREATIVE_GIT_DATA_DIR` | DB와 이미지 위치 | `%LOCALAPPDATA%\CreativeGit\data` |
| `CREATIVE_GIT_WORKFLOW` | 사용할 `workflows/` 파일 | `mock-v0` |

데이터를 OneDrive 같은 동기화 폴더에 두지 않는다. DB가 잠기거나 손상될 수 있다.

## 사용해 보기

1. 데모 프로젝트에서 `form-study`가 HEAD다. 보라색 커밋을 **우클릭 → Merge into HEAD**.
2. 요청문을 적고 **Generate**. 후보를 A, B와 비교한다.
3. 피드백을 적고 **Revise**(고른 후보에서 수정)하거나 **Regenerate**(같은 조건으로 다시)한다.
4. 마음에 드는 시도를 골라 **Approve**. 부모가 둘인 커밋이 새 브랜치에 생긴다.
5. 새 커밋의 **View merge history**에서 과정을 돌아본다.

다른 이미지 쌍에는 Mock 결과가 없다. **Import candidate image**로 다른 도구에서 만든 이미지를 넣으면 나머지 흐름을 그대로 쓸 수 있다.

## Workflow를 바꾸는 곳

| 바꿀 것 | 위치 |
|---|---|
| 어떤 단계를 어떤 구현으로 실행할지 | `workflows/*.json` |
| 모델에 보내는 지시문 | `prompts/<버전>/initial.md`, `revise.md` |
| 평가 기준 | `rubrics/*.json` |
| 단계의 입출력과 실행 순서 | `backend/creative_git/merge/engine.py` |
| 실제 모델 연결 | `backend/creative_git/merge/adapters/`에 추가하고 `app.py`의 `build_engine`에 등록 |

파일은 시도할 때마다 새로 읽고, 그때 쓴 내용 전체를 시도 기록에 저장한다. 기존 파일을 고치기보다 새 버전 파일을 만드는 것을 권한다. 자세한 내용은 [ARCHITECTURE](docs/ARCHITECTURE.md)에 있다.

## 테스트

```powershell
& "$env:LOCALAPPDATA\CreativeGit\venv\Scripts\python.exe" -m pytest backend
npm --prefix frontend test
npm --prefix frontend run build; npm --prefix frontend run e2e   # Microsoft Edge 필요
```

브라우저 테스트는 임시 데이터를 쓰므로 실제 프로젝트를 건드리지 않는다.

## 한계

- 로그인이 없는 1인용 로컬 앱이다. 서버는 이 컴퓨터에서만 접속할 수 있다.
- 한 번에 두 커밋만 병합한다. 브랜치와 프로젝트의 이름 변경과 삭제는 없다.
- `Reset demo`는 이전 데모를 숨기고 새로 만든다. 기록을 지우지 않으므로 디스크 공간은 돌아오지 않는다.
- 생성 취소는 결과를 쓰지 않겠다는 뜻이다. 실제 모델을 붙이면 이미 시작된 호출의 비용은 나올 수 있다.
- Windows와 Microsoft Edge에서만 확인했다.

**비용 주의(Milestone 2부터):** 실제 모델은 호출마다 요금이 나온다. 연결하기 전에 제공자 쪽 지출 한도를 먼저 설정한다.

## 문서

- 구조와 데이터: [ARCHITECTURE](docs/ARCHITECTURE.md), [DATA_MODEL](docs/DATA_MODEL.md)
- 실험: [EXPERIMENTS](docs/EXPERIMENTS.md), [POC_PLAN](docs/POC_PLAN.md)
- 소유자가 설계하는 문서: [PROBLEM_DEFINITION](docs/PROBLEM_DEFINITION.md), [WORKFLOW_DESIGN](docs/WORKFLOW_DESIGN.md), [EVALUATION_DESIGN](docs/EVALUATION_DESIGN.md), [FEEDBACK_LOOP](docs/FEEDBACK_LOOP.md), [DECISION_LOG](docs/DECISION_LOG.md)
- 제품: [PRODUCT](docs/PRODUCT.md), [REQUIREMENTS](docs/REQUIREMENTS.md), [UX_SPEC](docs/UX_SPEC.md), [ROADMAP](docs/ROADMAP.md)
- 원본 명세와 화면 레퍼런스: `creative_git_claude_prompt.md`, `creative_git_prototype.html`

문서의 상태 표기: **[확정]** 소유자가 정함 · **[제안]** 에이전트의 제안 · **[가설]** 실험으로 확인할 것 · **[소유자 결정]** 소유자가 정할 것 · **[미정]** 나중에 정할 것
