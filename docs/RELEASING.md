# 릴리스 절차 (Windows 데스크톱)

버전 태그(`vX.Y.Z`)를 push하면 GitHub Actions(`.github/workflows/release-desktop.yml`, Windows 러너)가
설치 파일과 `SHA256SUMS.txt`를 만들어 **GitHub Release 초안**을 올립니다. 공개는 사람이 초안을 확인한 뒤 직접 누릅니다.
웹 버전은 따로 할 일이 없습니다 — `main`에 push될 때마다 `deploy-web.yml`이 배포합니다.

## 체크리스트

### 1. 버전 올리기 (예: 0.7.2)

버전은 세 곳에 있고, 잠금 파일 두 개가 따라옵니다. 코드는 버전을 직접 적지 않고 여기서 읽습니다
(웹: `package.json`, Rust: `CARGO_PKG_VERSION`).

```powershell
npm version 0.7.2 --no-git-tag-version
```
`package.json`과 `package-lock.json`이 함께 바뀝니다.

- `src-tauri/Cargo.toml`의 `[package]` → `version = "0.7.2"`
- `src-tauri/tauri.conf.json` → `"version": "0.7.2"`

Cargo.lock의 justpdf 버전 맞추기 (`src-tauri` 폴더에서, 네트워크 없이 됩니다):
```powershell
cargo metadata --format-version 1 --offline > $null
```

README의 이력 줄이나 `docs/DESIGN.md`의 현재 상태를 고칠 일이 있으면 이때 함께 고칩니다.

### 2. `release:check`

```powershell
npm run release:check
```
- 버전 세 곳과 잠금 파일(`package-lock.json` · `Cargo.lock`)이 모두 같은지
- 코드·설정에 버전이 박힌 곳이 없는지 (예: UA `JustPDF/<버전>`, 설치 파일 이름, README 배지)

태그와도 맞춰 보려면 `-- --tag v0.7.2`을 붙입니다.
PowerShell 5.1이 `--`를 지워도 npm이 넘겨 주는 값(`npm_config_tag`)으로 태그 검사가 그대로 됩니다.
`RELEASE_TAG=v0.7.2` 환경 변수로 줘도 됩니다.

### 3. 커밋 → `main`에 병합·push

- 버전 올린 커밋을 `main`에 넣고 push합니다.
- (권장) Actions 탭 → **Release desktop (Windows)** → **Run workflow**(`main`)로 드라이런을 합니다.
  - Release는 만들지 않고, 설치 파일 · `SHA256SUMS.txt` · 본문 미리보기를 Artifact로 올립니다.
  - 작업 요약(Summary)에서 본문을 미리 볼 수 있습니다.
  - Rust·자산 캐시가 `main`에 저장돼, 다음 태그 빌드가 그 캐시를 이어 받아 빨라집니다.

### 4. annotated 태그 만들기 · push

태그 본문이 릴리스 본문 맨 위에 들어갑니다. 첫 줄에 버전(`v0.7.2`)이 있으면 그 줄이 제목이 됩니다.

```powershell
git tag -a v0.7.2 -m "JustPDF v0.7.2 — 한 줄 요약" -m "- 바뀐 점 1`n- 바뀐 점 2"
```
```powershell
git push origin v0.7.2
```

가벼운 태그(`git tag v0.7.2`)여도 됩니다. 그때는 GitHub 자동 변경 내역(PR·커밋 목록)이 들어갑니다.

### 5. Actions 진행

순서대로 진행하고, 하나라도 실패하면 Release를 만들지 않습니다.

1. 버전 검사 (태그 ↔ 세 곳) — 의존성 설치 전에 바로 실패
2. 회귀 테스트: `npm run typecheck` → `npx vitest run` → `npx vite build`(Rust 테스트용 프런트엔드) → `cargo test --locked`
3. `npm run desktop:build`: 빌드 PC 경로를 `/cargo` · `/rustup` · `/justpdf`로 바꿔 넣고 빌드
4. 설치 파일 존재 확인, `justpdf.exe` 경로 위생 검사 (`C:\Users\runneradmin\…` 등이 남으면 실패)
5. `Get-FileHash`로 `SHA256SUMS.txt`, 본문 생성 (다운로드 표·웹 링크·SmartScreen 안내·SHA-256·PowerShell 확인 명령)
6. **초안** Release 생성 (`JustPDF_<버전>_x64-setup.exe` · `SHA256SUMS.txt` 첨부)

### 6. 초안 확인 → Publish

Releases 화면에서 초안을 엽니다.

1. 첨부 파일 두 개와 본문(파일 이름·크기·해시)을 확인합니다.
2. 설치 파일을 내려받아 본문의 PowerShell 명령으로 해시를 확인하고(`True`), 설치해 실행해 봅니다.
3. **Publish release**를 누르면 공개되고, README의 "최신 릴리스" 링크와 버전 배지가 새 버전을 가리킵니다.

## 실패했을 때

| 상황 | 할 일 |
| --- | --- |
| 버전 검사 실패 (태그 ≠ 버전) | 태그를 지우고(`git push --delete origin v0.7.2`, `git tag -d v0.7.2`) 버전을 맞춘 커밋에 다시 태그 |
| 테스트·빌드 실패 | 고쳐서 `main`에 넣은 뒤 태그를 지우고 새 커밋에 다시 태그. 일시적인 실패면 Actions에서 **Re-run** |
| 같은 태그로 다시 실행 | 초안이 이미 있으면 파일·본문을 덮어씁니다. **이미 공개된 릴리스는 건드리지 않고 실패**합니다 |
| 공개한 릴리스에 문제 | 공개 릴리스·태그를 고쳐 쓰지 말고 다음 패치 버전(`v0.7.3`)으로 다시 냅니다 |

## 참고

- 초안 대신 바로 공개하려면 워크플로의 `$draft = @('--draft')`를 `@()`로 바꿉니다. 공개 전 확인 단계가 없어지므로 권장하지 않습니다.
- 버전에 `-`가 있으면(예: `v0.8.0-beta.1`) 사전 공개(pre-release)로 표시합니다.
- 설치 파일에는 코드 서명이 없어 SmartScreen 경고가 뜹니다. 본문에 안내와 SHA-256 확인 방법이 자동으로 들어갑니다.
- Rust 버전은 `src-tauri/rust-toolchain.toml`이 고정합니다. 워크플로가 그 버전을 설치해 씁니다.
