# PDF Studio

로컬 중심 올인원 PDF 뷰어·편집기·OCR·AI 분석기 (React 19 + Vite 8 + TypeScript 7 + pdf.js 6).
설계 문서: [docs/DESIGN.md](docs/DESIGN.md)

## 실행

```bash
npm install          # postinstall이 pdf.js 자산(CMap·폰트·wasm)을 public/vendor로 복사
npm run fetch-assets # 한글 폰트(나눔고딕) 다운로드 — 한글 워터마크·머리글 저장에 필요
npm run dev          # http://localhost:5173
```

Node 22.13 이상이 필요합니다.

## 스크립트

| 명령 | 설명 |
|---|---|
| `npm run dev` | 개발 서버 (+ `/api/proxy-pdf`, `/api/proxy` 로컬 프록시) |
| `npm run build` | 타입 체크 후 프로덕션 빌드 (`dist/`) |
| `npm run preview` | 빌드 결과 실행 (프록시 포함, http://localhost:4173) |
| `npm run typecheck` | 앱·서버 TypeScript strict 검사 |
| `npm test` | 단위 테스트 (Vitest) |
| `npm run fixtures` | 검증용 PDF 생성 → `public/fixtures/` (300쪽 대용량, 글자 단위 텍스트 `char-split.pdf`, 한글 양식 `form-ko.pdf`, 스캔 흉내 `scan-photo.pdf`) |
| `npm run fetch-assets` | 한글 폰트 등 외부 자산 다운로드 (SHA-256 검증) → `public/fonts/` |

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

## 진행 상황

- [x] 1단계 설계
- [x] Phase 1 — 코어 뷰어, 리본 UI, 멀티 탭, URL 열기(프록시), Lazy Rendering, 줌/테마/검색, 사이드바
- [x] Phase 2 — 페이지 구성(그리드·재정렬·회전·삭제·복제·병합·분할), 워터마크·머리글·쪽 번호, Ctrl+V 이미지·스냅샷, PDF↔이미지, 저장 시 합성(한글 폰트)
- [x] Phase 3 — 스마트 본문 수정(문구 단위·덮개 크기 조정), 주석(텍스트 박스·메모·펜·도형·형광펜), 속성 바, 객체 복사·복제, 서명·도장 보관함, 링크, 메타데이터, 마스킹 표시, 한글 IME 안전, IndexedDB 자동 복구, 히스토리 기준 미저장 표시
- [x] Phase 4 — 네이티브 주석 /AP + 재편집 round-trip, 영구 마스킹(250 DPI 재구성·Leak Guard), 한글 AcroForm 입력·저장, pdf.js·PDFium 교차 엔진 테스트, 최종본 인쇄(Ctrl+P), 용량 줄이기(전·후 크기·%)
- [ ] Phase 5 — 로컬 OCR(onnxruntime-web) + Vision OCR, AI 어시스턴트
- [ ] Phase 6 — Tauri v2 데스크톱 앱 (선택)
