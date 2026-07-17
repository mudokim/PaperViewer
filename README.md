# 📄 PaperReader

**영어 논문을 로컬 AI와 함께 읽는 PDF 뷰어** — 클릭 한 번으로 단어 뜻, 두 번으로 문장 해석, 세 번으로 문단 해석. 그림·수식은 비전 모델이 직접 보고 설명합니다.

모든 AI가 내 컴퓨터(Ollama)에서 돌아갑니다. **API 키 없음 · 인터넷 없음 · 무료.**

> **OS별 브랜치로 받으면 필요한 파일만 받을 수 있습니다:**
> - 🪟 Windows → [`windows` 브랜치](../../tree/windows) · `git clone -b windows https://github.com/mudokim/PaperViewer.git`
> - 🐧 Ubuntu/macOS → [`ubuntu` 브랜치](../../tree/ubuntu) · `git clone -b ubuntu https://github.com/mudokim/PaperViewer.git`
>
> 이 `main` 브랜치는 두 OS 파일을 모두 포함하는 공용(개발) 브랜치입니다.

## 기능

| 기능 | 사용법 |
|---|---|
| 📑 페이지 자동 정리 | 스크롤만 하면 현재 페이지의 한국어 정리가 오른쪽 패널에 표시 |
| 🔍 단어 뜻 (논문 문맥 기준) | 단어를 **1번 클릭** |
| 💬 문장 해석 | **2번 클릭** 또는 마우스 올리고 `S` — 줄바꿈·칼럼을 넘어 문장 전체를 잡음 |
| 📄 문단 해석 + 흐름 속 역할 | **3번 클릭** 또는 `F` — 문단이 다음 페이지로 이어지면 자동으로 이어붙임 |
| 🖼 그림·표 설명 | `G` 또는 🖼 버튼 → 그림 위에 박스 드래그 → 비전 모델이 직접 보고 설명 |
| ❓ 논문 Q&A | "질문" 탭 — 논문 내용만 근거로 답하고 근거 페이지 (p.N) 표시. "그림 3", "식 5" 질문은 해당 페이지를 비전 모델이 직접 봄 |
| 🗺️ 전체 흐름 지도 | 논문을 열면 전체 구조 요약을 자동 생성 (문단 분석의 기준으로 사용) |

- 답변은 **논문 근거**(확인된 사실)와 **해석**(AI의 분석)을 구분해 표시합니다.
- 전문용어는 번역하지 않고 영어 원어를 유지합니다 (예: loop closure, type specialization).
- 머리글·바닥글·그림 라벨은 문장/문단 캡처에서 자동 제외됩니다.
- 한 번 생성한 정리는 저장되어 같은 PDF를 다시 열면 즉시 표시됩니다.
- 확대/축소: 상단 − / ＋ 버튼 또는 **Ctrl+마우스휠** · 페이지 표시 클릭 → 페이지 점프 · `Esc` → 하이라이트 지우기

## 요구 사항

- **Python 3.8+** (표준 라이브러리만 사용 — pip 설치 불필요)
- **[Ollama](https://ollama.com)** (로컬 LLM 실행기)
- AI 모델 (Ollama로 다운로드):
  - `exaone3.5:7.8b` — 한국어 정리·번역·Q&A (약 4.8GB)
  - `qwen2.5vl:7b` — 그림·수식 설명용 비전 모델 (약 6GB, **선택**: 없으면 그림 기능만 꺼짐)
- GPU VRAM 8GB 권장 (없으면 CPU로 느리게 동작)

## 설치 및 실행

### Windows

```powershell
# 1) Ollama 설치: https://ollama.com/download 에서 설치 후
ollama pull exaone3.5:7.8b
ollama pull qwen2.5vl:7b   # 선택 (그림·수식 설명)

# 2) 실행
```

**`PaperReader.vbs` 더블클릭** → 콘솔 창 없이 백그라운드로 실행되고 브라우저가 열립니다.
(콘솔을 보면서 실행하려면 `PaperReader.bat`, 서버 종료는 그 콘솔 창을 닫으면 됩니다)

바탕화면 바로가기를 만들어두면 편합니다.

### Ubuntu / macOS

```bash
# 1) Ollama 설치
curl -fsSL https://ollama.com/install.sh | sh
ollama pull exaone3.5:7.8b
ollama pull qwen2.5vl:7b   # 선택

# 2) 실행
bash paperreader.sh
```

브라우저에서 `http://localhost:8917` 이 자동으로 열립니다. PDF를 드래그하거나 "PDF 열기"를 누르세요.

## 폴더 구조

```
PaperReader/
├─ server.py          # 로컬 서버 (정적 파일 + Ollama 프록시, 포트 8917)
├─ index.html         # UI
├─ app.js             # 뷰어 + 캡처(문장/문단 경계 계산) + AI 호출
├─ styles.css
├─ PaperReader.vbs    # Windows 실행 (백그라운드)
├─ PaperReader.bat    # Windows 실행 (콘솔 표시)
├─ paperreader.sh     # Ubuntu/macOS 실행
└─ vendor/pdfjs/      # Mozilla PDF.js (렌더링, Apache-2.0)
```

## 커스터마이징

- **다른 모델 사용**: `ollama pull 모델명` 후 상단 드롭다운에서 선택 (한국어 성능이 좋은 모델 권장)
- **비전 모델**: `qwen2.5vl*`, `llava*`, `gemma3*`, `minicpm-v*` 등이 설치되어 있으면 자동 감지
- **포트 변경**: `server.py`의 `PORT`, 그리고 각 실행 스크립트의 URL을 함께 수정

## 문제 해결

| 증상 | 해결 |
|---|---|
| 우상단 "Ollama 꺼짐" | Ollama 실행 (`ollama serve` 또는 시작 메뉴에서 Ollama) — 8초마다 자동 재연결 |
| "모델 없음" | `ollama pull exaone3.5:7.8b` |
| 첫 응답이 느림 | 모델을 GPU에 올리는 시간(~10초). 이후엔 빠름 |
| 그림 버튼이 안 눌림 | 비전 모델 미설치 — `ollama pull qwen2.5vl:7b` |
| 포트 충돌 | 이미 실행 중인 PaperReader가 있는지 확인 (중복 실행 시 새 서버는 조용히 종료되고 기존 서버를 사용) |

## 라이선스

MIT — 자유롭게 사용·수정·배포할 수 있습니다. 동봉된 PDF.js는 Apache-2.0(원 라이선스 파일 포함).

## 동작 원리 (요약)

- PDF 렌더링·텍스트 추출은 [PDF.js](https://github.com/mozilla/pdf.js), AI는 [Ollama](https://ollama.com) REST API를 로컬 프록시로 호출합니다.
- 문장/문단 캡처는 PDF 텍스트 레이어의 글자 좌표로 라인·문단·칼럼 흐름을 재구성합니다 (머리글/바닥글/그림 라벨 제외, 2단 레이아웃의 칼럼 넘김·페이지 넘김 이어붙임 지원).
- 그림 설명은 캔버스에서 선택 영역을 잘라 캡션·본문 언급 문장과 함께 비전 모델에 전달합니다.
