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
| `npm run fixtures` | 검증용 PDF 생성 → `public/fixtures/` |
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

## 진행 상황

- [x] 1단계 설계
- [x] Phase 1 — 코어 뷰어, 리본 UI, 멀티 탭, URL 열기(프록시), Lazy Rendering, 줌/테마/검색, 사이드바
- [x] Phase 2 — 페이지 구성(그리드·재정렬·회전·삭제·복제·병합·분할), 워터마크·머리글·쪽 번호, Ctrl+V 이미지·스냅샷, PDF↔이미지, 저장 시 합성(한글 폰트)
- [ ] Phase 3 — 스마트 본문 수정, 주석, 서명, 마스킹, Undo/Redo, 자동 복구
- [ ] Phase 4 — pdf-lib 내보내기(한글 폰트, /AP, 레드액션 보안), 압축, 저장·인쇄
- [ ] Phase 5 — 로컬 OCR(onnxruntime-web) + Vision OCR, AI 어시스턴트
- [ ] Phase 6 — Tauri v2 데스크톱 앱 (선택)
