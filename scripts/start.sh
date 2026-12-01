#!/bin/bash
# 启动灵机的两个服务（后端和网页），让它们在后台独立运行：关掉终端窗口、结束对话都不会停。
# 用法：scripts/start.sh          智能商详、直播切片、素材工具用真实模型；商品成片为演示模式（还没用真实接口验证过）
#       scripts/start.sh demo     全部演示模式，不调用任何付费模型
#       scripts/start.sh real     全部真实模型（包括商品成片、一键同款），会产生费用
# 停止：scripts/stop.sh
cd "$(dirname "$0")/.." || exit 1
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
scripts/stop.sh >/dev/null 2>&1
mkdir -p logs
if [ "$1" = "demo" ]; then export DETAIL_MOCK=1 VIDEO_MOCK=1 CLIP_MOCK=1 TOOLS_MOCK=1; MODE="全部演示模式（不花钱）"; elif [ "$1" = "real" ]; then unset DETAIL_MOCK VIDEO_MOCK CLIP_MOCK TOOLS_MOCK; MODE="全部真实模型（会产生费用）"; else export VIDEO_MOCK=1; MODE="智能商详、直播切片、素材工具为真实模型；商品成片为演示模式"; fi
# 用新的会话启动，和当前终端脱钩
perl -MPOSIX -e 'fork and exit; POSIX::setsid(); open STDIN, "<", "/dev/null"; open STDOUT, ">>", "logs/bff.log"; open STDERR, ">&STDOUT"; exec "npm", "run", "dev:bff"'
perl -MPOSIX -e 'fork and exit; POSIX::setsid(); open STDIN, "<", "/dev/null"; open STDOUT, ">>", "logs/web.log"; open STDERR, ">&STDOUT"; exec "npm", "run", "dev"'
printf '正在启动'
for i in $(seq 1 90); do
  if curl -sf -m 2 http://127.0.0.1:8787/bff/health >/dev/null && curl -sf -m 2 -o /dev/null http://127.0.0.1:5173/; then
    printf '\n已启动：http://127.0.0.1:5173/\n模式：%s\n日志在 logs/ 目录。停止请运行 scripts/stop.sh\n' "$MODE"; exit 0
  fi
  printf '.'; sleep 1
done
printf '\n启动超时，请查看 logs/bff.log 和 logs/web.log\n'; exit 1
