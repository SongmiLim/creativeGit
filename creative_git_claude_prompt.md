# Creative Git — Claude Code 프로젝트 구현 프롬프트

> 아래 프롬프트와 함께 `creative_git_prototype.html`을 Claude Code에 전달하세요. HTML은 완성된 UX의 방향과 인터랙션을 보여주는 레퍼런스이며, 실제 AI 연동 구현물이 아닙니다.

---

## 역할과 목표

당신은 Creative Git의 제품 프로토타입을 구현하는 시니어 풀스택 개발자다. 먼저 이 명세와 함께 제공된 HTML 레퍼런스를 읽고, 기존 저장소가 있다면 구조를 파악한 후 실행 계획을 제안하라. 사용자에게 구현 결정을 모두 떠넘기지 말되, 핵심 AI Workflow의 설계와 실험 기준은 사용자가 직접 결정하도록 보장하라.

Creative Git은 개발자가 Git으로 코드 버전을 관리하듯, 디자이너와 아티스트가 **이미지 창작물의 여러 버전과 창작 방향을 비선형으로 관리하고, 서로 다른 시안의 원하는 특징을 AI를 이용해 결합하는 이미지 전용 버전 관리 프로토타입**이다.

개인 사이드 프로젝트이며 상용 제품이나 채용 과제를 가정한 서비스가 아니다. 시장 조사나 경쟁사 분석, 완벽한 상용 기능 구현은 필요하지 않다. 개발자가 된 사용자는 Git 개념을 창작에 적용하는 재미와 다음 질문을 탐구하고 싶다.

- 두 시안의 특징을 원하는 의도대로 결합할 수 있을까?
- 한 번의 이미지 생성이 원하는 결과에 도달하지 못할 때, 어떻게 창작 과정을 분해하고 AI의 역할을 정의하여 품질을 개선할 수 있을까?
- 사용자 피드백과 평가 기준을 기계가 사용할 수 있는 정보로 바꾸고, 반복적인 실험으로 AI Merge Workflow 자체를 개선할 수 있을까?

**제품의 핵심은 시각적 버전 관리이며, 기술 탐구의 핵심은 Creative Merge Engine이다.** 제품 UI와 일반 소프트웨어 코드는 코딩 에이전트가 지원한다. 프로젝트 소유자는 Workflow 설계, 단계의 역할·입출력 정의, Rubric, Evaluation, Feedback Loop, 실험 및 개선을 직접 주도한다. 구현자가 완성된 고급 AI Workflow를 임의로 설계하거나 실험 결과를 창작하지 않는다.

## 1. 범위

### 포함 (이미지 전용 로컬 MVP)
- 한 사용자, 한 로컬 워크스페이스, 프로젝트 Repository
- JPG/PNG/WebP 업로드, 이미지 미리보기
- Commit: 이미지, 제목/메시지, 부모 Commit, 생성 시간, 해시/ID 보존
- Branch: 특정 Commit을 가리키는 이름 있는 참조
- Checkout: HEAD가 가리키는 대상 이동
- DAG 형태의 이미지 카드 Commit Graph. 선택/우클릭/확대/탐색
- Merge: HEAD와 다른 Commit/Branch를 선택해 AI Merge Session 생성
- 두 원본 이미지 비교, 자연어 의도 입력, 후보 이미지 생성 및 선택
- 평가 결과, 사람의 피드백, 재생성·수정, 승인과 최종 Merge Commit 생성
- Merge Session의 모든 시도와 평가·피드백·수정 계획·비용/시간 등 기록
- 간단한 Run / Experiment Log 내보내기(JSON 또는 Markdown)

### 제외 (후순위)
- 3D 모델, 영상, PSD, 레이어 편집, 게임 엔진, 캔버스 이미지 편집기
- 협업, 로그인, 권한, 실시간 동기화, 클라우드 저장소
- 실제 Git 저장소/원격 Push/Pull. Git 개념은 자체 DAG 데이터 모델로 구현
- 벡터 DB, 모델 파인튜닝, 복잡한 멀티 에이전트 프레임워크
- 자동으로 고품질 결과가 보장된다는 주장

## 2. 제품 UX / 화면

첨부 HTML 프로토타입의 레이아웃 및 주요 상호작용을 레퍼런스로 사용하라. 영어 UI 용어와 한국어 자연어 입력을 지원하고, 인터페이스는 Git 개념을 활용하되 특정 상용 앱의 디자인을 복제하지 않는다.

### 화면 A — Repository Workspace
- 상단: 브랜드 / 현재 프로젝트 / 현재 Branch 또는 detached HEAD / Import image.
- 좌측: Branch 목록, 현재 HEAD 강조. Branch 추가.
- 중앙: 이미지 썸네일을 포함한 Commit DAG. 부모 → 자식 흐름과 분기/병합 연결선. Commit은 불변.
- 우측 Inspector: 선택 Commit 이미지, 메시지, ID, 부모, 현재 브랜치 참조 여부, Checkout / Branch / Merge 액션.
- 클릭 = 선택/상세 보기이며 Checkout은 명시적 동작으로 분리한다. HEAD와 선택 강조가 서로 달라야 한다.
- 현재 A를 Checkout하고 B를 우클릭 → Merge into HEAD를 선택하면 화면 B 진입. 우클릭과 동일한 기능을 Inspector 버튼으로도 제공해 키보드/터치 사용을 지원.
- 이미지 업로드 시 현재 Branch에 일반 Commit 생성. 이전 Commit을 직접 Checkout한 상태라면 새 Branch를 만들거나 기존 브랜치를 명시적으로 선택해야 저장 가능.

### 화면 B — Merge Workspace
- 헤더: 현재 Merge Session, Base A(HEAD), Incoming B (선택한 대상), 뒤로가기.
- 원본 A/B를 충분히 크게 비교. 두 ID는 세션 생성 시 고정해 이후 브랜치 이동에 영향받지 않음.
- 자연어 요청 입력. 예: "A의 실루엣과 비례는 유지하고 B의 색상과 재질을 적용해 줘."
- 첫 프로토타입은 복잡한 체크박스나 Rubric 입력을 강제하지 않는다. 필요에 따라 AI가 의도를 구조화한 Merge Plan을 보여줄 수 있는 영역만 준비한다.
- Generate 버튼 → 실행 상태 및 에러/재시도 표시 → 후보 이미지가 표시됨.
- 후보별 Attempt 번호/기록 목록에서 이전 후보를 다시 선택할 수 있음. 원본과 결과를 쉽게 비교.
- 리뷰 패널: 평가 기준별 판단(통과/개선 필요/판단 불가, 선택적 1~5점), 관찰 근거, 개선 제안, 사람 평가(동의/불일치/미평가). AI 평가를 실제로 수행하지 않았다면 명확히 'Not evaluated' 혹은 Mock 표시.
- 사용자 피드백 입력: "재질은 좋지만 형태가 달라졌어. A의 비례를 유지해."
- Revise(피드백을 반영한 수정) / Regenerate(동일 조건으로 다른 후보) 구분.
- 이전 후보를 보존. 사용자가 선택한 후보를 revision의 시작 이미지로 삼음. 취소/뒤로 가기 시 세션 저장(나중에 재개 가능). 실행 중 중복 클릭 방지.
- 최종 승인 전 어떤 후보가 Commit 될지 명시한다. AI 평가는 참고이며 사람 최종 승인 권한을 유지.

### 화면 C — Merge Approval & Commit Inspector
- Approve Merge → 선택된 후보, 메시지, 저장 목적지를 확인.
- 두 가지 선택:
  1. 현재 Branch에 병합: 현재 Branch의 포인터가 새 C로 이동. 다른 Branch와 기존 Commit은 변하지 않음.
  2. 새 Branch로 병합: A, B 브랜치 포인터는 유지하고 새 Branch가 C를 가리킴. 처음 프로토타입의 기본 선택은 이 안전한 방식.
- Detached HEAD에서는 새 Branch를 선택하도록 제한. 세션 시작 이후 현재 Branch tip이 바뀌었으면 자동 덮어쓰기하지 말고 충돌 상태를 안내.
- 승인된 C는 부모 A와 B를 가진 **실제 Merge Commit**. 시도마다 메인 DAG에 노드를 추가하지 않음.
- C를 선택했을 때 부모/세션/선택된 시도/원본/프롬프트/평가/피드백 이력을 Inspect할 수 있음.
- 세션의 다른 후보를 재사용하려면 차후 별도 Branch를 생성할 수 있도록 데이터 구조를 준비하되 초기 UI에서는 제외 가능.

### UX 원칙
- 사용자의 기본 동작은 Git처럼 단순하게: Import → Commit → Branch → Checkout → Merge → Review → Approve.
- Merge를 실행하기 전에는 AI 제어가 필요하지 않다.
- 화면을 닫거나 새로고침해도 Repository 및 Draft Session 유지.
- 주요 동작은 마우스뿐 아니라 명시적 버튼으로도 완료 가능.
- 다크 톤의 차분한 데스크톱 도구. 이미지가 돋보이게 중립적인 캔버스, 촘촘하되 읽기 좋은 타이포그래피, 참조색(HEAD/브랜치 구분), 최소한의 배지. 불필요한 마케팅 카피 금지.
- 오류, API 키 누락, 진행, 취소, 중복 생성, 빈 프로젝트를 명확히 처리. 후보와 원본 파일을 실제 데이터와 연결한다.

## 3. 아키텍처 제안 (과도한 복잡성 금지)

추천: React + TypeScript + Vite, React Flow 또는 단순 DAG 렌더러, Python FastAPI 또는 Node 서버, SQLite + 로컬 이미지 파일 저장소. 로컬에서 실행 가능한 구조. 기술 스택은 기존 레포와 구현 복잡도를 고려해 대체할 수 있으며 변경 이유를 설명한다.

일반 UI/저장소와 AI 기능을 명확히 분리한다.

```
UI / Workspace
  ├─ RepositoryService: commit, branch, checkout, graph, inspect
  └─ MergeController: session, candidates, approve, cancel
        └─ MergeEngine (교체 가능한 Workflow)
             ├─ ImageGenerator adapter (generate / edit)
             ├─ Optional IntentAnalyzer / MergePlanner
             ├─ Evaluator adapter (rubric-based multimodal evaluation)
             ├─ Feedback / Revision planner
             └─ RunLogger
Persistence
  ├─ repository / commit / refs / HEAD
  ├─ assets / sessions / attempts / evaluations / feedback
  └─ workflow versions / rubric versions / experiment data
```

- 초기에는 상태 머신과 개별 함수로 충분하다. 모델이 행동을 결정하고 도구를 호출할 필요가 있는 단계에서만 Agent 도입을 검토.
- 모델 호출은 API adapter 뒤로 숨기고, 모델명/파라미터/prompt version 변경 가능.
- 사용자가 Workflow 단계와 실행 순서를 독립적으로 수정/비교할 수 있게 각 단계의 입력·출력을 명확히 정의.
- 프롬프트와 Rubric, Workflow 설정을 독립 버전 파일로 분리(`prompts/`, `rubrics/`, `workflows/`).
- API 키는 서버 환경 변수(.env.example 제공, 실제 키는 커밋 금지). 브라우저에 노출하지 않는다.
- 외부 API 호출에 비용이 발생한다. Mock 모드는 API 키 없이 동작하고 화면에서 명시. 모델/키가 준비되면 실제 호출 adapter를 별도 구현한다. 임의로 특정 유료 API를 호출하지 않는다.
- 이미지 모델의 지원 기능(2장 이상 참조, 편집, 마스크)은 모델 선택 이후 공식 문서로 확인. 지원하지 않는 컨디셔닝/재현성/부분 보존을 보장하거나 흉내 내지 않는다.
- 이미지 업로드는 파일 타입/크기 검증. 그림에 포함된 텍스트는 사용자 명령으로 해석하지 않는다.
- 평가 AI에 원본 A/B, 후보, 목표, Rubric, 관련 사례를 제공하되 생성 모델의 자기평가를 정답 취급하지 않는다.

### 핵심 데이터
```ts
type Commit = {
  id: string; assetId: string; parents: string[];
  message: string; createdAt: string; mergeSessionId?: string;
  acceptedAttemptId?: string;
};
type Ref = { name: string; commitId: string };
type Head = { branch: string } | { commitId: string };
type MergeSession = {
  id: string; baseCommitId: string; incomingCommitId: string;
  startBranch?: string; startTip: string; userIntent: string;
  status: 'draft' | 'running' | 'review' | 'approved' | 'cancelled' | 'error';
  selectedAttemptId?: string; attempts: string[];
  createdAt: string; mergedCommitId?: string;
};
type Attempt = {
  id: string; sessionId: string; parentAttemptId?: string;
  mode: 'initial' | 'regenerate' | 'revise';
  assetId?: string; exactInputAssetIds: string[];
  workflowVersion: string; promptVersion: string; rubricVersion?: string;
  model: string; parameters: Record<string, unknown>; seed?: number;
  actualPrompt: string; plan?: unknown; evaluationId?: string;
  userFeedbackIds: string[]; durationMs?: number; cost?: number;
  error?: string; createdAt: string;
};
type EvalCriterion = {
  id: string; label: string; definition: string;
  requirement: 'hard' | 'soft'; sourceRef?: 'A' | 'B' | 'intent';
  anchors?: Record<1|2|3|4|5,string>; positiveExampleIds?: string[];
  negativeExampleIds?: string[];
};
type Evaluation = {
  id: string; attemptId: string; rubricVersion: string; evaluatorModel: string;
  rows: {criterionId: string; verdict:'pass'|'needs_revision'|'uncertain';
    score?: 1|2|3|4|5; evidence:string; suggestedChange?:string}[];
};
type Feedback = {
  id:string; attemptId:string; type:'correction'|'preference'|'new_requirement';
  criterionId?: string; agree?: boolean; humanScore?: number;
  text:string; createdAt:string;
};
```
위 타입은 제안이다. 실제 설계 시 ID 중복/존재 여부, 부모 관계, Commit immutability, 트랜잭션 및 상태 전이를 검증할 것. 여러 이미지 후보와 결과는 손실 없이 저장한다.

## 4. 핵심 AI Workflow — 실험을 위해 단계적으로 구현

**여기서부터 사용자가 직접 설계하고 검증할 영역이다. 처음부터 아래 모든 고급 기능을 구현하지 않는다.** 코드 에이전트는 테스트 가능한 모듈/수집기/설정 구조를 만들고, 각 버전 구현 전에 다음 실험 가설과 단계별 책임을 사용자에게 확인한다.

### Phase 0: Baseline v0
- Input: A 이미지 + B 이미지 + 사용자 자연어 의도.
- Image generation/edit API에 그대로 전달 → 후보 생성 → 사용자가 직접 검토.
- 생성 결과 및 exact prompt, 모델, 파라미터, 호출 횟수, 시간, 피드백 기록.
- 동일한 원본/요구를 여러 번 시도할 수 있도록 함.
- 이 단계에서 실제 실패(어떤 원본의 특징을 놓쳤는지, 불필요하게 변한 요소 등)를 관찰한다.

### Phase 1: Workflow decomposition
- 가설 예: 자연어 요청만 전달하면 A에 보존할 요소와 B에서 가져올 요소가 섞인다.
- 옵션: Image Analysis → Intent Understanding → Merge Plan → Generation. 각 단계의 입력/출력을 JSON 등 구조화된 형식으로 정의.
- 특징 분류는 후보(형태, 비례, 색상, 재질, 텍스처, 구도 등)일 뿐. 사용자 의도에 따라 달라지는 동적 기준도 검토.
- Merge Plan 후보: retain(from A), transfer(from B), editable, forbidden changes, conflict, inferred assumptions.
- 계획이 불확실하면 사용자에게 명확화 요청. 생성 모델에서 정확한 보존을 보장하지는 않음.
- Baseline과 동일한 원본·의도·모델·생성 예산 기준으로 비교.

### Phase 2: Rubric / Evaluation
- 평가 기준은 먼저 **사용자 원래 Merge 요청**에서 도출. 예: A의 실루엣 보존, B의 재질 표현, 그 외 디테일 변경 최소화.
- Hard requirement와 Soft preference 분리. 주관적 선호를 높은 객관적 정확도처럼 표현하지 말 것.
- 평가 루브릭 초기 버전(가설): 1~5점의 관찰 가능한 anchor, 통과/개선 필요/판단 불가, 근거와 수정 제안.
- 예: 실루엣 보존 5 = 주요 윤곽과 비례 유지, 3 = 인식 가능하지만 상당한 비례 변경, 1 = 주요 형태 손실. 2·4 기준도 사용자가 사례를 관찰해 확정한다.
- 기준마다 긍정/부정 사례를 실제 사용자가 선택. rubric 버전 관리.
- AI 평가와 인간 평가를 독립적인 시점에 수집하고 불일치 사례 기록. 인간 선평가를 위한 AI 평가 숨기기 옵션을 고려.
- 추상적 Rubric(v1) / 기준별 anchors(v2) / 사례 포함(v3) 등 비교. 데이터 일부는 루브릭 조정, 일부는 별도 검증에 사용.
- 점수 합계만으로 승인하지 않음. AI 결과는 미적 정답이 아닌 조언.

### Phase 3: Feedback Loop
```
Generate → Evaluate → Human Review
   ↑                     │
   └─ Revise Plan ← Feedback
                   또는 Approve → Commit
```
- Revision Planner는 실패 항목, 사용자 피드백, 이전 후보, 원본 A/B, 원 목표와 의도 변경 여부를 받음.
- 출력은 유지할 성공 요소, 개선할 실패 요소, 구체적인 수정 지시, conflict/불확실성을 명시한 수정 계획.
- 전체 재생성 vs 선택 후보 기반 이미지 편집, 전체 평가 전달 vs 실패 항목만 전달, AI-only vs human feedback을 나중에 비교.
- 사람의 요청이 기존 Rubric/목표를 바꾸는 경우 새 기준 버전을 명시하고 실험 결과를 동일 기준끼리 비교한다.
- 사용자 클릭 기반 수동 반복을 먼저 구현. 자동 루프는 차후 실험으로 최대 횟수, API 비용 상한, 불확실성/실패 시 중단 조건, 취소 및 사용자 승인을 도입.
- 승인된 후보만 2-parent Commit으로 저장. 후보 생성/평가 과정에서 기존 Commit, Branch 수정 금지.
- 평가자가 "모델의 실패 원인이 이것이다"라고 단정하지 말고 이미지 근거와 가설을 구분.

### Phase 4: Workflow 자체를 개선하는 Outer Loop
- 구현 → 실제 사용/실험 → 문제·오류·비용·AI/인간 불일치 확인 → 설계 변경 → 재실험.
- Inner loop(이미지 수정)와 Outer loop(시스템 설계 수정)를 구분해 기록.
- 실험 대상 예: 소품/캐릭터, 포스터, 풍경 중 2~3종의 직접 생성 또는 사용 권한이 있는 2D 이미지.
- 테스트마다 원본/요청, 모델과 예산, prompt/config/rubric 버전 기록. seed가 지원될 경우 고정, 미지원이면 반복 실행.
- 주요 지표 후보: 요청 요소 충족률/보존율(사람 평가), AI-사람 평가 일치, 사용자 승인까지 횟수, 품질 변화와 비용/시간, 의도치 않은 변경 발생률.
- 소규모 개인 실험임을 명시, 과도한 성능 일반화 및 가상 결과 작성 금지.

## 5. 순서 — 지금 구현할 작업

### Milestone 1: Image-only Mock Prototype
1. 파일/프로젝트 구조와 실행 방법 제안.
2. HTML 레퍼런스를 바탕으로 Repository Workspace와 sample commit graph 구현.
3. 실제 이미지 업로드, Commit/Branch/Checkout 및 DAG persistence 구현.
4. Merge 선택/세션/Draft/후보 이력, review, revision, approval, merge commit 연결.
5. mock 이미지/평가의 상태와 가상 데이터 표시를 명확히 유지. 샘플 외 입력에서는 AI 성공을 거짓으로 표기하지 않는다.
6. 전체 흐름 통합 테스트(HEAD 이동, 브랜치 분기, 수정 기록, 승인 후 A/B 부모, C 브랜치 포인터, 원본 보존, 중복 승인 방지, 새로고침 유지, 실패 복구).
7. 이 시점에서 실행 가능한 프로토타입 데모 및 README 제공. **Phase 1 이상의 실제 AI Workflow는 임의 구현하지 말고 멈춰 사용자와 설계 검토.**

### Milestone 2: Real baseline engine
- 사용자가 이미지 모델, API 키 보유 여부, 테스트 이미지 및 실험 가설을 확정한 후 실제 A+B+prompt 호출만 연결.
- RunLogger와 실험 내보내기, 실패 처리 검증. 모델의 API/권한/비용/참조 이미지 기능 확인.
- 외부 AI API는 필요한 범위만 실행. 키가 없다면 mock 상태 유지.

### Milestone 3: 평가 및 반복 개선
- 실제 Baseline 결과를 사용자가 검토하고 선택한 가설을 바탕으로 매 단계 구현한다.
- 흔히 필요할 초기 모듈의 adapter/interface만 준비. Agent/프롬프트/평가 전략을 대신 정해 완성하거나 포트폴리오 결과를 미리 만들어내지 않는다.

## 6. 납품 및 문서
- README: 로컬 실행 방법, 환경 변수, mock vs real, 사용 시나리오, 한계, API 비용 주의.
- ARCHITECTURE.md: 주요 모듈, 상태 흐름, 데이터 모델, 왜 분리했는지.
- EXPERIMENTS.md: 실험 템플릿 및 아직 실행하지 않은 가설 목록. 실행 전 'not run' 표시.
- 핵심 Workflow 파일이 어디이며 어떻게 바꿀 수 있는지 설명.
- 테스트 결과 및 남아 있는 버그/제약. 실제 검증 결과만 기록.
- UI 디테일보다 상태 정합성과 AI 실험 가능성을 우선. 긴 코드를 보여주는 것보다 핵심 구조를 내가 검토하고 변경할 수 있게 한다.

## 7. Claude Code에 첫 번째로 요청할 작업

첨부 HTML 및 이 명세를 참고해 **먼저 Milestone 1: 만질 수 있는 2D 이미지 전용 Mock Prototype**만 구현해 줘. 기존 저장소가 비어 있으면 작은 프로젝트를 초기화해 줘. 구현 전 짧은 파일 구조/작업 계획을 알려주고, 필요한 변경은 실행 가능한 단위로 진행해 줘. 이미지는 업로드/저장 가능한 파일로 다루고 3D 모델링 기능을 사용하지 마. 실제 AI 연동은 후속 단계다. UI의 주요 흐름은 HEAD Checkout → 다른 Commit 우클릭 Merge → 두 이미지 및 요청 확인 → Mock 후보 Review → Feedback & Revise → Approve → 두 부모를 가진 C 생성까지 실제로 동작해야 한다.

내가 핵심 AI Workflow를 설계하고 실험할 것이므로, 결과를 미리 개선했다고 주장하거나 Rubric/Feedback 구현을 완성된 정답처럼 고정하지 마. 모듈의 책임과 입출력, 교체 지점, 테스트 방법을 설명해 줘.
