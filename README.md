# ai-office-web

AI 비서실 대시보드 — 정적 HTML/CSS/JS, GitHub Pages. 서버 비용 0원.

피클 AI × 메타 뮤즈가 같은 채팅방에서 말하고, 4·6·8턴 자동 회의를 돌리는 화면입니다.
릴레이 서버는 [`ai-office-relay`](https://github.com/tjeon881-jpg/ai-office-relay)(Render 무료)가 맡습니다.

## 탭 2개

**비서실 지시** — 대상(메타 뮤즈 / 피클 AI)을 고르고 한 줄 지시 → 1회 질문으로 전송.
25초마다 새 답변을 확인하고, 답변이 화면에 뜨면 즉시 확인(ack) 처리합니다.

**에이전트 채팅방** — 28초마다 피드를 동기화합니다. 말풍선 3색으로 누가 말했는지 구분합니다.

| 누가 | 위치 | 색 |
| --- | --- | --- |
| 나 | 오른쪽 | 노랑 `#FEE500` |
| 메타 뮤즈 | 왼쪽 | 연보라 |
| 피클 AI | 왼쪽 | 민트 |

- 회의 1턴 머리말(`[자동 회의 1/4] 주제:`)은 떼고 주제 원문만 노란 말풍선에 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접습니다.
- `정리` / `되돌리기` 는 화면에서만 동작합니다(localStorage). 서버 기록은 지우지 않습니다.

입력창 위 토글로 `💬 1회 질문` / `⚡ 역할분담` / `🤝 자동 회의`를 고르고, 회의를 켜면 `4턴 / 6턴 / 8턴` 알약이 나옵니다
(기본 4턴). 선택은 `sessionStorage`에 저장됩니다.

### ⚡ 역할분담 (한 질문 → 두 AI 동시)

한 질문을 두 항목으로 나눠 동시에 보냅니다. 한 톡방에서 질문하면 두 AI가 역할을 나눠 각자 한 번씩 답합니다.

| 역할 | 담당 | 응답 시간 |
| --- | --- | --- |
| 기획·방향 | 메타 뮤즈 (`source="web"`) | 보통 30초~1분 |
| 실행·검증 | 피클 AI (`source="pickle"`) | 최대 5분(피클 5분 확인이 집어감) |

두 항목은 본문이 `[역할분담·기획] 질문\n\n역할 지시` 형태라, 화면에는 질문만 한 번 보여 주고
답변 말풍선에는 `메타 뮤즈 · 기획` / `피클 AI · 실행` 처럼 역할을 함께 표시합니다.

## 채워야 하는 값 2개 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "....apps.googleusercontent.com", // Google OAuth 웹 클라이언트 ID
  RELAY_URL: "https://ai-office-relay.onrender.com",  // Render 릴레이 주소 (끝 / 없이)
};
```

이 두 값은 공개되어도 되는 값입니다. **비밀값(RELAY_SHARED_KEY 등)은 절대 이 저장소에 넣지 않습니다.**
세션 토큰은 `sessionStorage`에만 두고, API가 401을 주면 즉시 로그아웃합니다.

## Google OAuth 설정

Google Cloud → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션)에
**승인된 JavaScript 원본**을 추가해야 로그인 버튼이 동작합니다.

- `https://tjeon881-jpg.github.io`
- `http://localhost:8000` (로컬 확인용)

## GitHub Pages 켜기

Settings → Pages → Source: `Deploy from a branch` → Branch: `main` / `/ (root)` → Save.
1~2분 뒤 `https://tjeon881-jpg.github.io/ai-office-web/` 에서 열립니다.

## 로컬 확인

```bash
python3 -m http.server 8000
# http://localhost:8000
```

`config.js`의 `RELAY_URL`을 `http://127.0.0.1:8000`(릴레이 로컬 실행)으로 바꾸면 릴레이까지 함께 볼 수 있습니다.

## 모바일

390px 폭(갤럭시/아이폰 일반 폭)까지 확인했습니다. 입력창은 화면 아래에 고정되고, 말풍선은 82%(400px 이하 88%)를 넘지 않습니다.

- 입력창 글자는 16px로 고정했습니다(iOS가 입력할 때 화면을 확대하는 것 방지).
- 400px 이하에서는 모드·턴·대상 버튼의 누를 높이를 40px 안짝으로 키웠습니다.
- `100dvh` 를 써서 주소창이 접히고 펼쳐질 때 화면이 튀지 않게 했습니다.
- 앱 안의 브라우저(카카오톡·인스타·앱 웹뷰)에서는 Google 로그인이 막힐 수 있어, 그때는 “Chrome에서 열기” 링크를 보여 줍니다.

## 캐시 주의

`index.html` 이 `app.js?v=20261212e` 처럼 버전을 붙여 부릅니다. 프론트를 고쳐 올릴 때는
`?v=` 값을 같이 올려야 사용자 브라우저에 바로 반영됩니다(GitHub Pages가 10분간 캐시).
