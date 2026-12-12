// AI 비서실 대시보드 공개 설정.
// 여기에는 비밀값을 절대 넣지 않는다. GOOGLE_CLIENT_ID 는 공개되는 웹 클라이언트 ID 이고,
// RELAY_URL 은 릴레이 서버 주소일 뿐이다. RELAY_SHARED_KEY 같은 키는 넣지 말 것.
window.AI_OFFICE_CONFIG = {
  // Google Cloud → 사용자 인증 정보 → OAuth 클라이언트 ID (웹 애플리케이션)
  GOOGLE_CLIENT_ID: "654534542626-brkrq4tqeno0616jojjgold3uucd7793.apps.googleusercontent.com",
  // Render 에 배포한 릴레이 서버 주소 (끝에 / 없이)
  RELAY_URL: "https://ai-office-relay-3t16.onrender.com",
};
