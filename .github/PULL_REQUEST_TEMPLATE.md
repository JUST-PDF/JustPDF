## 변경 요약

<!-- 무엇을, 왜 바꿨는지 두세 줄로 적어 주세요. 관련 이슈가 있으면: Closes #번호 -->

## 확인한 환경

- [ ] 웹 (`npm run dev`)
- [ ] Windows 데스크톱 앱 (`npm run desktop:dev` 또는 `desktop:build`)

## 체크리스트

- [ ] `npm run typecheck`
- [ ] `npx vitest run` (`npm test`)
- [ ] `cd src-tauri && cargo test` (Rust를 바꿨다면, `--lib` 없이)
- [ ] `npm run release:check` (코드·설정·README에 버전을 직접 적지 않았는지)
- [ ] 동작이 바뀌었다면 README · `docs/DESIGN.md` · `docs/MANUAL_TESTING.md`를 함께 고쳤습니다
- [ ] 커밋·스크린샷에 개인정보, API 키, 내 PC 경로, 받은 자산(폰트·OCR 모델)이 들어가지 않았습니다

<!-- 화면이 바뀌었다면 가상의 샘플 문서로 찍은 전·후 캡처를 붙여 주세요. -->
