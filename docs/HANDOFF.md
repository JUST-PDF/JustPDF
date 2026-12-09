# 인수인계 (HANDOFF)

이 문서는 다음 작업자(사람이든 AI 에이전트든)가 JustPDF의 현재 상태를 빠르게 파악하도록 정리한 요약입니다.
자세한 설계와 결정 근거는 [DESIGN.md](DESIGN.md), 사람이 확인할 절차는 [MANUAL_TESTING.md](MANUAL_TESTING.md), 릴리스는 [RELEASING.md](RELEASING.md)를 보세요.

기준 시점: 2026-12-09 · 최신 릴리스 **v0.7.1** · 작업 브랜치 없이 `main` 하나만 사용 중

## 1. 한눈에

| 항목 | 내용 |
|---|---|
| 무엇 | 100% 로컬에서 동작하는 오픈소스 PDF 뷰어·편집기. 웹과 Windows 데스크톱 앱이 같은 코드 |
| 저장소 | <https://github.com/JUST-PDF/JustPDF> (공개, 기본 브랜치 `main`) |
| 웹 | <https://just-pdf.github.io/JustPDF/> — `main` push마다 자동 배포 |
| 설치 파일 | [Releases](https://github.com/JUST-PDF/JustPDF/releases/latest) — `JustPDF_<버전>_x64-setup.exe` + `SHA256SUMS.txt` |
| 라이선스 | Apache-2.0 (`LICENSE` · `NOTICE` · `THIRD_PARTY_NOTICES.md`) |
| 스택 | Vite 8 · React 19 · TypeScript strict · Tailwind v4 · Zustand · pdf.js · pdf-lib · onnxruntime-web(PP-OCRv5) / 데스크톱은 Tauri v2(Rust 1.100.1 고정) |
| 화면 언어 | 한국어 (영문 요약은 루트의 `README.en.md`) |

## 2. 지금 상태

- **v0.7.1 공개 완료.** 태그 `v0.7.1`은 `38b3d69`(8.3 짧은 경로 수정)를 가리키고, 릴리스 워크플로가 만든 초안을 사람이 확인한 뒤 공개했다.
- v0.7.1 이후 `main`에 들어간 것 (버전 변경 없음):
  - 공개 저장소 정비: README 헤더·배지·스크린샷(`docs/images/`), `README.en.md`, 이슈·PR 템플릿, `SECURITY.md`, `CONTRIBUTING.md`, 문서 일관성 정리
  - UI 문구 정리: 화면에 남아 있던 내부 개발 단계 표기(`Phase N`)와 옛 "예정" 안내를 실제 동작에 맞는 문구로 교체. 아직 쓰는 곳이 없는 "미구현 버튼" 표시는 `phase?: number` 대신 `unavailable?: boolean`(배지 "미지원", 안내 "아직 지원하지 않습니다")
- 원격 브랜치는 `main` 하나다. 기능 브랜치는 병합 후 로컬에서도 지운다.
- 검증 수치(이 시점): Vitest 74개 파일 774개, `cargo test` 84개, 데스크톱 E2E(`npm run test:desktop`) 89개 검사.

## 3. 코드 지도

| 위치 | 내용 |
|---|---|
| `src/app/` | 앱 조립, 명령·단축키 레지스트리(`commands.ts`·`shortcutRuntime`), 데스크톱 연동·E2E 훅(`app/desktop/`) |
| `src/features/` | 화면 단위: `ribbon` · `viewer`(검색 포함) · `sidebar` · `rightpanel`(AI·OCR 패널, 폭 조절) · `ai` · `ocr` · `annotations` · `organize` · `presentation` · `dialogs`(설정·CLI·MCP·압축·비밀번호 등) · `statusbar` · `titlebar` |
| `src/services/` | 기능 로직: `pdf`(pdf.js) · `export`(저장 합성·네이티브 주석·영구 마스킹·Leak Guard·압축) · `ocr` · `ai`(공급자·스트리밍·모델 목록) · `agents`(로컬 CLI 브리지·AI 편집 엔진·MCP 도구) · `search` · `persistence`(자동 복구) · `platform`(웹/데스크톱 어댑터) · `security`(키 보관소) |
| `src/store/` | Zustand 스토어(문서·UI·설정·AI 연결·OCR·편집·서명·AI 편집 제안) |
| `server/` | Vite 개발 서버 플러그인: 로컬 중계(`/api/proxy`·`/api/proxy-pdf`), 교차 출처 격리 헤더, 하위 경로·번들 정리 |
| `src-tauri/src/` | Rust: `commands/`(웹뷰가 부르는 명령) · `services/agents`(CLI 실행·Job 개체·탐지) · `services/mcp`(내장 MCP 서버) · `services/http.rs`(네이티브 HTTP·SSE) · 파일 입출력·권한 |
| `src-tauri/examples/mock_agent_cli.rs` | 실제 구독 없이 CLI 브리지를 검증하는 모의 CLI |
| `scripts/` | 자산 받기, 픽스처 생성, 데스크톱 빌드(경로 치환), 데스크톱 E2E, 릴리스 검사·본문, 모의 AI 서버 |
| `.github/workflows/` | `deploy-web.yml`(Pages) · `release-desktop.yml`(태그 → 설치 파일 초안 Release) |

## 4. 자주 쓰는 명령과 함정

```bash
npm install && npm run fetch-assets   # fetch-assets 필수 (한글 폰트·OCR 모델은 저장소에 없음)
npm run dev                           # 웹 http://localhost:5173
npm run desktop:dev                   # 데스크톱 개발 실행
npm run typecheck                     # ← tsc -p . 는 아무것도 검사하지 않는다
npx vitest run                        # scripts/*.test.mjs 포함
npm run build
cd src-tauri && cargo test --locked   # --lib 없이 (모의 CLI example을 함께 빌드). dist가 있어야 하므로 build 먼저
npm run release:check                 # 버전 일치 + 박힌 버전 검사
npm run desktop:build && npm run test:desktop   # 실제 exe E2E (먼저 npm run fixtures)
npm run mock:ai                       # 모의 OpenAI 호환 서버 (키는 mock-key-로 시작)
```

- **PowerShell 5.1은 `npm run … -- --tag`의 `--`를 지운다.** 태그 검사는 `$env:RELEASE_TAG='vX.Y.Z'`로 주는 편이 확실하다.
- **Git Bash**에서는 `/`로 시작하는 환경 변수 값이 Windows 경로로 바뀐다(`MSYS_NO_PATHCONV=1` 또는 PowerShell 사용).
- **Windows 8.3 짧은 경로**(`RUNNER~1` 등): 경로 비교는 `dunce::canonicalize`(Rust)나 `scripts/windows-paths.mjs`의 `samePath`(Node)로 한다.
- `npm run test:desktop`은 `JUSTPDF_DATA_DIR`로 데이터 폴더를 나눠 띄우므로, 설치본이 켜져 있어도 따로 실행된다. 설치본을 닫을 필요 없다.
- 프로세스를 띄워 검사하는 테스트는 CPU가 바쁠 때 5초를 넘길 수 있어 30초 제한을 둔다.

## 5. 지켜야 할 규칙

- **버전은 세 곳에만**: `package.json` · `src-tauri/Cargo.toml` · `src-tauri/tauri.conf.json`(+ 잠금 파일). 코드·설정·`.github`에 버전 문자열을 적지 않는다. README는 버전 배지(`badge/version-…`)와 버전이 박힌 설치 파일 이름을 쓰지 않는다. `release:check`가 잡는다(`docs/`는 검사 제외).
- **배포 바이너리에 빌드 PC 경로가 남지 않게** 반드시 `npm run desktop:build`로 빌드한다(`npx tauri build` 직접 호출 금지).
- **커밋에 넣지 않는 것**: `.claude/`, `.env`, 받은 자산(`public/fonts/*.ttf`·`public/models/`), 픽스처(`public/fixtures/`), `dist/`·`release-out/`, 실제 개인 문서·API 키·`C:\Users\…` 경로가 보이는 로그나 캡처. 커밋 작성자는 GitHub noreply 주소를 쓰는 공개용 계정이고, 프로젝트 파일에 개인 아이디를 적지 않는다.
- **흐름**: `main`에서 브랜치 → 커밋 → `main`에 `--no-ff` 병합 → `main`만 push → 로컬 브랜치 `git branch -d`. 병합·태그·push·릴리스 공개는 메인테이너 확인 뒤에 한다.
- **UI 문구**: 한국어, 일반 사용자 눈높이. 내부 단계명(`Phase N`)·개발 용어를 화면에 쓰지 않는다. 미구현 기능은 "아직 지원하지 않습니다". 코드 주석·테스트 설명·DESIGN의 과거 이력 표기는 그대로 둔다.
- **AI·MCP 안전 원칙**: AI는 메모리의 문서만 바꾸고 디스크 저장·영구 마스킹 확정 도구는 두지 않는다. AI·OCR·MCP로 나가는 글과 이미지는 항상 마스킹을 거친다.

## 6. 알려진 제약 · 남은 위험

- 설치 파일에 코드 서명이 없어 SmartScreen 경고가 뜬다.
- 웹 버전(GitHub Pages)은 COOP/COEP 헤더를 못 보내 로컬 OCR이 WASM 단일 스레드로 돈다(결과 같음, 느림).
- 암호가 걸린 PDF는 보기·검색·OCR·AI만 되고, 고친 내용 저장은 지원하지 않는다(`pdf_encrypted_unsupported`). 압축도 막혀 있다.
- 본문 수정은 PDF에 실제 글자가 있는 곳만 된다. 스캔본은 OCR 결과로 본문 수정을 하지 않는다(텍스트 박스로 덧쓰기 안내).
- Codex의 `unified_exec`는 끌 수 없어 읽기 전용 샌드박스·빈 작업 폴더로만 막는다.
- Antigravity CLI가 첫 출력 줄(대화 ID) 전에 멈추면 그 대화 기록을 지우지 못할 수 있다.
- 내장 MCP 서버는 상태 없는 JSON 응답만 지원한다(서버 → 클라이언트 SSE·세션 없음).
- 프로덕션 빌드에 500 kB 넘는 청크 경고가 있다(동작에는 영향 없음).
- GitHub 저장소의 **비공개 취약점 제보(Private vulnerability reporting)가 꺼져 있다.** `SECURITY.md`의 첫 제보 경로이므로 Settings → Code security에서 켜야 한다.

## 7. 다음 후보

- 비공개 취약점 제보 켜기(저장소 설정, 메인테이너 작업)
- 코드 서명 인증서 도입 → SmartScreen 경고 제거
- 암호가 걸린 PDF 저장(암호 해제 사본 또는 다시 암호화해 저장)
- 스캔본 본문 수정(OCR 결과를 글자 위치로 써서 덮어쓰기)
- 큰 청크 나누기(동적 import)
- 화면 영어 지원(지금은 한국어 전용)

## 8. 최근 이력

| 커밋 | 내용 |
|---|---|
| `53f4706` | AI UX 다듬기 — 패널 폭 조절 · 연결 상태 문구 · 로컬 CLI 찾기 · 모델 목록 드롭다운 |
| `673ee18` | Gemini CLI → Antigravity CLI(agy) — 도구 이중 잠금 · 대화 기록 정리 · 180 KB 사전 차단 |
| `87c961d` | 데스크톱 릴리스 자동화 — 태그 push로 설치 파일 · SHA-256 · Release 초안 |
| `5e91b5a` | 버전 0.7.1 |
| `38b3d69` | CI의 Windows 8.3 짧은 경로 대응 (태그 `v0.7.1`) |
| `d0a2664` | 공개 저장소 정비 병합 (README · 템플릿 · SECURITY · CONTRIBUTING) |
| (이 문서와 함께) | UI 문구 정리 — 내부 단계 표기·옛 예정 안내 제거 |

전체 단계별 이력은 README의 "개발 이력"과 DESIGN §16에 있다.
