# Creative Git

**Version Control for Visual Creation**

개발자가 코드의 여러 버전을 관리하고 병합하듯, 이미지 창작물의 여러 버전을 관리하고 서로 다른 시안의 특징을 AI로 결합하는 웹 프로토타입.

"Git의 개념을 창작에 적용하면 어떨까?"라는 호기심에서 출발한 개인 프로젝트다. 정답이 없는 시각적 병합을 AI와 사람이 함께 어떻게 개선할 수 있는지 실험한다.

**풀고 싶은 불편:** 대화형 AI로 이미지를 만들거나 합치다가 고쳐 달라고 하면, 처음 넣은 원본이 아니라 방금 만든 이미지를 고치는 것처럼 보일 때가 많았다. 그래서 원본을 다시 첨부하거나 새 대화를 열어 처음부터 요청하곤 했다. 여기서는 몇 번을 고쳐도 **늘 원본 A와 B에서** 그동안의 피드백을 모두 반영해 다시 만든다. 두 방식의 결과가 얼마나 다른지가 이 프로젝트의 궁금한 점이다([실험 E7](docs/EXPERIMENTS.md)).

**바로 쓰기:** https://creative-git.vercel.app (로그인 없음) · **사용법:** [사용자 가이드](docs/USER_GUIDE.md)

이 문서는 프로젝트의 배경, 실행, 배포, 구조를 설명한다.

첫 화면에서 프로젝트를 고른다. 모든 프로젝트를 누구나 볼 수 있고, 고치는 것은 만든 사람만 할 수 있다. 다른 사람의 프로젝트를 바꾸면 원본은 그대로 두고 자기 작업으로 따로 저장된다.

## 현재 상태

| 기능 | 상태 |
|---|---|
| 업로드, Commit, Branch, Checkout, Merge, 승인, 기록 내보내기 | 동작함 |
| **AI 모드** (Cloudflare Workers AI, FLUX.2 klein 9B를 하루 3장까지 먼저 쓰고 그다음 4B) | 동작함. 키를 넣으면 켜진다. 2026-12-28에 배포본 API와 로컬 화면에서 데모 쌍으로 Generate와 Revise를 한 번씩, 모두 4회 확인했다 |
| 서버 저장(Supabase), 프로젝트 관리 | 동작함 |
| **AI 채점과 자동으로 다시 만들기** | 동작함. 결과를 기준마다 0~2점으로 채점하고, 미달이면 이유를 붙여 90점이 될 때까지 최대 2번 다시 만든 뒤 사람에게 보여 준다. 사람과의 일치율은 아직 재지 않았다 |

4회는 연결을 확인한 것이지 성능을 측정한 것이 아니다. 사람과의 일치율처럼 측정한 AI 성능은 아직 없다.

## 로컬 실행

Node.js 22 이상이 필요하다.

```powershell
npm install
npm run dev      # http://127.0.0.1:5173
```

키가 있으면 항상 AI로 만든다. 키 없이 실행하면 자동으로 데모 모드(Mock)가 되고 외부 호출이 없다.

### 사용해 보기

1. **Loop Sculpture**를 연다. `form-study`가 현재 버전이다. 보라색 커밋을 **우클릭 → 이 이미지와 합치기**.
2. 요청문을 적고 **만들기**. 후보를 A, B와 비교한다.
3. 마음에 안 드는 점을 적고 **다시 만들기**를 누르면 쌓인 피드백을 반영해 A와 B에서 다시 만든다. 적지 않으면 같은 조건으로 다시 만든다.
4. 마음에 드는 시도를 골라 **결정하기**. 부모가 둘인 커밋이 생긴다.

Mock 모드는 이 데모 쌍에서만 이미지를 만든다. 다른 쌍은 **다른 이미지 가져오기**로 다른 도구의 결과를 넣어 이어갈 수 있다.

로컬 데이터는 `.local/` 폴더에 저장된다. 지우면 예시만 남은 처음 상태가 된다.

## 저장소 연결하기

배포본에는 Supabase가 필요하다. 넣을 값과 순서는 [STORAGE_DESIGN 6장](docs/STORAGE_DESIGN.md)에 있다.

## 무료로 AI 켜기

1. [Cloudflare](https://dash.cloudflare.com)에 **Free 플랜**으로 가입한다. Workers Paid로 올리지 않는다.
2. 대시보드에서 Account ID를 복사하고, API Tokens의 **Workers AI** 템플릿으로 토큰을 만든다.
3. 로컬은 프로젝트 폴더에 `.env` 파일을 만들어 아래처럼 채우고 `npm run dev`를 다시 실행한다. 이 파일은 커밋하지 않는다.

   ```
   CLOUDFLARE_ACCOUNT_ID=
   CLOUDFLARE_API_TOKEN=
   ```

4. 배포본은 `.env`를 읽지 않는다. 같은 값을 아래 Vercel 설정에 따로 넣는다.

나머지 변수는 선택이며, 없으면 기본값을 쓴다.

| 환경 변수 | 뜻 | 기본값 |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | 둘 다 있어야 AI 모드가 켜진다 | 없음 |
| `AI_DAILY_LIMIT` | 사이트 전체의 하루 AI 호출 수. `0`이면 끈다 | 60 |
| `AI_DAILY_LIMIT_PER_VISITOR` | 방문자(IP)별 하루 AI 호출 수. AI의 채점은 같은 수만큼 따로 센다 | 20 |
| `CREATIVE_GIT_LIVE_WORKFLOW` | AI 모드가 쓸 `workflows/` 파일 | `baseline-v4` |

키는 서버만 읽는다. 이름을 `VITE_`로 시작하게 바꾸면 브라우저에 노출되므로 바꾸지 않는다.

### 비용이 나오지 않게 하는 장치

1. **확실한 상한:** Cloudflare Free 플랜은 하루 10,000 Neurons를 넘으면 과금하지 않고 [오류를 돌려준다](https://developers.cloudflare.com/workers-ai/platform/pricing/). 가격표로 계산하면 1024×1024 이미지 약 87장이다(실측 아님). 유료 플랜에서는 이 보호가 없다.
2. **앱의 하루 제한:** 한 사람이 무료 한도를 다 쓰는 것을 늦춘다. 서버 메모리에서 세므로 서버가 재시작되면 초기화되고, 여러 대가 뜨면 따로 센다. 정확한 상한이 아니다.
3. **Vercel 방화벽(권장):** Hobby에서도 [속도 제한 규칙 1개](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)를 만들 수 있다. Firewall에서 경로 `/api/merge`, IP별 10분에 10회로 설정한다.

## GitHub와 Vercel로 배포

1. 배포할 코드를 `main`에 합치고 push한다. Vercel은 `main`을 운영 사이트로 배포한다.
2. Vercel에서 **Add New → Project**로 이 저장소를 가져온다.
3. **Root Directory `./`** 를 그대로 둔다. Preset, Build Command, Output Directory도 바꿀 필요 없다. 저장소의 `vercel.json`이 Vite, `npm run build`, `dist`로 지정한다.
4. Environment Variables: Mock만 공개하려면 비워 둔다. 화면에 있는 `EXAMPLE_NAME`은 예시이므로 넣지 않는다. AI를 켜려면 위의 두 Cloudflare 값을 넣는다. 나중에 추가하면 **다시 배포해야** 적용된다.
5. **Deploy** 후 사이트를 열어 데모 병합을 해 보고, `/api/status`에서 `live`가 `null`(Mock만) 또는 모델 이름인지 확인한다.

이후 `main`에 push할 때마다 자동으로 배포되고, 다른 브랜치는 미리보기 주소가 생긴다.

## Workflow를 바꾸는 곳

| 바꿀 것 | 위치 |
|---|---|
| 어떤 단계를 어떤 구현으로 실행할지 | `workflows/*.json` |
| 모델에 보내는 지시문 | `prompts/<버전>/initial.md`, `revise.md` |
| 평가 기준 | `rubrics/*.json` |
| 단계의 입출력과 실행 순서 | `server/engine.ts` |
| 다른 모델 연결 | `server/adapters/`에 추가하고 `server/handlers.ts`에 등록 |

기존 파일을 고치기보다 새 버전 파일을 만드는 것을 권한다. 자세한 내용은 [ARCHITECTURE](docs/ARCHITECTURE.md)에 있다.

## 테스트

```powershell
npm test                          # 저장소, Merge, 서버
npm run build; npm run e2e        # 실제 브라우저. Microsoft Edge 필요
```

테스트는 실제 AI를 호출하지 않는다.

## 한계

- 로그인이 없어 브라우저로 만든 사람을 구분한다. 사이트 데이터를 지우거나 기기를 바꾸면 자기 프로젝트를 고칠 수 없다.
- 올린 이미지와 요청문은 공개되고 자동 검수가 없다. 내보내기 파일에는 이미지가 들어 있지 않고, 백업과 복원 기능은 없다.
- 생성 중에 탭을 닫으면 그 시도는 실패로 남는다. 저장소 화면으로 돌아가는 것은 괜찮다.
- 모델에는 이미지를 긴 변 496px로 줄여 보낸다. 이 모델이 512px보다 작은 입력만 받기 때문이다.
- AI 모드의 공개 운영에 필요한 콘텐츠 검수 기능은 앱에 없다.
- 한 번에 두 커밋만 병합한다. 커밋과 브랜치의 이름 변경과 삭제는 없다. 안 쓰는 브랜치는 보관(Archive)해 숨길 수 있다.
- Windows의 Microsoft Edge에서만 확인했다.
- 이전 Python 버전의 데이터(`%LOCALAPPDATA%\CreativeGit`)는 옮겨 오지 않는다. 파일은 그대로 남아 있다.

## 문서

- 만들어 온 과정: [JOURNEY](docs/JOURNEY.md)
- 사용법: [USER_GUIDE](docs/USER_GUIDE.md)
- 구조와 데이터: [ARCHITECTURE](docs/ARCHITECTURE.md), [DATA_MODEL](docs/DATA_MODEL.md), [STORAGE_DESIGN](docs/STORAGE_DESIGN.md)
- 실험: [EXPERIMENTS](docs/EXPERIMENTS.md), [POC_PLAN](docs/POC_PLAN.md)
- 소유자가 설계하는 문서: [PROBLEM_DEFINITION](docs/PROBLEM_DEFINITION.md), [WORKFLOW_DESIGN](docs/WORKFLOW_DESIGN.md), [EVALUATION_DESIGN](docs/EVALUATION_DESIGN.md), [FEEDBACK_LOOP](docs/FEEDBACK_LOOP.md), [DECISION_LOG](docs/DECISION_LOG.md)
- 제품: [PRODUCT](docs/PRODUCT.md), [REQUIREMENTS](docs/REQUIREMENTS.md), [UX_SPEC](docs/UX_SPEC.md), [ROADMAP](docs/ROADMAP.md)
- 원본 명세와 화면 레퍼런스: `creative_git_claude_prompt.md`, `creative_git_prototype.html`

문서의 상태 표기: **[확정]** 소유자가 정함 · **[제안]** 에이전트의 제안 · **[가설]** 실험으로 확인할 것 · **[소유자 결정]** 소유자가 정할 것 · **[미정]** 나중에 정할 것
