# Third-Party Notices — JustPDF

JustPDF 자체는 [Apache License 2.0](LICENSE)으로 배포됩니다 (저작권 고지는 [NOTICE](NOTICE)).
이 문서는 JustPDF 배포물 — Windows 설치 파일(`JustPDF_<버전>_x64-setup.exe`), 실행 파일(`justpdf.exe`), 웹 빌드(`dist/`) — 에 함께 들어가는
서드파티 소프트웨어·자산과 그 라이선스를 정리합니다.

- 각 구성요소의 원본 LICENSE·NOTICE 파일이 정본이며, 이 문서는 그 요약과 고지입니다.
- 목록 기준: v0.7.0의 `package-lock.json`·`src-tauri/Cargo.lock`. npm 런타임 의존성(`dependencies`와 그 전이 의존성) 159개,
  Windows x64 실행 파일에 링크되는 Rust 크레이트(빌드·개발 의존성 제외) 282개.
- 개발 전용 의존성(`devDependencies`, 빌드·테스트 도구)은 배포물에 들어가지 않으며 [§6](#6-개발-전용-의존성-배포물에-포함되지-않음)에 따로 구분했습니다.
- 폰트·OCR 모델은 저장소에 포함하지 않고 `npm run fetch-assets`로 받습니다(SHA-256 고정). 받은 자산은 빌드 시 배포물에 들어갑니다.

## 목차

1. [핵심 자산 (폰트·OCR 모델·pdf.js·ONNX Runtime 런타임 파일)](#1-핵심-자산)
2. [주요 런타임 라이브러리](#2-주요-런타임-라이브러리)
3. [npm 런타임 의존성 전체](#3-npm-런타임-의존성-전체)
4. [Rust 크레이트 전체 (justpdf.exe)](#4-rust-크레이트-전체-justpdfexe)
5. [특별 고지 (MPL-2.0·Unicode·설치 프로그램)](#5-특별-고지)
6. [개발 전용 의존성 (배포물에 포함되지 않음)](#6-개발-전용-의존성-배포물에-포함되지-않음)
7. [라이선스 전문](#7-라이선스-전문)

## 1. 핵심 자산

### 1.1 나눔고딕 (NanumGothic) — SIL Open Font License 1.1

| 항목 | 내용 |
|---|---|
| 파일 | `public/fonts/NanumGothic-Regular.ttf`, `public/fonts/NanumGothic-Bold.ttf` |
| 용도 | 한글 텍스트 박스·본문 수정·양식 값의 PDF 내보내기(서브셋 임베딩), 화면 미리 보기 |
| 출처 | [google/fonts `ofl/nanumgothic`](https://github.com/google/fonts/tree/main/ofl/nanumgothic) |
| 저작권 | Copyright (c) 2010, NHN Corporation (http://www.nhncorp.com), with Reserved Font Name Nanum, Naver Nanum, NanumGothic, Naver NanumGothic, NanumMyeongjo, Naver NanumMyeongjo, NanumBrush, Naver NanumBrush, NanumPen, Naver NanumPen. |
| 라이선스 | SIL Open Font License 1.1 — 전문은 [§7.2](#72-sil-open-font-license-11-나눔고딕) |
| 변경 | 없음. 폰트 파일을 수정하지 않고 그대로 배포합니다. 앱 CSS의 글꼴 패밀리 별칭(`JustPDF KR`)은 원본 폰트 파일을 가리키는 이름일 뿐이며, 폰트 자체의 이름은 바꾸지 않습니다. |

### 1.2 PP-OCRv5 ONNX 모델 — Apache License 2.0

| 항목 | 내용 |
|---|---|
| 파일 | `public/models/ocr/ch_PP-OCRv5_det_mobile.onnx`(텍스트 영역 검출), `public/models/ocr/korean_PP-OCRv5_rec_mobile.onnx`(한글·영문·숫자 인식), `public/models/ocr/ppocrv5_korean_dict.txt`(문자 사전) |
| 원저작 | [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) PP-OCRv5 — Copyright (c) PaddlePaddle Authors, Apache License 2.0 |
| ONNX 변환본 | [RapidOCR](https://github.com/RapidAI/RapidOCR) (RapidAI) — Apache License 2.0. ModelScope `RapidAI/RapidOCR` 태그 `v3.10.1`에서 받음 |
| 변경 | 없음. `scripts/fetch-assets.mjs`가 SHA-256으로 고정한 파일을 그대로 배포합니다. |
| 라이선스 전문 | [LICENSE](LICENSE) (Apache License 2.0) |

### 1.3 pdf.js 런타임 자산 (`public/vendor/pdfjs`)

`npm install` 때 `pdfjs-dist`(6.5.438)에서 복사되어 배포물에 들어갑니다. 각 폴더에 원본 라이선스 파일이 **함께 배포**됩니다.

| 폴더 | 구성요소 | 라이선스 | 함께 배포되는 고지 파일 |
|---|---|---|---|
| `cmaps/` | Adobe CMap 자료 (CJK 글자 매핑) | BSD-3-Clause — Copyright 1990-2009 Adobe Systems Incorporated | `cmaps/LICENSE` |
| `standard_fonts/` | PDFium 표준 Type 1 글꼴 (`*.pfb`) | BSD-3-Clause — Copyright 2014 PDFium Authors | `standard_fonts/LICENSE_FOXIT` |
| `standard_fonts/` | Liberation Sans 글꼴 (`LiberationSans-*.ttf`) | Liberation 글꼴 라이선스 (GPL-2.0 + 글꼴 임베딩 예외, Red Hat, Inc.) | `standard_fonts/LICENSE_LIBERATION` |
| `wasm/` | OpenJPEG(JPEG 2000) 디코더 | BSD-2-Clause — UCL 외 기여자 / pdf.js 래퍼 BSD-2-Clause (Mozilla Foundation) | `wasm/LICENSE_OPENJPEG`, `wasm/LICENSE_PDFJS_OPENJPEG` |
| `wasm/` | JBIG2 디코더 (PDFium) | BSD-3-Clause·Apache-2.0 (PDFium Authors) / pdf.js 래퍼 Apache-2.0 | `wasm/LICENSE_JBIG2`, `wasm/LICENSE_PDFJS_JBIG2` |
| `wasm/` | qcms 색 관리 | MIT — Mozilla Corporation, Marti Maria / pdf.js 래퍼 MIT | `wasm/LICENSE_QCMS`, `wasm/LICENSE_PDFJS_QCMS` |
| `wasm/` | QuickJS (양식 스크립트 샌드박스) | MIT — Fabrice Bellard, Charlie Gordon / pdf.js 래퍼 MIT (Mozilla Foundation) | `wasm/LICENSE_QUICKJS`, `wasm/LICENSE_PDFJS_QUICKJS` |
| `iccs/` | CGATS001Compat ICC 프로필 | CC0-1.0 | `iccs/LICENSE` |

Liberation 글꼴은 수정하지 않고 pdf.js 배포본 그대로 사용합니다. 글꼴 원본 소스는 [liberationfonts/liberation-fonts](https://github.com/liberationfonts/liberation-fonts), pdf.js 배포본은 [mozilla/pdf.js](https://github.com/mozilla/pdf.js)에서 받을 수 있습니다.

### 1.4 ONNX Runtime Web 런타임 (`public/vendor/ort`)

`onnxruntime-web`(1.31.1)의 `ort-wasm-simd-threaded.jsep.mjs`·`ort-wasm-simd-threaded.jsep.wasm` — MIT License, Copyright (c) Microsoft Corporation.
WASM 바이너리에 포함된 ONNX Runtime 자체의 서드파티 구성요소는 [microsoft/onnxruntime `ThirdPartyNotices.txt`](https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt)를 따릅니다.

### 1.5 KaTeX 글꼴·스타일

`katex`(0.16.47)의 CSS와 woff2 글꼴이 앱 번들에 들어갑니다 — MIT License, Copyright (c) 2013-2020 Khan Academy and other contributors.

## 2. 주요 런타임 라이브러리

| 구성요소 | 버전 | 라이선스 | 저작권 | 용도 |
|---|---|---|---|---|
| [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) | 6.5.438 | Apache-2.0 | Mozilla Foundation | PDF 렌더링·텍스트 추출 |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | 1.17.1 | MIT | Copyright (c) 2019 Andrew Dillon | PDF 저장·편집·병합 |
| [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) | 1.1.1 | MIT | Devon Govett · pdf-lib 기여자 | 폰트 서브셋 임베딩 |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (`onnxruntime-web`) | 1.31.1 | MIT | Copyright (c) Microsoft Corporation | 로컬 OCR 추론 (WebGPU·WASM) |
| [React](https://github.com/facebook/react) · React DOM | 19.3.1 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates. | UI |
| [KaTeX](https://github.com/KaTeX/KaTeX) | 0.16.47 | MIT | Copyright (c) 2013-2020 Khan Academy and other contributors | AI 답변 수식 렌더 |
| [react-markdown](https://github.com/remarkjs/react-markdown) · remark-gfm · remark-math · rehype-katex | 10.1.0 외 | MIT | Espen Hovlandsdal, Titus Wormer, remarkjs 기여자 | AI 답변 마크다운 |
| [Zustand](https://github.com/pmndrs/zustand) | 5.1.0 | MIT | Copyright (c) 2019 Paul Henschel | 상태 관리 |
| [Immer](https://github.com/immerjs/immer) | 11.2.14 | MIT | Copyright (c) 2017 Michel Weststrate | 불변 상태·실행 취소 |
| [idb](https://github.com/jakearchibald/idb) | 8.0.4 | ISC | Copyright (c) 2016, Jake Archibald | IndexedDB 자동 복구 저장 |
| [Lucide](https://github.com/lucide-icons/lucide) (`lucide-react`) | 1.88.0 | ISC | Lucide Icons and Contributors | 아이콘 |
| [dnd kit](https://github.com/clauderic/dnd-kit) (`@dnd-kit/*`) | 6.3.1 외 | MIT | Copyright (c) 2021, Claudéric Demers | 페이지 드래그 정렬 |
| [Tauri](https://github.com/tauri-apps/tauri) (`tauri` 크레이트·`@tauri-apps/api`) | 2.13.0 / 2.13.0 | Apache-2.0 OR MIT | Tauri Apps Contributors · The Tauri Programme in the Commons Conservancy | 데스크톱 앱 셸 |
| tauri-plugin-dialog · tauri-plugin-single-instance | 2.9.0 · 2.5.5 | Apache-2.0 OR MIT | Tauri Apps Contributors · The Tauri Programme in the Commons Conservancy | 파일 대화상자·단일 인스턴스 |
| [reqwest](https://github.com/seanmonstar/reqwest) | 0.13.5 | MIT OR Apache-2.0 | Sean McArthur | 네이티브 HTTP (SSE·URL PDF) |
| [Tokio](https://github.com/tokio-rs/tokio) | 1.54.1 | MIT | Tokio Contributors | 비동기 런타임·MCP 서버 |
| [Serde](https://github.com/serde-rs/serde) · serde_json | 1.0.229 | MIT OR Apache-2.0 | Erick Tryzelaar, David Tolnay | 직렬화 |
| [windows-rs](https://github.com/microsoft/windows-rs) (`windows`·`windows-sys`) | 0.62.2 외 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation | Win32 API (Job 개체·프로세스 트리 종료 등) |

WebView2 런타임은 Windows 구성요소로, 설치 파일에 들어 있지 않습니다(없으면 설치 중 Microsoft 배포 부트스트래퍼를 받습니다).

## 3. npm 런타임 의존성 전체

`package.json`의 `dependencies`와 그 전이 의존성 159개입니다. ★ = 직접 의존성. 저작권 열은 각 패키지의 LICENSE 파일 첫 저작권 줄입니다(비어 있으면 저장소 참조).

| 패키지 | 버전 | 라이선스 | 저작권 |
|---|---|---|---|
| [@dnd-kit/accessibility](https://github.com/clauderic/dnd-kit) | 3.1.1 | MIT | Copyright (c) 2021, Claudéric Demers |
| ★ [@dnd-kit/core](https://github.com/clauderic/dnd-kit) | 6.3.1 | MIT | Copyright (c) 2021, Claudéric Demers |
| ★ [@dnd-kit/sortable](https://github.com/clauderic/dnd-kit) | 10.0.0 | MIT | Copyright (c) 2021, Claudéric Demers |
| ★ [@dnd-kit/utilities](https://github.com/clauderic/dnd-kit) | 3.2.2 | MIT | Copyright (c) 2021, Claudéric Demers |
| ★ [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) | 1.1.1 | MIT | Devon Govett (fontkit) · pdf-lib 기여자 |
| [@pdf-lib/standard-fonts](https://github.com/Hopding/standard-fonts) | 1.0.0 | MIT | Copyright (c) 2018 Andrew Dillon |
| [@pdf-lib/upng](https://github.com/Hopding/upng) | 1.0.1 | MIT | Copyright (c) 2017 Photopea |
| [@protobufjs/aspromise](https://github.com/dcodeIO/protobuf.js) | 1.1.2 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| [@protobufjs/base64](https://github.com/dcodeIO/protobuf.js) | 1.1.2 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| [@protobufjs/codegen](https://github.com/dcodeIO/protobuf.js) | 2.0.5 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| [@protobufjs/eventemitter](https://github.com/dcodeIO/protobuf.js) | 1.1.1 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| [@protobufjs/fetch](https://github.com/dcodeIO/protobuf.js) | 1.1.1 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| [@protobufjs/float](https://github.com/dcodeIO/protobuf.js) | 1.0.2 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| [@protobufjs/path](https://github.com/dcodeIO/protobuf.js) | 1.1.2 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| [@protobufjs/pool](https://github.com/dcodeIO/protobuf.js) | 1.1.0 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| [@protobufjs/utf8](https://github.com/protobufjs/protobuf.js) | 1.1.2 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| ★ [@tauri-apps/api](https://github.com/tauri-apps/tauri) | 2.13.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| [@types/debug](https://github.com/DefinitelyTyped/DefinitelyTyped) | 4.1.13 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/estree](https://github.com/DefinitelyTyped/DefinitelyTyped) | 1.0.11 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/estree-jsx](https://github.com/DefinitelyTyped/DefinitelyTyped) | 1.0.5 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/hast](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.0.5 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/katex](https://github.com/DefinitelyTyped/DefinitelyTyped) | 0.16.8 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/mdast](https://github.com/DefinitelyTyped/DefinitelyTyped) | 4.0.4 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/ms](https://github.com/DefinitelyTyped/DefinitelyTyped) | 2.1.0 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped) | 22.20.7 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/react](https://github.com/DefinitelyTyped/DefinitelyTyped) | 19.3.3 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/unist](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.0.3 | MIT | Copyright (c) Microsoft Corporation. |
| [@types/unist](https://github.com/DefinitelyTyped/DefinitelyTyped) | 2.0.11 | MIT | Copyright (c) Microsoft Corporation. |
| [@ungap/structured-clone](https://github.com/ungap/structured-clone) | 1.4.0 | ISC | Copyright (c) 2021, Andrea Giammarchi, @WebReflection |
| [bail](https://github.com/wooorm/bail) | 2.0.2 | MIT | Copyright (c) 2015 Titus Wormer |
| [ccount](https://github.com/wooorm/ccount) | 2.0.1 | MIT | Copyright (c) 2015 Titus Wormer |
| [character-entities](https://github.com/wooorm/character-entities) | 2.0.2 | MIT | Copyright (c) 2015 Titus Wormer |
| [character-entities-html4](https://github.com/wooorm/character-entities-html4) | 2.1.0 | MIT | Copyright (c) 2015 Titus Wormer |
| [character-entities-legacy](https://github.com/wooorm/character-entities-legacy) | 3.0.0 | MIT | Copyright (c) 2015 Titus Wormer |
| [character-reference-invalid](https://github.com/wooorm/character-reference-invalid) | 2.0.1 | MIT | Copyright (c) 2015 Titus Wormer |
| [comma-separated-tokens](https://github.com/wooorm/comma-separated-tokens) | 2.0.3 | MIT | Copyright (c) 2016 Titus Wormer |
| [commander](https://github.com/tj/commander.js) | 8.3.0 | MIT | Copyright (c) 2011 TJ Holowaychuk |
| [csstype](https://github.com/frenic/csstype) | 3.2.4 | MIT | Copyright (c) 2017-2018 Fredrik Nicol |
| [debug](https://github.com/debug-js/debug) | 4.4.3 | MIT | Copyright (c) 2014-2017 TJ Holowaychuk |
| [decode-named-character-reference](https://github.com/wooorm/decode-named-character-reference) | 1.3.0 | MIT | Copyright (c) Titus Wormer |
| [dequal](https://github.com/lukeed/dequal) | 2.0.3 | MIT | Copyright (c) Luke Edwards (lukeed.com) |
| [devlop](https://github.com/wooorm/devlop) | 1.1.0 | MIT | Copyright (c) 2023 Titus Wormer |
| [entities](https://github.com/fb55/entities) | 9.0.0 | BSD-2-Clause | Copyright (c) Felix Böhm |
| [escape-string-regexp](https://github.com/sindresorhus/escape-string-regexp) | 5.0.0 | MIT | Copyright (c) Sindre Sorhus (https://sindresorhus.com) |
| [estree-util-is-identifier-name](https://github.com/syntax-tree/estree-util-is-identifier-name) | 3.0.0 | MIT | Copyright (c) 2020 Titus Wormer |
| [extend](https://github.com/justmoon/node-extend) | 3.0.2 | MIT | Copyright (c) 2014 Stefan Thomas |
| [flatbuffers](https://github.com/google/flatbuffers) | 25.9.23 | Apache-2.0 |  |
| [guid-typescript](https://github.com/NicolasDeveloper/guid-typescript) | 1.0.9 | ISC |  |
| [hast-util-from-dom](https://github.com/syntax-tree/hast-util-from-dom) | 5.0.1 | ISC | Copyright (c) Keith McKnight |
| [hast-util-from-html](https://github.com/syntax-tree/hast-util-from-html) | 2.1.0 | MIT | Copyright (c) Titus Wormer |
| [hast-util-from-html-isomorphic](https://github.com/syntax-tree/hast-util-from-html-isomorphic) | 2.0.0 | MIT | Copyright (c) 2023 Remco Haszing |
| [hast-util-from-parse5](https://github.com/syntax-tree/hast-util-from-parse5) | 8.0.4 | MIT | Copyright (c) Titus Wormer |
| [hast-util-parse-selector](https://github.com/syntax-tree/hast-util-parse-selector) | 4.0.0 | MIT | Copyright (c) 2016 Titus Wormer |
| [hast-util-to-jsx-runtime](https://github.com/syntax-tree/hast-util-to-jsx-runtime) | 2.3.7 | MIT | Copyright (c) Titus Wormer |
| [hast-util-to-text](https://github.com/syntax-tree/hast-util-to-text) | 4.0.5 | MIT | Copyright (c) Titus Wormer |
| [hast-util-whitespace](https://github.com/syntax-tree/hast-util-whitespace) | 3.0.0 | MIT | Copyright (c) 2016 Titus Wormer |
| [hastscript](https://github.com/syntax-tree/hastscript) | 9.0.3 | MIT | Copyright (c) Titus Wormer |
| [html-url-attributes](https://github.com/rehypejs/rehype-minify/tree/main/packages/html-url-attributes) | 3.0.1 | MIT | Copyright (c) Titus Wormer |
| ★ [idb](https://github.com/jakearchibald/idb) | 8.0.4 | ISC | Copyright (c) 2016, Jake Archibald |
| ★ [immer](https://github.com/immerjs/immer) | 11.2.14 | MIT | Copyright (c) 2017 Michel Weststrate |
| [inline-style-parser](https://github.com/remarkablemark/inline-style-parser) | 0.2.9 | MIT | Copyright (c) 2012 TJ Holowaychuk |
| [is-alphabetical](https://github.com/wooorm/is-alphabetical) | 2.0.1 | MIT | Copyright (c) 2016 Titus Wormer |
| [is-alphanumerical](https://github.com/wooorm/is-alphanumerical) | 2.0.1 | MIT | Copyright (c) 2016 Titus Wormer |
| [is-decimal](https://github.com/wooorm/is-decimal) | 2.0.1 | MIT | Copyright (c) 2016 Titus Wormer |
| [is-hexadecimal](https://github.com/wooorm/is-hexadecimal) | 2.0.1 | MIT | Copyright (c) 2016 Titus Wormer |
| [is-plain-obj](https://github.com/sindresorhus/is-plain-obj) | 4.1.0 | MIT | Copyright (c) Sindre Sorhus (https://sindresorhus.com) |
| ★ [katex](https://github.com/KaTeX/KaTeX) | 0.16.47 | MIT | Copyright (c) 2013-2020 Khan Academy and other contributors |
| [long](https://github.com/dcodeIO/long.js) | 5.3.2 | Apache-2.0 |  |
| [longest-streak](https://github.com/wooorm/longest-streak) | 3.1.0 | MIT | Copyright (c) 2015 Titus Wormer |
| ★ [lucide-react](https://github.com/lucide-icons/lucide) | 1.88.0 | ISC | Copyright (c) 2026 Lucide Icons and Contributors |
| [markdown-table](https://github.com/wooorm/markdown-table) | 3.1.0 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-find-and-replace](https://github.com/syntax-tree/mdast-util-find-and-replace) | 3.0.5 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-from-markdown](https://github.com/syntax-tree/mdast-util-from-markdown) | 2.1.0 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-gfm](https://github.com/syntax-tree/mdast-util-gfm) | 3.1.0 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-gfm-autolink-literal](https://github.com/syntax-tree/mdast-util-gfm-autolink-literal) | 2.1.2 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-gfm-footnote](https://github.com/syntax-tree/mdast-util-gfm-footnote) | 2.1.0 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-gfm-strikethrough](https://github.com/syntax-tree/mdast-util-gfm-strikethrough) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-gfm-table](https://github.com/syntax-tree/mdast-util-gfm-table) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-gfm-task-list-item](https://github.com/syntax-tree/mdast-util-gfm-task-list-item) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-math](https://github.com/syntax-tree/mdast-util-math) | 3.0.0 | MIT | Copyright (c) 2020 Titus Wormer |
| [mdast-util-mdx-expression](https://github.com/syntax-tree/mdast-util-mdx-expression) | 2.0.1 | MIT | Copyright (c) 2020 Titus Wormer |
| [mdast-util-mdx-jsx](https://github.com/syntax-tree/mdast-util-mdx-jsx) | 3.2.2 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-mdxjs-esm](https://github.com/syntax-tree/mdast-util-mdxjs-esm) | 2.0.1 | MIT | Copyright (c) 2020 Titus Wormer |
| [mdast-util-phrasing](https://github.com/syntax-tree/mdast-util-phrasing) | 4.1.0 | MIT | Copyright (c) 2017 Titus Wormer |
| [mdast-util-to-hast](https://github.com/syntax-tree/mdast-util-to-hast) | 13.2.2 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-to-markdown](https://github.com/syntax-tree/mdast-util-to-markdown) | 2.2.6 | MIT | Copyright (c) Titus Wormer |
| [mdast-util-to-string](https://github.com/syntax-tree/mdast-util-to-string) | 4.0.0 | MIT | Copyright (c) 2015 Titus Wormer |
| [micromark](https://github.com/micromark/micromark/tree/main/packages/micromark) | 4.0.3 | MIT | Copyright (c) Titus Wormer |
| [micromark-core-commonmark](https://github.com/micromark/micromark/tree/main/packages/micromark-core-commonmark) | 2.0.4 | MIT | Copyright (c) Titus Wormer |
| [micromark-extension-gfm](https://github.com/micromark/micromark-extension-gfm) | 3.0.0 | MIT | Copyright (c) 2020 Titus Wormer |
| [micromark-extension-gfm-autolink-literal](https://github.com/micromark/micromark-extension-gfm-autolink-literal) | 2.1.0 | MIT | Copyright (c) 2020 Titus Wormer |
| [micromark-extension-gfm-footnote](https://github.com/micromark/micromark-extension-gfm-footnote) | 2.1.0 | MIT | Copyright (c) 2021 Titus Wormer |
| [micromark-extension-gfm-strikethrough](https://github.com/micromark/micromark-extension-gfm-strikethrough) | 2.1.0 | MIT | Copyright (c) 2020 Titus Wormer |
| [micromark-extension-gfm-table](https://github.com/micromark/micromark-extension-gfm-table) | 2.1.2 | MIT | Copyright (c) Titus Wormer |
| [micromark-extension-gfm-tagfilter](https://github.com/micromark/micromark-extension-gfm-tagfilter) | 2.0.0 | MIT | Copyright (c) 2020 Titus Wormer |
| [micromark-extension-gfm-task-list-item](https://github.com/micromark/micromark-extension-gfm-task-list-item) | 2.1.0 | MIT | Copyright (c) 2020 Titus Wormer |
| [micromark-extension-math](https://github.com/micromark/micromark-extension-math) | 3.1.0 | MIT | Copyright (c) 2020 Titus Wormer |
| [micromark-factory-destination](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-destination) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-factory-label](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-label) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-factory-space](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-space) | 2.1.0 | MIT | Copyright (c) Titus Wormer |
| [micromark-factory-title](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-title) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-factory-whitespace](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-whitespace) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-character](https://github.com/micromark/micromark/tree/main/packages/micromark-util-character) | 2.1.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-chunked](https://github.com/micromark/micromark/tree/main/packages/micromark-util-chunked) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-classify-character](https://github.com/micromark/micromark/tree/main/packages/micromark-util-classify-character) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-combine-extensions](https://github.com/micromark/micromark/tree/main/packages/micromark-util-combine-extensions) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-decode-numeric-character-reference](https://github.com/micromark/micromark/tree/main/packages/micromark-util-decode-numeric-character-reference) | 2.0.2 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-decode-string](https://github.com/micromark/micromark/tree/main/packages/micromark-util-decode-string) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-edit-map](https://github.com/micromark/micromark/tree/main/packages/micromark-util-edit-map) | 1.0.0 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-encode](https://github.com/micromark/micromark/tree/main/packages/micromark-util-encode) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-html-tag-name](https://github.com/micromark/micromark/tree/main/packages/micromark-util-html-tag-name) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-normalize-identifier](https://github.com/micromark/micromark/tree/main/packages/micromark-util-normalize-identifier) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-resolve-all](https://github.com/micromark/micromark/tree/main/packages/micromark-util-resolve-all) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-sanitize-uri](https://github.com/micromark/micromark/tree/main/packages/micromark-util-sanitize-uri) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-subtokenize](https://github.com/micromark/micromark/tree/main/packages/micromark-util-subtokenize) | 2.1.0 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-symbol](https://github.com/micromark/micromark/tree/main/packages/micromark-util-symbol) | 2.0.1 | MIT | Copyright (c) Titus Wormer |
| [micromark-util-types](https://github.com/micromark/micromark/tree/main/packages/micromark-util-types) | 2.0.3 | MIT | Copyright (c) Titus Wormer |
| [ms](https://github.com/vercel/ms) | 2.1.3 | MIT | Copyright (c) 2020 Vercel, Inc. |
| [onnxruntime-common](https://github.com/Microsoft/onnxruntime) | 1.31.1 | MIT | Copyright (c) Microsoft Corporation |
| ★ [onnxruntime-web](https://github.com/Microsoft/onnxruntime) | 1.31.1 | MIT | Copyright (c) Microsoft Corporation |
| [pako](https://github.com/nodeca/pako) | 1.0.11 | (MIT AND Zlib) | Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn |
| [parse-entities](https://github.com/wooorm/parse-entities) | 4.0.2 | MIT | Copyright (c) Titus Wormer |
| [parse5](https://github.com/inikulin/parse5) | 8.1.1 | MIT | Copyright (c) 2013-2019 Ivan Nikulin |
| ★ [pdf-lib](https://github.com/Hopding/pdf-lib) | 1.17.1 | MIT | Copyright (c) 2019 Andrew Dillon |
| ★ [pdfjs-dist](https://github.com/mozilla/pdf.js) | 6.5.438 | Apache-2.0 | Mozilla Foundation (pdf.js 기여자) |
| [platform](https://github.com/bestiejs/platform.js) | 1.3.6 | MIT | Copyright 2014-2020 Benjamin Tan |
| [property-information](https://github.com/wooorm/property-information) | 7.2.0 | MIT | Copyright (c) Titus Wormer |
| [protobufjs](https://github.com/protobufjs/protobuf.js) | 7.6.6 | BSD-3-Clause | Copyright (c) 2016, Daniel Wirtz All rights reserved. |
| ★ [react](https://github.com/react/react) | 19.3.1 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates. |
| ★ [react-dom](https://github.com/react/react) | 19.3.1 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates. |
| ★ [react-markdown](https://github.com/remarkjs/react-markdown) | 10.1.0 | MIT | Copyright (c) Espen Hovlandsdal |
| ★ [rehype-katex](https://github.com/remarkjs/remark-math/tree/main/packages/rehype-katex) | 7.0.1 | MIT | remarkjs/remark-math 기여자 |
| ★ [remark-gfm](https://github.com/remarkjs/remark-gfm) | 4.0.1 | MIT | Copyright (c) Titus Wormer |
| ★ [remark-math](https://github.com/remarkjs/remark-math/tree/main/packages/remark-math) | 6.0.0 | MIT | remarkjs/remark-math 기여자 |
| [remark-parse](https://github.com/remarkjs/remark/tree/main/packages/remark-parse) | 11.0.0 | MIT | Copyright (c) 2014 Titus Wormer |
| [remark-rehype](https://github.com/remarkjs/remark-rehype) | 11.1.2 | MIT | Copyright (c) Titus Wormer |
| [remark-stringify](https://github.com/remarkjs/remark/tree/main/packages/remark-stringify) | 11.0.0 | MIT | Copyright (c) 2014 Titus Wormer |
| [scheduler](https://github.com/react/react) | 0.28.0 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates. |
| [space-separated-tokens](https://github.com/wooorm/space-separated-tokens) | 2.0.2 | MIT | Copyright (c) 2016 Titus Wormer |
| [stringify-entities](https://github.com/wooorm/stringify-entities) | 4.0.5 | MIT | Copyright (c) Titus Wormer |
| [style-to-object](https://github.com/remarkablemark/style-to-object) | 2.0.2 | MIT | Copyright (c) 2017 Menglin "Mark" Xu |
| [trim-lines](https://github.com/wooorm/trim-lines) | 3.0.1 | MIT | Copyright (c) 2015 Titus Wormer |
| [trough](https://github.com/wooorm/trough) | 2.2.0 | MIT | Copyright (c) 2016 Titus Wormer |
| [tslib](https://github.com/Microsoft/tslib) | 2.9.1 | 0BSD | Copyright (c) Microsoft Corporation. |
| [tslib](https://github.com/Microsoft/tslib) | 1.14.1 | 0BSD | Copyright (c) Microsoft Corporation. |
| [undici-types](https://github.com/nodejs/undici) | 6.21.0 | MIT | Copyright (c) Matteo Collina and Undici contributors |
| [unified](https://github.com/unifiedjs/unified) | 11.0.5 | MIT | Copyright (c) 2015 Titus Wormer |
| [unist-util-is](https://github.com/syntax-tree/unist-util-is) | 6.0.1 | MIT | Copyright (c) 2015 Titus Wormer |
| [unist-util-position](https://github.com/syntax-tree/unist-util-position) | 5.0.0 | MIT | Copyright (c) 2015 Titus Wormer |
| [unist-util-remove-position](https://github.com/syntax-tree/unist-util-remove-position) | 5.0.0 | MIT | Copyright (c) 2016 Titus Wormer |
| [unist-util-stringify-position](https://github.com/syntax-tree/unist-util-stringify-position) | 4.0.0 | MIT | Copyright (c) 2016 Titus Wormer |
| [unist-util-visit](https://github.com/syntax-tree/unist-util-visit) | 5.2.0 | MIT | Copyright (c) Titus Wormer |
| [unist-util-visit-parents](https://github.com/syntax-tree/unist-util-visit-parents) | 6.1.0 | MIT | Copyright (c) Titus Wormer |
| [vfile](https://github.com/vfile/vfile) | 6.0.3 | MIT | Copyright (c) 2015 Titus Wormer |
| [vfile-location](https://github.com/vfile/vfile-location) | 5.0.4 | MIT | Copyright (c) Titus Wormer |
| [vfile-message](https://github.com/vfile/vfile-message) | 4.0.4 | MIT | Copyright (c) Titus Wormer |
| [web-namespaces](https://github.com/wooorm/web-namespaces) | 2.0.1 | MIT | Copyright (c) 2016 Titus Wormer |
| ★ [zustand](https://github.com/pmndrs/zustand) | 5.1.0 | MIT | Copyright (c) 2019 Paul Henschel |
| [zwitch](https://github.com/wooorm/zwitch) | 2.0.4 | MIT | Copyright (c) 2016 Titus Wormer |

제외: `@napi-rs/canvas`, `@napi-rs/canvas-win32-x64-msvc` — `pdfjs-dist`가 Node.js 환경에서만 쓰는 선택 의존성(네이티브 캔버스)으로, 브라우저·데스크톱 번들에는 들어가지 않습니다.

## 4. Rust 크레이트 전체 (justpdf.exe)

Windows x64 실행 파일에 링크되는 크레이트 282개입니다(normal 의존성만, 빌드·개발 의존성 제외). ★ = 직접 의존성, ⚙ = 컴파일 시점에만 쓰는 절차 매크로.
`A OR B` 이중 라이선스 크레이트는 그중 하나(주로 MIT 또는 Apache-2.0)를 따릅니다.

| 크레이트 | 버전 | 라이선스 | 저작권·작성자 |
|---|---|---|---|
| [adler2](https://github.com/oyvindln/adler2) | 2.0.1 | 0BSD OR MIT OR Apache-2.0 | Copyright (C) Jonas Schievink |
| [aho-corasick](https://github.com/BurntSushi/aho-corasick) | 1.1.5 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [alloc-no-stdlib](https://github.com/dropbox/rust-alloc-no-stdlib) | 3.0.0 | BSD-3-Clause | Copyright (c) 2016 Dropbox, Inc. |
| [alloc-stdlib](https://github.com/dropbox/rust-alloc-no-stdlib) | 0.3.0 | BSD-3-Clause | Daniel Reiter Horn |
| [anyhow](https://github.com/dtolnay/anyhow) | 1.0.105 | MIT OR Apache-2.0 | David Tolnay |
| [atomic-waker](https://github.com/smol-rs/atomic-waker) | 1.1.2 | Apache-2.0 OR MIT | Copyright (c) 2016 Alex Crichton |
| ★ [base64](https://github.com/marshallpierce/rust-base64) | 0.22.1 | MIT OR Apache-2.0 | Copyright (c) 2015 Alice Maz |
| [base64](https://github.com/marshallpierce/rust-base64) | 0.23.1 | MIT OR Apache-2.0 | Copyright (c) 2025 Alice Maz, Marshall Pierce |
| [bit-set](https://github.com/contain-rs/bit-vec) | 0.11.1 | Apache-2.0 OR MIT | Copyright (c) 2023 The Rust Project Developers |
| [bit-vec](https://github.com/contain-rs/bit-vec) | 0.10.2 | Apache-2.0 OR MIT | Copyright (c) 2023 The Rust Project Developers |
| [bitflags](https://github.com/bitflags/bitflags) | 2.13.2 | MIT OR Apache-2.0 | Copyright (c) 2014 The Rust Project Developers |
| [block-buffer](https://github.com/RustCrypto/utils) | 0.12.2 | MIT OR Apache-2.0 | Copyright (c) 2018-2025 The RustCrypto Project Developers |
| [brotli](https://github.com/dropbox/rust-brotli) | 9.1.5 | BSD-3-Clause AND MIT | Copyright (c) 2016 Dropbox, Inc. |
| [brotli-decompressor](https://github.com/dropbox/rust-brotli-decompressor) | 6.4.2 | BSD-3-Clause/MIT | Copyright (c) 2016 Dropbox, Inc. |
| [bs58](https://github.com/Nullus157/bs58-rs) | 0.5.1 | MIT/Apache-2.0 | Copyright (c) 2016 The roaring-rs developers. |
| [byteorder](https://github.com/BurntSushi/byteorder) | 1.5.1 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| ★ [bytes](https://github.com/tokio-rs/bytes) | 1.12.2 | MIT | Copyright (c) 2018 Carl Lerche |
| [camino](https://github.com/camino-rs/camino) | 1.2.6 | MIT OR Apache-2.0 | Without Boats, Ashley Williams, Steve Klabnik, Rain |
| [cargo_metadata](https://github.com/oli-obk/cargo_metadata) | 0.23.1 | MIT | Oliver Schneider |
| [cargo-platform](https://github.com/rust-lang/cargo) | 0.3.3 | MIT OR Apache-2.0 |  |
| [cfb](https://github.com/mdsteele/rust-cfb) | 0.14.0 | MIT | Copyright (c) 2017 Matthew D. Steele |
| [cfg-if](https://github.com/rust-lang/cfg-if) | 1.0.5 | MIT OR Apache-2.0 | Copyright (c) 2014 Alex Crichton |
| [chrono](https://github.com/chronotope/chrono) | 0.4.45 | MIT OR Apache-2.0 | Copyright (c) 2014, Kang Seonghoon. |
| [const-oid](https://github.com/RustCrypto/formats) | 0.10.3 | Apache-2.0 OR MIT | Copyright (c) 2020-2026 The RustCrypto Project Developers |
| [cookie](https://github.com/SergioBenitez/cookie-rs) | 0.18.3 | MIT OR Apache-2.0 | Copyright 2017 Sergio Benitez |
| [core_detect](https://github.com/thomcc/core_detect) | 1.0.0 | MIT/Apache-2.0 | Copyright (c) 2017-2020 The Rust Project Developers |
| [cpufeatures](https://github.com/RustCrypto/utils) | 0.3.1 | MIT OR Apache-2.0 | Copyright (c) 2020-2026 The RustCrypto Project Developers |
| [crc32fast](https://github.com/srijs/rust-crc32fast) | 1.5.6 | MIT OR Apache-2.0 | Copyright (c) 2018 Sam Rijs, Alex Crichton and contributors |
| [crossbeam-channel](https://github.com/crossbeam-rs/crossbeam) | 0.5.17 | MIT OR Apache-2.0 | Copyright (c) 2019 The Crossbeam Project Developers |
| [crossbeam-utils](https://github.com/crossbeam-rs/crossbeam) | 0.8.23 | MIT OR Apache-2.0 | Copyright (c) 2019 The Crossbeam Project Developers |
| [crypto-common](https://github.com/RustCrypto/traits) | 0.2.2 | MIT OR Apache-2.0 | Copyright (c) 2021-2026 RustCrypto Developers |
| [cssparser](https://github.com/servo/rust-cssparser) | 0.38.0 | MPL-2.0 | Simon Sapin |
| ⚙ [cssparser-macros](https://github.com/servo/rust-cssparser) | 0.7.1 | MPL-2.0 | Simon Sapin |
| [ctor](https://github.com/mmastrac/linktime) | 1.0.14 | Apache-2.0 OR MIT | Matt Mastracci |
| [darling](https://github.com/TedDriggs/darling) | 0.24.1 | MIT | Copyright (c) 2017 Ted Driggs |
| [darling_core](https://github.com/TedDriggs/darling) | 0.24.1 | MIT | Copyright (c) 2017 Ted Driggs |
| ⚙ [darling_macro](https://github.com/TedDriggs/darling) | 0.24.1 | MIT | Copyright (c) 2017 Ted Driggs |
| [deranged](https://github.com/jhpratt/deranged) | 0.5.9 | MIT OR Apache-2.0 | Copyright 2024 Jacob Pratt et al. |
| [derive_more](https://github.com/JelteF/derive_more) | 2.1.1 | MIT | Copyright (c) 2016 Jelte Fennema |
| ⚙ [derive_more-impl](https://github.com/JelteF/derive_more) | 2.1.1 | MIT | Copyright (c) 2016 Jelte Fennema |
| [digest](https://github.com/RustCrypto/traits) | 0.11.3 | MIT OR Apache-2.0 | Copyright (c) 2017-2025 RustCrypto Developers |
| [dirs](https://codeberg.org/dirs/dirs-rs) | 7.0.0 | MIT OR Apache-2.0 | Copyright (c) 2018-2019 dirs-rs contributors |
| [dirs-sys](https://github.com/dirs-dev/dirs-sys-rs) | 0.5.0 | MIT OR Apache-2.0 | Copyright (c) 2018-2019 dirs-rs contributors |
| ⚙ [displaydoc](https://github.com/yaahc/displaydoc) | 0.2.7 | MIT OR Apache-2.0 | Jane Lusby |
| [dom_query](https://github.com/niklak/dom_query) | 0.30.0 | MIT | Copyright (c) 2023 Mykola Humanov |
| [dpi](https://github.com/rust-windowing/winit) | 0.1.2 | Apache-2.0 AND MIT | Copyright (c) 2018 Jorge Aparicio |
| [dtoa](https://github.com/dtolnay/dtoa) | 1.0.11 | MIT OR Apache-2.0 | David Tolnay |
| [dtoa-short](https://github.com/upsuper/dtoa-short) | 0.3.5 | MPL-2.0 | Xidorn Quan |
| ★ [dunce](https://gitlab.com/kornelski/dunce) | 1.0.5 | CC0-1.0 OR MIT-0 OR Apache-2.0 | Kornel |
| [dyn-clone](https://github.com/dtolnay/dyn-clone) | 1.0.20 | MIT OR Apache-2.0 | David Tolnay |
| [encoding_rs](https://github.com/hsivonen/encoding_rs) | 0.8.44 | (Apache-2.0 OR MIT) AND BSD-3-Clause | Copyright © WHATWG (Apple, Google, Mozilla, Microsoft). |
| [equivalent](https://github.com/indexmap-rs/equivalent) | 1.0.3 | Apache-2.0 OR MIT | Copyright (c) 2016--2023 |
| [erased-serde](https://github.com/dtolnay/erased-serde) | 0.4.11 | MIT OR Apache-2.0 | David Tolnay |
| [fastrand](https://github.com/smol-rs/fastrand) | 2.5.0 | Apache-2.0 OR MIT | Stjepan Glavina |
| [fdeflate](https://github.com/image-rs/fdeflate) | 0.3.7 | MIT OR Apache-2.0 | The image-rs Developers |
| [flate2](https://github.com/rust-lang/flate2-rs) | 1.1.11 | MIT OR Apache-2.0 | Copyright (c) 2014-2026 Alex Crichton |
| [fnv](https://github.com/servo/rust-fnv) | 1.0.7 | Apache-2.0 / MIT | Copyright (c) 2017 Contributors |
| [foldhash](https://github.com/orlp/foldhash) | 0.2.0 | Zlib | Copyright (c) 2024 Orson Peters |
| [form_urlencoded](https://github.com/servo/rust-url) | 1.2.3 | MIT OR Apache-2.0 | Copyright (c) 2013-2016 The rust-url developers |
| [futures-channel](https://github.com/rust-lang/futures-rs) | 0.3.34 | MIT OR Apache-2.0 | Copyright (c) 2016 Alex Crichton |
| [futures-core](https://github.com/rust-lang/futures-rs) | 0.3.34 | MIT OR Apache-2.0 | Copyright (c) 2016 Alex Crichton |
| [futures-io](https://github.com/rust-lang/futures-rs) | 0.3.34 | MIT OR Apache-2.0 | Copyright (c) 2016 Alex Crichton |
| ⚙ [futures-macro](https://github.com/rust-lang/futures-rs) | 0.3.34 | MIT OR Apache-2.0 | Copyright (c) 2016 Alex Crichton |
| [futures-sink](https://github.com/rust-lang/futures-rs) | 0.3.34 | MIT OR Apache-2.0 | Copyright (c) 2016 Alex Crichton |
| [futures-task](https://github.com/rust-lang/futures-rs) | 0.3.34 | MIT OR Apache-2.0 | Copyright (c) 2016 Alex Crichton |
| [futures-util](https://github.com/rust-lang/futures-rs) | 0.3.34 | MIT OR Apache-2.0 | Copyright (c) 2016 Alex Crichton |
| [getrandom](https://github.com/rust-random/getrandom) | 0.2.17 | MIT OR Apache-2.0 | Copyright (c) 2018-2024 The rust-random Project Developers |
| ★ [getrandom](https://github.com/rust-random/getrandom) | 0.3.4 | MIT OR Apache-2.0 | Copyright (c) 2018-2025 The rust-random Project Developers |
| [getrandom](https://github.com/rust-random/getrandom) | 0.4.4 | MIT OR Apache-2.0 | Copyright (c) 2018-2026 The rust-random Project Developers |
| [glob](https://github.com/rust-lang/glob) | 0.3.4 | MIT OR Apache-2.0 | Copyright (c) 2014 The Rust Project Developers |
| [h2](https://github.com/hyperium/h2) | 0.4.21 | MIT | Copyright (c) 2017 h2 authors |
| [hashbrown](https://github.com/rust-lang/hashbrown) | 0.12.3 | MIT OR Apache-2.0 | Copyright (c) 2016 Amanieu d'Antras |
| [hashbrown](https://github.com/rust-lang/hashbrown) | 0.17.2 | MIT OR Apache-2.0 | Copyright (c) 2016 Amanieu d'Antras |
| [heck](https://github.com/withoutboats/heck) | 0.5.0 | MIT OR Apache-2.0 | Copyright (c) 2015 The Rust Project Developers |
| [hex](https://github.com/KokaKiwi/rust-hex) | 0.4.3 | MIT OR Apache-2.0 | Copyright (c) 2013-2014 The Rust Project Developers. |
| [html5ever](https://github.com/servo/html5ever) | 0.40.1 | MIT OR Apache-2.0 | Copyright (c) 2014 The html5ever Project Developers |
| [http](https://github.com/hyperium/http) | 1.6.0 | MIT OR Apache-2.0 | Copyright 2017 http-rs authors |
| [http-body](https://github.com/hyperium/http-body) | 1.1.0 | MIT | Copyright (c) 2019-2026 Sean McArthur & Hyper Contributors |
| ★ [http-body-util](https://github.com/hyperium/http-body) | 0.1.5 | MIT | Copyright (c) 2019-2026 Sean McArthur & Hyper Contributors |
| [httparse](https://github.com/seanmonstar/httparse) | 1.10.1 | MIT OR Apache-2.0 | Copyright (c) 2015-2025 Sean McArthur |
| [httpdate](https://github.com/pyfisch/httpdate) | 1.0.3 | MIT OR Apache-2.0 | Copyright (c) 2016 Pyfisch |
| [hybrid-array](https://github.com/RustCrypto/hybrid-array) | 0.4.15 | MIT OR Apache-2.0 | Copyright (c) 2022-2026 The RustCrypto Project Developers |
| ★ [hyper](https://github.com/hyperium/hyper) | 1.13.1 | MIT | Copyright (c) 2014-2026 Sean McArthur |
| [hyper-rustls](https://github.com/rustls/hyper-rustls) | 0.27.10 | Apache-2.0 OR ISC OR MIT | Copyright (c) 2016, Joseph Birr-Pixton |
| [hyper-tls](https://github.com/hyperium/hyper-tls) | 0.6.0 | MIT/Apache-2.0 | Copyright (c) 2017 Sean McArthur |
| ★ [hyper-util](https://github.com/hyperium/hyper-util) | 0.1.21 | MIT | Copyright (c) 2023-2025 Sean McArthur |
| [ico](https://github.com/mdsteele/rust-ico) | 0.6.0 | MIT | Copyright (c) 2018 Matthew D. Steele |
| [icu_collections](https://github.com/unicode-org/icu4x) | 2.4.0 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [icu_locale_core](https://github.com/unicode-org/icu4x) | 2.4.0 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [icu_normalizer](https://github.com/unicode-org/icu4x) | 2.4.0 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [icu_normalizer_data](https://github.com/unicode-org/icu4x) | 2.4.0 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [icu_properties](https://github.com/unicode-org/icu4x) | 2.4.0 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [icu_properties_data](https://github.com/unicode-org/icu4x) | 2.4.0 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [icu_provider](https://github.com/unicode-org/icu4x) | 2.4.0 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [ident_case](https://github.com/TedDriggs/ident_case) | 1.0.1 | MIT/Apache-2.0 | Ted Driggs |
| [idna](https://github.com/servo/rust-url/) | 1.1.0 | MIT OR Apache-2.0 | Copyright (c) 2013-2025 The rust-url developers |
| [idna_adapter](https://github.com/hsivonen/idna_adapter) | 1.2.2 | Apache-2.0 OR MIT | Copyright (c) The rust-url developers |
| [indexmap](https://github.com/bluss/indexmap) | 1.9.3 | Apache-2.0 OR MIT | Copyright (c) 2016--2017 |
| [indexmap](https://github.com/indexmap-rs/indexmap) | 2.14.2 | Apache-2.0 OR MIT | Copyright (c) 2016--2017 |
| [infer](https://github.com/bojand/infer) | 0.22.0 | MIT | Copyright (c) 2019 Bojan |
| [ipnet](https://github.com/krisprice/ipnet) | 2.12.3 | MIT OR Apache-2.0 | Copyright 2017 Juniper Networks, Inc. |
| [itoa](https://github.com/dtolnay/itoa) | 1.0.19 | MIT OR Apache-2.0 | David Tolnay |
| [jiff](https://github.com/BurntSushi/jiff) | 0.2.46 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [jiff](https://github.com/BurntSushi/jiff) | 1.1.0 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [jiff-core](https://github.com/BurntSushi/jiff) | 0.1.8 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [jiff-core](https://github.com/BurntSushi/jiff) | 1.1.0 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [jiff-tzdb](https://github.com/BurntSushi/jiff) | 0.1.10 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [jiff-tzdb](https://github.com/BurntSushi/jiff) | 1.0.0 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [jiff-tzdb-platform](https://github.com/BurntSushi/jiff) | 0.1.3 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [jiff-tzdb-platform](https://github.com/BurntSushi/jiff) | 1.0.0 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [json-patch](https://github.com/idubrov/json-patch) | 5.0.0 | MIT/Apache-2.0 | Copyright (c) 2017 Ivan Dubrov |
| [jsonptr](https://github.com/chanced/jsonptr) | 0.8.2 | MIT OR Apache-2.0 | Copyright 2024 Chance Dinkins |
| [keyboard-types](https://github.com/rust-windowing/keyboard-types) | 0.8.3 | MIT OR Apache-2.0 | Copyright (c) 2017 Pyfisch |
| [libc](https://github.com/rust-lang/libc) | 0.2.191 | MIT OR Apache-2.0 | Copyright (c) The Rust Project Developers |
| [litemap](https://github.com/unicode-org/icu4x) | 0.8.3 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [lock_api](https://github.com/Amanieu/parking_lot) | 0.4.14 | MIT OR Apache-2.0 | Copyright (c) 2016 The Rust Project Developers |
| [log](https://github.com/rust-lang/log) | 0.4.35 | MIT OR Apache-2.0 | Copyright (c) 2014 The Rust Project Developers |
| [markup5ever](https://github.com/servo/html5ever) | 0.40.0 | MIT OR Apache-2.0 | Copyright (c) 2014 The html5ever Project Developers |
| [memchr](https://github.com/BurntSushi/memchr) | 2.8.4 | Unlicense OR MIT | Copyright (c) 2015 Andrew Gallant |
| [mime](https://github.com/hyperium/mime) | 0.3.18 | MIT OR Apache-2.0 | Copyright (c) 2014 Sean McArthur |
| [miniz_oxide](https://github.com/Frommi/miniz_oxide/tree/master/miniz_oxide) | 0.8.9 | MIT OR Zlib OR Apache-2.0 | Copyright 2013-2014 RAD Game Tools and Valve Software |
| [miniz_oxide](https://github.com/Frommi/miniz_oxide/tree/master/miniz_oxide) | 0.9.1 | MIT OR Zlib OR Apache-2.0 | Copyright 2013-2014 RAD Game Tools and Valve Software |
| [mio](https://github.com/tokio-rs/mio) | 1.2.5 | MIT | Copyright (c) 2014 Carl Lerche and other MIO contributors |
| [muda](https://github.com/tauri-apps/muda) | 0.22.2 | Apache-2.0 OR MIT | Copyright (c) 2022-2022 Tauri Programme within The Commons Conservancy |
| ⚙ [multiversion_no_op](https://github.com/hsivonen/multiversion_no_op) | 1.0.0 | Apache-2.0 OR MIT | Henri Sivonen |
| [native-tls](https://github.com/rust-native-tls/rust-native-tls) | 0.2.18 | MIT OR Apache-2.0 | Copyright (c) 2016 The rust-native-tls Developers |
| [new_debug_unreachable](https://github.com/mbrubeck/rust-debug-unreachable) | 1.0.6 | MIT | Copyright (c) 2015 Jonathan Reem |
| [num-conv](https://github.com/jhpratt/num-conv) | 0.2.2 | MIT OR Apache-2.0 | Copyright (c) Jacob Pratt |
| [num-traits](https://github.com/rust-num/num-traits) | 0.2.19 | MIT OR Apache-2.0 | Copyright (c) 2014 The Rust Project Developers |
| [once_cell](https://github.com/matklad/once_cell) | 1.21.4 | MIT OR Apache-2.0 | Aleksey Kladov |
| [option-ext](https://github.com/soc/option-ext.git) | 0.2.0 | MPL-2.0 | Simon Ochsenreither |
| [parking_lot](https://github.com/Amanieu/parking_lot) | 0.12.5 | MIT OR Apache-2.0 | Copyright (c) 2016 The Rust Project Developers |
| [parking_lot_core](https://github.com/Amanieu/parking_lot) | 0.9.12 | MIT OR Apache-2.0 | Copyright (c) 2016 The Rust Project Developers |
| ★ [percent-encoding](https://github.com/servo/rust-url/) | 2.3.2 | MIT OR Apache-2.0 | Copyright (c) 2013-2025 The rust-url developers |
| [phf](https://github.com/rust-phf/rust-phf) | 0.14.0 | MIT | Copyright (c) 2014-2022 Steven Fackler, Yuki Okushi |
| [phf_generator](https://github.com/rust-phf/rust-phf) | 0.14.0 | MIT | Copyright (c) 2014-2022 Steven Fackler, Yuki Okushi |
| ⚙ [phf_macros](https://github.com/rust-phf/rust-phf) | 0.14.0 | MIT | Copyright (c) 2014-2022 Steven Fackler, Yuki Okushi |
| [phf_shared](https://github.com/rust-phf/rust-phf) | 0.14.0 | MIT | Copyright (c) 2014-2022 Steven Fackler, Yuki Okushi |
| [pin-project-lite](https://github.com/taiki-e/pin-project-lite) | 0.2.19 | Apache-2.0 OR MIT |  |
| [plist](https://github.com/ebarnard/rust-plist/) | 1.10.5 | MIT | Copyright (c) 2015 Edward Barnard |
| [png](https://github.com/image-rs/image-png) | 0.18.1 | MIT OR Apache-2.0 | Copyright (c) 2015 nwin |
| [potential_utf](https://github.com/unicode-org/icu4x) | 0.1.6 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [powerfmt](https://github.com/jhpratt/powerfmt) | 0.2.1 | MIT OR Apache-2.0 | Copyright 2023 Jacob Pratt et al. |
| [precomputed-hash](https://github.com/emilio/precomputed-hash) | 0.1.1 | MIT | Copyright (c) 2017 Emilio Cobos Álvarez |
| [proc-macro2](https://github.com/dtolnay/proc-macro2) | 1.0.107 | MIT OR Apache-2.0 | David Tolnay, Alex Crichton |
| [quick-xml](https://github.com/tafia/quick-xml) | 0.42.0 | MIT | Copyright (c) 2016 Johann Tuffe |
| [quote](https://github.com/dtolnay/quote) | 1.0.47 | MIT OR Apache-2.0 | David Tolnay |
| [raw-window-handle](https://github.com/rust-windowing/raw-window-handle) | 0.6.2 | MIT OR Apache-2.0 OR Zlib | Copyright (c) 2019 Osspial |
| [ref-cast](https://github.com/dtolnay/ref-cast) | 1.0.27 | MIT OR Apache-2.0 | David Tolnay |
| ⚙ [ref-cast-impl](https://github.com/dtolnay/ref-cast) | 1.0.27 | MIT OR Apache-2.0 | David Tolnay |
| [regex](https://github.com/rust-lang/regex) | 1.13.2 | MIT OR Apache-2.0 | Copyright (c) 2014 The Rust Project Developers |
| [regex-automata](https://github.com/rust-lang/regex) | 0.4.19 | MIT OR Apache-2.0 | Copyright (c) 2014 The Rust Project Developers |
| [regex-syntax](https://github.com/rust-lang/regex) | 0.8.12 | MIT OR Apache-2.0 | Copyright (c) 2014 The Rust Project Developers |
| ★ [reqwest](https://github.com/seanmonstar/reqwest) | 0.13.5 | MIT OR Apache-2.0 | Copyright 2016 Sean McArthur |
| ★ [rfd](https://github.com/PolyMeilex/rfd) | 0.18.0 | MIT | Copyright (c) 2022 Bartłomiej Maryńczak |
| [ring](https://github.com/briansmith/ring) | 0.17.14 | Apache-2.0 AND ISC | Copyright (c) 2009 The Go Authors. All rights reserved. |
| [rustc-hash](https://github.com/rust-lang/rustc-hash) | 2.1.4 | Apache-2.0 OR MIT | The Rust Project Developers |
| [rustls](https://github.com/rustls/rustls) | 0.23.48 | Apache-2.0 OR ISC OR MIT | Copyright (c) 2016, Joseph Birr-Pixton |
| [rustls-pki-types](https://github.com/rustls/pki-types) | 1.16.0 | MIT OR Apache-2.0 | Copyright 2023 Dirkjan Ochtman |
| [rustls-webpki](https://github.com/rustls/webpki) | 0.103.17 | ISC | Copyright 2015 Brian Smith. |
| [same-file](https://github.com/BurntSushi/same-file) | 1.0.6 | Unlicense/MIT | Copyright (c) 2017 Andrew Gallant |
| [schannel](https://github.com/steffengy/schannel-rs) | 0.1.30 | MIT | Copyright (c) 2015 steffengy |
| [schemars](https://github.com/GREsau/schemars) | 0.8.22 | MIT | Copyright (c) 2019 Graham Esau |
| [schemars](https://github.com/GREsau/schemars) | 0.9.0 | MIT | Copyright (c) 2019 Graham Esau |
| [schemars](https://github.com/GREsau/schemars) | 1.2.3 | MIT | Copyright (c) 2019 Graham Esau |
| ⚙ [schemars_derive](https://github.com/GREsau/schemars) | 0.8.22 | MIT | Copyright (c) 2019 Graham Esau |
| [scopeguard](https://github.com/bluss/scopeguard) | 1.2.0 | MIT OR Apache-2.0 | Copyright (c) 2016-2019 Ulrik Sverdrup "bluss" and scopeguard developers |
| [selectors](https://github.com/servo/stylo) | 0.41.0 | MPL-2.0 | The Servo Project Developers |
| [semver](https://github.com/dtolnay/semver) | 1.0.28 | MIT OR Apache-2.0 | David Tolnay |
| ★ [serde](https://github.com/serde-rs/serde) | 1.0.229 | MIT OR Apache-2.0 | Erick Tryzelaar, David Tolnay |
| [serde_core](https://github.com/serde-rs/serde) | 1.0.229 | MIT OR Apache-2.0 | Erick Tryzelaar, David Tolnay |
| ⚙ [serde_derive](https://github.com/serde-rs/serde) | 1.0.229 | MIT OR Apache-2.0 | Erick Tryzelaar, David Tolnay |
| [serde_derive_internals](https://github.com/serde-rs/serde) | 0.29.1 | MIT OR Apache-2.0 | Erick Tryzelaar, David Tolnay |
| ★ [serde_json](https://github.com/serde-rs/json) | 1.0.157 | MIT OR Apache-2.0 |  |
| ⚙ [serde_repr](https://github.com/dtolnay/serde-repr) | 0.1.21 | MIT OR Apache-2.0 | David Tolnay |
| [serde_spanned](https://github.com/toml-rs/toml) | 1.1.3 | MIT OR Apache-2.0 | Copyright (c) Individual contributors |
| [serde_with](https://github.com/jonasbb/serde_with/) | 3.25.0 | MIT OR Apache-2.0 | Copyright (c) 2015 |
| ⚙ [serde_with_macros](https://github.com/jonasbb/serde_with/) | 3.25.0 | MIT OR Apache-2.0 | Copyright (c) 2015 |
| [serde-untagged](https://github.com/dtolnay/serde-untagged) | 0.1.9 | MIT OR Apache-2.0 | David Tolnay |
| [serialize-to-javascript](https://github.com/chippers/serialize-to-javascript) | 0.1.2 | MIT OR Apache-2.0 | Copyright (c) 2021 Chip Reed |
| ⚙ [serialize-to-javascript-impl](https://github.com/chippers/serialize-to-javascript) | 0.1.2 | MIT OR Apache-2.0 | Copyright (c) 2021 Chip Reed |
| [servo_arc](https://github.com/servo/stylo) | 0.5.0 | MIT OR Apache-2.0 | The Servo Project Developers |
| [sha2](https://github.com/RustCrypto/hashes) | 0.11.3 | MIT OR Apache-2.0 | Copyright (c) 2016-2026 The RustCrypto Project Developers |
| [simd-adler32](https://github.com/mcountryman/simd-adler32) | 0.3.10 | MIT | Copyright (c) [2021] [Marvin Countryman] |
| [simdutf8](https://github.com/rusticstuff/simdutf8) | 0.1.5 | MIT OR Apache-2.0 | Hans Kratz |
| [siphasher](https://github.com/jedisct1/rust-siphash) | 1.0.4 | MIT OR Apache-2.0 | Copyright 2012-2016 The Rust Project Developers. |
| [slab](https://github.com/tokio-rs/slab) | 0.4.12 | MIT | Copyright (c) 2019 Carl Lerche |
| [smallvec](https://github.com/smallvec/smallvec) | 1.16.6 | MIT OR Apache-2.0 | Copyright (c) 2018 The Servo Project Developers |
| [socket2](https://github.com/rust-lang/socket2) | 0.6.5 | MIT OR Apache-2.0 | Copyright (c) 2014 Alex Crichton |
| [softbuffer](https://github.com/rust-windowing/softbuffer) | 0.4.8 | MIT OR Apache-2.0 | Copyright 2022 Kirill Chibisov |
| [stable_deref_trait](https://github.com/storyyeller/stable_deref_trait) | 1.2.1 | MIT OR Apache-2.0 | Copyright (c) 2017 Robert Grosse |
| [string_cache](https://github.com/servo/string-cache) | 0.11.0 | MIT OR Apache-2.0 | Copyright (c) 2012-2013 Mozilla Foundation |
| [strsim](https://github.com/rapidfuzz/strsim-rs) | 0.11.1 | MIT | Copyright (c) 2015 Danny Guo |
| ★ [subtle](https://github.com/dalek-cryptography/subtle) | 2.6.1 | BSD-3-Clause | Copyright (c) 2016-2017 Isis Agora Lovecruft, Henry de Valence. All rights reserved. |
| [syn](https://github.com/dtolnay/syn) | 2.0.119 | MIT OR Apache-2.0 | David Tolnay |
| [syn](https://github.com/dtolnay/syn) | 3.0.10 | MIT OR Apache-2.0 | David Tolnay |
| [sync_wrapper](https://github.com/Actyx/sync_wrapper) | 1.0.3 | Apache-2.0 | Actyx AG |
| [synstructure](https://github.com/mystor/synstructure) | 0.14.0 | MIT | Copyright 2016 Nika Layzell |
| [tao](https://github.com/tauri-apps/tao) | 0.38.0 | Apache-2.0 | Tauri Programme within The Commons Conservancy, The winit contributors |
| ★ [tauri](https://github.com/tauri-apps/tauri) | 2.13.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| [tauri-codegen](https://github.com/tauri-apps/tauri) | 2.8.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| ⚙ [tauri-macros](https://github.com/tauri-apps/tauri) | 2.8.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| ★ [tauri-plugin-dialog](https://github.com/tauri-apps/plugins-workspace) | 2.9.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| [tauri-plugin-fs](https://github.com/tauri-apps/plugins-workspace) | 2.8.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| ★ [tauri-plugin-single-instance](https://github.com/tauri-apps/plugins-workspace) | 2.5.5 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present The Tauri Programme in the Commons Conservancy |
| [tauri-runtime](https://github.com/tauri-apps/tauri) | 2.13.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| [tauri-runtime-wry](https://github.com/tauri-apps/tauri) | 2.13.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| [tauri-utils](https://github.com/tauri-apps/tauri) | 2.11.0 | Apache-2.0 OR MIT | Copyright (c) 2017 - Present Tauri Apps Contributors |
| [tendril](https://github.com/servo/html5ever) | 0.5.1 | MIT OR Apache-2.0 | Copyright (c) 2015 Keegan McAllister |
| ★ [thiserror](https://github.com/dtolnay/thiserror) | 2.0.21 | MIT OR Apache-2.0 | David Tolnay |
| ⚙ [thiserror-impl](https://github.com/dtolnay/thiserror) | 2.0.21 | MIT OR Apache-2.0 | David Tolnay |
| [time](https://github.com/time-rs/time) | 0.3.55 | MIT OR Apache-2.0 | Copyright (c) Jacob Pratt et al. |
| [time-core](https://github.com/time-rs/time) | 0.1.9 | MIT OR Apache-2.0 | Copyright (c) Jacob Pratt et al. |
| ⚙ [time-macros](https://github.com/time-rs/time) | 0.2.32 | MIT OR Apache-2.0 | Copyright (c) Jacob Pratt et al. |
| [tinystr](https://github.com/unicode-org/icu4x) | 0.8.5 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [tinyvec](https://github.com/Lokathor/tinyvec) | 1.13.3 | Zlib OR Apache-2.0 OR MIT | Copyright (c) 2019 Daniel "Lokathor" Gee. |
| ★ [tokio](https://github.com/tokio-rs/tokio) | 1.54.1 | MIT | Copyright (c) Tokio Contributors |
| ⚙ [tokio-macros](https://github.com/tokio-rs/tokio) | 2.7.2 | MIT | Copyright (c) 2019 Yoshua Wuyts |
| [tokio-native-tls](https://github.com/tokio-rs/tls) | 0.3.1 | MIT | Copyright (c) 2019 Tokio Contributors |
| [tokio-rustls](https://github.com/rustls/tokio-rustls) | 0.26.6 | MIT OR Apache-2.0 | Copyright 2017 quininer kel |
| [tokio-util](https://github.com/tokio-rs/tokio) | 0.7.20 | MIT | Copyright (c) Tokio Contributors |
| [toml](https://github.com/toml-rs/toml) | 1.2.3+spec-1.1.0 | MIT OR Apache-2.0 | Copyright (c) Individual contributors |
| [toml_datetime](https://github.com/toml-rs/toml) | 1.1.3+spec-1.1.0 | MIT OR Apache-2.0 | Copyright (c) Individual contributors |
| [toml_parser](https://github.com/toml-rs/toml) | 1.1.7+spec-1.1.0 | MIT OR Apache-2.0 | Copyright (c) Individual contributors |
| [toml_writer](https://github.com/toml-rs/toml) | 1.2.0+spec-1.1.0 | MIT OR Apache-2.0 | Copyright (c) Individual contributors |
| [tower](https://github.com/tower-rs/tower) | 0.5.3 | MIT | Copyright (c) 2019 Tower Contributors |
| [tower-http](https://github.com/tower-rs/tower-http) | 0.6.11 | MIT | Copyright (c) 2019-2021 Tower Contributors |
| [tower-layer](https://github.com/tower-rs/tower) | 0.3.3 | MIT | Copyright (c) 2019 Tower Contributors |
| [tower-service](https://github.com/tower-rs/tower) | 0.3.3 | MIT | Copyright (c) 2019 Tower Contributors |
| [tracing](https://github.com/tokio-rs/tracing) | 0.1.44 | MIT | Copyright (c) 2019 Tokio Contributors |
| ⚙ [tracing-attributes](https://github.com/tokio-rs/tracing) | 0.1.31 | MIT | Copyright (c) 2019 Tokio Contributors |
| [tracing-core](https://github.com/tokio-rs/tracing) | 0.1.36 | MIT | Copyright (c) 2019 Tokio Contributors |
| [tray-icon](https://github.com/tauri-apps/tray-icon) | 0.27.0 | MIT OR Apache-2.0 | Copyright (c) 2022-2022 Tauri Programme within The Commons Conservancy |
| [try-lock](https://github.com/seanmonstar/try-lock) | 0.2.5 | MIT | Copyright (c) 2018-2023 Sean McArthur |
| [typeid](https://github.com/dtolnay/typeid) | 1.0.3 | MIT OR Apache-2.0 | David Tolnay |
| [typenum](https://github.com/paholg/typenum) | 1.20.1 | MIT OR Apache-2.0 | Copyright 2014 Paho Lurie-Gregg |
| [unicode-ident](https://github.com/dtolnay/unicode-ident) | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 | Copyright © 1991-2023 Unicode, Inc. |
| [unicode-segmentation](https://github.com/unicode-rs/unicode-segmentation) | 1.13.3 | MIT OR Apache-2.0 | Copyright (c) 2015 The Rust Project Developers |
| [untrusted](https://github.com/briansmith/untrusted) | 0.9.0 | ISC | Copyright 2015-2016 Brian Smith. |
| ★ [url](https://github.com/servo/rust-url) | 2.5.9 | MIT OR Apache-2.0 | Copyright (c) 2013-2025 The rust-url developers |
| [urlpattern](https://github.com/denoland/rust-urlpattern) | 0.6.0 | MIT | Copyright (c) 2021 the Deno authors |
| [utf_types](https://github.com/hsivonen/utf_types) | 1.0.0 | Apache-2.0 OR MIT | Henri Sivonen |
| [utf8_iter](https://github.com/hsivonen/utf8_iter) | 1.1.0 | Apache-2.0 OR MIT | Henri Sivonen |
| [uuid](https://github.com/uuid-rs/uuid) | 1.29.3 | Apache-2.0 OR MIT | Copyright (c) 2014 The Rust Project Developers |
| [walkdir](https://github.com/BurntSushi/walkdir) | 2.5.1 | Unlicense/MIT | Copyright (c) 2015 Andrew Gallant |
| [want](https://github.com/seanmonstar/want) | 0.3.2 | MIT | Copyright (c) 2018-2019 Sean McArthur |
| [web_atoms](https://github.com/servo/html5ever) | 0.3.0 | MIT OR Apache-2.0 | Copyright (c) 2014 The html5ever Project Developers |
| [web-time](https://github.com/daxpedda/web-time) | 1.1.0 | MIT OR Apache-2.0 | Copyright 2023 dAxpeDDa |
| [webview2-com](https://github.com/wravery/webview2-rs) | 0.39.1 | MIT |  |
| ⚙ [webview2-com-macros](https://github.com/wravery/webview2-rs) | 0.8.1 | MIT |  |
| [webview2-com-sys](https://github.com/wravery/webview2-rs) | 0.39.1 | MIT |  |
| [winapi-util](https://github.com/BurntSushi/winapi-util) | 0.1.11 | Unlicense OR MIT | Copyright (c) 2017 Andrew Gallant |
| [window-vibrancy](https://github.com/tauri-apps/tauri-plugin-vibrancy) | 0.8.1 | Apache-2.0 OR MIT | Copyright (c) 2020-2022 Tauri Programme within The Commons Conservancy |
| [windows](https://github.com/microsoft/windows-rs) | 0.62.2 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-collections](https://github.com/microsoft/windows-rs) | 0.3.2 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-core](https://github.com/microsoft/windows-rs) | 0.62.2 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-future](https://github.com/microsoft/windows-rs) | 0.3.2 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| ⚙ [windows-implement](https://github.com/microsoft/windows-rs) | 0.60.2 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| ⚙ [windows-interface](https://github.com/microsoft/windows-rs) | 0.59.3 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-link](https://github.com/microsoft/windows-rs) | 0.101.0 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-link](https://github.com/microsoft/windows-rs) | 0.2.1 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-numerics](https://github.com/microsoft/windows-rs) | 0.3.1 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-registry](https://github.com/microsoft/windows-rs) | 0.6.1 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-result](https://github.com/microsoft/windows-rs) | 0.4.1 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-strings](https://github.com/microsoft/windows-rs) | 0.5.1 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-sys](https://github.com/microsoft/windows-rs) | 0.101.0 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| ★ [windows-sys](https://github.com/microsoft/windows-rs) | 0.61.2 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-threading](https://github.com/microsoft/windows-rs) | 0.2.1 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [windows-version](https://github.com/microsoft/windows-rs) | 0.1.7 | MIT OR Apache-2.0 | Copyright (c) Microsoft Corporation. |
| [winnow](https://github.com/winnow-rs/winnow) | 1.0.5 | MIT |  |
| [writeable](https://github.com/unicode-org/icu4x) | 0.6.4 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [wry](https://github.com/tauri-apps/wry) | 0.58.2 | Apache-2.0 OR MIT | Copyright (c) 2020-2023 Ngo Iok Ui & Tauri Programme within The Commons Conservancy |
| [yoke](https://github.com/unicode-org/icu4x) | 0.8.4 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| ⚙ [yoke-derive](https://github.com/unicode-org/icu4x) | 0.8.4 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [zerofrom](https://github.com/unicode-org/icu4x) | 0.1.8 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| ⚙ [zerofrom-derive](https://github.com/unicode-org/icu4x) | 0.1.8 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [zeroize](https://github.com/RustCrypto/utils) | 1.9.2 | Apache-2.0 OR MIT | Copyright (c) 2018-2026 The RustCrypto Project Developers |
| [zerotrie](https://github.com/unicode-org/icu4x) | 0.2.5 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [zerovec](https://github.com/unicode-org/icu4x) | 0.11.9 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| ⚙ [zerovec-derive](https://github.com/unicode-org/icu4x) | 0.11.7 | Unicode-3.0 | Copyright © 2020-2024 Unicode, Inc. |
| [zlib-rs](https://github.com/trifectatechfoundation/zlib-rs) | 0.6.9 | Zlib |  |
| [zmij](https://github.com/dtolnay/zmij) | 1.0.23 | MIT | David Tolnay |

## 5. 특별 고지

### 5.1 MPL-2.0 구성요소

`cssparser` 0.38.0, `cssparser-macros` 0.7.1, `dtoa-short` 0.3.5, `option-ext` 0.2.0, `selectors` 0.41.0 은 Mozilla Public License 2.0을 따릅니다(Tauri의 HTML 처리·설정 경로 의존성).
JustPDF는 이 크레이트들을 수정하지 않았으며, 해당 소스 코드는 [crates.io](https://crates.io)와 각 저장소에서 받을 수 있습니다(MPL-2.0 §3.2).
라이선스 전문: <https://mozilla.org/MPL/2.0/>

### 5.2 Unicode License v3

`icu_collections`, `icu_locale_core`, `icu_normalizer`, `icu_normalizer_data`, `icu_properties`, `icu_properties_data`, `icu_provider`, `litemap`, `potential_utf`, `tinystr`, `unicode-ident`, `writeable`, `yoke`, `yoke-derive`, `zerofrom`, `zerofrom-derive`, `zerotrie`, `zerovec`, `zerovec-derive` (ICU4X 계열·`unicode-ident`)의 데이터·코드는 Unicode License v3을 따릅니다. 전문은 [§7.6](#76-unicode-license-v3)에 있습니다.

### 5.3 Windows 설치 프로그램

Windows 설치 파일은 Tauri 번들러가 [NSIS](https://nsis.sourceforge.io/)로 만듭니다. 설치 프로그램 실행부는 NSIS(zlib/libpng 라이선스, <https://nsis.sourceforge.io/License>)와
Tauri의 NSIS 플러그인(`nsis_tauri_utils`, Apache-2.0 OR MIT)을 포함합니다.

## 6. 개발 전용 의존성 (배포물에 포함되지 않음)

아래 패키지는 빌드·테스트에만 쓰고 배포물에 코드가 들어가지 않습니다. 단, Tailwind CSS가 생성한 CSS(Preflight 포함)와 Vite가 넣는 소량의 런타임 도우미 코드는 번들에 포함되며 둘 다 MIT License입니다.

| 패키지 | 버전 | 라이선스 | 용도 |
|---|---|---|---|
| @embedpdf/pdfium | 2.15.1 | MIT | 교차 엔진 렌더 테스트 (PDFium WASM) |
| @tailwindcss/vite | 4.3.5 | MIT | CSS 빌드 |
| @tauri-apps/cli | 2.13.0 | Apache-2.0 OR MIT | 데스크톱 빌드 |
| @types/node | 22.20.7 | MIT | 타입 정의 |
| @types/react | 19.3.3 | MIT | 타입 정의 |
| @types/react-dom | 19.3.0 | MIT | 타입 정의 |
| @vitejs/plugin-react | 6.3.1 | MIT | 빌드 |
| fake-indexeddb | 6.2.9 | Apache-2.0 | 단위 테스트 |
| jszip | 3.10.2 | (MIT OR GPL-3.0-or-later) | 단위 테스트 |
| tailwindcss | 4.3.5 | MIT | CSS 빌드 (생성 CSS는 번들에 포함, MIT) |
| typescript | 7.0.2 | Apache-2.0 | 타입 검사 |
| vite | 8.4.1 | MIT | 번들러 (런타임 도우미는 번들에 포함, MIT) |
| vitest | 5.1.2 | MIT | 단위 테스트 |

Rust 쪽 빌드·개발 의존성(`tauri-build` 등)과 테스트용 예제(`src-tauri/examples/mock_agent_cli.rs`)도 배포물에 들어가지 않습니다.

## 7. 라이선스 전문

### 7.1 Apache License 2.0

전문은 저장소 루트의 [LICENSE](LICENSE)에 있습니다 (JustPDF 자체, pdf.js, PP-OCRv5·RapidOCR 모델, Apache-2.0 구성요소 공통).

### 7.2 SIL Open Font License 1.1 (나눔고딕)

```text
Copyright (c) 2010, NHN Corporation (http://www.nhncorp.com),
with Reserved Font Name Nanum, Naver Nanum, NanumGothic, Naver 
NanumGothic, NanumMyeongjo, Naver NanumMyeongjo, NanumBrush, Naver
NanumBrush, NanumPen, Naver NanumPen.

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

### 7.3 MIT License

각 구성요소의 저작권 줄은 §1~§4 표와 원본 LICENSE 파일을 따릅니다.

```text
MIT License

Copyright (c) <각 구성요소의 저작권자>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 7.4 ISC License

```text
ISC License

Copyright (c) <각 구성요소의 저작권자>

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

### 7.5 BSD 2-Clause / 3-Clause License

BSD-2-Clause는 아래에서 3번 조항이 없는 형태입니다.

```text
Copyright (c) <각 구성요소의 저작권자>

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### 7.6 Unicode License v3

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 2020-2024 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

### 7.7 기타

- 0BSD, Zlib, Unlicense, CC0-1.0, MIT-0 구성요소는 바이너리 배포 시 고지 의무가 없거나 위 표의 표기로 충분합니다. 전문: <https://spdx.org/licenses/>
- MPL-2.0 전문: <https://mozilla.org/MPL/2.0/>
