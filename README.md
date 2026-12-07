# PDF Studio

로컬 중심 올인원 PDF 뷰어·편집기·OCR·AI 분석기 (React 19 + Vite 8 + TypeScript 7 + pdf.js 6).
설계 문서: [docs/DESIGN.md](docs/DESIGN.md)

## 실행

```bash
npm install          # postinstall이 pdf.js 자산(CMap·폰트·wasm)을 public/vendor로 복사
npm run fetch-assets # 한글 폰트(나눔고딕) + 로컬 OCR 모델(PP-OCRv5, 약 18 MB) 다운로드 (SHA-256 검증)
npm run dev          # http://localhost:5173
```

Node 22.13 이상이 필요합니다.

### 배포 시 헤더 (로컬 OCR 멀티스레드)

로컬 OCR의 WASM 멀티스레드는 `SharedArrayBuffer`가 필요해서, 페이지가 교차 출처 격리(`crossOriginIsolated`) 상태여야 합니다.
`npm run dev`·`npm run preview`는 아래 두 헤더를 자동으로 보냅니다. 정적 호스팅에 배포할 때는 서버 설정에 같은 헤더를 넣으세요.

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

헤더가 없거나 브라우저가 `credentialless`를 지원하지 않으면(Safari 등) OCR은 멈추지 않고 WASM 단일 스레드로 자동 전환됩니다(더 느릴 뿐 결과는 같음).
개발 중에 이 전환 경로를 확인하려면 주소 끝에 `?coi=off`를 붙이세요.

### API 키

AI 기능은 사용자의 API 키(BYOK)를 씁니다. 키는 앱 안의 **API 설정**(제목 표시줄)에서 입력합니다. 키는 브라우저 localStorage의 키 보관소(옵션: 탭을 닫으면 지워지는 sessionStorage)에만 저장됩니다.
코드·`.env`·문서 자동 저장(IndexedDB)·설정·대화 기록·콘솔·프록시 로그에는 남지 않습니다.

## 데스크톱 앱 (Windows, Tauri v2)

같은 코드로 설치형 데스크톱 앱을 만듭니다. 웹 빌드(`npm run build`)는 그대로 유지됩니다.

**준비물**
- Rust: `src-tauri/rust-toolchain.toml`이 1.100.1을 고정합니다. rustup이 있으면 처음 빌드할 때 자동으로 받습니다. 전역 기본 툴체인은 바뀌지 않습니다.
- Visual Studio Build Tools의 "C++를 사용한 데스크톱 개발"(MSVC·Windows SDK)
- WebView2 런타임: Windows 11에는 기본으로 있습니다. 없으면 설치 파일이 받아서 설치합니다.
- `npm run fetch-assets`: 한글 폰트와 OCR 모델이 없으면 데스크톱 빌드가 실패합니다(오프라인 번들 검사).

```bash
npm run desktop:dev    # 개발 실행 (Vite 개발 서버 + 네이티브 창, 코드 변경 즉시 반영)
npm run desktop:build  # 설치 파일 빌드 (처음엔 Rust 의존성 컴파일로 수 분)
npm run test:desktop   # 빌드한 실행 파일로 자동 검증 (42개 항목)
```

설치 파일: `src-tauri/target/release/bundle/nsis/PDF Studio_0.6.1_x64-setup.exe` (현재 사용자 설치, 관리자 권한 불필요).
설치하면 `.pdf` 파일의 "연결 프로그램"에 PDF Studio가 추가됩니다.

데스크톱 앱이 웹과 다른 점:
- 웹 URL PDF와 AI·Vision API 요청은 앱 내부(Rust)에서 직접 보냅니다. 그래서 프록시·CORS 설정이 필요 없고, API 설정의 "로컬 프록시 경유"는 무시됩니다.
- 연 파일의 경로를 기억합니다. Ctrl+S는 대화상자 없이 원본에 덮어씁니다.
- 앱이 켜져 있을 때 다른 PDF를 열면 새 창이 아니라 기존 창의 새 탭으로 열립니다.
- 폰트·CMap·OCR 모델·WASM·수식(KaTeX) 글꼴이 모두 설치본에 들어 있어 인터넷 없이 동작합니다.
- 탭 단축키가 일반 문서 앱과 같습니다(아래 표).

## 단축키

자주 쓰는 키입니다. 전체 목록은 [docs/DESIGN.md §11](docs/DESIGN.md#11-단축키)에 있습니다.

| 기능 | 웹 | 데스크톱 |
|---|---|---|
| 탭 닫기 | Alt+W | Ctrl+W |
| 다음 / 이전 탭 | — | Ctrl+Tab / Ctrl+Shift+Tab |
| 탭 직접 전환 (9 = 마지막) | Alt+1~9 | Ctrl+1~9 |
| 100% / 너비 맞춤 | Ctrl+1 / Ctrl+2 | Ctrl+Shift+1 / Ctrl+Shift+2 |
| 페이지 맞춤 | Ctrl+0 | Ctrl+0 |
| 발표 시작 | F5 · Ctrl+L | F5 · Ctrl+L |
| 임시 손 도구 | Space 누르는 동안 | Space 누르는 동안 |

데스크톱에서도 Alt+W·Alt+1~9와 Ctrl+Shift+1/2가 그대로 동작합니다.
**발표 중**: → ↓ PageDown Space Enter·클릭·휠로 다음 쪽, ← ↑ PageUp Backspace·우클릭으로 이전 쪽, Home/End, 숫자 + Enter로 그 쪽, L 레이저 포인터, B 검은 화면, W 흰 화면, Esc 종료.

## 스크립트

| 명령 | 설명 |
|---|---|
| `npm run dev` | 개발 서버 (+ `/api/proxy-pdf`, `/api/proxy` 로컬 프록시) |
| `npm run build` | 타입 체크 후 프로덕션 빌드 (`dist/`) |
| `npm run preview` | 빌드 결과 실행 (프록시 포함, http://localhost:4173) |
| `npm run typecheck` | 앱·서버 TypeScript strict 검사 |
| `npm test` | 단위 테스트 (Vitest) |
| `npm run fixtures` | 검증용 PDF 생성 → `public/fixtures/` (300쪽 대용량, 글자 단위 텍스트 `char-split.pdf`, 한글 양식 `form-ko.pdf`, 스캔 흉내 `scan-photo.pdf`) |
| `npm run fetch-assets` | 외부 자산 다운로드 (SHA-256 검증): 한글 폰트 → `public/fonts/`, OCR 모델 → `public/models/ocr/`. 다시 받기: `npm run fetch-assets -- --force` |
| `npm run test:ocr` | 로컬 OCR 통합 검증 — 실제 모델로 한글·영문·회전 스캔 픽스처를 읽어 글자 오류율·줄 상자 정렬 측정표 출력 (모델·픽스처가 없으면 건너뜀) |
| `npm run mock:ai` | OpenAI 호환 모의 AI 서버 (http://localhost:8787/v1, 키는 `mock-key-`로 시작) — 스트리밍·취소·비용 확인을 실제 API 비용 없이 확인 |
| `npm run desktop:dev` | 데스크톱 앱 개발 실행 (`tauri dev`) |
| `npm run desktop:build` | 데스크톱 설치 파일 빌드 (`tauri build` → NSIS `*-setup.exe`) |
| `npm run test:desktop` | 빌드한 `pdf-studio.exe`를 실제로 띄워 자동 검증 — 오프라인 자산·CSP·로컬 OCR·SSE 무버퍼링·즉시 취소·키 비노출·URL PDF·Ctrl+S 덮어쓰기·단일 인스턴스·인쇄 머리글·닫기 확인·Space 임시 손·탭 단축키·발표 모드·KaTeX·ORT 번들(42개). 설치본이 켜져 있어도 데이터 폴더가 달라 따로 실행된다. `--keep`이면 결과 폴더(인쇄 PDF 등)를 남김. 먼저 `npm run fixtures` 필요 |

## 수동 검증 (Phase 1)

1. `npm run fixtures` 후 Ctrl+Shift+O → `http://localhost:5173/fixtures/large-300p.pdf`
2. 웹 PDF: Ctrl+Shift+O → `arxiv.org/abs/1706.03762` (PDF 주소로 자동 변환, 프록시로 다운로드)
3. 로컬 파일: Ctrl+O 또는 창에 끌어다 놓기

## 수동 검증 (Phase 2)

1. **페이지 구성** 탭 → **페이지 그리드**: 썸네일 드래그 재정렬, Ctrl/Shift 클릭 다중 선택 후 회전·복제·Delete, Ctrl+Z/Y
2. **워터마크**("대외비") · **페이지 번호** 적용 → 화면 미리보기 확인 → Ctrl+S 저장 → 저장한 파일을 다시 열어 Ctrl+F로 "대외비" 검색
3. 스크린샷을 복사한 뒤 페이지를 클릭하고 Ctrl+V → 이동·크기·회전 핸들 / 검색창에 포커스를 두고 Ctrl+V → 붙여넣기 되지 않아야 함
4. 홈 → **스냅샷**: 영역 드래그 → 복사·PNG 저장·이미지로 붙이기
5. 변환·OCR → **PDF → 이미지**(전체, ZIP) 진행 중 **취소** / **이미지 → PDF**
6. 페이지 그리드에 다른 PDF를 끌어다 놓아 병합 → **추출·분할**로 ZIP 저장

## 수동 검증 (Phase 3)

`npm run fetch-assets`(한글 폰트)와 `npm run fixtures` 후 Ctrl+Shift+O → `http://localhost:5173/fixtures/char-split.pdf`
(글자마다 따로 그려 pdf.js 텍스트가 글자 단위로 쪼개진 문서)

1. **한글 IME** — 편집 → **텍스트 박스**(T)로 클릭 → 한글로 "메모 첫 줄" 입력 중 Enter·Backspace·Esc를 눌러 본다. 조합만 확정·취소되고 상자는 닫히지 않아야 하며, 마지막 글자가 두 번 들어가지 않아야 한다. Enter = 줄바꿈, Ctrl+Enter = 확정. **메모**(N)와 **본문 수정**(E)도 같은 방식으로 확인
2. **스마트 본문 수정** — E → "Revenue grew by 12 percent…" 줄을 클릭 → 입력란이 **줄 전체**를 덮는지 확인(글자 하나가 아님). 표 줄의 "Item"/"Q1"/"Q2"는 각각 따로 잡혀야 함. 고친 뒤 Enter → 덮개 모서리 핸들을 끌어 크기 조정 → Ctrl+Z 한 번에 크기만 되돌아감
3. **자동 저장·복구** — 편집 후 1~2초 기다렸다가 새로고침(F5) → "저장하지 않은 작업 복구" → 복구. 편집과 선택이 그대로 돌아와야 함. 복구한 문서를 Ctrl+S로 저장해 다시 열면 편집이 들어 있어야 함
4. **미저장 표시** — 편집하면 탭 제목에 주황 점 → 모두 Ctrl+Z하면 점이 사라지고 → Ctrl+Y하면 다시 생김. 저장 후 편집 → 저장 시점까지 Undo하면 점이 사라짐
5. **주석** — 주석 탭: 텍스트를 드래그해 나온 메뉴로 형광펜·밑줄·취소선, 펜(P)으로 그린 뒤 지우개(Shift+E)로 획 한가운데를 지움, 사각형(R, Shift=정사각형)·화살표(A, Shift=45°), 메모(N)에 `**굵게**`·목록·링크 Markdown
6. **속성 바** — 객체를 선택해 색을 여러 번 바꾼 뒤 Ctrl+Z 한 번에 모두 되돌아가는지, Ctrl+D 복제, Ctrl+C → 다른 탭에서 Ctrl+V
7. **서명** — 보호·서명 → 전자서명 → 그리기 → 페이지에 배치 → 페이지 클릭. 다시 열면 보관함에 남아 있음. 도장(이름 2~4자)도 확인
8. **링크·메타데이터** — 편집 → 링크로 영역 드래그 → `example.com` 입력(https:// 자동). 보호·서명 → 메타데이터에서 작성자 변경
9. **저장** — Ctrl+S → 저장한 PDF를 다른 뷰어(브라우저·Acrobat)로 열어 한글 텍스트 박스·본문 수정 글자가 빠짐없이 보이는지, 메모·링크가 네이티브 주석으로 동작하는지 확인
10. **마스킹 차단** — (Phase 3 당시 동작. Phase 4부터는 막지 않고 실제로 제거해 저장한다 → 아래 Phase 4 2번)

## 수동 검증 (Phase 4)

`npm run fetch-assets`와 `npm run fixtures` 후 Ctrl+Shift+O로 픽스처를 연다.

1. **재편집 round-trip** — `char-split.pdf`에 형광펜·밑줄·펜·사각형·화살표·메모·링크를 만들고 Ctrl+S → 저장한 파일을 다시 연다(끌어다 놓기). 주석을 선택·이동·삭제할 수 있어야 하고 겹쳐 두 번 그려지지 않아야 함. 하나를 지우고 저장 → 다시 열면 그 주석이 없어야 함(고스트 없음). 같은 파일을 Chrome·Acrobat에서 열면 일반 PDF 주석으로 보여야 함
2. **영구 마스킹** — Ctrl+F로 "Quarterly" 검색 → **1쪽 결과만** 마스킹 → Ctrl+S → Leak Guard 창에 2쪽이 나와야 함 → [모두 마스킹하고 저장] → 알림에 "영구 마스킹 N쪽 적용". 저장본을 열어 Ctrl+F "Quarterly"가 0건, 다른 글자는 선택·검색됨, 작은 글자도 또렷함(250 DPI). 본문 수정(E) 후 속성 바 **원문 제거**를 켜고 저장하면 그 쪽의 원래 글자가 검색되지 않아야 함
3. **한글 양식** — `form-ko.pdf`: 이름·주소(여러 줄)에 한글, 약관 체크, 요금제 Pro, 지역 Busan, 2쪽(회전된 페이지) 메모 입력 → Ctrl+Z/Ctrl+Y → 저장 → Chrome 내장 뷰어와 Firefox(pdf.js)에서 한글 값이 보이는지 확인
4. **교차 엔진 /AP** — `npx vitest run src/services/export/crossEngine.test.ts` (PowerShell에서 `$env:PDFSTUDIO_DUMP_DIR="C:\temp\xengine"`을 먼저 설정하면 회전별 pdf.js | PDFium 비교 PNG가 생김)
5. **인쇄** — 위 2·3번 문서에서 Ctrl+P → 인쇄 미리보기에 마스킹·양식 값이 들어간 **최종 결과**가 나오고, 숨긴 주석은 빠지며, `form-ko.pdf` 2쪽은 가로 용지. "PDF로 저장" 기본 이름이 문서 이름. 브라우저 메뉴로 인쇄하면 안내 문구만 나옴
6. **압축** — `scan-photo.pdf`(10 MB) → 변환·OCR → **용량 압축** → 균형 → 압축 전·후 크기와 % 확인 → [새 탭에서 열기]로 화질 확인 → [저장…]. 무손실은 0%(원본 유지)와 안내, 최소 용량이 가장 작아야 함

## 수동 검증 (Phase 5)

`npm run fetch-assets`(OCR 모델)와 `npm run fixtures` 후 `npm run dev`. AI 확인용으로 다른 터미널에서 `npm run mock:ai`.

1. **로컬 OCR·진행률·폴백** — Ctrl+Shift+O → `http://localhost:5173/fixtures/scan-ko-en.pdf` → 변환·OCR → **OCR** → 로컬, 문서 전체 → 실행
   - 처음 한 번은 모델 받기 진행률이 보이고, 이어서 실행 공급자 준비와 쪽별 진행률이 나온다.
   - 패널의 실행 환경 표시("WebGPU" 또는 "WASM · 스레드 N개")를 확인한다.
   - `http://localhost:5173/?coi=off`로 다시 열어 같은 작업을 하면 (WebGPU가 없는 환경에서) "WASM · 스레드 1개"로 바뀌고 결과는 같아야 한다.
   - 실행 중 **취소**를 누르면 즉시 멈추고, 끝난 쪽 결과만 남아야 한다.
   - 측정표는 `npm run test:ocr`로 확인한다.
2. **Searchable PDF** — 위 OCR 뒤
   - Ctrl+F로 "정보보호팀"·"Quarterly"를 찾는다. 검색 강조가 스캔 글자 위에 정확히 겹쳐야 한다(3쪽 회전 페이지 포함).
   - 글자를 드래그해 복사·형광펜을 걸어 본다.
   - OCR 패널(또는 리본 변환·OCR)의 **검색 가능한 PDF로 저장** → 저장본을 Chrome·Acrobat에서 열어 Ctrl+F로 같은 단어를 찾는다.
3. **마스킹 후 OCR** — 1쪽 담당자 이름("김하늘")을 영역 마스킹한 뒤 그 쪽을 다시 OCR한다.
   - 패널 결과와 Ctrl+F에 "김하늘"이 없어야 한다.
   - 마스킹 **전에** OCR했던 경우에도 저장본에 이름이 없어야 한다. 다른 쪽에 같은 이름이 있으면 Leak Guard가 저장을 막는다.
4. **API 키 격리** — 제목 표시줄 **API 설정** → **공급자 추가** → Custom → Base URL `http://localhost:8787/v1`, 모델 `mock-1`, 전송 방식 **로컬 프록시 경유** → 키 `wrong-key-123` 저장 → **연결 테스트**
   - 오류 문구에 키가 `[REDACTED]`로 보여야 한다.
   - 키를 `mock-key-demo`로 바꾸면 "연결됨"이 나와야 한다.
   - 개발자 도구에서 확인: localStorage `pdfstudio.settings.v1`, IndexedDB `pdf-studio`, 콘솔, 개발 서버 로그에 키 문자열이 없어야 한다. 키는 `pdfstudio.apiKeys.v1`에만 있다.
5. **실시간 스트리밍·즉시 취소** — `large-300p.pdf` → AI 어시스턴트 → **페이지 요약**
   - 답이 한 조각씩 120 ms 간격으로 나타나야 한다(모아서 한 번에 나오면 실패).
   - **멈추기**를 누르면 즉시 "멈춤"이 표시되고, `mock:ai` 터미널에 "클라이언트가 끊음"이 찍혀야 한다.
6. **비용 보호** — **전체 요약**
   - 요청을 보내기 전에 계획 카드가 나와야 한다: 300쪽, 예상 입력 약 13만 토큰, Map-Reduce 청크 9개 + 합치기 = 10회 호출, 대량 호출 경고.
   - [취소]하면 `mock:ai`에 요청이 0건이어야 한다.
   - [실행] 뒤 **멈추기**를 누르면 동시에 나가던 2개 요청이 함께 끊기고, 새 요청이 없어야 한다.
7. **마스킹된 문맥** — 1쪽의 "Sample" 하나를 영역 마스킹 → AI → **페이지 요약**
   - 답변 아래에 "가린 자리 1곳은 보내지 않습니다…" 안내가 나와야 한다.
   - `http://localhost:8787/__last`(마지막 요청 본문)에 "Sample"이 없고 `***`만 있어야 한다.
8. **선택·영역 질문·메모** — 텍스트 드래그 → 메뉴 **AI 질문** / 스냅샷 → **AI에게 이 영역 질문** → 질문 입력 → 답변의 **메모로 붙이기** → 그 쪽 오른쪽 위에 보라색 AI 메모가 생겨야 한다.

실제 공급자(Gemini·OpenAI 등)로 확인할 때도 같은 순서다. 키 발급 링크는 API 설정의 각 공급자 항목에 있다.

## 수동 검증 (Phase 6)

`npm run fixtures` 후 `npm run desktop:build`. 자동 검증은 `npm run test:desktop`. 아래는 사람이 직접 확인할 부분이다.

1. **설치·파일 연결** — `src-tauri/target/release/bundle/nsis/PDF Studio_0.6.1_x64-setup.exe` 실행
   - 설치 후 탐색기에서 PDF를 오른쪽 클릭 → 연결 프로그램 → PDF Studio로 열면 탭으로 열려야 한다.
   - 기본 앱으로 지정하면 더블클릭으로도 열린다.
2. **단일 인스턴스** — 앱이 켜진 채로 탐색기에서 다른 PDF를 PDF Studio로 연다.
   - 새 창이 생기지 않고, 기존 창이 앞으로 나오며 새 탭이 추가돼야 한다.
   - 이미 열린 파일을 다시 열면 탭이 늘지 않고 그 탭으로 이동해야 한다.
3. **탐색기 드래그 앤 드롭·덮어쓰기** — 탐색기에서 PDF를 창에 끌어다 놓는다(끄는 동안 안내 덮개가 보여야 함).
   - 쪽을 회전하고 Ctrl+S → 대화상자 없이 "저장했습니다"가 나와야 한다.
   - 탐색기에서 파일 수정 시각이 바뀌어야 한다.
   - 파일을 잠그는 프로그램(Acrobat 등)이 같은 파일을 열어 둔 채 저장하면 "다른 프로그램이 파일을 사용 중" 안내가 나와야 한다(원본은 그대로).
4. **드롭 영역** — 페이지 구성 → 페이지 그리드에 다른 PDF를 끌어다 놓으면 병합돼야 한다. 변환·OCR → 이미지 → PDF 창에 PNG를 끌어다 놓으면 목록에 추가돼야 한다.
5. **완전 오프라인** — 네트워크를 끊는다(Wi-Fi 끄기).
   - `scan-ko-en.pdf`를 열어 로컬 OCR → 한글 결과가 나와야 한다.
   - 한글 텍스트 박스를 넣고 저장 → 다시 열어 글자가 보여야 한다(나눔고딕 내장).
   - CJK 문서가 깨지지 않아야 한다(CMap 내장).
6. **AI·URL (네이티브 HTTP)** — 네트워크를 다시 켜고, 다른 터미널에서 `npm run mock:ai`
   - API 설정 → 공급자 추가 → Custom: Base URL `http://localhost:8787/v1`, 모델 `mock-1`, 키 `mock-key-demo`로 연결 테스트를 한다. 전송 방식은 무엇이든 동작해야 한다.
   - 페이지 요약이 한 조각씩 나타나고, 멈추기를 누르면 즉시 멈춰야 한다.
   - Ctrl+Shift+O로 `arxiv.org/abs/1706.03762`를 열어 본다.
7. **인쇄** — Ctrl+P → 인쇄 미리보기에서 "머리글 및 바닥글"을 켜 두어도 날짜·`tauri.localhost` 주소가 찍히지 않아야 한다. "PDF로 저장"한 결과도 같다.
8. **닫기 확인** — 편집 후 저장하지 않고 창의 X를 누른다.
   - [저장하지 않고 닫기]/[취소] 확인창이 떠야 한다.
   - [취소]하면 그대로 남는다.
   - [저장하지 않고 닫기] 후 다시 실행하면 "저장하지 않은 작업 복구"가 떠야 한다.

## 수동 검증 (v0.6.1 폴리싱)

`npm run fixtures` 후 웹은 `npm run dev`, 데스크톱은 `npm run desktop:build`로 만든 앱에서 확인한다. 자동 검증은 `npm test`(Space·단축키·발표 조작·수식 단위 테스트)와 `npm run test:desktop`(실제 WebView2에서 아래 1~5번의 핵심을 확인)이다.

1. **Space 임시 손** — 긴 문서(`large-300p.pdf`)를 열고 펜(P)을 고른다.
   - 문서를 한 번 클릭한 뒤 Space를 **2초 이상 누르고 있는다**. 화면이 아래로 내려가지 않아야 하고, 커서는 손 모양, 리본의 손 버튼이 켜져야 한다.
   - 누른 채로 끌면 화면이 움직이고, 글자가 파랗게 선택되지 않아야 한다.
   - 떼면 펜 도구로 돌아와야 한다. 누른 채로 Alt+Tab 해서 다른 창으로 갔다 와도 펜이어야 한다.
   - 리본의 [확대] 버튼을 클릭한 직후 Space를 눌렀다 떼도 확대가 한 번 더 되지 않아야 한다.
   - 검색창(Ctrl+F)이나 메모 입력 중에는 Space가 그대로 띄어쓰기여야 한다.
2. **발표 모드** — 쪽에 형광펜·텍스트 박스를 넣고, 마스킹 하나와 워터마크를 걸고, 한 쪽을 회전한다. 줌 150%·양면 보기·오른쪽 패널을 켜 둔다.
   - 홈 탭 **[발표]**(또는 F5·Ctrl+L)를 누르면 전체 화면 검은 배경에 현재 쪽이 화면에 맞게 보여야 한다. 리본·탭·사이드바가 보이지 않아야 한다.
   - 주석·텍스트 박스·워터마크가 보이고, 마스킹 자리는 검게 채워져 있고, 회전한 쪽은 회전된 방향이어야 한다(저장본과 같음).
   - → / PageDown / Space / 클릭 / 휠 아래로 다음 쪽, ← / PageUp / 우클릭 / 휠 위로 이전 쪽, Home·End, `3` → Enter로 3쪽.
   - 마우스를 화면 아래로 옮기면 조작 막대가 나타난다.
   - L → 마우스를 움직이면 빨간 점과 꼬리가 보인다. B → 검은 화면, 다시 B → 원래 쪽. W → 흰 화면.
   - Esc → 전체 화면이 풀리고 줌 150%·양면 보기·오른쪽 패널·이전 도구가 그대로여야 한다. 마지막으로 본 쪽으로 이동해 있어야 한다.
   - (웹) 다시 발표를 시작한 뒤 F11처럼 브라우저 쪽에서 전체 화면을 빠져나오면 발표도 같이 끝나야 한다. 데스크톱은 `npm run test:desktop`이 앱 밖에서 창 전체 화면을 끄는 경우를 확인한다.
   - 직선 도구 단축키 L은 발표 밖에서는 그대로 직선 도구여야 한다.
3. **데스크톱 탭 단축키** — 데스크톱 앱에서 PDF를 3개 이상 연다.
   - Ctrl+Tab / Ctrl+Shift+Tab으로 다음·이전 탭(끝에서 처음으로 순환), Ctrl+1 첫 탭, Ctrl+9 마지막 탭, Ctrl+W 현재 탭 닫기.
   - Ctrl+Shift+1 → 100%, Ctrl+Shift+2 → 너비 맞춤. 탭 닫기·확대 버튼 툴팁에 데스크톱 조합이 보여야 한다.
   - 웹에서는 Alt+W·Alt+1~9·Ctrl+1/2가 그대로여야 한다.
4. **수식** — AI 어시스턴트(`npm run mock:ai` 또는 실제 공급자)에게 "이차방정식 근의 공식을 LaTeX로" 같은 질문을 하거나, 메모(N)에 아래를 붙여 넣는다.
   ```
   인라인 $E = mc^2$ 와 블록:
   $$\int_0^1 x^2\,dx = \frac{1}{3}$$
   ```
   - 인라인 수식은 문장 안에, 블록 수식은 가운데 정렬된 별도 줄로 보여야 한다. 코드 블록 안의 `$`는 그대로여야 한다.
   - 데스크톱 앱에서 네트워크를 끊고 같은 메모를 열어도 수식 글꼴이 깨지지 않아야 한다(설치본에 포함).
5. **OCR(번들 정리 후)** — 데스크톱 앱에서 `scan-ko-en.pdf` → 로컬 OCR → 한글 결과가 나와야 한다(ORT wasm은 `vendor/ort` 한 벌만 설치됨).
6. **새로 열기** — 제목 표시줄의 [+] → 메뉴가 탭 줄 아래로 완전히 보여야 하고(스크롤 막대 없음), 파일 열기·URL 열기가 동작해야 한다. 바깥 클릭·Esc로 닫힌다.

## 진행 상황

- [x] 1단계 설계
- [x] Phase 1 — 코어 뷰어, 리본 UI, 멀티 탭, URL 열기(프록시), Lazy Rendering, 줌/테마/검색, 사이드바
- [x] Phase 2 — 페이지 구성(그리드·재정렬·회전·삭제·복제·병합·분할), 워터마크·머리글·쪽 번호, Ctrl+V 이미지·스냅샷, PDF↔이미지, 저장 시 합성(한글 폰트)
- [x] Phase 3 — 스마트 본문 수정(문구 단위·덮개 크기 조정), 주석(텍스트 박스·메모·펜·도형·형광펜), 속성 바, 객체 복사·복제, 서명·도장 보관함, 링크, 메타데이터, 마스킹 표시, 한글 IME 안전, IndexedDB 자동 복구, 히스토리 기준 미저장 표시
- [x] Phase 4 — 네이티브 주석 /AP + 재편집 round-trip, 영구 마스킹(250 DPI 재구성·Leak Guard), 한글 AcroForm 입력·저장, pdf.js·PDFium 교차 엔진 테스트, 최종본 인쇄(Ctrl+P), 용량 줄이기(전·후 크기·%)
- [x] Phase 5 — 로컬 OCR(PP-OCRv5 · onnxruntime-web, WebGPU→WASM 자동 폴백) + Vision OCR, Searchable PDF(레드액션 이후 기준), AI 어시스턴트(BYOK · 실시간 SSE · 실행 전 비용 안내 · 즉시 취소 · 마스킹 반영 문맥)
- [x] Phase 6 — Tauri v2 설치형 데스크톱 앱(NSIS): 네이티브 HTTP(SSE 무버퍼링·즉시 취소·키 비노출), 경로 기억 Ctrl+S 덮어쓰기, 파일 연결 + 단일 인스턴스 새 탭, 완전 오프라인 번들(CSP·WASM·COOP/COEP 검증), 인쇄 머리글·바닥글 제거, 닫기 확인, 실행 파일 E2E 27개
- [x] v0.6.1 폴리싱 — Space 임시 손(스크롤·버튼 재클릭 없음), 발표 모드(최종본·전체 화면·레이저·화면 가림), 데스크톱 탭 단축키(Ctrl+W·Ctrl+Tab·Ctrl+1~9), KaTeX 수식(로컬 번들), ORT wasm 중복 제거, "새로 열기" 메뉴 수정, 설계 문서 동기화
