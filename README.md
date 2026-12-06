# PDF Studio

로컬 중심 올인원 PDF 뷰어·편집기·OCR·AI 분석기 (React 19 + Vite 8 + TypeScript 7 + pdf.js 6).
설계 문서: [docs/DESIGN.md](docs/DESIGN.md)

## 실행

```bash
npm install          # postinstall이 pdf.js 자산(CMap·폰트·wasm)을 public/vendor로 복사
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

## 수동 검증 (Phase 1)

1. `npm run fixtures` 후 Ctrl+Shift+O → `http://localhost:5173/fixtures/large-300p.pdf`
2. 웹 PDF: Ctrl+Shift+O → `arxiv.org/abs/1706.03762` (PDF 주소로 자동 변환, 프록시로 다운로드)
3. 로컬 파일: Ctrl+O 또는 창에 끌어다 놓기

## 진행 상황

- [x] 1단계 설계
- [x] Phase 1 — 코어 뷰어, 리본 UI, 멀티 탭, URL 열기(프록시), Lazy Rendering, 줌/테마/검색, 사이드바
- [ ] Phase 2 — 페이지 구성, 클립보드·스냅샷, PDF↔이미지 변환
- [ ] Phase 3 — 스마트 본문 수정, 주석, 서명, 마스킹, Undo/Redo, 자동 복구
- [ ] Phase 4 — pdf-lib 내보내기(한글 폰트, /AP, 레드액션 보안), 압축, 저장·인쇄
- [ ] Phase 5 — 로컬 OCR(onnxruntime-web) + Vision OCR, AI 어시스턴트
- [ ] Phase 6 — Tauri v2 데스크톱 앱 (선택)
