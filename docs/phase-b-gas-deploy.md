# B5 · 약수 신청서 GAS 패치 배포 안내 (요청 로그 빠르게)

대상 프로젝트: 「약수 신청서」 Apps Script  
스크립트 ID: `1oGhoObowcEljUJg9wi0YLnnt6WQqOmPO8ED-yd65T7bKH71Zyz4GqxN5`  
패치 파일: `docs/apps-script-patch.gs` (이 문서가 아니라 이 파일을 붙여 넣습니다)

> 라이브 `Code.gs`는 GitHub에 없습니다. 이 저장소에는 지금까지처럼 패치 파일만 둡니다.
> 키·비밀값은 이 파일에 넣지 않습니다. Solapi 키/시크릿은 기존처럼
> `PropertiesService.getScriptProperties()`에만 둡니다.

## 1. 무엇이 바뀌나 (B5)

예전 패치의 `_신청요청` 로그는 **단계마다 시트 전체를 읽었습니다.**

- `yaksuFindRequestLog_` → `yaksuReadRequestRecords_` 가 `getValues()`로 전체 이력 로드
- `yaksuSaveRequestLog_` → 다시 전체 로드해서 행을 찾고, 없으면 끝에 추가
- 신청 1건에 `started` / `member` / `schedule` / `committed` 4번 기록 → **전체 읽기 4번 이상**
- 신청 이력이 쌓일수록 신청 1건이 O(이력) 번 시트를 읽어 느려짐

바뀐 점:

1. **처음 한 번만 `TextFinder`로 찾는다.** `requestId` 열(A열, 2행부터)에서
   `matchEntireCell(true)` · `matchCase(true)`로 정확히 같은 값만 찾고,
   찾은 칸의 값이 같은 신청 번호일 때만 그 행을 인정합니다.
2. **행 번호를 이번 실행(1회) 동안 메모리에 기억한다.** `_신청요청` 행은
   `getRange(행, 1, 1, 7).setValues(...)` 한 번으로 바로 갱신합니다.
   같은 실행에서 이미 "없음"을 확인한 번호(0)도 기억하므로 헛검색하지 않습니다.
3. **머리글 확인은 실행당 한 번**만 합니다(`yaksuRequestSheet_`).
4. **로그 시트의 일시 오류 재시도 간격을 0/250/800ms로 줄였습니다** (3회 시도 유지).
   회원행·스케줄 쓰기(`yaksuWithSheetRetry_(fn)` 기본값)는 기존 0/400/1200ms 그대로입니다.
5. 함수 이름과 호출 순서는 예전 패치와 같습니다. `Code.gs` 쪽 호출부는 바꿀 필요가 없습니다.

## 2. 붙여 넣는 순서

1. https://script.google.com/d/1oGhoObowcEljUJg9wi0YLnnt6WQqOmPO8ED-yd65T7bKH71Zyz4GqxN5/edit 열기
2. `Code.gs`에서 **예전에 붙여 넣은 패치 블록**(`yaksuJsonResponse_` 이후 `_신청요청` 관련 함수들)이 있으면
   그 블록을 지우고, 이 저장소의 `docs/apps-script-patch.gs` **전체**를 `Code.gs` 맨 아래에 붙여 넣습니다.
   - 예전 패치가 없다면 그냥 맨 아래에 붙여 넣으면 됩니다.
   - `doGet`/`doPost`의 `yaksuHandleKnownAction_` 연결과 「저장 순서」 연결은 예전 패치 때와 같습니다.
     아직 안 되어 있으면 `docs/apps-script-patch.gs` 맨 위 주석 3~4번을 그대로 따릅니다.
3. (권장 · 한 줄) 신청 저장 함수(`submitApplication` 처리) 맨 앞에 다음을 넣습니다.
   ```js
   yaksuResetRequestLogCache_();
   ```
   안 넣어도 실행마다 새로 시작하지만, 넣으면 한 실행 안에서 이전 캐시가 섞이지 않습니다.
4. **저장 → 배포 > 웹 앱 > 새 버전으로 배포.**
   GitHub Pages(신청서)는 GAS 배포 뒤에 둡니다.

## 3. 배포 후 확인

- 신청서에서 테스트 1건을 제출하고, 응답 시간이 이력 길이와 무관하게 비슷한지 봅니다.
- `_신청요청` 숨은 시트에서 그 신청 번호의 **한 행**이
  `started → member → schedule → committed`로 갱신됐는지 봅니다(행이 4개로 늘어나면 안 됩니다).
- 같은 신청 번호로 「같은 신청 다시 보내기」를 눌렀을 때 회차가 다시 늘지 않는지 확인합니다
  (기존 `idempotent-submit` 동작 그대로).
- 문제가 있으면 이전 패치 파일로 되돌려 붙여 넣고 **새 버전으로 다시 배포**합니다.

## 4. 로컬 검사

```bash
node --test tests/*.test.js
```

- `tests/idempotent-submit.test.js` — 회차 계산·재시도 간격 계약(0/400/1200ms) 유지 확인
- `tests/request-log-cache.test.js` — B5: TextFinder 1회 검색, 행 번호 캐시, 1행 직접 쓰기, 재시도 간격 확인
- `tests/submit-flow.test.js`, `tests/late-slots.test.js`, `tests/chip-tone.test.js` — 기존 신청서 동작 확인
