# 📄 PaperReader — Ubuntu / macOS

**영어 논문을 로컬 AI와 함께 읽는 PDF 뷰어** — 클릭 한 번으로 단어 뜻, 두 번으로 문장 해석, 세 번으로 문단 해석. 그림·수식은 비전 모델이 직접 보고 설명합니다.

모든 AI가 내 컴퓨터(Ollama)에서 돌아갑니다. **API 키 없음 · 인터넷 없음 · 무료.**

> 🪟 Windows 사용자는 [`windows` 브랜치](../../tree/windows)를 받으세요.

## 기능

| 기능 | 사용법 |
|---|---|
| 📑 페이지 자동 정리 | 스크롤만 하면 현재 페이지의 한국어 정리가 오른쪽 패널에 표시 |
| 🔍 단어 뜻 (논문 문맥 기준) | 단어를 **1번 클릭** — 한국어 대응어·품사·사전 뜻·이 논문에서의 의미를 나눠서 표시 |
| 💬 문장 해석 | **2번 클릭** 또는 마우스 올리고 `S` — 줄바꿈·칼럼을 넘어 문장 전체를 잡음 |
| 📄 문단 해석 + 흐름 속 역할 | **3번 클릭** 또는 `F` — 문단이 다음 페이지로 이어지면 자동으로 이어붙임 |
| 🖼 그림·표 설명 | `G` 또는 🖼 버튼 → 그림 위에 박스 드래그 → 비전 모델이 직접 보고 설명 |
| ❓ 논문 Q&A | "질문" 탭 — 논문 내용만 근거로 답하고 근거 페이지 (p.N) 표시. "그림 3", "식 5" 질문은 해당 페이지를 비전 모델이 직접 봄 |
| 🗺️ 전체 흐름 지도 | 논문을 열면 전체 구조 요약을 자동 생성 |
| ∑ 수식 표시 | 답변 속 수식을 위/아래 첨자·분수·기호로 렌더링 (오프라인, 추가 설치 없음) |

- 답변은 **논문 근거**(확인된 사실)와 **해석**(AI의 분석)을 구분해 표시
- 전문용어는 영어 원어 유지 (예: loop closure, type specialization)
- 머리글·바닥글·각주·저작권 문구·그림 캡션·표는 문장/문단 캡처에서 자동 제외
- 문단 안의 디스플레이 수식은 함께 캡처해서 넘김 — "…는 다음과 같다:"에서 끊기지 않음
- 확대/축소: − / ＋ 버튼 또는 **Ctrl+마우스휠** · 페이지 표시 클릭 → 페이지 점프 · `Esc` → 하이라이트 지우기

## 요구 사항

- Ubuntu 20.04+ / macOS (다른 리눅스 배포판도 동작)
- **Python 3.8+** (대부분 기본 설치됨 — 표준 라이브러리만 사용, pip 설치 불필요)
- **[Ollama](https://ollama.com)** (로컬 LLM 실행기)
- GPU VRAM 8GB 권장 (없으면 CPU로 느리게 동작)

## 설치

```bash
# 1) 이 브랜치 받기
git clone -b ubuntu https://github.com/mudokim/PaperViewer.git
cd PaperViewer

# 2) Ollama 설치 + 모델 다운로드
curl -fsSL https://ollama.com/install.sh | sh
ollama pull exaone3.5:7.8b     # 한국어 정리·번역·Q&A (약 4.8GB)
ollama pull qwen2.5vl:7b       # 그림·수식 설명용 비전 모델 (약 6GB, 선택)
```

## 실행

```bash
bash paperreader.sh
```

- Ollama가 꺼져 있으면 자동으로 켜고, 기본 브라우저로 `http://localhost:8917`을 엽니다
- PDF를 드래그하거나 "PDF 열기" 버튼으로 논문을 여세요
- 종료: 터미널에서 `Ctrl+C`

처음 한 번 실행 권한을 주고 더블클릭으로 쓰고 싶다면:

```bash
chmod +x paperreader.sh
```

## 폴더 구조

```
PaperViewer/
├─ server.py          # 로컬 서버 (정적 파일 + Ollama 프록시, 포트 8917)
├─ index.html         # UI
├─ app.js             # 뷰어 + 캡처(문장/문단 경계 계산) + AI 호출
├─ styles.css
├─ paperreader.sh     # 실행 스크립트
└─ vendor/pdfjs/      # Mozilla PDF.js (렌더링, Apache-2.0)
```

## 문제 해결

| 증상 | 해결 |
|---|---|
| 우상단 "Ollama 꺼짐" | `ollama serve` 실행 — 8초마다 자동 재연결 |
| "모델 없음" | `ollama pull exaone3.5:7.8b` |
| 첫 응답이 느림 | 모델을 GPU에 올리는 시간(~10초). 이후엔 빠름 |
| 그림 버튼이 안 눌림 | 비전 모델 미설치 — `ollama pull qwen2.5vl:7b` |
| NVIDIA GPU를 안 씀 | `nvidia-smi` 동작 확인 후 Ollama 재시작 (드라이버·CUDA 필요) |
| 포트 충돌 | 이미 실행 중인 PaperReader 확인 (중복 실행 시 기존 서버를 그대로 사용) |

## 커스터마이징

- **다른 모델**: `ollama pull 모델명` 후 상단 드롭다운에서 선택
- **비전 모델**: `qwen2.5vl*`, `llava*`, `gemma3*`, `minicpm-v*` 설치 시 자동 감지
- **포트 변경**: `server.py`의 `PORT`와 `paperreader.sh`의 URL을 함께 수정

## 라이선스

MIT — 자유롭게 사용·수정·배포할 수 있습니다. 동봉된 PDF.js는 Apache-2.0(원 라이선스 파일 포함).
