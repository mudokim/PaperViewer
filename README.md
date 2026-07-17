# 📄 PaperReader — Windows

**영어 논문을 로컬 AI와 함께 읽는 PDF 뷰어** — 클릭 한 번으로 단어 뜻, 두 번으로 문장 해석, 세 번으로 문단 해석. 그림·수식은 비전 모델이 직접 보고 설명합니다.

모든 AI가 내 컴퓨터(Ollama)에서 돌아갑니다. **API 키 없음 · 인터넷 없음 · 무료.**

> 🐧 Ubuntu/macOS 사용자는 [`ubuntu` 브랜치](../../tree/ubuntu)를 받으세요.

## 기능

| 기능 | 사용법 |
|---|---|
| 📑 페이지 자동 정리 | 스크롤만 하면 현재 페이지의 한국어 정리가 오른쪽 패널에 표시 |
| 🔍 단어 뜻 (논문 문맥 기준) | 단어를 **1번 클릭** |
| 💬 문장 해석 | **2번 클릭** 또는 마우스 올리고 `S` — 줄바꿈·칼럼을 넘어 문장 전체를 잡음 |
| 📄 문단 해석 + 흐름 속 역할 | **3번 클릭** 또는 `F` — 문단이 다음 페이지로 이어지면 자동으로 이어붙임 |
| 🖼 그림·표 설명 | `G` 또는 🖼 버튼 → 그림 위에 박스 드래그 → 비전 모델이 직접 보고 설명 |
| ❓ 논문 Q&A | "질문" 탭 — 논문 내용만 근거로 답하고 근거 페이지 (p.N) 표시. "그림 3", "식 5" 질문은 해당 페이지를 비전 모델이 직접 봄 |
| 🗺️ 전체 흐름 지도 | 논문을 열면 전체 구조 요약을 자동 생성 |

- 답변은 **논문 근거**(확인된 사실)와 **해석**(AI의 분석)을 구분해 표시
- 전문용어는 영어 원어 유지 (예: loop closure, type specialization)
- 머리글·바닥글·그림 라벨은 문장/문단 캡처에서 자동 제외
- 확대/축소: − / ＋ 버튼 또는 **Ctrl+마우스휠** · 페이지 표시 클릭 → 페이지 점프 · `Esc` → 하이라이트 지우기

## 요구 사항

- Windows 10/11
- **Python 3.8+** — [python.org](https://www.python.org/downloads/) (표준 라이브러리만 사용, pip 설치 불필요)
- **[Ollama](https://ollama.com/download/windows)** (로컬 LLM 실행기)
- GPU VRAM 8GB 권장 (없으면 CPU로 느리게 동작)

## 설치

```powershell
# 1) 이 브랜치 받기
git clone -b windows https://github.com/mudokim/PaperViewer.git
cd PaperViewer

# 2) Ollama 설치 (https://ollama.com/download/windows) 후 모델 다운로드
ollama pull exaone3.5:7.8b     # 한국어 정리·번역·Q&A (약 4.8GB)
ollama pull qwen2.5vl:7b       # 그림·수식 설명용 비전 모델 (약 6GB, 선택)
```

## 실행

**`PaperReader.vbs` 더블클릭** — 콘솔 창 없이 백그라운드로 실행되고 브라우저가 자동으로 열립니다.

- 콘솔을 보면서 실행하려면 `PaperReader.bat` (서버 종료 = 콘솔 창 닫기)
- 자주 쓴다면 `PaperReader.vbs`의 바로가기를 바탕화면에 만들어두세요
- 브라우저에서 `http://localhost:8917` → PDF를 드래그하거나 "PDF 열기"

## 폴더 구조

```
PaperViewer/
├─ server.py          # 로컬 서버 (정적 파일 + Ollama 프록시, 포트 8917)
├─ index.html         # UI
├─ app.js             # 뷰어 + 캡처(문장/문단 경계 계산) + AI 호출
├─ styles.css
├─ PaperReader.vbs    # 실행 (백그라운드, 권장)
├─ PaperReader.bat    # 실행 (콘솔 표시)
└─ vendor/pdfjs/      # Mozilla PDF.js (렌더링, Apache-2.0)
```

## 문제 해결

| 증상 | 해결 |
|---|---|
| 우상단 "Ollama 꺼짐" | Ollama 실행 (시작 메뉴 → Ollama) — 8초마다 자동 재연결 |
| "모델 없음" | `ollama pull exaone3.5:7.8b` |
| 첫 응답이 느림 | 모델을 GPU에 올리는 시간(~10초). 이후엔 빠름 |
| 그림 버튼이 안 눌림 | 비전 모델 미설치 — `ollama pull qwen2.5vl:7b` |
| vbs 실행 시 반응 없음 | Python 미설치이거나 PATH 미등록 — 설치 시 "Add python.exe to PATH" 체크 |
| 포트 충돌 | 이미 실행 중인 PaperReader 확인 (중복 실행 시 기존 서버를 그대로 사용) |

## 커스터마이징

- **다른 모델**: `ollama pull 모델명` 후 상단 드롭다운에서 선택
- **비전 모델**: `qwen2.5vl*`, `llava*`, `gemma3*`, `minicpm-v*` 설치 시 자동 감지
- **포트 변경**: `server.py`의 `PORT`와 실행 스크립트의 URL을 함께 수정

## 라이선스

MIT — 자유롭게 사용·수정·배포할 수 있습니다. 동봉된 PDF.js는 Apache-2.0(원 라이선스 파일 포함).
