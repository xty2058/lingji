#!/bin/bash
# 停止灵机的服务：按端口找到后端（8787）、网页（5173）和对话引擎（3091）并结束它们。
for port in 8787 5173 3091; do
  for pid in $(lsof -nP -tiTCP:$port -sTCP:LISTEN 2>/dev/null); do kill "$pid" 2>/dev/null; done
done
sleep 1
echo "已停止"
