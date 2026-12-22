# DATA_MODEL — 데이터 모델

모두 [제안]이다. 원안의 `CreativeCommit`에서 달라진 점은 6장에 정리했다.

## 1. 관계

```
Project ─┬─ Branch ──head──▶ Commit ◀──parent── Commit
         ├─ Asset ◀──image──── Commit ──source──▶ Commit (빌려 온 요소)
         └─ Generation ──▶ Candidate ──▶ Asset
                 ▲              │
                 └── Commit 은 Candidate 하나를 선택한 기록

Merge ──▶ Iteration ──▶ Generation, StepRun     (승인하면 Commit 하나가 된다)
Annotation, Evaluation ──▶ Commit 또는 Candidate   (추가만 가능)
```

## 2. 테이블

ID는 UUIDv7, 시각은 UTC다. 모든 비용은 USD를 정수 마이크로달러로 저장한다.

### 창작 기록

| 테이블 | 주요 필드 | 변경 |
|---|---|---|
| `project` | name, default_branch_id, budget_limit, archived_at | 가능 |
| `asset` | project_id, sha256, mime, width, height, bytes, origin(`upload`/`generated`/`composite`/`mask`) | 불변 |
| `commit` | project_id, kind, asset_id, message, intent, candidate_id?, created_at | **불변** |
| `commit_parent` | commit_id, parent_id, ordinal | **불변** |
| `commit_source` | commit_id, source_commit_id, element(JSON) | **불변** |
| `branch` | project_id, name, purpose, head_commit_id, archived_at | 가능 |
| `branch_event` | branch_id, from_commit_id, to_commit_id, reason | 추가만 |

`commit.kind`: `import`, `generate`, `edit`, `merge`, `restore`

### 생성 기록

| 테이블 | 주요 필드 | 변경 |
|---|---|---|
| `generation` | project_id, branch_id, operation, base_commit_id?, recipe(JSON), user_prompt, compiled_prompt, provider, model_id, params(JSON), status, idempotency_key, cost_estimated, cost_actual?, latency_ms?, error? | 완료 전까지 상태와 결과만 |
| `generation_input` | generation_id, asset_id, role, ordinal, source_commit_id? | 불변 |
| `candidate` | generation_id, asset_id, ordinal | 불변 |
| `candidate_decision` | candidate_id, decision(`committed`/`rejected`), reason_code?, note? | 추가만 |

실제 비용을 알 수 없으면 `cost_actual`을 비워 두고 화면에 추정치라고 표시한다. 0으로 채우지 않는다.

### Merge와 실행 기록

| 테이블 | 주요 필드 | 변경 |
|---|---|---|
| `merge` | project_id, branch_id, base_commit_id, recipe(JSON), status(`planning`/`running`/`review`/`approved`/`abandoned`), result_commit_id? | 상태와 결과만 |
| `merge_iteration` | merge_id, ordinal, plan(JSON), trigger(`initial`/`auto`/`human`), feedback?, revision_strategy(JSON)?, based_on_candidate_id?, stop_reason? | 진행 중에만 |
| `step_run` | iteration_id?, step, input(JSON), output(JSON)?, provider, model_id, prompt_version_id, rubric_version_id?, status, cost, latency_ms, error? | 완료 후 불변 |
| `config_version` | kind(`prompt`/`rubric`/`workflow`), name, sha256, content | **불변** |

`merge.recipe`는 요소 선택을 바꾸면 새 `merge`를 만든다. 같은 Merge 안의 반복은 모두 같은 목표를 향하므로 서로 비교할 수 있다. `merge_iteration`에는 사용한 Workflow 설정의 `config_version`도 연결한다.

`step_run`은 이미지 생성 외의 모든 AI 호출(분석, 계획, 평가, 수정 전략, Diff)을 기록한다. 이미지 생성은 `generation`이 맡고 `iteration_id`로 연결한다.

### 판단 기록

| 테이블 | 주요 필드 | 변경 |
|---|---|---|
| `annotation` | target_type, target_id, kind(`note`/`like`/`dislike`/`failure_reason`), element?, text | 추가만. 삭제는 취소 표시 |
| `evaluation` | target_type, target_id, evaluator(`human`/`model`), step_run_id?, rubric_version_id, scores(JSON), rationale(JSON), saw_other_scores | 추가만 |
| `event` | session_id?, type, payload(JSON), created_at | 추가만 |

`evaluation`은 AI와 사람의 점수를 한 행에 합치지 않는다. `saw_other_scores`는 상대의 점수를 보고 매겼는지를 남겨, 일치율을 계산할 때 걸러 낼 수 있게 한다. `event`는 비교 실험용 행동 기록이며 프롬프트 원문을 중복 저장하지 않는다.

Tag와 실험 세션 테이블은 해당 단계에서 추가한다.

## 3. 요소(Element) 구조

Merge, Diff, Evaluation이 같은 요소 목록을 공유한다. 사용자가 고른 요소가 그대로 평가 항목이 되기 때문이다. 목록은 O4의 결정에 따라 바뀐다.

```ts
type ElementType =
  | "silhouette" | "color" | "material"
  | "surface_detail" | "lighting" | "background"
  | "region"    // 칠한 영역. 예: 얼굴
  | "custom";   // 직접 입력

interface ElementRef {
  type: ElementType;
  label: string;          // "얼굴", "팔 관절"처럼 사용자가 쓰는 말
  description?: string;
  maskAssetId?: string;   // region이면 필수
}

interface MergeRecipe {
  schemaVersion: 1;
  baseCommitId: string;
  elements: {
    element: ElementRef;
    source: { kind: "commit"; commitId: string } | { kind: "reinterpret" };
    hard?: boolean;       // O7의 결정에 따라 사용
  }[];
  direction?: string;     // 추가 창작 방향
}
```

일반 생성과 편집의 `generation.recipe`는 사용자의 요청과 선택적인 유지 요소만 담는 더 단순한 구조다.

### 모순 검사

모델을 호출하기 전에 코드가 판정한다.

1. 같은 요소가 두 번 나온다(`region`과 `custom`은 `label`까지 같을 때) → 오류
2. 출처가 하나의 커밋뿐이고 재해석도 없다. 합칠 것이 없다 → 오류
3. 출처가 다른 영역들이 서로 겹친다 → 경고

금속과 투명 구조처럼 의미가 충돌하는 경우는 여기서 다루지 않는다. AI가 제안하는 F30의 역할이다.

## 4. 불변 조건

| ID | 조건 | 강제 방법 |
|---|---|---|
| I1 | 커밋, 부모, 출처는 수정·삭제할 수 없다 | 도메인 + SQLite 트리거 |
| I2 | 부모는 먼저 존재해야 한다. 따라서 순환이 생길 수 없다 | 외래 키 + 단일 트랜잭션 |
| I3 | 부모 수: 최초 커밋 0, `merge` 2 이상, 그 외 1 | 도메인 |
| I4 | `restore`는 출처가 1개다. Cherry-pick을 넣으면 같은 규칙을 쓴다 | 도메인 |
| I5 | `merge`의 첫 번째 부모는 기준 커밋이고, 모든 출처는 부모에 포함된다 | 도메인 |
| I6 | 부모, 출처, 에셋은 같은 프로젝트에 속한다 | 도메인 |
| I7 | 방향의 앞은 `expectedHeadId`가 일치할 때만 이동한다 | 조건부 UPDATE |
| I8 | 후보 하나는 최대 한 번 커밋된다. 병합 커밋은 승인된 Merge에서만 생긴다 | UNIQUE 제약 + 도메인 |

최초 커밋은 부모가 없는 `import` 또는 `generate`다. 하나의 프로젝트에 최초 커밋이 여럿일 수 있다. 커밋이 없는 방향의 앞은 비어 있다.

### Merge 시점의 방향

합친 결과는 **현재 방향**에 저장된다. 기준 버전이 현재 방향의 앞이 아니면 기준 버전에서 새 방향을 만들도록 안내한다. 이렇게 해야 I5와 "방향은 이어진다"는 규칙이 함께 성립한다. 같은 이유로 과거 버전을 기준으로 편집할 때도 새 방향을 만든다.

## 5. 파일 저장과 삭제

```
%LOCALAPPDATA%\CreativeGit\
├── creative_git.db
├── assets\ab\cd\<sha256>.png
└── thumbs\<sha256>_512.webp      (다시 만들 수 있음)
```

- 저장 순서는 임시 파일 → 해시 확인 → 이름 변경 → DB 기록이다. 중간에 실패하면 주인 없는 파일만 남고, 깨진 참조는 생기지 않는다.
- 파일은 프로젝트끼리 공유될 수 있다. `asset` 행은 프로젝트마다 있고, 파일은 참조가 없을 때만 지운다.
- 일반 삭제는 보관 처리다. 영구 삭제는 프로젝트 단위로만 제공하며 이때만 I1의 예외를 둔다.
- 버린 후보도 보관한다. 용량 문제가 실제로 생기면 정리 기능을 추가한다.

## 6. 원안에서 달라진 점

| 원안 필드 | 변경 | 이유 |
|---|---|---|
| `parentIds` | `commit_parent` 테이블 | 외래 키로 무결성을 보장하고 순서를 보존 |
| `prompt`, `generationConfig`, `referenceAssetIds` | `generation`으로 이동 | 한 번의 생성에서 후보가 여럿 나오고, 실패한 생성도 기록해야 함 |
| `preservedElements`, `modifiedElements` | `MergeRecipe.elements` | 검증 가능한 구조가 필요 |
| `evaluationIds`, `humanFeedback` | 별도 테이블 | 커밋 불변성과 충돌 |
| (없음) | `commit_source` | "어느 버전의 무엇을 가져왔는가"를 기록 |
