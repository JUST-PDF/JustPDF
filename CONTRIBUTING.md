# 기여 안내

JustPDF에 관심을 가져 주셔서 고맙습니다. 버그 제보·기능 제안·문서 수정·코드 기여 모두 환영합니다.
보안 문제는 공개 이슈 대신 [SECURITY.md](SECURITY.md)의 방법으로 알려 주세요.

## 개발 환경

| 대상 | 필요한 것 |
|---|---|
| 웹 | Node.js 22.13 이상 |
| Windows 데스크톱 앱 | 위 + Rust(버전은 `src-tauri/rust-toolchain.toml`이 고정, rustup이 자동 설치), Visual Studio Build Tools의 "C++를 사용한 데스크톱 개발", WebView2 런타임(Windows 11 기본 포함) |

```bash
git clone https://github.com/JUST-PDF/JustPDF.git
cd JustPDF
npm install           # pdf.js 자산·ONNX Runtime을 public/vendor로 복사
npm run fetch-assets  # 필수: 한글 폰트 + OCR 모델 (SHA-256 검증, 저장소에 들어 있지 않음)
npm run fixtures      # 검증용 PDF → public/fixtures/
npm run dev           # 웹: http://localhost:5173
npm run desktop:dev   # 데스크톱: Vite 개발 서버 + 네이티브 창
```

AI 기능은 실제 API 키 없이 모의 서버로 확인할 수 있습니다: `npm run mock:ai`(http://localhost:8787/v1, 키는 `mock-key-`로 시작).

## 테스트

PR 전에 아래를 실행해 주세요.

```bash
npm run typecheck          # 앱·서버 TypeScript strict 검사 (tsc -p . 는 아무것도 검사하지 않으니 이 명령을 쓰세요)
npx vitest run             # 단위 테스트 (= npm test, scripts/*.test.mjs 포함)
npm run release:check      # 버전 세 곳 일치 · 코드·설정·README에 박힌 버전 없음
cd src-tauri && cargo test # Rust를 바꿨다면. --lib 없이 (모의 CLI example을 함께 빌드)
```

바뀐 내용에 따라 추가로:

- Rust: `cd src-tauri && cargo clippy --all-targets` (경고 0 유지)
- 프로덕션 빌드: `npm run build`
- 데스크톱 동작: `npm run desktop:build` 후 `npm run test:desktop` (실제 빌드한 exe를 띄워 자동 검증)
- OCR: `npm run test:ocr`
- 사람이 확인할 부분: [docs/MANUAL_TESTING.md](docs/MANUAL_TESTING.md)

## PR 규칙

- `main`에서 브랜치를 따서 작업합니다. 이름은 `feat/…`·`fix/…`·`docs/…`·`chore/…`처럼 짓습니다.
- PR 하나에는 한 가지 주제만 담습니다. 큰 변경은 먼저 이슈로 방향을 맞춰 주세요.
- 커밋 메시지는 `feat:`·`fix:`·`docs:`·`chore:`·`test:` 접두사 뒤에 무엇을 왜 바꿨는지 적습니다. 한국어로 써도 됩니다.
- 동작이 바뀌면 README · [docs/DESIGN.md](docs/DESIGN.md) · [docs/MANUAL_TESTING.md](docs/MANUAL_TESTING.md)도 함께 고칩니다. UI 문구는 한국어로 씁니다.
- 버전은 `package.json` · `src-tauri/Cargo.toml` · `src-tauri/tauri.conf.json`에만 둡니다. 코드·설정·README에 버전을 직접 적지 마세요(`npm run release:check`가 잡습니다). 버전 올리기와 릴리스는 메인테이너가 [docs/RELEASING.md](docs/RELEASING.md) 절차로 합니다.
- 새 의존성은 이유와 라이선스를 PR에 적어 주세요. 함께 배포되는 것이면 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)도 고칩니다.

### 올리면 안 되는 것

- API 키·토큰·`.env`, 실제 개인 문서, 내 PC 경로(`C:\Users\…`)가 들어간 로그·스크린샷
- `npm run fetch-assets`로 받는 폰트·OCR 모델, `npm run fixtures`로 만드는 PDF, `dist/`·`release-out/` 같은 빌드 산출물
- 스크린샷이 필요하면 직접 만든 가상의 샘플 문서로 찍어 주세요.

## 라이선스

기여한 내용은 이 저장소와 같은 [Apache License 2.0](LICENSE)으로 배포됩니다(라이선스 제5조).
