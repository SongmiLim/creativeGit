// Written by e6.mjs
window.E6 = {
 "rubric": {
  "version": "e6-v1",
  "status": "draft: 소유자가 첫 실행 전에 확정한다",
  "verdicts": {
   "pass": "반영",
   "needs_revision": "수정 필요",
   "uncertain": "보류"
  },
  "criteria": [
   {
    "id": "keep_a",
    "label": "A에서 지킬 것",
    "definition": "A에서 고른 특징이 알아볼 수 있게 남았는가?"
   },
   {
    "id": "take_b",
    "label": "B에서 가져올 것",
    "definition": "B에서 고른 특징이 옮겨졌는가?"
   },
   {
    "id": "no_leak",
    "label": "고르지 않은 것",
    "definition": "요청하지 않은 B의 특징이나 새로운 요소가 섞이지 않았는가?"
   },
   {
    "id": "finish",
    "label": "완성도",
    "definition": "눈에 띄는 오류나 어색한 부분이 없는가?"
   }
  ]
 },
 "pairs": [
  {
   "id": "p1",
   "name": "고리 오브제",
   "keep": "오른쪽으로 기운 비대칭 형태",
   "take": "보라색 유광 재질"
  },
  {
   "id": "p2",
   "name": "화병",
   "keep": "비틀린 세로 골과 잘록한 목",
   "take": "망치로 두드린 황동 재질"
  },
  {
   "id": "p3",
   "name": "쌓은 돌",
   "keep": "세 돌이 쌓인 형태와 회색",
   "take": "해 질 녘의 빛, 긴 그림자, 주황색 배경"
  }
 ],
 "items": [],
 "total": 12
};
