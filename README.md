# Creative Git

**Version Control for Visual Creation**

개발자가 코드의 여러 버전을 관리하고 병합하듯, 시각적 창작물의 여러 버전을 관리하고 서로 다른 시안의 요소를 AI로 병합하는 도구.

"개발에서 쓰는 Git의 개념을 시각적 창작에 적용하면 어떨까?"라는 호기심에서 출발한 개인 프로젝트다. 코드 병합과 달리 **정답이 없는 시각적 병합**을 AI와 사람이 함께 어떻게 해결할 수 있는지 탐구한다.

- **제품의 핵심**: 시각적 창작물을 위한 Git
- **기술적 차별점**: AI 기반 Semantic Merge
- **실험 주제**: 사람과 AI의 반복적인 평가와 피드백을 통한 Merge 품질 개선

## 현재 상태

**01단계 — 기존 AI 창작 방식을 직접 실험하기 전.** 애플리케이션 코드는 없고, 유료 API도 호출한 적이 없다. 측정된 성과도 없다.

다음 할 일은 [기존 방식 실험 기록지](experiments/baseline/LOG.md)를 채우는 것이다.

## 문서

**소유자가 설계하는 문서** — 에이전트는 선택지만 제안한다.

| 문서 | 답하는 질문 |
|---|---|
| [PROBLEM_DEFINITION](docs/PROBLEM_DEFINITION.md) | 기존 방식에는 실제로 어떤 한계가 있었나 |
| [WORKFLOW_DESIGN](docs/WORKFLOW_DESIGN.md) | 과정을 어떻게 나누고, AI와 사람이 무엇을 맡나 |
| [EVALUATION_DESIGN](docs/EVALUATION_DESIGN.md) | 좋은 결과를 어떻게 정의하고 판정하나 |
| [FEEDBACK_LOOP](docs/FEEDBACK_LOOP.md) | 언제, 무엇을 고치고, 언제 멈추나 |
| [DECISION_LOG](docs/DECISION_LOG.md) | 무엇을 왜 결정했고, 무엇이 남았나 |

**에이전트가 제안하고 소유자가 검토하는 문서**

| 문서 | 답하는 질문 |
|---|---|
| [PRODUCT](docs/PRODUCT.md) | 무엇을 만들고 Git과 무엇이 다른가 |
| [REQUIREMENTS](docs/REQUIREMENTS.md) | MVP에 무엇이 들어가나 |
| [UX_SPEC](docs/UX_SPEC.md) | 어떤 화면에서 어떻게 작업하나 |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | 어떤 구조로 만드나 |
| [DATA_MODEL](docs/DATA_MODEL.md) | 무엇을 어떤 규칙으로 저장하나 |
| [POC_PLAN](docs/POC_PLAN.md) | Merge가 기술적으로 가능한지 어떻게 확인하나 |
| [EXPERIMENT_PLAN](docs/EXPERIMENT_PLAN.md) | 시스템이 실제로 나아지는지 어떻게 비교하나 |
| [ROADMAP](docs/ROADMAP.md) | 어떤 순서로 진행하고 언제 완료로 보나 |

[AGENTS.md](AGENTS.md)는 코드 에이전트의 규칙이다.

## 상태 표기

- **[확정]** 소유자가 정한 것
- **[제안]** 에이전트의 제안. 승인 전
- **[가설]** 실험으로 확인할 것
- **[소유자 결정]** 소유자가 직접 정할 것. 목록은 DECISION_LOG에 있다
- **[미정]** 결정 시점을 정해 두고 미룬 것
