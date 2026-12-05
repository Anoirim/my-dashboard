# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트 성격

개인용 웹 대시보드. 빌드 시스템·패키지 매니저·테스트 프레임워크가 **없다**. `package.json`, `vercel.json` 모두 없으며 Vercel의 zero-config가 `api/` 디렉터리를 서버리스 함수로 자동 인식한다.

- `index.html` — HTML/CSS/JS 전부를 담은 단일 파일 (약 3,800줄). Chart.js만 CDN(cdnjs) 로드
- `api/kis.js` — KIS(한국투자증권) OpenAPI 프록시 + 한국은행 ECOS·Google 뉴스 RSS 중계. CommonJS 핸들러 1개 (약 600줄)
- `api/sync.js` — 기기 사이 데이터 저장소(Upstash KV). 식품 재고(`### 식품 재고 동기화`)와 서버 판정용 관심종목 사본(`### 전날 판정 요약`)
- `api/journal.js` — 매매 기록·투자 의견 저장소(Upstash KV가 원본, `### 매매 기록·투자 의견 서버`). 처리는 `lib/journal-store.js`, 검사는 `lib/journal-core.js`
- `op-judge.js` — 시초가 판정 계산(`OP_RULES`·`opJudge`·`longDownTrend`). 화면은 `<script src>`, 서버는 `require`로 같이 쓴다
- `loss-guard.js` — 계좌 손실 차단 표시 계산(`lgCalc`·`lgFetchFrom` 등). 화면은 `<script src>`, 테스트는 `require`
- `fm-calc.js` — 투자 의견 계산(상태 `fmState`·판정 대기 `fmWaiting`·매매 후보 `fmCandidates`·성적표 `fmScore`·아침 요약 한 줄 `fmBrief`). 화면은 `<script src>`, 서버(`lib/op-brief.js`)·테스트는 `require`
- `journal-calc.js` — 매매 기록 계산(매매 건 묶기 `jrGroup`·기록 붙이기 `jrMatch`·월별 집계 `jrMonthly`·최대 손실/이익 `jrExcursion`). 화면은 `<script src>`, 테스트·옮기기는 `require`
- `scripts/journal-migrate.js` — 투자팀 매매 기록 파일을 서버로 한 번 옮기는 명령(투자팀이 자기 토큰으로 실행). 바꾸기 규칙은 `lib/journal-migrate.js`
- `lib/` — 서버 공용 코드. `dash-auth.js`(접근 토큰), `op-brief.js`(opBrief 계산), `journal-core.js`(매매 기록·투자 의견 검사 — 화면도 `<script src="lib/journal-core.js">`로 같은 검사를 쓰고 브라우저에서는 전역 `JournalCore` 하나만 생긴다)·`journal-store.js`(요청 처리), `journal-migrate.js`(투자팀 파일 → 서버 칸 바꾸기). `api/` 안에 두면 Vercel이 각각 함수로 만들어서 밖에 둔다
- `tests/` — `node tests/<이름>.test.js`로 실행하는 단위 테스트(외부 패키지 없음)
- `manifest.json` · `sw.js` · `icon.svg` — 홈 화면에 추가(PWA)용. 서비스 워커는 **캐시를 두지 않는다**(`sw.js` 주석). 배포한 새 코드가 바로 보여야 하기 때문이다. `icon.svg`는 XML이라 주석 안에 `--`를 쓰면 파싱이 깨진다

줄 수가 계속 늘고 있으므로 위치는 줄 번호가 아니라 **함수명·블록 주석으로 찾을 것**.

## 개발 / 배포

- **배포**: `main`에 push → Vercel 자동 배포(1-2분) → 브라우저 Ctrl+Shift+R. 빌드 단계 없음
  - 클라우드 세션에서는 작업 브랜치에 push한 뒤, 사용자가 "승인"하면 PR을 만들어 `main`에 rebase 머지하는 방식으로 배포한다
- **로컬 확인**: `index.html`을 브라우저로 직접 열면 UI·타이머·지출·해외주식은 동작하지만, `/api/kis` 프록시가 없어 **국내 주식·계좌 조회는 실패**한다. File System Access 자동저장도 `file://`에서 차단된다(`setFileState` 근처의 `location.protocol==="file:"` 분기)
- **Chart.js 의존**: CDN 로드가 실패하면 첫 `new Chart`/`Chart.getChart` 호출에서 스크립트 전체가 멈춰 이후 기능이 초기화되지 않는다. 오프라인·차단 환경에서 화면을 검증할 때는 `window.Chart`를 스텁으로 넣고(`Chart.getChart`, `Chart.register` 포함) 렌더 함수(`renderHoldings([...])` 등)에 샘플 데이터를 직접 넣어 확인한다. 실제 그래프 모양까지 보려면 `npm pack chart.js@4.4.1`로 받은 `dist/chart.umd.js`를 Playwright `page.route('**/chart.umd.min.js', …)`로 대신 응답한다
- **프록시까지 로컬 테스트**하려면 `npx vercel dev` + 환경변수 필요. 그 외에는 배포본에서 확인하는 것이 정상 워크플로우
- **운영 주소**: Vercel 배포본만 완전 동작. GitHub Pages는 프록시가 없어 사용하지 않음

## 아키텍처

### index.html — 전역 함수 + 인라인 핸들러 구조

모듈·프레임워크 없이 `<script>` 하나에 모든 로직이 있다. 기존 코드와 스타일을 맞출 것:

- DOM 접근은 `$(id)` 헬퍼(`/* ===== 공통 ===== */`), 이벤트는 HTML의 `onclick="fnName()"` 인라인 바인딩
- 각 기능 블록은 `/* ===== 기능명 ===== */` 주석으로 구분. 상태는 전역 `let`, 렌더는 `renderXxx()`가 `innerHTML`을 통째로 재생성
- 스크립트 상단부터 각 기능의 `render*()`를 즉시 1회 호출해 초기화하고, 맨 끝에서 `switchDept()` → `initFileSync()` 순으로 실행
- **초기화 순서 주의**: 블록은 위에서부터 실행되므로, 앞 블록의 초기 렌더에서 뒤 블록의 `let`/`const`(예: 안약의 `eyeCur`, 공용 `esc`)를 건드리면 TDZ 오류로 스크립트가 멈춘다. 다른 블록을 다시 그려야 하면 사용자 동작 시점의 함수(예: `schedChanged()`)에서 부른다. 앞 블록의 초기 렌더가 꼭 써야 하는 데이터는 앞으로 옮긴다(예: 안약 달력이 쓰는 근무표는 안약 블록 앞 `근무 일정 — 데이터` 블록)

### 화면 구성 — 부서 탭

카드마다 `data-dept`가 있고 `switchDept()`가 해당 부서 카드만 보여준다(선택은 `curDept` 키로 저장, 기본 `fin`).

| 탭 (`data-dept`) | 카드 |
|---|---|
| 총무부 (`general`) | 타이머, 하원 일정, 스케줄러, 안약 복용(달력 — 일정·결제일·근무 함께 표시), 식품 재고 |
| 투자연구소 (`research`) | 시장 일정, 손절 후 재매수 계산, 시초가 30분 판정, 투자 의견, 마감 전 후보, 주식 분석 |
| 재무부 (`fin`) | 내 계좌 현황(손실 한도 띠·체결 조회·실현손익·보유종목·자산 추이), 매매 기록·복기, 목표 현금 만들기, 입출금·배당 기록 |
| 관리부 (`mgmt`) | 월 지출 관리 |

예전 `health`(보건실) 탭은 총무부로 흡수됐고 `switchDept`가 `health`를 `general`로 돌린다. 예전 근무 일정 카드는 안약 달력에 통합돼 없어졌다.

### 영속화: localStorage 단일 소스 + 파일 미러

모든 데이터는 localStorage에 있고, 백업/복원과 자동기록은 **localStorage 전체를 덤프/복원**한다(`collectAll()`, `backupData()`). 따라서 새 상태를 저장할 때 localStorage를 쓰기만 하면 백업 대상에 자동 포함된다. 예외: 구글 캘린더 연결 중의 날짜 있는 일정은 구글에만 있어 백업에 들어가지 않는다.

**중요 1**: 상태를 변경하는 모든 저장 함수는 마지막에 `autoSaveFile()`을 호출해야 File System Access 파일 미러가 동기화된다(`saveScheds`, `saveEye`, `saveExpData` 참고). 새 저장 경로를 추가하면서 이 호출을 빠뜨리면 자동기록만 조용히 어긋난다.

**중요 2**: 새 localStorage 항목을 메모리 전역으로 들고 있다면 `reloadAll()`에도 재적재·재렌더를 추가해야 복원 직후 화면에 반영된다.

파일 핸들은 IndexedDB(`dashDB`/`h`/`dataFile`)에 저장해 재방문 시 복원하며, 권한 상태에 따라 `off`/`need`/`on` 3단계로 UI가 갈린다(`setFileState`).

주요 키:

| 키 | 내용 |
|---|---|
| `scheds` | 스케줄러 로컬 일정 `[{date, time, text, done}]`. 날짜 없는 일정과 구글 연결 전 날짜 일정. 구글 연결 중의 날짜 일정은 여기 없고 구글 캘린더가 원본 |
| `gcalClientId` | 구글 OAuth 클라이언트 ID(공개 값). 토큰은 localStorage가 아니라 sessionStorage `gcalTok`에만 둔다(백업 덤프에 들어가지 않게) |
| `gcalCalSel`, `gcalTarget` | 보여줄 구글 캘린더 id 배열(없으면 구글 화면에서 켜 둔 캘린더), 새 일정을 만들 캘린더 id(없으면 기본 캘린더) |
| `eye_YYYY-MM-DD` | 날짜별 안약 복용 `[bool×4]` (오전 코솝·알파간, 오후 코솝·알파간) |
| `expData`, `curMonth` | 월 지출 `{ "YYYY-MM": {cards, fixed, oneoff?, cash?, cashHand?} }`(`oneoff`=카드외 비정기 `[{day,name,amt,inc}]`, `cash`=통장, `cashHand`=현금), 보던 달. 규칙은 `### 월 지출 관리` 절 |
| `foods`, `fdLog` | 식품 재고, 소비/폐기 기록. `foods` 항목에는 기기 사이 비교용 `id`·`updatedAt`이 있고, 지운 항목은 `deletedAt`만 붙여 남긴다(`### 식품 재고 동기화`) |
| `workOverrides` | 근무 일정 날짜별 예외(요일 규칙과 다른 날만: 근무처 이름 \| `off` \| `leave`). 안약 달력 패널에서 바꾼다 |
| `pickupTime`, `pickupSkips`, `pickupAlarm` | 하원 시각, 하원 없는 날, 알림 on/off |
| `eyeWaitSec`, `eyeGapSec`, `eyeAutoTimer` | 안약 연쇄 타이머 — 점안 후 눈 감는 시간(기본 130초), 약 사이 간격(기본 600초), 자동 시작 on/off |
| `holdTargets` | 보유종목별 목표 입력(가격/%·수량) |
| `realizedHist` | 일별 실현손익 보존본(KIS가 3개월 지난 행의 세금을 0으로 주기 때문) |
| `lossGuard` | 손실 차단 표시 설정 `{day, week, month, unit("won"\|"pct"), streak(번), costIncl, long:{코드:이름}}`. 기본 한도는 이번 달 1,000,000원·연속 손실 3번(2026-12-05 주인 결정), 비우면 끔. `month`·`streak`가 null이면 기본값을 따름(`lgEffective`, % 단위면 이번 달 금액 기본값은 안 씀). `v`(버전)가 없는 옛 값의 빈 칸은 `lgLoad`가 한 번만 기본값을 따르게 옮긴다. `long`은 보유종목 표 "장기" 체크 |
| `realizedByCode` | 손실 차단 계산용 종목별 실현손익 `{at(조회 시각), from, rows:[{date,code,name,realized,fee,tax,sell}]}`. 조회할 때마다 통째로 바뀜 |
| `jrCache` | 매매 기록 서버 값의 마지막 사본 `{fills, pos, month, at}`. 보기·백업용이고 복원해도 서버에 올리지 않는다(서버가 원본) |
| `fmCache` | 투자 의견 서버 값의 마지막 사본 `{data, at, months}`(최근 12개월). 보기·백업용이고 복원해도 서버에 올리지 않는다 |
| `cashFlows` | 입출금·배당 기록 |
| `equitySnap` | 자산 추이 오늘 스냅샷 |
| `btRace` | 과거 검증 "손절·목표 먼저 닿은 쪽" 설정 `{on, stop(%), rr(목표 = 손절 폭 ×), fee(%), tax(%)}` |
| `btSummary` | 마지막 과거 검증 요약(신호별·매도 시점별 평균). 시초가 판정의 "오늘 판단" 줄이 읽는다 |
| `watchStocks`, `opFlatPct` | 시초가 30분 판정의 관심종목 `[{code, name}]`, "변동 없음" 기준 %(기본 1). `watchStocks`는 저장할 때마다 서버 사본(KV `dash_watchStocks`)도 올린다(`saveWatch`→`watchPush`, `reloadAll`에도) |
| `condSeq` | 마감 전 후보 카드가 쓰는 HTS 조건검색 조건 번호 |
| `curDept` | 선택한 부서 탭 |
| `dashToken`, `finnhubKey` | 프록시 접근 토큰, Finnhub API 키 |

서버(Upstash KV) 키 — localStorage가 아니라 백업에 들어가지 않는다(다시 올리거나 다시 계산하면 되는 데이터):

| 키 | 내용 |
|---|---|
| `dash_foods`, `dash_fdLog` | 식품 재고 동기화(만료 없음) |
| `dash_watchStocks` | 관심종목 사본 `{data:[{code,name}], updatedAt}`(만료 없음). 원본은 localStorage `watchStocks` |
| `dash_op_YYYYMMDD` | opBrief 날짜별 판정 캐시 `{date, flatPct, items:{코드: 판정}}`(40일 만료). 전 종목 성공한 날만 저장 |
| `kis_token_*` | KIS 접근 토큰 캐시(`kis.js` `kvSet`, 만료 있음) |
| `dash_jr_fills` | 매매 기록 자동 체결 줄 `{data:[{id, acct, date, code, name, side, qty, amt, avg, importedAt, by}], updatedAt}`(만료 없음). id = `계좌이름\|날짜\|종목코드\|buy·sell` |
| `dash_jr_pos` | 매매 건의 손으로 적는 칸 `{data:[{id, acct?, code?, name?, status?, horizon, thesis, stop, target, rule, mistakes, lesson, opinionIds, excursion?, rev, updatedAt, by, deletedAt?}]}`(만료 없음). 삭제는 툼스톤 |
| `dash_jr_month` | 월별 복기 메모 `{data:{"YYYY-MM":{nextFix, rev, updatedAt, by}}}`(만료 없음) |
| `dash_fm_YYYYMM` | 그 달 투자 의견 `{data:[의견…]}`(만료 없음). 달은 의견 id 앞 날짜로 정한다 |

매매 기록·투자 의견 KV는 백업에 들어가지 않는다(localStorage `jrCache`·`fmCache` 사본만 들어감). 다시 받을 수 없는 원본이라 매매 기록 카드에 "내보내기(JSON)" 버튼이 있다(월 1회 권장).

날짜가 바뀌는 것은 `/* ===== 날짜 바뀜 감지 ===== */`의 `applyNewDay()`가 1분 간격 + 탭 복귀 시 처리한다. 날짜에 따라 달라지는 화면을 추가하면 여기서도 다시 그려야 한다.

### 스케줄러 + 구글 캘린더 (`/* ===== 스케줄러 ===== */`)

- 구글 캘린더를 연결하면 **날짜 있는 일정은 구글 캘린더가 원본**이고 대시보드에 복사하지 않는다. 메모리 `gcalEvents`에만 들고 5분마다·탭 복귀·달 이동(받아 둔 구간 밖) 시 `gcalRefresh()`로 다시 받는다
- **여러 캘린더** — 캘린더 목록(`gcalLoadCals`, calendarList → `gcalCals`)에서 고른 캘린더(`gcalCalSel`)를 함께 읽고, 새 일정은 저장 캘린더(`gcalTargetId`)에 만든다. 설정 칸은 `renderGcalCals()`
  - 일정 항목은 `uid`("캘린더 순번~이벤트 id")로 구분하고, API는 그 일정의 `cal`로 부른다(`gcalFetch(method,path,body,cal)`)
  - 초대받은 일정이 두 캘린더에 함께 보이면 `iCalUID`+날짜+시각이 같은 것은 수정 가능한 쪽 하나만 남긴다
  - 수정 권한(owner/writer)이 없는 캘린더(구독·공휴일 등) 일정은 체크·수정·삭제를 막는다(`ro`, "G 보기")
- 브라우저에서 Google Identity Services 토큰 클라이언트(`gcalConnect`, scope `calendar.events` + `calendar.calendarlist.readonly`)로 토큰을 받아 Calendar API를 직접 부른다(`gcalFetch`). 서버(`api/kis.js`)를 거치지 않는다. 401이면 토큰을 버리고 "다시 연결"을 띄운다. 저장된 토큰은 scope가 바뀌면 버려 다시 동의를 받는다. 캘린더 목록 권한을 못 받으면(`gcalListDenied`) 기본 캘린더만 쓴다
- 화면 항목은 로컬·구글을 `{src:"l"|"g", key, date, time, text, done}`로 통일해 `dayItems(ymd)`(그날)·`renderScheds()`·`schedItemHtml()`로 그린다. 스케줄러 목록(`renderScheds`)은 가까운 일만 보여준다: 끝나지 않은 지난 로컬 일정 → 오늘(지난 시각은 흐리게, 1분마다 갱신)·앞으로 `SCHED_DAYS`(7)일을 날짜별 묶음 → 그 이후 개수 안내 → 날짜 없는 할 일. 보기 전용 캘린더 일정은 목록에서 빼고 달력에만 둔다. 동작은 `itemToggle/itemEdit/itemDel(src,key)`, 수정은 스케줄러 입력칸을 "저장" 모드(`schedEdit`)로 바꿔 `addSched()`가 PATCH한다
- 완료 체크는 구글 일정에 항목이 없어 `extendedProperties.private.dashDone`("1"/"0")에 적는다. 기존 private 값은 `gcalPriv()`로 합쳐 보낸다
- 시각은 브라우저 시간대와 무관하게 `Asia/Seoul`로 읽고 보낸다(`gcalYmd`/`gcalHm`/`gcalWhen`). 시간 없는 일정은 종일 일정, 시간 있는 새 일정은 1시간, 수정 시 기존 길이 유지. 여러 날 종일 일정은 날마다 한 줄로 펼친다(`gcalExpand`)
- 연결 전 날짜 일정은 "기존 날짜 일정 N개 구글로 옮기기"(`gcalMigrate`)로 옮기고, 성공한 것만 로컬에서 지운다
- 상태 변수(`gcalEvents` 등)는 스케줄러 블록 위쪽에 선언해야 한다. 안약 달력 초기 렌더가 `dayItems()`를 부르므로 뒤에 두면 TDZ로 멈춘다

### 월 지출 관리 (`renderExpAll`)

화면 순서는 카드값 → 정기지출 → 카드외 비정기 → 하단 요약 3박스 → 보유금액 → 월별 지출 추이다.

- **이월** — 없는 달을 열면 직전 달에서 카드·정기지출을 이월하고 청구액은 0으로 둔다(`loadMonth`). 카드외 비정기(`oneoff`)와 보유금액(`cash`·`cashHand`)은 이월하지 않는다
  - 열어보기만 한 달은 **저장하지 않는다**(메모리에만 이월). 저장하면 정기지출 추정치가 월별 지출 추이에 실제 지출처럼 잡힌다. 그 달에서 항목을 바꾸거나 보유금액을 넣는 순간 `saveExpData`가 만든다
- **수정** — 수정 버튼은 항목을 목록에 둔 채 입력칸으로 불러오고(`expEdit[kind]`에 객체 참조, 줄에 점선 `editing`), "저장"을 눌러야 바뀐다. "취소"는 `endExpEdit`. 카드 이름을 바꾸면 그 카드로 내던 정기지출 결제수단도 따라 바꾼다. 달을 옮기면 수정 상태를 푼다. 입출금 기록도 같은 방식(`cfEdit`)
- **카드별 분해(`cardSplit`)** — 실제 청구액을 정기지출(예상)보다 우선한다
  - 청구액 입력: 반영액 = 청구액. 카드정기는 청구액을 넘지 않게 자르고(`fx`), 넘는 몫(`cut`)은 합계에 넣지 않는다
  - 청구액 0원(미입력): 그 카드 정기지출로 추정한다(`est`)
  - 어느 경우에도 카드 비정기(반영액 − 카드정기)는 음수가 되지 않는다. 체크된 카드 합은 `cardSums()`
- **하단 요약 3박스** — [정기지출 = 카드정기 + 카드외 정기] [기타(비정기) = 카드 비정기 + 카드외 비정기] [총지출]. 정기 + 비정기 = 총지출
  - 정기지출 목록 위 합계(`fixedTotalTop`)도 정기 박스와 같은 기준
  - 계산 제외 카드로 결제하는 정기지출과 청구액에 없는 카드정기(`cut`)는 합계에서 빼고 세부 줄(`fixedBreakdown`)에 따로 알린다
  - 상단 카드 총액(`cardTotalTop`)만은 입력한 청구액 그대로 보여준다
  - 카드·정기지출·카드외 비정기 목록(`cardList`·`fxList`·`ooList`)은 높이 제한 없이 전부 펼친다(스크롤 없음)
  - 이번 달을 볼 때만 세 목록의 날짜 줄에 오늘(`exp-today`: 테두리·"오늘" 표시)·지난 날(`exp-past`: 채도·밝기 낮춤)을 붙인다(`expDayCls`, 말일 초과 날짜는 말일로 비교). 지난 달·다음 달은 표시하지 않는다. 날이 바뀌면 `applyNewDay()`가 `renderExpAll()`로 다시 그린다
- **보유금액** — 통장(`expCash`→`cash`) + 현금(`expCashHand`→`cashHand`)의 합을 총지출과 비교해 여유·부족을 보여준다(`setExpCash(key,v)`/`renderExpCash`). 둘 다 입력하면 통장만 비교도 보여준다(여유: "통장만 n원 여유", 부족: "n원 통장 채우기 필요")
  - 입력칸은 쉼표 표시를 위해 `type="text"`. `fmtExpCash`가 입력 중 쉼표·커서를 맞추고 `cashNum`으로 숫자만 읽는다
  - 예전 단일 보유금액은 `cash` 키라 그대로 통장 값으로 읽힌다
- **저장** — `saveExpData`는 월 객체를 덮어쓰지 않고 기존 값에 합친다. 그래서 `cards`·`fixed`·`oneoff` 외의 `cash`·`cashHand`가 지워지지 않는다
- **월별 지출 추이(`renderExpChart`)** — 정기·기타 누적 막대. 막대 꼭대기가 곧 총지출이라 선을 두지 않고 인라인 플러그인으로 막대 위에 합계(보이는 데이터셋 합)를 쓴다. 계산은 `monthTotals()`
- **결제일 알림(안약 달력)** — `eyePays(y,m)`가 그 달의 계좌/현금 정기지출(결제일 `day`)과 체크된 카드의 결제일(청구액, 0원이면 그 카드 정기지출 합으로 "약 n원", 둘 다 없으면 "청구액 미입력")을 날짜별로 모아 달력 칸에 주황 `₩이름`(`.ev.pay`, 일정과 합쳐 2개+N)으로, 날짜 패널에 "결제" 목록(여러 건이면 합계)으로 보여준다. 카드로 내는 정기지출은 카드 결제일에 포함되므로 따로 띄우지 않는다
  - 안약 블록이 월 지출 블록보다 앞이라 `expData`·`fxInc`를 쓰지 않고 localStorage `expData`를 직접 읽는다(TDZ). 달별 결과는 `eyePayCache`에 두고 `renderEye()`마다 비운다
  - 없는 달(미래 달 등)은 `loadMonth`처럼 직전 달 기준(체크는 다시 포함, 청구액 0)으로 본다. 결제일이 그 달 말일보다 크면 말일로 당긴다
  - 지출이 바뀌면 `renderExpAll()` 끝에서 `renderEye()`를 불러 달력에 반영한다

### 안약 달력 = 근무 일정 (별도 근무 일정 카드 없음)

- 안약 달력 칸 윗줄(`.eye-top`)에 근무처 칩(`workChip`: 근무처·연차·직접 지정 휴무, 기본 휴무는 표시 안 함)을, 아래에 공휴일 이름(`.wk-hol`)을 붙이고 일요일·공휴일 날짜는 빨갛게 한다. 휴대폰(600px 이하)에서는 칩 글자를 앞 두 글자(`.ws`)로 줄인다
- 날짜 패널의 "근무" 선택칸(`workOptions`)으로 그날 근무처를 바꾼다(`applyWorkEdit()` → `workOverrides` 저장, "기본"을 고르면 지정 삭제). 달력 아래에 오늘 근무·범례(`workLegendHtml` → `eyeWorkLegend`)와 달 요약(`workSummary` → `eyeWork`)
- 근무표 데이터(`WORK_SHIFTS`·`HOLIDAYS`·`REST_KINDS`·`workOverrides`·`shiftOn`·`restKind`·`tint`와 위 공용 함수)는 안약 블록 앞 `/* ===== 근무 일정 — 데이터 ===== */`에 있다(TDZ). 공휴일(`HOLIDAYS`)은 하원 일정도 쓴다. 근무처가 바뀌면 `WORK_SHIFTS`의 요일 배열만 고치면 된다

### 식품 재고 동기화 (`api/sync.js` + 식품 블록)

휴대폰에서 넣은 재고를 PC에서도 보려고 **식품만** 서버에 둔다. 다른 데이터는 그대로 localStorage + 백업 파일이다.

- `api/sync.js` — `GET/POST /api/sync?key=foods`. 키는 화이트리스트(`foods`·`fdLog`)로 막고, 인증은 `kis.js`와 같은 `x-dash-token`(`DASH_TOKEN` 미설정이면 통과), KV 미연결이면 503을 돌려준다
  - `kis.js`의 `kvSet`은 토큰용이라 `EX`(만료)가 붙고 값을 URL 경로에 넣는다. 재고는 만료되면 안 되고 JSON이 길어서, `sync.js`에 만료 없는 POST 본문 방식(`kvSetRaw`)을 따로 뒀다
- **삭제는 툼스톤** — 지운 항목을 배열에서 빼지 않고 `deletedAt`만 붙인다(`fdRemove`). 그러지 않으면 아직 동기화 안 된 기기가 "한쪽에만 있는 항목"을 새로 추가된 것으로 보고 되살린다. 30일(`FD_TOMB_DAYS`) 지난 툼스톤은 병합할 때 치운다
- **병합(`fdMerge`)** — 같은 `id`는 `updatedAt`이 늦은 쪽, 한쪽에만 있으면 그대로 살린다. `id`가 없는 옛 항목은 `fdStamp`가 로드·복원 시 채운다
- **시점** — `saveFoods()`가 저장할 때마다 조용히(`fdSync(true)`), 페이지 열 때와 탭 복귀 시에도 한 번. 식품 카드 머리글의 "↻ 동기화"는 수동 실행이고 결과를 `fdStat`에 적는다
- 화면에서 툼스톤을 빼는 지점은 `renderFoods()`의 `idx` 한 곳뿐이다. 거기서 걸러지면 경고·개수·비축 목록이 모두 따라간다
- `fdSync` 자동 호출은 **스크립트 맨 끝**(`initFileSync()` 뒤)에 둔다. `dashToken`이 식품 블록보다 뒤에 선언돼 있어 `fdSyncFetch`는 `typeof` 가드로 읽는다(TDZ)

### 안약 연쇄 타이머 (타이머 블록)

점안하고 눈 감는 시간과 약 사이 간격을 타이머가 이어서 센다. 설정 칸은 총무부 타이머 카드 아래에 있다.

- `toggleEye(i)`가 **오늘 날짜를 새로 체크**했을 때만 `startEyeTimer(i)`를 부른다(과거 소급 입력은 제외). 타이머 블록이 안약 블록보다 앞이라 이 호출 방향은 TDZ에 걸리지 않는다
- `EYE_ITEMS` 인덱스로 단계를 정한다: 짝수(0·2 = 코솝)는 뒤에 알파간이 남아 `eyeChain="wait-drop"`, 홀수(1·3 = 알파간)는 그 시간대 마지막이라 `"wait-last"`
- `fireAlarm()`이 `eyeChain`을 보고 분기한다. `wait-drop`이면 안내 후 `eyeChain="gap"`으로 바꿔 간격 타이머(`eyeGapSec`)를 바로 잇고, `gap`·`wait-last`면 안내만 하고 끝낸다. 연쇄가 아니면 기존 "타이머 종료!" 그대로
- `setTimer`·`setTimerCustom`·`resetTimer`는 `eyeChain`을 비운다 — 안약과 무관하게 타이머를 쓰면 간격이 따라붙지 않게 한다
- 타이머 재사용은 `runTimer(secs)`(= `pauseTimer` → 시간 설정 → `startTimer`)로 한 곳에 모았다. 중복 `setInterval`이 생기지 않는다

### 시초가 30분 판정 (`/* ===== 시초가 30분 판정 ===== */`)

노션 메모 "주식으로 돈 버는 사람들의 7대 핵심 기술" 1~5번을 관심종목의 09:00~09:30 1분봉(`action=minute`)에 적용한다. 판정은 `opJudge(candles, flatPct)` 한 곳.

- 시초가 = 09:00 봉 시가. 이탈·돌파는 09:30 가격(마지막 봉 종가)으로 본다(사용자 결정 — 고가·저가로 보면 한 틱만 스쳐도 뒤집힌다)
- 방향은 **30분 중간에 꺾인 곳**으로 정한다. "고가·저가 중 먼저 나온 쪽"으로 정하면 시초가 자체가 저가인 날(올랐다가 시초가 위에서 멈춤)을 하락 후 반등으로 거꾸로 본다
- **늦게 연 날(수능일 등)** — 장 시작 시각은 첫 분봉에서 알아낸다(`opJudge`). `fetchOpenMinutes`가 09:30 기준 분봉이 비면 10:30 기준으로 한 번 더 받고, 첫 봉이 10:00일 때만 늦은 개장으로 본다(거래 드문 종목 오인 방지). 날짜 목록이 필요 없어 과거 검증의 지난 수능일도 맞는다. 줄에 "10시 개장" 표시
- 판정 버튼 방식이다(09:30 자동 판정 없음). 지난 날짜도 고를 수 있다(분봉 약 1년 보관)
- **7번(장기 하락 추세)** 은 `longDownTrend(closes, price)` 한 곳(주식 분석 블록에 있고 판정 카드·쉬운 해석이 같이 쓴다). 기준(사용자 결정): 가격 < 60일선 **그리고** 60일선 < 20거래일 전 60일선. 80거래일 미만이면 null(판단 안 함). 판정 때 종목마다 판정 날짜까지 6개월 일봉을 받아 그날 기준으로 본다. 1~5번 신호를 덮지 않고 "⚠ 7번 접근 금지"를 함께 붙인다
- 종목명은 일봉 조회(`fetchStockName` → `action=daily`)에서 받는다. `quote`(현재가)에는 이름 칸이 없어 코드가 온다
- **오늘 판단 줄(`opAdvice`)** — 종목마다 마지막 과거 검증 요약(`btSum`, 키 `btSummary`)으로 신호를 믿어도 되는지 한 줄로 쓴다(2026-11-23 사용자 "실제 매매 판단을 돕는 도구가 목적"). 효과 없다고 나온 🟢·🔴는 색을 빼고 흐리게(`dim`), 7번은 그날·다음 날 중 더 크게 갈린 쪽 숫자를 붙인다. "사라·팔라"는 쓰지 않는다. 요약은 중지하지 않고 끝난 실행만 저장하고(`saveBtSummary`), 판정 결과(`opDone`)를 다시 받지 않고 다시 그린다
- **종목 뉴스·위험 경고** — 판정할 때 종목마다 판정일 기준 3일 구글 뉴스(`fetchOpNews`, 이름을 따옴표로 검색)를 분봉과 함께 받아 5건을 접어 두고, 제목에 `OP_RISK`(유상증자·감자·거래정지·관리종목·상장폐지·횡령·배임·소송) 말이 있으면 종목 이름 옆에 빨간 표시. 이름이 흔하면 다른 회사 기사가 섞일 수 있어 제목을 함께 보여준다
- **주식 분석 카드와는 합치지 않고 연결만 한다**(한 종목 깊게 vs 여러 종목 비교, 해외는 분봉 없음, 5초 갱신 vs 하루 1회). 칩·결과 종목명 → `analyzeHolding(code)`(보유종목 표와 같은 함수)로 주식 분석 조회, 주식 분석 → "☆ 관심종목 추가"(`toggleWatchFromStock`, 이름은 마지막 전체 조회의 `lastStockKR`). 별 표시는 `renderWatch()`가 `renderStockWatchBtn()`까지 불러 맞춘다
- `renderStockWatchBtn()`은 초기화 때 `onMarketChange()`에서 불린다. `watchStocks`가 뒤 블록에 선언돼 있어 `lastStockKR`이 없으면 먼저 돌아가야 한다(TDZ)

### 전날 판정 요약 (`action=opBrief`, `lib/op-brief.js`)

봇(투자팀·실루페)이 아침에 읽는 서버 판정. 대시보드 판정은 버튼식이라 누르지 않은 날은 기록이 없어서 서버가 직접 계산한다.

- 판정은 화면과 같은 `op-judge.js`. 화면 `judgeOpen`과 같게: 09:30 분봉이 비면 10:30으로 다시(`openMinutes` = 화면 `fetchOpenMinutes`), 7번은 판정 날짜까지 183일 일봉. 판정 계산을 고치면 `op-judge.js` 한 곳만 고친다(`tests/op-judge.test.js`가 옮기기 전 화면 판정과 같은지 본다)
- 전 거래일·그 전 거래일은 코스피 지수 일봉(`getIndex`)에서 오늘(KST) 이전 마지막 두 날. `HOLIDAYS`가 필요 없다
- 관심종목은 KV `dash_watchStocks`(대시보드가 `/api/sync?key=watchStocks`로 올림). 병합하지 않고 마지막에 저장한 기기 목록이 이긴다. 열 때 서버 목록이 다르면 `opSrv`에 "서버 목록과 다름"만 표시(`watchCheckServer`, 스크립트 맨 끝)
- 날짜별 KV `dash_op_YYYYMMDD` 캐시: 전 종목이 성공한 날만 저장(KIS 실패·빈 일봉이 섞이면 저장 안 함 — 실패를 빈 결과로 저장하지 않는다는 `getMinutes`와 같은 이유). `flat`이 다르면 다시 계산, 관심종목이 늘면 새 종목만 계산해 합친다. 7번용 일봉은 종목당 1번
- 응답은 HTTP 200 + `status`(`ok`/`partial`/`kis_fail`/`no_market`/`no_watch`/`no_store`), 토큰 틀림만 401. "사라·팔라"는 쓰지 않는다
- KV 저장은 Upstash에 JSON 배열 명령을 본문으로 보낸다(`kvCmd`). `kvSet`은 값을 URL 경로에 넣는 토큰용
- `module.exports.config={maxDuration:60}` — CommonJS에서 Vercel이 읽는지는 검증 필요(fluid compute면 기본 300초)
- **투자 의견 한 줄(`opinions`)** — 판정과 따로 KV `dash_fm_YYYYMM`을 이번 달부터 6달(`FM_BRIEF_MONTHS`) 읽어 종목마다 지금 유효한 가장 최근 의견 한 줄(`fmBrief`: 방향·확신·요지·다시 볼 날)과 판정 대기 수를 붙인다. 판정이 안 되는 status(no_watch·kis_fail 등)에도 붙고, 읽기 실패는 `opinions.error`만(status 그대로). 다시 볼 날이 작성 뒤 6달을 넘는 의견은 아침 요약에서 빠진다
- **읽기 전용 토큰** `DASH_READ_TOKEN`(`lib/dash-auth.js`): `READ_ACTIONS`(opBrief·balance·trades·realized)만 허용, 나머지 동작과 `/api/sync`는 403. 허용 목록이라 새 action은 기본 거부. 단위 테스트 `tests/dash-auth.test.js`

### 매매 기록·투자 의견 서버 (`api/journal.js`, 1단계)

설계안 `bot/reports/20261203-dashboard-journal-design.md`. 원본은 서버 KV(투자팀은 브라우저가 없어 localStorage에 닿지 못함). 매매 기록 카드는 2단계(`### 매매 기록·복기 카드`), 투자 의견 카드는 3단계(`### 투자 의견 카드`).

- `GET ?kind=fills|pos|month` → `{data, updatedAt}`, `GET ?kind=opinion[&ym=YYYYMM]` → 그 달 의견(기본 이번 달 KST)
- `POST ?kind=fills {fills:[{acct,date,code,name,side,qty,amt}]}` — 같은 날·계좌·종목·매수/매도는 한 줄로 합치고(평균가 = 금액 합 ÷ 수량 합) 같은 id를 덮어쓴다. 계좌는 이름표만(6자리 넘는 숫자열은 거부)
- `POST ?kind=pos {op?, item, rev}`·`?kind=month {ym, nextFix, rev}` — 항목마다 `rev`. 보낸 `rev`가 서버와 다르면 409 + `current`(조용히 덮어쓰지 않음). 매매 건 삭제는 `op:"delete"` 툼스톤뿐
- `POST ?kind=opinion {opinion}` 같은 id면 고쳐 쓰기, `{op:"status", id, status}`·`{op:"judge", id, judge}`는 그 칸만. 의견은 지우지 않고 `status:"무효"`로 끈다. "기간 지남"은 저장하지 않고 화면이 다시 볼 날로 계산
- 의견 검사(`validateOpinion`, 걸리면 400 + `errors`): 필수 칸, 근거마다 출처·날짜, 요지 80자, 정해진 낱말(방향·기간·확신·상태), 지시 문장. 지시 낱말 목록은 `DIRECTIVE_RULES` 한 곳이고 요지·근거 내용·반대 의견·비용 메모·사후 판정 메모를 본다. "사라지다"·"팔라듐"처럼 다른 뜻은 뒤 글자로 뺀다
- 실제 삭제 없음: `DELETE`는 405, 모르는 `op`는 400. 저장값이 깨져 있으면 덮어쓰지 않고 500
- 본문 200KB 넘으면 413. 오류 메시지에 본문을 넣지 않는다
- 작성자 `by`는 토큰 단계로 서버가 붙인다(전체 = 주인, journal = 투자팀)
- 같은 KV 값을 두 쪽이 동시에 쓰면 읽고-고쳐-쓰기 사이에 한쪽이 사라질 수 있다(Upstash REST라 트랜잭션 없음). rev 검사는 같은 항목만 막는다
- **매매 기록 토큰** `DASH_JOURNAL_TOKEN`: `JOURNAL_ACTIONS`(읽기 4가지 + `daily`)와 `/api/journal` 읽기·쓰기만. `/api/sync`와 나머지 kis 동작은 403. 읽기 전용 토큰은 journal도 403. 전체·읽기 토큰과 같은 값이면 journal 단계는 꺼진다. sync·journal 범위는 `SCOPE` 객체로 넘겨 `?action=journal` 같은 이름 흉내가 통하지 않는다. 단위 테스트 `tests/journal-core.test.js`, 토큰 표는 `tests/dash-auth.test.js`

### 매매 기록·복기 카드 (`/* ===== 매매 기록·복기 ===== */` + `journal-calc.js`, 2단계)

재무부 "내 계좌 현황" 바로 아래 카드. 원본은 서버(`/api/journal`), 계산은 `journal-calc.js`(단위 테스트 `tests/journal-calc.test.js`). 표시만 하고 주문과 연결 없음.

- **체결에서 가져오기**(`jrImport`) — 내 계좌 현황에서 불러온 `lastTrades`를 같은 날·계좌·종목·매수/매도로 먼저 합쳐(500줄씩 나눠 보낼 때 같은 id가 갈리면 뒤가 앞을 덮어씀) `POST kind=fills`. 추가 KIS 호출 없음. 처음 한 번은 내 계좌 현황 기간을 첫 매수일부터로 넓혀 불러와야 건이 바르게 묶인다
- **매매 건 묶기**(`jrGroup`) — 계좌+종목마다 날짜 순(같은 날은 매수 먼저)으로 수량을 더하고 빼서 0→0이면 끝난 건, 남으면 보유 중. 일부만 판 것은 그 건 안의 "부분 청산" 줄. 건 id = `계좌|코드|첫 매수일`
  - 조회 범위 앞부터 들고 있던 몫은 잔고 수량에 맞춰 "시작 기록 없음"(id `계좌|코드|~첫 체결일`, 체결이 없으면 `~`), 평균가를 몰라 손익은 계산하지 않는다
  - 잔고를 받았는데 체결로 센 남은 수량과 다르면 "수량 안 맞음" + 흐리게. 잔고를 안 받았으면 검사하지 않는다
  - 손익은 실현손익 공식 그대로(`acctFee`, 거래세 0.2%·ETF 면제). 보유 중 건의 평가손익은 잔고 값
- **기록 붙이기**(`jrMatch`) — 같은 id, 아니면 시작 모름 건 ← 같은 계좌·종목의 그 이전 날짜 기록, `~날짜` 기록 ← 그 날을 품은 건. 붙을 곳 없는 기록은 "연결 안 된 기록"에 지우지 않고 보인다(잔고 받기 전에는 체결 없는 보유 종목 기록이 여기 잠깐 보임)
- **적기** — 기간·가설·손절가/목표가(비우면 null = 정하지 않음)·규칙 지킴·실수 종류(`JR_MISTAKES` 고정 7개 + 쉼표로 그 밖)·교훈. "저장"을 눌러야 `POST kind=pos`. 409(투자팀이 먼저 고침)면 서버 내용을 보여주고 입력칸은 그대로 두며, 한 번 더 저장하면 그 rev로 덮는다(조용히 덮지 않음). 월별 메모도 같은 방식
- **기간 "장기"** 는 손실 차단 "장기" 체크(`lossGuard.long`)와 같은 뜻. 한쪽만 있으면 "손실 차단 '장기' 체크 안 됨" 표시만 하고 고치지 않는다(설정은 한 곳)
- **보유 중 최대 손실/이익**(`jrCalcExc`) — 버튼을 누르면 일봉(`action=daily`)을 첫 매수일~청산일(보유 중이면 오늘) 받아 최저 저가·최고 고가를 평균 매수가와 비교. 끝난 건은 기록 `excursion`에 저장해 다시 안 받고, 보유 중 건은 날마다 바뀌어 메모리에만. 일봉은 수정주가라 액면분할 전 매수가와 어긋날 수 있다
- **월별 복기**(`jrMonthly`) — 그 달에 판(부분 청산 포함) 건마다 1건, 이익·손해는 그 달 매도 손익 합의 부호, 손익 모르는 건은 합계에서 뺀다. 가장 많은 실수는 그 건들 기록의 실수 종류. 손으로 적는 칸은 "다음 달 고칠 것"뿐
- 페이지를 열 때 한 번 조용히 받는다(`jrLoad(true)`, 스크립트 맨 끝). 잔고·체결을 다시 받으면(`loadTrades`·`refreshToday`)·날이 바뀌면·복원하면 다시 그린다
- **투자팀 파일 옮기기** — `node scripts/journal-migrate.js <파일> [--env <비밀 파일>] [--apply]`(환경변수 또는 비밀 파일의 `DASH_URL`·`DASH_JOURNAL_TOKEN`·`VERCEL_BYPASS`). `VERCEL_BYPASS`가 있으면 `x-vercel-protection-bypass` 헤더를 붙인다(값은 찍지 않음). 200 + 기대한 JSON이 아니면(보호 화면·리디렉션·400) 상태 코드와 이유로 실패를 보이고 멈춘다(리디렉션은 따라가지 않음). 올린 뒤 서버를 다시 읽어 개수를 보여 준다. 연결 부분 테스트는 `tests/journal-migrate-cli.test.js`. 기본은 미리보기. 서버에 이미 있는 기록은 덮어쓰지 않아 다시 실행해도 안전, 지우는 요청 없음. 예외: 1단계 시험 메모(2026-12 "시험", `TEST_MEMO`)만 파일 값(없으면 빈 값)으로 고쳐 쓴다. 바꾸기 규칙은 `lib/journal-migrate.js` 맨 위, 테스트는 `tests/journal-migrate.test.js`(가짜 표)

### 투자 의견 카드 (`/* ===== 투자 의견 (펀드매니저) ===== */` + `fm-calc.js`, 3단계)

투자연구소 시초가 판정 카드 바로 아래. 원본은 서버(`/api/journal?kind=opinion`, 달별 `dash_fm_YYYYMM`), 투자팀이 써서 올린다. 화면은 보여주기만 하고 의견 내용은 고치지 않는다. 주문과 연결 없음, "사라·팔라"·종목 추천 문구를 만들지 않는다.

- 카드 맨 위 "투자 판단과 책임은 주인에게 있음. 이 의견은 주문하지 않음". 종목·상태(유효/판정 대기/기간 지남/무효)·작성 달(1·3·6·12개월) 거르기
- 받기: 열 때 한 번 조용히(`fmLoad(true)`, 스크립트 맨 끝) 이번 달부터 12달(`FM_LOAD_MONTHS`)을 달마다 GET. 실패하면 사본(`fmCache`)을 보여 준다
- 상태는 `fm-calc.js` 한 곳: "기간 지남" = 유효 의견인데 오늘 > 다시 볼 날(저장하지 않음), "판정 대기" = 판정 없음·무효 아님·오늘 ≥ 다시 볼 날
- 줄 = 방향 색 점(긍정 초록·중립 회색·부정 빨강) + 종목·확신·상태 + 요지 + 다시 볼 날. 누르면 근거 | 반대 의견을 같은 크기로 나란히(휴대폰은 위아래), 아래 다시 볼 조건·확인 못 한 것·비용 메모·사후 판정·이어진 매매
- **사후 판정만 화면에서 적을 수 있다**(`op=judge`). 보내기 전에 서버와 같은 검사(`JournalCore.checkJudge` — 지시 문장)를 거쳐 걸리면 보내지 않는다. `lib/journal-core.js`를 못 불렀으면 서버 검사만 남는다. 서버가 `by`를 마지막 저장한 쪽으로 바꾼다
- **확신 정도별 성적표**(`fmScore`) — 맞음 ÷ (맞음 + 틀림), 판단 불가는 따로, 판정 30건(`FM_MIN_N`) 미만 흐리게. 받아 온 12달만 센다
- **다른 카드에 한 줄**(`fmLinkHtml`: 방향·확신·요지, 누르면 이 카드로 이동해 펼침) — 시초가 판정 줄(`opRowHtml`), 주식 분석(`renderStockWatchBtn` → `stockFm`). 보유종목 표 종목 칸(통합 행 제외)은 이름 칸이 길어지지 않게 작은 표시만(`fmMarkHtml`: 방향 색 점 + 확신 첫 글자 `fmMarkText`) 두고, 올리기·누르기로 한 줄 말풍선(`fmTipShow`, 표가 가로 스크롤 칸 안이라 body에 고정 위치), 말풍선 링크·두 번째 누르기로 이 카드로 이동. 종목마다 지금 유효한 가장 최근 의견(`fmCurrent`)
- **의견 → 매매 → 복기** — 매매 기록 "적기"의 "연결 의견"에 같은 종목이고 보유 기간[첫 매수일, 청산일(보유 중이면 오늘)]과 의견 유효 기간[작성일, 다시 볼 날]이 겹치는 의견을 후보로 보여 준다(`fmCandidates`). 자동 연결은 하지 않고 고른 것만 `opinionIds`로 저장. 건 줄에 "의견 n개 연결", 자세히에 연결 의견, 매매 기록 머리에 "판정 대기 의견 n건", 월별 복기 아래에 의견 연결 매매 vs 연결 없는 매매 손익(`fmLinkStats`, 판 몫이 있고 손익 아는 건만)
- 초기화 순서: 앞 블록(보유종목·시초가 판정·주식 분석)의 함수가 `fmLinkHtml`을 부르므로 `fmData`는 `var`이고, 매매 기록 블록보다 앞에 둔다. 매매 기록(`jrLast`)을 읽는 렌더는 스크립트 맨 끝 이후에만 돈다. 의견이 바뀌면 `fmRenderAll()`이 이어진 카드를 모두 다시 그린다(날 바뀜·복원 포함)

### 시초가 판정 백테스트 (`/* ===== 시초가 판정 백테스트 (과거 검증) ===== */`)

시초가 판정 카드의 "과거 검증" 접는 칸. 관심종목을 기간(1·3·6·12개월) 동안 날마다 판정해 **09:30 매수 → 그날 종가 매도** 수익률(비용 차감)을 규칙별로 모은다(사용자 결정).

- 판정은 화면과 같은 `opJudge`·`opFlatPct`, 하루 계산은 `btDay`, 집계는 `btStats`(건수·평균·중앙값·승률·이후 움직임). "모든 날" 기준선과 차이를 같이 보여준다. 30건 미만은 흐리게(`BT_MIN_N`)
- **매도 시점 선택(`btSell`)** — 그날 종가(`ret`)와 다음 거래일 종가(`retN`)를 둘 다 계산해 두고, 선택을 바꾸면 다시 받지 않고 `btLast`로 다시 그린다(`btKey`를 `btStats`가 읽음). 결론 칸 아래 `btSellCompare`가 🟢·🔴·모든 날의 두 시점 평균을 나란히 보여준다. 다음 거래일이 오늘이면 종가 확정 전이라 `retN`은 비운다
- **시초가 손절(`retS`)** — 09:30 가격이 시초가 이상인 날만, 09:30 뒤 1분봉 **종가**가 처음 시초가 아래로 가면 그 봉 종가에 판다(안 걸리면 그날 종가, 그날 안에서만). 일봉 저가 ≥ 시초가면 걸릴 수 없어 분봉을 받지 않고, 받을 때는 2시간(120봉)씩 받다 걸리면 멈춘다(`btStopScan`). 결과(가격·0)만 IndexedDB `bts1_<코드>_<날짜>`에 저장하므로 **손절 기준을 바꾸면 접두사를 바꿀 것**. 🔴 날(시초가 아래)은 이 보기에서 빠진다. 2026-11-23 관심종목 10개·1년 결과 효과 없음(🟢 −0.27% 대 평소 −0.25%)이라 오늘 판단 줄에는 넣지 않는다. 시험 변형은 이것이 마지막(사용자 확인). 일봉 `open`·`low`는 이것 때문에 `getDaily`에 추가됨
- **수정주가 어긋남(`BT_ADJ`)** — 일봉은 수정주가(`FID_ORG_ADJ_PRC=0`), 분봉은 원래 가격이라 액면분할·병합 전 날은 어긋난다. 09:30 가격↔그날 종가, 그날 종가↔다음 날 종가가 30%(가격 제한폭) 넘게 다르면 그 값은 뺀다
- 호출: 종목마다 일봉 1회(거래일·종가, 7번용으로 기간+183일), 거래일마다 분봉 1회(200ms 간격). 분봉은 IndexedDB(`dashDB` 저장소 `h`)에 `bt_<코드>_<날짜>`로 저장해 다시 실행하면 새 날짜만 받는다. **판정 결과가 아니라 분봉을 저장**하므로 "변동 없음" 기준을 바꿔도 캐시가 틀리지 않는다. 오늘은 넣지 않는다
- 7번은 그날 **이전** 종가까지로 계산하고 가격은 09:30 가격(미래 정보 차단)
- **손절·목표 먼저 닿은 쪽(`btRace`, 2026-12-03)** — 켜면(`brOn`) 09:30 가격에서 손절가(−stop%)·목표가(+stop%×rr) 중 먼저 닿은 쪽을 09:30 뒤 1분봉 순서로 센다(그날 안에서만). 계산은 순수 함수 `btRace`·`btRaceRet`·`btBreakeven`·`btRaceStats`, 단위 테스트는 `node tests/bt-race.test.js`
  - 봉 시가가 이미 손절가 아래(목표가 위)면 그쪽이 먼저. 시가가 둘 사이인데 한 봉에서 둘 다 닿으면 "같은 분봉 둘 다"로 따로 세고 승률에서 뺀다. 실제 승률 = 목표 먼저 ÷ (목표 먼저 + 손절 먼저)
  - 손익분기 승률 = 손절 손실 ÷ (목표 이익 + 손절 손실), 둘 다 이 칸의 수수료·거래세(설정값, 거래세는 "원문 확인 필요") 뺀 값
  - 손절가 건너뜀(봉 시가 < 손절가)은 그 시가에 판 것으로 보고 원인을 추정한다(`btSkipCause`: 하한가 근처 → 15:20 뒤 → 직전 체결과 2분 이상 빔(VI) → 그 밖의 갭). VI·상하한가 발동은 분봉에 없어 모두 추정
  - 분봉은 2시간 묶음으로 IndexedDB `btm_<코드>_<날짜>_<끝시각>`에 저장해 손절·목표를 바꿔도 다시 받지 않는다. 일봉 고가·저가가 둘 다 안 닿으면 받지 않는다(그래서 `getDaily`에 `high` 추가). 손절·목표를 바꾸면 다시 실행해야 하고, 비용만 바꾸면 바로 다시 그린다
- 이 캐시는 localStorage가 아니라 백업·복원에 들어가지 않는다(다시 받으면 되는 데이터)
- **화면 맨 위는 쉬운 결론 문장**(`btVerdicts`), 숫자 표는 "자세히 보기"로 접는다(사용자 지적: 표만으로는 주린이가 뭘 하라는 건지 모름). 기준: 🟢(3·5번 합침)·🔴(2·4번 합침)는 모든 날 평균과 `BT_EDGE`(0.3%p) 이상 차이, 1번은 이후 움직임이 모든 날의 `BT_CALM`(80%) 이하, 7번은 걸린 날 − 안 걸린 날 ≤ −0.3%p. 30건 미만이면 "아직 판단 이름". 기준 숫자는 블록 위쪽 상수 한 곳
  - 결론은 **세 갈래**(맞음 ✅ / 차이 없음 ➖ / 반대로 나옴 ❌)로 쓴다. 두 갈래로 쓰면 반대 결과가 "차이 없음"으로 숨는다(2026-11-19 실사용에서 7번이 반대로 나왔는데 "차이 없음"으로 표시됨)
  - 🟢 ✅는 평소보다 나을 **뿐 아니라 평균이 이익**일 때만. 덜 잃었을 뿐이면 ➖ "평소보다는 나았지만 그래도 손해"
  - 7번이 반대로 나와도 "무시하라"고 쓰지 않고 기간·종목을 늘려 다시 확인하라고 쓴다(큰 손실을 피하는 경고라서)

### 마감 전 후보 (`/* ===== 마감 전 후보 (7대 기술 6번) ===== */`)

"7대 기술" 6번(미리 고르고 마감 직전 매수)의 후보를 KIS 종목조건검색으로 받는다. 걸러내기는 한국투자 HTS [0110]에 저장한 조건("마감전 후보")이 하고, 대시보드는 보여주기만 한다. 조건 내용과 HTS 설정 주의점은 `대시보드-프로젝트-정리.md` 3절 `KIS_HTS_ID` 항목.

- 등락률 순위 API(`action=rank`)는 1회 30건·다음 장 없음이라 3~8% 종목이 대부분 잘려 쓰지 않는다(실측). `rank`는 프록시에 남아 있다
- 결과 칸 단위(실측): `cap` 억 원, `volRate`(=`chgrate2`) 전일 거래량 대비율 % → 화면엔 ÷100 "배". 거래량 비율 큰 순으로 정렬
- 조건당 100건 한도(`CC_LIMIT`). 100건이면 "일부 빠졌을 수 있음" 경고. 장중 14:50 전·장 마감 후에는 시각 경고
- 7번(장기 하락)은 후보마다 일봉이 필요해 여기서 보지 않는다. ☆로 관심종목에 넣으면 시초가 판정에서 붙는다
- ☆/★는 `renderWatch()`가 `renderCondRows()`까지 불러 맞춘다. 판정 블록이 이 블록보다 앞이라 `condRows`는 **`var`**로 선언했다(초기 `renderWatch()` 때 TDZ 방지)

### 계좌 손실 차단 표시 (`/* ===== 계좌 손실 차단 표시 ===== */` + `loss-guard.js`)

내 계좌 현황 맨 위 띠(`lgBand`)와 시초가 판정 카드 머리 칩(`lgChip`), 한도에 닿으면 화면 맨 위(모든 탭) 주황 띠(`lgTop`, 문구는 `lgTopText` — '⏸ 새 매매 보류 표시: …'). **표시만 하고 주문은 막지 않는다**, "사라·팔라"는 쓰지 않는다.

- 기준은 실현손익만(평가손익 제외). 오늘·이번 주(월요일부터)·이번 달 손실 = 그 기간 순손익 합이 음수일 때의 크기(이익 난 날과 상쇄). 연속 손실 = 순손익이 음수인 매도일이 최근부터 몇 번(매도 없는 날 — 매수 수수료만 있는 날 포함 — 은 건너뛰되 월 합에는 넣음, 0원·이익인 매도일에서 끊김). 받은 기간 처음부터 전부 손실이면 "n번 이상". 달을 넘겨 이어지는 손절을 세려고 종목별 행은 3달 전 다음 날부터 받는다(`lgFetchFrom`, `LG_STREAK_MONTHS`). 이 3달치는 화면을 열 때 한 번(토큰 있을 때, 스크립트 맨 끝)과 그 뒤 10분(`LG_CODE_GAP_MS`, 메모리 `lgCodeAt`) 간격으로만 `codeFrom`을 붙여 받는다(1분 자동 갱신마다 받지 않음). 실제 기록 시험은 `tests/loss-guard.test.js`
- 단계: 끔(한도 전부 비어 있음, 칩 숨김) / 여유 / 근접(한도의 70% `LG_NEAR`, 주황 "한 번 더 확인") / 도달(빨강 "오늘은 그만, 새 매매 보류"). 오늘 조회하지 않았으면 띠·칩을 회색으로 하고 마지막 조회 시각을 쓴다
- % 단위 한도의 분모는 손익 요약 총수익률과 같은 순투입(`renderPnl`이 `lgBase`에 넣음). 불러오기 전에는 "계산 전"
- 장기 보유: 보유종목 표 종목 칸의 "장기" 체크(종목코드 단위) → 모든 계산에서 뺀다(같은 종목 단타도 빠짐). 해제는 설정 칸의 목록 ×에서도 된다. 특정 종목을 코드에 넣지 않는다
- 실현손익에 수수료·세금이 이미 빠져 있는지 KIS 문서로 확인되지 않아 설정 칸 "실현손익에 비용(수수료·세금) 포함됨"(기본 켬)을 뒀다. 끄면 수수료·세금을 한 번 더 뺀다
- 데이터: `fetchRealizedRange`가 `codeFrom`(= 이번 달 1일과 이번 주 월요일 중 이른 날, `lgFetchFrom`)을 붙여 부르면 서버가 종목별 행(`byCode`, TTTC8715R)을 함께 준다. 종목별 조회가 한 계좌라도 실패하면 저장하지 않고 이전 값에 "조회 실패" 표시(손실이 작게 보이지 않게)
- 날이 바뀌면 `applyNewDay()`, 복원하면 `reloadAll()`이 다시 그린다. 봇이 읽는 서버 동작은 없다(2차)

### 보유종목 표 (`renderHoldings`)

- 가격 칸은 한 칸에 3단: 매입가 (본전가) / 현재가 (증감/손익률) / 목표가 (+X%). 평가금액 칸은 2단: 매입금 / 평가금액 (평가손익)
- 금액 자릿수를 행 사이에 세로로 맞추기 위해 `.pricecell` CSS grid(금액 열 + 괄호 열)를 쓰고, 괄호 열 폭을 표 전체에서 가장 긴 값에 맞춰 `--dw`(가격)·`--dw2`(평가금액) 변수(ch 단위)로 고정한다. 머리글·합계도 같은 격자를 써야 정렬이 유지된다
- ch는 칸 자신의 글꼴로 재므로 `.pricecell`은 보통 굵기로 두고 통합 행·머리글·합계의 금액만 굵게 한다
- 같은 종목을 2개 이상 계좌에 보유하면 통합 행(`mergeHoldings`)을 붙인다. 합계에서는 통합 행을 제외한다
- 종목 칸의 "장기" 체크는 손실 차단 표시용(`lgLongHtml`). 통합 행에는 두지 않는다
- 합계 줄의 가격 칸 값은 목표가 × 수량 합계("목표 평가")이고, 전체 수익률은 "합계" 글자 옆에 표시한다
- 1분 자동 갱신: "자동 갱신(1분)"(`trAuto`)이 켜져 있고 장중(KST 평일 09:00~15:30, `HOLIDAYS`의 공휴일과 12/31 연말 휴장 제외, `LATE_OPEN`(수능일 등 거래소가 해마다 발표 — 직접 추가)에 있는 날은 그 시간만큼 늦춤 — `marketState`)일 때 `refreshToday()`가 잔고·오늘 체결·실현손익을 다시 받아 `showHoldings()`로 표 전체를 다시 그린다. 불러오기(`loadTrades`) 후 장중이면 자동으로 켜진다
- 수수료율은 계좌명으로 정한다(`acctFee`: "우대" 0.0016%, 그 외 0.015%). 목표수익률은 입력칸 `hTarget`
- 추가 매수 칸: 현재가로 n주를 더 살 때의 새 매입가·본전가·필요 금액(`addBuyHtml`). 가정용이라 저장하지 않고 메모리 `addBuyQty`(키 `htKey`)에만 두어 자동 갱신 재렌더에도 유지된다. 입력칸 옆 "≈현재가 n주"(`addBuyNeed`)는 새 매입가가 현재가와 1천원(`ADD_BUY_GAP`) 미만이 되는 최소 수량이다. 현재가로 사면 매입가는 현재가에 수렴할 뿐 같아지지 않으므로 이 기준을 쓴다. 필요 금액이 그 계좌 예수금(`acctCash`: `lastBal.summary`의 `cashD2||cash`)보다 많으면 적색, 잔고를 아직 못 받았으면 색을 바꾸지 않는다

### api/kis.js — action 기반 단일 엔드포인트

`?action=` 쿼리로 분기하는 핸들러 하나다(`module.exports = async function handler`).

- `price`(기본, `?symbol=`) → `getFull()`: 현재가+종목명+일봉+재무/ETF를 **토큰 1개로 한 번에** 반환. 주식 분석 조회용
- `quote` → 경량 현재가. 실시간 폴링용
- `daily` / `finance` → 개별 조회
- `minute` → 1분봉(`date` YYYYMMDD 기본 오늘, `hour` HHMMSS 기본 093000, `count` 기본 31·최대 120). 주식일별분봉조회 `FHKST03010230` 1회 호출, **실전계좌 전용**(mock이면 안내 문구). 칸 이름은 공식 문서에 없어 2026-11-18 실측으로 확정. 과거 데이터 포함이라 전날 봉이 섞여 와서 요청 날짜만 남긴다. KIS가 천천히 불러도 가끔 "호출 후처리(MCI전송) 오류"(`rt_cd`≠"0")를 줘서 0.5초·1초 쉬고 두 번 더 부르고, 그래도 실패면 `error`(+`kisFail`)로 돌려준다. **실패를 빈 분봉으로 넘기지 말 것** — 판정은 "분봉 없음"으로 속고 백테스트는 빈 날을 저장해 버린다(백테스트는 빈 기록을 믿지 않고 다시 받는다)
- `rank` → 등락률 순위(`market` 0000/0001/1001, `rate1`·`rate2` 범위). 1회 30건·다음 장 없음(실측)이라 지금은 화면에서 쓰지 않음
- `cond` / `condResult`(`seq`) → 종목조건검색 목록·결과(조건당 100건). `KIS_HTS_ID` 환경변수 필요. 결과 0건이면 KIS가 `MCA05918`(종목코드 오류)을 주는데 빈 목록으로 바꾼다
- `balance` → 계좌 전체 잔고 통합. 종목코드 불필요
- `trades` → 기간 체결내역(`from`/`to`, 기본 3개월). 오래된 기간은 tr_id가 다르다(`tradeTrId`)
- `realized` → 기간별 일별 실현손익(기본 6개월). `codeFrom`(YYYYMMDD)을 주면 그날부터 `to`까지 종목별 행 `byCode`(기간별매매손익현황조회 `TTTC8715R`, 날짜·종목별 합산)와 `byCodeFrom`·`byCodeErrors`를 더 준다. 실전계좌에서만(모의 tr_id 미확인). 종목별 조회는 계좌마다 600ms 간격
- `index` → 지수 일봉(`code`, 기본 `0001` 코스피)
- `macro` → 한국은행 ECOS 금리·환율(`ECOS_KEY` 필요, KIS 토큰 불필요)
- `news` → Google 뉴스 RSS 검색(`q`, `limit` 최대 30)
- `opBrief` → 관심종목 전 거래일·그 전 거래일 시초가 판정과 비교 문장 + 유효한 투자 의견 한 줄(`opinions`)(`### 전날 판정 요약`). 주문 동작은 없다

종목코드는 영문이 섞인 6자리(`/^[0-9A-Z]{6}$/`, 예: `0117V0`)까지 허용한다.

**접근 토큰**: Vercel에 `DASH_TOKEN`을 설정하면 `x-dash-token` 헤더가 같은 요청만 통과한다(`lib/dash-auth.js` `rejectByAuth`, 미설정이면 전부 통과). `DASH_READ_TOKEN`과 같으면 읽기 동작만, `DASH_JOURNAL_TOKEN`과 같으면 읽기 동작·일봉·`/api/journal`만 통과. 프론트는 `dashToken`을 저장해 `kisFetch()`가 헤더로 붙인다. 쿼리스트링으로 받지 않는다.

토큰은 **앱키별로** 2단 캐시(프로세스 메모리 `tokenCaches` + Vercel KV). KV에는 `{token, exp}` JSON으로 만료 시각까지 넣어, 다른 인스턴스가 읽어도 남은 수명만큼만 메모리에 둔다(예전 형식인 토큰 문자열은 5분만). KIS 토큰은 24h 유효하므로 매 호출 발급하면 안 된다. KV 미설정 시에도 메모리 캐시로 동작한다.

계좌는 `KIS_ACCT{1..4}_NO/APPKEY/APPSECRET/NAME` 환경변수로 최대 4개까지 자동 인식한다(`acctConfigs`). **KIS는 계좌마다 API 키가 다르므로** 계좌별 키가 필수이고, 시세 조회용 `KIS_APPKEY`와는 별개다. 잔고·체결·실현손익 조회는 KIS 초당 호출 제한 때문에 계좌 간 600ms 지연이 들어 있고, 잔고는 제한 감지 시 1초 후 1회 재시도한다(`getBalance`). 여기에 계좌를 더 추가하거나 병렬화하면 rate limit에 걸린다.

서버는 UTC라 기본 조회 기간의 "오늘"은 `kstNow()`로 한국 날짜를 쓴다(`today`·`monthsAgo`·`tradeTrId`).

`KIS_ENV=mock`이면 모의투자 서버(BASE URL과 계좌 계열 `tr_id`가 함께 바뀜).

### 중복 주의 지점

같은 개념이 여러 곳에 다른 방식으로 구현되어 있으므로 한쪽만 고치지 말 것:

- **실현손익 공식** — 매도 실수령 − 매수 원가(매수 수수료 포함) = `(price*(1-fee-tax) - avg*(1+fee))*qty`. `holdGainHtml`·`mergedGainHtml`(예상이익), `coPnl`(목표 현금), `calcSwitch`(손절 후 재매수 확정 손익)가 같은 기준이다
  - 매매 기록의 매매 건 손익(`jrSellPnl`, `journal-calc.js`)도 같은 공식이다. 평균가는 이동평균(매수 때만 바뀜)
- **본전가·목표가 공식** — `avg*(1+fee)/(1-fee-tax)` 형태가 `calcSwitch()`(손절 후 재매수), `renderHoldings()`(보유종목), `htTargetPrice()`·`holdGainHtml()`(목표 입력·예상이익), `addBuyHtml()`(추가 매수)에 각각 있다
- **월 총지출 공식** — 카드 반영액(체크분, `cardSums`) + 카드 외 정기지출 + 카드외 비정기. `renderExpAll()`(화면 합계)과 `monthTotals()`(추이 그래프)에 따로 있다. 카드 부분은 둘 다 `cardSums()`를 공유한다
- **수수료·세금 추정(`tradeCost`)** — 체결금액에는 비용이 빠져 있어 원금 역산에 더한다. 손익 요약(`renderPnl`, `renderTrades` 집계)과 자산 추이(`loadEquity`의 원금·과거 현금)가 같은 함수를 쓴다. 수수료율은 `acctFee`, 거래세 0.2%(ETF 면제)
- **예수금 기준** — 총자산·목표 현금·추가 매수·자산 추이 모두 D+2 정산 예수금(`cashD2||cash`)을 쓴다. 오늘 예수금(`dnca_tot_amt`)에는 아직 안 빠진 매수 대금이 남아 있다
- **총수익률 분모** — 손익 요약과 자산 추이 모두 순투입(입금 − 출금, 기록 없으면 역산 원금)
- **ETF 판별** — 프록시는 `per===0 && pbr===0`으로(`getFull`), 프론트는 종목명 키워드 배열 `ETF_KW`로(`isEtfName`) 판정한다

## 관련 문서

`대시보드-프로젝트-정리.md`에 기능 목록, Vercel 환경변수 전체, 구글 캘린더 연동 설정 방법(5-1), 미구현 아이디어가 정리되어 있다. 기능 변경 시 이 문서도 함께 갱신할지 확인할 것.
