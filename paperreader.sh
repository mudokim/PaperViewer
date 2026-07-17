#!/usr/bin/env bash
# PaperReader launcher for Linux/macOS
cd "$(dirname "$0")"

# pick a python
PY=python3
command -v "$PY" >/dev/null 2>&1 || PY=python

# make sure Ollama is up
if ! curl -s --max-time 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  if command -v ollama >/dev/null 2>&1; then
    echo "Ollama 서버를 시작합니다..."
    (ollama serve >/dev/null 2>&1 &)
    sleep 2
  else
    echo "[안내] Ollama가 설치되어 있지 않습니다. 다음으로 설치하세요:"
    echo "  curl -fsSL https://ollama.com/install.sh | sh"
    echo "  ollama pull exaone3.5:7.8b"
    echo "설치 없이도 뷰어는 열리지만 AI 기능은 꺼진 상태로 동작합니다."
  fi
fi

# open browser (Linux: xdg-open, macOS: open)
URL=http://localhost:8917
if command -v xdg-open >/dev/null 2>&1; then (xdg-open "$URL" >/dev/null 2>&1 &)
elif command -v open >/dev/null 2>&1; then (open "$URL" &)
else echo "브라우저에서 $URL 을 여세요."
fi

exec "$PY" server.py
