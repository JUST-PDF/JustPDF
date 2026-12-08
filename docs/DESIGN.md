# JustPDF — 설계 문서 (v0.7.1)

> 로컬 중심 올인원 PDF 뷰어·편집기·OCR·AI 분석기
> Vite 로컬 웹앱과 Tauri v2 설치형 데스크톱 앱(Windows)을 같은 코드로 제공한다
> 작성일: 2026-12-06 · 최종 갱신: 2026-12-09 · 상태: **Phase 1~7 완료 + v0.6.1 폴리싱 + v0.6.2 단축키 사용자 지정 + 공개 정비(JustPDF, Apache-2.0) + 배포 정비(GitHub Pages)**(현황은 §16). §15 권장 기본값 1~4 승인, 추가 조건 3개는 §0 원칙 P1~P3로 반영
> 아래 §1~§15는 1단계 설계안을 바탕으로 하되, 구현하면서 바뀐 내용을 반영해 두었다. 단계별 확정 사항은 각 Phase 메모에 있다.

이 문서는 설명과 결정 사항을 담고, **핵심 계약(타입·인터페이스·좌표 변환)은 실제 컴파일되는 코드로 작성**해 두었다. 문서와 코드가 어긋나지 않도록 코드 파일이 단일 진실 공급원(Single Source of Truth)이다.

| 설계 산출물 (작성 완료) | 내용 |
|---|---|
| [src/types/annotations.ts](../src/types/annotations.ts) | 주석·수정 객체 10종 판별 유니온 |
| [src/types/document.ts](../src/types/document.ts) | 문서 모델(DocModel), 페이지, 워터마크, OCR 결과, 보기 상태 |
| [src/types/geometry.ts](../src/types/geometry.ts) | 좌표계 브랜드 타입(PdfRect/ViewportRect…), PageGeometry |
| [src/types/brand.ts](../src/types/brand.ts) · [errors.ts](../src/types/errors.ts) | ID 브랜드 타입, 에러 분류 |
| [src/lib/coords/](../src/lib/coords/viewport.ts) | 좌표 변환 순수 함수 (matrix · viewport · rect) |
| [src/services/platform/StorageAdapter.ts](../src/services/platform/StorageAdapter.ts) | 파일 I/O 추상화 |
| [src/services/platform/NetworkAdapter.ts](../src/services/platform/NetworkAdapter.ts) | 네트워크 추상화 + 에러 분류 |
| [src/store/contracts.ts](../src/store/contracts.ts) | Zustand 스토어 7개의 상태·액션 계약 |
| [src/lib/annotations/handlers.ts](../src/lib/annotations/handlers.ts) | 타입별 동작 레지스트리 계약 (완전성 강제) |
| [src/services/ocr/local/protocol.ts](../src/services/ocr/local/protocol.ts) | OCR Web Worker 메시지 프로토콜 |

### 설계 단계 검증 결과

- **TypeScript 7.0.2 strict** (`noUncheckedIndexedAccess`, `verbatimModuleSyntax` 포함) 타입 체크 통과.
- **단위 테스트 39개 통과** (Vitest 5.1): 회전 4종 모서리 대응, 왕복 변환, CropBox 오프셋, UserUnit, HiDPI 상한, 영역 렌더 역변환.
- **pdf.js 동등성 테스트 통과**: pdf-lib으로 만든 까다로운 페이지(/Rotate 90·270·180, CropBox 오프셋, UserUnit 2) × 추가 회전 4종 × 줌 4종 = 64개 조합에서 우리 행렬이 실제 pdfjs-dist 6.5 `PageViewport.transform`과 소수점 9자리까지 일치.
- **타입 수준 테스트** ([schema.typetest.ts](../src/types/__typetests__/schema.typetest.ts)): PdfRect/ViewportRect 혼용, PageId/AnnotationId 혼용, `line` 도형에 `rect` 지정 같은 실수가 컴파일 에러가 되는지 검사. 이 테스트로 실제 구멍을 하나 찾아 고쳤다. `intersects(pdfRect, viewportRect)`가 제네릭 추론(S = `'pdf' | 'viewport'`)으로 통과하던 문제로, 두 번째 인자에 `NoInfer<S>`를 적용했다.

---

## 0. 승인 시 확정된 설계 원칙 (필수 조건)

### P1. 작업 위치와 이력
- 구현은 사용자가 지정한 프로젝트 폴더의 git 저장소에서만 진행한다.
- **초기 커밋 = 설계 문서 + 계약 코드**(`docs/`, `src/types`, `src/lib`, `src/services/platform`, `src/services/ocr/local/protocol.ts`, `src/store/contracts.ts`). 구현 코드는 그 뒤에 Phase 단위로 커밋한다.
- 내려받는 자산(`public/fonts`, `public/models`)과 `node_modules`, 빌드 결과는 `.gitignore`로 제외한다.

### P2. 네이티브 PDF 주석은 Appearance Stream(`/AP`)을 반드시 직접 생성 (Phase 4)
하이브리드 저장에서 PDF 주석으로 기록하는 객체(형광펜·밑줄·취소선, 펜, 사각형·원·직선·화살표, 노트, 테두리 있는 링크)는 **뷰어가 외관을 다시 만들어 줄 것이라고 가정하지 않는다.** `/NeedAppearances`에도 의존하지 않는다.

| 주석 | PDF 하위 유형 | 필수 사전 항목 | `/AP /N` 내용 |
|---|---|---|---|
| 형광펜 | `/Highlight` | `/QuadPoints` `/C` `/CA` | 사각형 채움 + ExtGState `/BM /Multiply`, `/ca` |
| 밑줄·취소선 | `/Underline` `/StrikeOut` | `/QuadPoints` `/C` | 줄별 선분 |
| 펜 | `/Ink` | `/InkList` `/BS` `/C` | 폴리라인(둥근 끝·이음) |
| 사각형·원 | `/Square` `/Circle` | `/BS` `/C` `/IC` | 사각형 / 베지어 4개 근사 타원 |
| 직선·화살표 | `/Line` | `/L` `/LE` `/BS` | 선분 + 화살촉 삼각형 |
| 노트 | `/Text` (+ `/Popup`) | `/Contents` `/Name /Comment` | 말풍선 아이콘 |
| 링크 | `/Link` | `/A` (`/URI`·`/GoTo`) `/Border` | 테두리 표시일 때만 |

- 모든 주석에 공통으로 `/F 4`(Print: 인쇄에도 나옴), `/NM`, `/M`, `/Rect`를 넣는다.
- 외관은 Form XObject로 만든다. `/BBox`는 `/Rect`와 일치시키고 선 두께 여유를 포함한다. `/Resources`에는 투명도와 블렌드용 ExtGState를 넣는다.
- 외관 생성 함수는 타입별 순수 함수(`export/appearance/*.ts`)로 두고, 주석 객체에서 콘텐츠 스트림 문자열을 만든다. 단위 테스트 대상이다.
- **검증**:
  - ① 구조 테스트: 출력의 모든 주석이 비어 있지 않은 `/AP /N` 스트림을 갖고 `BBox`가 `Rect`를 포함하는지 확인한다.
  - ② 교차 엔진 렌더 테스트: pdf.js(Firefox 내장 뷰어 엔진)와 PDFium WASM 바인딩(Chrome·Edge 내장 뷰어 엔진)으로 렌더해서 주석마다 칠해진 픽셀의 위치와 색이 두 엔진에서 같은지 비교한다. PDFium 바인딩은 `@embedpdf/pdfium` 2.15.1(MIT)로 확정했다(Phase 4 구현 메모 참고).

### P3. 재편집 메타데이터 × 레드액션 보안 (Phase 4)
앱 재편집용 데이터(`/NM justpdf:*` 주석 + 앱 JSON)는 **원본 모델을 그대로 직렬화하지 않는다.** 반드시 `sanitizeForEmbed(model, redactions)` 정제 투영을 거친다.

1. **레드액션 객체는 적용 후 소멸한다.** 영역, `matchedText`, `source` 어느 것도 앱 데이터에 남기지 않는다(가림 상자는 래스터에 이미 구워져 있다).
2. **스마트 본문 수정의 `originalText`는 앱 데이터에 절대 기록하지 않는다**(`removeOriginal` 여부와 무관). 재편집에는 `originalRect`·`newText`·`style`·`maskColor`만 있으면 된다.
3. **레드액션 영역과 겹치는 객체는 제거한다**: 주석(형광펜 `selectedText`·`comment` 포함), 양식 필드 값, OCR 줄, 링크.
4. 레드액션이 적용된 페이지의 **`/Thumb`(내장 썸네일), `/PieceInfo`**를 제거한다. 문서의 **`/StructTreeRoot`**(태그 PDF의 `/ActualText`·`/Alt`에 원문이 남을 수 있음)도 제거하고 사용자에게 알린다.
5. **누출 검사기(Leak Guard)는 테스트뿐 아니라 실제 저장 경로에서도 실행한다.**
   - 비밀 문자열 집합: 레드액션 영역 아래의 텍스트 항목, OCR 줄, `matchedText`, 제거 대상 `originalText`를 모은다. NFC 정규화를 하고, 한글은 2자 이상, 그 외 문자는 4자 이상만 대상으로 한다(짧은 문자열의 오탐 방지).
   - 검사 대상 A: 출력 PDF를 pdf.js로 다시 열어 **전 페이지 텍스트 추출**한 결과. 서브셋 폰트로 인코딩된 텍스트는 바이트 검색으로 찾을 수 없어서 필요하다.
   - 검사 대상 B: **모든 간접 객체의 원시 바이트**. 스트림은 Flate 해제 후 검사하고, Info·XMP·주석 `/Contents`·`/T`·앱 JSON·양식 값·북마크 제목을 포함한다. 인코딩은 UTF-8, UTF-16BE(BOM), PDFDocEncoding/Latin-1, 16진 문자열 변형까지 본다.
   - 하나라도 발견되면 **저장을 중단**하고 발견 위치를 보여준다(예: "북마크 제목 1건, 메모 1건"). 사용자는 "해당 항목도 제거 후 저장" 또는 취소를 고른다.
- **자동 테스트 픽스처**: 비밀 문자열을 본문 텍스트, Info Title, XMP, 북마크 제목, 겹치는 형광펜의 `selectedText`, 영역 밖 메모, `removeOriginal` 본문 수정, 영역 아래 OCR 줄, 영역 아래 양식 값, 페이지 썸네일에 심어 둔다. 기대 결과는 다음과 같다.
  - 영역과 관련된 항목은 **출력 전체(전 스트림·메타데이터·앱 JSON) 기준 0건**이어야 한다.
  - 영역 밖에서 사용자가 직접 쓴 메모처럼 정책상 남는 항목은 Leak Guard가 **반드시 보고**해야 한다.

### P4. Phase 단위 Git 브랜치 (Phase 2부터)
- 각 Phase는 `phase-N/<주제>` 브랜치에서 작업한다. 앞 Phase는 `main`에 `--no-ff`로 병합하고 `vN-phaseN` 태그로 안정 체크포인트를 남긴 뒤 다음 브랜치를 만든다.
- 예: `phase-1/core-viewer` → `main` 병합 + `v0.1.0-phase1` → `phase-2/organize-clipboard`

### P5. Ctrl+V 이미지 붙여넣기 포커스 분기
- `<input>`, `<textarea>`, `contenteditable`에 포커스가 있으면(이벤트 대상 또는 `document.activeElement`) **아무것도 하지 않고** 브라우저 기본 붙여넣기를 둔다. 그 외에만 현재 보이는 페이지에 이미지 주석으로 넣는다.
- 판별은 순수 함수 `lib/dom/editable.ts`(구조적 타입, 단위 테스트)로 하고, 권한 팝업이 없는 `paste` 이벤트를 쓴다.

### P6. PDF→이미지 등 대용량 내보내기의 메모리 안전성
- **저장 위치를 먼저** 받는다(`StorageAdapter.saveStreaming`). File System Access API면 파일 스트림에 조각을 바로 쓰고, 아니면 조각마다 Blob으로 감싸 브라우저가 디스크로 내릴 수 있게 한다.
- **한 페이지씩 순차 처리**한다. 렌더 → 인코딩 → ZIP 스트림 기록 → 캔버스 즉시 해제(`width = height = 0`) → `page.cleanup()` 순서이고, 동시에 살아 있는 내보내기 캔버스는 최대 1개다.
- ZIP은 직접 구현한 **스트리밍 STORE 작성기**(`lib/zip/storeZipWriter.ts`)를 쓴다. jszip은 생성 전에 모든 파일이 메모리에 있어야 해서 수백 쪽 변환 시 메모리가 누적되기 때문이다. 호환성은 테스트에서 jszip으로 읽어 검증한다.
- **진행률 + 취소**를 제공한다. 취소하면 `AbortSignal` → pdf.js 렌더 취소 → 쓰기 스트림 `abort()`로 부분 파일을 폐기한다.
- 내보내기 렌더는 `intent: 'print'`로 한다. `requestAnimationFrame`을 쓰지 않아 창이 백그라운드여도 멈추지 않는다(측정: 숨김 상태 10쪽 14.8초 → 3.3초).
- 쪽 수 상한 대신 **페이지당 픽셀 상한**(40MP)을 둔다. 넘으면 해상도를 낮추고 그 사실을 알린다.

### 구현 중 확정한 변경 (Phase 2)
- **내보내기 파이프라인 일부를 앞당김**: 저장(Ctrl+S)·분할·스냅샷·PDF→이미지가 모두 "화면과 같은 결과"를 내려면 합성기가 필요하다. 그래서 `services/export/compile.ts`의 페이지 구조(재정렬·회전·삭제·복제·빈 페이지·병합), 이미지 주석, 워터마크, 머리글/바닥글을 Phase 2에서 구현했다. 네이티브 주석(/AP), 양식, 레드액션, GC, Leak Guard는 계획대로 Phase 4에서 한다.
- **한글 폰트를 나눔고딕으로**: Noto Sans KR은 가변 TTF 또는 CFF 기반 OTF로만 배포되어 fontkit 서브셋 위험이 있다. 정적 TrueType인 나눔고딕(OFL, google/fonts)을 `npm run fetch-assets`로 SHA-256을 검증해 받는다. 서브셋 임베딩 후 pdf.js로 텍스트를 추출해 일치하는지 테스트로 확인한다.
- **미리보기 = 내보내기 배치**: 워터마크·머리글 배치는 순수 함수(`lib/decorations/placements.ts`) 하나로 계산한다. 화면(SVG, 같은 폰트로 측정)과 PDF(pdf-lib)가 같은 결과를 쓴다.
- **원본 페이지 좌표계 격리**: pdf-lib은 그리기 전에 기존 콘텐츠를 `q/Q`로 감싸지만, 상속 속성(MediaBox·CropBox·Rotate·Resources)은 페이지에 복사하지 않는다. 재정렬로 부모가 바뀌어도 유지되도록 내보내기 전에 페이지에 직접 기록한다. "닫히지 않은 `cm`" 테스트로 검증했다.
- **페이지 삭제 확인창 제거**: 삭제는 Undo로 완전히 복원되므로 확인창 대신 "Ctrl+Z로 되돌리기" 안내를 띄운다.

### 구현 중 확정한 변경 (Phase 3)
**승인 조건 4가지의 구현**
- **조건 1 — 한글 IME**: 텍스트 박스·메모·본문 수정 입력은 모두 **비제어 입력**(`defaultValue`)이다. 조합 중에 React 상태를 갱신하지 않으므로 마지막 글자가 중복되지 않는다. Enter/Escape 판정은 순수 함수 `editorKeyAction`이 맡는다. `isComposing`, `keyCode 229`, `compositionstart~end` 구간이면 무시하고, `compositionend`는 한 틱 뒤에 해제한다(일부 브라우저가 조합 확정 Enter를 compositionend 직후에 보내기 때문). 브라우저에서 합성 이벤트로 Enter·Escape·Backspace·Ctrl+Enter 오작동이 없는 것과, "증"이 한 번만 들어가는 것을 확인했다.
- **조건 2 — 스마트 본문 수정**: `lib/text/textRuns.buildLineRuns`가 pdf.js 텍스트 항목을 같은 기준선과 인접 간격 기준으로 **문구 단위**로 묶는다. 열 간격이 큰 표는 열마다 따로 남는다. 덮개(`originalRect`)는 선택 핸들로 크기를 조정한다. **본문 수정 도구를 켠 채로도** 선택된 수정본의 덮개 핸들만 생성 레이어 위에 올라와 잡힌다(본체 클릭은 아래로 통과해 새 문구 편집). 검증용으로 `npm run fixtures`가 글자 단위로 쪼개진 `char-split.pdf`를 만든다(pdf.js 항목 103개 → 문구 8개).
- **조건 3 — 자동 저장**: 원본 PDF는 열 때 sha256 키로 **한 번만** 저장한다. 같은 파일이면 다시 쓰지 않는다. 남은 공간이 부족하면 건너뛰고, 복구할 때는 파일 핸들로 다시 읽는다. 이후 자동 저장은 **편집 상태 JSON만** 탭별 1.5초 debounce로 기록한다(측정: 객체 6개 세션 ≈ 2KB). 보기 변경(스크롤·줌)으로는 쓰지 않는다. 창이 숨겨질 때 대기 중인 저장을 바로 처리한다. `QuotaExceededError`는 한 번만 안내하고 자동 저장을 멈춘다.
- **조건 4 — 미저장 표시**: `savedHistoryTop`(마지막 저장 시점 Undo 스택 맨 위 항목의 **참조**)과 현재 맨 위를 비교한다. 편집 후 전부 Undo하면 점이 사라지고, Redo하면 다시 생긴다. 저장 중에 편집하면 저장 시작 시점을 기준으로 한다. coalesce로 합쳐진 항목은 새 객체가 되므로 저장 직후의 병합 편집도 미저장으로 잡힌다.

**주석 내보내기 범위 (Phase 3 → 4 분담)**
- Phase 3은 텍스트 박스·도형·펜·형광펜·이미지·서명·본문 수정을 **페이지 콘텐츠로 평탄화**해 저장한다. 화면 렌더러와 같은 기준선 공식과 줄바꿈 함수(`layoutLines`)를 쓴다. 형광펜과 마커는 Multiply 블렌드다. 이 객체들을 네이티브 주석(`/AP`)으로 쓰고 다시 열어 편집하는 round-trip은 Phase 4에서 한다.
- 예외적으로 **메모는 `/Text` + 직접 만든 `/AP` 아이콘**, **링크는 `/Link`**로 지금 네이티브로 쓴다. URI는 http/https/mailto만 허용한다. 문서 내부 이동은 대상 페이지가 내보내는 결과에 있을 때만 쓴다(분할 시 생략).
- **영구 마스킹**은 Phase 3에서 **표시만** 한다(검색 결과 일괄·텍스트 선택·영역). 적용되지 않은 마스킹이나 `removeOriginal` 본문 수정이 있으면 **저장을 막고** 이유를 안내한다. 검은 상자만 그려 저장하면 아래 글자가 남기 때문이다. 실제 제거는 §10.8 그대로 Phase 4에서 한다.
- **메타데이터**: 값을 바꾸면 Info 사전과 어긋나지 않도록 XMP 스트림을 함께 지운다. "모두 제거"는 Info·XMP 객체 자체를 삭제한다. pdf-lib은 참조가 끊긴 객체도 파일에 쓰므로 `context.delete`가 필요하다. 모든 간접 객체에 이전 작성자 문자열이 0건인지 테스트한다.
- 주석 목록 → Markdown 내보내기, 메모 Markdown 표시에서는 마스킹 대상 문자열(`matchedText`)과 본문 수정 원문(`originalText`)을 내보내지 않는다(P3의 사전 적용). 메모의 링크는 새 창으로만 열고(앱 화면 보호), 원격 이미지는 그리지 않는다(메모를 여는 것만으로 외부 요청이 나가지 않게).

**검증 중 발견해 고친 결함**
- **서브셋 폰트 글리프 소실 (Phase 2부터 잠복)**: @pdf-lib/fontkit의 TrueType 서브셋은 합계가 64KB 이하면 **짧은 loca 형식**(오프셋 ÷ 2)을 고른다. 나눔고딕은 긴 loca 형식이라 글리프 길이가 홀수일 수 있다. 홀수 오프셋을 2로 나누면 1바이트씩 어긋나 뒤 글리프가 모두 깨진다. 화면에는 빈칸으로 나오지만 ToUnicode 덕에 **텍스트 추출은 정상**이라 Phase 2의 추출 테스트로는 드러나지 않았다. `export/fontkitPatch.ts`가 서브셋 loca를 항상 긴 형식으로 고정한다(글리프당 +2바이트). `fonts.test.ts`는 임베딩된 서브셋의 **글리프 윤곽(SVG 경로)**을 원본과 비교한다. 한글 워터마크·머리글·쪽 번호 저장도 이 수정으로 함께 고쳐졌다.
- **복구한 세션 저장 시 편집 누락**: "Undo 기록 없음 = 원본 그대로"로 판정하던 `isPristine`이 복구한 탭을 원본으로 오인했다. 그 결과 원본 바이트를 저장하고 PDF→이미지 변환도 원본으로 했다. 탭에 `pristineBase`(히스토리 시작점이 방금 연 원본인가)를 두었다. 원본을 막 연 경우에만 true다.
- **글자 단위 PDF의 선택 사각형**: 조각 높이가 미세하게 달라(12/12.05pt) 중심 순 정렬에서 x 순서가 섞이면, 한 줄이 두 사각형으로 갈렸다. `mergeLineRects`는 이제 **줄을 먼저 묶고** 줄 안에서 왼쪽부터 합친다.
- **지우개**: 꼭짓점만 검사해서 단순화로 듬성해진 직선 구간 한가운데를 지울 수 없었다. 또 다른 곳을 지워도 같은 객체의 점 하나짜리 획이 사라졌다. 이제 **선분과 원의 교점**으로 자르고 필압을 보간한다. 빠른 드래그는 반지름 간격으로 보간하고, 렌더 시점 props가 아니라 스토어의 최신 획을 읽는다. 획이 다 지워져 객체가 사라지는 경우까지 드래그 한 번이 Undo 한 단계다.

**기타 결정**
- 객체 복사·붙여넣기: 객체는 앱 내부 저장소에 두고, OS 클립보드에는 `justpdf-objects:<uuid>` 표식 문자열만 쓴다. 다른 탭·페이지로 붙여넣을 수 있고, 다른 프로그램에 그대로 붙여도 무해하다. 입력란에 포커스가 있으면 가로채지 않는다(P5).
- 생성 도구 중 사각형·원·선·화살표·텍스트 박스·메모·링크·서명은 한 번 쓰면 선택 도구로 돌아간다. 펜·지우개·형광펜·마스킹·본문 수정은 유지된다. 같은 도구 버튼을 다시 누르거나 Esc를 누르면 선택 도구로 돌아간다. 상태 표시줄은 도구별 안내를 보여 준다.

### 구현 중 확정한 변경 (Phase 4)
**승인 조건 4가지의 구현**
- **조건 1 — 재편집 round-trip**: 형광펜(밑줄·취소선 포함)·펜·도형(사각형·타원·선·화살표)·메모·링크를 `/AP`가 있는 네이티브 주석으로 쓴다(`export/nativeAnnotations.ts`). 주석 사전에 `/NM justpdf:<id>`와 앱 데이터 `/JustPDF`(UTF-16BE JSON `{v, fp, a}`)를 넣고, 문서 Info에 `/JustPDFAnnotations`(개수)를 둔다. 다시 열면 `documents/roundtripImport.extractAppAnnotations`가 이 주석을 모델로 복원하고 렌더용 바이트에서는 떼어 낸다. 그래서 화면에는 앱 레이어 하나만 그려지고(**이중 렌더링 없음**), 지운 주석은 다음 저장에 쓰이지 않는다(**고스트 없음**). 지문 `fp`(Subtype·Rect·M·C·IC·Contents·QuadPoints·InkList·L·F)가 저장 당시와 다르면(다른 프로그램에서 수정) 복원하지 않고 일반 PDF 주석으로 둔 채 앱 데이터만 지운다. JSON이 깨졌거나 버전이 다를 때도 같은 폴백이다. 텍스트 박스·이미지·서명·본문 수정은 계속 페이지 콘텐츠로 평탄화한다.
- **조건 2 — 영구 마스킹**: 마스킹이나 '원문 제거'(본문 수정 속성 바의 토글)가 있는 페이지는 **250 DPI 비트맵**(페이지당 40MP 상한, 아주 큰 페이지는 최저 150 DPI)으로 다시 만든다. 가릴 영역은 픽셀 단계에서 칠하므로 아래 글자·벡터·이미지가 비트맵에 남지 않는다. 페이지 콘텐츠·리소스를 그 비트맵 하나로 바꾸고, 가린 영역과 겹치지 않는 글자만 보이지 않는 텍스트(Tr 3)로 다시 넣어 검색·복사를 유지한다. 겹치는 주석·양식·링크는 지우고, Info·XMP·북마크·워터마크·머리글의 비밀 문구는 `***`로 바꾼다. GC 뒤 **Leak Guard**가 남은 모든 객체(스트림은 Flate·LZW·ASCIIHex·ASCII85·RunLength 해제, UTF-16BE·16진·Latin-1 변형 포함)와 pdf.js 텍스트 추출을 검사한다. 비밀 문구가 본문의 다른 위치에 남아 있으면 **쓰지 않고** Leak Guard 대화상자(남은 쪽 목록 → [모두 마스킹하고 저장/인쇄/압축], Undo 한 단계)를 띄운다. 라틴 낱말 가운데가 잘린 마스킹은 잘린 낱말을 문구에서 뺀다(픽셀은 지움. "Quarterly R" → "Quarterly"). 한글은 낱말 경계가 없으므로 자르지 않는다. 저장 알림에 적용한 쪽 수와 정리한 항목 수를 보여 준다.
- **조건 3 — 호환성**: `export/crossEngine.test.ts`가 7종(형광펜·밑줄·취소선·펜·사각형·타원·선/화살표)과 테두리 링크·메모를 페이지 회전 0/90/180/270에서 pdf.js와 **PDFium**(`@embedpdf/pdfium` 2.15.1, MIT — Chrome PDF 엔진의 WASM 빌드, 테스트 전용 devDependency)으로 그린다. 주석마다 칠해진 픽셀의 위치(±2px 안에서 양방향 95% 이상 겹침)와 **핵심 색**(가장 진한 30% 픽셀의 평균, 차이 ≤ 24)을 비교한다. 평균 색 대신 핵심 색을 쓰는 이유는 가는 선 가장자리의 안티앨리어싱이 엔진마다 달라 평균이 흔들리기 때문이다(위치는 100% 일치). `JUSTPDF_DUMP_DIR`를 주면 두 엔진 결과를 나란히 붙인 PNG를 남긴다.
  - **AcroForm 한글 값**: 뷰어의 양식 레이어(`viewer/FormLayer.tsx`)에서 입력한 값은 `model.formValues`(키 `원본ID|필드 전체 이름`, 바뀐 필드만)에 들어가고 Undo(2초 병합)·자동 복구된다. 저장할 때 `export/formFill.applyFormValues`가 출력 페이지의 위젯에서 pdf.js와 같은 규칙으로 전체 이름을 만들어 값을 넣는다(복제한 페이지의 복사된 필드 포함). 한글 값은 **나눔고딕 서브셋으로 외관(`/AP`)**을 만들고, DA를 `/JustPDFKRn` 글꼴로 바꿔 AcroForm `/DR`에 등록한다. 다른 뷰어가 외관을 다시 만들어도 한글 글꼴을 쓰게 하기 위해서다. 라틴만 있는 값은 Helvetica 그대로 둔다. pdf.js와 PDFium(양식 환경 `FPDF_FFLDraw` — Chrome 뷰어와 같은 경로) 모두에서 한글 글리프가 그려지는지 테스트한다.
  - 양식 레이어의 화면 표시: 캔버스는 `AnnotationMode.ENABLE`로 원래 외관을 그린다(ENABLE_FORMS는 `annotationCanvasMap` 없이 쓰면 체크박스의 두 상태를 모두 그린다). 그 위의 HTML 입력란은 포커스를 받거나 값이 바뀌기 전까지 투명하다. 값이 바뀐 필드는 원래 외관의 테두리를 남긴 채 안쪽만 덮는다.
- **조건 4 — 인쇄·압축**
  - **인쇄** (`services/print/printDocument.ts`): `exportTabPdf`로 저장과 똑같이 합성(영구 마스킹·Leak Guard·양식 값·주석 `/AP`·워터마크)한 뒤 페이지마다 200 DPI PNG를 `intent: 'print'`로 그린다(인쇄 플래그가 있는 주석만, 숨긴 주석 제외). 편집이 없는 문서는 열려 있는 원본을 그대로 쓴다(암호 걸린 원본도 인쇄 가능). 크기가 같은 쪽끼리 **이름 붙은 `@page`**로 묶어 가로·세로가 섞인 문서도 쪽마다 용지 방향이 맞다. 인쇄 중에는 문서 제목을 탭 이름으로 바꿔 "PDF로 저장" 기본 파일 이름이 맞게 하고, `afterprint`에서 컨테이너·Object URL을 정리한다. 브라우저 메뉴로 인쇄하면 빈 앱 화면 대신 인쇄 버튼 안내가 나온다. 보기 회전(저장하지 않는 회전)은 인쇄에 들어가지 않는다.
  - **압축** (`services/export/compress.ts`, 대화상자 `dialogs/CompressDialog.tsx`): 저장과 같은 최종 PDF를 합성한 뒤 압축하고, **압축 전·후 크기와 감소율(%)**과 수행한 일(재압축 이미지 수, 합친 중복, 제거한 미리보기·객체)을 보여 준다. 이미지 목표 크기는 이미지가 놓인 **페이지의 긴 변 × 목표 DPI**로 정한다. 페이지를 가득 채워도 목표 DPI 이상이므로 작게 놓인 이미지가 지나치게 뭉개지지 않는다(보수적). 결과가 원본보다 크면 원본을 그대로 돌려준다. 결과는 [새 탭에서 열기](화질 확인)나 [저장…](`이름 (압축).pdf`)으로 내보내고, 열려 있는 문서와 원본 파일은 바꾸지 않는다. 합성 결과는 대화상자가 열려 있는 동안 재사용해 단계를 바꿔 다시 눌러도 합성을 반복하지 않는다. 텍스트·벡터·주석·양식·북마크·재편집 데이터는 그대로이며, 압축한 파일도 앱 주석이 복원되는지 테스트한다. 측정: 스캔 흉내 픽스처 10.2 MB → 균형 276 KB(−97.4%), 최소 용량 94 KB(−99.1%), 무손실 0%(원본 유지).

**검증 중 발견해 고친 결함**
- **메모 아이콘의 엔진 차이**: `NoRotate` 플래그를 PDFium 등 다른 엔진은 지키지만 pdf.js 캔버스 렌더(인쇄·썸네일·앱 뷰어)는 무시해 회전한 페이지에서 아이콘 방향이 엔진마다 달랐다(교차 엔진 테스트로 발견). 플래그를 쓰지 않고 다른 주석처럼 페이지와 함께 돌게 했다.
- **PDFium의 양식 위젯**: `FPDF_RenderPageBitmap`은 `FPDF_ANNOT`을 줘도 양식 위젯을 그리지 않는다. 테스트 렌더러를 Chrome 뷰어와 같은 순서(일반 렌더 → `FPDF_FFLDraw`)로 바꿔 실제로 한글 값이 그려지는지 확인한다.
- **잘린 라틴 낱말 때문에 Leak Guard가 놓치던 경우**: "Quarterly R"처럼 낱말 가운데가 잘리면 다른 쪽의 "Quarterly Report"와 낱말 경계 정규식이 맞지 않았다. 잘린 끝 낱말을 비밀 문구에서 빼서 해결했다.

### 구현 중 확정한 변경 (Phase 5)
**승인 조건 4가지의 구현**
- **조건 1 — 로컬 OCR 런타임 안정성·실측**
  - **모델**: PP-OCRv5 mobile 검출(`ch_PP-OCRv5_det_mobile.onnx`, 4.8 MB) + 한국어 인식(`korean_PP-OCRv5_rec_mobile.onnx`, 13.5 MB) + 사전. RapidOCR가 ModelScope에 올린 ONNX 변환본(Apache-2.0)이다. `npm run fetch-assets`가 SHA-256을 검증해 `public/models/ocr/`로 받는다. 한국어 사전에 영문·숫자가 들어 있어 한·영 혼합 문서를 한 모델로 읽는다.
  - **진행률**: 브라우저는 모델을 스트리밍으로 읽으며 받은 바이트 / 전체 바이트를 OCR 패널에 표시한다. 단계는 모델 받기 → 실행 공급자 준비 → 쪽별 검출·인식 순서다. 모델이 없으면 `npm run fetch-assets` 안내를 띄운다.
  - **실행 공급자 사다리** (`ocr/local/backendPlan.ts` 순수 함수 + `ocr/local/client.ts`): WebGPU(어댑터가 있을 때) → WASM 멀티스레드(`crossOriginIsolated`일 때) → WASM 단일 스레드 순서로 시도한다.
    - 후보마다 워커를 새로 띄워 세션 생성과 시험 추론까지 해 본다. 실패하면 예외를 밖으로 던지지 않고, 그 워커를 종료한 뒤 다음 후보로 넘어간다. 넘어간 이유는 패널에 남긴다.
    - 실행 중에 WebGPU 추론이 실패하면(장치 손실 등) 이번 세션에서 WebGPU를 빼고, WASM으로 같은 페이지를 한 번 더 시도한다.
    - 단위 테스트(`client.test.ts`)는 가짜 워커로 단계별 실패·폴백·취소·유휴 해제를 검증한다.
  - **교차 출처 격리**: dev·preview 서버가 COOP `same-origin` + COEP `credentialless` 헤더를 보낸다(`server/isolationPlugin.ts`).
    - credentialless는 다른 출처의 no-cors 하위 요청을 쿠키 없이 보낼 뿐 막지 않는다. 그래서 AI API 호출과 외부 이미지가 그대로 동작한다.
    - credentialless를 지원하지 않는 브라우저(Safari 등)는 격리되지 않고 단일 스레드로 폴백한다.
    - 주소에 `?coi=off`를 붙이면 헤더를 빼서 폴백 경로를 직접 확인할 수 있다.
  - **실측 통합 검증** (`npm run test:ocr`): 실제 모델을 Node의 onnxruntime-web WASM 단일 스레드로 돌린다. 격리가 없는 브라우저와 같은 경로다.
    - 입력은 `npm run fixtures`가 만드는 이미지 전용 스캔 PDF `scan-ko-en.pdf`(종이 잡티·미세 기울기·JPEG 압축)와 정답 글자 상자 `scan-ko-en.truth.json`이다.
    - 글자 오류율(CER): 1쪽 한글·숫자·영문 혼합 0.86%, 2쪽 영문 0.00%, 3쪽 `/Rotate 90` 가로 스캔(한글) 0.00%. 오류 2건은 "0.5"→"O.5"와 끝 마침표 누락이다.
    - 모든 줄 상자가 정답 잉크 상자를 100% 포함하고, 중심 오차는 줄 높이의 9% 이내다.
    - 속도(이 PC, 단일 스레드): 쪽당 검출 약 1.2초, 인식 0.8~2.4초.
- **조건 2 — Searchable PDF의 한글·좌표·보안 일관성**
  - **레드액션 이후 입력** (`ocr/ocrRaster.ts`): 원본 페이지를 주석 없이 그린 뒤, 같은 캔버스에 마스킹·원문 제거 영역을 칠하고 나서 픽셀을 읽는다. 칠하는 규칙은 내보내기 레드액션과 같다(`planPageRedaction(...).fills`). 가린 글자의 픽셀은 OCR 엔진에 전달되지 않는다. 통합 테스트는 마스킹한 이름이 결과에 없는 것을 확인한다.
  - **OCR 뒤에 추가한 마스킹**: `effectiveOcr`가 지금 마스킹과 겹치는 단어를 통째로 뺀다. 내보내기 텍스트 층·앱 검색·화면 OCR 글자 층·AI 문맥·OCR 패널이 모두 이 함수를 거친다. 위치가 없는 Markdown(Vision 결과)은 OCR 당시 칠한 영역과 지금 영역이 같을 때만 쓴다.
  - **Leak Guard 연동**: 마스킹하기 전에 OCR한 페이지는 가린 자리의 OCR 단어를 비밀 문구로 넘긴다. 그래서 Leak Guard가 다른 위치까지 검사한다. 스캔 페이지에는 원본 글자가 없으므로 이것이 유일한 단서다.
  - **텍스트 층** (`export/ocrTextLayer.ts`): 단어마다 보이지 않는 텍스트(Tr 3) 구간 하나를 쓴다.
    - 글자 크기는 상자 두께 ÷ (ascent + |descent|)로 정해, 검색 강조 높이가 OCR 상자와 같게 한다.
    - 가로 배율로 상자 길이를 맞추고, OCR 당시의 회전 방향으로 쓴다.
    - 폰트는 Phase 3의 fontkit 패치(긴 loca)를 거친 나눔고딕 서브셋 하나로 통일한다. 라틴 단어도 같은 폰트로 쓴다. 폰트가 섞이면 뷰어마다 대체 글꼴의 ascent/descent가 달라 줄 높이와 기준선이 어긋나기 때문이다.
    - 레드액션 재구성과 같은 쓰기 함수(marked-content)를 쓴다.
    - 원본 콘텐츠는 `q…Q`로 감싼다. `q/Q` 없이 `cm`만 쓰는 스캐너 출력에서도 글자 위치가 틀어지지 않게 하기 위해서다.
  - **화면**: `viewer/OcrTextLayer.tsx`가 OCR 단어를 pdf.js 텍스트 레이어와 같은 규칙으로 놓는다. 스캔 페이지에서도 드래그 선택·복사·형광펜·마스킹이 동작한다. Ctrl+F도 OCR 글자를 찾는다(원본 글자와 같은 자리의 중복은 버린다).
- **조건 3 — 프록시 SSE 스트리밍·API 키 격리**
  - **NetworkAdapter**: `request()`는 본문을 모으지 않고 스트림으로 넘긴다. 응답 헤더까지의 제한 시간(120초)과 본문 무응답 제한(idle 120초)을 따로 둔다. 그래서 긴 스트림은 끊지 않고, 멈춘 스트림만 끊는다.
  - **`/api/proxy`**:
    - 업스트림에 `accept-encoding: identity`를 보내고, `flushHeaders` 후 받은 조각을 즉시 write하고, `setNoDelay`를 켠다.
    - 응답에 `cache-control: no-store, no-transform`과 `x-accel-buffering: no`를 붙인다.
    - 클라이언트가 끊으면 업스트림 요청도 끊는다.
    - 쿠키·Origin·Referer·sec-* 헤더는 넘기지 않고, 아무것도 로그로 남기지 않는다.
  - **실측** (로컬 모의 서버 `npm run mock:ai`, 120 ms 간격 송신): 프록시를 거쳐 첫 이벤트가 8 ms에 왔고, 이후 간격은 120~131 ms였다(버퍼링 없음). 멈추기를 누르면 모의 서버에 "클라이언트가 끊음"이 바로 찍혔다.
  - **키 보관소** (`services/security/keyVault.ts`):
    - 키는 localStorage `justpdf.apiKeys.v1`에만 둔다(옵션: sessionStorage).
    - 설정 스토어·문서 모델(IndexedDB 자동 저장)·AI 대화 기록·zustand 상태에는 키가 없다. 예전 설정의 `apiKey`는 보관소로 옮기고 지운다.
    - 키를 읽는 곳은 요청을 보내기 직전의 AI 클라이언트뿐이다.
    - 화면에는 `••••끝 4자리`만 보이고, 입력란은 저장하는 즉시 비운다.
  - **가리기** (`lib/security/redactSecrets.ts`): 정확 일치, 앞 10자·뒤 6자 조각(API가 일부만 되돌려 주는 경우), 흔한 키 형식을 가린다. AppError 메시지·detail, 프록시 오류, 콘솔(`consoleGuard`가 `console.*`를 감쌈)에 적용한다.
  - **테스트**: 401 응답 본문이 키를 그대로 되돌려 줘도 화면·설정·문서·대화 JSON 어디에도 키가 없다. 브라우저에서도 DOM·localStorage 설정·콘솔·Vite 로그에 키가 없는 것을 확인했다.
- **조건 4 — 대용량 AI 비용 보호·즉시 취소**
  - **실행 계획** (`ai/plan.ts`): 토큰은 보수적으로 추정한다(한글 음절 ≈ 1토큰, 그 외 ≈ 3.5자/토큰). 방식은 세 가지다.
    - `direct`: 한 번에 보낸다.
    - `mapReduce`: 청크 = min(24k, 컨텍스트 창 50% − 프롬프트 − 700). Map은 동시 2개이고, Reduce는 단계별로 한다.
    - `mapConcat`: 번역·표 추출용이다. 출력 한도에 맞춰 청크를 나누고 Reduce 없이 잇는다.
  - **실행 전 확인 카드**: 다음 경우에는 계획 카드를 먼저 보여 준다.
    - 대상: 범위·전체 문서이거나, 청킹이 필요하거나, 예상 입력이 2만 토큰을 넘을 때.
    - 내용: 범위, 모델, 방식, 예상 입력·출력 토큰, 호출 수, Map/Reduce 단계, 청크 목록, 경고(10회 이상 호출 등).
    - [실행 (N회 호출)]을 눌러야 첫 요청이 나간다.
    - 측정: 300쪽 픽스처 전체 요약은 약 124k 토큰, 청크 9개 + 합치기 1번 = 10회 호출이었다. 실행 전 요청은 0건이었다.
  - **AI 취소**: 탭별 AbortController(스토어 밖)가 러너 내부 컨트롤러를 거쳐 모든 fetch에 전달된다.
    - 첫 오류가 나면 나머지 호출도 끊는다.
    - 429는 Retry-After만큼(최대 20초, 기다리는 중에도 취소 가능) 기다렸다가 2번까지 재시도한다.
    - 멈추면 받은 부분까지 남기고 "멈춤"으로 표시한다. 탭을 닫으면 진행 중인 요청을 끊고 상태를 지운다.
    - 측정: 동시에 나가던 요청 2개가 멈추기 즉시 끊겼고, 새 호출은 없었다.
  - **OCR 취소**: 한 번에 작업 하나만 돌린다.
    - AbortController로 즉시 끝내고 워커에 cancel을 보낸다. 1.5초 안에 답이 없으면 워커를 종료해 메모리를 해제한다.
    - 끝난 페이지 결과는 남기고, Undo 한 번으로 지울 수 있다.
    - 60초 동안 쉬면 워커와 모델 바이트를 해제한다.

**AI 문맥과 마스킹** (`ai/contextText.ts`, `ai/context.ts`)
- **마스킹 이후 상태만 보낸다.**
  - 마스킹 영역과 겹치는 글자는 덩어리마다 `***` 하나로 바꾼다.
  - 본문 수정은 새 글자로 바꿔 보낸다.
  - 스캔 페이지(원본 글자 30자 미만)는 `effectiveOcr` 결과를 쓴다.
  - 마스킹과 겹치는 텍스트 상자는 뺀다.
- **문서 전체 범위로 가린 문구**(Leak Guard의 '모두 마스킹'과 같은 의미)는 보내는 범위 어디에 있든 `***`로 바꾼다. 가린 곳 수는 계획 카드나 답변 아래 안내로 보여 준다. '원문 제거'의 원래 글자는 그 자리에서만 빠진다.
- **영역 질문 이미지**: 화면 캡처가 아니라 레드액션 이후 비트맵으로 다시 그린다. 화면의 마스킹은 DOM 덮개라서 캡처하면 가린 글자가 그대로 들어가기 때문이다.
- **Vision 미지원 모델**: 이미지 입력을 지원하지 않는 모델이면 영역 안의 글자만 보내고 그렇다고 알린다.

**계획과 달라진 점**
- **Vision OCR 엔진**은 `chat-vision`(OpenAI 호환 이미지 입력)만 구현했다. Mistral OCR·Upstage Document Parse 전용 엔드포인트는 결과 형식(타입)만 두었다. Vision 결과는 위치가 없으므로 Searchable PDF 텍스트 층에는 들어가지 않고, 패널·복사·AI 문맥에만 쓴다.
- **연결 테스트**는 `GET /models` 대신 짧은 채팅 요청(최대 32토큰) 한 번으로 한다. 키 권한과 모델 이름을 한 번에 확인하기 위해서다. 지연 시간과 응답 모델을 보여 준다.
- **공급자별 매개변수**: OpenAI는 `max_completion_tokens` + `stream_options.include_usage`, 나머지는 `max_tokens`를 쓴다. 400 오류가 temperature나 max_tokens를 문제 삼으면 그 값만 바꿔 한 번 재시도한다.
- **Markdown 수식(KaTeX)**은 넣지 않았다. 표·코드·목록은 `remark-gfm`이 처리한다.

**검증 중 발견해 고친 결함**
- **Gemini 오류 메시지**: Gemini의 OpenAI 호환 오류 본문은 배열(`[{"error": …}]`)이라 메시지를 읽지 못했다. 첫 `[` 또는 `{`부터 파싱하도록 고쳤다.
- **자동 실행 경고 누락**: 확인 없이 바로 실행된 요청(현재 페이지 등)에는 계획 카드가 없어서 마스킹 경고가 보이지 않았다. 경고를 답변 아래 안내(`AiMessage.notes`)로 남기도록 고쳤다.

**남은 제약**
- 리본의 빠른 실행(페이지 요약·전체 요약 등)은 AI 패널 입력창의 범위 선택을 바꾸지 않는다.
- 같은 쪽에 마스킹한 문구가 남아 있으면 Leak Guard가 스냅샷을 막는다(Phase 4 동작). 그래서 그 쪽에서는 "영역 질문"을 시작할 수 없다. 먼저 [모두 마스킹]으로 정리해야 한다.

### 구현 중 확정한 변경 (Phase 6)
**Rust 백엔드 구조** (`src-tauri/src/`, Phase 7 확장 대비 — 구현은 하지 않음)
- `lib.rs`는 조립만 한다: 플러그인(single-instance → dialog 순서), 앱 상태, 창 생성, 창·페이지 이벤트, 명령 등록.
- `commands/`(`app.rs`·`http.rs`·`files.rs`)는 웹뷰 `invoke` 진입점이다. 입력 검증과 IPC 변환만 한다.
- `services/`(`http.rs`·`file_grants.rs`·`file_io.rs`·`launch.rs`)는 Tauri에 의존하지 않는 로직이다. `cargo test` 19개로 검증한다(SSE 조각 즉시 전달, 금지 헤더, 연결 오류 문구에 URL·헤더 없음, 원자적 쓰기, 허용 목록 영속 등).
- `error.rs`는 명령 오류를 `{ kind, message }`로만 돌려준다. 비밀값을 담지 않는다.
- `state.rs`는 진행 중 HTTP 요청, 스트리밍 저장, 파일 허용 목록, 실행 인자 대기열을 가진다.
- Phase 7(로컬 CLI 에이전트 브리지·내장 로컬 MCP 서버)은 `services/agents/`·`services/mcp/`에 로직을, `commands/agents.rs` 등에 얇은 명령을 둔다. 명령 이름은 `build.rs`의 `APP_COMMANDS`와 `capabilities/default.json`에 등록한다.

**보안 모델**
- **명령 허용 목록**: `build.rs`가 앱 명령 16개의 권한을 만들고, `capabilities/default.json`이 main 창에만 준다. 창 권한은 `core:default` + `destroy`·`set-title`뿐이다(v0.6.1에서 발표 모드용 `set-fullscreen` 1개 추가).
- **대화상자·파일 시스템 플러그인 권한은 웹뷰에 주지 않는다.** 열기·저장·폴더 대화상자는 Rust 명령이 띄운다. 웹뷰 코드가 임의 경로(예: `C:\Windows\…`)를 읽거나 쓰려 하면 `not_granted`로 거부한다.
- **파일 허용 목록** (`services/file_grants.rs`): 웹뷰는 사용자가 직접 고른 파일만 읽고 쓴다. 대상은 대화상자에서 고른 파일, 탐색기에서 끌어다 놓은 파일, 실행 인자(파일 연결·두 번째 실행)로 받은 파일, 폴더 대화상자로 고른 폴더의 바로 아래다. 자동 복구가 원본 경로를 다시 열 수 있도록 목록을 앱 데이터 폴더에 보관한다(최근 파일 1,000개·폴더 100개).
- **로그 없음**: Rust는 아무것도 출력하지 않는다. E2E가 프로세스 출력 0자를 확인한다.
- **HTTP 헤더 정제** (`services/http.rs`): 웹뷰가 넘긴 헤더 가운데 Cookie·Origin·Referer·Host·`sec-*`·`proxy-*`·Accept-Encoding 등은 버린다. UA는 `JustPDF/<앱 버전> (Windows; desktop)`이다(`CARGO_PKG_VERSION` — 버전을 코드에 적지 않는다). 압축 해제 기능을 켜지 않아 Accept-Encoding을 보내지 않으므로 SSE가 압축 단계에서 모이지 않는다. 메서드는 6종만 허용하고, 리다이렉트는 10회까지 따라간다. 연결 오류 문구에는 URL·헤더를 넣지 않는다.

**조건별 구현**
- **조건 1 — 네이티브 NetworkAdapter** (`platform/tauri/TauriNetworkAdapter.ts`)
  - `http_fetch` 명령에 Tauri `Channel`을 넘긴다. Rust는 응답 머리(상태·헤더·최종 URL)를 먼저 보내고, 본문은 받은 조각을 그대로 raw 메시지로 보낸다. Channel 메시지는 순서가 보장된다.
  - `request()`(AI·Vision)는 `coalesceBytes: 0`이라 조각을 모으지 않는다. `fetchBinary()`(URL PDF)는 IPC 횟수를 줄이려고 256 KB 또는 50 ms까지 모아 보낸다.
  - **취소**: `AbortSignal` → `http_cancel(id)` → Rust가 reqwest 연결을 끊는다. 요청 id가 오기 전에 취소하면 id를 받는 즉시 끊는다. 스트림을 `cancel()`해도 끊는다. 창을 닫거나 새로고침해도 진행 중인 요청을 모두 끊는다.
  - **키 비노출**: 키는 웹뷰(localStorage)에서 요청 헤더로만 Rust에 넘어간다. Rust는 저장·로그하지 않는다. 오류 본문은 기존 `apiHttpError` + `redactSecrets`로 가린다.
  - 오류 분류·크기 제한·PDF 서명 검사는 웹과 같은 코드(`platform/httpCommon.ts`)를 쓴다. 같은 출처·`blob:`·`data:` URL은 웹 어댑터에 맡긴다.
  - 프로덕션 앱에는 Vite 프록시가 없으므로 Provider의 `transport: 'proxy'` 설정은 무시한다(CORS 제약 자체가 없음).
- **조건 2 — 네이티브 StorageAdapter·단일 인스턴스** (`platform/tauri/TauriStorageAdapter.ts`)
  - 연 파일은 `{ kind: 'tauri-path', path }`를 기억한다. `Ctrl+S`는 대화상자 없이 같은 폴더의 임시 파일에 쓰고 `sync_all` → 교체(rename)한다. 쓰다가 실패해도 원본이 깨지지 않는다. 큰 내보내기는 `write_stream_*`로 조각을 이어 쓴다.
  - **탐색기 드롭**: 웹뷰 HTML5 드롭 대신 Tauri의 네이티브 드래그 이벤트를 쓴다. 경로를 알아야 덮어쓰기가 되기 때문이다. Rust가 경로를 허용 목록에 넣은 뒤 `justpdf://files-dropped`(물리 좌표 포함)를 보낸다. 웹뷰는 `devicePixelRatio`로 좌표를 바꾸고, `app/fileDropTargets.ts`가 그 자리의 드롭 영역에 넘긴다(페이지 구성 그리드에 끼워 넣기, 이미지→PDF 목록). 드롭 영역이 아니면 PDF는 새 탭으로, 이미지는 현재 페이지에 넣는다.
  - **파일 연결·단일 인스턴스**: NSIS 설치 파일이 `.pdf`를 "JustPDF"(Editor 역할)로 연결한다. 이미 실행 중일 때 다른 PDF를 열면 `tauri-plugin-single-instance`가 두 번째 프로세스의 argv를 기존 프로세스로 넘긴다. 두 번째 프로세스는 바로 끝난다. 기존 창은 앞으로 나오고 `justpdf://open-files` → `take_launch_files`로 새 탭을 연다. 이미 열린 경로면 탭을 늘리지 않고 그 탭을 활성화한다(`isSamePath`: 구분자·대소문자 무시).
  - **닫기 확인**: 저장하지 않은 탭이 있으면 창을 닫기 전에 네이티브 확인창(TaskDialog, [저장하지 않고 닫기]/[취소])을 띄운다. 닫을 때는 자동 복구 저장을 마저 끝내고(`flushPersistence`) 창을 없앤다. 그래서 다음 실행 때 복구 대화상자로 되살릴 수 있다.
  - 창 제목은 `문서 이름 • — JustPDF`(•는 저장 안 됨)로 활성 탭을 따라간다.
- **조건 3 — 오프라인 번들·CSP·WASM**
  - **필수 자산 검사** (`server/desktopBundlePlugin.ts`): 데스크톱 빌드(`TAURI_ENV_PLATFORM`)는 나눔고딕, pdf.js CMap·표준 폰트·wasm·ICC, PP-OCRv5 모델 3개(최소 크기 포함), ORT mjs/wasm이 `public/`에 없으면 빌드를 실패시킨다. 검증용 `fixtures/`는 설치본에서 뺀다. 소스맵도 만들지 않는다.
  - **CSP** (`tauri.conf.json`): `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self' blob:`, `connect-src 'self' ipc: http://ipc.localhost blob: data:`. 외부 출처는 하나도 없다(모든 외부 통신은 Rust를 거친다). `style-src`만 Tauri의 nonce 주입을 끈다(`'unsafe-inline'`이 무시되지 않게).
  - **교차 출처 격리**: Tauri `security.headers`로 COOP `same-origin` + COEP `require-corp`를 보낸다. 그래서 `SharedArrayBuffer`와 WASM 멀티스레드가 동작한다. 외부 하위 리소스가 없으므로 `credentialless`가 필요 없다.
  - **Tauri 자산 MIME 특이점**: Tauri는 모르는 확장자(`.onnx`·`.bcmap`·`.pfb`·`.icc`)를 `text/html`로 보낸다. 그래서 OCR 모델 로더의 content-type 검사를 없애고, 받은 바이트가 HTML(SPA 폴백 `index.html`)인지 내용으로 판단한다(`looksLikeHtml`). `.wasm`은 `application/wasm`이라 `instantiateStreaming`이 그대로 동작한다.
- **조건 4 — 인쇄 머리글·바닥글 제거**: 인쇄 CSS에 `@page { margin: 0; }`을 넣었다. 여백이 없으면 Chromium·WebView2가 날짜·제목·주소·쪽 번호를 찍을 자리가 없다. 웹(Chrome·Edge)과 데스크톱 모두에 적용된다. 쪽 여백은 각 인쇄 페이지 이미지가 이미 갖고 있다.
- **조건 5 — 웹 타깃 유지**: `createPlatform()`만 비동기로 바뀌었다. Tauri 어댑터는 `detectPlatformKind() === 'tauri'`일 때만 동적 import한다. 그래서 웹 번들에는 `@tauri-apps/api`가 들어가지 않는다. 웹 어댑터·Vite 프록시는 그대로이고, 오류 처리 공통부만 `httpCommon.ts`로 옮겼다.

**실측 (실제 빌드한 `justpdf.exe`, `npm run test:desktop` 27개 검사)**
- 자산 12종(50 MB)을 앱에서 제공하고, wasm은 `application/wasm`으로 온다. `crossOriginIsolated`와 `SharedArrayBuffer`가 켜진다.
- **로컬 OCR**: WebGPU로 6.5초, 쪽별 CER 0.74% / 0% / 0%. CSP 위반은 0건이다.
- **SSE**: 서버가 150 ms 간격으로 보낸 6개 조각이 141~153 ms 간격으로 도착했다(버퍼링 없음). 멈추면 4 ms 안에 서버 쪽 연결이 끊겼다.
- **키 비노출**: 401 응답 본문이 키를 되돌려 줘도 앱 오류·콘솔·프로세스 출력에 키가 없다. Rust 요청에는 Origin·Cookie·Referer·Accept-Encoding이 없다.
- **URL PDF**: CORS 헤더가 없는 서버, 리다이렉트, `filename*` 한글 파일 이름이 모두 동작한다. HTML 응답은 `not_pdf`로 거른다.
- **Ctrl+S**: 대화상자 없이 원본에 덮어쓰는 데 133~174 ms가 걸렸다.
- **단일 인스턴스**: 두 번째 프로세스는 종료 코드 0으로 끝나고, 탭이 2개에서 3개가 됐다. 창은 1개다. 이미 연 파일은 탭을 늘리지 않는다.
- **인쇄**: `@page margin 0`으로 만든 PDF에서는 추출 글자가 0자다. 대조군(여백 1.5 cm)에는 날짜와 `http://tauri.localhost/`가 찍힌다.
- **네트워크**: 웹뷰 요청은 모두 앱 자산과 IPC였다. Rust HTTP 대상은 테스트 서버뿐이었다.
- **창 닫기**: 저장 안 한 탭이 있으면 확인창이 뜬다. [취소]하면 창이 남고, [저장하지 않고 닫기]하면 종료된 뒤 다음 실행에서 복구 대화상자가 뜬다. 저장할 것이 없으면 확인 없이 닫힌다.

**검증 중 발견해 고친 결함**
- **OCR 모델 누락 오판**: 설치본에서 OCR이 "모델 없음"으로 실패했다. Tauri가 `.onnx`를 `text/html`로 보내는데 로더가 content-type으로 SPA 폴백을 판별했기 때문이다. 내용 기반 판별로 고쳤다.
- **닫기 확인창 버튼 문구**: 사용자 지정 버튼이 "확인/취소"로 나왔다. rfd의 MessageBox 경로가 문구를 무시했기 때문이다. rfd의 `common-controls-v6` 기능을 켜서 TaskDialog 경로로 바꿨다. tauri-build 기본 매니페스트에 Common-Controls v6이 이미 들어 있다.
- **pdf.js 6 문서 정리**: 문서 객체의 `destroy()` 대신 `loadingTask.destroy()`를 쓴다(E2E 스크립트).

**남은 제약**
- 브라우저에서 링크(URL)를 끌어다 놓는 것은 데스크톱 네이티브 드롭에서 받지 않는다. 파일만 받는다. URL은 Ctrl+Shift+O로 연다.
- Windows만 빌드·검증했다(NSIS, 현재 사용자 설치). 코드 서명이 없어 처음 실행할 때 SmartScreen 경고가 뜰 수 있다.
- WebView2 런타임이 필요하다. Windows 11에는 기본으로 있고, 없으면 설치 파일이 부트스트래퍼로 내려받는다.
- 자동 업데이트는 없다.
- ~~ORT wasm(29.5 MB)이 설치본에 두 번 들어간다.~~ → **v0.6.1에서 해결·정정**(아래 v0.6.1 메모). Vite가 onnxruntime-web의 `new URL(…wasm, import.meta.url)` 참조를 보고 `dist/assets/`에 사본을 내보내던 문제다. 외부 wasm용 빌드로 바꿔 `vendor/ort/` 한 곳만 남겼다. 다시 재 보니 중복은 `dist/`(웹 배포물)에만 있었고, 설치 파일에는 처음부터 한 벌만 들어가 있었다. Phase 6 시점 설치 파일은 22.5 MiB(LZMA 압축), 설치 후 실행 파일은 약 26 MB였다.

### 구현 중 확정한 변경 (v0.6.1 폴리싱)
실사용에서 나온 버그·편의 기능과 문서·번들 정리다. Phase 7 전에 `polish/v0.6-ux` 브랜치에서 처리했다.

**기능**
- **Space 임시 손 도구** (§10.15): 기존에는 뷰포트 `onKeyDown`에서만 Space를 다뤄서 첫 `keydown`만 막혔다. 그래서 자동 반복 `keydown`이 화면을 아래로 밀어 내리고, 포커스된 툴바 버튼이 Space `keyup`에 다시 눌렸다. 창 전체 캡처 리스너(`app/spaceHand.ts`)로 옮기고, 최초·반복 `keydown`과 `keyup`을 모두 막는다. 도구는 플래그로만 바꾸므로 떼거나 창 포커스를 잃으면 이전 도구로 돌아간다.
- **발표 모드** (§10.14): 홈 탭 [발표]·F5·Ctrl+L. 최종본(마스킹·수정·주석·워터마크 반영)을 검은 배경에 쪽 맞춤으로 보여 준다. 웹은 Fullscreen API, 데스크톱은 Tauri 창 전체 화면(`core:window:allow-set-fullscreen` 하나만 추가)을 쓴다. 종료하면 전체 화면·레이아웃·줌·패널·도구를 진입 전으로 되돌린다.
- **데스크톱 단축키** (§11): Ctrl+W 탭 닫기, Ctrl+Tab/Ctrl+Shift+Tab 다음/이전 탭(순환), Ctrl+1~9 탭 직접 전환. 겹치는 Ctrl+1/2(100%·너비 맞춤)는 데스크톱에서 Ctrl+Shift+1/2로 옮겼다. 웹은 Alt+W/Alt+1~9 그대로다. 단축키 표를 순수 모듈(`app/keymap.ts`)로 분리해 플랫폼별 표와 툴팁 표기를 테스트한다. (v0.6.2에서 `app/shortcuts.ts` 레지스트리로 대체, §11)
- **수식(KaTeX)** (§10.12): AI 응답과 메모 Markdown에 `remark-math` + `rehype-katex`. KaTeX CSS는 `main.tsx`에서 import해 번들에 넣는다. `server/bundleTrimPlugin.ts`의 `katexWoff2Only()`가 CSS의 woff/ttf 대체 경로를 빼서 글꼴은 woff2만 남긴다(WebView2·최신 브라우저는 모두 woff2 지원). 외부 출처가 없으므로 Tauri CSP를 바꾸지 않았다(`font-src 'self' blob: data:`).
- **"새로 열기" 메뉴**: 탭 막대의 [+] 메뉴가 열리지 않거나, 탭 막대의 `overflow` 때문에 잘려서 테마 버튼 옆에 스크롤 막대가 생기던 문제를 고쳤다. 메뉴를 `document.body` 포털로 띄우고 버튼 위치에 맞춰 놓는다.

**번들**
- **ORT wasm 중복 제거**: 기본 진입점(`ort.bundle.min.mjs`)은 wasm 로더가 `new URL('ort-wasm-simd-threaded.jsep.wasm', import.meta.url)`을 품고 있어 Vite가 같은 29.5 MB 파일을 `assets/`에 한 번 더 내보냈다. `resolve.conditions`에 `onnxruntime-web-use-extern-wasm`을 넣어 `ort.min.mjs`(외부 wasm용)를 고르게 했다. 런타임 `.mjs`/`.wasm`은 지금처럼 `env.wasm.wasmPaths`(`vendor/ort/`)에서만 불러온다. `noDuplicateOrtWasm()` 플러그인이 빌드 끝에 `assets/`에 `ort-wasm*.{wasm,mjs}`가 있으면 빌드를 실패시켜 회귀를 막는다.
  - **효과는 `dist/`(웹 배포물)에서 29.5 MB 감소다. 설치 파일 크기는 줄지 않는다.** Tauri는 자산을 brotli로 압축해 실행 파일에 넣는데, 압축본 파일 이름이 내용 해시라서 같은 wasm 두 개가 같은 파일 하나를 `include_bytes!`로 가리킨다. Rust(LLVM)는 같은 내용의 상수를 하나로 합친다(같은 4 MB 파일을 두 번 `include_bytes!`한 실험 바이너리가 4.3 MB이고 두 항목의 주소가 같음). 그래서 Phase 6 설치본에도 wasm은 한 벌(brotli 약 4.8 MB)만 들어 있었다. Phase 6 메모의 "설치본에 두 번"은 잘못된 추정이었다.

**실측** — (실제 빌드한 설치본, `npm run test:desktop` 42개 검사 모두 통과)
- **크기**: 설치 파일 22.54 MiB(v0.6.0) → 22.87 MiB(v0.6.1). 늘어난 0.33 MiB는 KaTeX CSS·woff2 글꼴과 발표 모드·수식 코드다. 실행 파일은 26.15 MB → 26.49 MB. 웹 배포물은 `dist/assets` 16 MB로, ORT wasm 사본(29.5 MB)이 없어졌다. KaTeX 글꼴은 woff2 19개이고 woff·ttf는 0개다.
- **Space 임시 손**: 실제 WebView2에 CDP로 Space 자동 반복 keydown 20회 → `scrollTop` 200 → 200(대조: 같은 뷰포트에서 PageDown은 200 → 775). 포커스가 남은 [확대] 버튼은 Space를 떼도 줌 2 → 2. 누른 채 창 blur → 손 해제, 도구는 펜 그대로.
- **탭 단축키**: 탭 3개에서 Ctrl+1 → 1, Ctrl+9 → 3, 끝에서 Ctrl+Tab → 1, 처음에서 Ctrl+Shift+Tab → 3, Ctrl+W → 탭 3 → 2. Ctrl+Shift+1 → 100%.
- **발표 모드**: 2560×1440 창에서 저장하지 않은 회전이 반영된 1쪽(가로)이 2037×1440, 2쪽(세로)이 1018×1440으로 쪽에 맞게 그려진다. F5는 웹뷰를 새로고침하지 않는다. Esc 후 줌 1.25 → 1.25, 도구·패널·레이아웃 그대로, 전체 화면 해제. 앱 밖에서 창 전체 화면을 끄면 발표도 idle로 끝난다.
- **KaTeX**: 수식 3개(블록 1)를 렌더하고, 글꼴 3종(Main·Math·Size2)을 `tauri.localhost/assets/*.woff2`에서만 받는다. CSP 위반 0건이다.
- **로컬 OCR(바뀐 ORT 경로)**: WebGPU 6.6초, 쪽별 CER 0.74% / 0% / 0%로 Phase 6과 같다.

**검증 중 발견해 고친 결함**
- **E2E가 설치본 창으로 넘어감 → 데이터 폴더별 단일 인스턴스**: single-instance 플러그인은 앱 identifier로 Windows 뮤텍스 이름을 만든다. 그래서 설치본이 켜져 있으면 `JUSTPDF_DATA_DIR`로 따로 띄운 E2E 실행도 인자만 설치본 창에 넘기고 끝났다. 검증용 파일이 사용자의 창에 열리고 E2E는 대상을 찾지 못했다. 데이터 폴더를 지정한 실행은 식별자 뒤에 폴더 경로 해시를 붙여 범위를 나눈다(`services/launch.rs` `instance_identifier`, FNV-1a, 대소문자·구분자 무시). 보통 실행(설치본)의 식별자는 그대로이고, 같은 데이터 폴더끼리는 여전히 한 인스턴스다.
- 발표 화면이 "준비 중"에서 멈출 수 있었다. 일부 환경(임베디드 브라우저)에서 `requestFullscreen()` 약속이 끝나지 않았는데 준비가 그것을 기다렸기 때문이다. 전체 화면 진입을 기다리지 않고 준비와 병렬로 돌리도록 바꿨다.
- 레이저 포인터가 마우스를 움직이지 않고 클릭만 하면 그려지지 않았다. `pointerdown`에서도 점을 찍는다.
- 한 줄짜리 `$$x$$`가 인라인 수식으로 렌더됐다(remark-math는 `$$`가 줄을 따로 차지해야 블록으로 본다). `normalizeMathDelimiters()`가 블록으로 바꾼다.

### 구현 중 확정한 변경 (v0.6.2 단축키 사용자 지정)
Phase 7 전에 `feature/v0.6.2-shortcuts` 브랜치에서 처리했다. 자세한 규칙은 §11에 있다.

**설계**
- `app/keymap.ts`(플랫폼별 고정 표)를 선언형 레지스트리 `app/shortcuts.ts`로 바꿨다. 명령마다 ID·범주·한국어 이름·범위·변경 가능 여부·플랫폼별 기본 키가 한 줄이다. Phase 7 명령도 한 줄로 추가한다. 실행 함수 표가 `Record<GlobalCommandId, …>`라서 빠뜨리면 컴파일되지 않는다.
- 사용자 설정은 바꾼 항목만 `settings.shortcuts`에 저장한다(`null` = 해제). 기본값과 합치는 순서는 고정 > 사용자 > 기본이다. 새 기본 키가 사용자 키와 겹치면 기본 키가 밀려난다. 저장값은 읽을 때 검증하고, 모르는 ID는 보존한다.
- 정규화는 `KeyboardEvent.code`(물리 키) 기준이다. 그래서 한글 입력 상태(`key`가 `ㅔ`, `Process`)에서도 같은 단축키가 된다. 발표 화면 키도 같은 정규화를 쓴다. 전에는 `key` 비교라 한글 상태에서 L·B·W가 동작하지 않았다.
- 설정 > 단축키 탭(치트시트 겸용)을 추가했다.
  - 검색, 범주별 목록, '고정'·'발표 중'·'변경됨' 배지, 항목별 되돌리기, 전체 기본값 복원.
  - 녹화기는 창 캡처 단계에서 키를 받는다. 녹화 중에는 전역 디스패처가 멈추고, 대화상자는 Esc로 닫히지 않는다.
  - 고정 키 충돌은 막고, 변경 가능 키 충돌은 덮어쓸지 묻는다. 웹 예약 키는 경고한다.
- 툴팁·라벨은 `useShortcutLabel`/`formatShortcut`으로 레지스트리를 읽어 즉시 갱신된다. 하드코딩된 키 표기는 리본·빠른 실행·상태 표시줄·검색 막대·속성 막대·페이지 그리드·메뉴·안내 문구·발표 HUD에서 모두 걷어 냈다.
- 기본 키 2개를 새로 정했다. **Ctrl+.** AI 패널 열기/닫기, **Ctrl+/** 단축키 설정·목록(제목 표시줄 키보드 버튼도 같음).

**실측** — (실제 빌드한 설치본, `npm run test:desktop` 51개 검사 모두 통과. v0.6.2에서 9개 추가)
- **크기**: 설치 파일 22.87 MiB → 22.88 MiB, 실행 파일 26.49 MB → 26.50 MB.
- **한글 입력**: CDP로 `key: 'ㅔ', code: 'KeyP'` → 펜, `key: 'Process', code: 'KeyE'` → 본문 수정.
- **녹화·충돌**:
  - Ctrl만 누르면 "Ctrl+…"만 보이고 확정하지 않는다.
  - R → '사각형' 충돌 확인이 뜨고, Esc는 확인만 취소한다(대화상자 유지).
  - Ctrl+Z → 고정 키('실행 취소')라 차단된다.
- **적용**:
  - 펜에 G를 지정하면 localStorage에 `{"tool.pen":"g"}`만 남고, 리본 툴팁이 '펜 (P)'에서 '펜 (G)'로 바로 바뀐다.
  - G·ㅎ → 펜이 되고, P는 아무것도 하지 않는다.
  - 전체 복원 → `{}`.
- **F5**: 발표 시작 키를 해제해도 데스크톱 F5는 웹뷰를 새로고침하지 않는다.
- **단위 테스트**: 559개(57파일). `shortcuts.test.ts` 38개와 `settings.test.ts` 4개는 새로 추가했고, `slides.test.ts`에는 한글·사용자 키 사례 2개를 더했다.

### Phase 7 착수 전 확정 사양 (로컬 CLI 에이전트 브리지 · 내장 로컬 MCP 서버 · AI 편집 권한)
`phase-7/agents-mcp` 브랜치. 2026-12-08에 이 PC에 설치된 CLI를 직접 조회해 플래그를 확인했다. 확인은 `--help`와 "공백만 있는 stdin"으로 인자 해석만 시험하는 방식이라 모델 호출(과금)은 한 번도 없었다.

**확인한 CLI 사양**

| CLI | 버전 | 비대화형·스트리밍 | 도구·OS 접근 제한 | 입력 |
|---|---|---|---|---|
| Claude Code | 2.1.335 (`claude.exe`, 네이티브) | `-p --output-format stream-json --verbose --include-partial-messages` → JSONL. `stream_event`(`content_block_delta`·`text_delta`) 조각, 끝에 `result`(`is_error`·`usage`) | `--tools ""`(내장 도구 0개) · `--strict-mcp-config`(`--mcp-config` 없이 → MCP 0개) · `--safe-mode`(CLAUDE.md·스킬·플러그인·훅·MCP 끔) · `--disable-slash-commands` · `--no-session-persistence` · `--permission-mode dontAsk` · `--permission-prompts none` | 프롬프트 인자가 없으면 stdin을 읽는다. 이미지가 있으면 `--input-format stream-json`으로 stdin에 `{"type":"user","message":{…content:[text, image(base64)]}}` 한 줄 |
| Codex CLI | 0.174.0-alpha.17 | `exec --json --color never` → JSONL. `thread.started`·`turn.started`·`item.started/updated/completed`(`item.type:"agent_message"`의 `text`)·`turn.completed`(`usage`)·`turn.failed`·`error`. 글자 단위 조각은 없고 메시지 단위로 온다 | `--sandbox read-only` · `--ephemeral` · `--skip-git-repo-check` · `--ignore-user-config`(사용자 config의 MCP 서버·프로필을 읽지 않음) · `--disable <기능>` 반복(`shell_tool`·`apps`·`plugins`·`browser_use`·`computer_use`·`image_generation`·`hooks`·`multi_agent`·`in_app_browser`) · `-c web_search="disabled"` · `-C <빈 폴더>` | 프롬프트 인자가 없으면 stdin. 이미지는 `-i <png 경로>` |
| Antigravity CLI (`agy`, 2026-12-09 Gemini CLI 대신) | 1.5.26 (`%LOCALAPPDATA%\agy\bin\agy.exe`, 설치 스크립트) | `--input-format stream-json --output-format stream-json` → NDJSON. `init`(`conversation_id`)·`step_update`(`step_type:"agent_response"`의 `text_delta` 조각)·`result`(`status` SUCCESS·ERROR·CANCELED…·`response`·`error` 문자열·`usage`). 실패하면 종료 코드 3과 stderr `error: …` | 도구를 끄는 플래그가 없다. 작업 폴더의 에이전트 정의 `.agents/agents/justpdf-reader.md`(`tools: []`·`mcpServers: []`·`subagent: false`)를 `--agent`로 고르고, `--settings`(이번 실행만·저장 안 함: `toolPermission:"strict"`·`allowNonWorkspaceAccess:false`·셸·파일·URL·MCP 모두 `deny`) · `--disable-slash-commands`. `--dangerously-skip-permissions`·`--mode`는 쓰지 않는다 | stdin `{"event":"user","message":{"content":"…"}}` 한 줄. 이미지는 보내지 않는다 |
| ~~Gemini CLI~~ (없앰 → Antigravity CLI) | **미설치** — 공식 문서 기준, 미검증 | stdin이 TTY가 아니면 헤드리스. `-o stream-json` → `init`·`message`(`role`·`content`·`delta`)·`tool_use`·`tool_result`·`error`·`result`(`status`·`stats`). 종료 코드 0/1/42/53 | `--approval-mode plan`(읽기 전용 계획 모드) · `--skip-trust`. 도구 전체를 끄는 플래그·세션 미저장 플래그는 없다 | stdin 텍스트. 이미지는 보내지 않는다 |

- **`--bare`(Claude)는 쓰지 않는다.** `ANTHROPIC_API_KEY`가 있어야 해서 구독(OAuth) 로그인으로는 동작하지 않는다.
- **Codex `--disable`은 모르는 기능 이름이면 실행 전체가 실패한다**("Unknown feature flag"). 그래서 실행 파일마다 `codex features list`(이름·단계·켜짐 3열)를 한 번 읽어, 실제로 있는 기능만 끈다. 버전이 바뀌어도 깨지지 않는다.
- **Codex `unified_exec`는 `--disable`로도 꺼지지 않는다**(강제 true). 이 부분은 `--sandbox read-only`(쓰기·네트워크 차단 샌드박스)와 빈 작업 폴더로 막는다. 남은 위험으로 기록한다.
- **Gemini**: 공지에 따르면 2026-06-18부터 무료·Google One 사용자의 Gemini CLI는 Antigravity CLI로 바뀌었다. 미설치라 실제 사양을 확인하지 못했다. 문서 사양으로 프리셋을 두되 "미검증"으로 표시하고, 맞지 않으면 사용자 지정(Custom) 프리셋을 쓰게 한다.
- **Antigravity CLI로 교체** (2026-12-09, `feat/antigravity-cli`): Gemini CLI 프리셋(`gemini-cli`)을 없애고 실제 설치본(agy 1.5.26)으로 확인한 `antigravity-cli` 프리셋을 두었다.
  - 잠그지 않은 agy는 셸 명령·파일 쓰기·작업 폴더 밖 파일 읽기·URL 가져오기·웹 검색을 했다. 위 두 겹(도구 없는 에이전트 정의 + 거부 설정)으로 실행하면 도구가 0개가 되는 것을 확인했다.
  - 사용자 메시지가 약 191,580바이트를 넘으면 알리지 않고 잘라 낸다(`<truncated N bytes>`, 종료 코드 0). Rust가 180,000바이트에서 `too_large`로 막고, 프리셋 컨텍스트 창은 40,000토큰으로 둔다.
  - 대화를 프롬프트째 디스크(`~/.gemini/antigravity-cli`, 한 번에 약 0.5 MB)에 저장하고 끄는 플래그가 없다. 출력의 `conversation_id`를 읽어 두었다가 끝·오류·멈춤 뒤에 `agy conversations clean --yes <ID>`(플래그가 ID보다 먼저)로 지운다.
  - 모델은 계정마다 달라 고정 목록을 두지 않는다. `agy models`(`id<TAB>표시 이름`)를 `agent_models` 명령으로 받아 설정의 모델 드롭다운에 쓴다([연결 테스트] 성공 뒤·[목록 새로고침]).
  - 예전 설정의 `gemini-cli` 공급자는 읽을 때 `antigravity-cli`로 바꾼다(id·활성 공급자·사용자가 지은 이름은 두고, 모델·실행 파일 경로·컨텍스트 창은 기본값).
- **MCP 등록 명령**:
  - Claude Code(`claude mcp add --help`로 확인): `claude mcp add --transport http <이름> <URL> --header "Authorization: Bearer …"`.
  - Codex(`codex mcp add --help`로 확인): `codex mcp add <이름> --url <URL> --bearer-token-env-var <변수>`. Codex는 토큰을 환경 변수로만 받으므로 `setx JUSTPDF_MCP_TOKEN …`도 함께 안내한다.
  - Cursor: `mcp.json`의 `url` + `headers` 형식.
  - Antigravity: `mcp_config.json`의 `serverUrl` + `headers` 형식(공식 문서 기준).

**결정 1 — 통합 편집 액션 엔진** (`src/services/agents/`, 웹뷰)
- 사이드 채팅(HTTP API·CLI)과 MCP가 같은 엔진을 쓴다. 흐름은 **해석 → 제안 → 적용**이다.
  - **해석**: 도구 호출의 쪽 번호·글자를 지금 문서 기준으로 풀어 `pageId` 기반 작업 목록(제안)으로 만든다. 잘못된 인자는 여기서 거절한다.
  - **적용**: 작업 목록 전체를 `commit()` 한 번에 넣는다. Undo 한 번(Ctrl+Z)으로 통째로 되돌아간다. 적용할 때 대상 쪽이 아직 있는지 다시 확인한다.
- **권한 모드** `settings.ai.editMode`(`'read-only' | 'ask' | 'auto'`, 기본 `ask`)는 하나다. AI 패널 위쪽과 설정 > 외부 연동(MCP)에서 같은 값을 바꾼다.
  - **read-only**: 쓰기를 모두 거절한다.
  - **ask**: 제안 카드를 띄우고 [적용]/[거절]을 기다린다. MCP에는 `{status:"pending_approval", proposalId, summary}`를 바로 돌려준다.
  - **auto**: 바로 적용하고 "AI가 N쪽을 수정했습니다" 알림에 [방금 편집 되돌리기 (Ctrl+Z)]를 단다. 이 버튼은 그 커밋이 히스토리 맨 위일 때만 되돌린다. 그 뒤에 다른 편집이 있으면 안내만 한다.
- **도구 9종**: `edit_text`·`add_text_box`·`add_highlight`·`add_sticky_note`·`rotate_pages`·`reorder_pages`·`delete_pages`·`mark_redaction`·`jump_to_page`.
  - `edit_text`는 기존 본문 수정 생성 경로를 공용 함수(`buildSmartEditDraft`)로 빼서 함께 쓴다. 줄 단위 run·기준선·글꼴 추정·Auto-Mask 색 추정이 그대로다. 대상 글자는 한 줄 안에 있어야 한다. 화면에 그려지지 않은 쪽은 레드액션 이후 래스터(`rasterizeForOcr`)로 색을 추정한다.
  - `jump_to_page`는 문서를 바꾸지 않는 보기 이동이라 히스토리에 남지 않는다. read-only는 거절하고, ask·auto는 바로 실행한다(제안 카드 없음).
  - `mark_redaction`은 마스킹 표시(`RedactionAnnotation`)만 만든다. **영구 마스킹(평탄화 확정)과 디스크 저장(Ctrl+S)은 엔진에 도구가 없다.** 사용자만 실행할 수 있다.
- **누출 방지(검색 오라클 차단)**: 글자 위치를 찾을 때(`edit_text`·`add_highlight`·`mark_redaction` 텍스트·`search_document`) 가린 영역과 겹치는 일치는 버린다. 마스킹 문구 목록에 든 문구도 버린다. 그래서 AI가 "이 글자가 가려진 자리에 있나"를 성공·실패로 떠볼 수 없다.
- **채팅 액션 블록**: ask·auto 모드의 direct(호출 1회) 실행에만 시스템 프롬프트에 편집 도구 설명을 넣는다. 모델이 답 끝에 ```` ```justpdf-actions ```` JSON 배열 블록을 쓰면, 답에서 떼어 엔진으로 넘긴다. read-only 모드는 설명을 넣지 않고, 블록이 와도 무시한다(답에서는 떼고 안내만 남김).
- **제안 카드의 전후 미리 보기**: 대상 쪽(최대 2쪽)을 현재 모델과 제안을 적용한 가상 모델(immer `produce`, 커밋 없음)로 각각 `compileDocument(…, { pageIds })` → pdf.js 썸네일로 그린다. 저장본과 같은 파이프라인이라 실제 결과와 같다. 글자 수정은 "전 → 후" 글로, 쪽 순서·삭제는 쪽 번호 줄로도 보여 준다.

**결정 2 — 로컬 CLI 브리지** (`src-tauri/src/services/agents/`, `commands/agents.rs`)
- **인자는 Rust가 정한다.** 프리셋별 인자 표가 Rust에 있다. 웹뷰가 넘기는 것은 프리셋 ID, 모델 이름(`[A-Za-z0-9._:/-]{1,100}`만 허용), stdin 내용, 이미지 PNG 바이트뿐이다. 사용자 글(프롬프트·문맥)은 인자에 절대 들어가지 않고 **stdin**으로만 간다(32 KB 명령줄 한도 회피).
- **실행 파일 허용 목록**: 실행할 수 있는 파일은 두 가지뿐이다.
  - Rust가 PATH(`PATHEXT`의 `.exe`·`.cmd`·`.bat`)에서 찾은 `claude`·`codex`·`agy`(처음에는 `gemini` — Antigravity CLI로 교체).
  - 사용자가 네이티브 파일 대화상자로 고른 파일(앱 데이터 `agent_grants.json`에 보관).
  - 웹뷰가 임의 경로를 넘기면 `not_granted`로 거절한다(Phase 6 파일 허용 목록과 같은 원칙).
  - Custom 프리셋의 인자는 사용자가 적은 배열을 그대로 넘긴다(셸 없음). `{image}` 자리표시자만 바꾼다.
- **셸 문자열 보간 없음**: `tokio::process::Command`에 실행 파일과 인자 배열을 직접 넘긴다. npm이 설치한 `.cmd` 심은 Rust 표준 라이브러리의 배치 인자 이스케이프 경로로 실행한다(BatBadBut 수정 이후 위험한 인자는 실행 전에 거부). 우리 인자는 고정 플래그·검증한 모델 이름·우리가 만든 임시 경로뿐이다.
- **프로세스**:
  - `CREATE_SUSPENDED | CREATE_NO_WINDOW`로 만든다.
  - 일시 중지 상태에서 Job Object(`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)에 넣고, 스레드 스냅샷으로 주 스레드를 찾아 재개한다. 그래서 손자 프로세스가 Job 밖에서 생길 틈이 없다.
  - 멈춤·탭 닫기·창 닫기·새로고침·앱 비정상 종료(Job 핸들 닫힘) 때 `TerminateJobObject`로 트리 전체를 끝낸다.
- **스트리밍**: stdout은 받은 조각을 그대로 Tauri `Channel` raw 메시지로 보낸다(모으지 않음). UTF-8 경계는 웹뷰의 `TextDecoder({stream:true})`가 잇는다. stdin은 별도 작업으로 쓰고 닫는다(64 KB 넘는 입력도 파이프가 막히지 않음). stderr은 오류 안내용으로 마지막 4 KB만 보관하고 기록하지 않는다.
- **임시 폴더**: 실행마다 `%TEMP%\justpdf-agent-<무작위>\`를 만든다.
  - `work\`(빈 폴더)는 cwd이자 `-C`다.
  - `input\page.png`는 레드액션을 적용한 스냅샷이고, Codex의 `-i`·Custom의 `{image}`에만 쓴다.
  - 끝·취소·오류 어느 경우든 폴더째 지운다. 앱이 그 전에 죽었을 때를 대비해 다음 실행 때 오래된 `justpdf-agent-*`도 지운다.
- **출력 해석(웹뷰)**: 프리셋별 줄 파서가 조각을 `ChatFn`의 `onDelta`로 바꾼다. 그래서 기존 러너·실행 계획 카드·청킹·`***` 마스킹·메모 삽입·Markdown+KaTeX를 그대로 쓴다.
  - Claude: `text_delta`.
  - Codex: `agent_message` 항목 단위.
  - Antigravity: `step_update`(`agent_response`) `text_delta`(처음에는 Gemini `message` `delta`).
  - Custom: stdout 그대로.
- **설정 > AI**: CLI 에이전트 영역을 둔다. [자동 찾기] (PATH)·버전 표시·[직접 선택] (대화상자)·[연결 테스트](제한 플래그 그대로 짧은 질문 1회). 웹은 "데스크톱 설치본 전용 기능"으로 표시한다.

**결정 3 — 내장 로컬 MCP 서버** (`src-tauri/src/services/mcp/`, `commands/mcp.rs`)
- `hyper` 1(HTTP/1.1)로 `127.0.0.1:<포트>`(기본 39217)에만 바인딩한다. **기본값은 꺼짐**이다. 켜 두면 다음 실행 때도 켜진다(`mcp.json`).
- **Streamable HTTP(상태 없음)**:
  - `POST /mcp`에 JSON-RPC 요청 하나를 받고 `application/json`으로 답한다. 알림·응답만 오면 202다.
  - `GET`·`DELETE`는 405다(서버 → 클라이언트 SSE 스트림 없음, 세션 ID 없음).
  - 프로토콜 버전은 `2025-11-25`·`2025-06-18`·`2025-03-26`을 받는다. `MCP-Protocol-Version` 헤더가 이 밖이면 400이다.
  - 메서드는 `initialize`·`ping`·`tools/list`·`tools/call`이다. 배치(배열)는 -32600으로 거절한다.
- **검사 순서**: 아래 순서로 막는다. 401·403 응답 본문에는 이유 한 줄만 넣는다.
  1. `Host`가 `127.0.0.1`/`localhost`(+포트)가 아니면 403.
  2. `Origin`이 있는데 `http://127.0.0.1:<포트>`·`http://localhost:<포트>`가 아니면 403(DNS 리바인딩·브라우저 페이지 차단).
  3. `Authorization: Bearer <토큰>`이 없거나 다르면 401(상수 시간 비교).
  4. 본문 4 MB 초과면 413.
- **토큰**: 처음 켤 때 OS CSPRNG(`getrandom`) 32바이트를 base64url(43자)로 만든다. 앱 데이터 `mcp.json`에 Rust만 읽고 쓴다. 웹뷰는 사용자가 [복사]·[보기]·설정 조각 복사를 누를 때만 받는다. [재발급]하면 이전 토큰은 즉시 무효다. 로그·오류 문구에 넣지 않는다.
- **웹뷰 브리지**: 웹뷰가 시작할 때 `mcp_attach(Channel)`로 통로를 건다.
  - Rust가 `{id, tool, args}`를 보내고, 웹뷰는 엔진·읽기 도구를 실행한 뒤 `mcp_respond(id, result)`로 돌려준다.
  - 60초 안에 답이 없으면 도구 오류다. 새로고침·창 닫기 때는 대기 중인 요청을 모두 오류로 끝낸다.
- **접근 범위는 지금 열린 탭뿐이다.** 도구는 `tabId`(생략 = 활성 탭)로만 문서를 고른다. 파일 경로를 받는 도구는 없고, 결과에도 경로를 넣지 않는다(제목만). `file_grants.rs` 목록은 MCP 쪽에서 읽을 방법이 없다.
- **읽기 도구(모두 마스킹 후)**: `list_open_documents`·`get_active_context`·`read_pages`·`search_document`·`get_page_image`, 그리고 제안 상태 확인용 `get_proposal_status`를 추가했다.
  - `read_pages`는 `prepareContext`(`***` 치환·`effectiveOcr`)를 그대로 쓰고, 한 번에 20쪽·20만 자까지다.
  - `search_document`는 마스킹 이후 글에서만 찾는다.
  - `get_page_image`는 `rasterizeForOcr`(레드액션 채움)로 그린 PNG다(긴 변 ≤ 1568 px).
- **쓰기 도구**: 결정 1의 엔진과 권한 모드를 그대로 따른다.
- **설정 > 외부 연동 (MCP)**:
  - 켜기·끄기, 포트·상태, 3단계 모드, 토큰 복사·재발급.
  - Claude Code·Codex·Cursor·Antigravity용 설정 조각·등록 명령 원클릭 복사.
  - 웹은 "데스크톱 설치본 전용 기능"으로 표시한다.

**결정 4 — 등록·단축키**
- 새 Rust 명령은 `build.rs` `APP_COMMANDS`와 `capabilities/default.json`에 하나씩 등록한다. 웹뷰에는 여전히 shell·fs 플러그인 권한이 없다.
- 단축키 레지스트리에 두 명령을 더했다.
  - `ai.cycleEditMode`(AI 편집 권한 모드 순환, **Ctrl+Shift+.**).
  - `settings.mcp`(외부 연동(MCP) 설정 열기, **Ctrl+Shift+,**).

### 구현 중 확정한 변경 (Phase 7)
`phase-7/agents-mcp` 브랜치, v0.7.0. 위 "착수 전 확정 사양"과 달라졌거나 구체화한 점만 적는다.

**실행 파일 찾기** (`services/agents/detect.rs`)
- PATH만이 아니라 알려진 설치 위치도 본다. 순서는 아래와 같고, 먼저 있는 것을 쓴다.
  1. PATH의 절대 경로 폴더(상대 경로 항목은 건너뜀 — 현재 폴더의 파일이 끼어들지 않게).
  2. `%USERPROFILE%\.local\bin\<이름>.exe`(Claude Code 네이티브 설치).
  3. `%APPDATA%\npm\<이름>.cmd`(npm 전역 설치).
  4. `%LOCALAPPDATA%\Microsoft\WindowsApps\<이름>.exe`(앱 실행 별칭).
  5. Codex만: Microsoft Store 패키지 `OpenAI.Codex_2p2nqsd0c76g0`의 `app\resources\codex.exe`.
- 허용 목록 판정(`authorize`)은 "지금 다시 찾은 결과와 같은 파일" 또는 "대화상자로 고른 파일"이다. 웹뷰가 같은 경로 문자열을 넘겨도 다시 찾은 결과와 다르면 `not_granted`다.

**이미지**: 영역 스냅샷은 PNG·JPEG(12 MB 이하)를 받는다. 임시 폴더의 파일 이름은 `input\page.png|jpg`다. 서명(매직 바이트)으로 형식을 정하고 둘 다 아니면 거절한다.

**MCP 서버 세부** (`services/mcp/`)
- 검사 순서: ① Host → 403 ② Origin → 403 ③ Bearer(상수 시간 비교) → 401(`WWW-Authenticate: Bearer`) ④ 경로 `/mcp` 아님 → 404 ⑤ POST 아님 → 405(`Allow: POST`) ⑥ 모르는 `MCP-Protocol-Version` → 400 ⑦ JSON이 아닌 `Content-Type` → 415 ⑧ 4 MB 초과(Content-Length와 실제 읽은 양 모두) → 413 ⑨ JSON 해석 실패 → 400(-32700).
- 응답에는 CORS 헤더가 없고 `Cache-Control: no-store`·`X-Content-Type-Options: nosniff`를 붙인다. 헤더 읽기 10초·본문 30초 시간 제한이 있다. 루프백이 아닌 상대 주소는 연결을 받자마자 닫는다(바인딩이 127.0.0.1이라 원래 올 수 없지만 한 번 더 막음).
- 웹뷰 브리지: 동시에 기다리는 도구 호출은 8개까지(넘으면 "Too many tool calls…" 도구 오류). HTTP 클라이언트가 연결을 끊으면 대기 항목을 바로 지운다.
- `initialize`의 `clientInfo.name`은 제어 문자를 빼고 길이를 잘라 상태로 보여 준다(설정 화면: 실행 여부·주소·웹뷰 연결·요청 수·마지막 요청 시각·마지막 클라이언트).
- 토큰은 `Debug` 출력도 `Token(***)`이다. 포트는 1024 이상, 기본 39217. 다른 프로그램이 쓰는 포트면 "포트 N을(를) 다른 프로그램이 쓰고 있습니다. 다른 포트를 고르세요."로 꺼진 상태를 유지한다.
- 도구 목록은 `src/services/agents/tools.json` 한 파일에서 나온다(Rust는 `include_str!`, `$defs`를 펼쳐 넣음). 읽기 6개 + 쓰기 9개 = **15개**. 읽기 도구에는 `readOnlyHint`, `delete_pages`에는 `destructiveHint`를 붙인다. 좌표를 받는 쓰기 도구에는 좌표계 설명을 덧붙인다.
- 읽기 결과에는 경로가 없고(탭 ID·제목·쪽 수·활성·저장 안 함·준비 여부만), 모르는 인자는 거절한다(`path`·`file` 같은 인자로 디스크를 가리킬 수 없음).
- `search_document`의 결과는 가린 글자를 찾을 때와 없는 글자를 찾을 때 똑같다(검색어 되돌림만 다름). 존재 여부도 새지 않는다.

**모의 CLI** (`src-tauri/examples/mock_agent_cli.rs`)
- 실제 유료 구독·외부 앱 없이 CLI 브리지를 재현한다. `cargo test`(`--lib` 없이)가 examples를 함께 빌드하고, Rust 테스트·데스크톱 E2E가 이 파일을 `claude.exe`·`codex.exe`·`agy.exe`로 복사해 쓴다. `npm run test:desktop`은 먼저 `cargo build --release --example mock_agent_cli`를 돌린다.
- 첫 인자로 동작을 고른다(`--version`·`stream-korean`·`report`·`args`·`tree`·`sleep`·`flood`·`fail`·`models`·`conversations clean`). 그 밖은 실제 CLI 인자 형식(Claude stream-json·Codex JSONL·Antigravity stream-json·평문)을 흉내 낸다. Antigravity 형식은 에이전트 정의·`--settings` 거부 목록을 검사해 보고하고, `conversations clean`으로 받은 ID를 실행 파일 옆 `agy-cleaned.log`에 남긴다(대화 기록 정리 검증).
- 답 내용: 프롬프트에 `MOCK:ACTIONS <JSON>` 줄이 있으면 편집 블록을 돌려준다. 없으면 받은 프롬프트를 되돌려 준다(마스킹 검증). 되돌리는 글의 ```` ``` ````는 `'''`로 바꿔 시스템 지시문의 예시 블록이 편집으로 읽히지 않게 한다. 16 KB를 넘으면 크기·해시·끝부분만 보고한다. 답 끝에 작업 폴더·항목 수·콘솔 창·Job 여부 보고 줄을 붙인다.

**실측** — (실제 빌드한 설치본, `npm run test:desktop` 85개 검사 모두 통과. Phase 7에서 34개 추가)
- **크기**: 설치 파일 22.88 MiB → 22.99 MiB, 실행 파일 26.50 MB → 26.83 MB(hyper·MCP 서버·에이전트 브리지). 모의 CLI는 설치본에 들어가지 않는다(examples).
- **CLI 브리지** (PATH 맨 앞의 모의 CLI를 앱이 자동으로 찾음, 버전 `9.9.9 (Mock Agent)`):
  - 허용 목록 밖 `cmd.exe`는 프로세스를 띄우기 전에 `not_granted`로 거절된다.
  - 스캔 문서(OCR) 질문 → 2.8초 동안 화면 갱신 42회(스트리밍), U+FFFD 0개. 작업 폴더는 `%TEMP%\justpdf-agent-…\work`(항목 0개), 콘솔 창 없음, Job 개체 안.
  - 2쪽 OCR 낱말 "4127"을 마스킹 표시하면 보낸 글에 "4127"이 없고, 1쪽 "(내선 4127)"은 `***`로 바뀐다(안내: 가린 자리 3곳 제외, 다른 곳 1번 치환).
  - [중지] → 답 `aborted`, 모의 CLI 프로세스 1개 → 0개.
  - 77,900바이트 stdin(64 KB 초과)이 끝까지 전달된다.
  - `MOCK:ACTIONS`(메모 + 형광펜) → 확인 후 적용 모드에서 제안 카드 1개, 문서 그대로 → 카드 [적용] → 주석 2개(메모 origin `ai`) → Ctrl+Z 한 번에 0개.
- **MCP** (이 스크립트가 HTTP 클라이언트):
  - 기본 꺼짐 → 켜면 `http://127.0.0.1:<포트>/mcp`. `Get-NetTCPConnection`의 듣는 주소는 127.0.0.1 하나다. LAN 주소 2개로는 ECONNREFUSED.
  - 토큰 없음·틀림 401(`WWW-Authenticate: Bearer`). Host `evil.example`·`localhost.evil.example`, Origin `https://evil.example`·`null`은 토큰이 맞아도 403. Host·Origin이 `localhost:<포트>`면 200. 어느 응답에도 `Access-Control-*`가 없다.
  - `tools/list` 15개. `read_pages`(스캔 3쪽, 838자)에 "4127" 없음·`***` 있음. "4127" 검색 결과는 없는 글자 검색과 같다(total 0).
  - `get_page_image` 2쪽 PNG(1109×1568)의 마스킹 영역 중심 픽셀 rgb(0,0,0), 여백 rgb(244,243,239).
  - 없는 탭·닫은 탭 ID, `path`·`file` 인자는 모두 도구 오류. 응답 18개(3.3 MB, 이미지 포함) 어디에도 작업·문서·데이터 폴더 경로·가린 낱말·토큰이 없다.
  - 읽기 전용 → `edit_text` 거절. 확인 후 적용 → `pending_approval` + AI 패널 카드 → [적용] → `get_proposal_status` = applied. 자동 적용 → `add_sticky_note` 바로 applied(origin `ai`) → Ctrl+Z로 그것만 되돌림. `mark_redaction` → 표시만, 바로 읽기 도구에서도 가려짐.
  - 디스크의 원본 두 파일은 바이트 단위로 그대로다(탭은 저장 안 함 상태). 토큰은 데이터 폴더 `mcp.json`에만 있고 localStorage·sessionStorage·콘솔·프로세스 출력에는 없다. 끄면 포트가 닫힌다.
- **단위 테스트**: Vitest 660개(66파일), Rust 72개(`cargo test`), clippy 경고 0.

---

## 1. 기술 스택 (2026-12 기준 최신 안정 버전 확인)

| 영역 | 패키지 | 버전 | 비고 |
|---|---|---|---|
| Core | react / react-dom | 19.3 | |
| 빌드 | vite / @vitejs/plugin-react | 8.4 / 6.3 | Node 22.12+ 필요 (현재 22.17 ✓) |
| 언어 | typescript | 7.0 | Go 네이티브 컴파일러. `baseUrl` 제거됨 → `paths`만 사용 |
| 스타일 | tailwindcss / @tailwindcss/vite | 4.3 | CSS-first 설정(`@theme`), `@custom-variant`로 dark/sepia |
| 아이콘·MD | lucide-react / react-markdown / remark-gfm | 1.88 / 10.1 / 4.0 | |
| 수식 | remark-math / rehype-katex / katex | 6.0 / 7.0 / 0.16.47 | v0.6.1 채택. AI 응답·메모 Markdown의 `$…$`·`$$…$$`. CSS·woff2 글꼴을 번들에 포함(CDN 없음) |
| PDF 렌더 | pdfjs-dist | **6.5** | ⚠ v6 변경점은 아래 참고 |
| PDF 편집 | pdf-lib / @pdf-lib/fontkit | 1.17.1 / 1.1.1 | 2021년 이후 릴리스 없음(안정적이지만 유지보수 중단) → 리스크 항목 참고 |
| ZIP | 자체 스트리밍 STORE 작성기 (+ jszip 3.10은 테스트 검증용 devDependency) | — | 원칙 P6 참고 |
| 한글 폰트 | 나눔고딕 Regular/Bold (OFL, 정적 TTF) | — | `npm run fetch-assets`, SHA-256 검증, 서브셋 임베딩 |
| OCR | onnxruntime-web | 1.31 | `onnxruntime-web` 진입점을 `onnxruntime-web-use-extern-wasm` 조건으로 해석(`ort.min.mjs`, wasm 미포함). 런타임 `.mjs`/`.wasm`은 `env.wasm.wasmPaths` = `vendor/ort/`. EP `['webgpu', 'wasm']`, WASM 자동 폴백 |
| 상태 | zustand / immer | 5.1 / 11.2 | Immer 패치로 Undo/Redo |
| 저장 | idb | 8.0 | |
| 정렬 DnD | @dnd-kit/core · sortable | 6.3 / 10.0 | 썸네일·탭·이미지 목록 재정렬 (직접 구현 대비 접근성·터치 지원) |
| 자산 복사 | `scripts/copy-vendor-assets.mjs` (postinstall) | — | pdf.js cmaps/폰트/wasm/icc를 `public/vendor`로 복사 (오프라인 동작). Phase 1에서 플러그인 대신 스크립트로 변경해 Vite 8 호환성 위험을 없앰 |
| 테스트 | vitest | 5.1 | |
| 테스트 (교차 엔진) | @embedpdf/pdfium | 2.15.1 | MIT. Chrome PDF 엔진(PDFium) WASM — devDependency, 앱 번들에는 들어가지 않음 |

**pdf.js v6에서 확인한 변경점** (설치 후 타입 정의로 직접 확인):
- 문서 해제는 `PDFDocumentProxy.destroy()`가 아니라 **`loadingTask.destroy()`** 로 한다. `PDFDocumentProxy`에는 `destroy()`가 없다.
- `getDocument`의 `isEvalSupported` 옵션은 없어졌다. 대신 `cMapUrl`, `standardFontDataUrl`, **`wasmUrl`**(JBIG2/OpenJPEG/QCMS), **`iccUrl`** 을 로컬 경로로 지정한다.
- `page.render({ canvas, viewport, transform })`: `canvas`를 넘기는 방식이 기본이고 `canvasContext`는 선택 사항이다.
- `TextLayer` 클래스는 v4와 같은 API다(`new TextLayer({ textContentSource, container, viewport }).render()`).
- `RendererWorker`(오프스크린 렌더 워커, `enableWebGPU` 옵션)가 새로 생겼다. Phase 1에서 실험만 하고, 기본은 표준 캔버스 렌더로 둔다.
- `getDocument({ data })`는 버퍼를 워커로 **transfer(detach)** 한다. 원본 `Uint8Array`는 pdf-lib 내보내기와 IndexedDB 저장에도 쓰므로 **pdf.js에는 항상 `bytes.slice()` 복사본**을 넘긴다.

**대상 브라우저**: Chromium 계열(Chrome/Edge) 최신을 1순위로 한다. Tauri v2의 Windows 웹뷰(WebView2)도 Chromium이라 일치한다. Firefox/Safari는 best-effort로 두고, File System Access API가 없으면 다운로드로, WebGPU가 없으면 WASM으로 폴백한다.

---

## 2. 아키텍처 개요

```
┌──────────────────────────── UI (React 19) ─────────────────────────────┐
│ features/  titlebar · ribbon · viewer · sidebar · organize · convert …  │
│            ▲ 구독(selectors)                      │ 액션 호출            │
└────────────┼──────────────────────────────────────┼─────────────────────┘
┌────────────┴──────── store/ (Zustand) ────────────▼─────────────────────┐
│ documents(모델·히스토리·보기) · ui · settings · ocr · ai · signatures · clipboard │
│   └ 모든 문서 변경 = commit(recipe) → immer 패치 → Undo/Redo               │
└────────────┬───────────────────────────────────────────────┬────────────┘
             │ 순수 데이터                                     │ 비직렬화 런타임 객체
┌────────────▼────────── services/ ───────────────────────────▼───────────┐
│ pdf/      DocumentRegistry(sourceId→PDFDocumentProxy) · RenderScheduler  │
│ export/   compile(DocModel+원본바이트 → PDF 바이트) · redaction · gc      │
│ ocr/      OcrService ─▶ [Web Worker: onnxruntime-web PaddleOCR]          │
│           vision/ (chat-vision · mistral-ocr · upstage-parse)            │
│ ai/       AiClient(SSE) · contextBuilder · mapReduce                     │
│ persistence/ idb · autosave · AssetStore(assetId→Blob)                   │
│ platform/ ── StorageAdapter ── NetworkAdapter ──┐                         │
└──────────────────────────────────────────────────┼─────────────────────┘
                 웹: FSA API / fetch + Vite 프록시 │ Tauri: plugin-fs / plugin-dialog / plugin-http
┌──────────────────────────────────────────────────▼─────────────────────┐
│ lib/ (순수 함수, React·DOM·pdf.js 무의존) coords · annotations · text · sse … │
└─────────────────────────────────────────────────────────────────────────┘
```

**계층 규칙**
1. `lib/`는 아무것도 import하지 않는다(타입 제외). 모든 수학·파싱 로직이 여기 있고 100% 단위 테스트 대상이다.
2. `services/`는 React를 모른다. 스토어는 액션 계층에서만 서비스를 호출한다.
3. `features/`(UI)는 `window.fetch`, `showSaveFilePicker`, `localStorage`를 **직접 호출하지 않는다**. 반드시 `Platform` 컨텍스트를 거친다. Tauri 전환 시 수정 범위가 `services/platform/tauri/` 하나로 끝나게 하기 위해서다.
4. 무거운 객체(PDFDocumentProxy, 캔버스, Worker, Blob)는 스토어 밖의 레지스트리에 둔다. 스토어에는 직렬화 가능한 데이터만 둔다.

---

## 3. 폴더 구조

```
justpdf/
├─ index.html
├─ package.json
├─ vite.config.ts              # React · Tailwind v4 · 정적 자산 복사 · 프록시 플러그인
├─ tsconfig.json · tsconfig.app.json · tsconfig.node.json
├─ server/                     # Vite dev/preview 미들웨어 (Node 전용, 앱 번들 미포함)
│  ├─ proxyPdf.ts              # GET  /api/proxy-pdf?url=…
│  ├─ proxyApi.ts              # POST /api/proxy  (AI/OCR API CORS 우회, SSE 패스스루)
│  └─ requestGuards.ts         # 동일 출처·Host 검사, URL 검증, 크기/시간 제한
├─ scripts/
│  └─ fetch-assets.mjs         # 나눔고딕 · (Phase 5) PaddleOCR ONNX 모델 다운로드 + SHA-256 검증
├─ public/
│  ├─ fonts/                   # NanumGothic-Regular.ttf / -Bold.ttf + OFL (스크립트로 받음, git 제외)
│  ├─ models/ocr/              # det.onnx · rec_korean.onnx · dict.txt (스크립트로 받음, git 제외)
│  └─ vendor/                  # pdfjs/{cmaps,standard_fonts,wasm,iccs} · ort/ort-wasm-simd-threaded.jsep.{mjs,wasm}
│     ※ vendor/는 플러그인 없이 scripts/copy-vendor-assets.mjs(npm postinstall, node_modules에서 복사)가 채운다.
│       ORT wasm은 이 한 곳에만 있다(v0.6.1에서 dist/assets 중복 제거)
├─ docs/DESIGN.md              # 이 문서
└─ src/
   ├─ main.tsx · App.tsx · index.css
   ├─ app/
   │  ├─ PlatformProvider.tsx  # Storage/Network 어댑터 주입
   │  ├─ shortcuts.ts          # 전역 단축키 맵 + 디스패처
   │  └─ bootstrap.ts          # pdf.js 워커 설정, 복구 세션 확인
   ├─ types/                   # ✅ brand · geometry · annotations · document · errors (+ __typetests__)
   ├─ lib/                     # 순수 함수
   │  ├─ coords/               # ✅ matrix · viewport · rect (+ 테스트 2종)
   │  ├─ annotations/          # ✅ handlers(계약) · geometry(타입별 bounds/hitTest/translate) · eraser
   │  ├─ text/                 # textRuns(본문 런 그룹핑) · search · tokens(토큰 추정) · chunking
   │  ├─ pages/selector.ts     # "1-3, 5, 8-" 파서
   │  ├─ url/normalizePdfUrl.ts# arXiv abs→pdf 등
   │  ├─ sse.ts                # SSE 스트림 파서
   │  ├─ color.ts              # 배경색 샘플링(중앙값) · hex↔rgb
   │  └─ id.ts                 # ✅
   ├─ services/
   │  ├─ platform/             # ✅ 인터페이스 · web/ (Phase 1) · tauri/ (Phase 6)
   │  ├─ pdf/                  # pdfjs · DocumentRegistry · RenderScheduler · CanvasPool · textIndex · snapshot
   │  ├─ export/               # compile · fonts · writers/ · redaction · forms · searchableText · gc · compress · convert
   │  ├─ ocr/                  # OcrService · local/(protocol ✅ · ocr.worker · det · rec · postprocess) · vision/
   │  ├─ ai/                   # AiClient · providers · prompts · contextBuilder · mapReduce
   │  ├─ agents/               # (Phase 7) 편집 엔진 engine · 도구 tools.json · 액션 블록 · CLI 브리지·파서 · MCP 도구·브리지·설정 조각
   │  ├─ persistence/          # db(idb 스키마) · autosave · recovery · AssetStore
   │  └─ print.ts
   ├─ store/
   │  ├─ contracts.ts          # ✅ 전체 스토어 계약
   │  ├─ documents/            # store · history · actions/{annotations,pages,forms,metadata} · selectors
   │  └─ ui.ts · settings.ts · ocr.ts · ai.ts · signatures.ts · clipboard.ts
   ├─ features/
   │  ├─ titlebar/             # TabBar · QuickAccess · OpenUrlDialog
   │  ├─ ribbon/               # Ribbon · tabs/{Home,Edit,Comment,Organize,Convert,Protect,Ai}Tab
   │  ├─ viewer/               # Viewport · PageView · PageCanvas · TextLayer · FormLayer
   │  │                        # AnnotationLayer(SVG) · SearchBar · FloatingPropertyBar · tools/*
   │  ├─ annotations/          # svg/(타입별 렌더러) · canvas/(래스터 페인터) · editors/
   │  ├─ sidebar/              # Thumbnails · Outline · AnnotationList
   │  └─ organize/ · convert/ · protect/ · ocr/ · ai/ · settings/
   └─ components/ui/           # Button · Dialog · Popover · Slider · ColorPicker · Toast · Progress …
```

---

## 4. 문서 모델: "원본 불변 + 선언적 편집"

**핵심 결정**: 원본 PDF 바이트는 절대 수정하지 않는다. 사용자가 하는 모든 작업은 [`DocModel`](../src/types/document.ts)이라는 순수 JSON 데이터의 변경이다. PDF 바이트는 **저장·인쇄·변환하는 순간에만** pdf-lib 파이프라인(§10.9)이 원본 + 모델을 합성해서 만든다.

```ts
interface DocModel {
  sources:     Record<SourceId, PdfSource>;     // 원본 PDF들 (병합 시 추가), 바이트는 IndexedDB에 sha256 키로
  pages:       PageRef[];                        // 최종 페이지 순서 = 배열 순서
  annotations: Record<AnnotationId, Annotation>; // 10종 판별 유니온
  formValues:  Record<string, FormValue>;        // AcroForm 값
  metadata:    DocumentMetadata;
  watermarks:  WatermarkSpec[];                  // 선언적 → 미리보기는 오버레이, 반영은 내보내기 시
  headerFooter: HeaderFooterSpec | null;         // {page}/{total}은 내보내기 시 최종 순서로 계산
  ocr:         Record<PageId, OcrPageResult>;    // Searchable PDF용 위치 정보
}

type PageContent =
  | { kind: 'pdf'; sourceId: SourceId; pageIndex: number }  // 어떤 원본의 몇 번째 페이지인가
  | { kind: 'blank'; width: number; height: number };
interface PageRef { id: PageId; content: PageContent; rotation: Rotation }
```

이 구조에서 얻는 것:
- **페이지 재정렬·삭제·회전·복제·병합 = 배열 조작**이라 즉시 반영되고 Undo가 공짜다. 주석은 인덱스가 아니라 `PageId`로 묶여 있어서 페이지를 옮기면 주석도 따라간다.
- **자동 복구**는 모델 JSON과 원본 바이트(sha256 중복 제거)만 저장하면 끝난다.
- **내보내기 결과가 결정적**이다. 같은 모델이면 같은 PDF가 나온다.
- 병합한 외부 PDF도 `sources`에 하나 더 추가될 뿐이다.

---

## 5. 주석·수정 객체 스키마

전체 정의: [src/types/annotations.ts](../src/types/annotations.ts)

**공통 규칙**: ① 좌표는 모두 PDF 사용자 공간(pt) ② 이미지·서명 PNG는 `AssetId`로 참조(Undo 패치와 스냅샷이 가볍다) ③ 순수 JSON ④ `rotation`은 사각형 중심 기준 PDF 반시계 각도.

| `type` | 핵심 필드 | 내보내기 계층 |
|---|---|---|
| `smartTextEdit` | originalRect · originalText · baseline · newText · style · **maskColor** · removeOriginal | 페이지 콘텐츠 |
| `highlight` | **markup**: `highlight \| underline \| strikeout` · rects[] · color · selectedText | PDF 주석 |
| `text` | rect · rotation · content · style(크기·색·굵기·정렬) · background · border | 페이지 콘텐츠 |
| `image` | rect · rotation · assetId · mime · naturalW/H · lockAspectRatio · origin | 페이지 콘텐츠 |
| `drawing` | strokes[{ points: 평탄화 number[], pressures? }] · color · width · tool | PDF 주석 (Ink) |
| `shape` | **중첩 유니온** `shape`: rect·ellipse(rect, rotation) / line·arrow(start, end) | PDF 주석 |
| `signature` | rect · rotation · assetId · signatureId · kind(drawn/uploaded/stamp) | 페이지 콘텐츠 |
| `redaction` | rects[] · fillColor · overlayText · source(area/text/search) | **파괴적 처리** |
| `note` | anchor · content(Markdown) · collapsed · **origin: user \| ai** | PDF 주석 (Text) |
| `link` | rect · target: `{url}` \| `{pageId}` | PDF 주석 (Link) |

- 형광펜·밑줄·취소선은 기하와 데이터 구조가 같아서 `highlight` 하나에 `markup` 판별자를 두었다. `shape`는 도형 종류마다 필요한 기하 필드가 달라서 **중첩 판별 유니온**으로 만들었다. 그래서 `line`에 `rect`를 넣으면 컴파일 에러가 난다.
- 지우개는 객체가 아니라 도구다. 지나간 스트로크를 분할하거나 삭제하는 커밋을 만든다.
- **완전성 강제**: 기하, SVG 렌더, 캔버스 페인터, pdf-lib writer 같은 각 계층은 `{ [K in AnnotationType]: Handler<AnnotationOf<K>> }` 매핑 타입 레지스트리로 구현한다([handlers.ts](../src/lib/annotations/handlers.ts)). 유니온에 새 타입을 추가하면 모든 레지스트리가 컴파일 에러를 낸다. `ANNOTATION_TYPES` 배열과 `ANNOTATION_EXPORT_LAYER`도 `satisfies`로 같은 검사를 받는다.

---

## 6. Zustand 스토어 설계

전체 계약: [src/store/contracts.ts](../src/store/contracts.ts)

| 스토어 | 내용 | 영속성 |
|---|---|---|
| `useDocumentsStore` | 탭 목록·순서·활성 탭, 탭별 `DocModel`·히스토리·보기 상태(줌/스크롤/레이아웃)·선택·페이지 기하 | IndexedDB (autosave) |
| `useUiStore` | 테마, 리본 탭, 활성 도구 + 도구별 옵션, 좌/우 패널, 대화상자, 검색, 드래그 미리보기, 토스트 | 테마·도구 옵션만 localStorage |
| `useSettingsStore` | AI Provider 목록(Base URL·Model·전송 방식), OCR·내보내기 설정, 최근 URL. **API 키는 두지 않는다** | localStorage |
| `keyVault` (스토어 아님, `services/security/keyVault.ts`) | Provider별 API 키. 설정·문서 상태와 격리하고 `subscribe`/`version`으로 UI에 알린다. 콘솔·오류 문구 가림(`secrets()`)의 원천 | localStorage `justpdf.apiKeys.v1` (옵션: 이 세션만 → sessionStorage) |
| `useOcrStore` | OCR 작업 큐·진행률·백엔드(webgpu/wasm) | 휘발 |
| `useAiStore` | 탭별 대화 스레드·스트리밍 상태 | 휘발 |
| `useSignatureStore` | 서명·도장 보관함 메타 (PNG는 IndexedDB assets) | IndexedDB |
| `useClipboardStore` | 앱 내부 객체 클립보드 + OS 클립보드 마커 | 휘발 |

### Undo/Redo: 탭별 Immer 패치 스택

```ts
commit(tabId, '주석 추가', draft => { draft.annotations[id] = ann; }, { coalesceKey? })
```
- 문서 변경은 `commit` 하나로만 들어온다. 내부에서 `produceWithPatches(tab.model, recipe)`로 `patches`와 `inversePatches`를 받아 `history.past`에 넣고 `future`를 비운다. Undo는 `applyPatches(model, inversePatches)`다.
- **병합(coalescing)**: 같은 `coalesceKey`로 800ms 안에 들어온 커밋은 한 항목으로 합친다. 색상 슬라이더 드래그나 양식 타이핑처럼 연속된 입력에 쓴다.
- **드래그 중에는 커밋하지 않는다**: 이동·리사이즈·회전 중에는 `UiStore.interaction`에 미리보기 변환만 두고, pointerup에서 한 번만 커밋한다. 히스토리가 오염되지 않고, 드래그 중 리렌더는 해당 객체로 한정된다.
- 히스토리 상한은 탭당 200 항목이다. 패치는 Immer 구조 공유 덕분에 변경분만 담는다.
- 보기 상태(줌·스크롤), 선택, 검색 결과는 Undo 대상이 아니다.
- 페이지 삭제 같은 복합 작업은 하나의 recipe 안에서 페이지·주석·OCR 결과를 함께 지운다. Undo 한 번이면 전부 돌아온다.

---

## 7. 좌표 변환 모듈

구현: [src/lib/coords/viewport.ts](../src/lib/coords/viewport.ts) · [matrix.ts](../src/lib/coords/matrix.ts) · [rect.ts](../src/lib/coords/rect.ts)

### 7.1 세 좌표계 (타입으로 구분)

| 공간 | 원점·축 | 단위 | 용도 |
|---|---|---|---|
| `pdf` | 좌하단, y↑, 회전 전 원본 | pt (1/72 in) | **모든 저장 데이터**, pdf-lib 내보내기 |
| `viewport` | 페이지 박스 좌상단, y↓, 줌·회전 반영 | CSS px | 포인터 입력, DOM 오버레이 배치 |
| `device` | 캔버스 좌상단 | 백킹 스토어 px (= CSS px × outputScale) | 캔버스 픽셀 샘플링, OCR 입력 이미지 |

`PdfRect`, `ViewportRect` 등은 **팬텀 브랜드 타입**이다. 런타임 비용 없이 공간을 섞으면 컴파일 에러가 나고, 생성자(`pdfRect()`, `viewportRect()`)를 쓰도록 강제한다.

### 7.2 PDF → viewport 행렬 (pdf.js PageViewport와 동일)

```
scale = zoom × (96/72) × userUnit          // 100% = 실제 인쇄 크기
cx, cy = viewBox 중심
회전  [a b c d] (× scale)     표시 크기
  0°  [ 1  0  0 -1]           W × H
 90°  [ 0  1  1  0]           H × W
180°  [-1  0  0  1]           W × H
270°  [ 0 -1 -1  0]           H × W
e = offX − a·cx − c·cy,  f = offY − b·cx − d·cy
(offX, offY) = 축이 바뀌면 (|cy−y0|, |cx−x0|)·scale, 아니면 (|cx−x0|, |cy−y0|)·scale
```
- 역변환은 `invert(matrix)`, 사각형은 네 모서리를 변환한 AABB다. 90° 단위라서 사각형은 정확히 사각형으로 대응한다.
- **표시 회전 = 고유 /Rotate + 페이지 회전(저장) + 보기 회전(비저장)**. `sumRotation()`으로 합산한다.
- pdf.js 렌더러에는 `page.getViewport({ scale: zoom × 96/72, rotation })`을 그대로 넘긴다. 동등성 테스트가 두 결과가 같은 행렬임을 보장한다.

### 7.3 HiDPI · 영역 렌더

- `computeOutputScale(cssW, cssH, dpr, maxPixels)`: DPR을 반영하되 캔버스 픽셀 수가 16.7M을 넘으면 비율을 유지하면서 배율을 낮춘다(`capped: true`). 400% 줌에서 메모리가 폭주하지 않게 한다. 200% 이상 줌에서 화질이 떨어지는 문제는 Phase 1에서 **타일 렌더링**(보이는 영역만 고해상도)으로 보완할지 측정 후 결정한다.
- `regionRenderTransform(region, pixelScale)`: 스냅샷, 영역 OCR, 레드액션 래스터화를 위해 **페이지 전체가 아니라 영역만** 고해상도로 렌더한다. `regionPixelRectToPdf()`가 OCR 결과 박스를 PDF 좌표로 되돌린다.
- `uprightObjectAngle(rotation)`: 회전된 페이지에 새 텍스트나 이미지를 넣을 때 화면에서 바로 서 보이도록 하는 보정각이다. 기준은 문서에 저장되는 회전(고유 + 페이지)이고, 임시 보기 회전은 제외한다.

### 7.4 주석 오버레이 렌더링 방식

각 페이지 위에 `<svg>`를 하나 두고 `<g transform="matrix(a b c d e f)">` 안에서 **주석을 PDF 좌표 그대로 그린다**. 줌, 회전, 크롭은 그룹 행렬 하나로 끝난다. 텍스트만 y축이 뒤집히므로 `scale(1,-1)`로 보정한다. 선택 핸들이나 인라인 편집기처럼 HTML 요소가 필요한 곳만 `pdfRectToViewport()`로 위치를 계산한다.

---

## 8. 플랫폼 어댑터

### 8.1 StorageAdapter ([코드](../src/services/platform/StorageAdapter.ts))

```ts
interface StorageAdapter {
  pickFiles({ multiple, filters }): Promise<OpenedFile[]>;
  readDropped(dataTransfer): Promise<OpenedFile[]>;
  save({ bytes, suggestedName, filters, ref }): Promise<SaveResult>;   // Ctrl+S
  saveAs({ bytes, suggestedName, filters }): Promise<SaveResult>;
  saveMany(files): Promise<SaveResult>;                                 // 분할·이미지 추출
  reopen(ref): Promise<OpenedFile | null>;                              // 자동 복구
}
type FileHandleRef = { kind: 'web-fsa'; handle } | { kind: 'web-blob'; name } | { kind: 'tauri-path'; path };
```

| 동작 | 웹 (Phase 1) | Tauri (Phase 6, [코드](../src/services/platform/tauri/TauriStorageAdapter.ts)) |
|---|---|---|
| 열기 | `showOpenFilePicker`, 없으면 `<input type=file>` | Rust `open_file_dialog`(고른 경로를 허용 목록에 넣음) + `read_file`(raw 바이트) |
| 드롭 | `item.getAsFileSystemHandle()`(덮어쓰기 가능), 없으면 `getAsFile()` | Tauri 네이티브 드래그 이벤트 → `justpdf://files-dropped`(경로·좌표) → 드롭 영역 |
| 덮어쓰기 | `handle.requestPermission({mode:'readwrite'})` → `createWritable()` | `write_file(path)`: 같은 폴더 임시 파일 → `sync_all` → 교체 (대화상자 없음) |
| 다른 이름 | `showSaveFilePicker`, 없으면 `<a download>` | Rust `save_file_dialog` |
| 여러 파일 | `showDirectoryPicker`, 없으면 파일마다 다운로드 | `pick_folder_dialog` + `write_file_in_dir` |
| 복구 재열기 | IndexedDB에 저장한 `FileSystemFileHandle` + 권한 재요청 | `stat_file` + 경로 재읽기 (허용 목록은 앱 데이터 폴더에 영속) |

웹뷰에는 dialog·fs 플러그인 권한을 주지 않는다. 모든 파일 접근은 사용자가 고른 경로만 허용하는 Rust 명령을 거친다(Phase 6 변경 참고).

### 8.2 NetworkAdapter ([코드](../src/services/platform/NetworkAdapter.ts))

```ts
interface NetworkAdapter {
  fetchBinary(url, { signal, onProgress, maxBytes, expect: 'pdf' }): Promise<BinaryResponse>;
  request({ url, method, headers, body, signal, timeoutMs, transport }): Promise<HttpResponse>; // body = ReadableStream (SSE)
}
class NetworkError extends Error { kind: 'cors'|'auth'|'rate_limit'|'network'|'timeout'|…; status; retryAfterSec; detail }
```
- `fetchBinary`(웹)는 같은 출처·`blob:`·`data:` URL이면 직접 fetch하고, 그 밖의 URL은 **처음부터 `/api/proxy-pdf`를 경유**한다. 외부 PDF 서버는 대부분 CORS 헤더가 없어서, 직접 시도하면 실패 요청과 콘솔 에러만 남기 때문이다. `Content-Length`로 진행률을 계산하고, 앞 1KB에서 `%PDF-`를 확인해 HTML 오류 페이지를 걸러낸다.
- `request`는 AI/OCR API용이다. Provider 설정의 `transport: 'proxy'`일 때만 `/api/proxy`를 경유한다. CORS 헤더를 주지 않는 API나 `OLLAMA_ORIGINS`를 설정하지 않은 로컬 서버에 쓴다.
- 에러 분류는 `classifyHttpStatus` 순수 함수가 맡는다(401→auth, 403→forbidden, 429→rate_limit + `Retry-After`, 5xx→server). 브라우저는 CORS 실패와 네트워크 실패를 구분하지 못한다(둘 다 `TypeError`). 그래서 직접 요청이 `TypeError`로 실패하고 `navigator.onLine`이 true이면 `cors`로 분류하고 "프록시 경유로 다시 시도" 버튼을 보여준다.
- Tauri에서는 플러그인 대신 직접 만든 `http_fetch` 명령(reqwest)을 쓴다([코드](../src/services/platform/tauri/TauriNetworkAdapter.ts)). 응답 본문을 `Channel` raw 메시지로 조각마다 바로 넘기고(SSE 무버퍼링), `http_cancel`로 즉시 끊는다. CORS가 없으므로 `transport`는 무시한다. Vite 프록시(8.3)는 웹 타깃 전용이다.

### 8.3 Vite 프록시 미들웨어 명세 (`server/`)

`configureServer`와 `configurePreviewServer` 양쪽에 등록해서 `vite preview`에서도 동작한다.

| 항목 | `/api/proxy-pdf` | `/api/proxy` |
|---|---|---|
| 메서드 | GET `?url=` | POST, 대상 = `X-Target-Url` 헤더 |
| 허용 스킴 | http/https | http/https (localhost 허용 → Ollama/vLLM) |
| 응답 | 바이트 스트리밍, `Content-Length`·`Content-Disposition` 전달, `X-Final-Url` | 상태·헤더·본문 그대로 스트리밍 (SSE 버퍼링 없음) |
| 제한 | 리다이렉트 5회, 타임아웃 60s, 최대 512MiB | 타임아웃 10분(스트리밍), 요청 본문 50MiB |
| 에러 | JSON `{ error: { kind, status, message } }` | 업스트림 응답 그대로 |

**보안**: 로컬호스트 프록시는 다른 웹사이트가 악용할 수 있는 SSRF 통로가 될 수 있다. 그래서 ① `Sec-Fetch-Site`가 `same-origin`이 아니면 403을 반환하고 ② **CORS 헤더를 절대 붙이지 않으며** ③ Vite `server.allowedHosts`와 `Host` 헤더 검사로 DNS 리바인딩을 막는다. API 키는 프록시 로그에 남기지 않는다.

---

## 9. 렌더링 파이프라인 (HiDPI · 대용량)

1. **로드**: `NetworkAdapter`나 `StorageAdapter`로 받은 바이트를 sha256으로 해시하고 IndexedDB `sources`에 저장한다. pdf.js에는 `getDocument({ data: bytes.slice(), cMapUrl, standardFontDataUrl, wasmUrl, iccUrl })`로 넘긴다. 한글 PDF는 CMap이 필수다.
2. **기하 수집**: 처음 20페이지의 `page.view/rotate/userUnit`을 바로 읽는다. 나머지는 1페이지 크기로 추정해 자리를 잡아 두고, 백그라운드에서 배치로 읽어 갱신한다. 1000페이지 문서도 즉시 스크롤할 수 있다.
3. **Lazy Rendering**: 모든 페이지는 크기만 가진 placeholder `div`다. `IntersectionObserver`(rootMargin ≈ 1.5 화면)가 보이는 페이지 집합을 관리한다.
4. **RenderScheduler**: 화면 중심과 가까운 순서로 우선순위 큐를 돌리고, 동시 렌더는 2개로 제한한다. 줌이 바뀌거나 페이지가 화면을 벗어나면 `renderTask.cancel()`을 호출한다. 썸네일은 더 낮은 우선순위로 처리한다.
5. **메모리 해제**: 렌더된 캔버스 총 픽셀 예산은 기본 64M px(약 256MB)이고 LRU로 관리한다. 내보낼 때는 `canvas.width = canvas.height = 0`으로 백킹 스토어를 즉시 해제한 뒤 DOM에서 제거한다. 멀리 벗어난 페이지는 `page.cleanup()`을 호출하고, 탭을 닫으면 `loadingTask.destroy()`를 호출한다.
6. **텍스트·양식 레이어**: 보이는 페이지에만 pdf.js `TextLayer`(선택·복사·Ctrl+C)와 `AnnotationLayer`(AcroForm, `annotationStorage` 사용)를 붙인다.
7. **줌(Ctrl+휠)**: 제스처 중에는 CSS `transform: scale()`로 즉시 피드백한다. 150ms 디바운스 후 실제 재렌더한다. 커서 아래의 PDF 점을 `viewportToPdf`로 기억해 두었다가 재배치 후 같은 화면 위치로 스크롤을 보정하는 **커서 기준 줌**이다.
8. **테마**: UI는 `data-theme` + Tailwind v4 `@custom-variant`로 바꾼다. 페이지 캔버스는 다크 모드에서 `invert(0.9) hue-rotate(180deg)`, 세피아에서 `sepia()` CSS 필터를 적용한다(토글 가능). 원본 픽셀은 바꾸지 않는다.

---

## 10. 기능별 설계 요약

### 10.1 웹 URL 열기 (Ctrl+Shift+O)
- `normalizePdfUrl()`(순수 함수, 테스트 대상): `arxiv.org/abs/X` → `/pdf/X`, OpenReview `forum?id=` → `pdf?id=`, GitHub `blob` → `raw`, Dropbox `dl=0` → `dl=1`. 변환이 일어나면 UI에 "변환된 주소"를 보여준다.
- 새 탭을 `loading` 상태로 먼저 띄우고 다운로드 진행률 바를 표시한다. 취소할 수 있다. 최근 URL 20개를 기억한다.

### 10.2 검색 (Ctrl+F)
- 페이지별 `getTextContent()`로 텍스트 인덱스를 지연 생성한다. 문자열 연결 + 항목 오프셋 맵 구조이고, **NFC 정규화**(한글 자모 분리 PDF 대응)를 거친다.
- 페이지 단위로 점진 검색하고 취소할 수 있다. 대소문자 구분과 전체 단어 옵션을 둔다. 결과는 `PdfRect[]`이며, 항목 내부 글자 위치는 폭 비례로 추정한다. Enter/Shift+Enter(F3)로 이동하고, 이동 시 해당 페이지로 스크롤하고 강조한다.

### 10.3 클립보드 · 스냅샷
- **이미지 붙여넣기**: 권한 팝업이 없는 `paste` 이벤트를 사용한다. `clipboardData`에 이미지가 있으면 현재 페이지에서 보이는 영역 중앙에 `fitAspect`로 맞춰 `ImageAnnotation`을 만들고, `clampRectInto`로 페이지 안에 넣는다. WebP 등은 캔버스로 PNG 변환한다.
- **객체 복사**: Ctrl+C로 선택 객체를 내부 클립보드에 넣고, OS 클립보드 `text/plain`에 고유 마커를 쓴다. Ctrl+V 시 클립보드 텍스트가 마커와 같으면 내부 객체를 붙여넣고, 이미지가 있으면 이미지를 붙여넣는다. 다른 페이지에 붙일 때는 같은 상대 위치에 두되 페이지 안으로 보정한다. Ctrl+D는 (+10pt, −10pt) 오프셋으로 복제한다.
- **영역 스냅샷**: 드래그한 사각형을 `regionRenderTransform`으로 300DPI 렌더하고, 주석을 캔버스 페인터로 합성한다. 그다음 `[클립보드 복사] [영역 OCR] [AI에게 질문]` 플로팅 메뉴를 띄운다.

### 10.4 스마트 본문 텍스트 수정
1. 클릭 지점의 텍스트 항목을 찾는다. 항목 `transform`으로 경계 상자를 계산하고(폰트 크기 ≈ `hypot(c, d)`, ascent/descent 반영), 같은 baseline에 가까운 항목을 **줄 단위 런**으로 묶는다(`lib/text/textRuns`).
2. **Auto-Mask**: 렌더된 캔버스에서 경계 상자 바깥 2~3 device px 링의 픽셀을 모아 채널별 중앙값으로 `maskColor`를 정한다. 상자 안에서 배경과 크게 다른 픽셀의 중앙값으로 원문 색상도 추정한다. 폰트 이름에 Bold가 있으면 굵게로 추정한다.
3. 같은 위치에 한 줄 입력란(비제어 `<input>`, IME 안전)을 띄우고(폰트 크기 × 줌), Enter로 확정하면 `SmartTextEditAnnotation`을 커밋한다. 덮개는 선택 핸들로 크기를 조정한다.
4. 내보내기: `maskColor` 사각형을 그리고 baseline에 새 텍스트를 쓴다(한글 폰트).
- ⚠ **정직한 한계**: 이 방식은 **가림 + 덧쓰기**다. 원문 글자는 콘텐츠 스트림에 남아 있어서 텍스트 추출이나 검색에 걸릴 수 있다. 그래서 `removeOriginal` 옵션을 두었고, 켜면 해당 영역을 레드액션 경로(§10.8)로 영구 제거한다. 콘텐츠 스트림을 직접 고쳐서 진짜로 글자를 바꾸는 방식은 폰트 인코딩과 서브셋 글리프 부재 문제로 일반 PDF에서 신뢰할 수 없어서 채택하지 않는다.

### 10.5 주석 도구
- 형광펜/밑줄/취소선: 텍스트 레이어 선택 영역의 `getClientRects()`를 viewport 공간으로 바꾸고, 다시 PDF 공간으로 바꾼 뒤 줄 단위로 병합해 `rects[]`로 만든다.
- 펜: 포인터 이벤트(`getCoalescedEvents`)로 점을 모으고 RDP 단순화 후 평탄화 배열로 저장한다. 펜 압력을 지원한다.
- 지우개: 지우개 원과 교차하는 선분 구간을 제거하고 스트로크를 분할한다(`lib/annotations/pure.eraseStrokes`, 테스트 대상).
- 도형: Shift를 누르면 비율 고정(정사각형·정원) 또는 45° 스냅을 적용한다.
- 선택 시 **플로팅 속성 바**(색·두께·투명도·글꼴·정렬·순서·삭제)가 객체 위에 뜬다.

### 10.6 페이지 구성
- 썸네일 그리드(@dnd-kit sortable, 가상화)에서 Shift/Ctrl 다중 선택 후 일괄 회전, 삭제, 복제를 한다. 모두 `PageActions`를 거치므로 Undo할 수 있다.
- 병합: 외부 PDF를 새 `PdfSource`로 등록하고 위치를 지정해 삽입한다. 분할: 범위 표현식(`lib/pages/selector`)으로 페이지를 골라 범위마다 내보내기 파이프라인을 돌리고, 여러 개면 ZIP으로 묶는다.
- 워터마크와 머리글/바닥글은 선언적 스펙이다. 화면에서는 SVG 오버레이로 미리보고, 내보낼 때 그린다.

### 10.7 전자서명 보관함
- 캔버스 서명 패드(압력·스무딩, 투명 배경, 자동 트림)와 PNG 업로드를 지원한다. 흰 배경 제거 옵션(밝기 임계값)을 둔다. 보관함은 IndexedDB에 있고, 클릭 한 번으로 배치한다. 문서에는 `assetId` 사본을 쓰므로 보관함에서 지워도 문서의 서명은 유지된다.

### 10.8 영구 마스킹 (Redaction)
"검은 박스 덮기"가 아니라 **복구 불가능한 제거**다. 내보내기 2차 패스에서 처리한다.
1. 1차 패스(§10.9) 결과를 pdf.js로 열고, 레드액션이 있는 페이지만 **250 DPI**(`REDACTION_DPI`, 조건 200~300 DPI의 중간값)로 렌더한다. 이때 마스킹 영역을 채운다. 아주 큰 페이지는 픽셀 상한(4,000만 px)을 넘지 않도록 DPI를 낮추되 150 DPI(`REDACTION_MIN_DPI`) 아래로는 내리지 않는다.
2. **같은 페이지 객체를 제자리에서 재구성**한다. `/Contents`를 래스터 이미지 1장을 그리는 새 스트림으로 바꾸고, `/Resources`를 새 사전으로 교체하고, `/Annots`는 영역과 겹치지 않는 링크와 노트만 다시 만든다. 페이지 참조가 유지되므로 목차(Outline) 링크가 깨지지 않는다.
3. 마스킹 영역과 **겹치지 않는** 텍스트 항목은 투명 텍스트(Tr 3)로 다시 넣어 검색과 복사를 유지한다(OCR 텍스트 포함). 겹치는 항목은 통째로 버린다.
4. 영역과 겹치는 AcroForm 필드는 제거한다.
5. **가비지 컬렉션(`export/gc.ts`) — 가장 중요**: pdf-lib은 참조가 끊긴 객체도 `save()` 때 파일에 그대로 쓴다. 이대로면 원본 콘텐츠 스트림이 파일 안에 남는다. 그래서 trailer(Root/Info)에서 도달 가능한 객체를 BFS로 표시하고, 나머지는 `context.delete(ref)`로 제거한다. 이 GC는 모든 내보내기에서 실행한다(용량 절감 효과도 있다).
6. **자동 검증 테스트**: 비밀 문자열을 레드액션한 출력 PDF의 모든 스트림을 inflate해서 그 문자열이 바이트 수준에서 0건인지 확인한다(Phase 4 테스트에 포함).
- 트레이드오프: 레드액션한 **해당 페이지만** 래스터가 된다(벡터 품질이 떨어지고 용량이 늘어난다). 다른 페이지는 영향이 없다.

### 10.9 최종 내보내기 파이프라인 (`export/compile.ts`)
```
1. 주 소스를 pdf-lib으로 로드 (제자리 수정 → AcroForm·Outline·메타데이터 보존)
2. fontkit 등록, 한글이 필요할 때만 나눔고딕 지연 로드 + subset 임베드 (라틴 전용 텍스트는 Helvetica)
3. 페이지 구조 재구성: 최종 순서의 PDFPage 목록 생성
   (주 소스 = 원래 페이지 객체 재사용, 중복 = copyPages, 타 소스 = copyPages, 빈 페이지 = addPage)
   → 전체 remove 후 순서대로 insert, 회전 = setRotation(고유 + 사용자)
4. AcroForm 값 반영 (form.getTextField(name).setText …) + 한글이면 updateFieldAppearances(koreanFont)
5. 페이지별 zIndex 순으로 그리기
   - 콘텐츠 계층: smartTextEdit(마스크 + 텍스트) → text/image/signature
   - 주석 계층: 설정에 따라 네이티브 PDF 주석(외관 스트림 /AP 직접 생성 필수, 원칙 P2) 또는 평탄화
   - 워터마크 → 머리글/바닥글/페이지 번호({page}/{total}은 최종 순서 기준)
6. Searchable 텍스트: model.ocr → 투명 텍스트(Tr 3, Tz로 박스 폭 맞춤)
7. 메타데이터 설정 또는 일괄 삭제 (Info 사전 + XMP /Metadata 스트림)
8. [레드액션이 있으면] 2차 패스 (§10.8)
9. GC → save({ useObjectStreams: true })
10. Leak Guard (레드액션 또는 removeOriginal이 있을 때, 원칙 P3) → 통과해야 저장
```
- **암호화 PDF**: pdf-lib은 복호화하거나 암호화 상태로 저장할 수 없다. 비밀번호로 연 문서는 보기, 주석, OCR, AI만 허용하고, 저장은 "래스터 PDF로 내보내기" 하나로 제한한다. 이 사실을 명시적으로 안내한다.
- **앱 재편집 round-trip**: 앱이 만든 네이티브 주석에 `/NM justpdf:<id>`와 JSON 데이터를 같이 기록한다. 다시 열면 pdf-lib 전처리로 이 주석을 모델로 되살리고 렌더용 바이트에서는 제거한다. 저장했다가 다시 열어도 편집할 수 있다. 기록하는 JSON은 반드시 `sanitizeForEmbed()` 정제를 거친다(원칙 P3: 레드액션 객체·`originalText`·영역과 겹치는 객체 제외).

### 10.10 변환 · 압축 · 인쇄
- **PDF → 이미지**: 최종 PDF를 pdf.js로 렌더한다(150/300 DPI, PNG/JPG). 페이지가 여러 개면 자체 스트리밍 STORE ZIP 작성기(`lib/zip/storeZipWriter.ts`)로 묶는다. 한 장씩 렌더 → 인코딩 → ZIP 항목으로 바로 흘려보내고 매번 해제해서 메모리를 일정하게 유지한다. jszip은 모든 파일을 메모리에 모은 뒤에야 압축을 만들기 때문에 앱에서는 쓰지 않고, 출력 ZIP을 jszip으로 다시 읽는 호환성 테스트에만 쓴다(devDependency).
- **이미지 → PDF**: 이미지 목록을 정렬하고, 페이지 크기(이미지 원본 / A4 맞춤)를 고른 뒤 embedJpg/embedPng로 만든다. WebP는 캔버스로 변환한다.
- **압축 (무손실 / 고화질 200 DPI·JPEG 85% / 균형 150 DPI·70% / 최소 용량 100 DPI·50%)** — `services/export/compress.ts`, 구현은 Phase 4 메모 참고. ① 구조 최적화(중복 글꼴·이미지·ICC·ToUnicode 스트림 합치기, 썸네일 제거, GC, 비압축 스트림 Flate, Object Streams) ② 8비트 RGB·회색 이미지(DCT·Flate, PNG 예측자 포함)를 목표 DPI로 줄여 JPEG로 재인코딩한다. 새 JPEG가 원본보다 10% 이상 작을 때만 교체한다. CMYK·Indexed·16비트·마스크·색 키 마스크·`/Decode`·JPX·JBIG2·CCITT는 건너뛴다. 처리 전후 용량과 감소율(%)을 보여 준다. (계획의 ③ 스캔본 페이지 단위 래스터 재생성은 하지 않는다 — ②가 같은 효과를 내면서 글자·벡터를 그대로 둔다.)
- **인쇄 (Ctrl+P)**: 브라우저 기본 인쇄를 가로챈다. 저장과 같은 경로로 합성한 최종 PDF를 페이지별 200 DPI PNG로 렌더해 인쇄 전용 컨테이너에 넣고 `window.print()`를 호출한다. iframe으로 PDF를 인쇄하는 방식은 브라우저마다 동작이 달라서 이 방식을 쓴다. WebView2에서도 같은 방식으로 동작한다.

### 10.11 하이브리드 OCR
- **모드 A (로컬)**: 전용 Web Worker에서 onnxruntime-web을 실행한다(EP: `['webgpu', 'wasm']`). 런타임 `.mjs`/`.wasm`은 로컬 `vendor/ort/`에서만 불러온다(`env.wasm.wasmPaths`). 번들러는 wasm을 품지 않는 `ort.min.mjs`를 고르므로 wasm 사본이 `assets/`에 생기지 않는다(`server/bundleTrimPlugin.ts`가 빌드 때 검사).
  - 파이프라인: 페이지를 200~300DPI `ImageBitmap`으로 렌더해서 transfer → **DBNet 검출**(긴 변 ≤ 1600, 32배수 리사이즈, 정규화, 확률맵 임계값, 연결 요소, 박스 확장) → **인식**(높이 48 리사이즈, 배치 8, CTC greedy 디코드, 사전) → 줄 박스(px) → 메인 스레드에서 `regionPixelRectToPdf`로 PDF 좌표 변환.
  - 진행률은 det/rec 단계별로 보낸다. 취소하면 배치 사이에서 중단하고, 강제 취소는 워커를 terminate한다. 끝나면 `session.release()`를 호출하고, 60초 동안 쉬면 워커를 종료한다.
  - 모델: PaddleOCR PP-OCRv5 mobile 검출 + 한국어 인식 모델의 ONNX 변환본(Apache-2.0). 정확한 배포처와 체크섬은 Phase 5에서 확인해 `scripts/fetch-assets.mjs`에 고정한다. 한국어 사전에는 영문과 숫자가 포함되어 `kor+eng`을 커버한다.
- **모드 B (Vision/VLM)**: 엔진 전략 3종을 둔다.
  - `chat-vision`: OpenAI 호환 `/chat/completions`에 `image_url`(data URL)과 OCR 프롬프트를 보내 Markdown을 받는다(Gemini·OpenAI·Ollama·vLLM의 PaddleOCR-VL, GLM-OCR, LightOnOCR 등).
  - `mistral-ocr`: 전용 OCR 엔드포인트, 페이지별 Markdown.
  - `upstage-document-parse`: multipart 업로드, Markdown과 요소 좌표. 좌표가 있으므로 Searchable PDF에도 쓸 수 있다.
  - 각 API의 정확한 요청 형식은 Phase 5 착수 시 최신 공식 문서로 다시 확인한다.
- **Searchable PDF**: 위치 정보(`lines[].rect`)가 있는 결과만 투명 텍스트 레이어로 삽입한다. 렌더 모드 Tr 3(invisible)을 쓰고, 명세의 opacity 0보다 표준적이고 뷰어 호환성이 높다. 박스 폭은 Tz(가로 배율)로 맞춘다.

### 10.12 AI 어시스턴트 (BYOK)
- **Provider 프리셋** (Base URL은 Phase 5에서 다시 확인):

  | 프리셋 | 기본 Base URL |
  |---|---|
  | Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` |
  | OpenAI | `https://api.openai.com/v1` |
  | Mistral | `https://api.mistral.ai/v1` |
  | Upstage | `https://api.upstage.ai/v1` |
  | Custom / Ollama / vLLM | `http://localhost:11434/v1` · `http://localhost:8000/v1` |

- 키는 `keyVault`(§6)를 거쳐 `localStorage`에만 저장한다(옵션으로 sessionStorage). 코드, 로그, 에러 detail에는 절대 넣지 않는다. 연결 테스트는 `GET /models`가 아니라 **짧은 채팅 요청(최대 32토큰) 한 번**으로 한다. 키 권한과 모델 이름을 한 번에 확인하기 위해서다(Phase 5 메모). 지연 시간과 응답 모델을 보여 준다. v0.7.1부터는 테스트에 성공한 뒤 모델 목록(`GET /models` 등)을 따로 받아 드롭다운을 채운다 — §16 "AI UX 다듬기 메모".
- **스트리밍**: `request()`의 `body` 스트림을 `lib/sse.ts`로 파싱한다(`data:` 줄 버퍼링, `[DONE]`, 오류 이벤트). AbortController로 중지할 수 있다. Markdown은 `react-markdown` + `remark-gfm` + **`remark-math` + `rehype-katex`**(v0.6.1)로 렌더한다. 플러그인 구성은 `lib/markdown/plugins.ts` 한 곳에서 AI 패널과 메모가 같이 쓴다. `$…$`(인라인)·`$$…$$`(블록)를 지원하고, 모델이 자주 내는 `\(…\)`·`\[…\]`와 한 줄짜리 `$$…$$`는 `normalizeMathDelimiters()`가 코드 블록을 건드리지 않고 바꾼다. KaTeX 옵션은 `throwOnError: false`(잘못된 수식은 빨간 원문), `trust: false`(`\href`·`\url` 등 차단), `maxSize`·`maxExpand` 제한이다.
- **컨텍스트**: 현재 페이지, 범위, 전체, 드래그 선택, 스냅샷 이미지. 페이지 텍스트가 30자 미만이고 이미지가 있으면 **스캔본으로 판정**하고 "OCR 먼저 실행 / Vision 모드로 질문"을 제안한다.
- **토큰 한도 대응**: `estimateTokens()`는 보수적으로 추정한다(한글 음절 ≈ 1토큰, 그 외 ≈ 3.5자/토큰). 입력이 `contextWindow × 0.6`을 넘으면 **페이지 경계 청킹 → 청크별 요약(동시 2개) → 최종 통합**의 Map-Reduce로 자동 분기하고, 진행 상황("청크 3/8")을 표시한다. Map 결과 합계도 넘치면 범위 지정을 안내한다.
- 원클릭 프리셋 5종을 두고, 응답마다 **[현재 페이지에 노트로 삽입]** 버튼으로 `NoteAnnotation(origin: 'ai')`을 만든다.

### 10.13 자동 저장 · 복구 (IndexedDB)
- DB `justpdf` v1의 저장소: `sources`(sha256 → Blob), `sessions`(tabId → { model, view, title, saveTarget(FileSystemFileHandle 포함), version, savedAt }), `assets`(assetId → Blob), `signatures`.
- 모델이 바뀐 탭만 1.5초 디바운스(Phase 3 조건 3: 1~2초)로 세션 JSON을 쓰고, `visibilitychange: hidden`·`pagehide`일 때 대기 중인 저장을 바로 처리한다. 원본 바이트는 처음 열 때 한 번만 저장한다.
- 정상 저장(Ctrl+S)으로 깨끗해지거나 탭을 닫으면 세션을 삭제한다. 앱이 시작될 때 남아 있는 세션이 있으면 **복구 대화상자**를 띄운다(세션별 복구/버리기, 모두 복구/모두 버리기). 복구한 탭은 같은 TabId를 다시 쓰고 "미저장" 상태로 연다.
- 저장 용량 초과(`QuotaExceededError`)는 한 번만 안내하고 자동 저장을 멈춘다. 원본·자산은 남은 공간(`navigator.storage.estimate`)이 모자라면 저장을 건너뛴다.
- 참조가 끊긴 asset과 source는 시작할 때(복구할 세션이 없으면)와 복구 대화상자를 닫을 때 GC한다.

### 10.14 발표 모드 (v0.6.1, `features/presentation/`)
- **시작**: 홈 탭 [발표] · F5 · Ctrl+L. 현재 쪽부터 시작한다. **Esc**로 끝낸다.
- **화면**: `document.body`에 포털로 띄운 전용 화면(z 80)이 앱 전체를 덮는다. 검은 배경에 쪽 하나를 화면에 맞춰(fit-page, HiDPI) 그린다. 앱 루트(`#root`)는 `inert` + `aria-hidden`이라 리본·탭·사이드바·편집 도구·포커스된 버튼이 키를 받지 않는다. 마우스를 화면 아래 120px로 옮기면 반투명 조작 막대(HUD: 이전/다음·쪽 번호·레이저·종료)가 나타나고, 마우스가 가만히 있으면 커서를 숨긴다.
- **내용은 최종본**: 인쇄와 같은 합성 경로(`exportTabPdf`)로 만든 PDF를 그린다. 주석·본문 수정·영구 마스킹·양식 값·워터마크·머리글/바닥글·회전이 저장 결과와 같다. 편집이 없는 문서(`isPristine`)는 이미 열려 있는 원본을 그대로 쓴다. Leak Guard에 걸리면 발표를 멈추고 인쇄·저장과 같은 확인창을 띄운다([모두 마스킹하고 발표]).
- **조작** (`slides.ts`, 순수 함수 + 테스트): 다음 쪽 → ↓ PageDown Space Enter·좌클릭·휠 아래 / 이전 쪽 ← ↑ PageUp Backspace Shift+Space·우클릭·휠 위(휠은 한 동작에 한 쪽) / Home·End 처음·끝 / 숫자 입력 후 Enter로 그 쪽 / **L** 레이저 포인터(빨간 빛 + 220 ms 꼬리, 캔버스) / **B**(또는 `.`) 검은 화면 · **W**(또는 `,`) 흰 화면, 같은 키나 아무 넘김 키로 돌아옴. Ctrl 조합은 모두 삼키고(발표 중 저장·인쇄 방지), Alt 조합(Alt+Tab·Alt+F4)과 F11·F12는 그대로 둔다. v0.6.2부터 키 표는 단축키 레지스트리의 `presentation` 범위(§11)에서 온다. 레이저·검은 화면·흰 화면은 설정에서 바꿀 수 있고, 물리 키 기준이라 한글 입력 상태에서도 L·B·W가 동작한다.
- **전체 화면** (`fullscreen.ts`): 웹은 Fullscreen API(`documentElement.requestFullscreen`), 데스크톱은 Tauri 창 `setFullscreen`(권한 `core:window:allow-set-fullscreen` 하나만 추가). 전체 화면 진입은 기다리지 않고 준비와 병렬로 진행한다(일부 환경은 `requestFullscreen` 약속이 끝나지 않음). 발표 전에 이미 전체 화면이었다면 종료 후에도 그대로 둔다. **사용자가 OS·브라우저 쪽에서 전체 화면을 빠져나오면**(웹 `fullscreenchange`, 데스크톱 `onResized` + `isFullscreen`) 발표도 함께 끝난다.
- **복원**: 진입 전 활성 탭·도구·리본 탭·좌우 패널·페이지 구성 그리드·보기 상태(레이아웃·줌·맞춤·보기 회전)·포커스를 스냅샷으로 남겼다가 종료할 때 그대로 되돌린다. 마지막으로 보여 준 쪽으로 뷰어를 옮긴다(쪽을 넘기지 않았으면 스크롤 위치까지 그대로).
- 발표 중에는 전역 단축키(`useGlobalShortcuts`)·붙여넣기(`useClipboardPaste`)·Space 임시 손이 모두 꺼진다.

### 10.15 Space 임시 손 도구 (v0.6.1, `app/spaceHand.ts`)
- 창 전체에 캡처 단계 `keydown`/`keyup` 리스너 하나를 둔다. 포커스가 입력 요소(`input`·`textarea`·`select`·`contenteditable`)에 **없으면** Space의 최초 `keydown`, 반복 `keydown`(`e.repeat`), `keyup` 모두에서 `preventDefault()`를 호출한다. 그래서 Chromium이 keypress 단계에서 하는 Space 스크롤도, 포커스된 툴바 버튼의 Space `keyup` 클릭도 일어나지 않는다.
- 누르는 동안 UI 스토어의 `spaceHand` 플래그만 켠다. `activeTool`은 바꾸지 않으므로 떼면(또는 창 `blur`·`visibilitychange: hidden`이면) 원래 도구로 그대로 돌아간다. 뷰어는 `tool === 'hand' || spaceHand`일 때 손 도구로 그리고, 끌기 중 글자 선택이 생기지 않게 `user-select: none`(`.viewer-hand`)을 건다.
- 수정 키(Ctrl·Alt·Meta)와 같이 누르거나 한글 조합 중(`isComposing`)이면 관여하지 않는다. 누르는 중에 포커스가 입력란으로 옮겨 가면 손 도구를 놓는다.
- 테스트: `spaceHand.test.ts`가 "막지 않으면 스크롤된다"를 흉내 내는 가짜 브라우저로 반복 30회 뒤 `scrollTop`이 0인지, 포커스된 버튼이 다시 눌리지 않는지 확인한다. 데스크톱 E2E는 실제 WebView2에 CDP로 Space 자동 반복 20회를 보내 `scrollTop` 불변을 확인한다.

---

## 11. 단축키

v0.6.2부터 모든 단축키가 선언형 레지스트리 한 곳에서 나온다. 사용자는 설정 > 단축키에서 바꿀 수 있다.

### 11.1 레지스트리 (`src/app/shortcuts.ts`, 순수 모듈 + `shortcuts.test.ts`)
명령마다 한 줄로 선언한다: `define('tool.pen', 'tool', '펜', 'p')`. 한 줄에 명령 ID(`CommandId`), 범주, 한국어 이름, 범위(`global`/`presentation`), 변경 가능 여부, 플랫폼별 기본 키(`{ web, tauri }`), 입력란·대화상자에서도 동작하는지가 들어간다. 표는 세 개다.
- `GLOBAL_COMMANDS`: 전역 디스패처(`useGlobalShortcuts.ts`)가 실행한다. 실행 함수 표가 `COMMAND_RUNNERS: Record<GlobalCommandId, …>`라서, 레지스트리에 명령을 추가하고 실행 함수를 빠뜨리면 컴파일 오류가 난다.
- `EXTERNAL_SHORTCUTS`: 다른 곳이 처리하는 고정 키다. 브라우저 기본 복사·붙여넣기, 뷰포트의 화살표·Home/End, Space 임시 손, 인라인 편집기 Enter가 여기 속한다. 치트시트와 충돌 검사에만 쓴다.
- `PRESENTATION_COMMANDS`: 발표 화면(`slides.ts`)이 처리한다. 범위가 다르므로 전역 키와 겹쳐도 충돌이 아니다. 예를 들어 L은 평소에는 직선 도구, 발표 중에는 레이저다.

**Phase 7 확장**: `define('agent.run', 'ai', '에이전트 실행', 'mod+shift+k')` 한 줄과 실행 함수 한 줄을 더하면 된다. 기본 키·치트시트·툴팁·충돌 검사·사용자 변경이 모두 따라온다.

**조합 문자열과 정규화** (`comboOf`): 형식은 `mod+alt+shift+키`이고 mod는 Ctrl 또는 ⌘다. 글자·숫자·기호는 `KeyboardEvent.code`(물리 키)로 읽는다. 그래서 한글 입력 상태에서 `key`가 `ㅔ`나 `Process`로 와도 `KeyP` → `p`로 같은 단축키가 된다. Shift+숫자는 자판과 관계없이 숫자로, Ctrl+Shift+=와 숫자패드 +는 `mod+=`로 읽는다. 수정 키 단독, 한/영·한자 키는 단축키로 보지 않는다(null). IME 조합 중(`isComposing`)인 키는 무시한다.

### 11.2 사용자 변경분 (`useSettingsStore.shortcuts`, localStorage `justpdf.settings.v1`)
- **바꾼 항목만** `Partial<Record<CommandId, string | null>>`로 저장한다(`null` = 해제). 기본값 표는 저장하지 않는다. 그래서 새 버전에서 명령이나 기본 키가 추가돼도 기존 설정을 덮어쓰지 않고, 새 명령에는 기본 키가 그대로 적용된다.
- 해석(`resolveShortcuts`) 우선순위는 고정 키 > 사용자가 바꾼 키 > 바꾸지 않은 기본 키(선언 순서)다. 새 기본 키가 사용자가 이미 쓰는 조합이면 그 기본 키만 밀려난다(`shadowed`). 설정 화면은 이것을 "이미 쓰여 이 명령에는 동작하지 않습니다"로 알린다.
- 고정 명령의 변경값, 모르는 명령 ID(다른 버전에서 저장한 값), 형식이 틀린 값은 적용하지 않는다. 읽을 때 `sanitizeOverrides`(설정 스토어 `merge`)가 틀린 항목만 버리고, 모르는 ID는 보존한다.

### 11.3 고정 vs 변경 가능

| 구분 | 명령 |
|---|---|
| 변경 가능 | 도구(선택·손·본문 수정·텍스트 박스·펜·지우개·사각형·원·직선·화살표·노트·형광펜), 보기(검색·다음/이전 결과·확대·축소·페이지 맞춤·100%·너비 맞춤), 발표 시작, 파일(열기·URL 열기·저장·다른 이름·인쇄), 탭(닫기·다음/이전·1~9번째), AI 패널, 단축키 설정 열기, 발표 중 레이저·검은 화면·흰 화면 |
| 고정 (치트시트에 '고정' 배지) | Ctrl+C/X/V, Ctrl+Z/Y(Ctrl+Shift+Z), Ctrl+D, Ctrl+A(페이지 그리드), Delete/Backspace, 방향키 이동(Shift 10pt), Home/End/PageUp/PageDown, Esc, Space 임시 손, 인라인 편집기 Enter·Shift+Enter·Ctrl+Enter, 발표 중 이동·숫자·Esc |

### 11.4 기본 키

| 범주 | 키 (플랫폼마다 다른 것은 아래 표) |
|---|---|
| 파일 | Ctrl+O 열기 · Ctrl+Shift+O URL 열기 · Ctrl+S 저장 · Ctrl+Shift+S 다른 이름 · Ctrl+P 인쇄 |
| 보기 | Ctrl+F 검색 · F3/Shift+F3(검색창에서는 Enter/Shift+Enter) 다음/이전 결과 · Ctrl+= / Ctrl+- 줌 · Ctrl+0 페이지 맞춤 · Ctrl+휠 |
| 발표 | **F5 · Ctrl+L** 시작(L 단독은 직선 도구) · 발표 중 L 레이저 · B(또는 .) 검은 화면 · W(또는 ,) 흰 화면 · 나머지는 §10.14 |
| 도구 | V 선택 · H 손 · Space 누르는 동안 임시 손 · E 본문 수정 · T 텍스트 박스 · P 펜 · Shift+E 지우개 · R 사각형 · O 원 · L 직선 · A 화살표 · N 노트 · K 형광펜. 같은 도구를 다시 누르거나 Esc → 선택 도구 |
| AI·일반 (v0.6.2 추가) | **Ctrl+.** AI 패널 열기/닫기 · **Ctrl+/** 단축키 설정·목록 |
| AI 편집·연동 (Phase 7 추가) | **Ctrl+Shift+.** AI 편집 권한 순환(읽기 전용 → 확인 후 적용 → 자동 적용, 알림으로 표시) · **Ctrl+Shift+,** 설정 > 외부 연동(MCP) |
| 편집 (고정) | Ctrl+Z 실행 취소 · Ctrl+Y / Ctrl+Shift+Z 다시 실행 · Ctrl+C/X/V · Ctrl+D 복제 · Delete 삭제 · 방향키 1pt(Shift 10pt) · Esc 취소/선택 해제 |
| 인라인 편집기 (고정) | 본문 수정: Enter 확정 · 텍스트 박스·메모: Enter 줄바꿈, Ctrl+Enter 확정 · Esc 취소 · 바깥 클릭 확정 |

**플랫폼별 기본값**. 웹에서는 브라우저가 Ctrl+W·Ctrl+Tab·Ctrl+1~9를 가로채므로 Alt 조합을 쓴다. 데스크톱(Tauri)에는 가로챌 브라우저가 없으므로 일반 문서 앱처럼 Ctrl 조합을 쓰고, 그래서 100%·너비 맞춤을 Ctrl+Shift+1/2로 옮겼다. 웹의 Alt 조합과 Ctrl+Shift+1/2는 두 플랫폼 공통 별칭으로 남아 있다.

| 명령 | 웹 | 데스크톱 (Tauri) |
|---|---|---|
| 탭 닫기 | Alt+W | **Ctrl+W** (Alt+W도 됨) |
| 다음 / 이전 탭 | 없음 | **Ctrl+Tab / Ctrl+Shift+Tab** (끝에서 처음으로 순환, 입력란에서도 동작) |
| 탭 직접 전환 | Alt+1~9 | **Ctrl+1~9** (Alt+1~9도 됨). 9는 마지막 탭 |
| 100% | Ctrl+1 (Ctrl+Shift+1도 됨) | **Ctrl+Shift+1** |
| 너비 맞춤 | Ctrl+2 (Ctrl+Shift+2도 됨) | **Ctrl+Shift+2** |
| F5 | 문서가 없으면 브라우저 새로고침 그대로 | 항상 소비(웹뷰 새로고침 방지). 발표 키를 해제하거나 F5를 다른 명령에 줘도 같다 |

### 11.5 설정 > 단축키 (`features/dialogs/ShortcutSettings.tsx`)
제목 표시줄의 키보드 버튼이나 Ctrl+/로 연다. 치트시트를 겸한다.
- **목록**: 범주별로 보여 주고, 기능 이름·범주·키 표기로 검색한다(`ctrl+s`, `Ctrl S`, `F5` 모두 됨). 키는 배지로 보인다. 고정 항목에는 '고정', 발표 중에만 쓰는 키에는 '발표 중', 바꾼 항목에는 '변경됨' 배지와 [되돌리기]가 붙는다. [전체 기본값 복원]은 한 번 더 확인한다.
- **녹화**: [변경]을 누르면 "원하는 키를 누르세요 · Esc 취소 · Backspace 해제"가 뜬다. 창 캡처 단계에서 모든 키를 받아 기본 동작과 전파를 막는다(버튼의 Enter/Space 클릭, 웹 F5 새로고침 포함). 녹화·확인 중에는 UI 스토어의 `shortcutRecording`이 켜진다. 그동안 전역 디스패처가 멈추고, 설정 대화상자는 Esc로 닫히지 않는다(`Dialog`의 `closeOnEscape`). 조합 키만 누른 상태는 "Ctrl+…"로 보여 주기만 하고 확정하지 않는다. 창 포커스를 잃거나 다른 줄을 누르면 녹화를 끝낸다.
- **검사** (`checkAssignment`, 같은 범위 안에서만):
  - Tab·Shift+Tab·Alt+Tab·Alt+F4·Alt+Space·Ctrl+Esc는 지정할 수 없다.
  - 고정 키와 겹치면 막는다("고정 단축키 '실행 취소'에 쓰여 지정할 수 없습니다").
  - 변경 가능한 키와 겹치면 [덮어쓰기(기존 해제)]/[취소]를 묻는다. 덮어쓰면 기존 명령은 그 키만 해제되고, 다른 키가 있으면 그 키는 남는다.
  - 웹에서 브라우저가 가로채는 키(Ctrl+W/T/N, Ctrl+Tab, Ctrl+PageUp/Down, F11)는 경고하고 [그래도 지정]/[취소]를 묻는다.
- **툴팁·라벨**: 리본, 빠른 실행, 상태 표시줄, 검색 막대, 속성 막대, 페이지 그리드, [+] 메뉴, 빈 화면 안내, 발표 HUD가 모두 `useShortcutLabel(id)`·`formatShortcut(id)`(`app/shortcutRuntime.ts`)로 레지스트리에서 키를 읽는다. 설정을 바꾸면 바로 갱신되고, 해제한 명령은 키 표기 없이 보인다.

### 11.6 디스패처 (`useGlobalShortcuts.ts`)
처리 순서는 이렇다.
1. `isComposing`이거나 발표 중이거나 녹화 중이면 무시한다.
2. `comboOf`로 조합을 만든다.
3. 지금 유효한 표(`getResolvedShortcuts()`)에서 명령을 찾는다. 이 표는 변경분 객체가 바뀔 때만 다시 계산한다.
4. 대화상자·입력란 조건을 확인한다.
5. `when()`을 확인한다.
6. 실행한다.

입력 필드나 `contenteditable`에 포커스가 있으면 `inInput` 명령(저장·인쇄·검색·탭 전환 등)만 동작한다. 데스크톱에서는 F5를 항상 소비한다. 발표 중에는 전역 단축키와 붙여넣기가 모두 꺼지고 발표 화면만 키를 받는다. 발표 키도 같은 레지스트리의 `presentation` 범위 표를 쓰므로, 바꾼 레이저·화면 가림 키가 HUD와 시작 안내에도 반영된다.

---

## 12. 에러 처리 원칙

- 모든 실패는 [`AppError`](../src/types/errors.ts)로 정규화한다. 종류, 한국어 메시지, 해결 힌트, 재시도 가능 여부를 담는다. 토스트에는 원인을 표시하고, 할 수 있는 경우 "다시 시도 / 프록시로 재시도 / 설정 열기" 액션을 단다.

| 상황 | 안내 예 |
|---|---|
| CORS | "이 서버는 브라우저 직접 요청을 허용하지 않습니다 → 프록시 경유로 재시도" |
| 401 | "API 키가 올바르지 않거나 만료되었습니다 → 설정 > AI" |
| 429 | "요청 한도를 초과했습니다. N초 후 다시 시도하세요" (Retry-After) |
| 네트워크 | "인터넷 연결 또는 서버 주소를 확인하세요" |
| not_pdf | "받은 파일이 PDF가 아닙니다 (로그인 페이지일 수 있음)" |
| 암호 PDF | 비밀번호 입력 대화상자, 이후 저장 제한 안내 |
| OCR 모델 없음 | "`npm run fetch-assets`로 모델을 받으세요" |

- React Error Boundary는 탭 단위로 둔다. 한 문서의 렌더 오류가 앱 전체를 죽이지 않는다.

---

## 13. 테스트 전략

| 계층 | 도구 | 대상 |
|---|---|---|
| 순수 함수 | Vitest | coords ✅, rect ✅, eraser, textRuns, search, pageSelector, normalizePdfUrl, sse, tokens/chunking, classifyHttpStatus, color 샘플링 |
| 타입 | tsc | `__typetests__` ✅ (판별 유니온 완전성, 좌표/ID 혼용 금지) |
| 스토어 | Vitest | commit/undo/redo/coalesce, 페이지 삭제 후 Undo 시 주석 복원 |
| 내보내기 통합 | Vitest (Node, pdf-lib + pdf.js legacy) | 재정렬·회전 결과 검증, **한글 텍스트 추출 일치**, AcroForm 값 유지, Searchable 텍스트 추출 |
| 주석 호환성 (P2) | Vitest + pdf.js + PDFium WASM | 모든 네이티브 주석의 `/AP /N` 존재·BBox 검사 ✅, 회전 0/90/180/270에서 두 엔진의 주석 픽셀 위치·색 비교 ✅ (`crossEngine.test.ts`), 한글 양식 값 외관 ✅ (`formFill.test.ts`) |
| 레드액션 보안 (P3) | Vitest | 비밀 문자열 픽스처 → **출력 전체 스트림·메타데이터·앱 JSON·텍스트 추출 기준 0건** ✅, 정책상 남는 항목은 Leak Guard가 보고 ✅ |
| 압축 | Vitest + @napi-rs/canvas | 단계별 크기 순서, 다운샘플 DPI 상한, 마스크·글자·양식·앱 주석 보존, 중복 스트림 합치기, PNG 예측자 ✅ (`compress.test.ts`) |
| 단축키 레지스트리 (v0.6.2) | Vitest | `shortcuts.test.ts`: 조합 정규화(한글 `key`·`Process`·숫자패드·Shift+숫자·수정 키 단독), 레지스트리 무결성(ID 중복·정규형·범위별 기본 키 겹침 없음), 웹/Tauri 기본값, 기본값 + 변경분 병합(`null` 해제·고정 보호·잘못된 값·새 명령 추가 시 기존 설정 유지), 범위별 충돌 판정·덮어쓰기, 웹 예약 키 경고, 검색. `settings.test.ts`: 저장·불러오기 검증. `slides.test.ts`: 한글 입력·바꾼 발표 키 |
| 단축키·발표·수식 (v0.6.1) | Vitest | Space 반복 입력 시 `scrollTop` 불변·버튼 재클릭 없음(`spaceHand.test.ts`), 발표 키·휠·쪽 맞춤(`slides.test.ts`), 수식 구분자 정규화·KaTeX 렌더(`math.test.ts`), 번들 검사(`bundleTrimPlugin.test.ts`) |
| AI 편집 엔진·권한 (Phase 7) | Vitest | `engine.test.ts`: 해석 → 제안 → 적용, 모드별(읽기 전용 거절·확인 후 적용 카드·자동 적용 + 알림 되돌리기), Ctrl+Z 한 번에 통째로, 낡은 제안, 가린 글자 위치 찾기 차단. `actions.test.ts`·`actionBlocks.test.ts`·`locate.test.ts`: 인자 검증·채팅 블록·글자 위치. `ai.test.ts`: 채팅 답의 편집 블록 × 모드 |
| CLI 브리지 (Phase 7) | Vitest + cargo test(모의 CLI) | `cliParsers.test.ts`·`cliChat.test.ts`: Claude·Codex·Antigravity·Custom 출력, UTF-8 조각 경계, 중지 → `agent_cancel`, 종료 코드·stderr 안내. Rust: 셸 없는 인자 배열(`a & echo …` 같은 인자도 글자 그대로), 64 KB 초과 stdin, 콘솔 창 없음, 빈 cwd, Job 트리 종료(손자 포함), 출력 상한, 허용 목록 |
| MCP (Phase 7) | Vitest + cargo test | `mcpTools.test.ts`: 경로 비노출, 가린 글자 `***`·검색 오라클 차단, 탭 밖 거절, 한도, 모드별 쓰기. Rust `server.rs`: 루프백 바인딩, 401(재발급 후 이전 토큰 포함)·403(Host·Origin)·404·405·400·415·413, 전체 세션, 끄면 포트 해제 |
| 데스크톱 E2E | `scripts/e2e-desktop.mjs` (CDP → WebView2) | 실제 빌드한 exe: 오프라인 자산·CSP·로컬 OCR·SSE·키 비노출·Ctrl+S·단일 인스턴스·인쇄·닫기 확인 + Space 손·탭 단축키·발표 모드·KaTeX·ORT 번들 + 한글 입력 단축키·단축키 녹화·충돌·고정 차단·즉시 적용·전체 복원·F5 소비 + (Phase 7) PATH의 모의 CLI로 대화·마스킹·중지·64 KB stdin·제안 카드·Ctrl+Z, 스크립트가 MCP 클라이언트가 되어 401·403·루프백·도구 15개·누출 0(글·검색·이미지 픽셀)·탭 밖 거절·모드별 쓰기·디스크 불변·토큰 비노출 |

---

## 14. 리스크와 제약 (솔직한 평가)

| 리스크 | 영향 | 대응 |
|---|---|---|
| pdf-lib 유지보수 중단(1.17.1, 2021) | 일부 손상·특수 PDF 로드 실패 | 로드 실패 시 "래스터 PDF로 내보내기" 폴백. 장기적으로 포크(`@cantoo/pdf-lib` 등) 교체 여지를 남기기 위해 pdf-lib 호출을 `services/export/` 안에 격리 |
| fontkit 서브셋 + CJK 폰트 | 일부 폰트에서 글리프 깨짐 사례 보고 | 정적 TTF(가변 폰트 아님) 사용. Phase 4 테스트에서 출력물 텍스트를 pdf.js로 추출해 원문과 비교하고, 실패하면 전체 임베드로 폴백 |
| 한글 폰트 파일 크기(웨이트당 약 2MB) | 첫 내보내기 지연 | 한글이 필요할 때만 지연 로드하고 HTTP 캐시와 IndexedDB에 캐시. 출력물은 서브셋으로 작게 유지 |
| 스마트 본문 수정은 가림 방식 | 원문이 추출될 수 있음 | §10.4 `removeOriginal` 옵션 + UI에 명시 |
| 레드액션 페이지 래스터화 | 해당 페이지 품질 저하·용량 증가 | DPI 선택, 비영향 텍스트는 투명 텍스트로 유지 |
| 암호화 PDF | 저장 불가 | 보기·주석·OCR·AI 허용, 래스터 내보내기만 |
| WebGPU 가용성(브라우저·GPU) | OCR 속도 차이 | WASM SIMD+threads 자동 폴백. threads에는 COOP/COEP 헤더가 필요해서 Vite 설정에 추가하고, 외부 리소스 로딩 영향을 Phase 1에서 확인 |
| AI/OCR API CORS 정책 | 브라우저 직접 호출 실패 | Provider별 `transport: proxy` 옵션. Tauri에서는 문제 없음 |
| FSA API 미지원(Firefox/Safari) | Ctrl+S 덮어쓰기 불가 | 다운로드 폴백 + 안내 |
| 기존 PDF의 타 앱 주석 | 표시·보존은 되지만 앱에서 편집 불가 | 범위 밖으로 명시. 앱이 만든 주석만 round-trip 편집 지원 |
| 매우 큰 파일(> 500MB) | 메모리 | 전체 바이트 로드가 필요(pdf-lib). 경고를 표시하고 최대 크기를 설정할 수 있게 함 |

---

## 15. 결정 사항 (2026-12-06 확정: 1~4 승인, 5·6은 기본값으로 진행)

1. **주석 저장 방식**: **하이브리드(권장)**. 마크업, 펜, 도형, 노트, 링크는 *네이티브 PDF 주석*(다른 PDF 편집기에서도 편집 가능)으로 저장한다. 텍스트 박스, 이미지, 서명, 본문 수정, 워터마크는 *페이지 콘텐츠*로 넣는다. 리본 UI 기반 PDF 편집기에서 흔한 '주석' 탭과 '편집' 탭 구분과 같다. 대안은 전부 평탄화다. 설정에서 바꿀 수 있다.
2. **앱 재편집 round-trip**(§10.9): 저장 후 다시 열어도 앱이 만든 주석을 편집할 수 있게 한다. **권장: 포함**(Phase 4).
3. **스마트 본문 수정 기본 동작**: 가림 + 덧쓰기가 기본이고 "원문 완전 제거"는 옵션이다. **권장: 이대로**.
4. **로컬 자산 조달**: 폰트와 OCR 모델을 `npm run fetch-assets`로 받는다(체크섬 검증, git 제외). **권장: 이대로**. 직접 파일을 넣는 방식도 지원한다.
5. **프로젝트명**: `justpdf` / "JustPDF" — Apache-2.0 공개 오픈소스(v0.7.0 공개 정비에서 확정).
6. **추가 의존성 승인**: `@dnd-kit/*`(드래그 정렬), `remark-math` + `rehype-katex` + `katex`(수식 렌더, v0.6.1에서 채택). 오프라인 자산 복사는 플러그인 없이 `scripts/copy-vendor-assets.mjs`(postinstall)로 한다(Phase 1 변경, §1).

---

## 16. 현재 상태 (v0.7.1)

| 단계 | 태그 | 내용 |
|---|---|---|
| Phase 1 | `v0.1.0-phase1` | 코어 뷰어: 리본·멀티 탭, 열기·드래그 앤 드롭, URL 열기(프록시·arXiv), Lazy Rendering(HiDPI), 줌·맞춤·보기 모드, 테마, 검색, 사이드바 |
| Phase 2 | `v0.2.0-phase2` | 페이지 구성(재정렬·회전·삭제·복제·병합·분할), 클립보드·스냅샷, 변환(PDF↔이미지), 워터마크·머리글 |
| Phase 3 | `v0.3.0-phase3` | 스마트 본문 수정·주석 도구·서명 보관함, 한글 IME, 자동 저장·복구 |
| Phase 4 | `v0.4.0-phase4` | 최종 내보내기(네이티브 주석 /AP·재편집 round-trip), 영구 마스킹 + Leak Guard, 교차 엔진 호환성, 인쇄, 압축 |
| Phase 5 | `v0.5.0-phase5` | 하이브리드 OCR(로컬 PP-OCRv5·Vision API), Searchable PDF, AI 어시스턴트(BYOK·스트리밍·Map-Reduce) |
| Phase 6 | `v0.6.0-phase6` | Tauri v2 설치형 데스크톱 앱(네이티브 HTTP·파일·단일 인스턴스·오프라인 번들·CSP) |
| 폴리싱 | v0.6.1 (`polish/v0.6-ux`) | Space 임시 손, 발표 모드, 데스크톱 탭 단축키, KaTeX 수식, ORT wasm 중복 제거, "새로 열기" 메뉴, 문서 정리 — 위 "구현 중 확정한 변경 (v0.6.1 폴리싱)" |
| 단축키 | v0.6.2 (`feature/v0.6.2-shortcuts`) | 선언형 명령 레지스트리, 사용자 지정 단축키(바꾼 항목만 저장), 물리 키 정규화(한글 입력 상태), 설정 > 단축키 탭(치트시트·녹화·충돌 처리), 툴팁 즉시 갱신, Ctrl+. AI 패널·Ctrl+/ 단축키 — §11, 위 "구현 중 확정한 변경 (v0.6.2 …)" |
| Phase 7 | v0.7.0 (`phase-7/agents-mcp`) | 통합 AI 편집 엔진·권한 3단계, 로컬 CLI 에이전트 브리지(Claude Code·Codex·Gemini·사용자 지정), 내장 로컬 MCP 서버(Streamable HTTP·127.0.0.1·Bearer·도구 15개), 모의 CLI 자동 검증 — 위 "Phase 7 착수 전 확정 사양"·"구현 중 확정한 변경 (Phase 7)" |
| 공개 정비 | v0.7.0 (`chore/public-release-justpdf`) | JustPDF로 이름·내부 식별자 통일, Apache-2.0 `LICENSE`·`NOTICE`·`THIRD_PARTY_NOTICES.md`, 추적 파일·이력 감사, 공개용 README·`docs/MANUAL_TESTING.md` 분리 — 아래 "공개 정비 메모" |
| 배포 정비 | v0.7.1 (`chore/release-web-installer`) | GitHub Pages 웹 자동 배포(`deploy-web.yml`), `VITE_BASE_PATH` 하위 경로 빌드, 정적 호스팅 모드(`VITE_HOSTED_WEB`), README "바로 사용하기" — 아래 "배포 정비 메모" |
| AI UX 다듬기 | v0.7.1 (`feat/ai-ux-polish`) | AI 사이드 패널 폭 조절, 연결 상태·실패 원인 문구, 모델 목록 자동 조회 드롭다운, 로컬 CLI 다시 찾기(레지스트리 PATH)·경로 입력·3단계 안내, 웹의 데스크톱 전용 안내 — 아래 "AI UX 다듬기 메모" |
| Antigravity CLI | v0.7.1 (`feat/antigravity-cli`) | Gemini CLI 프리셋을 없애고 Antigravity CLI(agy) 프리셋으로 교체 — 도구 없는 에이전트 정의·`--settings` 거부·대화 기록 정리·180 KB 상한·`agy models` 목록, 예전 `gemini-cli` 설정 이전 — 위 "확인한 CLI 사양" |
| 릴리스 자동화 | v0.7.1 (`chore/ci-release-desktop`) | 태그 push → Windows 러너가 설치 파일·`SHA256SUMS.txt`를 빌드해 Release 초안(`release-desktop.yml`), `npm run release:check`(버전 일치·박힌 버전), 경로 위생 검사, `docs/RELEASING.md` — 아래 "배포 정비 메모" |

**버전 표기**: `package.json`·`src-tauri/Cargo.toml`·`src-tauri/tauri.conf.json` 세 곳이 같은 버전을 쓰고, 잠금 파일(`package-lock.json`·`src-tauri/Cargo.lock`)이 따라온다. 코드는 버전을 적지 않고 읽는다 — 데스크톱 UA(`JustPDF/…`)·MCP `serverInfo`·앱 정보 명령은 `CARGO_PKG_VERSION`, 개발 프록시 UA(`JustPDF-Proxy/…`)는 `package.json`. README는 `JustPDF_<버전>_x64-setup.exe` 자리표시와 릴리스 배지를 쓴다. `npm run release:check`가 이 모두를 검사한다(문서의 이력 줄은 제외).

**검증 명령**: `npm run release:check` · `npm run typecheck` · `npm test`(`scripts/*.test.mjs` 포함) · `npm run build` · `cd src-tauri && cargo test && cargo clippy --all-targets`(`cargo test`는 `--lib` 없이 — 모의 CLI example을 함께 빌드) · `npm run desktop:build`(= `tauri build` + Rust 경로 접두사 치환) 후 `npm run test:desktop`(모의 CLI를 빌드한 뒤 실제 빌드한 exe를 CDP로 구동).

**남은 위험·다음 후보**: Codex `unified_exec`는 끌 수 없어 읽기 전용 샌드박스·빈 작업 폴더로만 막는다. Antigravity CLI는 첫 출력 줄(대화 ID)이 오기 전에 멈추면 그 대화 기록을 지우지 못할 수 있다. MCP는 상태 없는 JSON 응답만 지원한다(서버 → 클라이언트 SSE·세션 없음).

**공개 정비 메모** (v0.7.0, Apache-2.0 공개 전 첫 정식 정리)
- **이름·식별자**: 표시명·창 제목(`… — JustPDF`)·`productName`·설치 파일(`JustPDF_<버전>_x64-setup.exe`)·실행 파일(`justpdf.exe`)·파일 연결(`JustPDF.pdf`)·UA(`JustPDF/<버전>`)를 통일했다.
  - Tauri identifier는 `io.github.just-pdf.justpdf`다(GitHub 조직 `JUST-PDF`, 저장소 <https://github.com/JUST-PDF/JustPDF>). 앱 데이터·WebView2 저장소 폴더가 이 값으로 정해지므로 이후에는 바꾸지 않는다.
  - 저작권자·게시자 표기는 `JUST-PDF`다(`NOTICE`, `tauri.conf.json` `publisher`·`copyright`, `package.json` `author`, `Cargo.toml` `authors`). 저장소·이슈 URL은 `package.json` `repository`·`homepage`·`bugs`, `Cargo.toml` `repository`, `tauri.conf.json` `bundle.homepage`에 둔다(Cargo는 저장소와 같은 `homepage`를 중복 경고하므로 넣지 않는다).
  - 내부 식별자도 함께 바꿨다: 이벤트 `justpdf://…`, IndexedDB `justpdf`, localStorage `justpdf.*`, 환경 변수 `JUSTPDF_*`, 액션 블록 ```` ```justpdf-actions ````, MCP 서버 이름 `justpdf`.
  - PDF 재편집 표식도 바꿨다: `/NM justpdf:<id>`, `/JustPDF`, Info `/JustPDFAnnotations`, 양식 폰트 리소스 `JustPDFKR<n>`.
- **이전 개발명 데이터와 호환하지 않는다**: 공개 전이라 이전 키·태그를 읽는 코드를 두지 않았다. 이전 빌드의 설정·API 키·자동 복구는 새 앱에서 보이지 않는다. 이전 빌드로 저장한 PDF의 앱 주석은 일반 PDF 주석으로 열린다(재편집 표식 미인식).
- **라이선스**: 루트에 `LICENSE`(Apache-2.0 전문)·`NOTICE`·`THIRD_PARTY_NOTICES.md`를 두었다. `package.json`·`Cargo.toml`·`tauri.conf.json`(`bundle.license`)은 `Apache-2.0`이다. 고지 목록은 npm `dependencies`의 전이 의존성과 justpdf.exe에 링크되는 Rust 크레이트(normal 의존성) 기준이다.
- **E2E 자산 검사 보강**: 앱은 없는 경로에도 `index.html`을 200으로 돌려준다. 그래서 pdf.js 6에 없는 표준 폰트 경로가 그동안 "있음"으로 통과했다. 모르는 확장자(`.bcmap`·`.icc`·`.onnx`)는 실제 파일도 `text/html`로 오므로 응답 형식으로도 가릴 수 없다. 이제 받은 바이트 수가 빌드에 들어간 원본(`public/…`) 크기와 같을 때만 통과로 보고, 검사 경로는 실제로 배포되는 `LiberationSans-Regular.ttf`로 바꿨다.
- **배포 바이너리의 로컬 경로 제거**: Rust는 의존 크레이트의 패닉 위치에 소스 절대 경로를 넣는다. 그래서 그대로 빌드한 `justpdf.exe`에는 `<CARGO_HOME>\registry\src\…` 경로가 313곳 들어 있었고, 이 경로에 빌드한 PC의 Windows 사용자 이름이 포함된다.
  - 안정판 cargo(1.100.1)는 `trim-paths`를 지원하지 않는다. 그래서 `npm run desktop:build`(`scripts/desktop-build.mjs`)가 `CARGO_ENCODED_RUSTFLAGS`에 `--remap-path-prefix`를 넣는다: `<CARGO_HOME>` → `/cargo`, `<RUSTUP_HOME>` → `/rustup`, 프로젝트 루트 → `/justpdf`. 그 뒤 `tauri build`를 실행한다.
  - 배포용 빌드는 `npx tauri build`를 직접 부르지 말고 이 명령을 쓴다.
- **테스트 입력 경로**: 경로 비노출 검사에 쓰는 가짜 절대 경로를 사용자 프로필 형태(`C:\Users\…`)가 아닌 `D:\…`로 바꿨다(의미 동일).
- **비공개 정보 감사**: 추적 파일·새 파일·커밋 이력 19개 모두에서 실제 API 키·토큰, 로컬 절대 경로, 개인 아이디, PDF·로그·빌드 산출물을 찾지 못했다. 공개 전에 커밋 작성자·커미터와 태그 작성자도 이력 전체에서 공개용 이름과 GitHub noreply 주소로 다시 썼다(트리·날짜·메시지는 그대로).

**AI UX 다듬기 메모** (v0.7.1, `feat/ai-ux-polish`)
- **패널 폭** (`features/rightpanel/panelWidth.ts`): 왼쪽 가장자리 손잡이(`role="separator"`)를 끌어 300px ~ min(창 너비의 55%, 720px)로 맞춘다. 기본 360px. 더블클릭·Enter는 기본 폭, 방향키·Home·End로도 조절한다. 끄는 동안 글자 선택을 막고, 창 밖에서 놓거나 창이 포커스를 잃어도 끌기를 끝낸다. 값은 `justpdf.ui.v1`에 저장한다.
- **모델 목록** (`services/ai/modelList.ts`): 연결 테스트(짧은 채팅 요청)에 성공하면 목록을 받는다. OpenAI 호환은 `GET {Base URL}/models`, Gemini는 `/v1beta/models`(`generateContent` 지원만), Anthropic은 `/v1/models`. 임베딩·TTS·이미지 생성 같은 대화에 못 쓰는 모델은 빼고, 프리셋 추천 → 알려진 대화 계열(새것 먼저) → 나머지 순으로 정렬한다. 공급자별로 캐시하고 [목록 새로고침]으로 다시 받는다. 키는 헤더에만 넣는다. 실패해도 대화는 막지 않고 직접 입력으로 바꾼 뒤 까닭을 한 줄로 알린다. Antigravity CLI는 `agy models`(`agent_models` 명령)로 같은 드롭다운을 채운다.
- **문구**: 연결 상태를 "연결 확인 전 / 연결됨 / 연결 실패"로 통일하고, 실패하면 원인을 한 줄로 보여 준다. 사용자에게 보이는 말을 바꿨다: 프록시 → 로컬 중계 서버, 청크·Map-Reduce → 조각·나눠 요약, 컨텍스트 창 → 한 번에 읽는 양.
- **로컬 CLI 찾기**: [다시 찾기]가 Windows 레지스트리의 PATH(사용자·시스템)를 다시 읽어, 앱을 다시 시작하지 않아도 새로 설치한 CLI를 찾는다. `.local\bin`·WinGet·npm·pnpm·Volta·nvm·bun·Yarn·scoop 위치도 찾는다. [경로 입력]은 Windows 확인 창에서 허용해야 허용 목록에 들어간다(`agent_allow_executable`). 설정 화면은 설치·로그인 → 다시 찾기 → 연결 테스트의 3단계로 안내한다.
- **웹**: 로컬 CLI를 고르면 데스크톱 앱 전용 기능임을 알리고 릴리스 링크를 보여 준다. 데스크톱에서는 쓰지 않는 "연결 방식" 선택을 숨긴다.
- **실측**: 실제 빌드한 설치본으로 `npm run test:desktop` 89개 검사 모두 통과(Antigravity CLI 형식 포함).

**배포 정비 메모** (v0.7.1, 명령어 없이 쓰는 배포 경로)
- **웹 (GitHub Pages)**: `.github/workflows/deploy-web.yml`이 `main` push·수동 실행 때 `npm ci` → `npm run fetch-assets` → `npm run build`로 빌드해 공식 Pages 액션(`configure-pages` → `upload-pages-artifact` → `deploy-pages`)으로 올린다. 저장소 Settings → Pages의 Source를 "GitHub Actions"로 한 번 바꿔야 한다.
- **하위 경로**: `VITE_BASE_PATH`가 있을 때만 Vite `base`로 쓴다(`server/basePath.ts`, 앞뒤 `/` 보정). 값이 없으면 기존과 같은 `/`이고, Tauri 빌드(`TAURI_ENV_PLATFORM`)에서는 값이 있어도 무시한다. 앱 자산 경로(폰트·OCR 모델·pdf.js·ORT)는 이미 모두 `import.meta.env.BASE_URL` 기준이었다.
- **정적 호스팅 모드** (`VITE_HOSTED_WEB=1`, `src/services/platform/web/hostedWeb.ts`): 정적 호스팅에는 같은 출처 프록시가 없다.
  - `WebNetworkAdapter`는 다른 출처 PDF를 브라우저가 직접 받는다. 실패하면 CORS로 보고 "파일을 내려받아 열기·데스크톱 앱"을 안내한다.
  - AI의 `proxy` 전송은 요청을 보내지 않고 `proxy_unavailable`("브라우저 직접"·데스크톱 앱 안내, 재시도 불가)로 끝낸다.
  - URL 열기 대화상자와 AI 연결 방식 안내 문구도 웹 버전용으로 바뀐다. 개발 서버·미리보기·데스크톱 동작은 그대로다.
- **알려진 제약**: GitHub Pages는 응답 헤더(COOP/COEP)를 설정할 수 없어 웹 버전의 로컬 OCR은 WASM 단일 스레드로 동작한다(결과 동일, 더 느림).
- **설치 파일 릴리스** (`chore/ci-release-desktop`부터): `.github/workflows/release-desktop.yml`이 `vX.Y.Z` 태그 push 때 Windows 러너(`pwsh`)에서 만든다. 절차는 `docs/RELEASING.md`.
  - 순서: `release:check`(태그 ↔ 버전 세 곳, 의존성 설치 전에 실패) → Rust(`rust-toolchain.toml` 고정 버전)·캐시(`rust-cache`·자산) → `npm ci`·`fetch-assets` → `typecheck`·`vitest`·`cargo test --locked`(`generate_context!`가 `dist`를 읽으므로 먼저 `vite build`) → `desktop:build` → 설치 파일 확인·경로 위생 검사 → `Get-FileHash`로 `SHA256SUMS.txt`·본문 → `gh release create --draft`.
  - 본문(`scripts/release-notes.mjs`): annotated 태그 본문(첫 줄에 버전이 있으면 제목) → 없으면 GitHub 자동 변경 내역. 다운로드 표(실제 MiB)·웹 링크·SmartScreen 안내·SHA-256·PowerShell 확인 명령. `SHA256SUMS.txt`의 해시를 Node로 다시 계산해 맞춰 본다. `actions/checkout`은 태그를 가벼운 태그로 받아 오므로 태그 객체를 다시 fetch한다.
  - 경로 위생(`scripts/check-binary-paths.mjs`): `justpdf.exe`에서 홈·`CARGO_HOME`·`RUSTUP_HOME`·작업 폴더·`RUNNER_TEMP`·`RUNNER_TOOL_CACHE`·`runneradmin`을 UTF-8·UTF-16LE, `\`·`/`·`\\` 구분자로 찾으면 실패. 그 밖의 `X:\Users\…`는 앱 안내 문구의 예시 경로도 걸려 참고로만 보여 준다. 경로를 바꿔 넣지 않은 디버그 바이너리에서는 `<CARGO_HOME>\registry\…`를 잡는다.
  - 드라이런: 수동 실행은 Release 없이 Artifact만 올린다(`main`에서 돌리면 캐시가 `main`에 저장돼 태그 실행이 이어 받는다). 같은 태그로 다시 실행하면 초안은 덮어쓰고, 공개된 릴리스는 건드리지 않고 실패한다. 버전에 `-`가 있으면 pre-release.
  - `desktop-build.mjs`는 Tauri CLI를 셸·npx 없이 `node <@tauri-apps/cli>/tauri.js`로 실행하고, 바꿔 넣는 경로를 로그에 남긴다.
  - PowerShell(5.1 등)은 `npm run … -- --tag`의 `--`를 지워 npm이 `--tag`를 가져가므로, `release:check`는 `--tag` → `RELEASE_TAG` → `npm_config_tag` 순서로 태그를 찾는다(워크플로는 `RELEASE_TAG`).
  - **8.3 짧은 이름**: 첫 드라이런(v0.7.1 커밋)에서 `cargo test`가 실패했다. 러너의 `TEMP`는 `C:\Users\RUNNER~1\…`(짧은 이름)이다. 자식 프로세스의 cwd는 받은 그대로 짧은 이름이고, `canonicalize`는 긴 이름(`runneradmin`)을 돌려줘 문자열 비교가 어긋났다. 테스트는 양쪽을 `dunce::canonicalize`해 비교한다.
    - 같은 문제를 막으려고 `scripts/windows-paths.mjs`(긴 이름 `realpathSync.native` · 짧은 이름 PowerShell 한 번 · `samePath`)를 세 스크립트가 같이 쓴다.
    - `desktop-build.mjs`: 경로마다 받은 표기·긴 이름·짧은 이름을 모두 `--remap-path-prefix`로 넘긴다.
    - `check-binary-paths.mjs`: `TEMP`·`TMP`를 더하고 경로마다 긴·짧은 이름도 찾는다. 이전에는 `C:\Users\RUNNER~1\…`가 참고로만 나와 통과했다.
    - `release-check.mjs`: git 최상위와 root를 긴 이름으로 비교한다. 이전에는 짧은 이름 root에서 추적 안 하는 파일까지 훑었다.
    - 확인: `TMP`·`TEMP`를 짧은 이름으로 두고 `cargo test`·`vitest`를 모두 돌린다.
