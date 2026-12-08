<div align="center">

# JustPDF

**결제창 없이 쓰는 100% 로컬 오픈소스 PDF 뷰어·편집기**<br>
보기·편집·주석·영구 마스킹·오프라인 한글 OCR·AI 어시스턴트를 웹 브라우저와 Windows 앱에서 그대로 씁니다.

[![Latest release](https://img.shields.io/github/v/release/JUST-PDF/JustPDF?label=release&color=success)](https://github.com/JUST-PDF/JustPDF/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![GitHub Pages](https://img.shields.io/website?url=https%3A%2F%2Fjust-pdf.github.io%2FJustPDF%2F&label=GitHub%20Pages&up_message=live&up_color=success&down_message=down)](https://just-pdf.github.io/JustPDF/)
[![Platform: Web · Windows](https://img.shields.io/badge/platform-Web%20%C2%B7%20Windows-informational)](#바로-사용하기)

**[Windows 설치 파일 받기](https://github.com/JUST-PDF/JustPDF/releases/latest)** &nbsp;·&nbsp; **[웹에서 바로 실행](https://just-pdf.github.io/JustPDF/)**

[English](README.en.md) · [버그 신고·제안](https://github.com/JUST-PDF/JustPDF/issues/new/choose) · [기여 안내](CONTRIBUTING.md) · [보안 정책](SECURITY.md)

<img src="docs/images/viewer-ai.png" alt="JustPDF 메인 화면 — 샘플 PDF를 연 뷰어와, 문서 전체를 구조화 요약한 AI 사이드 패널">

</div>

> 페이지 회전·병합·OCR 하나 쓰려 할 때마다 결제창이 뜨는 게 싫어서 직접 만든 **100% 로컬 오픈소스 PDF 편집기**입니다.

JustPDF는 리본 UI 기반의 로컬 PDF 뷰어·편집기입니다. 회원 가입·구독·워터마크가 없습니다.
웹 브라우저와 Windows 데스크톱 앱이 같은 코드로 동작합니다.
렌더링·편집·저장·OCR이 모두 내 PC에서 이루어지고, 문서가 외부로 나가는 경우는 사용자가 직접 켠 AI 요청과 URL로 PDF 열기뿐입니다.

<table>
  <tr>
    <td valign="top"><img src="docs/images/redaction.png" width="460" alt="영구 마스킹 — 가상 연락처 표의 이름·전화번호·이메일에 가림 영역을 표시한 화면"></td>
    <td valign="top"><img src="docs/images/ai-settings.png" width="250" alt="AI 설정 — 로컬 OpenAI 호환 서버에 연결해 모델 목록을 드롭다운으로 받은 화면"></td>
  </tr>
  <tr>
    <td valign="top"><b>영구 마스킹</b> — 가릴 곳을 표시해 두면 저장할 때 원래 글자·이미지 데이터를 실제로 지웁니다.</td>
    <td valign="top"><b>AI 설정</b> — 연결 테스트에 성공하면 서버의 모델 목록을 드롭다운으로 불러옵니다.</td>
  </tr>
</table>

<sub>스크린샷의 문서는 화면 예시용으로 만든 가상 샘플이고, 이름·전화번호·이메일과 API 키는 모두 가짜 값입니다.</sub>

## 바로 사용하기

명령어나 개발 도구 없이 바로 쓸 수 있습니다. 둘 다 무료이고 회원 가입이 없습니다.

### Windows 앱 설치

1. [최신 릴리스](https://github.com/JUST-PDF/JustPDF/releases/latest)에서 **`JustPDF_<버전>_x64-setup.exe`** 를 내려받습니다.
2. 내려받은 파일을 실행합니다. 관리자 권한 없이 현재 사용자 계정에 설치되고, PDF 파일의 "연결 프로그램"에 JustPDF가 추가됩니다.
3. **"Windows의 PC 보호"** 창이 뜨면 **[추가 정보] → [실행]** 을 누릅니다.
   코드 서명 인증서가 없는 개인 오픈소스 프로그램이라 뜨는 SmartScreen 경고입니다. 이 저장소의 릴리스에서 받은 파일일 때만 진행하세요.

Windows 10/11 64비트에서 동작하며, 설치 후에는 인터넷 없이도 씁니다.
받은 파일이 릴리스와 같은지 확인하려면 내려받은 폴더의 PowerShell에서 `Get-FileHash .\JustPDF_*_x64-setup.exe`를 실행해 릴리스 본문(또는 함께 올린 `SHA256SUMS.txt`)의 SHA-256 값과 비교하세요.

### 설치 없이 웹에서 쓰기

**<https://just-pdf.github.io/JustPDF/>** 를 열면 바로 씁니다.

- 문서는 서버로 올라가지 않고 브라우저 안에서 처리됩니다. 밖으로 나가는 것은 직접 켠 AI 요청(고른 공급자로)뿐입니다.
- 로컬 CLI 에이전트와 내장 MCP 서버만 데스크톱 앱 전용입니다. 웹에서는 URL로 PDF 열기가 외부 요청을 허용하는 사이트에서만 되고, 로컬 OCR이 조금 느립니다([웹 배포](#웹-배포-github-pages--정적-호스팅) 참고).

## 핵심 기능

| 영역 | 기능 |
|---|---|
| **뷰어** | 멀티 탭, 대용량 지연 렌더링, 검색, 썸네일·개요, URL로 PDF 열기, 발표 모드(레이저 포인터·화면 가림), 최종본 인쇄 |
| **편집** | 페이지 구성(회전·삭제·복제·재정렬·병합·분할), 스마트 본문 수정, 텍스트 박스·이미지·서명·도장, 워터마크·머리글·쪽 번호, 한글 양식(AcroForm) 입력, 용량 압축, PDF ↔ 이미지 변환 |
| **주석** | 형광펜·밑줄·취소선·펜·도형·메모·링크를 네이티브 PDF 주석으로 저장하고, 다시 열면 그대로 재편집 |
| **영구 마스킹 · Leak Guard** | 가린 글자·이미지를 실제로 제거해 저장(250 DPI 재구성), 저장 전에 같은 문구가 다른 쪽에 남았는지 검사, 메타데이터 정리 |
| **오프라인 한글 OCR** | PP-OCRv5 로컬 모델(WebGPU → WASM 자동 전환), 검색 가능한 PDF로 저장. 인터넷 없이 동작 |
| **AI (선택)** | 내 API 키(BYOK: Gemini·OpenAI·Mistral·Upstage Solar·OpenAI 호환 서버) 또는 이미 로그인한 로컬 CLI(Claude Code·Codex·Antigravity CLI)로 요약·번역·표 추출·질문·편집 제안. 보내는 문맥은 마스킹을 반영하고, 범위·문서 전체 요청은 실행 전에 예상 토큰과 호출 수를 보여 줌 |
| **AI 사용 편의** | 사이드 패널 폭을 가장자리 드래그·키보드로 조절(다음에도 유지), 연결 테스트에 성공하면 모델 목록을 자동으로 받아 드롭다운으로 선택([목록 새로고침]·직접 입력), 연결 실패 원인을 한 줄로 안내 |
| **내장 MCP 서버** (데스크톱) | 외부 AI 클라이언트가 지금 열린 문서만 읽고 편집을 제안. 기본 꺼짐, `127.0.0.1` 전용, 토큰 필수 |
| **AI 편집 권한** | 읽기 전용 / 확인 후 적용(기본) / 자동 적용. AI는 메모리의 문서만 바꾸고, 디스크 저장과 영구 마스킹 확정은 항상 사용자가 합니다 |

## 소스에서 실행 (개발자용 · 웹)

> [!IMPORTANT]
> `npm install` 다음에 **`npm run fetch-assets`를 반드시 실행하세요.**
> 한글 폰트(나눔고딕)와 로컬 OCR 모델(PP-OCRv5, 약 18 MB)은 저장소에 들어 있지 않고 이 명령으로 받습니다(SHA-256 검증).
> 빠뜨리면 한글이 들어간 PDF 저장과 로컬 OCR이 동작하지 않고, 데스크톱 빌드는 오프라인 번들 검사에서 실패합니다.

```bash
git clone https://github.com/JUST-PDF/JustPDF.git
cd JustPDF
npm install          # postinstall이 pdf.js 자산(CMap·폰트·wasm)과 ONNX Runtime을 public/vendor로 복사
npm run fetch-assets # 필수: 한글 폰트 + OCR 모델 다운로드
npm run dev          # http://localhost:5173
```

Node.js 22.13 이상이 필요합니다.

## 데스크톱 앱 직접 빌드 (개발자용 · Windows)

같은 코드로 설치형 데스크톱 앱(Tauri v2, NSIS 설치 파일)을 만듭니다. 그냥 쓰려면 위 [바로 사용하기](#바로-사용하기)의 설치 파일을 받으세요.

**준비물**
- Rust: `src-tauri/rust-toolchain.toml`이 1.100.1을 고정합니다. rustup이 있으면 처음 빌드할 때 자동으로 받으며, 전역 기본 툴체인은 바뀌지 않습니다.
- Visual Studio Build Tools의 "C++를 사용한 데스크톱 개발"(MSVC·Windows SDK)
- WebView2 런타임: Windows 11에는 기본으로 있습니다. 없으면 설치 파일이 받아서 설치합니다.
- `npm run fetch-assets`를 먼저 실행해 두어야 합니다.

```bash
npm run desktop:build  # 설치 파일 빌드 (처음엔 Rust 의존성 컴파일로 수 분)
npm run desktop:dev    # 개발 실행 (Vite 개발 서버 + 네이티브 창)
```

설치 파일: `src-tauri/target/release/bundle/nsis/JustPDF_<버전>_x64-setup.exe` (`<버전>`은 `package.json`의 version)
릴리스 설치 파일은 버전 태그를 push하면 GitHub Actions가 만듭니다 — [docs/RELEASING.md](docs/RELEASING.md).
현재 사용자 계정에 설치되며 관리자 권한이 필요 없습니다. 설치하면 `.pdf` 파일의 "연결 프로그램"에 JustPDF가 추가됩니다.

> [!WARNING]
> **Windows SmartScreen 경고:** 설치 파일에 코드 서명이 되어 있지 않아서, 처음 실행하면 "Windows의 PC 보호" 창이 뜰 수 있습니다.
> 직접 빌드했거나 이 저장소의 [Releases](https://github.com/JUST-PDF/JustPDF/releases)에서 받은 파일처럼 출처를 확인할 수 있는 경우에만 **[추가 정보] → [실행]** 으로 진행하세요.

데스크톱 앱이 웹과 다른 점:
- 웹 URL PDF와 AI·Vision API 요청은 앱 내부(Rust)에서 직접 보냅니다. 그래서 중계 서버·CORS 설정이 필요 없고, AI 설정에 "연결 방식" 선택도 나오지 않습니다.
- 연 파일의 경로를 기억합니다. Ctrl+S는 대화상자 없이 원본에 덮어씁니다.
- 앱이 켜져 있을 때 다른 PDF를 열면 새 창이 아니라 기존 창의 새 탭으로 열립니다.
- 폰트·CMap·OCR 모델·WASM·수식(KaTeX) 글꼴이 모두 설치본에 들어 있어 인터넷 없이 동작합니다.
- 탭 단축키가 일반 문서 앱과 같습니다(아래 표).
- 로컬 CLI 에이전트와 내장 MCP 서버를 쓸 수 있습니다(아래).

## 개인정보 · 보안 설계

- **API 키(내 키 사용, BYOK)**: 앱 안의 **설정 > AI 공급자·API 키**(제목 표시줄 톱니바퀴 또는 AI 패널의 [AI 설정])에서 입력합니다. 키는 브라우저 localStorage의 키 보관소(옵션: 탭을 닫으면 지워지는 sessionStorage)에만 저장됩니다.
  코드·`.env`·문서 자동 저장(IndexedDB)·설정·대화 기록·콘솔·프록시 로그에는 남지 않습니다.
- **영구 마스킹**: 가린 영역은 화면에서만 덮는 것이 아니라 저장할 때 해당 쪽을 다시 그려 원래 글자·이미지 데이터를 제거합니다. AI·OCR·MCP로 보내는 글과 이미지도 가린 곳을 뺀 결과만 씁니다.
- **데스크톱 권한 최소화**: 웹뷰에는 파일 시스템·셸 플러그인 권한을 주지 않습니다. 파일 접근은 사용자가 연 파일로 제한됩니다.
- 자세한 위협 모델과 구현은 [docs/DESIGN.md](docs/DESIGN.md)에 있습니다. 보안 문제는 공개 이슈 대신 [SECURITY.md](SECURITY.md)의 방법으로 알려 주세요.

## 로컬 CLI 에이전트 · 외부 연동(MCP) (데스크톱 전용)

웹 빌드에서는 이 두 기능 자리에 "데스크톱 앱 전용 기능" 안내와 설치 파일 링크가 표시됩니다. 웹에서는 API 공급자를 쓰세요.

### 로컬 CLI 에이전트 (Claude Code · Codex · Antigravity CLI · 사용자 지정)
이미 구독·로그인한 CLI를 AI 패널의 공급자로 씁니다. API 키가 필요 없습니다.
1. **설정 > AI 공급자 > 로컬 CLI 에이전트**에서 프리셋을 추가합니다.
2. 실행 파일은 PATH와 알려진 설치 위치에서 자동으로 찾아 버전과 함께 보여 줍니다. 앱을 켠 뒤에 CLI를 설치했다면 [다시 찾기]를 누르세요. Windows 레지스트리의 PATH를 다시 읽으므로 앱을 다시 시작하지 않아도 됩니다.
   그래도 못 찾으면 [실행 파일 직접 선택] 또는 [경로 입력](Windows 확인 창에서 허용)으로 고릅니다. 사용자 지정 CLI는 직접 고르기만 되고, [자동 찾기 사용]으로 되돌립니다.
3. [연결 테스트]로 짧은 질문을 한 번 보내 로그인 상태를 확인합니다. Antigravity CLI는 테스트에 성공하면 모델 목록(`agy models`)도 받아 옵니다.

| CLI | 설치 (PowerShell) | 로그인 | 비고 |
|---|---|---|---|
| Claude Code | `irm https://claude.ai/install.ps1 \| iex` | `claude` | 영역 스냅샷 이미지 보냄 |
| Codex | `npm install -g @openai/codex` | `codex login` | 영역 스냅샷 이미지 보냄 |
| Antigravity CLI (`agy`) | `irm https://antigravity.google/cli/install.ps1 \| iex` | `agy` (Google 계정) | 이미지는 보내지 않음 · 한 번에 약 180 KB까지 · 모델 목록은 [목록 새로고침] |

Antigravity CLI는 Gemini CLI를 대신합니다. 예전 버전에서 만든 Gemini CLI 공급자는 Antigravity CLI 공급자로 자동으로 바뀝니다(모델·실행 파일 경로는 기본값으로).

안전장치:
- CLI 자체의 파일 쓰기·셸 실행 도구를 끄는 플래그로 실행하고, 작업 폴더는 매번 새로 만든 **빈 임시 폴더**입니다(끝나면 지움).
- Antigravity CLI는 도구가 하나도 없는 전용 에이전트 정의(`--agent`)와 이번 실행에만 쓰는 거부 설정(`--settings`: 셸·파일·웹·MCP 모두 거부)으로 실행하고, 끝나면 agy가 저장한 대화 기록(프롬프트 포함)을 지웁니다.
- 셸을 거치지 않고 실행 파일과 인자 배열로 직접 실행합니다. 문서 내용은 명령줄이 아니라 stdin으로만 보냅니다.
- 콘솔 창 없이 실행하고, [중지]·탭 닫기·앱 종료 때 하위 프로세스까지 모두 끝냅니다.
- 보내는 문맥은 API 공급자와 같은 마스킹(가린 곳 제외·`***` 치환)과 OCR 결과를 거칩니다.
- 자동으로 찾은 파일과 사용자가 고른 파일만 실행합니다.

### AI 편집 권한 (3단계)
AI(사이드 채팅·외부 MCP 클라이언트)가 문서를 고칠 수 있는 범위입니다. AI 패널 위쪽, 설정 > 외부 연동(MCP), **Ctrl+Shift+.**(순환)으로 바꿉니다.

| 모드 | 동작 |
|---|---|
| 읽기 전용 | 편집 요청을 모두 거절 |
| 확인 후 적용 (기본) | 전·후 미리 보기가 있는 제안 카드 → [적용]/[거절] |
| 자동 적용 | 바로 적용, 알림의 [방금 편집 되돌리기] 또는 Ctrl+Z |

- AI는 열린 문서의 메모리 상태만 바꿉니다. **디스크 저장(Ctrl+S)은 항상 사용자가 합니다.**
- AI는 마스킹 영역을 **표시**(`mark_redaction`)만 할 수 있고, 영구 마스킹 확정은 사용자만 합니다.
- 한 번의 적용은 Ctrl+Z 한 번으로 통째로 되돌아갑니다.

### 내장 MCP 서버 (외부 연동)
Claude Code·Codex·Cursor·Antigravity 같은 MCP 클라이언트가 **지금 JustPDF 탭에 열린 문서**를 읽고 편집 제안을 할 수 있습니다.
1. **설정 > 외부 연동 (MCP)**(**Ctrl+Shift+,**)에서 "내장 로컬 MCP 서버 켜기"를 체크합니다. **기본값은 꺼짐**입니다.
2. 클라이언트를 고르고 [토큰 포함 복사]로 등록 명령·설정 조각을 복사해 붙여 넣습니다. 예: `claude mcp add --transport http --scope user justpdf http://127.0.0.1:39217/mcp --header "Authorization: Bearer <토큰>"`
3. 토큰이 새어 나갔다고 생각되면 [재발급]합니다. 이전 토큰은 즉시 무효가 됩니다.

보안:
- `127.0.0.1`(루프백)에만 열리므로 같은 네트워크의 다른 PC는 접속할 수 없습니다.
- 모든 요청에 Bearer 토큰이 필요합니다(없거나 틀리면 401). `Host`가 `127.0.0.1`/`localhost`가 아니거나 다른 사이트의 `Origin`이면 403입니다(브라우저 페이지·DNS 리바인딩 차단).
- 토큰은 앱 데이터 폴더(`mcp.json`)에만 저장하고 로그에 남기지 않습니다.
- 열린 탭 밖의 파일(최근 파일 목록·임의 경로)에는 접근할 수 없고, 결과에 파일 경로를 넣지 않습니다.
- 읽기 도구(글·검색·쪽 이미지)도 마스킹과 OCR 결과를 거칩니다. 가린 글자는 검색으로도 존재 여부를 알 수 없습니다.

## 단축키

**설정 > 단축키**(제목 표시줄 키보드 버튼 또는 **Ctrl+/**)에서 전체 목록을 보고 키를 바꿀 수 있습니다.
- [변경]을 누르고 원하는 키를 누르면 됩니다. Esc는 취소, Backspace는 단축키 해제입니다.
- 이미 다른 기능에 쓰는 키면 [덮어쓰기(기존 해제)]/[취소]를 묻습니다. 실행 취소(Ctrl+Z)·복사(Ctrl+C) 같은 고정 키는 지정할 수 없습니다.
- 바꾼 항목만 브라우저 localStorage(데스크톱은 앱 데이터 폴더)에 저장됩니다. 항목별 되돌리기와 [전체 기본값 복원]이 있습니다.
- 버튼 툴팁의 키 표기는 바꾸는 즉시 따라 바뀝니다.
- 키는 물리 위치로 인식하므로 한글 입력 상태에서도 그대로 동작합니다.

기본 키 가운데 자주 쓰는 것입니다. 규칙과 전체 목록은 [docs/DESIGN.md §11](docs/DESIGN.md#11-단축키)에 있습니다.

| 기능 | 웹 | 데스크톱 |
|---|---|---|
| 탭 닫기 | Alt+W | Ctrl+W |
| 다음 / 이전 탭 | — | Ctrl+Tab / Ctrl+Shift+Tab |
| 탭 직접 전환 (9 = 마지막) | Alt+1~9 | Ctrl+1~9 |
| 100% / 너비 맞춤 | Ctrl+1 / Ctrl+2 | Ctrl+Shift+1 / Ctrl+Shift+2 |
| 페이지 맞춤 | Ctrl+0 | Ctrl+0 |
| 발표 시작 | F5 · Ctrl+L | F5 · Ctrl+L |
| AI 패널 열기/닫기 | Ctrl+. | Ctrl+. |
| 단축키 설정·목록 | Ctrl+/ | Ctrl+/ |
| AI 편집 권한 바꾸기 (읽기 전용 → 확인 후 적용 → 자동 적용) | Ctrl+Shift+. | Ctrl+Shift+. |
| 외부 연동(MCP) 설정 열기 | Ctrl+Shift+, | Ctrl+Shift+, |
| 임시 손 도구 (고정) | Space 누르는 동안 | Space 누르는 동안 |

데스크톱에서도 Alt+W·Alt+1~9와 Ctrl+Shift+1/2가 그대로 동작합니다.
**발표 중**: → ↓ PageDown Space Enter·클릭·휠로 다음 쪽, ← ↑ PageUp Backspace·우클릭으로 이전 쪽, Home/End, 숫자 + Enter로 그 쪽, L 레이저 포인터, B 검은 화면, W 흰 화면, Esc 종료. L·B·W는 설정에서 바꿀 수 있습니다.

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
| `npm run desktop:build` | 데스크톱 설치 파일 빌드 (`tauri build` → NSIS `*-setup.exe`). 실행 파일에 빌드한 PC의 절대 경로(사용자 이름 포함)가 남지 않도록 Rust 경로 접두사를 바꿔 빌드한다 — 배포용은 `npx tauri build` 대신 이 명령을 쓴다 |
| `npm run release:check` | 릴리스 전 버전 검사 — `package.json`·`src-tauri/Cargo.toml`·`src-tauri/tauri.conf.json`(+ 잠금 파일)이 같은 버전인지, 코드·설정에 버전이 박힌 곳이 없는지. `-- --tag vX.Y.Z`이면 태그와도 비교 ([docs/RELEASING.md](docs/RELEASING.md)) |
| `npm run test:desktop` | 빌드한 `justpdf.exe`를 실제로 띄워 자동 검증 — 오프라인 자산·CSP·로컬 OCR·SSE 무버퍼링·즉시 취소·키 비노출·URL PDF·Ctrl+S 덮어쓰기·단일 인스턴스·인쇄 머리글·닫기 확인·Space 임시 손·탭 단축키·발표 모드·KaTeX·ORT 번들·한글 입력 단축키·단축키 녹화·충돌·즉시 적용·로컬 CLI 에이전트(모의 CLI·Antigravity CLI 형식)·내장 MCP 서버(401·403·루프백·누출 0·권한 모드·Ctrl+Z)(89개). 설치본이 켜져 있어도 데이터 폴더가 달라 따로 실행된다. `--keep`이면 결과 폴더(인쇄 PDF 등)를 남김. 먼저 `npm run fixtures` 필요. 실행 전에 모의 CLI(`src-tauri/examples/mock_agent_cli.rs`)를 자동으로 빌드한다 |

사람이 직접 확인하는 단계별 체크리스트는 [docs/MANUAL_TESTING.md](docs/MANUAL_TESTING.md)에 있습니다.

## 웹 배포 (GitHub Pages · 정적 호스팅)

`main`에 push하면 [`.github/workflows/deploy-web.yml`](.github/workflows/deploy-web.yml)이 웹 버전을 빌드해 <https://just-pdf.github.io/JustPDF/>에 올립니다. Actions 탭에서 수동 실행(Run workflow)도 됩니다.
처음 한 번만 저장소 **Settings → Pages → Build and deployment → Source**를 **GitHub Actions**로 바꿔 두면 됩니다.

빌드 순서는 `npm ci` → `npm run fetch-assets` → `npm run build`이고, 두 환경 변수를 씁니다.

| 변수 | 뜻 |
|---|---|
| `VITE_BASE_PATH=/JustPDF/` | 하위 경로 배포. 폰트·OCR 모델·pdf.js·ONNX Runtime 자산을 모두 이 경로 아래에서 읽습니다. 없으면 기존과 같은 `/`(개발 서버·데스크톱 빌드는 영향 없음) |
| `VITE_HOSTED_WEB=1` | 정적 호스팅 표시. 같은 출처 프록시(`/api/proxy-pdf`·`/api/proxy`)가 없으므로 URL PDF는 브라우저가 직접 받고(사이트가 CORS를 허용할 때만 열림), AI 연결 방식 "로컬 중계 서버 경유"는 요청 전에 "브라우저에서 직접"·데스크톱 앱을 안내합니다 |

로컬에서 같은 결과물을 만들려면(PowerShell):

```powershell
$env:VITE_BASE_PATH='/JustPDF/'; $env:VITE_HOSTED_WEB='1'; npm run build; Remove-Item Env:VITE_BASE_PATH, Env:VITE_HOSTED_WEB
```

### 교차 출처 격리 헤더 (로컬 OCR 멀티스레드)

로컬 OCR의 WASM 멀티스레드는 `SharedArrayBuffer`가 필요해서, 페이지가 교차 출처 격리(`crossOriginIsolated`) 상태여야 합니다.
`npm run dev`·`npm run preview`는 아래 두 헤더를 자동으로 보냅니다. 헤더를 설정할 수 있는 정적 호스팅에 배포할 때는 서버 설정에 같은 헤더를 넣으세요.
GitHub Pages는 응답 헤더를 바꿀 수 없어서 웹 버전의 OCR은 단일 스레드로 동작합니다.

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

헤더가 없거나 브라우저가 `credentialless`를 지원하지 않으면(Safari 등) OCR은 멈추지 않고 WASM 단일 스레드로 자동 전환됩니다(더 느릴 뿐 결과는 같음).
개발 중에 이 전환 경로를 확인하려면 주소 끝에 `?coi=off`를 붙이세요.

## 문서

| 문서 | 내용 |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | 설계 문서 — 아키텍처, 데이터 모델, 보안·마스킹 설계, 단계별 결정 사항과 실측 결과 |
| [docs/MANUAL_TESTING.md](docs/MANUAL_TESTING.md) | 단계별 수동 검증 체크리스트 |
| [docs/RELEASING.md](docs/RELEASING.md) | 릴리스 절차 — 버전 올리기, 드라이런, 태그 push, 초안 Release 공개 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 기여 안내 — 개발 환경, 테스트 명령, PR 규칙 |
| [SECURITY.md](SECURITY.md) | 보안 정책 — 취약점 제보 방법, 로컬 처리·CLI 잠금·MCP 인증 요약 |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | 함께 배포되는 서드파티 소프트웨어·폰트·모델의 라이선스 고지 |
| [README.en.md](README.en.md) | English summary — overview, download, build |

## 개발 이력

- [x] 1단계 설계
- [x] Phase 1 — 코어 뷰어, 리본 UI, 멀티 탭, URL 열기(프록시), Lazy Rendering, 줌/테마/검색, 사이드바
- [x] Phase 2 — 페이지 구성(그리드·재정렬·회전·삭제·복제·병합·분할), 워터마크·머리글·쪽 번호, Ctrl+V 이미지·스냅샷, PDF↔이미지, 저장 시 합성(한글 폰트)
- [x] Phase 3 — 스마트 본문 수정(문구 단위·덮개 크기 조정), 주석(텍스트 박스·메모·펜·도형·형광펜), 속성 바, 객체 복사·복제, 서명·도장 보관함, 링크, 메타데이터, 마스킹 표시, 한글 IME 안전, IndexedDB 자동 복구, 히스토리 기준 미저장 표시
- [x] Phase 4 — 네이티브 주석 /AP + 재편집 round-trip, 영구 마스킹(250 DPI 재구성·Leak Guard), 한글 AcroForm 입력·저장, pdf.js·PDFium 교차 엔진 테스트, 최종본 인쇄(Ctrl+P), 용량 줄이기(전·후 크기·%)
- [x] Phase 5 — 로컬 OCR(PP-OCRv5 · onnxruntime-web, WebGPU→WASM 자동 폴백) + Vision OCR, Searchable PDF(레드액션 이후 기준), AI 어시스턴트(BYOK · 실시간 SSE · 실행 전 비용 안내 · 즉시 취소 · 마스킹 반영 문맥)
- [x] Phase 6 — Tauri v2 설치형 데스크톱 앱(NSIS): 네이티브 HTTP(SSE 무버퍼링·즉시 취소·키 비노출), 경로 기억 Ctrl+S 덮어쓰기, 파일 연결 + 단일 인스턴스 새 탭, 완전 오프라인 번들(CSP·WASM·COOP/COEP 검증), 인쇄 머리글·바닥글 제거, 닫기 확인, 실행 파일 E2E 27개
- [x] v0.6.1 폴리싱 — Space 임시 손(스크롤·버튼 재클릭 없음), 발표 모드(최종본·전체 화면·레이저·화면 가림), 데스크톱 탭 단축키(Ctrl+W·Ctrl+Tab·Ctrl+1~9), KaTeX 수식(로컬 번들), ORT wasm 중복 제거, "새로 열기" 메뉴 수정, 설계 문서 동기화
- [x] v0.6.2 단축키 — 선언형 명령 레지스트리, 사용자 지정(바꾼 항목만 저장·충돌 처리·고정 키 보호), 설정 > 단축키 치트시트, 한글 입력 상태 무관(물리 키), 툴팁 즉시 갱신, Ctrl+. AI 패널·Ctrl+/ 단축키
- [x] Phase 7 (v0.7.0) — 로컬 CLI 에이전트 브리지(Claude Code·Codex·Gemini(이후 Antigravity CLI로 교체)·사용자 지정, 빈 임시 폴더·도구 차단·셸 없음·Job 트리 종료), 내장 로컬 MCP 서버(127.0.0.1·기본 꺼짐·Bearer 토큰·Host/Origin 403·열린 탭만·마스킹 후 읽기), AI 편집 권한 3단계(읽기 전용·확인 후 적용·자동 적용, Ctrl+Z 한 번), 모의 CLI 기반 자동 검증
- [x] 공개 정비 (v0.7.0) — JustPDF로 이름 정리, Apache-2.0 라이선스·서드파티 고지, 공개 전 보안·개인정보 감사
- [x] v0.7.1 — AI 사이드 패널 폭 조절(드래그·키보드·저장), 연결 상태 문구와 실패 원인 한 줄 안내, 모델 목록 자동 조회(드롭다운·[목록 새로고침]·직접 입력), Gemini CLI → Antigravity CLI(도구 없는 전용 에이전트 + `--settings` 거부 설정 이중 잠금, 대화 기록 자동 정리, 180 KB 사전 차단, 레지스트리 PATH 다시 읽기), 웹 버전의 데스크톱 전용 기능 안내, GitHub Pages 웹 자동 배포, 태그 push로 Windows 설치 파일·SHA-256·릴리스 초안 자동 생성

## 면책 조항

- JustPDF는 [Apache License 2.0](LICENSE) 제7조·제8조에 따라 **"있는 그대로(AS IS)"** 제공됩니다. 상품성·특정 목적 적합성·비침해를 포함한 어떠한 명시적·묵시적 보증도 하지 않으며, 사용으로 생긴 손해에 대해 저작권자와 기여자는 책임지지 않습니다.
- **영구 마스킹(Leak Guard)·OCR·AI·MCP 기능은 작업을 돕는 보조 도구입니다.** 인식 누락, 예상하지 못한 PDF 구조, AI의 잘못된 답·제안이 있을 수 있습니다.
  민감한 문서는 저장본을 직접 열어 가린 내용이 남아 있지 않은지 확인해야 하며, **최종 검수 책임은 사용자에게 있습니다.**
- AI 기능으로 외부 공급자(API 또는 로컬 CLI가 연결된 서비스)에 보낸 데이터는 그 공급자의 약관과 개인정보 처리방침을 따릅니다.

## 라이선스

[Apache License 2.0](LICENSE) — Copyright 2026 JUST-PDF. 저작권 고지는 [NOTICE](NOTICE)에 있습니다.

함께 배포되는 서드파티 구성요소는 각자의 라이선스를 따릅니다. 나눔고딕은 SIL Open Font License 1.1, PP-OCRv5 모델과 pdf.js는 Apache License 2.0입니다. 전체 목록과 고지는 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 있습니다.
